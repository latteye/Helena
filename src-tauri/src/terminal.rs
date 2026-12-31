use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

const MAX_SCROLLBACK_BYTES: usize = 256 * 1024;
const READ_CHUNK_SIZE: usize = 8192;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalSessionInfo {
    pub id: String,
    pub project_id: String,
    pub cwd: String,
    pub title: String,
    pub alive: bool,
    pub exit_code: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalOutputEvent {
    pub id: String,
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalExitEvent {
    pub id: String,
    pub exit_code: Option<u32>,
}

struct PtySession {
    id: String,
    project_id: String,
    cwd: String,
    title: String,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    alive: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<u32>>>,
    scrollback: Arc<Mutex<Vec<u8>>>,
}

impl PtySession {
    fn info(&self) -> TerminalSessionInfo {
        TerminalSessionInfo {
            id: self.id.clone(),
            project_id: self.project_id.clone(),
            cwd: self.cwd.clone(),
            title: self.title.clone(),
            alive: self.alive.load(Ordering::SeqCst),
            exit_code: self.exit_code.lock().ok().and_then(|g| *g),
        }
    }
}

pub struct TerminalManager {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<String, PtySession>>,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn spawn(
        &self,
        app: AppHandle,
        project_id: String,
        cwd: String,
        cols: u16,
        rows: u16,
    ) -> Result<TerminalSessionInfo, String> {
        let dir = resolve_terminal_dir(&cwd)?;
        let cwd_str = dir.to_string_lossy().to_string();
        let title = dir
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| cwd_str.clone());

        let pty_system = native_pty_system();
        let size = PtySize {
            rows: rows.clamp(6, 500),
            cols: cols.clamp(20, 500),
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = pty_system
            .openpty(size)
            .map_err(|e| format!("Failed to allocate PTY: {e}"))?;

        let cmd = build_shell_command(&dir);
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell: {e}"))?;
        // Drop slave side in parent so EOF propagates when the shell exits.
        drop(pair.slave);

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to take PTY writer: {e}"))?;

        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        let id = format!("term-{seq}");

        let child_arc = Arc::new(Mutex::new(child));
        let alive = Arc::new(AtomicBool::new(true));
        let exit_code: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));
        let scrollback = Arc::new(Mutex::new(Vec::<u8>::with_capacity(16 * 1024)));

        let session = PtySession {
            id: id.clone(),
            project_id,
            cwd: cwd_str,
            title,
            master: pair.master,
            writer,
            child: Arc::clone(&child_arc),
            alive: Arc::clone(&alive),
            exit_code: Arc::clone(&exit_code),
            scrollback: Arc::clone(&scrollback),
        };
        let info = session.info();

        {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "Terminal state lock poisoned".to_string())?;
            guard.insert(id.clone(), session);
        }

        // Background PTY reader thread streaming chunks to the frontend.
        let thread_id = id.clone();
        std::thread::Builder::new()
            .name(format!("helena-pty-{seq}"))
            .spawn(move || {
                run_reader_loop(app, thread_id, reader, child_arc, alive, exit_code, scrollback);
            })
            .map_err(|e| format!("Failed to start PTY reader thread: {e}"))?;

        Ok(info)
    }

    pub fn write(&self, id: &str, data_b64: &str) -> Result<(), String> {
        let bytes = BASE64
            .decode(data_b64)
            .map_err(|e| format!("Invalid base64 input: {e}"))?;
        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?;
        let session = guard
            .get_mut(id)
            .ok_or_else(|| format!("Terminal session not found: {id}"))?;
        session
            .writer
            .write_all(&bytes)
            .and_then(|_| session.writer.flush())
            .map_err(|e| format!("Failed to write to terminal: {e}"))
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let guard = self
            .sessions
            .lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?;
        let session = guard
            .get(id)
            .ok_or_else(|| format!("Terminal session not found: {id}"))?;
        session
            .master
            .resize(PtySize {
                rows: rows.clamp(6, 500),
                cols: cols.clamp(20, 500),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to resize terminal: {e}"))
    }

    pub fn close(&self, id: &str) -> Result<(), String> {
        let removed = {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "Terminal state lock poisoned".to_string())?;
            guard.remove(id)
        };
        if let Some(session) = removed {
            session.alive.store(false, Ordering::SeqCst);
            if let Ok(mut child) = session.child.lock() {
                let _ = child.kill();
            }
            drop(session);
        }
        Ok(())
    }

    pub fn list(&self, project_id: Option<&str>) -> Result<Vec<TerminalSessionInfo>, String> {
        let guard = self
            .sessions
            .lock()
            .map_err(|_| "Terminal state lock poisoned".to_string())?;
        let mut out: Vec<TerminalSessionInfo> = guard
            .values()
            .filter(|s| project_id.is_none_or(|pid| s.project_id == pid))
            .map(PtySession::info)
            .collect();
        out.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(out)
    }

    pub fn get_scrollback_b64(&self, id: &str) -> Result<String, String> {
        let scrollback_arc = {
            let guard = self
                .sessions
                .lock()
                .map_err(|_| "Terminal state lock poisoned".to_string())?;
            let session = guard
                .get(id)
                .ok_or_else(|| format!("Terminal session not found: {id}"))?;
            Arc::clone(&session.scrollback)
        };
        let buf = scrollback_arc
            .lock()
            .map_err(|_| "Terminal scrollback lock poisoned".to_string())?;
        Ok(BASE64.encode(&*buf))
    }

    pub fn close_scope(&self, project_id: &str) -> Result<usize, String> {
        let removed: Vec<PtySession> = {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "Terminal state lock poisoned".to_string())?;
            let ids: Vec<String> = guard
                .iter()
                .filter(|(_, s)| s.project_id == project_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| guard.remove(&id))
                .collect()
        };
        let count = removed.len();
        for session in removed {
            session.alive.store(false, Ordering::SeqCst);
            if let Ok(mut child) = session.child.lock() {
                let _ = child.kill();
            }
            drop(session);
        }
        Ok(count)
    }

    pub fn close_all(&self) {
        if let Ok(mut guard) = self.sessions.lock() {
            for (_, session) in guard.drain() {
                session.alive.store(false, Ordering::SeqCst);
                if let Ok(mut child) = session.child.lock() {
                    let _ = child.kill();
                }
            }
        }
    }
}

