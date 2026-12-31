export type AgentClient = "github-copilot" | "codex";

export type SyncMode = "auto" | "symlink" | "copy";

export type ResolvedSyncMode = "symlink" | "copy";

export type InstructionLayer = "global" | "repo" | "project";

export type LanguageSetting = "auto" | "en" | "zh";

export interface AppSettings {
  library_path: string;
  language: LanguageSetting;
  theme: string;
  desktop_notifications: boolean;
  notification_sound: boolean;
  auto_keep_awake: boolean;
  github_pr_status: boolean;
  github_pr_review_poll_minutes: number;
  external_terminal?: string;
}

export interface TerminalOption {
  id: string;
  name: string;
  available: boolean;
  is_default: boolean;
}

export interface TerminalDetectionResult {
  os: string;
  options: TerminalOption[];
}

export interface TerminalSessionInfo {
  id: string;
  project_id: string;
  cwd: string;
  title: string;
  alive: boolean;
  exit_code?: number | null;
}

export interface TerminalOutputEvent {
  id: string;
  data_b64: string;
}

export interface TerminalExitEvent {
  id: string;
  exit_code?: number | null;
}

export interface EditorInfo {
  id: string;
  name: string;
  available: boolean;
}

export interface RepoCatalogEntry {
  id: string;
  local_path: string;
  remote_url?: string | null;
  default_branch?: string | null;
  description: string;
}

export interface LibraryConfig {
  schema_version: number;
  default_sync_mode: SyncMode;
  repos: Record<string, RepoCatalogEntry>;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  path: string;
  file_count: number;
}

export interface SkillDetail {
  summary: SkillSummary;
  skill_md: string;
  files: string[];
}

export type SkillScanMode = "recursive" | "stow";

export interface SkillScanCandidate {
  id: string;
  name: string;
  description: string;
  source_path: string;
  relative_path: string;
  package_name?: string | null;
  already_exists: boolean;
}

export interface SkillScanResult {
  source_root: string;
  mode: SkillScanMode;
  candidates: SkillScanCandidate[];
}

export interface SkillImportItem {
  id: string;
  source_path: string;
}

export interface SkillBatchImportReport {
  imported: string[];
  skipped: string[];
  failed: string[];
}

export interface InstructionDoc {
  id: string;
  layer: InstructionLayer;
  content: string;
  path: string;
  mapped_repo_id?: string | null;
  project_id?: string | null;
}

export interface ProjectRepoBinding {
  repo_id: string;
  local_path_override?: string | null;
  instructions_only: boolean;
}

export interface McpPackage {
  id: string;
  description: string;
  servers: Record<string, unknown>;
}

export interface McpScanCandidate {
  id: string;
  source_path: string;
  relative_path: string;
  description: string;
  server_names: string[];
  already_exists: boolean;
}

export interface McpScanResult {
  source_root: string;
  mode: SkillScanMode;
  candidates: McpScanCandidate[];
}

export interface McpImportItem {
  source_path: string;
  id: string;
}

export interface McpBatchImportReport {
  imported: string[];
  skipped: string[];
  failed: string[];
}

export interface CopilotAccountRef {
  login: string;
  host: string;
}

export interface ProjectProfile {
  id: string;
  name: string;
  description: string;
  workspace_path?: string | null;
  development_branch?: string | null;
  clients: AgentClient[];
  skills: string[];
  mcps: string[];
  global_instructions: string[];
  repos: ProjectRepoBinding[];
  sync_mode?: SyncMode | null;
  copilot_account?: CopilotAccountRef | null;
}

export interface LibrarySnapshot {
  library_path: string;
  config: LibraryConfig;
  skills: SkillSummary[];
  mcps: McpPackage[];
  global_instructions: InstructionDoc[];
  repo_instructions: InstructionDoc[];
  project_instructions: InstructionDoc[];
  projects: ProjectProfile[];
}

export type WorktreeState =
  | "ready"
  | "missing"
  | "conflict"
  | "source-missing"
  | "instructions-only";

export interface WorktreeStatus {
  repo_id: string;
  source_path?: string | null;
  worktree_path: string;
  state: WorktreeState;
  branch?: string | null;
  head_short?: string | null;
  dirty: boolean;
  message: string;
}

