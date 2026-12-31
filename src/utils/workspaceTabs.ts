import type { AgentRunStatus, ProjectAgentStatusBadge } from "../types";

export type WorkspaceLayoutMode = "chat" | "split" | "review";

export interface WorkspaceTab {
  id: string;
  title: string;
  layoutMode: WorkspaceLayoutMode;
  terminalOpen: boolean;
}

export interface ProjectTabsState {
  tabs: WorkspaceTab[];
  activeTabId: string;
}

export const MAIN_TAB_ID = "main";
export const SESSION_TAB_SEPARATOR = "::";

export function sessionKeyForTab(projectId: string, tabId: string): string {
  if (!tabId || tabId === MAIN_TAB_ID) {
    return projectId;
  }
  return `${projectId}${SESSION_TAB_SEPARATOR}${tabId}`;
}

export function baseProjectId(sessionKey: string): string {
  const idx = sessionKey.indexOf(SESSION_TAB_SEPARATOR);
  return idx >= 0 ? sessionKey.slice(0, idx) : sessionKey;
}

export function parseSessionKey(sessionKey: string): {
  projectId: string;
  tabId: string;
} {
  const idx = sessionKey.indexOf(SESSION_TAB_SEPARATOR);
  if (idx < 0) {
    return { projectId: sessionKey, tabId: MAIN_TAB_ID };
  }
  const projectId = sessionKey.slice(0, idx);
  const tabId = sessionKey.slice(idx + SESSION_TAB_SEPARATOR.length);
  return {
    projectId: projectId || sessionKey,
    tabId: tabId || MAIN_TAB_ID,
  };
}

function tabsStorageKey(projectId: string): string {
  return `helena.workspace.tabs:${projectId}`;
}

export function createDefaultTab(
  title: string,
  id: string = MAIN_TAB_ID,
): WorkspaceTab {
  return {
    id,
    title,
    layoutMode: "split",
    terminalOpen: false,
  };
}

export function generateNewTabId(): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `t-${Date.now().toString(36)}-${rand}`;
}

export function nextTabTitle(
  existingTabs: WorkspaceTab[],
  template: string,
): string {
  const used = new Set(existingTabs.map((tab) => tab.title.trim()));
  for (let n = 1; n <= existingTabs.length + 100; n += 1) {
    const candidate = template.replace("{n}", String(n));
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return template.replace("{n}", String(existingTabs.length + 1));
}

function normalizeLayoutMode(raw: unknown): WorkspaceLayoutMode {
  if (raw === "chat" || raw === "split" || raw === "review") {
    return raw;
  }
  return "split";
}

export function loadProjectTabs(
  projectId: string,
  defaultTitleTemplate: string,
): ProjectTabsState {
  const fallbackTab = createDefaultTab(
    defaultTitleTemplate.replace("{n}", "1"),
    MAIN_TAB_ID,
  );
  try {
    const raw = localStorage.getItem(tabsStorageKey(projectId));
    if (!raw) {
      return { tabs: [fallbackTab], activeTabId: fallbackTab.id };
    }
    const parsed = JSON.parse(raw) as Partial<ProjectTabsState>;
    const tabs: WorkspaceTab[] = Array.isArray(parsed.tabs)
      ? parsed.tabs
          .filter(
            (t): t is WorkspaceTab =>
              !!t && typeof t.id === "string" && t.id.trim().length > 0,
          )
          .map((t, idx) => ({
            id: t.id.trim(),
            title:
              typeof t.title === "string" && t.title.trim().length > 0
                ? t.title.trim()
                : defaultTitleTemplate.replace("{n}", String(idx + 1)),
            layoutMode: normalizeLayoutMode(t.layoutMode),
            terminalOpen: Boolean(t.terminalOpen),
          }))
      : [];
    if (tabs.length === 0) {
      return { tabs: [fallbackTab], activeTabId: fallbackTab.id };
    }
    const deduped: WorkspaceTab[] = [];
    const seen = new Set<string>();
    for (const tab of tabs) {
      if (!seen.has(tab.id)) {
        seen.add(tab.id);
        deduped.push(tab);
      }
    }
    const activeTabId =
      typeof parsed.activeTabId === "string" &&
      deduped.some((t) => t.id === parsed.activeTabId)
        ? parsed.activeTabId
        : deduped[0].id;
    return { tabs: deduped, activeTabId };
  } catch {
    return { tabs: [fallbackTab], activeTabId: fallbackTab.id };
  }
}

export function saveProjectTabs(
  projectId: string,
  state: ProjectTabsState,
): void {
  try {
    localStorage.setItem(tabsStorageKey(projectId), JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

const STATUS_PRIORITY: Record<AgentRunStatus, number> = {
  awaiting_permission: 5,
  working: 4,
  starting: 3,
  error: 2,
  idle: 1,
  stopped: 0,
};

export function aggregateBadgesByProject(
  badgesBySessionKey: Record<string, ProjectAgentStatusBadge>,
): Record<string, ProjectAgentStatusBadge> {
  const out: Record<string, ProjectAgentStatusBadge> = {};
  for (const badge of Object.values(badgesBySessionKey)) {
    const pid = baseProjectId(badge.project_id);
    const cur = out[pid];
    if (!cur) {
      out[pid] = {
        ...badge,
        project_id: pid,
      };
      continue;
    }
    const nextStatus =
      STATUS_PRIORITY[badge.status] > STATUS_PRIORITY[cur.status]
        ? badge.status
        : cur.status;
    out[pid] = {
      project_id: pid,
      status: nextStatus,
      pending_permission_count:
        cur.pending_permission_count + badge.pending_permission_count,
      unread_peer_count: cur.unread_peer_count + badge.unread_peer_count,
      active_tool_title: cur.active_tool_title ?? badge.active_tool_title,
      turn_started_at_ms:
        cur.turn_started_at_ms ?? badge.turn_started_at_ms,
      last_activity_ms: Math.max(cur.last_activity_ms, badge.last_activity_ms),
    };
  }
  return out;
}
