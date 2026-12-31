use super::protocol::push_timeline_item;
use super::types::{
    next_item_id, now_ms, truncate_chars, AgentSessionSnapshot, PeerInboxItem,
    PeerPolicy, TimelineItem, MAX_BRIDGE_CONNS, MAX_PEER_HOP_DEPTH, MAX_PEER_INBOX_ITEMS,
};
use super::{AgentHub, ProjectSessionEntry};
use crate::error::{HelenaError, Result};
use crate::git_review::{get_repo_diff_summary, list_project_repos_for_review, DiffMode};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

pub(super) fn generate_bridge_secret() -> String {
    let mut hasher = Sha256::new();
    #[cfg(unix)]
    {
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let mut buf = [0u8; 32];
            if f.read_exact(&mut buf).is_ok() {
                hasher.update(buf);
            }
        }
    }
    // Mix OS-seeded RandomState (BCryptGenRandom on Windows, getrandom on Unix)
    // plus monotonic counter & timestamp as defense in depth.
    for i in 0..4u64 {
        let state = RandomState::new();
        let mut h = state.build_hasher();
        h.write_u64(i);
        hasher.update(h.finish().to_le_bytes());
    }
    hasher.update(now_ms().to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    format!("{:x}", hasher.finalize())
}


impl AgentHub {
    pub(super) fn ensure_peer_bridge_started(self: &Arc<Self>) {
        if self.bridge_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
            self.bridge_started.store(false, Ordering::SeqCst);
            return;
        };
        let Ok(addr) = listener.local_addr() else {
            return;
        };
        self.bridge_port.store(addr.port() as u64, Ordering::SeqCst);
        let weak_hub = Arc::downgrade(self);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let Some(hub) = weak_hub.upgrade() else {
                    break;
                };
                let prev = hub.active_bridge_conns.fetch_add(1, Ordering::SeqCst);
                if prev >= MAX_BRIDGE_CONNS {
                    hub.active_bridge_conns.fetch_sub(1, Ordering::SeqCst);
                    let mut s = stream;
                    write_http_response(
                        &mut s,
                        503,
                        "Service Unavailable",
                        r#"{"error":"too many connections"}"#,
                    );
                    continue;
                }
                let counter = Arc::clone(&hub.active_bridge_conns);
                thread::spawn(move || {
                    struct ConnGuard(Arc<AtomicUsize>);
                    impl Drop for ConnGuard {
                        fn drop(&mut self) {
                            self.0.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                    let _guard = ConnGuard(counter);
                    handle_peer_mcp_http(hub, stream);
                });
            }
        });
    }

    pub fn peer_bridge_url_for(&self, project_id: &str) -> Option<String> {
        let port = self.bridge_port.load(Ordering::SeqCst);
        if port == 0 {
            return None;
        }
        Some(format!(
            "http://127.0.0.1:{port}/mcp/{}/{project_id}",
            self.bridge_secret
        ))
    }

    pub fn set_peer_policy(&self, project_id: &str, policy: PeerPolicy) -> AgentSessionSnapshot {
        let snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .entry(project_id.to_string())
                .or_insert_with(|| ProjectSessionEntry {
                    snapshot: Self::default_snapshot(project_id, ""),
                    process: None,
                    generation: 0,
                    silent_capture: None,
                    replaying_history: false,
                });
            entry.snapshot.peer_policy = policy;
            entry.snapshot.clone()
        };
        self.emit_snapshot(snap.clone());
        snap
    }

    pub fn mark_peer_inbox_read(&self, project_id: &str) -> AgentSessionSnapshot {
        let snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .entry(project_id.to_string())
                .or_insert_with(|| ProjectSessionEntry {
                    snapshot: Self::default_snapshot(project_id, ""),
                    process: None,
                    generation: 0,
                    silent_capture: None,
                    replaying_history: false,
                });
            for m in &mut entry.snapshot.peer_inbox {
                m.read = true;
            }
            entry.snapshot.clone()
        };
        self.emit_snapshot(snap.clone());
        snap
    }

    /// Sends a human- or agent-initiated cross-project message from `from_project_id`
    /// to `to_project_id`, recording transparent cards in both projects' timelines.
    pub fn relay_peer_message(
        self: &Arc<Self>,
        from_project_id: &str,
        to_project_id: &str,
        message: String,
        deliver_to_agent: bool,
        wait_for_reply: bool,
    ) -> Result<Option<String>> {
        if from_project_id == to_project_id {
            return Err(HelenaError::InvalidInput(
                "Cannot send a peer message to the same project.".into(),
            ));
        }
        let store = self.open_store()?;
        let from_proj = store.get_project(from_project_id)?;
        let to_proj = store.get_project(to_project_id)?;

        // Enforce target project's peer policy.
        let target_policy = self.get_session_snapshot(to_project_id).peer_policy;
        if !target_policy.allow_message {
            return Err(HelenaError::Conflict(format!(
                "Project '{}' has disabled incoming peer messages.",
                to_proj.name
            )));
        }

        // Hop depth guard for autonomous agent-to-agent Q&A.
        let current_depth = {
            let map = self.lock_peer_hop_depth();
            *map.get(from_project_id).unwrap_or(&0)
        };
        if wait_for_reply && current_depth >= MAX_PEER_HOP_DEPTH {
            return Err(HelenaError::Conflict(
                "Peer relay depth limit reached (prevents infinite agent ping-pong).".into(),
            ));
        }

        // Record outgoing notice on sender project.
        let sender_snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .entry(from_project_id.to_string())
                .or_insert_with(|| ProjectSessionEntry {
                    snapshot: Self::default_snapshot(
                        from_project_id,
                        from_proj.workspace_path.as_deref().unwrap_or(""),
                    ),
                    process: None,
                    generation: 0,
                    silent_capture: None,
                    replaying_history: false,
                });
            push_timeline_item(
                &mut entry.snapshot.timeline,
                TimelineItem::PeerNotice {
                    id: next_item_id("peer"),
                    direction: "outgoing".into(),
                    peer_project_id: to_project_id.to_string(),
                    peer_project_name: to_proj.name.clone(),
                    summary: if wait_for_reply {
                        format!("Asked {} (waiting for reply)", to_proj.name)
                    } else {
                        format!("Sent message to {}", to_proj.name)
                    },
                    content: message.clone(),
                    timestamp_ms: now_ms(),
                },
            );
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };
        self.emit_snapshot(sender_snap);

        // Record incoming inbox item & timeline notice on target project.
        let inbox_id = next_item_id("pinbox");
        let target_snap = {
            let mut map = self.lock_sessions();
            let entry = map
                .entry(to_project_id.to_string())
                .or_insert_with(|| ProjectSessionEntry {
                    snapshot: Self::default_snapshot(
                        to_project_id,
                        to_proj.workspace_path.as_deref().unwrap_or(""),
                    ),
                    process: None,
                    generation: 0,
                    silent_capture: None,
                    replaying_history: false,
                });
            entry.snapshot.peer_inbox.push(PeerInboxItem {
                id: inbox_id.clone(),
                from_project_id: from_project_id.to_string(),
                from_project_name: from_proj.name.clone(),
                message: message.clone(),
                timestamp_ms: now_ms(),
                read: false,
                replied: wait_for_reply,
            });
            if entry.snapshot.peer_inbox.len() > MAX_PEER_INBOX_ITEMS {
                let overflow = entry.snapshot.peer_inbox.len() - MAX_PEER_INBOX_ITEMS;
                entry.snapshot.peer_inbox.drain(0..overflow);
            }
            push_timeline_item(
                &mut entry.snapshot.timeline,
                TimelineItem::PeerNotice {
                    id: next_item_id("peer"),
                    direction: "incoming".into(),
                    peer_project_id: from_project_id.to_string(),
                    peer_project_name: from_proj.name.clone(),
                    summary: format!("Message from {}", from_proj.name),
                    content: message.clone(),
                    timestamp_ms: now_ms(),
                },
            );
            entry.snapshot.last_activity_ms = now_ms();
            entry.snapshot.clone()
        };
        self.emit_snapshot(target_snap);

        if !deliver_to_agent && !wait_for_reply {
            return Ok(None);
        }

        // Ensure target session is running if we need to deliver directly to its agent.
        let target_running = {
            let map = self.lock_sessions();
            map.get(to_project_id)
                .and_then(|e| e.process.as_ref())
                .map(|p| p.alive.load(Ordering::SeqCst))
                .unwrap_or(false)
        };
        if !target_running {
            self.start_session(to_project_id, None)?;
        }

        let framed = format!(
            "[Cross-project message from project '{}' ({})]\n\n{}",
            from_proj.name, from_project_id, message
        );

        if wait_for_reply {
            let reply = self.send_prompt_blocking(
                to_project_id,
                framed,
                Some(from_proj.name.clone()),
                Some(current_depth + 1),
                Duration::from_secs(180),
            )?;

            // Record reply card back on sender project so the user sees what came back.
            let sender_after = {
                let mut map = self.lock_sessions();
                if let Some(entry) = map.get_mut(from_project_id) {
                    push_timeline_item(
                        &mut entry.snapshot.timeline,
                        TimelineItem::PeerNotice {
                            id: next_item_id("peer"),
                            direction: "incoming".into(),
                            peer_project_id: to_project_id.to_string(),
                            peer_project_name: to_proj.name.clone(),
                            summary: format!("Reply from {}", to_proj.name),
                            content: truncate_chars(&reply, 4000),
                            timestamp_ms: now_ms(),
                        },
                    );
                    entry.snapshot.last_activity_ms = now_ms();
                    Some(entry.snapshot.clone())
                } else {
                    None
                }
            };
            if let Some(s) = sender_after {
                self.emit_snapshot(s);
            }
            Ok(Some(reply))
        } else {
            self.send_prompt_async(to_project_id, framed, Some(from_proj.name))?;
            Ok(None)
        }
    }

    /// Produces a structured observation of a peer project (status, recent turns,
    /// active tool calls, and optional live git status/diff summary).
    pub fn observe_peer_project(
        &self,
        observer_project_id: Option<&str>,
        target_project_id: &str,
        max_turns: usize,
        include_git_status: bool,
    ) -> Result<Value> {
        let store = self.open_store()?;
        let target = store.get_project(target_project_id)?;
        let snap = self.get_session_snapshot(target_project_id);
        if !snap.peer_policy.allow_observe {
            return Err(HelenaError::Conflict(format!(
                "Project '{}' has disabled peer observation.",
                target.name
            )));
        }

        let recent: Vec<Value> = snap
            .timeline
            .iter()
            .rev()
            .take(max_turns.clamp(1, 20))
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|item| match item {
                TimelineItem::User { text, timestamp_ms, .. } => json!({
                    "role": "user",
                    "text": truncate_chars(text, 1200),
                    "tools": [],
                    "timestamp_ms": timestamp_ms,
                }),
                TimelineItem::Assistant {
                    text,
                    tool_calls,
                    streaming,
                    timestamp_ms,
                    ..
                } => json!({
                    "role": "assistant",
                    "streaming": streaming,
                    "text": truncate_chars(text, 2000),
                    "tools": tool_calls.iter().map(|tc| tc.title.clone()).collect::<Vec<_>>(),
                    "timestamp_ms": timestamp_ms,
                }),
                TimelineItem::PeerNotice {
                    direction,
                    peer_project_name,
                    summary,
                    timestamp_ms,
                    ..
                } => json!({
                    "role": "peer_notice",
                    "text": format!("[{direction} {peer_project_name}] {summary}"),
                    "tools": [],
                    "timestamp_ms": timestamp_ms,
                }),
                TimelineItem::System { level, text, timestamp_ms, .. } => json!({
                    "role": "system",
                    "text": format!("[{level}] {}", truncate_chars(text, 500)),
                    "tools": [],
                    "timestamp_ms": timestamp_ms,
                }),
            })
            .collect();

        let git_summary = if include_git_status {
            list_project_repos_for_review(&store, target_project_id)
                .unwrap_or_default()
                .into_iter()
                .map(|r| {
                    let changed_files: Vec<String> =
                        get_repo_diff_summary(Path::new(&r.path), DiffMode::VsBase, Some(&r.default_base_ref))
                            .map(|d| {
                                d.files
                                    .into_iter()
                                    .take(25)
                                    .map(|f| format!("{} (+{}/-{})", f.path, f.additions, f.deletions))
                                    .collect()
                            })
                            .unwrap_or_default();
                    json!({
                        "name": r.name,
                        "path": r.path,
                        "branch": r.branch,
                        "base_ref": r.default_base_ref,
                        "ahead": r.ahead,
                        "behind": r.behind,
                        "modified_count": r.modified_count,
                        "untracked_count": r.untracked_count,
                        "changed_files": changed_files,
                    })
                })
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };

        // Leave a subtle transparent observation record if called by another agent.
        if let Some(obs_id) = observer_project_id {
            if obs_id != target_project_id {
                let obs_name = store
                    .get_project(obs_id)
                    .map(|p| p.name)
                    .unwrap_or_else(|_| obs_id.to_string());
                let updated = {
                    let mut map = self.lock_sessions();
                    if let Some(entry) = map.get_mut(target_project_id) {
                        push_timeline_item(
                            &mut entry.snapshot.timeline,
                            TimelineItem::PeerNotice {
                                id: next_item_id("peer"),
                                direction: "observed".into(),
                                peer_project_id: obs_id.to_string(),
                                peer_project_name: obs_name.clone(),
                                summary: format!("Observed by project {obs_name}"),
                                content: format!(
                                    "Shared live status ({:?}) and {} recent timeline entries.",
                                    entry.snapshot.status,
                                    recent.len()
                                ),
                                timestamp_ms: now_ms(),
                            },
                        );
                        Some(entry.snapshot.clone())
                    } else {
                        None
                    }
                };
                if let Some(s) = updated {
                    self.emit_snapshot(s);
                }
            }
        }

        Ok(json!({
            "project": {
                "id": target.id,
                "name": target.name,
                "description": target.description,
                "workspace_path": target.workspace_path,
                "development_branch": target.development_branch,
                "skills": target.skills,
            },
            "agent": {
                "status": snap.status,
                "active_tool_title": snap.active_tool_title,
                "last_activity_ms": snap.last_activity_ms,
                "pending_permissions": snap.pending_permissions.len(),
                "recent_turns": recent,
            },
            "git": git_summary,
        }))
    }
}

