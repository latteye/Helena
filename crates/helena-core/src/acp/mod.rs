mod accounts;
mod history;
mod peer_bridge;
mod process;
mod protocol;
mod quota;
mod types;

pub use accounts::{
    account_cache_key, accounts_match, list_copilot_accounts, normalize_copilot_host,
    set_active_copilot_account,
};
pub use process::{check_copilot_binary_status, resolve_copilot_binary};
pub use quota::fetch_copilot_account_usage;
pub use types::*;

use self::accounts::resolve_copilot_api_auth_for;
use self::peer_bridge::generate_bridge_secret;
use self::process::{
    build_copilot_command, build_enriched_path, is_rpc_timeout_error, ActiveProcess,
};
use self::protocol::{
    build_acp_prompt_blocks, finish_streaming_assistant, parse_config_options, push_timeline_item,
};
use self::types::{
    next_item_id, now_ms, PersistedSessionCache, MAX_CACHED_TIMELINE_ITEMS,
};
use crate::error::{HelenaError, Result};
use crate::model::CopilotAccountRef;
use crate::store::{expand_tilde, HelenaStore};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, Weak};
use std::thread;
use std::time::Duration;

const SESSION_TAB_SEP: &str = "::";

/// Extracts the owning project ID from a session key.
/// Primary tabs use `project_id`; additional workspace tabs use `project_id::tab_id`.
pub fn base_project_id(session_key: &str) -> &str {
    session_key
        .split_once(SESSION_TAB_SEP)
        .map(|(proj, _)| proj)
        .unwrap_or(session_key)
}

/// Splits a session key into `(project_id, Option<tab_id>)`.
pub fn parse_session_key(session_key: &str) -> (&str, Option<&str>) {
    match session_key.split_once(SESSION_TAB_SEP) {
        Some((proj, tab)) if !proj.is_empty() && !tab.is_empty() => (proj, Some(tab)),
        _ => (session_key, None),
    }
}

fn sanitize_cache_segment(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return None;
    }
    Some(
        trimmed
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                    c
                } else {
                    '_'
                }
            })
            .collect(),
    )
}

struct ProjectSessionEntry {
    snapshot: AgentSessionSnapshot,
    process: Option<Arc<ActiveProcess>>,
    generation: u64,
    silent_capture: Option<String>,
    replaying_history: bool,
}

type EventCallback = Arc<dyn Fn(AgentEventPayload) + Send + Sync>;

pub struct AgentHub {
    library_path: Mutex<PathBuf>,
    sessions: Mutex<HashMap<String, ProjectSessionEntry>>,
    cached_config_options: Mutex<HashMap<String, Vec<SessionConfigOption>>>,
    next_generation: AtomicU64,
    peer_hop_depth: Mutex<HashMap<String, u8>>,
    pub(super) event_callback: Mutex<Option<EventCallback>>,
    pub(super) bridge_port: AtomicU64,
    pub(super) bridge_secret: String,
    pub(super) bridge_started: AtomicBool,
    pub(super) active_bridge_conns: Arc<AtomicUsize>,
}

impl AgentHub {
    pub fn new(library_path: PathBuf) -> Arc<Self> {
        let secret = generate_bridge_secret();

        let hub = Arc::new(Self {
            library_path: Mutex::new(library_path),
            sessions: Mutex::new(HashMap::new()),
            cached_config_options: Mutex::new(HashMap::new()),
            next_generation: AtomicU64::new(1),
            peer_hop_depth: Mutex::new(HashMap::new()),
            event_callback: Mutex::new(None),
            bridge_port: AtomicU64::new(0),
            bridge_secret: secret,
            bridge_started: AtomicBool::new(false),
            active_bridge_conns: Arc::new(AtomicUsize::new(0)),
        });
        hub.ensure_peer_bridge_started();
        hub
    }

    fn lock_sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, ProjectSessionEntry>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_peer_hop_depth(&self) -> std::sync::MutexGuard<'_, HashMap<String, u8>> {
        self.peer_hop_depth.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_library_path(&self, path: PathBuf) {
        if let Ok(mut guard) = self.library_path.lock() {
            *guard = path;
        }
    }

    pub fn set_event_callback(&self, cb: EventCallback) {
        if let Ok(mut guard) = self.event_callback.lock() {
            *guard = Some(cb);
        }
    }

    pub(super) fn emit_snapshot(&self, snapshot: AgentSessionSnapshot) {
        let cb = self.event_callback.lock().ok().and_then(|g| g.clone());
        if let Some(cb) = cb {
            cb(AgentEventPayload {
                project_id: snapshot.project_id.clone(),
                snapshot,
            });
        }
    }

    pub(super) fn open_store(&self) -> Result<HelenaStore> {
        let path = self
            .library_path
            .lock()
            .map_err(|e| HelenaError::Acp(e.to_string()))?
            .clone();
        HelenaStore::open_or_init(&path)
    }


    pub(super) fn default_snapshot(project_id: &str, cwd: &str) -> AgentSessionSnapshot {
        AgentSessionSnapshot {
            project_id: project_id.to_string(),
            session_id: None,
            last_session_id: None,
            is_cached_preview: false,
            cwd: cwd.to_string(),
            status: AgentRunStatus::Stopped,
            agent_name: "GitHub Copilot".to_string(),
            agent_version: String::new(),
            active_account: None,
            steering_supported: false,
            config_options: Vec::new(),
            available_commands: Vec::new(),
            usage: None,
            timeline: Vec::new(),
            pending_permissions: Vec::new(),
            peer_inbox: Vec::new(),
            peer_policy: PeerPolicy::default(),
            active_tool_title: None,
            turn_started_at_ms: None,
            last_activity_ms: now_ms(),
            last_error: None,
        }
    }

    fn session_cache_path(&self, session_key: &str) -> Option<PathBuf> {
        let (proj_raw, tab_opt) = parse_session_key(session_key);
        let safe_proj = sanitize_cache_segment(proj_raw)?;
        let file_name = match tab_opt {
            Some(tab_raw) => {
                let safe_tab = sanitize_cache_segment(tab_raw)?;
                format!("{safe_proj}--tab--{safe_tab}.json")
            }
            None => format!("{safe_proj}.json"),
        };
        let lib = self.library_path.lock().ok()?.clone();
        Some(lib.join("sessions").join(file_name))
    }

    fn load_session_cache(&self, project_id: &str) -> Option<PersistedSessionCache> {
        let path = self.session_cache_path(project_id)?;
        let raw = std::fs::read_to_string(&path).ok()?;
        serde_json::from_str::<PersistedSessionCache>(&raw).ok()
    }