export interface WorktreeActionResult {
  repo_id: string;
  worktree_path: string;
  action: string;
  detail: string;
}

export type SyncChangeKind =
  | "create"
  | "update"
  | "remove"
  | "unchanged"
  | "conflict";

export interface SyncChange {
  relative_path: string;
  kind: SyncChangeKind;
  detail: string;
}

export interface SyncPlan {
  project_id: string;
  workspace_path: string;
  resolved_mode: ResolvedSyncMode;
  changes: SyncChange[];
  warnings: string[];
}

export interface SyncApplyResult {
  plan: SyncPlan;
  worktrees: WorktreeActionResult[];
}

export interface AiConfigScanItem {
  id: string;
  source_path: string;
}

export interface AiConfigProjectInstructionScanItem {
  source_project_folder: string;
  instruction_id: string;
  file_name: string;
  source_path: string;
  matched_project_id?: string | null;
  matched_project_name?: string | null;
  matched_workspace_folder?: string | null;
  already_exists: boolean;
}

export interface AiConfigScanResult {
  source_root: string;
  skills: AiConfigScanItem[];
  mcps: AiConfigScanItem[];
  global_instructions: AiConfigScanItem[];
  repo_instructions: AiConfigScanItem[];
  project_instructions: AiConfigProjectInstructionScanItem[];
  repos: RepoCatalogEntry[];
  projects: AiConfigScanItem[];
}

export interface AiConfigImportOptions {
  import_skills: boolean;
  import_mcps: boolean;
  import_global_instructions: boolean;
  import_repo_instructions: boolean;
  import_project_instructions: boolean;
  import_repos: boolean;
  import_projects: boolean;
  overwrite: boolean;
}

export interface AiConfigImportReport {
  skills_imported: string[];
  skills_skipped: string[];
  mcps_imported: string[];
  mcps_skipped: string[];
  global_instructions_imported: string[];
  global_instructions_skipped: string[];
  repo_instructions_imported: string[];
  repo_instructions_skipped: string[];
  project_instructions_imported: string[];
  project_instructions_skipped: string[];
  project_instructions_unmatched: string[];
  repos_imported: string[];
  repos_skipped: string[];
  projects_imported: string[];
  projects_skipped: string[];
}

export interface GitRepoProbe {
  path: string;
  exists: boolean;
  is_git_repo: boolean;
  is_worktree: boolean;
  source_repo_path?: string | null;
  remote_url?: string | null;
  current_branch?: string | null;
  default_branch?: string | null;
  head_commit?: string | null;
  dirty: boolean;
}

export interface EffectiveInstructionPreview {
  project_id: string;
  layers: InstructionDoc[];
  copilot_files: string[];
  codex_agents_md: string;
  total_lines: number;
  total_chars: number;
}

export type InstructionScanMode = "recursive" | "stow";

export interface InstructionScanCandidate {
  id: string;
  file_name: string;
  source_path: string;
  relative_path: string;
  package_name?: string | null;
  preview: string;
  line_count: number;
  already_exists: boolean;
  target_project_id?: string | null;
  target_project_name?: string | null;
  matched_workspace_folder?: string | null;
}

export interface InstructionScanResult {
  source_root: string;
  mode: InstructionScanMode;
  layer: InstructionLayer;
  candidates: InstructionScanCandidate[];
}

export interface InstructionImportItem {
  source_path: string;
  id: string;
  project_id?: string | null;
}

export interface InstructionBatchImportReport {
  imported: string[];
  skipped: string[];
  failed: string[];
}

export interface WorkspaceDiscoveredSkill {
  id: string;
  name: string;
  description: string;
  source_path: string;
  relative_path: string;
  is_symlink: boolean;
  symlink_target?: string | null;
  already_in_library: boolean;
}

export interface WorkspaceDiscoveredInstruction {
  id: string;
  layer: InstructionLayer;
  repo_id?: string | null;
  source_path: string;
  relative_path: string;
  is_symlink: boolean;
  symlink_target?: string | null;
  already_in_library: boolean;
  line_count: number;
  preview: string;
}