// Embedded Loopback HTTP Peer Bridge MCP Server
// ---------------------------------------------------------------------------

fn decode_chunked_body(
    initial: &[u8],
    stream: &mut TcpStream,
    max_bytes: usize,
) -> std::result::Result<Vec<u8>, &'static str> {
    let mut raw = initial.to_vec();
    let mut out = Vec::new();
    let mut cursor = 0usize;
    let mut buf = [0u8; 4096];

    loop {
        // Ensure we have the chunk-size line ending in \r\n.
        let line_end = loop {
            if let Some(rel) = raw[cursor..].windows(2).position(|w| w == b"\r\n") {
                break cursor + rel;
            }
            if raw.len().saturating_sub(cursor) > 1024 {
                return Err("chunk header too long");
            }
            let n = stream.read(&mut buf).map_err(|_| "read error")?;
            if n == 0 {
                return Err("unexpected EOF in chunk header");
            }
            raw.extend_from_slice(&buf[..n]);
        };

        let size_str = std::str::from_utf8(&raw[cursor..line_end])
            .map_err(|_| "invalid chunk header utf8")?;
        let hex_part = size_str.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(hex_part, 16).map_err(|_| "invalid chunk size")?;
        cursor = line_end + 2;

        if chunk_size == 0 {
            break;
        }
        if out.len().saturating_add(chunk_size) > max_bytes {
            return Err("chunked body too large");
        }

        // Ensure we have `chunk_size + 2` (trailing \r\n) bytes available.
        let needed = cursor.saturating_add(chunk_size).saturating_add(2);
        while raw.len() < needed {
            let n = stream.read(&mut buf).map_err(|_| "read error")?;
            if n == 0 {
                return Err("unexpected EOF in chunk body");
            }
            raw.extend_from_slice(&buf[..n]);
        }

        out.extend_from_slice(&raw[cursor..cursor + chunk_size]);
        cursor += chunk_size + 2;
    }

    Ok(out)
}

