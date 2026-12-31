import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  GitCompareArrows,
  Loader2,
  Pencil,
  Plus,
  SquareTerminal,
  Terminal,
  X,
} from "lucide-react";
import type {
  AgentRunStatus,
  AgentSessionSnapshot,
  CopilotAccountRef,
  CopilotAccountsState,
  LibrarySnapshot,
  ProjectAgentStatusBadge,
  ProjectProfile,
} from "../types";
import type { I18nStrings } from "../i18n";
import { api } from "../api";
import {
  MAIN_TAB_ID,
  aggregateBadgesByProject,
  createDefaultTab,
  generateNewTabId,
  loadProjectTabs,
  nextTabTitle,
  parseSessionKey,
  saveProjectTabs,
  sessionKeyForTab,
  type ProjectTabsState,
  type WorkspaceLayoutMode,
  type WorkspaceTab,
} from "../utils/workspaceTabs";
import {
  WorkspaceTabPane,
  draftStorageKey,
  statusDotClass,
} from "./WorkspaceTabPane";

export { statusDotClass };

export interface WorkspaceShortcutRequest {
  action: "new-tab" | "close-tab";
  seq: number;
}

interface Props {
  snapshot: LibrarySnapshot;
  selectedProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  onOpenProjectConfig: (projectId: string) => void;
  sessionsByProject: Record<string, AgentSessionSnapshot>;
  badgesByProject: Record<string, ProjectAgentStatusBadge>;
  onSnapshotUpdate: (snap: AgentSessionSnapshot) => void;
  requestedTabId?: string | null;
  onConsumedRequestedTab?: () => void;
  shortcutRequest?: WorkspaceShortcutRequest | null;
  onTabClosed?: (sessionKey: string) => void;
  prStatusEnabled?: boolean;
  prReviewPollMinutes?: number;
  copilotAccounts?: CopilotAccountsState | null;
  copilotAccountVersion?: number;
  copilotAccountSwitching?: boolean;
  onSwitchGlobalAccount?: (login: string, host: string) => Promise<void>;
  onSetProjectAccount?: (
    projectId: string,
    account: CopilotAccountRef | null,
  ) => Promise<void>;
  onRefreshCopilotAccounts?: () => Promise<void>;
  onOpenCopilotLogin?: () => Promise<void>;
  t: I18nStrings;
}

interface CloseConfirmTarget {
  projectId: string;
  tab: WorkspaceTab;
  sessionKey: string;
  isLastTab: boolean;
}