export interface WorkspaceDiscoveredRepo {
  id: string;
  folder_name: string;
  source_repo_path: string;
  remote_url?: string | null;
  is_worktree: boolean;
  current_branch?: string | null;
  default_branch?: string | null;
  head_commit?: string | null;
  dirty: boolean;
  already_in_catalog: boolean;
}

export interface WorkspaceScanResult {
  workspace_path: string;
  suggested_project_id: string;
  project_already_exists: boolean;
  description: string;
  development_branch?: string | null;
  clients: AgentClient[];
  has_ai_project_json: boolean;
  ai_project_json_source?: string | null;
  skills: WorkspaceDiscoveredSkill[];
  instructions: WorkspaceDiscoveredInstruction[];
  repos: WorkspaceDiscoveredRepo[];
  legacy_managed_paths: string[];
  has_unmanaged_agents_md: boolean;
  warnings: string[];
}

export interface WorkspaceAdoptRequest {
  workspace_path: string;
  project_id: string;
  name: string;
  description: string;
  development_branch?: string | null;
  clients: AgentClient[];
  sync_mode?: SyncMode | null;
  skill_ids: string[];
  global_instruction_ids: string[];
  repo_instruction_ids: string[];
  project_instruction_ids: string[];
  repo_ids: string[];
  overwrite_library_items: boolean;
  take_over_legacy_links: boolean;
  run_sync_after: boolean;
}

