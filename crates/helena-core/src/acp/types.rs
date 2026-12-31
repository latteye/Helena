use crate::model::CopilotAccountRef;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) const MAX_PEER_HOP_DEPTH: u8 = 2;
pub(super) const MAX_PEER_INBOX_ITEMS: usize = 200;
pub(super) const MAX_BRIDGE_CONNS: usize = 32;
pub(super) const MAX_TOOL_OUTPUT_CHARS: usize = 24_000;
pub(super) const MAX_REPLAY_TOOL_OUTPUT_CHARS: usize = 2_000;
pub(super) const MAX_TIMELINE_ITEMS: usize = 400;

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(super) fn next_item_id(prefix: &str) -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{n}", now_ms())
}

pub(super) fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max).collect();
        out.push_str("\n…(truncated)");
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRunStatus {
    Stopped,
    Starting,
    Idle,
    Working,
    AwaitingPermission,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionConfigChoice {
    pub value: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionConfigOption {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub description: String,
    pub current_value: String,
    pub options: Vec<SessionConfigChoice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AvailableCommand {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextUsage {
    pub used: u64,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub cached_read_tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CopilotQuotaBucket {
    pub quota_id: String,
    pub entitlement: f64,
    pub remaining: f64,
    pub used: f64,
    pub percent_remaining: f64,
    pub percent_used: f64,
    pub unlimited: bool,
    pub overage_count: f64,
    pub overage_permitted: bool,
    pub token_based_billing: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CopilotAccountUsage {
    pub login: Option<String>,
    pub plan: String,
    pub sku: Option<String>,
    pub quota_reset_date: Option<String>,
    pub quota_reset_date_utc: Option<String>,
    pub premium: Option<CopilotQuotaBucket>,
    pub chat: Option<CopilotQuotaBucket>,
    pub completions: Option<CopilotQuotaBucket>,
    pub fetched_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolCallEntry {
    pub tool_call_id: String,
    pub title: String,
    #[serde(default)]
    pub kind: String,
    pub status: String,
    #[serde(default)]
    pub input_preview: String,
    #[serde(default)]
    pub output_preview: String,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionChoice {
    pub option_id: String,
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPermission {
    pub request_id: String,
    pub tool_call_id: String,
    pub title: String,
    pub kind: String,
    pub command_preview: String,
    pub read_only: bool,
    pub options: Vec<PermissionChoice>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerPolicy {
    pub allow_observe: bool,
    pub allow_message: bool,
}

impl Default for PeerPolicy {
    fn default() -> Self {
        Self {
            allow_observe: true,
            allow_message: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerInboxItem {
    pub id: String,
    pub from_project_id: String,
    pub from_project_name: String,
    pub message: String,
    pub timestamp_ms: u64,
    pub read: bool,
    pub replied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PromptAttachment {
    Image {
        name: String,
        mime_type: String,
        data_base64: String,
    },
    File {
        name: String,
        relative_path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        content: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserAttachmentPreview {
    pub kind: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TimelineItem {
    User {
        id: String,
        text: String,
        timestamp_ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_peer_project: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<UserAttachmentPreview>,
    },
    Assistant {
        id: String,
        text: String,
        thought: String,
        tool_calls: Vec<ToolCallEntry>,
        timestamp_ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stop_reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<TurnUsage>,
        streaming: bool,
    },
    PeerNotice {
        id: String,
        direction: String, // "outgoing" | "incoming" | "observed"
        peer_project_id: String,
        peer_project_name: String,
        summary: String,
        content: String,
        timestamp_ms: u64,
    },
    System {
        id: String,
        level: String, // "info" | "warning" | "error"
        text: String,
        timestamp_ms: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteSessionInfo {
    pub session_id: String,
    pub cwd: String,
    pub title: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionSearchHit {
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub updated_at: String,
    pub role: String,
    pub snippet: String,
    pub timestamp: String,
    pub total_matches_in_session: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CopilotAccountEntry {
    pub login: String,
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub is_active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CopilotAccountsState {
    pub accounts: Vec<CopilotAccountEntry>,
    pub active: Option<CopilotAccountRef>,
    /// Name of the environment variable overriding Copilot CLI auth, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_override_var: Option<String>,
    pub config_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CopilotAccountSwitchResult {
    pub state: CopilotAccountsState,
    /// Idle sessions that were stopped so they reconnect under the newly selected account.
    #[serde(default)]
    pub restarted_projects: Vec<String>,
    /// Projects currently mid-turn (`Working` / `AwaitingPermission` / `Starting`) that were left running.
    #[serde(default)]
    pub skipped_busy_projects: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSessionSnapshot {
    pub project_id: String,
    pub session_id: Option<String>,
    #[serde(default)]
    pub last_session_id: Option<String>,
    #[serde(default)]
    pub is_cached_preview: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_account: Option<CopilotAccountRef>,
    pub cwd: String,
    pub status: AgentRunStatus,
    pub agent_name: String,
    pub agent_version: String,
    pub steering_supported: bool,
    pub config_options: Vec<SessionConfigOption>,
    pub available_commands: Vec<AvailableCommand>,
    pub usage: Option<ContextUsage>,
    pub timeline: Vec<TimelineItem>,
    pub pending_permissions: Vec<PendingPermission>,
    pub peer_inbox: Vec<PeerInboxItem>,
    pub peer_policy: PeerPolicy,
    pub active_tool_title: Option<String>,
    pub turn_started_at_ms: Option<u64>,
    pub last_activity_ms: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct PersistedSessionCache {
    pub(super) project_id: String,
    pub(super) last_session_id: Option<String>,
    pub(super) cwd: String,
    pub(super) agent_name: String,
    pub(super) agent_version: String,
    pub(super) saved_at_ms: u64,
    #[serde(default)]
    pub(super) timeline: Vec<TimelineItem>,
}

pub(super) const MAX_CACHED_TIMELINE_ITEMS: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectAgentStatusBadge {
    pub project_id: String,
    pub status: AgentRunStatus,
    pub pending_permission_count: usize,
    pub unread_peer_count: usize,
    pub active_tool_title: Option<String>,
    pub turn_started_at_ms: Option<u64>,
    pub last_activity_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CopilotBinaryStatus {
    pub found: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentEventPayload {
    pub project_id: String,
    pub snapshot: AgentSessionSnapshot,
}