export const WorkspaceView: React.FC<Props> = ({
  snapshot,
  selectedProjectId,
  onSelectProject,
  onOpenProjectConfig,
  sessionsByProject,
  badgesByProject,
  onSnapshotUpdate,
  requestedTabId = null,
  onConsumedRequestedTab,
  shortcutRequest = null,
  onTabClosed,
  prStatusEnabled = true,
  prReviewPollMinutes = 10,
  copilotAccounts = null,
  copilotAccountVersion = 0,
  copilotAccountSwitching = false,
  onSwitchGlobalAccount,
  onSetProjectAccount,
  onRefreshCopilotAccounts,
  onOpenCopilotLogin,
  t,
}) => {
  const project: ProjectProfile | null = useMemo(() => {
    if (selectedProjectId) {
      return (
        snapshot.projects.find((p) => p.id === selectedProjectId) ??
        snapshot.projects[0] ??
        null
      );
    }
    return snapshot.projects[0] ?? null;
  }, [snapshot.projects, selectedProjectId]);

  const [tabsByProject, setTabsByProject] = useState<
    Record<string, ProjectTabsState>
  >({});
  const [tabResetNonces, setTabResetNonces] = useState<Record<string, number>>(
    {},
  );

  // Inline tab rename state
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameImeComposingRef = useRef(false);
  const renameLastCompEndRef = useRef(0);

  // Right-click tab context menu state
  const [tabContextMenu, setTabContextMenu] = useState<{
    tab: WorkspaceTab;
    x: number;
    y: number;
  } | null>(null);
  const tabContextMenuRef = useRef<HTMLDivElement | null>(null);

  // Close-tab confirmation modal state (mandatory before closing any tab)
  const [closeConfirm, setCloseConfirm] = useState<CloseConfirmTarget | null>(
    null,
  );
  const [closingTabBusy, setClosingTabBusy] = useState(false);

  // Cross-project search hit resume handoff
  const [pendingCrossProjectResume, setPendingCrossProjectResume] = useState<{
    projectId: string;
    sessionId: string;
  } | null>(null);

  const lastHandledShortcutSeqRef = useRef<number>(0);

  // Aggregated project-level badges for the project switcher & Peer drawer
  const aggregatedProjectBadges = useMemo(
    () => aggregateBadgesByProject(badgesByProject),
    [badgesByProject],
  );

  const ensureProjectTabsLoaded = useCallback(
    (projectId: string): ProjectTabsState => {
      const existing = tabsByProject[projectId];
      if (existing && existing.tabs.length > 0) return existing;
      return loadProjectTabs(projectId, t.wsTabDefaultName);
    },
    [tabsByProject, t.wsTabDefaultName],
  );

  // Load tabs for the active project on first visit
  useEffect(() => {
    if (!project) return;
    setTabsByProject((prev) => {
      if (prev[project.id]?.tabs.length) return prev;
      return {
        ...prev,
        [project.id]: loadProjectTabs(project.id, t.wsTabDefaultName),
      };
    });
  }, [project?.id, t.wsTabDefaultName]);

  // Reconcile any live secondary tab session keys from backend that aren't in local tab state yet
  useEffect(() => {
    if (!project) return;
    const missingTabIds: string[] = [];
    const knownKeys = new Set<string>([
      ...Object.keys(sessionsByProject),
      ...Object.keys(badgesByProject),
    ]);
    const current = tabsByProject[project.id];
    const existingIds = new Set((current?.tabs ?? []).map((tb) => tb.id));
    for (const key of knownKeys) {
      const parsed = parseSessionKey(key);
      if (parsed.projectId !== project.id) continue;
      if (parsed.tabId === MAIN_TAB_ID) continue;
      const badge = badgesByProject[key];
      const sess = sessionsByProject[key];
      const hasContent =
        (badge && badge.status !== "stopped") ||
        (sess && (sess.status !== "stopped" || sess.timeline.length > 0));
      if (hasContent && !existingIds.has(parsed.tabId)) {
        missingTabIds.push(parsed.tabId);
      }
    }
    if (missingTabIds.length === 0) return;

    setTabsByProject((prev) => {
      const base =
        prev[project.id] ?? loadProjectTabs(project.id, t.wsTabDefaultName);
      const nextTabs = [...base.tabs];
      for (const tid of missingTabIds) {
        if (!nextTabs.some((tb) => tb.id === tid)) {
          nextTabs.push(
            createDefaultTab(nextTabTitle(nextTabs, t.wsTabDefaultName), tid),
          );
        }
      }
      const nextState: ProjectTabsState = { ...base, tabs: nextTabs };
      saveProjectTabs(project.id, nextState);
      return { ...prev, [project.id]: nextState };
    });
  }, [
    project?.id,
    sessionsByProject,
    badgesByProject,
    tabsByProject,
    t.wsTabDefaultName,
  ]);

  const updateProjectTabs = useCallback(
    (
      projectId: string,
      updater: (prev: ProjectTabsState) => ProjectTabsState,
    ) => {
      setTabsByProject((prev) => {
        const cur =
          prev[projectId] ?? loadProjectTabs(projectId, t.wsTabDefaultName);
        const next = updater(cur);
        saveProjectTabs(projectId, next);
        return { ...prev, [projectId]: next };
      });
    },
    [t.wsTabDefaultName],
  );

  // Switch to a specific requested tab (e.g. from AttentionInbox or notification)
  useEffect(() => {
    if (!project || !requestedTabId) return;
    updateProjectTabs(project.id, (cur) => {
      if (cur.tabs.some((tb) => tb.id === requestedTabId)) {
        return { ...cur, activeTabId: requestedTabId };
      }
      const created = createDefaultTab(
        nextTabTitle(cur.tabs, t.wsTabDefaultName),
        requestedTabId,
      );
      return {
        tabs: [...cur.tabs, created],
        activeTabId: created.id,
      };
    });
    onConsumedRequestedTab?.();
  }, [
    project?.id,
    requestedTabId,
    updateProjectTabs,
    t.wsTabDefaultName,
    onConsumedRequestedTab,
  ]);

  const currentTabsState: ProjectTabsState | null = useMemo(() => {
    if (!project) return null;
    return ensureProjectTabsLoaded(project.id);
  }, [project, ensureProjectTabsLoaded]);

  const activeTab: WorkspaceTab | null = useMemo(() => {
    if (!currentTabsState) return null;
    return (
      currentTabsState.tabs.find(
        (tb) => tb.id === currentTabsState.activeTabId,
      ) ??
      currentTabsState.tabs[0] ??
      null
    );
  }, [currentTabsState]);

  const handleCreateTab = useCallback(() => {
    if (!project) return;
    updateProjectTabs(project.id, (cur) => {
      const newTab = createDefaultTab(
        nextTabTitle(cur.tabs, t.wsTabDefaultName),
        generateNewTabId(),
      );
      return {
        tabs: [...cur.tabs, newTab],
        activeTabId: newTab.id,
      };
    });
  }, [project, updateProjectTabs, t.wsTabDefaultName]);

  const handleRequestCloseTab = useCallback(
    (tab: WorkspaceTab) => {
      if (!project || !currentTabsState) return;
      // Never bypass confirmation or auto-confirm if dialog is already open
      if (closeConfirm) return;
      const sessionKey = sessionKeyForTab(project.id, tab.id);
      setCloseConfirm({
        projectId: project.id,
        tab,
        sessionKey,
        isLastTab: currentTabsState.tabs.length <= 1,
      });
    },
    [project, currentTabsState, closeConfirm],
  );

  const handleConfirmCloseTab = useCallback(async () => {
    if (!closeConfirm || closingTabBusy) return;
    const { projectId, tab, sessionKey, isLastTab } = closeConfirm;
    setClosingTabBusy(true);
    try {
      await Promise.allSettled([
        api.agentCloseTabSession(sessionKey),
        api.terminalCloseScope(sessionKey),
      ]);
      try {
        localStorage.removeItem(draftStorageKey(sessionKey));
      } catch {
        // ignore storage errors
      }
      onTabClosed?.(sessionKey);

      if (isLastTab) {
        const freshTab = createDefaultTab(
          t.wsTabDefaultName.replace("{n}", "1"),
          MAIN_TAB_ID,
        );
        updateProjectTabs(projectId, () => ({
          tabs: [freshTab],
          activeTabId: freshTab.id,
        }));
        const freshKey = sessionKeyForTab(projectId, freshTab.id);
        setTabResetNonces((prev) => ({
          ...prev,
          [freshKey]: (prev[freshKey] ?? 0) + 1,
        }));
      } else {
        updateProjectTabs(projectId, (cur) => {
          const idx = cur.tabs.findIndex((tb) => tb.id === tab.id);
          const remaining = cur.tabs.filter((tb) => tb.id !== tab.id);
          if (remaining.length === 0) {
            const freshTab = createDefaultTab(
              t.wsTabDefaultName.replace("{n}", "1"),
              MAIN_TAB_ID,
            );
            return { tabs: [freshTab], activeTabId: freshTab.id };
          }
          const nextActive =
            cur.activeTabId === tab.id
              ? remaining[Math.max(0, idx - 1)]?.id ?? remaining[0].id
              : cur.activeTabId;
          return {
            tabs: remaining,
            activeTabId: nextActive,
          };
        });
      }
      setCloseConfirm(null);
    } finally {
      setClosingTabBusy(false);
    }
  }, [
    closeConfirm,
    closingTabBusy,
    onTabClosed,
    updateProjectTabs,
    t.wsTabDefaultName,
  ]);

  // Handle shortcut requests forwarded from macOS native menu (Cmd+T / Cmd+W) or keyboard fallback
  useEffect(() => {
    if (!shortcutRequest) return;
    if (shortcutRequest.seq <= lastHandledShortcutSeqRef.current) return;
    lastHandledShortcutSeqRef.current = shortcutRequest.seq;
    if (!project) return;

    if (shortcutRequest.action === "new-tab") {
      if (!closeConfirm) {
        handleCreateTab();
      }
    } else if (shortcutRequest.action === "close-tab") {
      if (activeTab && !closeConfirm) {
        handleRequestCloseTab(activeTab);
      }
    }
  }, [
    shortcutRequest,
    project,
    activeTab,
    closeConfirm,
    handleCreateTab,
    handleRequestCloseTab,
  ]);

  // Escape dismisses the Close Tab confirmation modal
  useEffect(() => {
    if (!closeConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !closingTabBusy) {
        e.preventDefault();
        setCloseConfirm(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeConfirm, closingTabBusy]);

  // Dismiss tab context menu on outside click, Escape, scroll, or blur
  useEffect(() => {
    if (!tabContextMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        tabContextMenuRef.current &&
        !tabContextMenuRef.current.contains(e.target as Node)
      ) {
        setTabContextMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTabContextMenu(null);
      }
    };
    const onDismiss = () => setTabContextMenu(null);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("resize", onDismiss);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("resize", onDismiss);
    };
  }, [tabContextMenu]);

  // Focus inline rename input when editing a tab title
  useEffect(() => {
    if (renamingTabId) {
      window.setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      }, 10);
    }
  }, [renamingTabId]);

  const startRenameTab = useCallback((tab: WorkspaceTab) => {
    setTabContextMenu(null);
    setRenamingTabId(tab.id);
    setRenameDraft(tab.title);
  }, []);

  const commitRename = useCallback(() => {
    if (!project || !renamingTabId) {
      setRenamingTabId(null);
      return;
    }
    const trimmed = renameDraft.trim();
    if (trimmed) {
      updateProjectTabs(project.id, (cur) => ({
        ...cur,
        tabs: cur.tabs.map((tb) =>
          tb.id === renamingTabId ? { ...tb, title: trimmed } : tb,
        ),
      }));
    }
    setRenamingTabId(null);
  }, [project, renamingTabId, renameDraft, updateProjectTabs]);

  const handleTabLayoutChange = useCallback(
    (projectId: string, tabId: string, mode: WorkspaceLayoutMode) => {
      updateProjectTabs(projectId, (cur) => ({
        ...cur,
        tabs: cur.tabs.map((tb) =>
          tb.id === tabId ? { ...tb, layoutMode: mode } : tb,
        ),
      }));
    },
    [updateProjectTabs],
  );

  const handleTabTerminalOpenChange = useCallback(
    (projectId: string, tabId: string, open: boolean) => {
      updateProjectTabs(projectId, (cur) => ({
        ...cur,
        tabs: cur.tabs.map((tb) =>
          tb.id === tabId ? { ...tb, terminalOpen: open } : tb,
        ),
      }));
    },
    [updateProjectTabs],
  );

  const handleSelectSearchHitOtherProject = useCallback(
    (targetProjectId: string, sessionId: string) => {
      setPendingCrossProjectResume({ projectId: targetProjectId, sessionId });
      onSelectProject(targetProjectId);
    },
    [onSelectProject],
  );

  if (!project || !currentTabsState) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-10 text-center">
        <Terminal className="mb-3 h-10 w-10 text-slate-500" />
        <h2 className="text-base font-semibold text-slate-100">
          {t.wsNoProjectTitle}
        </h2>
        <p className="mt-1 max-w-md text-xs text-slate-400">
          {t.wsNoProjectHint}
        </p>
      </div>
    );
  }

  const projectBadgeStatus: AgentRunStatus =
    aggregatedProjectBadges[project.id]?.status ?? "stopped";

  const closeConfirmSession = closeConfirm
    ? sessionsByProject[closeConfirm.sessionKey] ?? null
    : null;
  const closeConfirmBadge = closeConfirm
    ? badgesByProject[closeConfirm.sessionKey] ?? null
    : null;
  const closeConfirmStatus: AgentRunStatus =
    closeConfirmSession?.status ?? closeConfirmBadge?.status ?? "stopped";
  const closeConfirmIsBusy =
    closeConfirmStatus === "working" ||
    closeConfirmStatus === "awaiting_permission" ||
    closeConfirmStatus === "starting";

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-100">
      {/* Project Switcher + Multi-Tab Bar */}
      <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-950 px-3 py-1.5">
        {/* Project Switcher */}
        <div className="flex shrink-0 items-center gap-2 border-r border-slate-800 pr-2.5">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${statusDotClass(projectBadgeStatus)}`}
          />
          <select
            value={project.id}
            onChange={(e) => onSelectProject(e.target.value)}
            className="max-w-[200px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-100 focus:border-indigo-500 focus:outline-none"
          >
            {snapshot.projects.map((p) => {
              const b = aggregatedProjectBadges[p.id];
              const marker = b?.pending_permission_count
                ? " [!]"
                : b?.status === "working"
                  ? " ●"
                  : b?.status === "idle"
                    ? " ○"
                    : "";
              return (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {marker}
                </option>
              );
            })}
          </select>
        </div>

        {/* Scrollable Project Tabs */}
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {currentTabsState.tabs.map((tab) => {
            const sessionKey = sessionKeyForTab(project.id, tab.id);
            const isActive = tab.id === currentTabsState.activeTabId;
            const tabSession = sessionsByProject[sessionKey];
            const tabBadge = badgesByProject[sessionKey];
            const tabStatus: AgentRunStatus =
              tabSession?.status ?? tabBadge?.status ?? "stopped";
            const pendingPerms =
              tabSession?.pending_permissions.length ??
              tabBadge?.pending_permission_count ??
              0;
            const isRenaming = renamingTabId === tab.id;

            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  if (!isActive) {
                    updateProjectTabs(project.id, (cur) => ({
                      ...cur,
                      activeTabId: tab.id,
                    }));
                  }
                }}
                onDoubleClick={() => startRenameTab(tab)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const menuW = 190;
                  const menuH = 128;
                  const x = Math.min(
                    e.clientX,
                    Math.max(8, window.innerWidth - menuW - 8),
                  );
                  const y = Math.min(
                    e.clientY,
                    Math.max(8, window.innerHeight - menuH - 8),
                  );
                  setTabContextMenu({ tab, x, y });
                }}
                title={t.wsRenameTabHint}
                className={`group flex max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                  isActive
                    ? "border-indigo-500/60 bg-slate-900 font-medium text-slate-100 shadow-sm"
                    : "border-transparent bg-slate-900/40 text-slate-400 hover:border-slate-800 hover:bg-slate-900/80 hover:text-slate-200"
                }`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(tabStatus)}`}
                />

                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitRename}
                    onClick={(e) => e.stopPropagation()}
                    onCompositionStart={() => {
                      renameImeComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      renameImeComposingRef.current = false;
                      renameLastCompEndRef.current = performance.now();
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      const isIme =
                        e.nativeEvent.isComposing ||
                        renameImeComposingRef.current ||
                        e.keyCode === 229 ||
                        e.nativeEvent.keyCode === 229 ||
                        (e.key === "Enter" &&
                          performance.now() - renameLastCompEndRef.current <
                            100);
                      if (isIme) return;
                      if (e.key === "Enter") {
                        commitRename();
                      } else if (e.key === "Escape") {
                        setRenamingTabId(null);
                      }
                    }}
                    className="w-24 rounded border border-indigo-500 bg-slate-950 px-1 py-0 text-xs text-slate-100 focus:outline-none"
                  />
                ) : (
                  <span className="truncate">{tab.title}</span>
                )}

                {pendingPerms > 0 && (
                  <span className="rounded-full bg-amber-500/20 px-1.5 py-0 text-[10px] font-semibold text-amber-300">
                    {pendingPerms}
                  </span>
                )}

                {/* Subtle per-tab independent pane indicators */}
                {!isRenaming && (
                  <span className="flex shrink-0 items-center gap-0.5 text-slate-500">
                    {tab.layoutMode !== "chat" && (
                      <GitCompareArrows className="h-3 w-3 opacity-70" />
                    )}
                    {tab.terminalOpen && (
                      <SquareTerminal className="h-3 w-3 text-emerald-400/80" />
                    )}
                  </span>
                )}

                <button
                  type="button"
                  title={t.wsCloseTabShortcut}
                  aria-label={t.wsCloseTab}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRequestCloseTab(tab);
                  }}
                  className={`ml-0.5 rounded p-0.5 transition ${
                    isActive
                      ? "text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                      : "text-slate-500 opacity-60 hover:bg-slate-800 hover:text-rose-300 group-hover:opacity-100"
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          {/* New Tab Button */}
          <button
            type="button"
            onClick={handleCreateTab}
            title={t.wsNewTabShortcut}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-dashed border-slate-700/80 bg-slate-900/50 px-2 py-1 text-xs font-medium text-slate-300 transition hover:border-indigo-500/60 hover:bg-slate-900 hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t.wsNewTab}</span>
          </button>
        </div>
      </div>

      {/* Mounted Tab Panes (inactive tabs stay mounted via display:none to preserve independent Review & Terminal state) */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {currentTabsState.tabs.map((tab) => {
          const sessionKey = sessionKeyForTab(project.id, tab.id);
          const isActive = tab.id === currentTabsState.activeTabId;
          const resetNonce = tabResetNonces[sessionKey] ?? 0;
          const pendingResumeForThisTab =
            isActive &&
            pendingCrossProjectResume &&
            pendingCrossProjectResume.projectId === project.id
              ? pendingCrossProjectResume.sessionId
              : null;

          return (
            <div
              key={`${sessionKey}#${resetNonce}`}
              className={isActive ? "flex min-h-0 flex-1 flex-col" : "hidden"}
            >
              <WorkspaceTabPane
                snapshot={snapshot}
                project={project}
                sessionKey={sessionKey}
                isActive={isActive}
                layoutMode={tab.layoutMode}
                terminalOpen={tab.terminalOpen}
                onLayoutModeChange={(mode) =>
                  handleTabLayoutChange(project.id, tab.id, mode)
                }
                onTerminalOpenChange={(open) =>
                  handleTabTerminalOpenChange(project.id, tab.id, open)
                }
                onSelectProject={onSelectProject}
                onOpenProjectConfig={onOpenProjectConfig}
                sessionsByProject={sessionsByProject}
                badgesByProject={aggregatedProjectBadges}
                onSnapshotUpdate={onSnapshotUpdate}
                pendingResumeSessionId={pendingResumeForThisTab}
                onConsumedPendingResume={() =>
                  setPendingCrossProjectResume(null)
                }
                onSelectSearchHitOtherProject={
                  handleSelectSearchHitOtherProject
                }
                prStatusEnabled={prStatusEnabled}
                prReviewPollMinutes={prReviewPollMinutes}
                copilotAccounts={copilotAccounts}
                copilotAccountVersion={copilotAccountVersion}
                copilotAccountSwitching={copilotAccountSwitching}
                onSwitchGlobalAccount={onSwitchGlobalAccount}
                onSetProjectAccount={onSetProjectAccount}
                onRefreshCopilotAccounts={onRefreshCopilotAccounts}
                onOpenCopilotLogin={onOpenCopilotLogin}
                t={t}
              />
            </div>
          );
        })}
      </div>

      {/* Tab Right-Click Context Menu */}
      {tabContextMenu && (
        <div
          ref={tabContextMenuRef}
          role="menu"
          style={{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }}
          className="fixed z-50 w-48 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 p-1 shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => startRenameTab(tabContextMenu.tab)}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-200 transition hover:bg-slate-800 hover:text-white"
          >
            <Pencil className="h-3.5 w-3.5 text-slate-400" />
            <span>{t.wsRenameTab}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setTabContextMenu(null);
              handleCreateTab();
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-200 transition hover:bg-slate-800 hover:text-white"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="h-3.5 w-3.5 text-slate-400" />
              <span>{t.wsNewTab}</span>
            </span>
            <span className="text-[10px] text-slate-500">⌘T</span>
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = tabContextMenu.tab;
              setTabContextMenu(null);
              handleRequestCloseTab(target);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-300 transition hover:bg-rose-950/60 hover:text-rose-200"
          >
            <span className="inline-flex items-center gap-2">
              <X className="h-3.5 w-3.5" />
              <span>{t.wsCloseTab}</span>
            </span>
            <span className="text-[10px] text-rose-400/70">⌘W</span>
          </button>
        </div>
      )}

      {/* Mandatory Close Tab Confirmation Modal */}
      {closeConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => {
            if (!closingTabBusy) setCloseConfirm(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-tab-confirm-title"
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="close-tab-confirm-title"
                  className="text-sm font-semibold text-slate-100"
                >
                  {t.wsCloseTabConfirmTitle}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                  {(closeConfirm.isLastTab
                    ? t.wsCloseLastTabConfirmBody
                    : t.wsCloseTabConfirmBody
                  )
                    .replace("{title}", closeConfirm.tab.title)
                    .replace("{name}", closeConfirm.tab.title)}
                </p>

                {closeConfirmIsBusy && (
                  <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                    {t.wsCloseTabBusyWarning.replace(
                      "{status}",
                      closeConfirmStatus,
                    )}
                  </div>
                )}

                {closeConfirm.tab.terminalOpen && (
                  <div className="mt-2 rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2 text-xs text-slate-300">
                    {t.wsCloseTabTerminalNote}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={closingTabBusy}
                onClick={() => setCloseConfirm(null)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={closingTabBusy}
                onClick={() => void handleConfirmCloseTab()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {closingTabBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t.wsConfirmCloseTabAction}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