export interface WorkspaceAdoptReport {
  project?: ProjectProfile | null;
  imported_skills: string[];
  imported_global_instructions: string[];
  imported_repo_instructions: string[];
  imported_project_instructions: string[];
  registered_repos: string[];
  migrated_legacy_paths: string[];
  sync_result?: SyncApplyResult | null;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Git Code Review Types
// ---------------------------------------------------------------------------

export type DiffMode = "vs_base" | "working_tree" | "committed";

export type DiffFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked";

export interface ReviewRepoSummary {
  id: string;
  name: string;
  path: string;
  branch: string;
  head_sha?: string | null;
  remote_url?: string | null;
  default_base_ref: string;
  available_refs: string[];
  ahead: number;
  behind: number;
  modified_count: number;
  untracked_count: number;
  is_worktree: boolean;
}

export interface GhAuthHost {
  host: string;
  login: string;
  active: boolean;
  authenticated: boolean;
  git_protocol?: string | null;
  scopes?: string | null;
  token_source?: string | null;
}

export interface GhCliStatus {
  available: boolean;
  binary_path?: string | null;
  version?: string | null;
  hosts: GhAuthHost[];
  error?: string | null;
}

export type PrCheckStatus =
  | "passed"
  | "pending"
  | "failed"
  | "neutral"
  | "none";

export interface PrCheckItem {
  name: string;
  workflow_name?: string | null;
  status: PrCheckStatus;
  conclusion?: string | null;
  details_url?: string | null;
}

export interface PrChecksSummary {
  status: PrCheckStatus;
  total: number;
  passed: number;
  pending: number;
  failed: number;
  neutral: number;
  checks: PrCheckItem[];
}

export type PrReviewStatus =
  | "approved"
  | "changes_requested"
  | "commented"
  | "pending";

export interface PrReviewSummary {
  status: PrReviewStatus;
  review_decision?: string | null;
  approved_by: string[];
  changes_requested_by: string[];
  commented_by: string[];
  pending_reviewers: string[];
}

export interface BranchPrInfo {
  number: number;
  title: string;
  url: string;
  state: string;
  is_draft: boolean;
  head_ref_name: string;
  base_ref_name: string;
  head_ref_oid?: string | null;
  author?: string | null;
  updated_at?: string | null;
  merge_state_status?: string | null;
  checks: PrChecksSummary;
  review: PrReviewSummary;
}

export type BranchPrLookupStatus =
  | "found"
  | "no_pr"
  | "gh_missing"
  | "host_not_authenticated"
  | "no_remote"
  | "detached_head"
  | "error";

export interface BranchPrLookup {
  status: BranchPrLookupStatus;
  host?: string | null;
  repo_full_name?: string | null;
  pr?: BranchPrInfo | null;
  message?: string | null;
}

export interface PrReviewComment {
  id: string;
  database_id?: number | null;
  author: string;
  body: string;
  created_at: string;
  updated_at?: string | null;
  url?: string | null;
}

export interface PrReviewThread {
  id: string;
  path: string;
  line?: number | null;
  start_line?: number | null;
  original_line?: number | null;
  original_start_line?: number | null;
  diff_side: "RIGHT" | "LEFT" | string;
  is_resolved: boolean;
  resolved_by?: string | null;
  is_outdated: boolean;
  comments: PrReviewComment[];
}

export interface PrConversationComment {
  id: string;
  author: string;
  body: string;
  created_at: string;
  url?: string | null;
}

export interface PrReviewDiscussion {
  pr_number: number;
  pr_node_id: string;
  head_ref_oid?: string | null;
  viewer_login?: string | null;
  threads: PrReviewThread[];
  issue_comments: PrConversationComment[];
}

export interface PrReviewThreadResolvedResult {
  id: string;
  is_resolved: boolean;
  resolved_by?: string | null;
}

export type PrReviewSubmitEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

export interface PrNewInlineComment {
  path: string;
  line: number;
  start_line?: number | null;
  side: "RIGHT" | "LEFT" | string;
  body: string;
}

export interface DiffFileEntry {
  path: string;
  old_path?: string | null;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface RepoDiffSummary {
  repo_path: string;
  mode: DiffMode;
  base_ref: string;
  resolved_base_sha?: string | null;
  total_additions: number;
  total_deletions: number;
  files: DiffFileEntry[];
}

export type DiffLineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: DiffLineKind;
  old_line?: number | null;
  new_line?: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  lines: DiffLine[];
}

export interface FileDiffDetail {
  path: string;
  old_path?: string | null;
  status: DiffFileStatus;
  binary: boolean;
  truncated: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface FullFileContent {
  path: string;
  content: string;
  line_count: number;
  language: string;
  binary: boolean;
  truncated: boolean;
  from_base_ref: boolean;
  changed_lines: number[];
}

// ---------------------------------------------------------------------------
// ACP Agent Hub & Cross-Project Peer Collaboration Types
// ---------------------------------------------------------------------------

export type AgentRunStatus =
  | "stopped"
  | "starting"
  | "idle"
  | "working"
  | "awaiting_permission"
  | "error";

export interface SessionConfigChoice {
  value: string;
  name: string;
  description: string;
}

export interface SessionConfigOption {
  id: string;
  name: string;
  category: string;
  description: string;
  current_value: string;
  options: SessionConfigChoice[];
}

export interface AvailableCommand {
  name: string;
  description: string;
  hint?: string | null;
}

export interface ContextUsage {
  used: number;
  size: number;
}

export interface TurnUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cached_read_tokens: number;
}

export interface CopilotQuotaBucket {
  quota_id: string;
  entitlement: number;
  remaining: number;
  used: number;
  percent_remaining: number;
  percent_used: number;
  unlimited: boolean;
  overage_count: number;
  overage_permitted: boolean;
  token_based_billing: boolean;
}

export interface CopilotAccountUsage {
  login?: string | null;
  plan: string;
  sku?: string | null;
  quota_reset_date?: string | null;
  quota_reset_date_utc?: string | null;
  premium?: CopilotQuotaBucket | null;
  chat?: CopilotQuotaBucket | null;
  completions?: CopilotQuotaBucket | null;
  fetched_at_ms: number;
}

export interface CopilotAccountEntry {
  login: string;
  host: string;
  kind?: string | null;
  is_active: boolean;
}

export interface CopilotAccountsState {
  accounts: CopilotAccountEntry[];
  active?: CopilotAccountRef | null;
  env_override_var?: string | null;
  config_path: string;
}

export interface CopilotAccountSwitchResult {
  state: CopilotAccountsState;
  restarted_projects: string[];
  skipped_busy_projects: string[];
}

export interface ToolCallEntry {
  tool_call_id: string;
  title: string;
  kind: string;
  status: string;
  input_preview: string;
  output_preview: string;
  read_only: boolean;
}

export interface PermissionChoice {
  option_id: string;
  kind: string;
  name: string;
}

export interface PendingPermission {
  request_id: string;
  tool_call_id: string;
  title: string;
  kind: string;
  command_preview: string;
  read_only: boolean;
  options: PermissionChoice[];
  timestamp_ms: number;
}

export interface PeerPolicy {
  allow_observe: boolean;
  allow_message: boolean;
}

export interface PeerInboxItem {
  id: string;
  from_project_id: string;
  from_project_name: string;
  message: string;
  timestamp_ms: number;
  read: boolean;
  replied: boolean;
}

export type PromptAttachment =
  | {
      kind: "image";
      name: string;
      mime_type: string;
      data_base64: string;
    }
  | {
      kind: "file";
      name: string;
      relative_path: string;
      content?: string | null;
    };

export interface UserAttachmentPreview {
  kind: "image" | "file" | string;
  name: string;
  mime_type?: string | null;
  relative_path?: string | null;
  preview_data_url?: string | null;
}

export interface WorkspaceFileEntry {
  relative_path: string;
  name: string;
  size_bytes: number;
}

export type TimelineItem =
  | {
      kind: "user";
      id: string;
      text: string;
      timestamp_ms: number;
      from_peer_project?: string | null;
      attachments?: UserAttachmentPreview[];
    }
  | {
      kind: "assistant";
      id: string;
      text: string;
      thought: string;
      tool_calls: ToolCallEntry[];
      timestamp_ms: number;
      stop_reason?: string | null;
      usage?: TurnUsage | null;
      streaming: boolean;
    }
  | {
      kind: "peer_notice";
      id: string;
      direction: "outgoing" | "incoming" | "observed" | string;
      peer_project_id: string;
      peer_project_name: string;
      summary: string;
      content: string;
      timestamp_ms: number;
    }
  | {
      kind: "system";
      id: string;
      level: "info" | "warning" | "error" | string;
      text: string;
      timestamp_ms: number;
    };

export interface RemoteSessionInfo {
  session_id: string;
  cwd: string;
  title: string;
  updated_at: string;
}

export interface AgentSessionSnapshot {
  project_id: string;
  session_id?: string | null;
  last_session_id?: string | null;
  is_cached_preview?: boolean;
  cwd: string;
  status: AgentRunStatus;
  agent_name: string;
  agent_version: string;
  active_account?: CopilotAccountRef | null;
  steering_supported: boolean;
  config_options: SessionConfigOption[];
  available_commands: AvailableCommand[];
  usage?: ContextUsage | null;
  timeline: TimelineItem[];
  pending_permissions: PendingPermission[];
  peer_inbox: PeerInboxItem[];
  peer_policy: PeerPolicy;
  active_tool_title?: string | null;
  turn_started_at_ms?: number | null;
  last_activity_ms: number;
  last_error?: string | null;
}

export interface ProjectAgentStatusBadge {
  project_id: string;
  status: AgentRunStatus;
  pending_permission_count: number;
  unread_peer_count: number;
  active_tool_title?: string | null;
  turn_started_at_ms?: number | null;
  last_activity_ms: number;
}

export interface CopilotBinaryStatus {
  found: boolean;
  binary_path?: string | null;
  version?: string | null;
}

export interface AgentEventPayload {
  project_id: string;
  snapshot: AgentSessionSnapshot;
}

export interface SessionSearchHit {
  session_id: string;
  title: string;
  cwd: string;
  project_id?: string | null;
  project_name?: string | null;
  updated_at: string;
  role: string;
  snippet: string;
  timestamp: string;
  total_matches_in_session: number;
}

export interface PeerObservationPayload {
  project: {
    id: string;
    name: string;
    description: string;
    workspace_path?: string | null;
    development_branch?: string | null;
    skills: string[];
  };
  agent: {
    status: AgentRunStatus;
    active_tool_title?: string | null;
    last_activity_ms: number;
    recent_turns: Array<{
      role: string;
      text: string;
      tools?: string[];
      timestamp_ms: number;
    }>;
  };
  git?: Array<{
    name: string;
    branch: string;
    base_ref: string;
    ahead: number;
    behind: number;
    modified_count: number;
    untracked_count: number;
    changed_files: string[];
  }>;
}
