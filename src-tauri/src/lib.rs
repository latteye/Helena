mod terminal;

use helena_core::acp::{
    check_copilot_binary_status, list_copilot_accounts, resolve_copilot_binary, AgentHub,
    AgentSessionSnapshot, CopilotAccountSwitchResult, CopilotAccountUsage, CopilotAccountsState,
    CopilotBinaryStatus, PeerPolicy, ProjectAgentStatusBadge, PromptAttachment, RemoteSessionInfo,
    SessionConfigOption, SessionSearchHit,
};
use helena_core::git::{
    inspect_project_worktrees, probe_git_repo, probe_git_repos_batch, GitRepoProbe, WorktreeStatus,
};
use helena_core::git_review::{
    get_repo_diff_summary, get_repo_file_diff, list_project_repos_for_review, read_repo_file_full,
    DiffMode, FileDiffDetail, FullFileContent, RepoDiffSummary, ReviewRepoSummary,
};
use helena_core::github::{
    add_pr_issue_comment, fetch_pr_review_discussion, lookup_branch_pr, probe_gh_cli_status,
    reply_to_pr_review_thread, set_pr_review_thread_resolved, submit_pr_review, BranchPrLookup,
    GhCliStatus, PrConversationComment, PrNewInlineComment, PrReviewComment, PrReviewDiscussion,
    PrReviewThreadResolvedResult,
};
use helena_core::importer::{
    import_ai_config, import_instructions_batch, import_mcps_batch, import_skill_dir,
    import_skills_batch, scan_ai_config_with_store, scan_instructions_dir, scan_mcps_dir,
    scan_skills_dir, AiConfigImportOptions, AiConfigImportReport, AiConfigScanResult,
    InstructionBatchImportReport, InstructionImportItem, InstructionScanMode,
    InstructionScanResult, McpBatchImportReport, McpImportItem, McpScanResult,
    SkillBatchImportReport, SkillImportItem, SkillScanMode, SkillScanResult,
};
use helena_core::store::{expand_tilde, parse_mcp_json_str, EffectiveInstructionPreview};
use helena_core::sync::{apply_sync, plan_sync, remove_sync, SyncApplyResult, SyncPlan};
use helena_core::workspace::{
    adopt_existing_workspace, scan_existing_workspace, WorkspaceAdoptReport, WorkspaceAdoptRequest,
    WorkspaceScanResult,
};
use helena_core::{
    CopilotAccountRef, HelenaStore, InstructionDoc, InstructionLayer, LibraryConfig,
    LibrarySnapshot, McpPackage, ProjectProfile, RepoCatalogEntry, SkillDetail,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use terminal::{TerminalManager, TerminalSessionInfo};

fn default_theme() -> String {
    "helena-dark".into()
}

fn default_true() -> bool {
    true
}

const MIN_PR_REVIEW_POLL_MINUTES: u32 = 5;
const DEFAULT_PR_REVIEW_POLL_MINUTES: u32 = 10;
const MAX_PR_REVIEW_POLL_MINUTES: u32 = 1440;

fn default_pr_review_poll_minutes() -> u32 {
    DEFAULT_PR_REVIEW_POLL_MINUTES
}

fn default_external_terminal() -> String {
    "system".to_string()
}

fn clamp_pr_review_poll_minutes(minutes: u32) -> u32 {
    minutes.clamp(MIN_PR_REVIEW_POLL_MINUTES, MAX_PR_REVIEW_POLL_MINUTES)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub library_path: String,
    pub language: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_true")]
    pub desktop_notifications: bool,
    #[serde(default = "default_true")]
    pub notification_sound: bool,
    #[serde(default)]
    pub auto_keep_awake: bool,
    #[serde(default = "default_true")]
    pub github_pr_status: bool,
    #[serde(default = "default_pr_review_poll_minutes")]
    pub github_pr_review_poll_minutes: u32,
    #[serde(default = "default_external_terminal")]
    pub external_terminal: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            library_path: HelenaStore::default_library_path()
                .to_string_lossy()
                .to_string(),
            language: "auto".into(),
            theme: default_theme(),
            desktop_notifications: true,
            notification_sound: true,
            auto_keep_awake: false,
            github_pr_status: true,
            github_pr_review_poll_minutes: DEFAULT_PR_REVIEW_POLL_MINUTES,
            external_terminal: default_external_terminal(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalOption {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalDetectionResult {
    pub os: String,
    pub options: Vec<TerminalOption>,
}

#[derive(Debug, Default)]
struct KeepAwakeInner {
    enabled: bool,
    child: Option<std::process::Child>,
}

struct KeepAwakeManager {
    inner: Mutex<KeepAwakeInner>,
}

impl KeepAwakeManager {
    fn new() -> Self {
        Self {
            inner: Mutex::new(KeepAwakeInner::default()),
        }
    }

    fn is_enabled(&self) -> bool {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return false,
        };
        if let Some(child) = guard.child.as_mut() {
            if let Ok(Some(_)) = child.try_wait() {
                guard.child = None;
                guard.enabled = false;
            }
        }
        guard.enabled
    }

    fn set_enabled(&self, enabled: bool) -> Result<bool, String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if !enabled {
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.enabled = false;
            return Ok(false);
        }

        if guard.enabled {
            if let Some(child) = guard.child.as_mut() {
                if child.try_wait().ok().flatten().is_none() {
                    return Ok(true);
                }
            }
        }

        let child = spawn_keep_awake_process()?;
        guard.child = Some(child);
        guard.enabled = true;
        Ok(true)
    }

    fn disable(&self) {
        let _ = self.set_enabled(false);
    }
}

fn spawn_keep_awake_process() -> Result<std::process::Child, String> {
    #[cfg(target_os = "macos")]
    {
        let pid = std::process::id().to_string();
        std::process::Command::new("caffeinate")
            .args(["-i", "-d", "-w", &pid])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to start caffeinate: {e}"))
    }

    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class Pwr { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags); }';
[Pwr]::SetThreadExecutionState(0x80000003) | Out-Null;
while ($true) { Start-Sleep -Seconds 30; [Pwr]::SetThreadExecutionState(0x80000003) | Out-Null }
"#;
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to start keep-awake PowerShell helper: {e}"))
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("systemd-inhibit")
            .args([
                "--what=idle:sleep",
                "--who=Helena",
                "--why=Keep system awake while agents run",
                "sleep",
                "infinity",
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to start systemd-inhibit: {e}"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditorInfo {
    pub id: String,
    pub name: String,
    pub available: bool,
}

fn cli_on_path(bin: &str) -> bool {
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return true;
        }
        #[cfg(target_os = "windows")]
        {
            for ext in ["exe", "cmd", "bat"] {
                if dir.join(format!("{bin}.{ext}")).is_file() {
                    return true;
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        for extra in ["/usr/local/bin", "/opt/homebrew/bin"] {
            if Path::new(extra).join(bin).is_file() {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "macos")]
fn macos_app_exists(app_name: &str) -> bool {
    let home_apps = dirs::home_dir().map(|h| h.join("Applications").join(app_name));
    Path::new("/Applications").join(app_name).exists()
        || home_apps.map(|p| p.exists()).unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
fn macos_app_exists(_app_name: &str) -> bool {
    false
}

fn resolve_cli_bin(bin: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(target_os = "windows")]
        {
            for ext in ["exe", "cmd", "bat"] {
                let c = dir.join(format!("{bin}.{ext}"));
                if c.is_file() {
                    return Some(c);
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        for extra in ["/usr/local/bin", "/opt/homebrew/bin"] {
            let candidate = Path::new(extra).join(bin);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

struct AppState {
    settings: Mutex<AppSettings>,
    hub: Arc<AgentHub>,
    keep_awake: KeepAwakeManager,
    terminal_manager: TerminalManager,
}

fn settings_file_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(HelenaStore::default_library_path)
        .join("helena")
        .join("app-settings.json")
}

fn load_app_settings() -> AppSettings {
    let path = settings_file_path();
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&raw) {
            parsed.github_pr_review_poll_minutes =
                clamp_pr_review_poll_minutes(parsed.github_pr_review_poll_minutes);
            return parsed;
        }
    }
    AppSettings::default()
}

fn persist_app_settings(settings: &AppSettings) -> Result<(), String> {
    let path = settings_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(path, format!("{json}\n")).map_err(|e| e.to_string())
}

fn open_store(state: &State<'_, AppState>) -> Result<HelenaStore, String> {
    let guard = state.settings.lock().map_err(|e| e.to_string())?;
    HelenaStore::open_or_init(&guard.library_path).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_app_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let guard = state.settings.lock().map_err(|e| e.to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
fn update_app_settings(
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.github_pr_review_poll_minutes =
        clamp_pr_review_poll_minutes(settings.github_pr_review_poll_minutes);
    // Validate the new library directory by initializing/opening it first.
    HelenaStore::open_or_init(&settings.library_path).map_err(|e| e.to_string())?;
    persist_app_settings(&settings)?;
    state.hub.set_library_path(PathBuf::from(&settings.library_path));
    let mut guard = state.settings.lock().map_err(|e| e.to_string())?;
    *guard = settings.clone();
    Ok(settings)
}

#[tauri::command]
fn get_library_snapshot(state: State<'_, AppState>) -> Result<LibrarySnapshot, String> {
    open_store(&state)?.snapshot().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_library_config(
    state: State<'_, AppState>,
    config: LibraryConfig,
) -> Result<LibraryConfig, String> {
    let store = open_store(&state)?;
    store.save_config(&config).map_err(|e| e.to_string())?;
    store.load_config().map_err(|e| e.to_string())
}

#[tauri::command]
fn upsert_repo(
    state: State<'_, AppState>,
    entry: RepoCatalogEntry,
) -> Result<RepoCatalogEntry, String> {
    open_store(&state)?
        .upsert_repo(entry)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_repo(state: State<'_, AppState>, repo_id: String) -> Result<(), String> {
    open_store(&state)?
        .delete_repo(&repo_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_skill(state: State<'_, AppState>, skill_id: String) -> Result<SkillDetail, String> {
    open_store(&state)?
        .get_skill(&skill_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_skill_md(
    state: State<'_, AppState>,
    skill_id: String,
    content: String,
) -> Result<SkillDetail, String> {
    open_store(&state)?
        .save_skill_md(&skill_id, &content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_skill(state: State<'_, AppState>, skill_id: String) -> Result<(), String> {
    open_store(&state)?
        .delete_skill(&skill_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn import_skill_folder(
    state: State<'_, AppState>,
    source_dir: String,
    skill_id_override: Option<String>,
    overwrite: bool,
) -> Result<SkillDetail, String> {
    let store = open_store(&state)?;
    import_skill_dir(
        &store,
        Path::new(&source_dir),
        skill_id_override.as_deref(),
        overwrite,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_skills_folder(
    state: State<'_, AppState>,
    source_dir: String,
    mode: SkillScanMode,
    include_archive: bool,
) -> Result<SkillScanResult, String> {
    let store = open_store(&state)?;
    scan_skills_dir(&store, Path::new(&source_dir), mode, include_archive)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn import_skills_selection(
    state: State<'_, AppState>,
    items: Vec<SkillImportItem>,
    overwrite: bool,
) -> Result<SkillBatchImportReport, String> {
    let store = open_store(&state)?;
    import_skills_batch(&store, &items, overwrite).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_mcps(state: State<'_, AppState>) -> Result<Vec<McpPackage>, String> {
    open_store(&state)?.list_mcps().map_err(|e| e.to_string())
}

#[tauri::command]
fn get_mcp(state: State<'_, AppState>, mcp_id: String) -> Result<McpPackage, String> {
    open_store(&state)?
        .get_mcp(&mcp_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_mcp(
    state: State<'_, AppState>,
    mcp_id: String,
    description: String,
    raw_json: String,
) -> Result<McpPackage, String> {
    let (parsed_desc, servers) = parse_mcp_json_str(&raw_json).map_err(|e| e.to_string())?;
    let final_desc = if description.trim().is_empty() {
        parsed_desc
    } else {
        description
    };
    open_store(&state)?
        .save_mcp(&mcp_id, &final_desc, servers)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_mcp(state: State<'_, AppState>, mcp_id: String) -> Result<(), String> {
    open_store(&state)?
        .delete_mcp(&mcp_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_mcps_folder(
    state: State<'_, AppState>,
    source_dir: String,
    mode: SkillScanMode,
) -> Result<McpScanResult, String> {
    let store = open_store(&state)?;
    scan_mcps_dir(&store, Path::new(&source_dir), mode).map_err(|e| e.to_string())
}

#[tauri::command]
fn import_mcps_selection(
    state: State<'_, AppState>,
    items: Vec<McpImportItem>,
    overwrite: bool,
) -> Result<McpBatchImportReport, String> {
    let store = open_store(&state)?;
    import_mcps_batch(&store, &items, overwrite).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_global_instruction(
    state: State<'_, AppState>,
    id: String,
    content: String,
) -> Result<InstructionDoc, String> {
    open_store(&state)?
        .save_global_instruction(&id, &content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_global_instruction(state: State<'_, AppState>, id: String) -> Result<(), String> {
    open_store(&state)?
        .delete_global_instruction(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_repo_instruction(
    state: State<'_, AppState>,
    repo_id: String,
    content: String,
) -> Result<InstructionDoc, String> {
    open_store(&state)?
        .save_repo_instruction(&repo_id, &content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_repo_instruction(state: State<'_, AppState>, repo_id: String) -> Result<(), String> {
    open_store(&state)?
        .delete_repo_instruction(&repo_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_project(
    state: State<'_, AppState>,
    profile: ProjectProfile,
) -> Result<ProjectProfile, String> {
    open_store(&state)?
        .save_project(profile)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_project(state: State<'_, AppState>, project_id: String) -> Result<(), String> {
    open_store(&state)?
        .delete_project(&project_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_project_instructions(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<InstructionDoc>, String> {
    open_store(&state)?
        .list_project_instructions(&project_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_project_instruction(
    state: State<'_, AppState>,
    project_id: String,
    instruction_id: String,
    content: String,
) -> Result<InstructionDoc, String> {
    open_store(&state)?
        .save_project_instruction(&project_id, &instruction_id, &content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_project_instruction(
    state: State<'_, AppState>,
    project_id: String,
    instruction_id: String,
) -> Result<(), String> {
    open_store(&state)?
        .delete_project_instruction(&project_id, &instruction_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn resolve_project_instructions(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<InstructionDoc>, String> {
    let store = open_store(&state)?;
    let project = store.get_project(&project_id).map_err(|e| e.to_string())?;
    store
        .resolve_project_instructions(&project)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn inspect_worktrees(
    state: State<'_, AppState>,
    project_id: String,
    workspace_override: Option<String>,
) -> Result<Vec<WorktreeStatus>, String> {
    let lib_path = {
        let guard = state.settings.lock().map_err(|e| e.to_string())?;
        guard.library_path.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let store = HelenaStore::open_or_init(&lib_path).map_err(|e| e.to_string())?;
        let project = store.get_project(&project_id).map_err(|e| e.to_string())?;
        let ws = workspace_override
            .as_deref()
            .or(project.workspace_path.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Workspace path is not configured for this project.".to_string())?;
        inspect_project_worktrees(&store, &project, Path::new(ws)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn plan_project_sync(
    state: State<'_, AppState>,
    project_id: String,
    workspace_override: Option<String>,
) -> Result<SyncPlan, String> {
    let store = open_store(&state)?;
    let ws = workspace_override.as_deref().map(Path::new);
    plan_sync(&store, &project_id, ws).map_err(|e| e.to_string())
}

#[tauri::command]
fn apply_project_sync(
    state: State<'_, AppState>,
    project_id: String,
    workspace_override: Option<String>,
    provision_worktrees: bool,
) -> Result<SyncApplyResult, String> {
    let store = open_store(&state)?;
    let ws = workspace_override.as_deref().map(Path::new);
    apply_sync(&store, &project_id, ws, provision_worktrees).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_project_sync(workspace_path: String) -> Result<SyncPlan, String> {
    remove_sync(Path::new(&workspace_path)).map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan_ai_config_dir(
    state: State<'_, AppState>,
    source_dir: String,
) -> Result<AiConfigScanResult, String> {
    let store = open_store(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        scan_ai_config_with_store(&store, Path::new(&source_dir)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
async fn import_ai_config_dir(
    state: State<'_, AppState>,
    source_dir: String,
    options: AiConfigImportOptions,
) -> Result<AiConfigImportReport, String> {
    let store = open_store(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        import_ai_config(&store, Path::new(&source_dir), &options).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
fn read_skill_file(
    state: State<'_, AppState>,
    skill_id: String,
    relative_path: String,
) -> Result<String, String> {
    open_store(&state)?
        .read_skill_file(&skill_id, &relative_path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn probe_git_repo_path(path: String) -> Result<GitRepoProbe, String> {
    tauri::async_runtime::spawn_blocking(move || probe_git_repo(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn probe_git_repo_paths(paths: Vec<String>) -> Result<Vec<GitRepoProbe>, String> {
    tauri::async_runtime::spawn_blocking(move || probe_git_repos_batch(&paths))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn preview_project_effective_instructions(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<EffectiveInstructionPreview, String> {
    open_store(&state)?
        .preview_effective_instructions(&project_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_instructions_folder(
    state: State<'_, AppState>,
    source_dir: String,
    mode: InstructionScanMode,
    layer: InstructionLayer,
    project_id: Option<String>,
) -> Result<InstructionScanResult, String> {
    let store = open_store(&state)?;
    scan_instructions_dir(
        &store,
        Path::new(&source_dir),
        mode,
        layer,
        project_id.as_deref(),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn import_instructions_selection(
    state: State<'_, AppState>,
    layer: InstructionLayer,
    project_id: Option<String>,
    items: Vec<InstructionImportItem>,
    overwrite: bool,
) -> Result<InstructionBatchImportReport, String> {
    let store = open_store(&state)?;
    import_instructions_batch(&store, layer, project_id.as_deref(), &items, overwrite)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan_workspace_folder(
    state: State<'_, AppState>,
    workspace_dir: String,
) -> Result<WorkspaceScanResult, String> {
    let lib_path = {
        let guard = state.settings.lock().map_err(|e| e.to_string())?;
        guard.library_path.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let store = HelenaStore::open_or_init(&lib_path).map_err(|e| e.to_string())?;
        scan_existing_workspace(&store, Path::new(&workspace_dir)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn adopt_workspace_folder(
    state: State<'_, AppState>,
    request: WorkspaceAdoptRequest,
) -> Result<WorkspaceAdoptReport, String> {
    let store = open_store(&state)?;
    adopt_existing_workspace(&store, request).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Git Code Review Commands
// ---------------------------------------------------------------------------

#[tauri::command]
async fn list_project_review_repos(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<ReviewRepoSummary>, String> {
    let lib_path = {
        let guard = state.settings.lock().map_err(|e| e.to_string())?;
        guard.library_path.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let store = HelenaStore::open_or_init(&lib_path).map_err(|e| e.to_string())?;
        list_project_repos_for_review(&store, &project_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_review_diff_summary(
    repo_path: String,
    base_ref: Option<String>,
    mode: DiffMode,
) -> Result<RepoDiffSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        get_repo_diff_summary(Path::new(&repo_path), mode, base_ref.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_review_file_diff(
    repo_path: String,
    file_path: String,
    base_ref: Option<String>,
    mode: DiffMode,
) -> Result<FileDiffDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        get_repo_file_diff(Path::new(&repo_path), &file_path, mode, base_ref.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_review_file_full(
    repo_path: String,
    file_path: String,
    base_ref: Option<String>,
    mode: DiffMode,
) -> Result<FullFileContent, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_repo_file_full(Path::new(&repo_path), &file_path, mode, base_ref.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// ACP Agent Hub & Cross-Project Peer Collaboration Commands
// ---------------------------------------------------------------------------

#[tauri::command]
async fn check_copilot_status() -> Result<CopilotBinaryStatus, String> {
    tauri::async_runtime::spawn_blocking(check_copilot_binary_status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn agent_get_session(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AgentSessionSnapshot, String> {
    Ok(state.hub.get_session_snapshot(&project_id))
}

#[tauri::command]
fn agent_list_status_badges(
    state: State<'_, AppState>,
) -> Result<Vec<ProjectAgentStatusBadge>, String> {
    Ok(state.hub.list_all_status_badges())
}

#[tauri::command]
async fn agent_start_session(
    state: State<'_, AppState>,
    project_id: String,
    resume_session_id: Option<String>,
) -> Result<AgentSessionSnapshot, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.start_session(&project_id, resume_session_id.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_stop_session(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AgentSessionSnapshot, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || hub.stop_session(&project_id))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn agent_close_tab_session(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || hub.close_session_tab(&project_id))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
struct WorkspaceFileEntry {
    relative_path: String,
    name: String,
    size_bytes: u64,
}

fn collect_workspace_files(root: &Path, query: &str, limit: usize) -> Vec<WorkspaceFileEntry> {
    const IGNORED_DIRS: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "build",
        ".next",
        ".nuxt",
        ".venv",
        "venv",
        "__pycache__",
        ".cache",
        ".idea",
        ".vscode",
        ".turbo",
        "coverage",
    ];
    let q = query.trim().to_lowercase();
    let mut results: Vec<WorkspaceFileEntry> = Vec::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut visited = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        if depth > 6 || visited >= 3000 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited >= 3000 {
                break;
            }
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().to_string();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                if IGNORED_DIRS.contains(&file_name.as_str()) {
                    continue;
                }
                if file_name.starts_with('.') && file_name != ".github" {
                    continue;
                }
                stack.push((path, depth + 1));
            } else if ft.is_file() {
                let Ok(rel) = path.strip_prefix(root) else {
                    continue;
                };
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if !q.is_empty() && !rel_str.to_lowercase().contains(&q) {
                    continue;
                }
                let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                results.push(WorkspaceFileEntry {
                    relative_path: rel_str,
                    name: file_name,
                    size_bytes,
                });
            }
        }
    }

    results.sort_by(|a, b| {
        if !q.is_empty() {
            let a_name = a.name.to_lowercase().starts_with(&q);
            let b_name = b.name.to_lowercase().starts_with(&q);
            if a_name != b_name {
                return b_name.cmp(&a_name);
            }
        }
        a.relative_path.len().cmp(&b.relative_path.len())
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    results.truncate(limit.clamp(1, 200));
    results
}

#[tauri::command]
async fn workspace_list_files(
    state: State<'_, AppState>,
    project_id: String,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<WorkspaceFileEntry>, String> {
    let store = open_store(&state)?;
    let snap = store.snapshot().map_err(|e| e.to_string())?;
    let project = snap
        .projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| format!("Project '{project_id}' not found"))?;
    let Some(ws) = project.workspace_path else {
        return Ok(Vec::new());
    };
    let root = expand_tilde(Path::new(&ws));
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let q = query.unwrap_or_default();
    let lim = limit.unwrap_or(60);
    tauri::async_runtime::spawn_blocking(move || collect_workspace_files(&root, &q, lim))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn agent_send_prompt(
    state: State<'_, AppState>,
    project_id: String,
    text: String,
    attachments: Option<Vec<PromptAttachment>>,
) -> Result<AgentSessionSnapshot, String> {
    let hub = Arc::clone(&state.hub);
    let atts = attachments.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        hub.send_prompt_with_attachments(&project_id, text, atts, None)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_cancel_turn(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AgentSessionSnapshot, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.cancel_turn(&project_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_respond_permission(
    state: State<'_, AppState>,
    project_id: String,
    request_id: String,
    option_id: Option<String>,
) -> Result<AgentSessionSnapshot, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.respond_permission(&project_id, &request_id, option_id.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_set_config_option(
    state: State<'_, AppState>,
    project_id: String,
    config_id: String,
    value: String,
) -> Result<AgentSessionSnapshot, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.set_config_option(&project_id, &config_id, &value)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_get_config_options(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<SessionConfigOption>, String> {
    let fallback_cwd = open_store(&state)
        .ok()
        .and_then(|store| store.snapshot().ok())
        .and_then(|snap| {
            snap.projects
                .into_iter()
                .find(|p| p.id == project_id)
                .and_then(|p| {
                    p.workspace_path
                        .as_deref()
                        .map(|s| expand_tilde(Path::new(s)))
                })
        })
        .unwrap_or_else(std::env::temp_dir);
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.get_config_options(&project_id, &fallback_cwd)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_get_account_usage(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> Result<CopilotAccountUsage, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.fetch_account_usage_for_project(project_id.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_copilot_accounts() -> Result<CopilotAccountsState, String> {
    tauri::async_runtime::spawn_blocking(|| list_copilot_accounts().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn switch_copilot_account(
    state: State<'_, AppState>,
    login: String,
    host: String,
) -> Result<CopilotAccountSwitchResult, String> {
    let hub = Arc::clone(&state.hub);
    let target = CopilotAccountRef { login, host };
    tauri::async_runtime::spawn_blocking(move || {
        hub.switch_global_account(&target)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_project_copilot_account(
    state: State<'_, AppState>,
    project_id: String,
    account: Option<CopilotAccountRef>,
) -> Result<CopilotAccountSwitchResult, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.set_project_account(&project_id, account)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn configured_external_terminal(state: &State<'_, AppState>) -> String {
    state
        .settings
        .lock()
        .ok()
        .map(|s| s.external_terminal.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_external_terminal)
}

#[tauri::command]
fn open_copilot_login_terminal(state: State<'_, AppState>) -> Result<(), String> {
    let copilot_cmd = resolve_copilot_binary()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "copilot".to_string());
    let preferred = configured_external_terminal(&state);

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let script_path = std::env::temp_dir().join(format!(
            "helena-copilot-login-{}.command",
            std::process::id()
        ));
        let escaped = copilot_cmd.replace('\'', "'\\''");
        let script = format!(
            "#!/bin/sh\ntrap 'rm -f \"$0\"' EXIT\nprintf '\\nStarting GitHub Copilot CLI login...\\n\\n'\n'{}' login\nprintf '\\nDone. You can return to Helena and click Refresh.\\n'\n",
            escaped
        );
        fs::write(&script_path, script)
            .map_err(|e| format!("Failed to prepare login script: {e}"))?;
        let mut perms = fs::metadata(&script_path)
            .map_err(|e| e.to_string())?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_path, perms).map_err(|e| e.to_string())?;

        match preferred.as_str() {
            "kitty" => {
                let mut cmd = std::process::Command::new("open");
                cmd.args(["-na", "kitty", "--args", "sh"]).arg(&script_path);
                if spawn_reaped(cmd).is_ok() {
                    return Ok(());
                }
            }
            "iterm" => {
                let app_name = if macos_app_exists("iTerm.app") {
                    "iTerm"
                } else {
                    "iTerm2"
                };
                let mut cmd = std::process::Command::new("open");
                cmd.arg("-a").arg(app_name).arg(&script_path);
                if spawn_reaped(cmd).is_ok() {
                    return Ok(());
                }
            }
            _ => {}
        }

        let mut cmd = std::process::Command::new("open");
        cmd.arg("-a").arg("Terminal").arg(&script_path);
        spawn_reaped(cmd).map_err(|e| format!("Failed to launch Terminal: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        match preferred.as_str() {
            "pwsh" => {
                let mut cmd = std::process::Command::new("pwsh");
                cmd.args(["-NoExit", "-Command", &format!("& '{}' login", copilot_cmd)]);
                if spawn_reaped(cmd).is_ok() {
                    return Ok(());
                }
            }
            "powershell" => {
                let mut cmd = std::process::Command::new("powershell");
                cmd.args(["-NoExit", "-Command", &format!("& '{}' login", copilot_cmd)]);
                if spawn_reaped(cmd).is_ok() {
                    return Ok(());
                }
            }
            "cmd" => {
                let mut cmd = std::process::Command::new("cmd");
                cmd.args(["/C", "start", "", "cmd", "/K", &copilot_cmd, "login"]);
                spawn_reaped(cmd).map_err(|e| format!("Failed to launch cmd: {e}"))?;
                return Ok(());
            }
            _ => {}
        }
        let mut wt_cmd = std::process::Command::new("wt");
        wt_cmd.args(["cmd", "/K", &copilot_cmd, "login"]);
        if spawn_reaped(wt_cmd).is_ok() {
            return Ok(());
        }
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "start", "", "cmd", "/K", &copilot_cmd, "login"]);
        spawn_reaped(cmd).map_err(|e| format!("Failed to launch terminal: {e}"))?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let escaped = copilot_cmd.replace('\'', "'\\''");
        let shell_line = format!("'{escaped}' login; printf '\\nPress Enter to close...'; read -r _");
        let candidates: &[(&str, &[&str])] = &[
            ("kitty", &["sh", "-c"]),
            ("alacritty", &["-e", "sh", "-c"]),
            ("wezterm", &["start", "--", "sh", "-c"]),
            ("gnome-terminal", &["--", "sh", "-c"]),
            ("konsole", &["-e", "sh", "-c"]),
            ("x-terminal-emulator", &["-e", "sh", "-c"]),
            ("xterm", &["-e", "sh", "-c"]),
        ];
        if preferred != "system" {
            if let Some((bin, args)) = candidates.iter().find(|(b, _)| *b == preferred.as_str()) {
                let mut cmd = std::process::Command::new(bin);
                cmd.args(*args).arg(&shell_line);
                if spawn_reaped(cmd).is_ok() {
                    return Ok(());
                }
            }
        }
        for (bin, args) in candidates {
            let mut cmd = std::process::Command::new(bin);
            cmd.args(*args).arg(&shell_line);
            if spawn_reaped(cmd).is_ok() {
                return Ok(());
            }
        }
        Err("No terminal emulator found; please run `copilot login` in your terminal.".into())
    }
}

#[tauri::command]
async fn agent_run_slash_command(
    state: State<'_, AppState>,
    project_id: String,
    command: String,
) -> Result<String, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.run_silent_slash_command(&project_id, &command)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_list_remote_sessions(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<RemoteSessionInfo>, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.list_remote_sessions(&project_id)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_search_sessions(
    state: State<'_, AppState>,
    query: String,
    project_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SessionSearchHit>, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.search_sessions(&query, project_id.as_deref(), limit.unwrap_or(40))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn agent_clear_session_cache(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AgentSessionSnapshot, String> {
    Ok(state.hub.clear_session_cache(&project_id))
}

/// Spawn a fire-and-forget external process and reap its exit status on a background thread
/// so Unix systems do not accumulate `<defunct>` zombie processes across long sessions.
fn spawn_reaped(mut cmd: std::process::Command) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
fn open_in_file_manager(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Path is empty".into());
    }
    let expanded = expand_tilde(Path::new(trimmed));
    let canonical = fs::canonicalize(&expanded)
        .map_err(|e| format!("Path does not exist ({trimmed}): {e}"))?;

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if canonical.is_file() {
            cmd.arg("-R").arg(&canonical);
        } else {
            cmd.arg(&canonical);
        }
        spawn_reaped(cmd).map_err(|e| format!("Failed to open Finder: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("explorer");
        if canonical.is_file() {
            cmd.arg(format!("/select,{}", canonical.display()));
        } else {
            cmd.arg(&canonical);
        }
        spawn_reaped(cmd).map_err(|e| format!("Failed to open Explorer: {e}"))?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if canonical.is_file() {
            canonical.parent().unwrap_or(&canonical).to_path_buf()
        } else {
            canonical
        };
        let mut cmd = std::process::Command::new("xdg-open");
        cmd.arg(&dir);
        spawn_reaped(cmd).map_err(|e| format!("Failed to open file manager: {e}"))?;
        Ok(())
    }
}

#[tauri::command]
fn detect_installed_terminals() -> TerminalDetectionResult {
    #[cfg(target_os = "macos")]
    {
        let iterm_available = macos_app_exists("iTerm.app") || macos_app_exists("iTerm2.app");
        let kitty_available = macos_app_exists("kitty.app") || cli_on_path("kitty");
        TerminalDetectionResult {
            os: "macos".to_string(),
            options: vec![
                TerminalOption {
                    id: "system".to_string(),
                    name: "Terminal.app".to_string(),
                    available: true,
                    is_default: true,
                },
                TerminalOption {
                    id: "iterm".to_string(),
                    name: "iTerm".to_string(),
                    available: iterm_available,
                    is_default: false,
                },
                TerminalOption {
                    id: "kitty".to_string(),
                    name: "Kitty".to_string(),
                    available: kitty_available,
                    is_default: false,
                },
            ],
        }
    }

    #[cfg(target_os = "windows")]
    {
        TerminalDetectionResult {
            os: "windows".to_string(),
            options: vec![
                TerminalOption {
                    id: "system".to_string(),
                    name: "System Default".to_string(),
                    available: true,
                    is_default: true,
                },
                TerminalOption {
                    id: "wt".to_string(),
                    name: "Windows Terminal".to_string(),
                    available: cli_on_path("wt"),
                    is_default: false,
                },
                TerminalOption {
                    id: "pwsh".to_string(),
                    name: "PowerShell 7".to_string(),
                    available: cli_on_path("pwsh"),
                    is_default: false,
                },
                TerminalOption {
                    id: "powershell".to_string(),
                    name: "Windows PowerShell".to_string(),
                    available: cli_on_path("powershell"),
                    is_default: false,
                },
                TerminalOption {
                    id: "cmd".to_string(),
                    name: "Command Prompt".to_string(),
                    available: true,
                    is_default: false,
                },
            ],
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let specs: &[(&str, &str)] = &[
            ("kitty", "Kitty"),
            ("alacritty", "Alacritty"),
            ("wezterm", "WezTerm"),
            ("gnome-terminal", "GNOME Terminal"),
            ("konsole", "Konsole"),
            ("xterm", "XTerm"),
        ];
        let mut options = vec![TerminalOption {
            id: "system".to_string(),
            name: "System Default".to_string(),
            available: true,
            is_default: true,
        }];
        for (id, name) in specs {
            options.push(TerminalOption {
                id: (*id).to_string(),
                name: (*name).to_string(),
                available: cli_on_path(id),
                is_default: false,
            });
        }
        TerminalDetectionResult {
            os: "linux".to_string(),
            options,
        }
    }
}

fn launch_external_terminal_at(dir: &Path, preferred: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        match preferred {
            "kitty" => {
                if !macos_app_exists("kitty.app") && !cli_on_path("kitty") {
                    return Err(
                        "Kitty is not installed. Install Kitty or choose another terminal in Settings."
                            .into(),
                    );
                }
                let mut cmd = std::process::Command::new("open");
                cmd.args(["-na", "kitty", "--args", "--directory"]).arg(dir);
                spawn_reaped(cmd).map_err(|e| format!("Failed to launch Kitty: {e}"))?;
                Ok(())
            }
            "iterm" => {
                let app_name = if macos_app_exists("iTerm.app") {
                    "iTerm"
                } else if macos_app_exists("iTerm2.app") {
                    "iTerm2"
                } else {
                    return Err(
                        "iTerm is not installed. Install iTerm2 or choose another terminal in Settings."
                            .into(),
                    );
                };
                let mut cmd = std::process::Command::new("open");
                cmd.arg("-a").arg(app_name).arg(dir);
                spawn_reaped(cmd).map_err(|e| format!("Failed to launch {app_name}: {e}"))?;
                Ok(())
            }
            _ => {
                let mut cmd = std::process::Command::new("open");
                cmd.arg("-a").arg("Terminal").arg(dir);
                spawn_reaped(cmd).map_err(|e| format!("Failed to launch Terminal: {e}"))?;
                Ok(())
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        match preferred {
            "wt" => {
                let mut wt_cmd = std::process::Command::new("wt");
                wt_cmd.arg("-d").arg(dir);
                spawn_reaped(wt_cmd)
                    .map_err(|e| format!("Failed to launch Windows Terminal: {e}"))?;
                return Ok(());
            }
            "pwsh" => {
                let mut cmd = std::process::Command::new("cmd");
                cmd.args(["/C", "start", "", "/D"]).arg(dir).arg("pwsh");
                spawn_reaped(cmd).map_err(|e| format!("Failed to launch PowerShell 7: {e}"))?;
                return Ok(());
            }
            "powershell" => {
                let mut cmd = std::process::Command::new("cmd");
                cmd.args(["/C", "start", "", "/D"]).arg(dir).arg("powershell");
                spawn_reaped(cmd)
                    .map_err(|e| format!("Failed to launch Windows PowerShell: {e}"))?;
                return Ok(());
            }
            "cmd" => {
                let mut cmd = std::process::Command::new("cmd");
                cmd.args(["/C", "start", "", "/D"]).arg(dir).arg("cmd");
                spawn_reaped(cmd).map_err(|e| format!("Failed to launch cmd: {e}"))?;
                return Ok(());
            }
            _ => {}
        }
        let mut wt_cmd = std::process::Command::new("wt");
        wt_cmd.arg("-d").arg(dir);
        if spawn_reaped(wt_cmd).is_ok() {
            return Ok(());
        }
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "start", "", "/D"]).arg(dir).arg("cmd");
        spawn_reaped(cmd).map_err(|e| format!("Failed to launch terminal: {e}"))?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if preferred != "system" {
            let mut cmd = std::process::Command::new(preferred);
            match preferred {
                "kitty" => {
                    cmd.arg("--directory").arg(dir);
                }
                "alacritty" => {
                    cmd.arg("--working-directory").arg(dir);
                }
                "wezterm" => {
                    cmd.args(["start", "--cwd"]).arg(dir);
                }
                _ => {
                    cmd.current_dir(dir);
                }
            }
            spawn_reaped(cmd).map_err(|e| format!("Failed to launch {preferred}: {e}"))?;
            return Ok(());
        }
        if let Ok(term) = std::env::var("TERMINAL") {
            let t = term.trim();
            if !t.is_empty() {
                let mut cmd = std::process::Command::new(t);
                cmd.current_dir(dir);
                if spawn_reaped(cmd).is_ok() {
                    return Ok(());
                }
            }
        }
        let candidates: &[(&str, &[&str])] = &[
            ("x-terminal-emulator", &[]),
            ("gnome-terminal", &[]),
            ("konsole", &[]),
            ("alacritty", &[]),
            ("kitty", &[]),
            ("wezterm", &["start"]),
            ("xterm", &[]),
        ];
        for (bin, args) in candidates {
            let mut cmd = std::process::Command::new(bin);
            cmd.args(*args).current_dir(dir);
            if spawn_reaped(cmd).is_ok() {
                return Ok(());
            }
        }
        Err("No supported terminal emulator found on PATH".into())
    }
}

#[tauri::command]
fn open_in_terminal(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Path is empty".into());
    }
    let expanded = expand_tilde(Path::new(trimmed));
    let canonical = fs::canonicalize(&expanded)
        .map_err(|e| format!("Path does not exist ({trimmed}): {e}"))?;
    let dir = if canonical.is_file() {
        canonical.parent().unwrap_or(&canonical).to_path_buf()
    } else {
        canonical
    };
    let preferred = configured_external_terminal(&state);
    launch_external_terminal_at(&dir, &preferred)
}

#[tauri::command]
fn terminal_spawn(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
) -> Result<TerminalSessionInfo, String> {
    state.terminal_manager.spawn(app, project_id, cwd, cols, rows)
}

#[tauri::command]
fn terminal_write(
    state: State<'_, AppState>,
    id: String,
    data_b64: String,
) -> Result<(), String> {
    state.terminal_manager.write(&id, &data_b64)
}

#[tauri::command]
fn terminal_resize(
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.terminal_manager.resize(&id, cols, rows)
}

#[tauri::command]
fn terminal_close(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.terminal_manager.close(&id)
}

#[tauri::command]
fn terminal_close_scope(state: State<'_, AppState>, project_id: String) -> Result<usize, String> {
    state.terminal_manager.close_scope(&project_id)
}

#[tauri::command]
fn terminal_list(
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> Result<Vec<TerminalSessionInfo>, String> {
    state.terminal_manager.list(project_id.as_deref())
}

#[tauri::command]
fn terminal_get_scrollback(state: State<'_, AppState>, id: String) -> Result<String, String> {
    state.terminal_manager.get_scrollback_b64(&id)
}

#[tauri::command]
fn detect_installed_editors() -> Vec<EditorInfo> {
    let specs: &[(&str, &str, &str, &str)] = &[
        ("vscode", "VS Code", "code", "Visual Studio Code.app"),
        ("cursor", "Cursor", "cursor", "Cursor.app"),
        ("zed", "Zed", "zed", "Zed.app"),
        ("windsurf", "Windsurf", "windsurf", "Windsurf.app"),
        ("idea", "IntelliJ IDEA", "idea", "IntelliJ IDEA.app"),
        ("pycharm", "PyCharm", "pycharm", "PyCharm.app"),
        ("sublime", "Sublime Text", "subl", "Sublime Text.app"),
    ];
    let mut out = Vec::new();
    for (id, name, cli, mac_app) in specs {
        let available = cli_on_path(cli) || macos_app_exists(mac_app);
        out.push(EditorInfo {
            id: (*id).to_string(),
            name: (*name).to_string(),
            available,
        });
    }
    out
}

#[tauri::command]
fn open_in_editor(
    state: State<'_, AppState>,
    editor_id: String,
    path: String,
    line: Option<u32>,
) -> Result<(), String> {
    let target = expand_tilde(Path::new(path.trim()));
    if !target.exists() {
        return Err(format!("Path does not exist: {}", target.display()));
    }
    match editor_id.as_str() {
        "file_manager" => return open_in_file_manager(target.to_string_lossy().to_string()),
        "terminal" => return open_in_terminal(state, target.to_string_lossy().to_string()),
        _ => {}
    }

    let (cli, mac_app, goto_style) = match editor_id.as_str() {
        "vscode" => ("code", "Visual Studio Code", "vscode"),
        "cursor" => ("cursor", "Cursor", "vscode"),
        "windsurf" => ("windsurf", "Windsurf", "vscode"),
        "zed" => ("zed", "Zed", "colon"),
        "sublime" => ("subl", "Sublime Text", "colon"),
        "idea" => ("idea", "IntelliJ IDEA", "jetbrains"),
        "pycharm" => ("pycharm", "PyCharm", "jetbrains"),
        other => return Err(format!("Unsupported editor: {other}")),
    };

    if let Some(bin) = resolve_cli_bin(cli) {
        let mut cmd = std::process::Command::new(bin);
        match (goto_style, line) {
            ("vscode", Some(ln)) if target.is_file() => {
                cmd.arg("-g").arg(format!("{}:{ln}", target.display()));
            }
            ("colon", Some(ln)) if target.is_file() => {
                cmd.arg(format!("{}:{ln}", target.display()));
            }
            ("jetbrains", Some(ln)) if target.is_file() => {
                cmd.arg("--line").arg(ln.to_string()).arg(&target);
            }
            _ => {
                cmd.arg(&target);
            }
        }
        cmd.stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        spawn_reaped(cmd).map_err(|e| format!("Failed to launch {editor_id}: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        cmd.args(["-a", mac_app]).arg(&target);
        spawn_reaped(cmd).map_err(|e| format!("Failed to launch {mac_app}: {e}"))?;
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = mac_app;
        Err(format!("Editor CLI '{cli}' not found on PATH"))
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid URL".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let is_http = lower.starts_with("https://") || lower.starts_with("http://");
    let host = trimmed
        .split_once("://")
        .map(|(_, rest)| rest.split('/').next().unwrap_or(""))
        .unwrap_or("");
    if !is_http || host.is_empty() {
        return Err("Only http:// and https:// URLs can be opened in the browser".to_string());
    }

    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(trimmed);
        c
    };

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", trimmed]);
        c
    };

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(trimmed);
        c
    };

    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    spawn_reaped(cmd).map_err(|e| format!("Failed to open URL: {e}"))?;
    Ok(())
}

#[tauri::command]
fn get_keep_awake_status(state: State<'_, AppState>) -> bool {
    state.keep_awake.is_enabled()
}

#[tauri::command]
fn set_keep_awake(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    state.keep_awake.set_enabled(enabled)
}

#[tauri::command]
fn send_desktop_notification(title: String, body: String) -> Result<(), String> {
    let clean_title = title.trim().to_string();
    let clean_body = body.trim().to_string();
    if clean_title.is_empty() && clean_body.is_empty() {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("osascript");
        cmd.args([
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv)",
            "-e",
            "end run",
            "--",
            &clean_title,
            &clean_body,
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
        let _ = spawn_reaped(cmd);
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut cmd = std::process::Command::new("notify-send");
        cmd.args(["--app-name=Helena", "--", &clean_title, &clean_body])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let _ = spawn_reaped(cmd);
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let safe_title = clean_title.replace('\'', "''");
        let safe_body = clean_body.replace('\'', "''");
        let script = format!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; \
             $template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); \
             $texts = $template.GetElementsByTagName('text'); \
             $texts.Item(0).AppendChild($template.CreateTextNode('{safe_title}')) > $null; \
             $texts.Item(1).AppendChild($template.CreateTextNode('{safe_body}')) > $null; \
             $toast = [Windows.UI.Notifications.ToastNotification]::new($template); \
             [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Helena').Show($toast)"
        );
        let mut cmd = std::process::Command::new("powershell");
        cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let _ = spawn_reaped(cmd);
        Ok(())
    }
}

#[tauri::command]
fn agent_set_peer_policy(
    state: State<'_, AppState>,
    project_id: String,
    policy: PeerPolicy,
) -> Result<AgentSessionSnapshot, String> {
    Ok(state.hub.set_peer_policy(&project_id, policy))
}

#[tauri::command]
fn agent_mark_peer_inbox_read(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AgentSessionSnapshot, String> {
    Ok(state.hub.mark_peer_inbox_read(&project_id))
}

#[tauri::command]
async fn agent_relay_peer_message(
    state: State<'_, AppState>,
    from_project_id: String,
    to_project_id: String,
    message: String,
    deliver_to_agent: bool,
    wait_for_reply: bool,
) -> Result<Option<String>, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.relay_peer_message(
            &from_project_id,
            &to_project_id,
            message,
            deliver_to_agent,
            wait_for_reply,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_observe_peer_project(
    state: State<'_, AppState>,
    observer_project_id: Option<String>,
    target_project_id: String,
    max_turns: Option<usize>,
    include_git_status: Option<bool>,
) -> Result<Value, String> {
    let hub = Arc::clone(&state.hub);
    tauri::async_runtime::spawn_blocking(move || {
        hub.observe_peer_project(
            observer_project_id.as_deref(),
            &target_project_id,
            max_turns.unwrap_or(10),
            include_git_status.unwrap_or(true),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn check_gh_cli_status() -> Result<GhCliStatus, String> {
    tauri::async_runtime::spawn_blocking(probe_gh_cli_status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_branch_pr_status(remote_url: String, branch: String) -> Result<BranchPrLookup, String> {
    tauri::async_runtime::spawn_blocking(move || lookup_branch_pr(&remote_url, &branch))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_pr_review_discussion(
    remote_url: String,
    pr_number: u64,
) -> Result<PrReviewDiscussion, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fetch_pr_review_discussion(&remote_url, pr_number)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reply_pr_review_thread(
    remote_url: String,
    thread_id: String,
    body: String,
) -> Result<PrReviewComment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        reply_to_pr_review_thread(&remote_url, &thread_id, &body)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_pr_review_thread_resolved_cmd(
    remote_url: String,
    thread_id: String,
    resolved: bool,
) -> Result<PrReviewThreadResolvedResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        set_pr_review_thread_resolved(&remote_url, &thread_id, resolved)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn add_pr_issue_comment_cmd(
    remote_url: String,
    pr_number: u64,
    body: String,
) -> Result<PrConversationComment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        add_pr_issue_comment(&remote_url, pr_number, &body)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn submit_pr_review_cmd(
    remote_url: String,
    pr_number: u64,
    event: String,
    body: String,
    comments: Vec<PrNewInlineComment>,
    commit_id: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        submit_pr_review(
            &remote_url,
            pr_number,
            &event,
            &body,
            comments,
            commit_id.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn build_macos_menu(app: &tauri::App) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};

    let app_name = app.package_info().name.clone();
    let app_menu = Submenu::with_items(
        app,
        &app_name,
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let new_tab = MenuItem::with_id(app, "workspace-new-tab", "New Tab", true, Some("Cmd+T"))?;
    let close_tab = MenuItem::with_id(
        app,
        "workspace-close-tab",
        "Close Tab",
        true,
        Some("Cmd+W"),
    )?;
    let close_window = MenuItem::with_id(
        app,
        "app-close-window",
        "Close Window",
        true,
        Some("Cmd+Shift+W"),
    )?;
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &new_tab,
            &close_tab,
            &PredefinedMenuItem::separator(app)?,
            &close_window,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[&PredefinedMenuItem::fullscreen(app, None)?],
    )?;

    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    Menu::with_items(app, &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let settings = load_app_settings();
    let hub = AgentHub::new(PathBuf::from(&settings.library_path));
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            settings: Mutex::new(settings),
            hub: Arc::clone(&hub),
            keep_awake: KeepAwakeManager::new(),
            terminal_manager: TerminalManager::new(),
        })
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            {
                if let Ok(menu) = build_macos_menu(app) {
                    let _ = app.set_menu(menu);
                }
            }
            let handle = app.handle().clone();
            let state = app.state::<AppState>();
            state.hub.set_event_callback(Arc::new(move |payload| {
                let _ = handle.emit("helena://agent-event", &payload);
            }));
            // Failsafe: if the hidden startup window hasn't been revealed by
            // the frontend within 1s (e.g. cold dev server), show & focus it.
            let win_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1000));
                if let Some(win) = win_handle.get_webview_window("main") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "workspace-new-tab" => {
                let _ = app.emit("helena://workspace-shortcut", "new-tab");
            }
            "workspace-close-tab" => {
                let _ = app.emit("helena://workspace-shortcut", "close-tab");
            }
            "app-close-window" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.close();
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_app_settings,
            update_app_settings,
            get_library_snapshot,
            save_library_config,
            upsert_repo,
            delete_repo,
            get_skill,
            save_skill_md,
            delete_skill,
            read_skill_file,
            import_skill_folder,
            scan_skills_folder,
            import_skills_selection,
            list_mcps,
            get_mcp,
            save_mcp,
            delete_mcp,
            scan_mcps_folder,
            import_mcps_selection,
            save_global_instruction,
            delete_global_instruction,
            save_repo_instruction,
            delete_repo_instruction,
            scan_instructions_folder,
            import_instructions_selection,
            save_project,
            delete_project,
            list_project_instructions,
            save_project_instruction,
            delete_project_instruction,
            resolve_project_instructions,
            preview_project_effective_instructions,
            inspect_worktrees,
            probe_git_repo_path,
            probe_git_repo_paths,
            plan_project_sync,
            apply_project_sync,
            remove_project_sync,
            scan_ai_config_dir,
            import_ai_config_dir,
            scan_workspace_folder,
            adopt_workspace_folder,
            list_project_review_repos,
            get_review_diff_summary,
            get_review_file_diff,
            read_review_file_full,
            check_gh_cli_status,
            get_branch_pr_status,
            get_pr_review_discussion,
            reply_pr_review_thread,
            set_pr_review_thread_resolved_cmd,
            add_pr_issue_comment_cmd,
            submit_pr_review_cmd,
            check_copilot_status,
            get_copilot_accounts,
            switch_copilot_account,
            set_project_copilot_account,
            open_copilot_login_terminal,
            agent_get_session,
            agent_list_status_badges,
            agent_start_session,
            agent_stop_session,
            agent_close_tab_session,
            agent_send_prompt,
            agent_cancel_turn,
            agent_respond_permission,
            agent_set_config_option,
            agent_get_config_options,
            agent_get_account_usage,
            agent_run_slash_command,
            agent_list_remote_sessions,
            agent_search_sessions,
            workspace_list_files,
            agent_clear_session_cache,
            open_in_file_manager,
            open_in_terminal,
            detect_installed_terminals,
            terminal_spawn,
            terminal_write,
            terminal_resize,
            terminal_close,
            terminal_close_scope,
            terminal_list,
            terminal_get_scrollback,
            detect_installed_editors,
            open_in_editor,
            open_external_url,
            get_keep_awake_status,
            set_keep_awake,
            send_desktop_notification,
            agent_set_peer_policy,
            agent_mark_peer_inbox_read,
            agent_relay_peer_message,
            agent_observe_peer_project,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Helena");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.keep_awake.disable();
                state.terminal_manager.close_all();
                state.hub.shutdown_all();
            }
        }
    });
}
