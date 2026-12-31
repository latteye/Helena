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

    pub(super) fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        self.call_with_activity(method, params, timeout, timeout)
    }

    /// Wait for a JSON-RPC response, allowing long-running streaming RPCs (such as
    /// `session/load` replaying large histories) to continue as long as stdout stays
    /// active within `idle_timeout`, bounded overall by `max_total_timeout`.
    pub(super) fn call_with_activity(
        &self,
        method: &str,
        params: Value,
        idle_timeout: Duration,
        max_total_timeout: Duration,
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
                    let last_ms = self.last_activity_ms.load(Ordering::Relaxed);
                    let idle = Duration::from_millis(now_ms().saturating_sub(last_ms));
                    let total = started.elapsed();
                    if idle >= idle_timeout || total >= max_total_timeout {
                        if let Ok(mut map) = self.pending_rpc.lock() {
                            map.remove(&id);
                        }
                        let extra = self.stderr_suffix();
                        let reason = if total >= max_total_timeout && idle < idle_timeout {
                            format!("exceeded max wait of {}s", max_total_timeout.as_secs())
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

// ---------------------------------------------------------------------------