fn handle_peer_mcp_http(hub: Arc<AgentHub>, mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    let header_end;
    loop {
        let Ok(n) = stream.read(&mut buf) else {
            return;
        };
        if n == 0 {
            return;
        }
        raw.extend_from_slice(&buf[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if raw.len() > 65_536 {
            return;
        }
    }

    let header_text = String::from_utf8_lossy(&raw[..header_end]);
    let mut lines = header_text.lines();
    let req_line = lines.next().unwrap_or("");
    let mut req_parts = req_line.split_whitespace();
    let method = req_parts.next().unwrap_or("");
    let path = req_parts.next().unwrap_or("");

    let mut content_length = 0usize;
    let mut is_chunked = false;
    let mut host_header: Option<String> = None;
    let mut origin_header: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = val.parse().unwrap_or(0);
            } else if key.eq_ignore_ascii_case("transfer-encoding") {
                if val.to_ascii_lowercase().contains("chunked") {
                    is_chunked = true;
                }
            } else if key.eq_ignore_ascii_case("host") {
                host_header = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("origin") && !val.is_empty() {
                origin_header = Some(val.to_string());
            }
        }
    }

    // DNS rebinding & cross-origin protection:
    if origin_header.is_some() {
        write_http_response(
            &mut stream,
            403,
            "Forbidden",
            r#"{"error":"cross-origin requests are not allowed"}"#,
        );
        return;
    }
    let expected_port = hub.bridge_port.load(Ordering::SeqCst);
    let host_ok = match host_header.as_deref() {
        Some(h) => {
            let h_lower = h.to_ascii_lowercase();
            h_lower == format!("127.0.0.1:{expected_port}")
                || h_lower == format!("localhost:{expected_port}")
        }
        None => false,
    };
    if !host_ok {
        write_http_response(
            &mut stream,
            403,
            "Forbidden",
            r#"{"error":"invalid host header"}"#,
        );
        return;
    }

    // Validate path: /mcp/<secret>/<caller_project_id>
    let expected_prefix = format!("/mcp/{}/", hub.bridge_secret);
    let Some(caller_project_id) = path.strip_prefix(&expected_prefix) else {
        write_http_response(&mut stream, 403, "Forbidden", r#"{"error":"forbidden"}"#);
        return;
    };
    let caller_project_id = caller_project_id
        .split('?')
        .next()
        .unwrap_or("")
        .to_string();

    if method != "POST" {
        write_http_response(&mut stream, 200, "OK", r#"{"status":"helena-peer-bridge"}"#);
        return;
    }

    const MAX_BODY_BYTES: usize = 2_000_000;
    let body_owned: Vec<u8>;
    let body_bytes: &[u8] = if is_chunked {
        match decode_chunked_body(&raw[header_end..], &mut stream, MAX_BODY_BYTES) {
            Ok(decoded) => {
                body_owned = decoded;
                &body_owned
            }
            Err(_) => {
                write_http_response(
                    &mut stream,
                    400,
                    "Bad Request",
                    r#"{"error":"invalid or oversized chunked body"}"#,
                );
                return;
            }
        }
    } else {
        if content_length > MAX_BODY_BYTES {
            write_http_response(&mut stream, 413, "Payload Too Large", "{}");
            return;
        }
        while raw.len() < header_end + content_length {
            let Ok(n) = stream.read(&mut buf) else {
                return;
            };
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&buf[..n]);
        }
        &raw[header_end..(header_end + content_length).min(raw.len())]
    };
    let Ok(req_json) = serde_json::from_slice::<Value>(body_bytes) else {
        write_http_response(&mut stream, 400, "Bad Request", r#"{"error":"invalid json"}"#);
        return;
    };

    let rpc_id = req_json.get("id").cloned();
    let rpc_method = req_json.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let rpc_params = req_json.get("params").cloned().unwrap_or(Value::Null);

    // Notifications without id get 202 Accepted.
    if rpc_id.is_none() {
        write_http_response(&mut stream, 202, "Accepted", "");
        return;
    }
    let rpc_id = rpc_id.unwrap();

    let result_or_err = dispatch_peer_mcp_rpc(&hub, &caller_project_id, rpc_method, &rpc_params);
    let resp = match result_or_err {
        Ok(res) => json!({ "jsonrpc": "2.0", "id": rpc_id, "result": res }),
        Err(msg) => json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "error": { "code": -32000, "message": msg }
        }),
    };
    let body = serde_json::to_string(&resp).unwrap_or_else(|_| "{}".into());
    write_http_response(&mut stream, 200, "OK", &body);
}

