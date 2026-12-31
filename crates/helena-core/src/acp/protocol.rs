use super::process::{ActiveProcess, JsonRpcResponse};
use super::types::{
    next_item_id, now_ms, truncate_chars, AgentRunStatus, AvailableCommand, ContextUsage,
    PendingPermission, PermissionChoice, PromptAttachment, RemoteSessionInfo, SessionConfigChoice,
    SessionConfigOption, TimelineItem, ToolCallEntry, TurnUsage, UserAttachmentPreview,
    MAX_REPLAY_TOOL_OUTPUT_CHARS, MAX_TIMELINE_ITEMS, MAX_TOOL_OUTPUT_CHARS,
};
use super::AgentHub;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};

impl AgentHub {
    pub(super) fn mark_error_for_gen(&self, project_id: &str, expected_gen: u64, msg: String) {
        let maybe_snap = {
            let mut map = self.lock_sessions();
            let Some(entry) = map.get_mut(project_id) else {
                return;
            };
            if entry.generation != expected_gen {
                return;
            }
            entry.replaying_history = false;
            entry.snapshot.status = AgentRunStatus::Error;
            entry.snapshot.last_error = Some(msg);
            entry.snapshot.last_activity_ms = now_ms();
            Some(entry.snapshot.clone())
        };
        if let Some(snap) = maybe_snap {
            self.emit_snapshot(snap);
        }
    }

    pub(super) fn handle_process_exit(&self, project_id: &str, exited_proc: &Weak<ActiveProcess>) {
        let (reap_proc, snap) = {
            let mut map = self.lock_sessions();
            let Some(entry) = map.get_mut(project_id) else {
                return;
            };
            // Only transition if this is still the active process for the project.
            let is_current = entry
                .process
                .as_ref()
                .zip(exited_proc.upgrade())
                .map(|(cur, old)| Arc::ptr_eq(cur, &old))
                .unwrap_or(false);
            if !is_current {
                return;
            }
            let exited_handle = entry.process.take();
            entry.replaying_history = false;
            if let Some(ref p) = exited_handle {
                p.alive.store(false, Ordering::SeqCst);
                if let Ok(mut pending) = p.pending_rpc.lock() {
                    pending.clear();
                }
            }
            // Preserve explicit Error state from startup/init instead of masking it as Stopped.
            if !matches!(
                entry.snapshot.status,
                AgentRunStatus::Stopped | AgentRunStatus::Error
            ) {
                entry.snapshot.status = AgentRunStatus::Stopped;
            }
            entry.snapshot.pending_permissions.clear();
            entry.snapshot.active_tool_title = None;
            entry.snapshot.turn_started_at_ms = None;
            finish_streaming_assistant(&mut entry.snapshot.timeline, Some("exited".into()), None);
            entry.snapshot.last_activity_ms = now_ms();
            (exited_handle, entry.snapshot.clone())
        };
        // Reap the exited child outside the lock so Unix zombies never accumulate.
        if let Some(proc_ref) = reap_proc {
            proc_ref.kill();
        }
        self.emit_snapshot(snap);
    }

