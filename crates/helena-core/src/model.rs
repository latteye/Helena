use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const LIBRARY_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentClient {
    GithubCopilot,
    Codex,
}

impl AgentClient {
    pub fn as_str(&self) -> &'static str {
        match self {
            AgentClient::GithubCopilot => "github-copilot",
            AgentClient::Codex => "codex",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SyncMode {
    #[default]
    Auto,
    Symlink,
    Copy,
}

impl SyncMode {
    /// Resolves `Auto` into a concrete cross-platform sync strategy.
    /// Unix defaults to symlinks; Windows defaults to manifest-tracked managed copies
    /// so it works without administrator privileges or Developer Mode.
    pub fn resolve(self) -> ResolvedSyncMode {
        match self {
            SyncMode::Symlink => ResolvedSyncMode::Symlink,
            SyncMode::Copy => ResolvedSyncMode::Copy,
            SyncMode::Auto => {
                if cfg!(windows) {
                    ResolvedSyncMode::Copy
                } else {
                    ResolvedSyncMode::Symlink
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ResolvedSyncMode {
    Symlink,
    Copy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoCatalogEntry {
    pub id: String,
    pub local_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_branch: Option<String>,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LibraryConfig {
    pub schema_version: u32,
    #[serde(default)]
    pub default_sync_mode: SyncMode,
    #[serde(default)]
    pub repos: BTreeMap<String, RepoCatalogEntry>,
}

impl Default for LibraryConfig {
    fn default() -> Self {
        Self {
            schema_version: LIBRARY_SCHEMA_VERSION,
            default_sync_mode: SyncMode::Auto,
            repos: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub path: String,
    pub file_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillDetail {
    pub summary: SkillSummary,
    pub skill_md: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InstructionLayer {
    Global,
    Repo,
    Project,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstructionDoc {
    pub id: String,
    pub layer: InstructionLayer,
    pub content: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mapped_repo_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpPackage {
    pub id: String,
    #[serde(default)]
    pub description: String,
    /// Server name -> Copilot `.github/mcp.json` server object
    #[serde(default)]
    pub servers: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRepoBinding {
    pub repo_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_path_override: Option<String>,
    #[serde(default)]
    pub instructions_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct CopilotAccountRef {
    pub login: String,
    #[serde(default = "default_copilot_host")]
    pub host: String,
}

fn default_copilot_host() -> String {
    "https://github.com".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub development_branch: Option<String>,
    #[serde(default = "default_clients")]
    pub clients: Vec<AgentClient>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub mcps: Vec<String>,
    #[serde(default)]
    pub global_instructions: Vec<String>,
    #[serde(default)]
    pub repos: Vec<ProjectRepoBinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sync_mode: Option<SyncMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copilot_account: Option<CopilotAccountRef>,
}

fn default_clients() -> Vec<AgentClient> {
    vec![AgentClient::GithubCopilot]
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LibrarySnapshot {
    pub library_path: String,
    pub config: LibraryConfig,
    pub skills: Vec<SkillSummary>,
    #[serde(default)]
    pub mcps: Vec<McpPackage>,
    pub global_instructions: Vec<InstructionDoc>,
    pub repo_instructions: Vec<InstructionDoc>,
    #[serde(default)]
    pub project_instructions: Vec<InstructionDoc>,
    pub projects: Vec<ProjectProfile>,
}