fn write_http_response(stream: &mut TcpStream, code: u16, reason: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn dispatch_peer_mcp_rpc(
    hub: &Arc<AgentHub>,
    caller_project_id: &str,
    method: &str,
    params: &Value,
) -> std::result::Result<Value, String> {
    match method {
        "initialize" => Ok(json!({
            "protocolVersion": "2025-11-25",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "helena-peers", "version": env!("CARGO_PKG_VERSION") }
        })),
        "ping" | "server/discover" => Ok(json!({})),
        "tools/list" => Ok(json!({
            "tools": [
                {
                    "name": "helena_list_peer_projects",
                    "description": "List all Helena projects, their workspace paths, bound repositories, and live Agent session states (idle, working, awaiting_permission, stopped).",
                    "inputSchema": { "type": "object", "properties": {} }
                },
                {
                    "name": "helena_observe_peer_project",
                    "description": "Observe another Helena project's live Agent activity: current status, active tool call, recent conversation turns, and optional live git branch/diff summary across its bound repositories.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "project_id": { "type": "string", "description": "Target project ID from helena_list_peer_projects" },
                            "max_turns": { "type": "integer", "description": "Number of recent timeline items to return (default 6, max 20)" },
                            "include_git_status": { "type": "boolean", "description": "Include branch and changed files vs base branch (default true)" }
                        },
                        "required": ["project_id"]
                    }
                },
                {
                    "name": "helena_send_peer_message",
                    "description": "Send a cross-project message or question to another Helena project's Agent. Use wait_for_reply=false to leave a visible handoff note in their inbox; use wait_for_reply=true to directly ask the peer project's Agent and receive its answer.",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "target_project_id": { "type": "string", "description": "Target project ID" },
                            "message": { "type": "string", "description": "Clear message, API contract note, or question for the peer project" },
                            "wait_for_reply": { "type": "boolean", "description": "If true, prompt the peer Agent and return its reply (default false)" }
                        },
                        "required": ["target_project_id", "message"]
                    }
                },
                {
                    "name": "helena_read_peer_inbox",
                    "description": "Read cross-project messages sent to the current project from other Helena projects.",
                    "inputSchema": { "type": "object", "properties": {} }
                }
            ]
        })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
            let output = execute_peer_tool(hub, caller_project_id, tool_name, &args);
            match output {
                Ok(val) => Ok(json!({
                    "content": [{
                        "type": "text",
                        "text": serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string())
                    }],
                    "isError": false
                })),
                Err(err) => Ok(json!({
                    "content": [{ "type": "text", "text": err }],
                    "isError": true
                })),
            }
        }
        _ => Err(format!("Unsupported MCP method: {method}")),
    }
}

