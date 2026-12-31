use super::types::{now_ms, CopilotBinaryStatus};
use crate::error::{HelenaError, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

pub(super) struct JsonRpcResponse {
    pub(super) result: Option<Value>,
    pub(super) error: Option<Value>,
}

pub(super) struct ActiveProcess {
    pub(super) child: Mutex<Child>,
    pub(super) stdin: Mutex<ChildStdin>,
    pub(super) next_id: AtomicU64,
    pub(super) pending_rpc: Mutex<HashMap<u64, mpsc::Sender<JsonRpcResponse>>>,
    pub(super) pending_server_requests: Mutex<HashMap<String, Value>>, // request_id -> original JSON-RPC id
    pub(super) stderr_tail: Arc<Mutex<VecDeque<String>>>,
    pub(super) alive: Arc<AtomicBool>,
    pub(super) last_activity_ms: Arc<AtomicU64>,
}

impl ActiveProcess {
    pub(super) fn write_json(&self, value: &Value) -> Result<()> {
        let mut line = serde_json::to_string(value)?;
        line.push('\n');
        let mut stdin = self
            .stdin
            .lock()
            .map_err(|_| HelenaError::Acp("ACP stdin lock poisoned".into()))?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|e| HelenaError::Acp(format!("Failed writing to ACP process: {e}")))
    }

    fn stderr_suffix(&self) -> String {
        let stderr_hint = self
            .stderr_tail
            .lock()
            .ok()
            .map(|q| q.iter().cloned().collect::<Vec<_>>().join(" | "))
            .unwrap_or_default();
        if stderr_hint.is_empty() {
            String::new()
        } else {
            format!(" (stderr: {stderr_hint})")
        }
    }

    fn has_pending_server_requests(&self) -> bool {
        self.pending_server_requests
            .lock()
            .map(|m| !m.is_empty())
            .unwrap_or(false)
    }

    pub(super) fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        self.call_with_activity(method, params, Some(timeout), Some(timeout))
    }

    /// Wait for a JSON-RPC response.
    ///
    /// - `idle_timeout`: optional cap on silence between stdout updates. Paused
    ///   while the agent is waiting for user input on a server request (e.g.
    ///   `session/request_permission`).
    /// - `max_total_timeout`: optional hard wall-clock ceiling for bounded
    ///   control RPCs (`session/new`, `session/load`, etc.).
    ///
    /// Pass `(None, None)` for interactive `session/prompt` turns, matching ACP
    /// v1 semantics where a single prompt turn can run indefinitely across tool
    /// calls and sub-agents until completion, explicit `session/cancel`, or
    /// child process exit.
    pub(super) fn call_with_activity(
        &self,
        method: &str,
        params: Value,
        idle_timeout: Option<Duration>,
        max_total_timeout: Option<Duration>,
    ) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let mut map = self
                .pending_rpc
                .lock()
                .map_err(|_| HelenaError::Acp("ACP RPC lock poisoned".into()))?;
            map.insert(id, tx);
        }
        self.last_activity_ms.store(now_ms(), Ordering::Relaxed);
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Err(e) = self.write_json(&req) {
            if let Ok(mut map) = self.pending_rpc.lock() {
                map.remove(&id);
            }
            return Err(e);
        }
        let started = Instant::now();
        let poll_slice = Duration::from_millis(250);
        loop {
            match rx.recv_timeout(poll_slice) {
                Ok(resp) => {
                    if let Some(err) = resp.error {
                        let msg = err
                            .get("message")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| err.to_string());
                        return Err(HelenaError::Acp(format!("{method} failed: {msg}")));
                    } else {
                        return Ok(resp.result.unwrap_or(Value::Null));
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if let Ok(mut map) = self.pending_rpc.lock() {
                        map.remove(&id);
                    }
                    let extra = self.stderr_suffix();
                    return Err(HelenaError::Acp(format!(
                        "ACP process closed while waiting for '{method}'{extra}"
                    )));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !self.alive.load(Ordering::SeqCst) {
                        if let Ok(mut map) = self.pending_rpc.lock() {
                            map.remove(&id);
                        }
                        let extra = self.stderr_suffix();
                        return Err(HelenaError::Acp(format!(
                            "ACP process exited while waiting for '{method}'{extra}"
                        )));
                    }
                    let awaiting_user = self.has_pending_server_requests();
                    if awaiting_user {
                        self.last_activity_ms.store(now_ms(), Ordering::Relaxed);
                    }
                    let last_ms = self.last_activity_ms.load(Ordering::Relaxed);
                    let idle = Duration::from_millis(now_ms().saturating_sub(last_ms));
                    let total = started.elapsed();
                    let idle_exceeded = !awaiting_user && idle_timeout.is_some_and(|t| idle >= t);
                    let total_exceeded = max_total_timeout.is_some_and(|t| total >= t);
                    if idle_exceeded || total_exceeded {
                        if let Ok(mut map) = self.pending_rpc.lock() {
                            map.remove(&id);
                        }
                        let extra = self.stderr_suffix();
                        let reason = if total_exceeded && !idle_exceeded {
                            format!(
                                "exceeded max wait of {}s",
                                max_total_timeout.unwrap_or_default().as_secs()
                            )
                        } else {
                            format!("timed out after {}s of inactivity", idle.as_secs())
                        };
                        return Err(HelenaError::Acp(format!(
                            "ACP request '{method}' {reason}{extra}"
                        )));
                    }
                }
            }
        }
    }

    pub(super) fn notify(&self, method: &str, params: Value) -> Result<()> {
        let req = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.write_json(&req)
    }

    pub(super) fn respond_to_server_request(&self, request_id: &str, result: Value) -> Result<()> {
        let rpc_id = {
            let mut map = self
                .pending_server_requests
                .lock()
                .map_err(|_| HelenaError::Acp("ACP server-request lock poisoned".into()))?;
            map.remove(request_id).ok_or_else(|| {
                HelenaError::NotFound(format!("Permission request '{request_id}' already resolved"))
            })?
        };
        self.last_activity_ms.store(now_ms(), Ordering::Relaxed);
        let resp = json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "result": result,
        });
        self.write_json(&resp)
    }

    pub(super) fn cancel_all_server_requests(&self) {
        let drained: Vec<Value> = {
            if let Ok(mut map) = self.pending_server_requests.lock() {
                map.drain().map(|(_, v)| v).collect()
            } else {
                Vec::new()
            }
        };
        for rpc_id in drained {
            let _ = self.write_json(&json!({
                "jsonrpc": "2.0",
                "id": rpc_id,
                "result": { "outcome": { "outcome": "cancelled" } },
            }));
        }
    }

    pub(super) fn kill(&self) {
        self.alive.store(false, Ordering::SeqCst);
        self.cancel_all_server_requests();
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Ok(mut map) = self.pending_rpc.lock() {
            map.clear();
        }
    }
}

