import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AgentEventPayload,
  AgentSessionSnapshot,
  AiConfigImportOptions,
  AiConfigImportReport,
  AiConfigScanResult,
  AppSettings,
  BranchPrLookup,
  PrConversationComment,
  PrNewInlineComment,
  PrReviewComment,
  PrReviewDiscussion,
  PrReviewSubmitEvent,
  PrReviewThreadResolvedResult,
  CopilotAccountRef,
  CopilotAccountSwitchResult,
  CopilotAccountUsage,
  CopilotAccountsState,
  EditorInfo,
  CopilotBinaryStatus,
  DiffMode,
  EffectiveInstructionPreview,
  FileDiffDetail,
  FullFileContent,
  GhCliStatus,
  GitRepoProbe,
  InstructionBatchImportReport,
  InstructionDoc,
  InstructionImportItem,
  InstructionLayer,
  InstructionScanMode,
  InstructionScanResult,
  LibraryConfig,
  LibrarySnapshot,
  McpBatchImportReport,
  McpImportItem,
  McpPackage,
  McpScanResult,
  PeerObservationPayload,
  PeerPolicy,
  ProjectAgentStatusBadge,
  ProjectProfile,
  PromptAttachment,
  RemoteSessionInfo,
  RepoCatalogEntry,
  RepoDiffSummary,
  ReviewRepoSummary,
  SessionConfigOption,
  SessionSearchHit,
  SkillBatchImportReport,
  SkillDetail,
  SkillImportItem,
  SkillScanMode,
  SkillScanResult,
  SyncApplyResult,
  SyncPlan,
  TerminalDetectionResult,
  TerminalExitEvent,
  TerminalOutputEvent,
  TerminalSessionInfo,
  WorkspaceAdoptReport,
  WorkspaceAdoptRequest,
  WorkspaceScanResult,
  WorkspaceFileEntry,
  WorktreeStatus,
} from "./types";

export async function pickDirectory(title?: string): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  if (typeof selected === "string") {
    return selected;
  }
  return null;
}