pub(super) fn execute_peer_tool(
    hub: &Arc<AgentHub>,
    caller_project_id: &str,
    tool_name: &str,
    args: &Value,
) -> std::result::Result<Value, String> {
    match tool_name {
        "helena_list_peer_projects" => {
            let store = hub.open_store().map_err(|e| e.to_string())?;
            let projects = store.list_projects().map_err(|e| e.to_string())?;
            let list: Vec<Value> = projects
                .into_iter()
                .map(|p| {
                    let snap = hub.get_session_snapshot(&p.id);
                    json!({
                        "project_id": p.id,
                        "name": p.name,
                        "description": p.description,
                        "is_self": p.id == caller_project_id,
                        "workspace_path": p.workspace_path,
                        "development_branch": p.development_branch,
                        "repos": p.repos.iter().map(|r| r.repo_id.clone()).collect::<Vec<_>>(),
                        "agent_status": snap.status,
                        "active_tool_title": snap.active_tool_title,
                        "allow_observe": snap.peer_policy.allow_observe,
                        "allow_message": snap.peer_policy.allow_message,
                    })
                })
                .collect();
            Ok(json!({ "caller_project_id": caller_project_id, "projects": list }))
        }
        "helena_observe_peer_project" => {
            let target_id = args
                .get("project_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument 'project_id'".to_string())?;
            let max_turns = args
                .get("max_turns")
                .and_then(|v| v.as_u64())
                .unwrap_or(6) as usize;
            let include_git = args
                .get("include_git_status")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            hub.observe_peer_project(Some(caller_project_id), target_id, max_turns, include_git)
                .map_err(|e| e.to_string())
        }
        "helena_send_peer_message" => {
            let target_id = args
                .get("target_project_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument 'target_project_id'".to_string())?;
            let message = args
                .get("message")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument 'message'".to_string())?
                .to_string();
            let wait_for_reply = args
                .get("wait_for_reply")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let reply = hub
                .relay_peer_message(
                    caller_project_id,
                    target_id,
                    message,
                    wait_for_reply,
                    wait_for_reply,
                )
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "delivered": true,
                "target_project_id": target_id,
                "wait_for_reply": wait_for_reply,
                "reply": reply
            }))
        }
        "helena_read_peer_inbox" => {
            let snap = hub.mark_peer_inbox_read(caller_project_id);
            Ok(json!({
                "project_id": caller_project_id,
                "messages": snap.peer_inbox
            }))
        }
        _ => Err(format!("Unknown Helena peer tool: {tool_name}")),
    }
}