pub(super) fn build_copilot_command(bin: &Path) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let is_batch_shim = bin
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
            .unwrap_or(false);
        let mut cmd = if is_batch_shim {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(bin);
            c
        } else {
            Command::new(bin)
        };
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(windows))]
    {
        Command::new(bin)
    }
}

/// Discovers the local `copilot` binary across PATH and common user/Homebrew install
/// paths so GUI apps launched outside a login shell still work seamlessly.
pub fn resolve_copilot_binary() -> Option<PathBuf> {
    #[cfg(windows)]
    let bin_names: &[&str] = &["copilot.exe", "copilot.cmd", "copilot.bat"];
    #[cfg(not(windows))]
    let bin_names: &[&str] = &["copilot"];

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for bin_name in bin_names {
                let cand = dir.join(bin_name);
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }
    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        extra_dirs.push(home.join(".local/bin"));
        extra_dirs.push(home.join(".npm-global/bin"));
        extra_dirs.push(home.join(".cargo/bin"));
        extra_dirs.push(home.join("bin"));
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            extra_dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA") {
            extra_dirs.push(PathBuf::from(local_appdata).join("Programs").join("copilot"));
        }
    }
    #[cfg(not(windows))]
    {
        extra_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
    }
    for dir in extra_dirs {
        for bin_name in bin_names {
            let cand = dir.join(bin_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

pub(super) fn build_enriched_path() -> Option<std::ffi::OsString> {
    let mut dirs_vec: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    let mut extras = Vec::new();
    if let Some(home) = dirs::home_dir() {
        extras.push(home.join(".local/bin"));
        extras.push(home.join(".cargo/bin"));
        extras.push(home.join(".npm-global/bin"));
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        extras.push(PathBuf::from(appdata).join("npm"));
    }
    if !cfg!(windows) {
        extras.push(PathBuf::from("/opt/homebrew/bin"));
        extras.push(PathBuf::from("/usr/local/bin"));
    }
    for e in extras {
        if e.is_dir() && !dirs_vec.contains(&e) {
            dirs_vec.push(e);
        }
    }
    std::env::join_paths(dirs_vec).ok()
}

pub fn check_copilot_binary_status() -> CopilotBinaryStatus {
    let Some(bin) = resolve_copilot_binary() else {
        return CopilotBinaryStatus {
            found: false,
            binary_path: None,
            version: None,
        };
    };
    let mut cmd = build_copilot_command(&bin);
    cmd.arg("--version");
    if let Some(enriched) = build_enriched_path() {
        cmd.env("PATH", enriched);
    }
    let version = cmd
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .next()
                .unwrap_or("")
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty());

    CopilotBinaryStatus {
        found: true,
        binary_path: Some(bin.to_string_lossy().to_string()),
        version,
    }
}

pub(super) fn is_rpc_timeout_error(res: &Result<Value>) -> bool {
    match res {
        Err(HelenaError::Acp(msg)) => {
            msg.contains("timed out after ") || msg.contains("exceeded max wait of ")
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;
    use std::thread;

    fn spawn_sink_process() -> Arc<ActiveProcess> {
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "findstr /V \"__helena_never__\""]);
            c
        } else {
            Command::new("cat")
        };
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn dummy stdin sink");
        let stdin = child.stdin.take().expect("stdin piped");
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
    }

    #[test]
    fn unbounded_prompt_waits_for_completion_and_detects_process_exit() {
        let proc_ref = spawn_sink_process();
        let responder = Arc::clone(&proc_ref);
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(350));
            let tx = responder
                .pending_rpc
                .lock()
                .unwrap()
                .remove(&1)
                .expect("pending rpc 1");
            tx.send(JsonRpcResponse {
                result: Some(json!({ "stopReason": "end_turn" })),
                error: None,
            })
            .unwrap();
        });

        let res = proc_ref
            .call_with_activity("session/prompt", json!({}), None, None)
            .expect("unbounded call succeeds");
        assert_eq!(res["stopReason"], "end_turn");
        handle.join().unwrap();

        // When the process exits mid-wait, an unbounded call must abort promptly.
        let killer = Arc::clone(&proc_ref);
        let kill_handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(120));
            killer.kill();
        });
        let err = proc_ref
            .call_with_activity("session/prompt", json!({}), None, None)
            .expect_err("exited process aborts wait");
        kill_handle.join().unwrap();
        assert!(!is_rpc_timeout_error(&Err(err)));
    }

    #[test]
    fn idle_timeout_pauses_while_waiting_for_permission_approval() {
        let proc_ref = spawn_sink_process();
        proc_ref
            .pending_server_requests
            .lock()
            .unwrap()
            .insert("perm-1".into(), json!(99));

        let responder = Arc::clone(&proc_ref);
        let handle = thread::spawn(move || {
            // Sleep longer than the 200ms idle timeout while perm-1 is pending.
            thread::sleep(Duration::from_millis(450));
            responder
                .respond_to_server_request(
                    "perm-1",
                    json!({ "outcome": { "outcome": "selected", "optionId": "allow" } }),
                )
                .unwrap();
            thread::sleep(Duration::from_millis(60));
            let tx = responder
                .pending_rpc
                .lock()
                .unwrap()
                .remove(&1)
                .expect("pending rpc 1");
            tx.send(JsonRpcResponse {
                result: Some(json!({ "stopReason": "end_turn" })),
                error: None,
            })
            .unwrap();
        });

        let res = proc_ref
            .call_with_activity(
                "session/prompt",
                json!({}),
                Some(Duration::from_millis(200)),
                None,
            )
            .expect("idle timer should pause while awaiting permission");
        assert_eq!(res["stopReason"], "end_turn");
        handle.join().unwrap();
        proc_ref.kill();
    }

    #[test]
    fn bounded_control_rpc_still_times_out() {
        let proc_ref = spawn_sink_process();
        let res = proc_ref.call("session/list", json!({}), Duration::from_millis(120));
        assert!(is_rpc_timeout_error(&res));
        proc_ref.kill();
    }
}

// ---------------------------------------------------------------------------