    pub(super) fn handle_acp_line(&self, project_id: &str, proc_ref: &ActiveProcess, val: Value) {
        let method = val.get("method").and_then(|v| v.as_str());
        let id_opt = val.get("id");

        // 1. Response to a client->server RPC call.
        if method.is_none() {
            if let Some(id_num) = id_opt.and_then(|v| v.as_u64()) {
                let tx = proc_ref
                    .pending_rpc
                    .lock()
                    .ok()
                    .and_then(|mut m| m.remove(&id_num));
                if let Some(tx) = tx {
                    let _ = tx.send(JsonRpcResponse {
                        result: val.get("result").cloned(),
                        error: val.get("error").cloned(),
                    });
                }
            }
            return;
        }

        let method = method.unwrap();

        // 2. Server->client request requiring a response.
        if let Some(rpc_id) = id_opt {
            if method == "session/request_permission" {
                let params = val.get("params").cloned().unwrap_or(Value::Null);
                let req_id = next_item_id("perm");
                if let Ok(mut map) = proc_ref.pending_server_requests.lock() {
                    map.insert(req_id.clone(), rpc_id.clone());
                }

                let tc = params.get("toolCall").cloned().unwrap_or(Value::Null);
                let tool_call_id = tc
                    .get("toolCallId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let title = tc
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Tool permission")
                    .to_string();
                let kind = tc
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("other")
                    .to_string();
                let command_preview = tc
                    .pointer("/rawInput/command")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| {
                        tc.get("rawInput")
                            .filter(|v| !v.is_null())
                            .map(|v| truncate_chars(&v.to_string(), 400))
                    })
                    .unwrap_or_default();
                let read_only = params
                    .pointer("/_meta/github.com~1copilot/readOnly")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);

                let options: Vec<PermissionChoice> = params
                    .get("options")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|o| {
                                Some(PermissionChoice {
                                    option_id: o.get("optionId")?.as_str()?.to_string(),
                                    kind: o
                                        .get("kind")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("allow_once")
                                        .to_string(),
                                    name: o
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("Allow")
                                        .to_string(),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let snap = {
                    let mut map = self.lock_sessions();
                    let Some(entry) = map.get_mut(project_id) else {
                        return;
                    };
                    entry.snapshot.pending_permissions.push(PendingPermission {
                        request_id: req_id,
                        tool_call_id,
                        title: title.clone(),
                        kind,
                        command_preview,
                        read_only,
                        options,
                        timestamp_ms: now_ms(),
                    });
                    entry.snapshot.status = AgentRunStatus::AwaitingPermission;
                    entry.snapshot.active_tool_title = Some(title);
                    entry.snapshot.last_activity_ms = now_ms();
                    entry.snapshot.clone()
                };
                self.emit_snapshot(snap);
            } else {
                // Unknown server->client request: return JSON-RPC MethodNotFound so agent never hangs.
                let _ = proc_ref.write_json(&json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "error": { "code": -32601, "message": format!("Unsupported client method: {method}") }
                }));
            }
            return;
        }

        // 3. Server->client notification: session/update
        if method == "session/update" {
            let Some(update) = val.pointer("/params/update") else {
                return;
            };
            self.apply_session_update(project_id, update);
        }
    }