impl Drop for TerminalManager {
    fn drop(&mut self) {
        self.close_all();
    }
}

fn run_reader_loop(
    app: AppHandle,
    id: String,
    mut reader: Box<dyn Read + Send>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    alive: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<u32>>>,
    scrollback: Arc<Mutex<Vec<u8>>>,
) {
    let mut buf = [0u8; READ_CHUNK_SIZE];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let chunk = &buf[..n];
                if let Ok(mut sb) = scrollback.lock() {
                    sb.extend_from_slice(chunk);
                    if sb.len() > MAX_SCROLLBACK_BYTES {
                        let excess = sb.len() - MAX_SCROLLBACK_BYTES;
                        sb.drain(..excess);
                    }
                }
                let _ = app.emit(
                    "terminal-output",
                    TerminalOutputEvent {
                        id: id.clone(),
                        data_b64: BASE64.encode(chunk),
                    },
                );
            }
            Err(_) => break,
        }
    }

    let code = child
        .lock()
        .ok()
        .and_then(|mut c| c.wait().ok())
        .map(|status| status.exit_code());
    if let Ok(mut slot) = exit_code.lock() {
        *slot = code;
    }
    alive.store(false, Ordering::SeqCst);
    let _ = app.emit(
        "terminal-exit",
        TerminalExitEvent {
            id,
            exit_code: code,
        },
    );
}

fn expand_tilde_path(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    } else if raw == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    path.to_path_buf()
}

fn resolve_terminal_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return dirs::home_dir().ok_or_else(|| "Unable to determine home directory".to_string());
    }
    let expanded = expand_tilde_path(Path::new(trimmed));
    let canonical = std::fs::canonicalize(&expanded)
        .map_err(|e| format!("Directory does not exist ({trimmed}): {e}"))?;
    if canonical.is_file() {
        Ok(canonical.parent().unwrap_or(&canonical).to_path_buf())
    } else {
        Ok(canonical)
    }
}

#[cfg(unix)]
fn build_shell_command(dir: &Path) -> CommandBuilder {
    let shell = std::env::var("SHELL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && Path::new(s).exists())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") && Path::new("/bin/zsh").exists() {
                "/bin/zsh".to_string()
            } else if Path::new("/bin/bash").exists() {
                "/bin/bash".to_string()
            } else {
                "/bin/sh".to_string()
            }
        });

    let mut cmd = CommandBuilder::new(&shell);
    let shell_name = Path::new(&shell)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if matches!(shell_name, "zsh" | "bash" | "fish") {
        cmd.arg("-l");
    }
    cmd.cwd(dir);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "Helena");
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    cmd
}

#[cfg(windows)]
fn build_shell_command(dir: &Path) -> CommandBuilder {
    let shell = if which_windows("pwsh.exe") {
        "pwsh.exe"
    } else if which_windows("powershell.exe") {
        "powershell.exe"
    } else {
        "cmd.exe"
    };
    let mut cmd = CommandBuilder::new(shell);
    cmd.cwd(dir);
    cmd.env("TERM", "xterm-256color");
    cmd.env("TERM_PROGRAM", "Helena");
    cmd
}

#[cfg(windows)]
fn which_windows(bin: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|p| p.join(bin).is_file()))
        .unwrap_or(false)
}
