use super::process::{build_copilot_command, build_enriched_path, resolve_copilot_binary};
use super::protocol::parse_remote_sessions;
use super::types::{RemoteSessionInfo, SessionSearchHit};
use super::AgentHub;
use crate::error::{HelenaError, Result};
use crate::store::expand_tilde;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

impl AgentHub {
    pub fn list_remote_sessions(&self, project_id: &str) -> Result<Vec<RemoteSessionInfo>> {
        let res = if let Ok((proc_ref, cwd)) = self.require_process(project_id) {
            proc_ref.call("session/list", json!({ "cwd": cwd }), Duration::from_secs(10))?
        } else {
            let store = self.open_store()?;
            let project = store.get_project(super::base_project_id(project_id))?;
            let cwd_raw = project
                .workspace_path
                .clone()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| {
                    HelenaError::InvalidInput(
                        "Set a Workspace Directory for this project to list past Agent sessions."
                            .into(),
                    )
                })?;
            let cwd_path = expand_tilde(Path::new(&cwd_raw));
            if !cwd_path.exists() {
                return Err(HelenaError::NotFound(format!(
                    "Workspace directory does not exist: {cwd_raw}"
                )));
            }
            self.list_remote_sessions_cold(&cwd_path)?
        };
        Ok(parse_remote_sessions(&res))
    }

    pub fn search_sessions(
        &self,
        query: &str,
        project_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SessionSearchHit>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let store = self.open_store()?;
        let projects = store.list_projects().unwrap_or_default();
        let mut cwd_to_project: HashMap<String, (String, String)> = HashMap::new();
        let mut filter_cwd: Option<String> = None;

        let target_base = project_id.map(super::base_project_id);
        for p in &projects {
            if let Some(ws) = p.workspace_path.as_deref().filter(|s| !s.trim().is_empty()) {
                let norm = normalize_search_path(ws);
                if target_base == Some(p.id.as_str()) {
                    filter_cwd = Some(norm.clone());
                }
                cwd_to_project.insert(norm, (p.id.clone(), p.name.clone()));
            }
        }

        if project_id.is_some() && filter_cwd.is_none() {
            return Ok(Vec::new());
        }

        let Some(state_root) = copilot_session_state_dir() else {
            return Ok(Vec::new());
        };
        if !state_root.is_dir() {
            return Ok(Vec::new());
        }

        Ok(search_sessions_in_dir(
            &state_root,
            trimmed,
            filter_cwd.as_deref(),
            &cwd_to_project,
            limit.clamp(1, 100),
        ))
    }

    fn list_remote_sessions_cold(&self, cwd_path: &Path) -> Result<Value> {
        let copilot_bin = resolve_copilot_binary().ok_or_else(|| {
            HelenaError::Acp(
                "GitHub Copilot CLI (`copilot`) was not found on PATH or in ~/.local/bin / /opt/homebrew/bin."
                    .into(),
            )
        })?;
        let cwd = cwd_path.to_string_lossy().to_string();
        let mut cmd = build_copilot_command(&copilot_bin);
        cmd.arg("--acp")
            .current_dir(cwd_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(enriched_path) = build_enriched_path() {
            cmd.env("PATH", enriched_path);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| HelenaError::Acp(format!("Failed to spawn copilot --acp: {e}")))?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to open copilot --acp stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to open copilot --acp stdout".into()))?;

        let child_arc = Arc::new(Mutex::new(child));
        let (tx, rx) = mpsc::channel::<Value>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(|r| r.ok()) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                    if tx.send(val).is_err() {
                        break;
                    }
                }
            }
        });

        let wait_for_id = |target_id: u64, timeout: Duration| -> Result<Value> {
            let deadline = std::time::Instant::now() + timeout;
            loop {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    return Err(HelenaError::Acp(format!(
                        "Timed out waiting for ACP response (id={target_id})"
                    )));
                }
                match rx.recv_timeout(remaining) {
                    Ok(val) => {
                        if val.get("id").and_then(|v| v.as_u64()) == Some(target_id) {
                            if let Some(err) = val.get("error") {
                                let msg = err
                                    .get("message")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("ACP error");
                                return Err(HelenaError::Acp(msg.to_string()));
                            }
                            return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                        }
                    }
                    Err(_) => {
                        return Err(HelenaError::Acp(
                            "ACP process exited before answering session/list".into(),
                        ));
                    }
                }
            }
        };

        let result = (|| -> Result<Value> {
            let init_req = json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": {
                        "name": "helena",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            });
            writeln!(stdin, "{init_req}")
                .and_then(|_| stdin.flush())
                .map_err(|e| HelenaError::Acp(format!("Failed writing initialize: {e}")))?;
            let init_res = wait_for_id(1, Duration::from_secs(10))?;

            let list_supported = init_res
                .pointer("/agentCapabilities/sessionCapabilities/list")
                .is_some();
            if !list_supported {
                return Ok(json!({ "sessions": [] }));
            }

            let list_req = json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "session/list",
                "params": { "cwd": cwd }
            });
            writeln!(stdin, "{list_req}")
                .and_then(|_| stdin.flush())
                .map_err(|e| HelenaError::Acp(format!("Failed writing session/list: {e}")))?;
            wait_for_id(2, Duration::from_secs(10))
        })();

        drop(stdin);
        if let Ok(mut ch) = child_arc.lock() {
            let _ = ch.kill();
            let _ = ch.wait();
        }
        result
    }
}