    pub(super) fn apply_session_update(&self, project_id: &str, update: &Value) {
        let kind = update
            .get("sessionUpdate")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let snap_opt = {
            let mut map = self.lock_sessions();
            let Some(entry) = map.get_mut(project_id) else {
                return;
            };
            let mut changed = true;

            if let Some(buf) = entry.silent_capture.as_mut() {
                match kind {
                    "agent_message_chunk" => {
                        if let Some(chunk) = extract_text_content(update.get("content")) {
                            buf.push_str(&chunk);
                        }
                        return;
                    }
                    "agent_thought_chunk" | "usage_update" => {
                        return;
                    }
                    _ => {}
                }
            }

            let replaying = entry.replaying_history;
            let s = &mut entry.snapshot;

            match kind {
                "agent_message_chunk" => {
                    if let Some(chunk) = extract_text_content(update.get("content")) {
                        // Surface startup warnings (e.g. skill budget warnings before any prompt)
                        // as System notices, but never misclassify replayed assistant history during
                        // `session/load` while status is still `Starting`.
                        let is_startup_warning = !replaying
                            && (s.status == AgentRunStatus::Starting
                                || (s.status == AgentRunStatus::Idle
                                    && !matches!(
                                        s.timeline.last(),
                                        Some(TimelineItem::Assistant { streaming: true, .. })
                                    )
                                    && chunk.starts_with("Warning:")));
                        if is_startup_warning {
                            push_timeline_item(
                                &mut s.timeline,
                                TimelineItem::System {
                                    id: next_item_id("sys"),
                                    level: "warning".into(),
                                    text: chunk,
                                    timestamp_ms: now_ms(),
                                },
                            );
                        } else {
                            let target = ensure_streaming_assistant(&mut s.timeline);
                            if let TimelineItem::Assistant { text, .. } = target {
                                text.push_str(&chunk);
                            }
                        }
                    }
                }
                "agent_thought_chunk" => {
                    if let Some(chunk) = extract_text_content(update.get("content")) {
                        let target = ensure_streaming_assistant(&mut s.timeline);
                        if let TimelineItem::Assistant { thought, .. } = target {
                            thought.push_str(&chunk);
                        }
                    }
                }
                "user_message_chunk" => {
                    // Emitted during session/load history replay!
                    if let Some(chunk) = extract_text_content(update.get("content")) {
                        if let Some(TimelineItem::User { text, .. }) = s.timeline.last_mut() {
                            text.push_str(&chunk);
                        } else {
                            finish_streaming_assistant(&mut s.timeline, None, None);
                            push_timeline_item(
                                &mut s.timeline,
                                TimelineItem::User {
                                    id: next_item_id("usr"),
                                    text: chunk,
                                    timestamp_ms: now_ms(),
                                    from_peer_project: None,
                                    attachments: Vec::new(),
                                },
                            );
                        }
                    }
                }
                "tool_call" => {
                    let tc_id = update
                        .get("toolCallId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let title = update
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Tool call")
                        .to_string();
                    let tc_kind = update
                        .get("kind")
                        .and_then(|v| v.as_str())
                        .unwrap_or("other")
                        .to_string();
                    let status = update
                        .get("status")
                        .and_then(|v| v.as_str())
                        .unwrap_or("pending")
                        .to_string();
                    let input_preview = update
                        .get("rawInput")
                        .filter(|v| !v.is_null())
                        .map(|v| {
                            v.get("command")
                                .and_then(|c| c.as_str())
                                .map(|c| c.to_string())
                                .unwrap_or_else(|| truncate_chars(&v.to_string(), 600))
                        })
                        .unwrap_or_default();

                    if !replaying {
                        s.active_tool_title = Some(title.clone());
                    }
                    let target = ensure_streaming_assistant(&mut s.timeline);
                    if let TimelineItem::Assistant { tool_calls, .. } = target {
                        if let Some(existing) =
                            tool_calls.iter_mut().find(|t| t.tool_call_id == tc_id)
                        {
                            existing.title = title;
                            existing.status = status;
                            if !input_preview.is_empty() {
                                existing.input_preview = input_preview;
                            }
                        } else {
                            tool_calls.push(ToolCallEntry {
                                tool_call_id: tc_id,
                                title,
                                kind: tc_kind,
                                status,
                                input_preview,
                                output_preview: String::new(),
                                read_only: false,
                            });
                        }
                    }
                }
                "tool_call_update" => {
                    let tc_id = update
                        .get("toolCallId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let new_status = update.get("status").and_then(|v| v.as_str());
                    let out_text = extract_tool_output_text(update);

                    if !replaying
                        && matches!(new_status, Some("completed") | Some("failed") | Some("denied"))
                    {
                        s.active_tool_title = None;
                    }
                    let max_out_chars = if replaying {
                        MAX_REPLAY_TOOL_OUTPUT_CHARS
                    } else {
                        MAX_TOOL_OUTPUT_CHARS
                    };
                    let target = ensure_streaming_assistant(&mut s.timeline);
                    if let TimelineItem::Assistant { tool_calls, .. } = target {
                        if let Some(existing) =
                            tool_calls.iter_mut().find(|t| t.tool_call_id == tc_id)
                        {
                            if let Some(st) = new_status {
                                existing.status = st.to_string();
                            }
                            if !out_text.is_empty() {
                                existing.output_preview =
                                    truncate_chars(&out_text, max_out_chars);
                            }
                        }
                    }
                }
                "config_option_update" => {
                    let opts = parse_config_options(update.get("configOptions"));
                    if !opts.is_empty() {
                        s.config_options = opts.clone();
                        self.save_cached_config_options(s.active_account.as_ref(), &opts);
                    }
                }
                "available_commands_update" => {
                    if let Some(arr) = update.get("availableCommands").and_then(|v| v.as_array()) {
                        s.available_commands = arr
                            .iter()
                            .filter_map(|c| {
                                Some(AvailableCommand {
                                    name: c.get("name")?.as_str()?.to_string(),
                                    description: c
                                        .get("description")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    hint: c
                                        .pointer("/input/hint")
                                        .and_then(|v| v.as_str())
                                        .map(|h| h.to_string()),
                                })
                            })
                            .collect();
                    }
                }
                "usage_update" => {
                    if let (Some(used), Some(size)) = (
                        update.get("used").and_then(|v| v.as_u64()),
                        update.get("size").and_then(|v| v.as_u64()),
                    ) {
                        s.usage = Some(ContextUsage { used, size });
                    }
                }
                _ => {
                    changed = false;
                }
            }

            if changed {
                s.last_activity_ms = now_ms();
                // During `session/load`, Copilot can burst thousands of historical
                // `session/update` notifications. Avoid cloning and broadcasting the full
                // snapshot on every single replay event; `start_session` emits one complete
                // snapshot as soon as `session/load` finishes.
                if replaying {
                    None
                } else {
                    Some(s.clone())
                }
            } else {
                None
            }
        };

        if let Some(snap) = snap_opt {
            self.emit_snapshot(snap);
        }
    }
}

pub(super) fn push_timeline_item(timeline: &mut Vec<TimelineItem>, item: TimelineItem) {
    timeline.push(item);
    if timeline.len() > MAX_TIMELINE_ITEMS {
        let excess = timeline.len() - MAX_TIMELINE_ITEMS;
        timeline.drain(0..excess);
    }
}

pub(super) fn ensure_streaming_assistant(timeline: &mut Vec<TimelineItem>) -> &mut TimelineItem {
    let needs_new = !matches!(
        timeline.last(),
        Some(TimelineItem::Assistant { streaming: true, .. })
    );
    if needs_new {
        push_timeline_item(
            timeline,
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
    timeline.last_mut().unwrap()
}

pub(super) fn finish_streaming_assistant(
    timeline: &mut [TimelineItem],
    stop_reason: Option<String>,
    usage: Option<TurnUsage>,
) {
    for item in timeline.iter_mut().rev() {
        if let TimelineItem::Assistant {
            streaming,
            stop_reason: sr,
            usage: us,
            ..
        } = item
        {
            if *streaming {
                *streaming = false;
                if stop_reason.is_some() {
                    *sr = stop_reason;
                }
                if usage.is_some() {
                    *us = usage;
                }
                break;
            }
        }
    }
}

fn extract_text_content(val: Option<&Value>) -> Option<String> {
    let v = val?;
    if let Some(s) = v.get("text").and_then(|t| t.as_str()) {
        return Some(s.to_string());
    }
    if let Some(s) = v.as_str() {
        return Some(s.to_string());
    }
    None
}

fn extract_tool_output_text(update: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(arr) = update.get("content").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(t) = item.pointer("/content/text").and_then(|v| v.as_str()) {
                parts.push(t.to_string());
            } else if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(t.to_string());
            }
        }
    }
    if parts.is_empty() {
        if let Some(raw) = update.pointer("/rawOutput/content").and_then(|v| v.as_str()) {
            parts.push(raw.to_string());
        }
    }
    parts.join("\n")
}

pub(super) fn parse_remote_sessions(res: &Value) -> Vec<RemoteSessionInfo> {
    let mut out = Vec::new();
    if let Some(arr) = res.get("sessions").and_then(|v| v.as_array()) {
        for s in arr {
            let sid = s.get("sessionId").and_then(|v| v.as_str()).unwrap_or("");
            if sid.is_empty() {
                continue;
            }
            out.push(RemoteSessionInfo {
                session_id: sid.to_string(),
                cwd: s
                    .get("cwd")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                title: s
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Untitled session")
                    .to_string(),
                updated_at: s
                    .get("updatedAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }
    // Sort newest-first using ISO-8601 updated_at timestamps when present.
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub(super) fn parse_config_options(val: Option<&Value>) -> Vec<SessionConfigOption> {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|opt| {
            let id = opt.get("id")?.as_str()?.to_string();
            let name = opt
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            let category = opt
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let description = opt
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let current_value = opt
                .get("currentValue")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let mut seen_vals = std::collections::HashSet::new();
            let options: Vec<SessionConfigChoice> = opt
                .get("options")
                .and_then(|v| v.as_array())
                .map(|oarr| {
                    oarr.iter()
                        .filter_map(|o| {
                            let value = o.get("value")?.as_str()?.to_string();
                            if !seen_vals.insert(value.clone()) {
                                return None;
                            }
                            let oname = o
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&value)
                                .to_string();
                            let odesc = o
                                .get("description")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            Some(SessionConfigChoice {
                                value,
                                name: oname,
                                description: odesc,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(SessionConfigOption {
                id,
                name,
                category,
                description,
                current_value,
                options,
            })
        })
        .collect()
}

const MAX_ATTACHED_FILE_BYTES: usize = 48 * 1024;

fn read_safe_workspace_file(workspace_root: &Path, relative_path: &str) -> Option<String> {
    let trimmed = relative_path.trim().trim_start_matches("./");
    if trimmed.is_empty() || Path::new(trimmed).is_absolute() {
        return None;
    }
    let root_canon = std::fs::canonicalize(workspace_root).ok()?;
    let candidate = root_canon.join(trimmed);
    let cand_canon = std::fs::canonicalize(&candidate).ok()?;
    if !cand_canon.starts_with(&root_canon) || !cand_canon.is_file() {
        return None;
    }
    let bytes = std::fs::read(&cand_canon).ok()?;
    // Reject binary files containing NUL bytes
    let slice = &bytes[..bytes.len().min(MAX_ATTACHED_FILE_BYTES)];
    if slice.contains(&0) {
        return None;
    }
    let mut text = String::from_utf8_lossy(slice).to_string();
    if bytes.len() > MAX_ATTACHED_FILE_BYTES {
        text.push_str("\n... [truncated]");
    }
    Some(text)
}

pub(super) fn build_acp_prompt_blocks(
    text: &str,
    attachments: &[PromptAttachment],
    workspace_root: &Path,
) -> (Vec<Value>, Vec<UserAttachmentPreview>) {
    let mut blocks: Vec<Value> = Vec::new();
    let mut previews: Vec<UserAttachmentPreview> = Vec::new();
    let mut file_sections: Vec<String> = Vec::new();

    for att in attachments {
        match att {
            PromptAttachment::Image {
                name,
                mime_type,
                data_base64,
            } => {
                let mime = if mime_type.trim().is_empty() {
                    "image/png"
                } else {
                    mime_type.trim()
                };
                let data = data_base64
                    .trim()
                    .split_once(",")
                    .map(|(_, b)| b)
                    .unwrap_or_else(|| data_base64.trim());
                if data.is_empty() {
                    continue;
                }
                blocks.push(json!({
                    "type": "image",
                    "mimeType": mime,
                    "data": data,
                }));
                let preview_url = if data.len() <= 2 * 1024 * 1024 {
                    Some(format!("data:{mime};base64,{data}"))
                } else {
                    None
                };
                previews.push(UserAttachmentPreview {
                    kind: "image".into(),
                    name: name.clone(),
                    mime_type: Some(mime.to_string()),
                    relative_path: None,
                    preview_data_url: preview_url,
                });
            }
            PromptAttachment::File {
                name,
                relative_path,
                content,
            } => {
                let rel = relative_path.trim();
                let resolved_content = content
                    .clone()
                    .filter(|s| !s.is_empty())
                    .or_else(|| read_safe_workspace_file(workspace_root, rel));
                if let Some(body) = resolved_content {
                    let capped = if body.len() > MAX_ATTACHED_FILE_BYTES {
                        let mut end = MAX_ATTACHED_FILE_BYTES;
                        while !body.is_char_boundary(end) {
                            end = end.saturating_sub(1);
                        }
                        format!("{}\n... [truncated]", &body[..end])
                    } else {
                        body
                    };
                    file_sections.push(format!(
                        "<attached_file path=\"{}\">\n{}\n</attached_file>",
                        if rel.is_empty() { name } else { rel },
                        capped
                    ));
                } else if !rel.is_empty() {
                    file_sections.push(format!("<attached_file path=\"{rel}\" />"));
                }
                previews.push(UserAttachmentPreview {
                    kind: "file".into(),
                    name: name.clone(),
                    mime_type: None,
                    relative_path: Some(if rel.is_empty() {
                        name.clone()
                    } else {
                        rel.to_string()
                    }),
                    preview_data_url: None,
                });
            }
        }
    }

    let mut combined_text = String::new();
    if !text.is_empty() {
        combined_text.push_str(text);
    } else if !attachments.is_empty() {
        combined_text.push_str("Please inspect the attached content.");
    }
    if !file_sections.is_empty() {
        if !combined_text.is_empty() {
            combined_text.push_str("\n\n");
        }
        combined_text.push_str(&file_sections.join("\n\n"));
    }
    if !combined_text.is_empty() {
        blocks.push(json!({
            "type": "text",
            "text": combined_text,
        }));
    }

    (blocks, previews)
}