    pub(super) fn save_session_cache(&self, snap: &AgentSessionSnapshot) {
        let sid = snap
            .session_id
            .clone()
            .or_else(|| snap.last_session_id.clone());
        if sid.is_none() && snap.timeline.is_empty() {
            return;
        }
        let Some(path) = self.session_cache_path(&snap.project_id) else {
            return;
        };
        if let Some(parent) = path.parent() {
            if std::fs::create_dir_all(parent).is_err() {
                return;
            }
        }
        let start = snap.timeline.len().saturating_sub(MAX_CACHED_TIMELINE_ITEMS);
        let mut timeline: Vec<TimelineItem> = snap.timeline[start..].to_vec();
        for item in &mut timeline {
            if let TimelineItem::Assistant { streaming, .. } = item {
                *streaming = false;
            }
        }
        let cache = PersistedSessionCache {
            project_id: snap.project_id.clone(),
            last_session_id: sid,
            cwd: snap.cwd.clone(),
            agent_name: snap.agent_name.clone(),
            agent_version: snap.agent_version.clone(),
            saved_at_ms: now_ms(),
            timeline,
        };
        let Ok(payload) = serde_json::to_string_pretty(&cache) else {
            return;
        };
        let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
        if std::fs::write(&tmp, payload).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        } else {
            let _ = std::fs::remove_file(&tmp);
        }
    }

    fn config_options_cache_path(&self, account: Option<&CopilotAccountRef>) -> Option<PathBuf> {
        let lib = self.library_path.lock().ok()?.clone();
        let key = account_cache_key(account);
        if key == "default" {
            Some(lib.join("sessions").join("_default_config_options.json"))
        } else {
            Some(
                lib.join("sessions")
                    .join(format!("_config_options_{key}.json")),
            )
        }
    }

    fn load_cached_config_options(
        &self,
        account: Option<&CopilotAccountRef>,
    ) -> Vec<SessionConfigOption> {
        let key = account_cache_key(account);
        if let Ok(guard) = self.cached_config_options.lock() {
            if let Some(opts) = guard.get(&key) {
                if !opts.is_empty() {
                    return opts.clone();
                }
            }
        }
        let Some(path) = self.config_options_cache_path(account) else {
            return Vec::new();
        };
        let Ok(raw) = std::fs::read_to_string(&path) else {
            return Vec::new();
        };
        let Ok(opts) = serde_json::from_str::<Vec<SessionConfigOption>>(&raw) else {
            return Vec::new();
        };
        if !opts.is_empty() {
            if let Ok(mut guard) = self.cached_config_options.lock() {
                guard.insert(key, opts.clone());
            }
        }
        opts
    }

    pub(super) fn save_cached_config_options(
        &self,
        account: Option<&CopilotAccountRef>,
        opts: &[SessionConfigOption],
    ) {
        if opts.is_empty() {
            return;
        }
        let key = account_cache_key(account);
        if let Ok(mut guard) = self.cached_config_options.lock() {
            guard.insert(key, opts.to_vec());
        }
        let Some(path) = self.config_options_cache_path(account) else {
            return;
        };
        if let Some(parent) = path.parent() {
            if std::fs::create_dir_all(parent).is_err() {
                return;
            }
        }
        let Ok(payload) = serde_json::to_string_pretty(opts) else {
            return;
        };
        let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
        if std::fs::write(&tmp, payload).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        } else {
            let _ = std::fs::remove_file(&tmp);
        }
    }

    pub fn clear_session_cache(&self, project_id: &str) -> AgentSessionSnapshot {
        if let Some(path) = self.session_cache_path(project_id) {
            let _ = std::fs::remove_file(&path);
        }
        let snap = {
            let mut map = self.lock_sessions();
            if let Some(entry) = map.get_mut(project_id) {
                if entry.snapshot.is_cached_preview {
                    entry.snapshot.timeline.clear();
                    entry.snapshot.is_cached_preview = false;
                }
                entry.snapshot.last_session_id = entry.snapshot.session_id.clone();
                entry.snapshot.clone()
            } else {
                let cwd = self
                    .open_store()
                    .ok()
                    .and_then(|s| s.get_project(base_project_id(project_id)).ok())
                    .and_then(|p| p.workspace_path)
                    .unwrap_or_default();
                Self::default_snapshot(project_id, &cwd)
            }
        };
        self.emit_snapshot(snap.clone());
        snap
    }

    pub fn get_session_snapshot(&self, project_id: &str) -> AgentSessionSnapshot {
        if let Ok(map) = self.sessions.lock() {
            if let Some(entry) = map.get(project_id) {
                return entry.snapshot.clone();
            }
        }
        let cwd = self
            .open_store()
            .ok()
            .and_then(|s| s.get_project(base_project_id(project_id)).ok())
            .and_then(|p| p.workspace_path)
            .unwrap_or_default();
        let mut snap = Self::default_snapshot(project_id, &cwd);
        if let Some(cache) = self.load_session_cache(project_id) {
            snap.last_session_id = cache.last_session_id;
            if !cache.agent_name.is_empty() {
                snap.agent_name = cache.agent_name;
            }
            if !cache.agent_version.is_empty() {
                snap.agent_version = cache.agent_version;
            }
            if cache.saved_at_ms > 0 {
                snap.last_activity_ms = cache.saved_at_ms;
            }
            if !cache.timeline.is_empty() {
                snap.timeline = cache.timeline;
                snap.is_cached_preview = true;
            }
        }
        snap
    }

    pub fn list_all_status_badges(&self) -> Vec<ProjectAgentStatusBadge> {
        let Ok(map) = self.sessions.lock() else {
            return Vec::new();
        };
        map.values()
            .map(|e| ProjectAgentStatusBadge {
                project_id: e.snapshot.project_id.clone(),
                status: e.snapshot.status,
                pending_permission_count: e.snapshot.pending_permissions.len(),
                unread_peer_count: e.snapshot.peer_inbox.iter().filter(|m| !m.read).count(),
                active_tool_title: e.snapshot.active_tool_title.clone(),
                turn_started_at_ms: e.snapshot.turn_started_at_ms,
                last_activity_ms: e.snapshot.last_activity_ms,
            })
            .collect()
    }

    pub fn start_session(
        self: &Arc<Self>,
        project_id: &str,
        resume_session_id: Option<&str>,
    ) -> Result<AgentSessionSnapshot> {
        let store = self.open_store()?;
        let base_pid = base_project_id(project_id);
        let project = store.get_project(base_pid)?;
        let cwd = project
            .workspace_path
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                HelenaError::InvalidInput(
                    "Set a Workspace Directory for this project before starting an Agent session."
                        .into(),
                )
            })?;
        let cwd_path = expand_tilde(Path::new(&cwd));
        if !cwd_path.exists() {
            return Err(HelenaError::NotFound(format!(
                "Workspace directory does not exist: {cwd}"
            )));
        }
        let cwd = cwd_path.to_string_lossy().to_string();

        let copilot_bin = resolve_copilot_binary().ok_or_else(|| {
            HelenaError::Acp(
                "GitHub Copilot CLI (`copilot`) was not found on PATH or in ~/.local/bin / /opt/homebrew/bin."
                    .into(),
            )
        })?;

        let project_account_override = project.copilot_account.clone();
        let effective_account = self.resolve_effective_account(project_account_override.as_ref());

        // Reserve a generation slot atomically and extract any previous process so we NEVER
        // kill/wait while holding `self.sessions` and never spawn two processes concurrently.
        let my_gen = self.next_generation.fetch_add(1, Ordering::SeqCst);
        let (old_proc, starting) = {
            let mut map = self.lock_sessions();
            if let Some(existing) = map.get(project_id) {
                if existing.snapshot.status == AgentRunStatus::Starting {
                    return Err(HelenaError::Conflict(format!(
                        "Agent session for project '{project_id}' is already starting"
                    )));
                }
            }
            let (old_proc, prev_policy, prev_inbox, prev_last_sid) =
                if let Some(old) = map.remove(project_id) {
                    let prev_sid = old
                        .snapshot
                        .session_id
                        .clone()
                        .or(old.snapshot.last_session_id.clone());
                    (
                        old.process,
                        old.snapshot.peer_policy,
                        old.snapshot.peer_inbox,
                        prev_sid,
                    )
                } else {
                    let disk_sid = self
                        .load_session_cache(project_id)
                        .and_then(|c| c.last_session_id);
                    (None, PeerPolicy::default(), Vec::new(), disk_sid)
                };
            let mut starting = Self::default_snapshot(project_id, &cwd);
            starting.status = AgentRunStatus::Starting;
            starting.active_account = effective_account.clone();
            starting.last_session_id = prev_last_sid;
            starting.peer_policy = prev_policy;
            starting.peer_inbox = prev_inbox;
            map.insert(
                project_id.to_string(),
                ProjectSessionEntry {
                    snapshot: starting.clone(),
                    process: None,
                    generation: my_gen,
                    silent_capture: None,
                    replaying_history: false,
                },
            );
            (old_proc, starting)
        };
        if let Some(proc) = old_proc {
            proc.kill();
        }
        self.emit_snapshot(starting);

        let mut cmd = build_copilot_command(&copilot_bin);
        cmd.arg("--acp")
            .current_dir(&cwd_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(enriched_path) = build_enriched_path() {
            cmd.env("PATH", enriched_path);
        }

        if let Err(e) =
            self.apply_account_env_to_command(&mut cmd, project_account_override.as_ref())
        {
            self.mark_error_for_gen(project_id, my_gen, e.to_string());
            return Err(e);
        }

        let mut child = cmd.spawn().map_err(|e| {
            self.mark_error_for_gen(project_id, my_gen, format!("Failed to spawn copilot --acp: {e}"));
            HelenaError::Acp(format!("Failed to spawn copilot --acp: {e}"))
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to open ACP stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to open ACP stdout".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to open ACP stderr".into()))?;

        let stderr_tail = Arc::new(Mutex::new(VecDeque::with_capacity(32)));
        let stderr_clone = Arc::clone(&stderr_tail);
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(|r| r.ok()) {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                if let Ok(mut q) = stderr_clone.lock() {
                    if q.len() >= 30 {
                        q.pop_front();
                    }
                    q.push_back(t.to_string());
                }
            }
        });

        let last_activity_ms = Arc::new(AtomicU64::new(now_ms()));
        let proc_arc = Arc::new(ActiveProcess {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            next_id: AtomicU64::new(1),
            pending_rpc: Mutex::new(HashMap::new()),
            pending_server_requests: Mutex::new(HashMap::new()),
            stderr_tail,
            alive: Arc::new(AtomicBool::new(true)),
            last_activity_ms: Arc::clone(&last_activity_ms),
        });

        // Attach process only if our generation is still active; otherwise reap immediately.
        let attached = {
            let mut map = self.lock_sessions();
            if let Some(entry) = map.get_mut(project_id) {
                if entry.generation == my_gen && entry.snapshot.status == AgentRunStatus::Starting {
                    entry.process = Some(Arc::clone(&proc_arc));
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        if !attached {
            proc_arc.kill();
            return Err(HelenaError::Acp(
                "Agent session start was superseded or cancelled".into(),
            ));
        }

        let weak_hub: Weak<AgentHub> = Arc::downgrade(self);
        let weak_proc = Arc::downgrade(&proc_arc);
        let stdout_activity = Arc::clone(&last_activity_ms);
        let pid_owned = project_id.to_string();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(|r| r.ok()) {
                stdout_activity.store(now_ms(), Ordering::Relaxed);
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                let Some(hub) = weak_hub.upgrade() else {
                    break;
                };
                let Some(proc_ref) = weak_proc.upgrade() else {
                    break;
                };
                hub.handle_acp_line(&pid_owned, &proc_ref, val);
            }
            if let Some(hub) = weak_hub.upgrade() {
                hub.handle_process_exit(&pid_owned, &weak_proc);
            }
        });

        // 1. ACP initialize
        let init_res = proc_arc
            .call(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    },
                    "clientInfo": {
                        "name": "helena",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
                Duration::from_secs(20),
            )
            .inspect_err(|e| {
                self.mark_error_for_gen(project_id, my_gen, e.to_string());
                proc_arc.kill();
            })?;

        let agent_name = init_res
            .pointer("/agentInfo/title")
            .or_else(|| init_res.pointer("/agentInfo/name"))
            .and_then(|v| v.as_str())
            .unwrap_or("GitHub Copilot")
            .to_string();
        let agent_version = init_res
            .pointer("/agentInfo/version")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let steering_supported = init_res
            .pointer("/_meta/steering/supported")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        // 2. session/new OR session/load (with embedded Helena Peer Bridge MCP!)
        let mut mcp_servers = Vec::new();
        if let Some(url) = self.peer_bridge_url_for(base_pid) {
            mcp_servers.push(json!({
                "type": "http",
                "name": "helena-peers",
                "url": url,
                "headers": []
            }));
        }

        let session_res = if let Some(sid) = resume_session_id.filter(|s| !s.trim().is_empty()) {
            {
                let mut map = self.lock_sessions();
                if let Some(entry) = map.get_mut(project_id) {
                    if entry.generation == my_gen {
                        entry.replaying_history = true;
                    }
                }
            }
            proc_arc.call_with_activity(
                "session/load",
                json!({
                    "sessionId": sid,
                    "cwd": cwd,
                    "mcpServers": mcp_servers
                }),
                Some(Duration::from_secs(60)),
                Some(Duration::from_secs(300)),
            )
        } else {
            proc_arc.call_with_activity(
                "session/new",
                json!({
                    "cwd": cwd,
                    "mcpServers": mcp_servers
                }),
                Some(Duration::from_secs(60)),
                Some(Duration::from_secs(90)),
            )
        }
        .inspect_err(|e| {
            self.mark_error_for_gen(project_id, my_gen, e.to_string());
            proc_arc.kill();
        })?;

        let session_id = session_res
            .get("sessionId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| resume_session_id.map(|s| s.to_string()));

        let config_options = parse_config_options(session_res.get("configOptions"));
        if !config_options.is_empty() {
            self.save_cached_config_options(effective_account.as_ref(), &config_options);
        }

        let snap = {
            let mut map = self.lock_sessions();
            let Some(entry) = map.get_mut(project_id) else {
                drop(map);
                proc_arc.kill();
                return Err(HelenaError::Acp(
                    "Agent session was stopped while initializing".into(),
                ));
            };
            if entry.generation != my_gen {
                drop(map);
                proc_arc.kill();
                return Err(HelenaError::Acp(
                    "Agent session start was superseded".into(),
                ));
            }
            entry.replaying_history = false;
            finish_streaming_assistant(&mut entry.snapshot.timeline, None, None);
            entry.snapshot.active_tool_title = None;
            entry.snapshot.session_id = session_id.clone();
            if session_id.is_some() {
                entry.snapshot.last_session_id = session_id;
            }
            entry.snapshot.is_cached_preview = false;
            entry.snapshot.status = AgentRunStatus::Idle;
            entry.snapshot.agent_name = agent_name;
            entry.snapshot.agent_version = agent_version;
            entry.snapshot.active_account = effective_account;
            entry.snapshot.steering_supported = steering_supported;
            if !config_options.is_empty() {
                entry.snapshot.config_options = config_options;
            }
            entry.snapshot.last_error = None;
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };

        self.save_session_cache(&snap);
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub fn stop_session(&self, project_id: &str) -> AgentSessionSnapshot {
        // Extract process + session_id under lock, then perform `session/close` and `kill()`
        // OUTSIDE the lock so the stdout reader thread can never deadlock trying to lock `sessions`.
        let (proc_to_stop, session_id_to_close, snap) = {
            let mut map = self.lock_sessions();
            if let Some(entry) = map.get_mut(project_id) {
                let proc_ref = entry.process.take();
                let sid = entry.snapshot.session_id.clone();
                if sid.is_some() {
                    entry.snapshot.last_session_id = sid.clone();
                }
                entry.generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
                entry.replaying_history = false;
                entry.snapshot.status = AgentRunStatus::Stopped;
                entry.snapshot.pending_permissions.clear();
                entry.snapshot.active_tool_title = None;
                entry.snapshot.turn_started_at_ms = None;
                entry.snapshot.last_activity_ms = now_ms();
                finish_streaming_assistant(
                    &mut entry.snapshot.timeline,
                    Some("stopped".into()),
                    None,
                );
                (proc_ref, sid, entry.snapshot.clone())
            } else {
                (None, None, self.get_session_snapshot(project_id))
            }
        };
        if let Some(proc_ref) = proc_to_stop {
            if let Some(sid) = session_id_to_close {
                let _ = proc_ref.call(
                    "session/close",
                    json!({ "sessionId": sid }),
                    Duration::from_secs(2),
                );
            }
            proc_ref.kill();
        }
        self.save_session_cache(&snap);
        self.emit_snapshot(snap.clone());
        snap
    }

    /// Stop and remove a workspace tab session (used when closing a tab).
    /// Removes the entry from live sessions so closed tabs no longer appear in
    /// status badges, and deletes any persisted disk cache for that tab.
    pub fn close_session_tab(&self, session_key: &str) {
        let (proc_to_stop, session_id_to_close, snap) = {
            let mut map = self.lock_sessions();
            if let Some(mut entry) = map.remove(session_key) {
                let proc_ref = entry.process.take();
                let sid = entry.snapshot.session_id.clone();
                entry.generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
                entry.replaying_history = false;
                entry.snapshot.status = AgentRunStatus::Stopped;
                entry.snapshot.pending_permissions.clear();
                entry.snapshot.active_tool_title = None;
                entry.snapshot.turn_started_at_ms = None;
                entry.snapshot.last_activity_ms = now_ms();
                finish_streaming_assistant(
                    &mut entry.snapshot.timeline,
                    Some("stopped".into()),
                    None,
                );
                (proc_ref, sid, Some(entry.snapshot))
            } else {
                (None, None, None)
            }
        };
        if let Some(proc_ref) = proc_to_stop {
            if let Some(sid) = session_id_to_close {
                let _ = proc_ref.call(
                    "session/close",
                    json!({ "sessionId": sid }),
                    Duration::from_secs(2),
                );
            }
            proc_ref.kill();
        }
        if let Some(path) = self.session_cache_path(session_key) {
            let _ = std::fs::remove_file(&path);
        }
        if let Some(snap) = snap {
            self.emit_snapshot(snap);
        }
    }

    pub fn shutdown_all(&self) {
        let (procs, snaps): (Vec<Arc<ActiveProcess>>, Vec<AgentSessionSnapshot>) = {
            if let Ok(mut map) = self.sessions.lock() {
                let mut procs = Vec::new();
                let mut snaps = Vec::new();
                for (_, mut entry) in map.drain() {
                    finish_streaming_assistant(
                        &mut entry.snapshot.timeline,
                        Some("stopped".into()),
                        None,
                    );
                    snaps.push(entry.snapshot);
                    if let Some(p) = entry.process {
                        procs.push(p);
                    }
                }
                (procs, snaps)
            } else {
                (Vec::new(), Vec::new())
            }
        };
        for snap in &snaps {
            self.save_session_cache(snap);
        }
        for proc_ref in procs {
            proc_ref.kill();
        }
    }

    pub fn set_config_option(
        &self,
        project_id: &str,
        config_id: &str,
        value: &str,
    ) -> Result<AgentSessionSnapshot> {
        let (proc_ref, session_id) = self.require_session_process(project_id)?;
        let res = proc_ref.call(
            "session/set_config_option",
            json!({
                "sessionId": session_id,
                "configId": config_id,
                "value": value
            }),
            Duration::from_secs(15),
        )?;
        let opts = parse_config_options(res.get("configOptions"));
        let snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .get_mut(project_id)
                .ok_or_else(|| HelenaError::NotFound(format!("Session for {project_id}")))?;
            if !opts.is_empty() {
                entry.snapshot.config_options = opts.clone();
            }
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };
        if !opts.is_empty() {
            self.save_cached_config_options(snap.active_account.as_ref(), &opts);
        }
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    fn resolve_project_account_override(&self, project_id: &str) -> Option<CopilotAccountRef> {
        self.open_store()
            .ok()
            .and_then(|store| store.get_project(base_project_id(project_id)).ok())
            .and_then(|p| p.copilot_account)
    }

    fn resolve_effective_account(
        &self,
        project_override: Option<&CopilotAccountRef>,
    ) -> Option<CopilotAccountRef> {
        if let Some(pinned) = project_override {
            let login = pinned.login.trim();
            if !login.is_empty() {
                return Some(CopilotAccountRef {
                    login: login.to_string(),
                    host: normalize_copilot_host(&pinned.host),
                });
            }
        }
        list_copilot_accounts().ok().and_then(|s| s.active)
    }

    /// Apply per-project Copilot account credentials to a `copilot --acp` subprocess.
    ///
    /// When the project follows the global account—or is pinned to the same account as
    /// `lastLoggedInUser` and no external env token overrides it—we intentionally avoid
    /// reading macOS Keychain from Helena so `copilot` authenticates natively with its own ACL.
    fn apply_account_env_to_command(
        &self,
        cmd: &mut std::process::Command,
        project_override: Option<&CopilotAccountRef>,
    ) -> Result<()> {
        let Some(pinned) = project_override else {
            return Ok(());
        };
        let login = pinned.login.trim();
        if login.is_empty() {
            return Ok(());
        }
        let normalized = CopilotAccountRef {
            login: login.to_string(),
            host: normalize_copilot_host(&pinned.host),
        };
        let accounts_state = list_copilot_accounts().ok();
        let matches_global = accounts_state
            .as_ref()
            .and_then(|s| s.active.as_ref())
            .map(|a| accounts_match(a, &normalized))
            .unwrap_or(false);
        let env_override_active = accounts_state
            .as_ref()
            .and_then(|s| s.env_override_var.as_ref())
            .is_some();

        if matches_global && !env_override_active {
            return Ok(());
        }

        let (token, _endpoint, _resolved) = resolve_copilot_api_auth_for(Some(&normalized))?;
        cmd.env("COPILOT_GITHUB_TOKEN", &token);
        if normalized.host != "https://github.com" {
            cmd.env("COPILOT_GH_HOST", &normalized.host);
        }
        Ok(())
    }

    fn stop_session_for_account_switch(&self, project_id: &str) {
        let (proc_to_stop, session_id_to_close, snap) = {
            let mut map = self.lock_sessions();
            let Some(entry) = map.get_mut(project_id) else {
                return;
            };
            let proc_ref = entry.process.take();
            let sid = entry.snapshot.session_id.clone();
            if sid.is_some() {
                entry.snapshot.last_session_id = sid.clone();
            }
            entry.generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
            entry.replaying_history = false;
            entry.snapshot.status = AgentRunStatus::Stopped;
            entry.snapshot.active_account = None;
            entry.snapshot.config_options.clear();
            entry.snapshot.pending_permissions.clear();
            entry.snapshot.active_tool_title = None;
            entry.snapshot.turn_started_at_ms = None;
            entry.snapshot.last_activity_ms = now_ms();
            finish_streaming_assistant(
                &mut entry.snapshot.timeline,
                Some("account-switched".into()),
                None,
            );
            (proc_ref, sid, entry.snapshot.clone())
        };
        if let Some(proc_ref) = proc_to_stop {
            if let Some(sid) = session_id_to_close {
                let _ = proc_ref.call(
                    "session/close",
                    json!({ "sessionId": sid }),
                    Duration::from_secs(2),
                );
            }
            proc_ref.kill();
        }
        self.save_session_cache(&snap);
        self.emit_snapshot(snap);
    }

    /// Classify live sessions affected by a global Copilot account switch.
    /// Projects pinned to their own `copilot_account` are left completely untouched.
    fn classify_sessions_for_global_switch(&self) -> (Vec<(String, Option<String>)>, Vec<String>) {
        let pinned_ids: std::collections::HashSet<String> = self
            .open_store()
            .ok()
            .and_then(|s| s.list_projects().ok())
            .map(|projects| {
                projects
                    .into_iter()
                    .filter(|p| p.copilot_account.is_some())
                    .map(|p| p.id)
                    .collect()
            })
            .unwrap_or_default();

        let mut to_restart = Vec::new();
        let mut skipped_busy = Vec::new();
        let map = self.lock_sessions();
        for (pid, entry) in map.iter() {
            if entry.process.is_none() || pinned_ids.contains(base_project_id(pid)) {
                continue;
            }
            match entry.snapshot.status {
                AgentRunStatus::Working
                | AgentRunStatus::AwaitingPermission
                | AgentRunStatus::Starting => {
                    skipped_busy.push(pid.clone());
                }
                AgentRunStatus::Idle | AgentRunStatus::Error | AgentRunStatus::Stopped => {
                    let resume_sid = entry
                        .snapshot
                        .session_id
                        .clone()
                        .or_else(|| entry.snapshot.last_session_id.clone());
                    to_restart.push((pid.clone(), resume_sid));
                }
            }
        }
        to_restart.sort_by(|a, b| a.0.cmp(&b.0));
        skipped_busy.sort();
        (to_restart, skipped_busy)
    }

    fn restart_project_after_account_switch(
        self: &Arc<Self>,
        project_id: String,
        resume_sid: Option<String>,
    ) {
        self.stop_session_for_account_switch(&project_id);
        let hub = Arc::clone(self);
        thread::spawn(move || {
            let res = hub.start_session(&project_id, resume_sid.as_deref());
            if res.is_err() && resume_sid.is_some() {
                let _ = hub.start_session(&project_id, None);
            }
        });
    }

    /// Switch the global Copilot CLI active account (`~/.copilot/config.json` `lastLoggedInUser`).
    /// Idle connected sessions following the global account are restarted automatically;
    /// busy sessions (in-flight turn / permission prompt) are protected and returned in
    /// `skipped_busy_projects`; project-pinned sessions are untouched.
    pub fn switch_global_account(
        self: &Arc<Self>,
        target: &CopilotAccountRef,
    ) -> Result<CopilotAccountSwitchResult> {
        let state = set_active_copilot_account(target)?;
        let (to_restart, skipped_busy_projects) = self.classify_sessions_for_global_switch();
        let mut restarted_projects = Vec::with_capacity(to_restart.len());
        for (pid, resume_sid) in to_restart {
            restarted_projects.push(pid.clone());
            self.restart_project_after_account_switch(pid, resume_sid);
        }
        Ok(CopilotAccountSwitchResult {
            state,
            restarted_projects,
            skipped_busy_projects,
        })
    }

    /// Bind (or unbind with `None`) a specific Copilot account to a single project.
    /// Restarts the project's live session if idle and running under a different account;
    /// leaves busy turns running and reports them in `skipped_busy_projects`.
    pub fn set_project_account(
        self: &Arc<Self>,
        project_id: &str,
        account: Option<CopilotAccountRef>,
    ) -> Result<CopilotAccountSwitchResult> {
        let normalized = match account {
            Some(acc) => {
                let login = acc.login.trim();
                if login.is_empty() {
                    None
                } else {
                    Some(CopilotAccountRef {
                        login: login.to_string(),
                        host: normalize_copilot_host(&acc.host),
                    })
                }
            }
            None => None,
        };

        let base_pid = base_project_id(project_id);
        let store = self.open_store()?;
        let mut project = store.get_project(base_pid)?;
        project.copilot_account = normalized.clone();
        store.save_project(project)?;

        let state = list_copilot_accounts()?;
        let new_effective = normalized.or_else(|| state.active.clone());

        let actions: Vec<(String, bool, Option<String>)> = {
            let map = self.lock_sessions();
            let mut list = Vec::new();
            for (session_key, entry) in map.iter() {
                if base_project_id(session_key) != base_pid {
                    continue;
                }
                if entry.process.is_none() {
                    continue;
                }
                let same_account = match (&entry.snapshot.active_account, &new_effective) {
                    (Some(cur), Some(next)) => accounts_match(cur, next),
                    (None, None) => true,
                    _ => false,
                };
                if same_account {
                    continue;
                }
                match entry.snapshot.status {
                    AgentRunStatus::Working
                    | AgentRunStatus::AwaitingPermission
                    | AgentRunStatus::Starting => {
                        list.push((session_key.clone(), true, None));
                    }
                    AgentRunStatus::Idle | AgentRunStatus::Error | AgentRunStatus::Stopped => {
                        let resume_sid = entry
                            .snapshot
                            .session_id
                            .clone()
                            .or_else(|| entry.snapshot.last_session_id.clone());
                        list.push((session_key.clone(), false, resume_sid));
                    }
                }
            }
            list.sort_by(|a, b| a.0.cmp(&b.0));
            list
        };

        let mut restarted_projects = Vec::new();
        let mut skipped_busy_projects = Vec::new();
        for (session_key, is_busy, resume_sid) in actions {
            if is_busy {
                skipped_busy_projects.push(session_key);
            } else {
                restarted_projects.push(session_key.clone());
                self.restart_project_after_account_switch(session_key, resume_sid);
            }
        }

        Ok(CopilotAccountSwitchResult {
            state,
            restarted_projects,
            skipped_busy_projects,
        })
    }

    pub fn fetch_account_usage_for_project(
        &self,
        project_id: Option<&str>,
    ) -> Result<CopilotAccountUsage> {
        let project_override = project_id.and_then(|pid| self.resolve_project_account_override(pid));
        fetch_copilot_account_usage(project_override.as_ref())
    }

    /// Return available ACP config options (Model, Reasoning Effort, Mode, etc.)
    /// even before a project session has started:
    /// 1. Live session's config_options for `project_id` if non-empty.
    /// 2. Any other live session's config_options sharing the same effective Copilot account,
    ///    or the per-account on-disk/in-memory cache.
    /// 3. One-shot cold ACP probe (`initialize` -> `session/new` -> `session/close`)
    ///    which populates the per-account cache for instant subsequent opens.
    pub fn get_config_options(
        &self,
        project_id: &str,
        fallback_cwd: &Path,
    ) -> Result<Vec<SessionConfigOption>> {
        let project_override = self.resolve_project_account_override(project_id);
        let effective_account = self.resolve_effective_account(project_override.as_ref());

        {
            let map = self.lock_sessions();
            if let Some(entry) = map.get(project_id) {
                if !entry.snapshot.config_options.is_empty() {
                    return Ok(entry.snapshot.config_options.clone());
                }
            }
            for entry in map.values() {
                if entry.snapshot.config_options.is_empty() {
                    continue;
                }
                let account_matches = match (&entry.snapshot.active_account, &effective_account) {
                    (Some(a), Some(b)) => accounts_match(a, b),
                    (None, None) => true,
                    _ => false,
                };
                if account_matches {
                    let opts = entry.snapshot.config_options.clone();
                    drop(map);
                    self.save_cached_config_options(effective_account.as_ref(), &opts);
                    return Ok(opts);
                }
            }
        }

        let cached = self.load_cached_config_options(effective_account.as_ref());
        if !cached.is_empty() {
            return Ok(cached);
        }

        let opts = self.probe_config_options_cold(fallback_cwd, project_override.as_ref())?;
        if !opts.is_empty() {
            self.save_cached_config_options(effective_account.as_ref(), &opts);
        }
        Ok(opts)
    }

    fn probe_config_options_cold(
        &self,
        cwd: &Path,
        project_override: Option<&CopilotAccountRef>,
    ) -> Result<Vec<SessionConfigOption>> {
        let cwd_path = if cwd.is_dir() {
            cwd.to_path_buf()
        } else {
            std::env::temp_dir()
        };
        let copilot_bin = resolve_copilot_binary().ok_or_else(|| {
            HelenaError::Acp(
                "GitHub Copilot CLI (`copilot`) was not found on PATH or in ~/.local/bin / /opt/homebrew/bin."
                    .into(),
            )
        })?;

        let mut cmd = build_copilot_command(&copilot_bin);
        cmd.arg("--acp")
            .current_dir(&cwd_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(enriched_path) = build_enriched_path() {
            cmd.env("PATH", enriched_path);
        }
        self.apply_account_env_to_command(&mut cmd, project_override)?;

        let mut child = cmd
            .spawn()
            .map_err(|e| HelenaError::Acp(format!("Failed to launch copilot --acp: {e}")))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to capture stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HelenaError::Acp("Failed to capture stdout".into()))?;

        let (tx, rx) = mpsc::channel::<Value>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(|l| l.ok()) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
                    if v.get("id").is_some()
                        && (v.get("result").is_some() || v.get("error").is_some())
                    {
                        let _ = tx.send(v);
                    }
                }
            }
        });

        let wait_resp = |rx: &mpsc::Receiver<Value>,
                         id: u64,
                         timeout: Duration|
         -> Result<Value> {
            let deadline = std::time::Instant::now() + timeout;
            loop {
                let rem = deadline.saturating_duration_since(std::time::Instant::now());
                if rem.is_zero() {
                    return Err(HelenaError::Acp(
                        "Timed out probing Copilot CLI config options".into(),
                    ));
                }
                let msg = rx
                    .recv_timeout(rem)
                    .map_err(|_| HelenaError::Acp("Copilot CLI probe closed early".into()))?;
                if msg.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    if let Some(err) = msg.get("error") {
                        let emsg = err
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("ACP error");
                        return Err(HelenaError::Acp(emsg.to_string()));
                    }
                    return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        };

        let result = (|| -> Result<Vec<SessionConfigOption>> {
            let init_req = json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "Helena", "version": env!("CARGO_PKG_VERSION") }
                }
            });
            writeln!(stdin, "{init_req}")
                .and_then(|_| stdin.flush())
                .map_err(|e| HelenaError::Acp(format!("ACP probe write failed: {e}")))?;
            let _ = wait_resp(&rx, 1, Duration::from_secs(15))?;

            let new_req = json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "session/new",
                "params": {
                    "cwd": cwd_path.to_string_lossy().to_string(),
                    "mcpServers": []
                }
            });
            writeln!(stdin, "{new_req}")
                .and_then(|_| stdin.flush())
                .map_err(|e| HelenaError::Acp(format!("ACP probe session/new failed: {e}")))?;
            let res = wait_resp(&rx, 2, Duration::from_secs(20))?;
            let opts = parse_config_options(res.get("configOptions"));

            if let Some(sid) = res.get("sessionId").and_then(|v| v.as_str()) {
                let close_req = json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "session/close",
                    "params": { "sessionId": sid }
                });
                let _ = writeln!(stdin, "{close_req}").and_then(|_| stdin.flush());
                let _ = wait_resp(&rx, 3, Duration::from_secs(3));
            }
            Ok(opts)
        })();

        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        result
    }

    /// Execute a built-in slash command (e.g. `/usage`, `/context`, `/mcp list`,
    /// `/mcp enable <name>`) against an idle ACP session and capture its text
    /// output without polluting the chat timeline.
    pub fn run_silent_slash_command(&self, project_id: &str, command: &str) -> Result<String> {
        let trimmed = command.trim().to_string();
        if !trimmed.starts_with('/') || trimmed.len() < 2 {
            return Err(HelenaError::InvalidInput(
                "Silent command must be a slash command (e.g. /usage, /mcp list)".into(),
            ));
        }

        let (proc_ref, session_id) = {
            let mut map = self.lock_sessions();
            let entry = map
                .get_mut(project_id)
                .ok_or_else(|| HelenaError::Acp("Agent session is not running".into()))?;
            if entry.snapshot.status != AgentRunStatus::Idle {
                return Err(HelenaError::Acp(
                    "Agent is currently busy; try again when idle".into(),
                ));
            }
            if entry.silent_capture.is_some() {
                return Err(HelenaError::Acp(
                    "Another inspection command is already running".into(),
                ));
            }
            let proc_ref = entry
                .process
                .as_ref()
                .filter(|p| p.alive.load(Ordering::SeqCst))
                .cloned()
                .ok_or_else(|| HelenaError::Acp("Agent process is not alive".into()))?;
            let session_id = entry
                .snapshot
                .session_id
                .clone()
                .ok_or_else(|| HelenaError::Acp("Agent session has no active sessionId".into()))?;
            entry.silent_capture = Some(String::new());
            (proc_ref, session_id)
        };

        let call_res = proc_ref.call(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": trimmed }]
            }),
            Duration::from_secs(20),
        );
        if is_rpc_timeout_error(&call_res) && proc_ref.alive.load(Ordering::SeqCst) {
            proc_ref.cancel_all_server_requests();
            let _ = proc_ref.notify("session/cancel", json!({ "sessionId": session_id }));
        }

        let captured = {
            let mut map = self.lock_sessions();
            map.get_mut(project_id)
                .and_then(|e| e.silent_capture.take())
                .unwrap_or_default()
        };

        call_res?;
        Ok(captured.trim().to_string())
    }

    pub fn send_prompt_async(
        self: &Arc<Self>,
        project_id: &str,
        text: String,
        from_peer_project: Option<String>,
    ) -> Result<AgentSessionSnapshot> {
        self.send_prompt_with_attachments(project_id, text, Vec::new(), from_peer_project)
    }

    pub fn send_prompt_with_attachments(
        self: &Arc<Self>,
        project_id: &str,
        text: String,
        attachments: Vec<PromptAttachment>,
        from_peer_project: Option<String>,
    ) -> Result<AgentSessionSnapshot> {
        let trimmed = text.trim().to_string();
        if trimmed.is_empty() && attachments.is_empty() {
            return Err(HelenaError::InvalidInput("Prompt cannot be empty".into()));
        }
        let (proc_ref, session_id) = self.require_session_process(project_id)?;

        let (snap, prompt_blocks) = {
            let mut map = self.lock_sessions();
            let entry = map
                .get_mut(project_id)
                .ok_or_else(|| HelenaError::NotFound(format!("Session for {project_id}")))?;
            if entry.silent_capture.is_some() {
                return Err(HelenaError::Acp(
                    "An inspection command is finishing; please retry in a moment".into(),
                ));
            }

            let workspace_root = PathBuf::from(&entry.snapshot.cwd);
            let (blocks, previews) =
                build_acp_prompt_blocks(&trimmed, &attachments, &workspace_root);

            push_timeline_item(
                &mut entry.snapshot.timeline,
                TimelineItem::User {
                    id: next_item_id("usr"),
                    text: trimmed.clone(),
                    timestamp_ms: now_ms(),
                    from_peer_project,
                    attachments: previews,
                },
            );
            // Prepare streaming assistant slot if not already streaming (steering appends cleanly).
            let already_streaming = matches!(
                entry.snapshot.timeline.last(),
                Some(TimelineItem::Assistant { streaming: true, .. })
            );
            if !already_streaming {
                push_timeline_item(
                    &mut entry.snapshot.timeline,
                    TimelineItem::Assistant {
                        id: next_item_id("ast"),
                        text: String::new(),
                        thought: String::new(),
                        tool_calls: Vec::new(),
                        timestamp_ms: now_ms(),
                        stop_reason: None,
                        usage: None,
                        streaming: true,
                    },
                );
            }
            entry.snapshot.status = AgentRunStatus::Working;
            entry.snapshot.turn_started_at_ms = Some(now_ms());
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.last_error = None;
            (entry.snapshot.clone(), blocks)
        };
        self.emit_snapshot(snap.clone());

        let hub_clone = Arc::clone(self);
        let pid = project_id.to_string();
        let proc_for_finish = Arc::clone(&proc_ref);
        thread::spawn(move || {
            // ACP v1 defines no wall-clock limit on `session/prompt`: a single
            // prompt turn spans all tool calls, sub-agents, and permission
            // prompts until completion, user `session/cancel`, or process exit.
            let res = proc_ref.call_with_activity(
                "session/prompt",
                json!({
                    "sessionId": session_id,
                    "prompt": prompt_blocks
                }),
                None,
                None,
            );
            hub_clone.finish_prompt_turn(&pid, &proc_for_finish, res);
        });

        Ok(snap)
    }

    pub(super) fn send_prompt_blocking(
        self: &Arc<Self>,
        project_id: &str,
        text: String,
        from_peer_project: Option<String>,
        hop_depth: Option<u8>,
        timeout: Duration,
    ) -> Result<String> {
        let (proc_ref, session_id) = self.require_session_process(project_id)?;

        let assistant_id = next_item_id("ast");
        let snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .get_mut(project_id)
                .ok_or_else(|| HelenaError::NotFound(format!("Session for {project_id}")))?;
            if matches!(
                entry.snapshot.status,
                AgentRunStatus::Working | AgentRunStatus::AwaitingPermission
            ) {
                return Err(HelenaError::Conflict(format!(
                    "Target project '{project_id}' is currently busy; use notify mode (wait_for_reply=false) instead."
                )));
            }
            push_timeline_item(
                &mut entry.snapshot.timeline,
                TimelineItem::User {
                    id: next_item_id("usr"),
                    text: text.clone(),
                    timestamp_ms: now_ms(),
                    from_peer_project,
                    attachments: Vec::new(),
                },
            );
            push_timeline_item(
                &mut entry.snapshot.timeline,
                TimelineItem::Assistant {
                    id: assistant_id.clone(),
                    text: String::new(),
                    thought: String::new(),
                    tool_calls: Vec::new(),
                    timestamp_ms: now_ms(),
                    stop_reason: None,
                    usage: None,
                    streaming: true,
                },
            );
            entry.snapshot.status = AgentRunStatus::Working;
            entry.snapshot.turn_started_at_ms = Some(now_ms());
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };

        // Install hop-depth guard ONLY after passing the busy check so a rejected concurrent
        // call can never clear an active peer turn's hop depth.
        struct HopDepthGuard<'a> {
            hub: &'a AgentHub,
            project_id: String,
            previous: Option<u8>,
            active: bool,
        }
        impl Drop for HopDepthGuard<'_> {
            fn drop(&mut self) {
                if !self.active {
                    return;
                }
                if let Ok(mut guard) = self.hub.peer_hop_depth.lock() {
                    if let Some(prev) = self.previous {
                        guard.insert(self.project_id.clone(), prev);
                    } else {
                        guard.remove(&self.project_id);
                    }
                }
            }
        }
        let _hop_guard = if let Some(depth) = hop_depth {
            let previous = self
                .peer_hop_depth
                .lock()
                .ok()
                .and_then(|mut g| g.insert(project_id.to_string(), depth));
            HopDepthGuard {
                hub: self,
                project_id: project_id.to_string(),
                previous,
                active: true,
            }
        } else {
            HopDepthGuard {
                hub: self,
                project_id: String::new(),
                previous: None,
                active: false,
            }
        };

        self.emit_snapshot(snap);

        let res = proc_ref.call_with_activity(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": text }]
            }),
            Some(timeout),
            None,
        );
        if is_rpc_timeout_error(&res) && proc_ref.alive.load(Ordering::SeqCst) {
            proc_ref.cancel_all_server_requests();
            let _ = proc_ref.notify("session/cancel", json!({ "sessionId": session_id }));
        }
        self.finish_prompt_turn(
            project_id,
            &proc_ref,
            res.as_ref().cloned().map_err(|e| HelenaError::Acp(e.to_string())),
        );

        res?;

        let map = self.lock_sessions();
        let reply = map
            .get(project_id)
            .and_then(|e| {
                e.snapshot.timeline.iter().rev().find_map(|item| match item {
                    TimelineItem::Assistant { id, text, .. } if id == &assistant_id => {
                        Some(text.clone())
                    }
                    _ => None,
                })
            })
            .unwrap_or_default();
        Ok(reply)
    }

    fn finish_prompt_turn(
        &self,
        project_id: &str,
        expected_proc: &Arc<ActiveProcess>,
        res: Result<Value>,
    ) {
        let snap = {
            let mut map = self.lock_sessions();
            let Some(entry) = map.get_mut(project_id) else {
                return;
            };
            // Ignore late turn completion from a stopped or superseded process.
            let is_same = entry
                .process
                .as_ref()
                .map(|p| Arc::ptr_eq(p, expected_proc))
                .unwrap_or(false);
            if !is_same {
                return;
            }
            entry.snapshot.active_tool_title = None;
            entry.snapshot.turn_started_at_ms = None;
            entry.snapshot.last_activity_ms = now_ms();
            match res {
                Ok(val) => {
                    let stop_reason = val
                        .get("stopReason")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let usage = val.get("usage").map(|u| TurnUsage {
                        input_tokens: u.get("inputTokens").and_then(|v| v.as_u64()).unwrap_or(0),
                        output_tokens: u.get("outputTokens").and_then(|v| v.as_u64()).unwrap_or(0),
                        total_tokens: u.get("totalTokens").and_then(|v| v.as_u64()).unwrap_or(0),
                        cached_read_tokens: u
                            .get("cachedReadTokens")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0),
                    });
                    finish_streaming_assistant(&mut entry.snapshot.timeline, stop_reason, usage);
                    if entry.snapshot.status != AgentRunStatus::Stopped {
                        entry.snapshot.status = AgentRunStatus::Idle;
                    }
                }
                Err(e) => {
                    finish_streaming_assistant(
                        &mut entry.snapshot.timeline,
                        Some("error".into()),
                        None,
                    );
                    push_timeline_item(
                        &mut entry.snapshot.timeline,
                        TimelineItem::System {
                            id: next_item_id("sys"),
                            level: "error".into(),
                            text: e.to_string(),
                            timestamp_ms: now_ms(),
                        },
                    );
                    entry.snapshot.last_error = Some(e.to_string());
                    if entry.snapshot.status != AgentRunStatus::Stopped {
                        entry.snapshot.status = AgentRunStatus::Idle;
                    }
                }
            }
            entry.snapshot.clone()
        };
        self.save_session_cache(&snap);
        self.emit_snapshot(snap);
    }

    pub fn cancel_turn(&self, project_id: &str) -> Result<AgentSessionSnapshot> {
        let (proc_ref, session_id) = self.require_session_process(project_id)?;
        proc_ref.cancel_all_server_requests();
        let _ = proc_ref.notify("session/cancel", json!({ "sessionId": session_id }));
        let snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .get_mut(project_id)
                .ok_or_else(|| HelenaError::NotFound(format!("Session for {project_id}")))?;
            entry.snapshot.pending_permissions.clear();
            entry.snapshot.active_tool_title = None;
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    pub fn respond_permission(
        &self,
        project_id: &str,
        request_id: &str,
        option_id: Option<&str>,
    ) -> Result<AgentSessionSnapshot> {
        let (proc_ref, _) = self.require_process(project_id)?;
        let outcome = match option_id {
            Some(oid) if !oid.is_empty() => json!({
                "outcome": { "outcome": "selected", "optionId": oid }
            }),
            _ => json!({
                "outcome": { "outcome": "cancelled" }
            }),
        };
        proc_ref.respond_to_server_request(request_id, outcome)?;

        let snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .get_mut(project_id)
                .ok_or_else(|| HelenaError::NotFound(format!("Session for {project_id}")))?;
            entry
                .snapshot
                .pending_permissions
                .retain(|p| p.request_id != request_id);
            if entry.snapshot.pending_permissions.is_empty()
                && entry.snapshot.status == AgentRunStatus::AwaitingPermission
            {
                entry.snapshot.status = AgentRunStatus::Working;
            }
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };
        self.emit_snapshot(snap.clone());
        Ok(snap)
    }

    fn require_process(&self, project_id: &str) -> Result<(Arc<ActiveProcess>, String)> {
        let map = self.lock_sessions();
        let entry = map.get(project_id).ok_or_else(|| {
            HelenaError::Acp(format!("No active Agent session for project '{project_id}'"))
        })?;
        let proc_ref = entry.process.clone().ok_or_else(|| {
            HelenaError::Acp(format!("Agent session for project '{project_id}' is stopped"))
        })?;
        if !proc_ref.alive.load(Ordering::SeqCst) {
            return Err(HelenaError::Acp(format!(
                "Agent session for project '{project_id}' has exited"
            )));
        }
        Ok((proc_ref, entry.snapshot.cwd.clone()))
    }

    fn require_session_process(&self, project_id: &str) -> Result<(Arc<ActiveProcess>, String)> {
        let map = self.lock_sessions();
        let entry = map.get(project_id).ok_or_else(|| {
            HelenaError::Acp(format!("No active Agent session for project '{project_id}'"))
        })?;
        let proc_ref = entry.process.clone().ok_or_else(|| {
            HelenaError::Acp(format!("Agent session for project '{project_id}' is stopped"))
        })?;
        let sid = entry.snapshot.session_id.clone().ok_or_else(|| {
            HelenaError::Acp(format!(
                "Agent session for project '{project_id}' is still initializing"
            ))
        })?;
        if !proc_ref.alive.load(Ordering::SeqCst) {
            return Err(HelenaError::Acp(format!(
                "Agent session for project '{project_id}' has exited"
            )));
        }
        Ok((proc_ref, sid))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::history::{normalize_search_path, search_sessions_in_dir};
    use super::peer_bridge::execute_peer_tool;
    use super::protocol::parse_remote_sessions;
    use super::quota::{extract_copilot_endpoint_from_keychain_meta, parse_copilot_account_usage};
    use crate::model::{AgentClient, ProjectProfile};
    use tempfile::tempdir;

    #[test]
    fn peer_bridge_lists_observes_and_relays_messages() {
        let tmp = tempdir().unwrap();
        let store = HelenaStore::open_or_init(tmp.path()).unwrap();
        store
            .save_project(ProjectProfile {
                id: "proj-api".into(),
                name: "API Service".into(),
                description: "Backend".into(),
                workspace_path: None,
                development_branch: Some("feat/v2".into()),
                clients: vec![AgentClient::GithubCopilot],
                skills: vec![],
                mcps: vec![],
                global_instructions: vec![],
                repos: vec![],
                sync_mode: None,
                copilot_account: None,
            })
            .unwrap();
        store
            .save_project(ProjectProfile {
                id: "proj-web".into(),
                name: "Web Client".into(),
                description: "Frontend".into(),
                workspace_path: None,
                development_branch: Some("feat/ui".into()),
                clients: vec![AgentClient::GithubCopilot],
                skills: vec![],
                mcps: vec![],
                global_instructions: vec![],
                repos: vec![],
                sync_mode: None,
                copilot_account: None,
            })
            .unwrap();

        let hub = AgentHub::new(tmp.path().to_path_buf());
        let url = hub.peer_bridge_url_for("proj-api").unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));

        // List peers via MCP RPC dispatcher
        let listed = execute_peer_tool(&hub, "proj-api", "helena_list_peer_projects", &json!({}))
            .unwrap();
        assert_eq!(listed["projects"].as_array().unwrap().len(), 2);

        // Relay non-blocking message from proj-api to proj-web
        let sent = execute_peer_tool(
            &hub,
            "proj-api",
            "helena_send_peer_message",
            &json!({
                "target_project_id": "proj-web",
                "message": "Renamed field userId -> accountId in /v2/profile",
                "wait_for_reply": false
            }),
        )
        .unwrap();
        assert_eq!(sent["delivered"], true);

        // Verify both timelines & target inbox recorded it
        let web_snap = hub.get_session_snapshot("proj-web");
        assert_eq!(web_snap.peer_inbox.len(), 1);
        assert!(!web_snap.peer_inbox[0].read);

        let inbox = execute_peer_tool(&hub, "proj-web", "helena_read_peer_inbox", &json!({}))
            .unwrap();
        assert_eq!(inbox["messages"].as_array().unwrap().len(), 1);
        assert!(hub.get_session_snapshot("proj-web").peer_inbox[0].read);

        // Observe peer project (nested PeerObservationPayload contract)
        let obs = execute_peer_tool(
            &hub,
            "proj-api",
            "helena_observe_peer_project",
            &json!({ "project_id": "proj-web", "include_git_status": false }),
        )
        .unwrap();
        assert_eq!(obs["project"]["id"], "proj-web");
        assert_eq!(obs["project"]["name"], "Web Client");
        assert_eq!(obs["agent"]["status"], "stopped");
        assert!(obs["agent"]["recent_turns"].is_array());
        assert!(obs["git"].is_array());
    }

    #[test]
    fn session_cache_roundtrip_and_remote_session_sort() {
        let tmp = tempfile::TempDir::new().unwrap();
        let hub = AgentHub::new(tmp.path().to_path_buf());

        // Unsafe project IDs must never produce a cache path.
        assert!(hub.session_cache_path("../escape").is_none());
        assert!(hub.session_cache_path("a/b").is_none());
        assert!(hub.session_cache_path("").is_none());

        let mut snap = AgentHub::default_snapshot("proj-cache", "/tmp/work");
        snap.session_id = Some("sess-42".into());
        snap.timeline.push(TimelineItem::User {
            id: "u1".into(),
            text: "hello".into(),
            from_peer_project: None,
            timestamp_ms: 100,
            attachments: Vec::new(),
        });
        snap.timeline.push(TimelineItem::Assistant {
            id: "a1".into(),
            text: "world".into(),
            thought: String::new(),
            tool_calls: Vec::new(),
            streaming: true,
            stop_reason: None,
            usage: None,
            timestamp_ms: 101,
        });
        hub.save_session_cache(&snap);

        // Fresh hub hydrates last_session_id and finalized cached preview.
        let hub2 = AgentHub::new(tmp.path().to_path_buf());
        let hydrated = hub2.get_session_snapshot("proj-cache");
        assert_eq!(hydrated.last_session_id.as_deref(), Some("sess-42"));
        assert!(hydrated.is_cached_preview);
        assert_eq!(hydrated.timeline.len(), 2);
        if let TimelineItem::Assistant { streaming, .. } = &hydrated.timeline[1] {
            assert!(!streaming, "cached assistant preview must not remain streaming");
        } else {
            panic!("expected assistant item");
        }

        // Clearing cache removes preview and last_session_id.
        let cleared = hub2.clear_session_cache("proj-cache");
        assert!(!cleared.is_cached_preview);
        assert!(cleared.timeline.is_empty());
        assert!(cleared.last_session_id.is_none());

        // parse_remote_sessions sorts newest-first.
        let list = parse_remote_sessions(&json!({
            "sessions": [
                { "sessionId": "old", "cwd": "/a", "title": "Old", "updatedAt": "2026-01-01T00:00:00Z" },
                { "sessionId": "new", "cwd": "/a", "title": "New", "updatedAt": "2026-12-30T12:00:00Z" }
            ]
        }));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].session_id, "new");
        assert_eq!(list[1].session_id, "old");
    }

    #[test]
    fn config_options_cache_round_trips_on_disk() {
        let tmp = tempfile::tempdir().unwrap();
        let hub = AgentHub::new(tmp.path().to_path_buf());
        let opts = vec![
            SessionConfigOption {
                id: "model".into(),
                name: "Model".into(),
                category: "model".into(),
                description: "AI model".into(),
                current_value: "gemini-4-neon".into(),
                options: vec![SessionConfigChoice {
                    value: "gemini-4-neon".into(),
                    name: "Gemini 4 Neon".into(),
                    description: String::new(),
                }],
            },
            SessionConfigOption {
                id: "reasoning_effort".into(),
                name: "Reasoning Effort".into(),
                category: "thought_level".into(),
                description: "Effort".into(),
                current_value: "medium".into(),
                options: vec![
                    SessionConfigChoice {
                        value: "low".into(),
                        name: "Low".into(),
                        description: String::new(),
                    },
                    SessionConfigChoice {
                        value: "medium".into(),
                        name: "Medium".into(),
                        description: String::new(),
                    },
                ],
            },
        ];
        let account_a = CopilotAccountRef {
            login: "alice".into(),
            host: "https://github.com".into(),
        };
        let account_b = CopilotAccountRef {
            login: "bob".into(),
            host: "https://github.com".into(),
        };
        hub.save_cached_config_options(Some(&account_a), &opts);

        // Fresh hub restores per-account cached config options without spawning Copilot CLI,
        // and keeps another account's cache cleanly isolated.
        let hub2 = AgentHub::new(tmp.path().to_path_buf());
        let restored = hub2.load_cached_config_options(Some(&account_a));
        assert_eq!(restored, opts);
        assert!(hub2.load_cached_config_options(Some(&account_b)).is_empty());
    }

    #[test]
    fn global_switch_classification_isolates_pinned_and_protects_busy_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let store = HelenaStore::open_or_init(tmp.path()).unwrap();
        let make_proj = |id: &str, pinned: Option<CopilotAccountRef>| ProjectProfile {
            id: id.into(),
            name: id.into(),
            description: String::new(),
            workspace_path: None,
            development_branch: None,
            clients: vec![AgentClient::GithubCopilot],
            skills: vec![],
            mcps: vec![],
            global_instructions: vec![],
            repos: vec![],
            sync_mode: None,
            copilot_account: pinned,
        };
        store.save_project(make_proj("proj-idle", None)).unwrap();
        store.save_project(make_proj("proj-busy", None)).unwrap();
        store
            .save_project(make_proj(
                "proj-pinned",
                Some(CopilotAccountRef {
                    login: "bob".into(),
                    host: "https://github.com".into(),
                }),
            ))
            .unwrap();

        let hub = AgentHub::new(tmp.path().to_path_buf());
        // Spawn lightweight dummy children so `entry.process` is `Some` (killed at end of test).
        let spawn_dummy = || -> Arc<ActiveProcess> {
            #[cfg(windows)]
            let mut child = std::process::Command::new("cmd")
                .args(["/C", "ping -n 10 127.0.0.1 >nul"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            #[cfg(not(windows))]
            let mut child = std::process::Command::new("sleep")
                .arg("10")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let stdin = child.stdin.take().unwrap();
            Arc::new(ActiveProcess {
                child: Mutex::new(child),
                stdin: Mutex::new(stdin),
                next_id: AtomicU64::new(1),
                pending_rpc: Mutex::new(HashMap::new()),
                pending_server_requests: Mutex::new(HashMap::new()),
                stderr_tail: Arc::new(Mutex::new(VecDeque::new())),
                alive: Arc::new(AtomicBool::new(true)),
                last_activity_ms: Arc::new(AtomicU64::new(now_ms())),
            })
        };

        {
            let mut map = hub.lock_sessions();
            for (pid, status) in [
                ("proj-idle", AgentRunStatus::Idle),
                ("proj-busy", AgentRunStatus::Working),
                ("proj-pinned", AgentRunStatus::Idle),
            ] {
                let mut snap = AgentHub::default_snapshot(pid, "/tmp");
                snap.status = status;
                snap.session_id = Some(format!("sid-{pid}"));
                map.insert(
                    pid.to_string(),
                    ProjectSessionEntry {
                        snapshot: snap,
                        process: Some(spawn_dummy()),
                        generation: 1,
                        silent_capture: None,
                        replaying_history: false,
                    },
                );
            }
        }

        let (to_restart, skipped_busy) = hub.classify_sessions_for_global_switch();
        hub.shutdown_all();

        assert_eq!(to_restart.len(), 1);
        assert_eq!(to_restart[0].0, "proj-idle");
        assert_eq!(to_restart[0].1.as_deref(), Some("sid-proj-idle"));
        assert_eq!(skipped_busy, vec!["proj-busy".to_string()]);
    }

    #[test]
    fn parse_copilot_account_usage_handles_enterprise_and_legacy_shapes() {
        let enterprise = parse_copilot_account_usage(&json!({
            "login": "octocat",
            "copilot_plan": "enterprise",
            "access_type_sku": "enterprise_seat",
            "quota_reset_date": "2027-01-01",
            "quota_reset_date_utc": "2027-01-01T00:00:00.000Z",
            "quota_snapshots": {
                "premium_interactions": {
                    "entitlement": 75000,
                    "remaining": 56564,
                    "quota_remaining": 56564.6,
                    "credits_used": 18435,
                    "percent_remaining": 75.4,
                    "unlimited": false,
                    "overage_count": 0,
                    "overage_permitted": true,
                    "token_based_billing": true
                },
                "chat": { "entitlement": 0, "remaining": 0, "percent_remaining": 100.0, "unlimited": true }
            }
        }));
        assert_eq!(enterprise.login.as_deref(), Some("octocat"));
        assert_eq!(enterprise.plan, "enterprise");
        assert_eq!(enterprise.quota_reset_date.as_deref(), Some("2027-01-01"));
        let prem = enterprise.premium.expect("premium quota");
        assert_eq!(prem.entitlement, 75000.0);
        assert_eq!(prem.used, 18435.0);
        assert!((prem.percent_used - 24.6).abs() < 0.01);
        assert!(prem.token_based_billing);
        assert!(enterprise.chat.expect("chat quota").unlimited);

        let legacy = parse_copilot_account_usage(&json!({
            "copilot_plan": "free",
            "limited_user_reset_date": "2027-02-01",
            "monthly_quotas": { "chat": 50, "completions": 2000 },
            "limited_user_quotas": { "chat": 20, "completions": 1500 }
        }));
        assert_eq!(legacy.quota_reset_date.as_deref(), Some("2027-02-01"));
        let lprem = legacy.premium.expect("legacy premium");
        assert_eq!(lprem.entitlement, 50.0);
        assert_eq!(lprem.used, 30.0);
        assert!((lprem.percent_used - 60.0).abs() < 0.01);

        let ep = extract_copilot_endpoint_from_keychain_meta(
            "\"acct\"<blob>=\"https://github.com:octocat:github\"",
        );
        assert_eq!(ep, "https://api.github.com/copilot_internal/user");
    }

    #[test]
    fn search_sessions_in_dir_finds_and_filters_hits() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let s1 = dir.path().join("sess-1111");
        std::fs::create_dir_all(&s1).unwrap();
        std::fs::write(
            s1.join("workspace.yaml"),
            "id: sess-1111\ncwd: /tmp/proj-alpha\nname: Refactor Auth\nupdated_at: 2026-04-01T10:00:00Z\n",
        )
        .unwrap();
        std::fs::write(
            s1.join("events.jsonl"),
            concat!(
                "{\"type\":\"user.message\",\"timestamp\":\"2026-04-01T09:50:00Z\",\"data\":{\"content\":\"Please migrate the OAuth token refresh flow.\"}}\n",
                "{\"type\":\"assistant.message\",\"timestamp\":\"2026-04-01T09:55:00Z\",\"data\":{\"content\":\"Updated OAuth token rotation and added retry backoff.\"}}\n"
            ),
        )
        .unwrap();

        let s2 = dir.path().join("sess-2222");
        std::fs::create_dir_all(&s2).unwrap();
        std::fs::write(
            s2.join("workspace.yaml"),
            "id: sess-2222\ncwd: /tmp/proj-beta\nname: CSS Cleanup\nupdated_at: 2026-04-02T10:00:00Z\n",
        )
        .unwrap();
        std::fs::write(
            s2.join("events.jsonl"),
            "{\"type\":\"user.message\",\"timestamp\":\"2026-04-02T09:55:00Z\",\"data\":{\"content\":\"Fix dark theme button contrast\"}}\n",
        )
        .unwrap();

        let mut map = HashMap::new();
        map.insert(
            normalize_search_path("/tmp/proj-alpha"),
            ("alpha".to_string(), "Alpha Project".to_string()),
        );

        let all_hits = search_sessions_in_dir(dir.path(), "oauth token", None, &map, 20);
        assert_eq!(all_hits.len(), 1);
        assert_eq!(all_hits[0].session_id, "sess-1111");
        assert_eq!(all_hits[0].project_id.as_deref(), Some("alpha"));
        assert_eq!(all_hits[0].total_matches_in_session, 2);
        assert!(all_hits[0].snippet.to_lowercase().contains("oauth token"));

        let filtered_empty = search_sessions_in_dir(
            dir.path(),
            "oauth token",
            Some(&normalize_search_path("/tmp/proj-beta")),
            &map,
            20,
        );
        assert!(filtered_empty.is_empty());
    }

    #[test]
    fn build_acp_prompt_blocks_embeds_images_and_safe_workspace_files() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/main.rs"), "fn main() {}\n").unwrap();

        let attachments = vec![
            PromptAttachment::Image {
                name: "shot.png".into(),
                mime_type: "image/png".into(),
                data_base64: "iVBORw0KGgo=".into(),
            },
            PromptAttachment::File {
                name: "main.rs".into(),
                relative_path: "src/main.rs".into(),
                content: None,
            },
            // Traversal attempt must not read files outside workspace
            PromptAttachment::File {
                name: "passwd".into(),
                relative_path: "../../etc/passwd".into(),
                content: None,
            },
        ];

        let (blocks, previews) =
            build_acp_prompt_blocks("Check these", &attachments, dir.path());
        assert_eq!(previews.len(), 3);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "image");
        assert_eq!(blocks[0]["mimeType"], "image/png");
        assert_eq!(blocks[0]["data"], "iVBORw0KGgo=");
        let txt = blocks[1]["text"].as_str().unwrap();
        assert!(txt.contains("Check these"));
        assert!(txt.contains("<attached_file path=\"src/main.rs\">"));
        assert!(txt.contains("fn main() {}"));
        assert!(!txt.contains("root:"));
    }

    #[test]
    fn replay_history_batches_updates_and_preserves_turns() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let hub = AgentHub::new(dir.path().to_path_buf());
        let emitted = Arc::new(AtomicUsize::new(0));
        let emitted_clone = Arc::clone(&emitted);
        hub.set_event_callback(Arc::new(move |_| {
            emitted_clone.fetch_add(1, Ordering::SeqCst);
        }));

        let pid = "proj-replay-test";
        {
            let mut snap = AgentHub::default_snapshot(pid, "/tmp/demo");
            snap.status = AgentRunStatus::Starting;
            let mut map = hub.sessions.lock().unwrap();
            map.insert(
                pid.to_string(),
                ProjectSessionEntry {
                    snapshot: snap,
                    process: None,
                    generation: 1,
                    silent_capture: None,
                    replaying_history: true,
                },
            );
        }

        // Simulate multi-turn session/load replay while status is still Starting.
        let big_output = "x".repeat(MAX_REPLAY_TOOL_OUTPUT_CHARS + 500);
        let events = vec![
            json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "Hello turn 1" } }),
            json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Answer 1" } }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "tc-1", "title": "Read file", "kind": "read", "status": "in_progress" }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "completed", "content": [{ "type": "content", "content": { "type": "text", "text": big_output } }] }),
            json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "Follow up turn 2" } }),
            json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Answer 2" } }),
        ];
        for ev in &events {
            hub.apply_session_update(pid, ev);
        }

        // No per-chunk snapshot broadcasts during history replay!
        assert_eq!(emitted.load(Ordering::SeqCst), 0);

        let snap = {
            let mut map = hub.sessions.lock().unwrap();
            let entry = map.get_mut(pid).unwrap();
            entry.replaying_history = false;
            finish_streaming_assistant(&mut entry.snapshot.timeline, None, None);
            entry.snapshot.clone()
        };

        assert_eq!(snap.active_tool_title, None);
        assert_eq!(snap.timeline.len(), 4);
        assert!(matches!(&snap.timeline[0], TimelineItem::User { text, .. } if text == "Hello turn 1"));
        match &snap.timeline[1] {
            TimelineItem::Assistant {
                text,
                streaming,
                tool_calls,
                ..
            } => {
                assert_eq!(text, "Answer 1");
                assert!(!streaming, "turn 1 assistant must close when turn 2 user arrives");
                assert_eq!(tool_calls.len(), 1);
                assert!(tool_calls[0].output_preview.chars().count() <= MAX_REPLAY_TOOL_OUTPUT_CHARS + 32);
            }
            other => panic!("expected Assistant item at index 1, got {other:?}"),
        }
        assert!(matches!(&snap.timeline[2], TimelineItem::User { text, .. } if text == "Follow up turn 2"));
        assert!(matches!(
            &snap.timeline[3],
            TimelineItem::Assistant { text, streaming: false, .. } if text == "Answer 2"
        ));
    }

    #[test]
    fn multi_tab_session_keys_isolate_cache_and_preserve_project_lookup() {
        let dir = tempdir().unwrap();
        let store = HelenaStore::open_or_init(dir.path()).unwrap();
        store
            .save_project(ProjectProfile {
                id: "proj-tabs".into(),
                name: "Tabs Project".into(),
                description: String::new(),
                workspace_path: Some("/tmp/ws-tabs".into()),
                development_branch: None,
                clients: vec![AgentClient::GithubCopilot],
                skills: vec![],
                mcps: vec![],
                global_instructions: vec![],
                repos: vec![],
                sync_mode: None,
                copilot_account: None,
            })
            .unwrap();

        assert_eq!(base_project_id("proj-tabs"), "proj-tabs");
        assert_eq!(base_project_id("proj-tabs::tab-2"), "proj-tabs");
        assert_eq!(parse_session_key("proj-tabs"), ("proj-tabs", None));
        assert_eq!(
            parse_session_key("proj-tabs::tab-2"),
            ("proj-tabs", Some("tab-2"))
        );

        let hub = AgentHub::new(dir.path().to_path_buf());
        let p1 = hub.session_cache_path("proj-tabs").unwrap();
        let p2 = hub.session_cache_path("proj-tabs::tab-2").unwrap();
        assert_ne!(p1, p2);
        assert!(p1.ends_with("proj-tabs.json"));
        assert!(p2.ends_with("proj-tabs--tab--tab-2.json"));

        // Save distinct caches for primary and secondary tab and ensure they stay isolated.
        let mut s1 = AgentHub::default_snapshot("proj-tabs", "/tmp/ws-tabs");
        s1.last_session_id = Some("sid-main".into());
        hub.save_session_cache(&s1);

        let mut s2 = AgentHub::default_snapshot("proj-tabs::tab-2", "/tmp/ws-tabs");
        s2.last_session_id = Some("sid-tab-2".into());
        hub.save_session_cache(&s2);

        assert_eq!(
            hub.get_session_snapshot("proj-tabs").last_session_id.as_deref(),
            Some("sid-main")
        );
        let tab2_snap = hub.get_session_snapshot("proj-tabs::tab-2");
        assert_eq!(tab2_snap.cwd, "/tmp/ws-tabs");
        assert_eq!(tab2_snap.last_session_id.as_deref(), Some("sid-tab-2"));

        // Closing secondary tab removes its cache & live entry without touching primary tab.
        {
            let mut map = hub.sessions.lock().unwrap();
            map.insert(
                "proj-tabs".into(),
                ProjectSessionEntry {
                    snapshot: s1,
                    process: None,
                    generation: 1,
                    silent_capture: None,
                    replaying_history: false,
                },
            );
            map.insert(
                "proj-tabs::tab-2".into(),
                ProjectSessionEntry {
                    snapshot: s2,
                    process: None,
                    generation: 2,
                    silent_capture: None,
                    replaying_history: false,
                },
            );
        }
        hub.close_session_tab("proj-tabs::tab-2");
        assert!(!p2.exists());
        assert!(p1.exists());
        let badges = hub.list_all_status_badges();
        assert_eq!(badges.len(), 1);
        assert_eq!(badges[0].project_id, "proj-tabs");
    }
}