pub(super) fn copilot_session_state_dir() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("COPILOT_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Some(expand_tilde(Path::new(trimmed)).join("session-state"));
        }
    }
    dirs::home_dir().map(|h| h.join(".copilot").join("session-state"))
}

pub(super) fn normalize_search_path(raw: &str) -> String {
    let expanded = expand_tilde(Path::new(raw.trim()));
    let canonical = std::fs::canonicalize(&expanded).unwrap_or(expanded);
    let s = canonical.to_string_lossy().replace('\\', "/");
    s.trim_end_matches('/').to_string()
}

fn parse_workspace_yaml_meta(path: &Path) -> (String, String, String, String) {
    let mut id = String::new();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut updated_at = String::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return (id, cwd, title, updated_at);
    };
    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
        if val.is_empty() || val == "null" {
            continue;
        }
        match key {
            "id" => id = val,
            "cwd" => cwd = val,
            "name" | "summary" if title.is_empty() => title = val,
            "updated_at" => updated_at = val,
            "created_at" if updated_at.is_empty() => updated_at = val,
            _ => {}
        }
    }
    (id, cwd, title, updated_at)
}

fn build_utf8_snippet(text: &str, needle_lower: &str) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = collapsed.chars().collect();
    let lower_chars: Vec<char> = collapsed.to_lowercase().chars().collect();
    let needle_chars: Vec<char> = needle_lower.chars().collect();

    let match_pos = if !needle_chars.is_empty() && lower_chars.len() >= needle_chars.len() {
        lower_chars
            .windows(needle_chars.len())
            .position(|w| w == needle_chars.as_slice())
            .unwrap_or(0)
    } else {
        0
    };

    let start = match_pos.saturating_sub(65);
    let end = (start + 180).min(chars.len());
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    for ch in &chars[start..end] {
        out.push(*ch);
    }
    if end < chars.len() {
        out.push('…');
    }
    out
}

pub(super) fn search_sessions_in_dir(
    state_root: &Path,
    query: &str,
    filter_cwd: Option<&str>,
    cwd_to_project: &HashMap<String, (String, String)>,
    limit: usize,
) -> Vec<SessionSearchHit> {
    let needle = query.to_lowercase();
    let Ok(entries) = std::fs::read_dir(state_root) else {
        return Vec::new();
    };

    struct Candidate {
        dir: PathBuf,
        session_id: String,
        cwd: String,
        norm_cwd: String,
        title: String,
        updated_at: String,
        mtime_secs: u64,
    }

    let mut candidates = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let ws_path = dir.join("workspace.yaml");
        if !ws_path.is_file() {
            continue;
        }
        let (parsed_id, cwd, title, updated_at) = parse_workspace_yaml_meta(&ws_path);
        let session_id = if parsed_id.is_empty() {
            dir.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default()
        } else {
            parsed_id
        };
        if session_id.is_empty() {
            continue;
        }
        let norm_cwd = if cwd.is_empty() {
            String::new()
        } else {
            normalize_search_path(&cwd)
        };
        if let Some(target_cwd) = filter_cwd {
            if norm_cwd != target_cwd {
                continue;
            }
        }
        let mtime_secs = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        candidates.push(Candidate {
            dir,
            session_id,
            cwd,
            norm_cwd,
            title,
            updated_at,
            mtime_secs,
        });
    }

    candidates.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| b.mtime_secs.cmp(&a.mtime_secs))
    });

    let mut hits = Vec::new();
    for cand in candidates.into_iter().take(250) {
        if hits.len() >= limit {
            break;
        }
        let mut total_matches = 0usize;
        let mut best_role = String::new();
        let mut best_snippet = String::new();
        let mut best_ts = String::new();

        if !cand.title.is_empty() && cand.title.to_lowercase().contains(&needle) {
            total_matches += 1;
            best_role = "title".to_string();
            best_snippet = build_utf8_snippet(&cand.title, &needle);
            best_ts = cand.updated_at.clone();
        }

        let events_path = cand.dir.join("events.jsonl");
        if let Ok(file) = std::fs::File::open(&events_path) {
            let reader = BufReader::new(file);
            for line in reader.lines().map_while(std::result::Result::ok) {
                if !line.contains("user.message") && !line.contains("assistant.message") {
                    continue;
                }
                if !line.to_lowercase().contains(&needle) {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
                let role = match ev_type {
                    "user.message" => "user",
                    "assistant.message" => "assistant",
                    _ => continue,
                };
                let content = val
                    .get("data")
                    .and_then(|d| d.get("content"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if content.is_empty() || !content.to_lowercase().contains(&needle) {
                    continue;
                }
                total_matches += 1;
                if best_snippet.is_empty() || best_role == "title" {
                    best_role = role.to_string();
                    best_snippet = build_utf8_snippet(content, &needle);
                    best_ts = val
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .unwrap_or(&cand.updated_at)
                        .to_string();
                }
            }
        }

        if total_matches > 0 {
            let (project_id, project_name) = cwd_to_project
                .get(&cand.norm_cwd)
                .map(|(id, name)| (Some(id.clone()), Some(name.clone())))
                .unwrap_or((None, None));
            hits.push(SessionSearchHit {
                session_id: cand.session_id,
                title: if cand.title.is_empty() {
                    "(Untitled session)".to_string()
                } else {
                    cand.title
                },
                cwd: cand.cwd,
                project_id,
                project_name,
                updated_at: cand.updated_at,
                role: best_role,
                snippet: best_snippet,
                timestamp: best_ts,
                total_matches_in_session: total_matches,
            });
        }
    }

    hits
}