export async function pickMarkdownFile(title?: string): Promise<string | null> {
  const selected = await open({
    directory: false,
    multiple: false,
    title,
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (typeof selected === "string") {
    return selected;
  }
  return null;
}

export const api = {
  getAppSettings: () => invoke<AppSettings>("get_app_settings"),
  updateAppSettings: (settings: AppSettings) =>
    invoke<AppSettings>("update_app_settings", { settings }),
  getLibrarySnapshot: () => invoke<LibrarySnapshot>("get_library_snapshot"),
  saveLibraryConfig: (config: LibraryConfig) =>
    invoke<LibraryConfig>("save_library_config", { config }),

  upsertRepo: (entry: RepoCatalogEntry) =>
    invoke<RepoCatalogEntry>("upsert_repo", { entry }),
  deleteRepo: (repoId: string) =>
    invoke<void>("delete_repo", { repoId }),

  getSkill: (skillId: string) => invoke<SkillDetail>("get_skill", { skillId }),
  saveSkillMd: (skillId: string, content: string) =>
    invoke<SkillDetail>("save_skill_md", { skillId, content }),
  deleteSkill: (skillId: string) => invoke<void>("delete_skill", { skillId }),
  importSkillFolder: (
    sourceDir: string,
    skillIdOverride: string | null,
    overwrite: boolean,
  ) =>
    invoke<SkillDetail>("import_skill_folder", {
      sourceDir,
      skillIdOverride,
      overwrite,
    }),
  scanSkillsFolder: (
    sourceDir: string,
    mode: SkillScanMode,
    includeArchive: boolean,
  ) =>
    invoke<SkillScanResult>("scan_skills_folder", {
      sourceDir,
      mode,
      includeArchive,
    }),
  importSkillsSelection: (items: SkillImportItem[], overwrite: boolean) =>
    invoke<SkillBatchImportReport>("import_skills_selection", {
      items,
      overwrite,
    }),

  listMcps: () => invoke<McpPackage[]>("list_mcps"),
  getMcp: (mcpId: string) => invoke<McpPackage>("get_mcp", { mcpId }),
  saveMcp: (pkg: McpPackage) => invoke<McpPackage>("save_mcp", { pkg }),
  deleteMcp: (mcpId: string) => invoke<void>("delete_mcp", { mcpId }),
  scanMcpsFolder: (sourceDir: string, mode: SkillScanMode) =>
    invoke<McpScanResult>("scan_mcps_folder", { sourceDir, mode }),
  importMcpsSelection: (items: McpImportItem[], overwrite: boolean) =>
    invoke<McpBatchImportReport>("import_mcps_selection", {
      items,
      overwrite,
    }),

  saveGlobalInstruction: (id: string, content: string) =>
    invoke<InstructionDoc>("save_global_instruction", { id, content }),
  deleteGlobalInstruction: (id: string) =>
    invoke<void>("delete_global_instruction", { id }),

  saveRepoInstruction: (repoId: string, content: string) =>
    invoke<InstructionDoc>("save_repo_instruction", { repoId, content }),
  deleteRepoInstruction: (repoId: string) =>
    invoke<void>("delete_repo_instruction", { repoId }),

  saveProject: (profile: ProjectProfile) =>
    invoke<ProjectProfile>("save_project", { profile }),
  deleteProject: (projectId: string) =>
    invoke<void>("delete_project", { projectId }),

  listProjectInstructions: (projectId: string) =>
    invoke<InstructionDoc[]>("list_project_instructions", { projectId }),
  saveProjectInstruction: (
    projectId: string,
    instructionId: string,
    content: string,
  ) =>
    invoke<InstructionDoc>("save_project_instruction", {
      projectId,
      instructionId,
      content,
    }),
  deleteProjectInstruction: (projectId: string, instructionId: string) =>
    invoke<void>("delete_project_instruction", { projectId, instructionId }),
  resolveProjectInstructions: (projectId: string) =>
    invoke<InstructionDoc[]>("resolve_project_instructions", { projectId }),

  inspectWorktrees: (projectId: string, workspaceOverride?: string | null) =>
    invoke<WorktreeStatus[]>("inspect_worktrees", {
      projectId,
      workspaceOverride: workspaceOverride ?? null,
    }),
  planProjectSync: (projectId: string, workspaceOverride?: string | null) =>
    invoke<SyncPlan>("plan_project_sync", {
      projectId,
      workspaceOverride: workspaceOverride ?? null,
    }),
  applyProjectSync: (
    projectId: string,
    workspaceOverride: string | null,
    provisionWorktrees: boolean,
  ) =>
    invoke<SyncApplyResult>("apply_project_sync", {
      projectId,
      workspaceOverride,
      provisionWorktrees,
    }),
  removeProjectSync: (workspacePath: string) =>
    invoke<SyncPlan>("remove_project_sync", { workspacePath }),

  scanAiConfigDir: (sourceDir: string) =>
    invoke<AiConfigScanResult>("scan_ai_config_dir", { sourceDir }),
  importAiConfigDir: (sourceDir: string, options: AiConfigImportOptions) =>
    invoke<AiConfigImportReport>("import_ai_config_dir", {
      sourceDir,
      options,
    }),

  readSkillFile: (skillId: string, relativePath: string) =>
    invoke<string>("read_skill_file", { skillId, relativePath }),
  probeGitRepoPath: (path: string) =>
    invoke<GitRepoProbe>("probe_git_repo_path", { path }),
  probeGitRepoPaths: (paths: string[]) =>
    invoke<GitRepoProbe[]>("probe_git_repo_paths", { paths }),
  previewProjectEffectiveInstructions: (projectId: string) =>
    invoke<EffectiveInstructionPreview>(
      "preview_project_effective_instructions",
      { projectId },
    ),

  scanInstructionsFolder: (
    sourceDir: string,
    mode: InstructionScanMode,
    layer: InstructionLayer,
    projectId?: string | null,
  ) =>
    invoke<InstructionScanResult>("scan_instructions_folder", {
      sourceDir,
      mode,
      layer,
      projectId: projectId ?? null,
    }),
  importInstructionsSelection: (
    layer: InstructionLayer,
    projectId: string | null,
    items: InstructionImportItem[],
    overwrite: boolean,
  ) =>
    invoke<InstructionBatchImportReport>("import_instructions_selection", {
      layer,
      projectId,
      items,
      overwrite,
    }),

  scanWorkspaceFolder: (workspaceDir: string) =>
    invoke<WorkspaceScanResult>("scan_workspace_folder", { workspaceDir }),
  adoptWorkspaceFolder: (request: WorkspaceAdoptRequest) =>
    invoke<WorkspaceAdoptReport>("adopt_workspace_folder", { request }),

  // Git Code Review
  listProjectReviewRepos: (projectId: string) =>
    invoke<ReviewRepoSummary[]>("list_project_review_repos", { projectId }),
  getReviewDiffSummary: (
    repoPath: string,
    mode: DiffMode,
    baseRef?: string | null,
  ) =>
    invoke<RepoDiffSummary>("get_review_diff_summary", {
      repoPath,
      baseRef: baseRef ?? null,
      mode,
    }),
  getReviewFileDiff: (
    repoPath: string,
    filePath: string,
    mode: DiffMode,
    baseRef?: string | null,
  ) =>
    invoke<FileDiffDetail>("get_review_file_diff", {
      repoPath,
      filePath,
      baseRef: baseRef ?? null,
      mode,
    }),
  readReviewFileFull: (
    repoPath: string,
    filePath: string,
    mode: DiffMode,
    baseRef?: string | null,
  ) =>
    invoke<FullFileContent>("read_review_file_full", {
      repoPath,
      filePath,
      baseRef: baseRef ?? null,
      mode,
    }),

  // GitHub CLI (`gh`) & PR Status / Review Sync
  checkGhCliStatus: () => invoke<GhCliStatus>("check_gh_cli_status"),
  getBranchPrStatus: (remoteUrl: string, branch: string) =>
    invoke<BranchPrLookup>("get_branch_pr_status", { remoteUrl, branch }),
  getPrReviewDiscussion: (remoteUrl: string, prNumber: number) =>
    invoke<PrReviewDiscussion>("get_pr_review_discussion", {
      remoteUrl,
      prNumber,
    }),
  replyPrReviewThread: (remoteUrl: string, threadId: string, body: string) =>
    invoke<PrReviewComment>("reply_pr_review_thread", {
      remoteUrl,
      threadId,
      body,
    }),
  setPrReviewThreadResolved: (
    remoteUrl: string,
    threadId: string,
    resolved: boolean,
  ) =>
    invoke<PrReviewThreadResolvedResult>("set_pr_review_thread_resolved_cmd", {
      remoteUrl,
      threadId,
      resolved,
    }),
  addPrIssueComment: (remoteUrl: string, prNumber: number, body: string) =>
    invoke<PrConversationComment>("add_pr_issue_comment_cmd", {
      remoteUrl,
      prNumber,
      body,
    }),
  submitPrReview: (
    remoteUrl: string,
    prNumber: number,
    event: PrReviewSubmitEvent,
    body: string,
    comments: PrNewInlineComment[],
    commitId?: string | null,
  ) =>
    invoke<void>("submit_pr_review_cmd", {
      remoteUrl,
      prNumber,
      event,
      body,
      comments,
      commitId: commitId ?? null,
    }),

  // ACP Agent Hub & Peer Collaboration
  checkCopilotStatus: () =>
    invoke<CopilotBinaryStatus>("check_copilot_status"),
  agentGetSession: (projectId: string) =>
    invoke<AgentSessionSnapshot>("agent_get_session", { projectId }),
  agentListStatusBadges: () =>
    invoke<ProjectAgentStatusBadge[]>("agent_list_status_badges"),
  agentStartSession: (projectId: string, resumeSessionId?: string | null) =>
    invoke<AgentSessionSnapshot>("agent_start_session", {
      projectId,
      resumeSessionId: resumeSessionId ?? null,
    }),
  agentStopSession: (projectId: string) =>
    invoke<AgentSessionSnapshot>("agent_stop_session", { projectId }),
  agentCloseTabSession: (projectId: string) =>
    invoke<void>("agent_close_tab_session", { projectId }),
  agentSendPrompt: (
    projectId: string,
    text: string,
    attachments?: PromptAttachment[],
  ) =>
    invoke<AgentSessionSnapshot>("agent_send_prompt", {
      projectId,
      text,
      attachments: attachments && attachments.length > 0 ? attachments : null,
    }),
  workspaceListFiles: (projectId: string, query?: string, limit?: number) =>
    invoke<WorkspaceFileEntry[]>("workspace_list_files", {
      projectId,
      query: query ?? "",
      limit: limit ?? 60,
    }),
  agentCancelTurn: (projectId: string) =>
    invoke<AgentSessionSnapshot>("agent_cancel_turn", { projectId }),
  agentRespondPermission: (
    projectId: string,
    requestId: string,
    optionId?: string | null,
  ) =>
    invoke<AgentSessionSnapshot>("agent_respond_permission", {
      projectId,
      requestId,
      optionId: optionId ?? null,
    }),
  agentSetConfigOption: (projectId: string, configId: string, value: string) =>
    invoke<AgentSessionSnapshot>("agent_set_config_option", {
      projectId,
      configId,
      value,
    }),
  agentGetConfigOptions: (projectId: string) =>
    invoke<SessionConfigOption[]>("agent_get_config_options", { projectId }),
  agentGetAccountUsage: (projectId?: string | null) =>
    invoke<CopilotAccountUsage>("agent_get_account_usage", {
      projectId: projectId ?? null,
    }),
  getCopilotAccounts: () =>
    invoke<CopilotAccountsState>("get_copilot_accounts"),
  switchCopilotAccount: (login: string, host: string) =>
    invoke<CopilotAccountSwitchResult>("switch_copilot_account", {
      login,
      host,
    }),
  setProjectCopilotAccount: (
    projectId: string,
    account: CopilotAccountRef | null,
  ) =>
    invoke<CopilotAccountSwitchResult>("set_project_copilot_account", {
      projectId,
      account,
    }),
  openCopilotLoginTerminal: () => invoke<void>("open_copilot_login_terminal"),
  agentRunSlashCommand: (projectId: string, command: string) =>
    invoke<string>("agent_run_slash_command", { projectId, command }),
  agentListRemoteSessions: (projectId: string) =>
    invoke<RemoteSessionInfo[]>("agent_list_remote_sessions", { projectId }),
  agentSearchSessions: (
    query: string,
    projectId: string | null,
    limit?: number,
  ) =>
    invoke<SessionSearchHit[]>("agent_search_sessions", {
      query,
      projectId,
      limit: limit ?? 40,
    }),
  agentClearSessionCache: (projectId: string) =>
    invoke<AgentSessionSnapshot>("agent_clear_session_cache", { projectId }),
  openInFileManager: (path: string) =>
    invoke<void>("open_in_file_manager", { path }),
  openInTerminal: (path: string) =>
    invoke<void>("open_in_terminal", { path }),
  detectInstalledTerminals: () =>
    invoke<TerminalDetectionResult>("detect_installed_terminals"),
  terminalSpawn: (
    projectId: string,
    cwd: string,
    cols: number,
    rows: number,
  ) =>
    invoke<TerminalSessionInfo>("terminal_spawn", {
      projectId,
      cwd,
      cols,
      rows,
    }),
  terminalWrite: (id: string, dataB64: string) =>
    invoke<void>("terminal_write", { id, dataB64 }),
  terminalResize: (id: string, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: string) => invoke<void>("terminal_close", { id }),
  terminalCloseScope: (projectId: string) =>
    invoke<number>("terminal_close_scope", { projectId }),
  terminalList: (projectId?: string | null) =>
    invoke<TerminalSessionInfo[]>("terminal_list", {
      projectId: projectId ?? null,
    }),
  terminalGetScrollback: (id: string) =>
    invoke<string>("terminal_get_scrollback", { id }),
  onTerminalOutput: (
    handler: (payload: TerminalOutputEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<TerminalOutputEvent>("terminal-output", (event) => {
      handler(event.payload);
    }),
  onTerminalExit: (
    handler: (payload: TerminalExitEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<TerminalExitEvent>("terminal-exit", (event) => {
      handler(event.payload);
    }),
  detectInstalledEditors: () =>
    invoke<EditorInfo[]>("detect_installed_editors"),
  openInEditor: (editorId: string, path: string, line?: number | null) =>
    invoke<void>("open_in_editor", { editorId, path, line: line ?? null }),
  openExternalUrl: (url: string) =>
    invoke<void>("open_external_url", { url }),
  getKeepAwakeStatus: () => invoke<boolean>("get_keep_awake_status"),
  setKeepAwake: (enabled: boolean) =>
    invoke<boolean>("set_keep_awake", { enabled }),
  sendDesktopNotification: (title: string, body: string) =>
    invoke<void>("send_desktop_notification", { title, body }),
  agentSetPeerPolicy: (projectId: string, policy: PeerPolicy) =>
    invoke<AgentSessionSnapshot>("agent_set_peer_policy", {
      projectId,
      policy,
    }),
  agentMarkPeerInboxRead: (projectId: string) =>
    invoke<AgentSessionSnapshot>("agent_mark_peer_inbox_read", { projectId }),
  agentRelayPeerMessage: (
    fromProjectId: string,
    toProjectId: string,
    message: string,
    deliverToAgent: boolean,
    waitForReply: boolean,
  ) =>
    invoke<string | null>("agent_relay_peer_message", {
      fromProjectId,
      toProjectId,
      message,
      deliverToAgent,
      waitForReply,
    }),
  agentObservePeerProject: (
    observerProjectId: string | null,
    targetProjectId: string,
    maxTurns?: number,
    includeGitStatus?: boolean,
  ) =>
    invoke<PeerObservationPayload>("agent_observe_peer_project", {
      observerProjectId,
      targetProjectId,
      maxTurns: maxTurns ?? 10,
      includeGitStatus: includeGitStatus ?? true,
    }),
  onAgentEvent: (handler: (payload: AgentEventPayload) => void): Promise<UnlistenFn> =>
    listen<AgentEventPayload>("helena://agent-event", (event) => {
      handler(event.payload);
    }),
  onWorkspaceShortcut: (
    handler: (action: "new-tab" | "close-tab") => void,
  ): Promise<UnlistenFn> =>
    listen<"new-tab" | "close-tab">("helena://workspace-shortcut", (event) => {
      handler(event.payload);
    }),
};
