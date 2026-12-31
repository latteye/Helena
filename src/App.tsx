import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertTriangle,
  Bell,
  BookOpen,
  Coffee,
  Command,
  FolderGit2,
  FolderKanban,
  Import,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Settings,
  Sparkles,
  Terminal,
} from "lucide-react";
import { api } from "./api";
import { playNotificationChime } from "./utils/sound";
import {
  AttentionInbox,
  type CompletedTurnNotice,
} from "./components/AttentionInbox";
import { CommandPalette } from "./components/CommandPalette";
import { CopilotAccountSwitcher } from "./components/CopilotAccountSwitcher";
import { ImportView } from "./components/ImportView";
import { InstructionsView } from "./components/InstructionsView";
import { McpView } from "./components/McpView";
import { ProjectsView } from "./components/ProjectsView";
import { ReposView } from "./components/ReposView";
import { SettingsView } from "./components/SettingsView";
import { SkillsView } from "./components/SkillsView";
import {
  statusDotClass,
  WorkspaceView,
  type WorkspaceShortcutRequest,
} from "./components/WorkspaceView";
import {
  SESSION_TAB_SEPARATOR,
  aggregateBadgesByProject,
  baseProjectId,
  parseSessionKey,
} from "./utils/workspaceTabs";
import { MESSAGES, resolveLocale } from "./i18n";
import {
  applyThemeToDocument,
  cacheStartupPrefs,
  getThemeById,
  readCachedStartupPrefs,
} from "./themes";
import type {
  AgentSessionSnapshot,
  AppSettings,
  CopilotAccountRef,
  CopilotAccountSwitchResult,
  CopilotAccountsState,
  LibrarySnapshot,
  ProjectAgentStatusBadge,
} from "./types";

export interface DirtyGuardRegistration {
  isDirty: () => boolean;
  save: () => Promise<boolean>;
}

type NavKey =
  | "workspace"
  | "projects"
  | "skills"
  | "mcps"
  | "instructions"
  | "repos"
  | "import"
  | "settings";

interface Toast {
  message: string;
  isError: boolean;
}

function badgeFromSnapshot(snap: AgentSessionSnapshot): ProjectAgentStatusBadge {
  return {
    project_id: snap.project_id,
    status: snap.status,
    pending_permission_count: snap.pending_permissions.length,
    unread_peer_count: snap.peer_inbox.filter((m) => !m.read).length,
    active_tool_title: snap.active_tool_title ?? null,
    turn_started_at_ms: snap.turn_started_at_ms ?? null,
    last_activity_ms: snap.last_activity_ms,
  };
}

export default function App() {
  const initialCached = useMemo(() => readCachedStartupPrefs(), []);
  const [nav, setNav] = useState<NavKey>("projects");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);

  const SIDEBAR_COLLAPSED_KEY = "helena.sidebarCollapsed";
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // Cross-platform UI font/page zoom (macOS: Cmd +/-/0, Windows & Linux: Ctrl +/-/0)
  const UI_ZOOM_KEY = "helena.uiZoom";
  const UI_ZOOM_MIN = 80;
  const UI_ZOOM_MAX = 160;
  const UI_ZOOM_STEP = 10;
  const [uiZoom, setUiZoom] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem(UI_ZOOM_KEY));
      if (Number.isFinite(raw) && raw >= UI_ZOOM_MIN && raw <= UI_ZOOM_MAX) {
        return Math.round(raw / UI_ZOOM_STEP) * UI_ZOOM_STEP;
      }
    } catch {
      // ignore storage errors
    }
    return 100;
  });
  const [zoomHudVisible, setZoomHudVisible] = useState(false);
  const zoomHudTimerRef = useRef<number | null>(null);

  const applyUiZoom = useCallback((pct: number, showHud: boolean) => {
    const clamped = Math.max(
      UI_ZOOM_MIN,
      Math.min(UI_ZOOM_MAX, Math.round(pct / UI_ZOOM_STEP) * UI_ZOOM_STEP),
    );
    setUiZoom(clamped);
    try {
      localStorage.setItem(UI_ZOOM_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
    getCurrentWebview()
      .setZoom(clamped / 100)
      .then(() => {
        document.documentElement.style.fontSize = "";
      })
      .catch(() => {
        document.documentElement.style.fontSize = `${clamped}%`;
      });
    if (showHud) {
      setZoomHudVisible(true);
      if (zoomHudTimerRef.current !== null) {
        window.clearTimeout(zoomHudTimerRef.current);
      }
      zoomHudTimerRef.current = window.setTimeout(() => {
        setZoomHudVisible(false);
      }, 1600);
    }
  }, []);

  useEffect(() => {
    applyUiZoom(uiZoom, false);
    return () => {
      if (zoomHudTimerRef.current !== null) {
        window.clearTimeout(zoomHudTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Unsaved-changes guard registered by the currently mounted editor view
  const dirtyGuardRef = useRef<DirtyGuardRegistration | null>(null);
  const [pendingNavAction, setPendingNavAction] = useState<(() => void) | null>(
    null,
  );
  const [savingBeforeLeave, setSavingBeforeLeave] = useState(false);

  const registerDirtyGuard = useCallback(
    (guard: DirtyGuardRegistration | null) => {
      dirtyGuardRef.current = guard;
    },
    [],
  );

  const guardNavigation = useCallback((action: () => void) => {
    if (dirtyGuardRef.current?.isDirty()) {
      setPendingNavAction(() => action);
    } else {
      action();
    }
  }, []);

  useEffect(() => {
    if (!pendingNavAction) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingBeforeLeave) {
        setPendingNavAction(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingNavAction, savingBeforeLeave]);

  // Live ACP Agent sessions & per-project status badges (kept globally so switching tabs preserves streams)
  const [sessionsByProject, setSessionsByProject] = useState<
    Record<string, AgentSessionSnapshot>
  >({});
  const [badgesByProject, setBadgesByProject] = useState<
    Record<string, ProjectAgentStatusBadge>
  >({});
  const [inboxOpen, setInboxOpen] = useState(false);
  const [completedNotices, setCompletedNotices] = useState<
    CompletedTurnNotice[]
  >([]);

  // Cross-view navigation targets
  const [targetProjectId, setTargetProjectId] = useState<string | null>(null);
  const [workspaceProjectId, setWorkspaceProjectId] = useState<string | null>(null);
  const [workspaceRequestedTabId, setWorkspaceRequestedTabId] = useState<
    string | null
  >(null);
  const [workspaceShortcutRequest, setWorkspaceShortcutRequest] =
    useState<WorkspaceShortcutRequest | null>(null);
  const shortcutSeqRef = useRef(0);
  const [openAdoptTrigger, setOpenAdoptTrigger] = useState(0);
  const [targetSkillId, setTargetSkillId] = useState<string | null>(null);
  const [openSkillImportTrigger, setOpenSkillImportTrigger] = useState(0);
  const [targetMcpId, setTargetMcpId] = useState<string | null>(null);
  const [openMcpImportTrigger, setOpenMcpImportTrigger] = useState(0);
  const [targetInstLayer, setTargetInstLayer] = useState<
    "global" | "repo" | "project"
  >("global");
  const [targetInstId, setTargetInstId] = useState<string | null>(null);
  const [openInstImportTrigger, setOpenInstImportTrigger] = useState(0);

  const windowRevealedRef = useRef(false);

  const revealWindowOnce = useCallback(() => {
    if (windowRevealedRef.current) return;
    windowRevealedRef.current = true;
    // Use setTimeout instead of requestAnimationFrame: macOS WKWebView
    // throttles/suspends rAF while the native window is hidden (visible: false).
    window.setTimeout(() => {
      try {
        const win = getCurrentWindow();
        win
          .show()
          .then(() => win.setFocus().catch(() => {}))
          .catch(() => {});
      } catch {
        // Non-Tauri browser preview
      }
    }, 32);
  }, []);

  const notify = useCallback((message: string, isError = false) => {
    setToast({ message, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const [keepAwakeActive, setKeepAwakeActive] = useState(false);
  const [manualKeepAwake, setManualKeepAwake] = useState(false);
  const [copilotAccounts, setCopilotAccounts] =
    useState<CopilotAccountsState | null>(null);
  const [copilotAccountSwitching, setCopilotAccountSwitching] = useState(false);
  const [copilotAccountVersion, setCopilotAccountVersion] = useState(0);
  const prevSnapshotsRef = useRef<Record<string, AgentSessionSnapshot>>({});
  const settingsRef = useRef<AppSettings | null>(null);
  settingsRef.current = settings;
  const navRef = useRef<NavKey>(nav);
  navRef.current = nav;
  const workspaceProjectIdRef = useRef<string | null>(workspaceProjectId);
  workspaceProjectIdRef.current = workspaceProjectId;
  const snapshotRef = useRef<LibrarySnapshot | null>(snapshot);
  snapshotRef.current = snapshot;

  const handleAgentSnapshot = useCallback((snap: AgentSessionSnapshot) => {
    const prev = prevSnapshotsRef.current[snap.project_id];
    prevSnapshotsRef.current[snap.project_id] = snap;

    if (prev) {
      const prevUnread = prev.peer_inbox.filter((m) => !m.read).length;
      const nextUnread = snap.peer_inbox.filter((m) => !m.read).length;
      const newPermission =
        snap.pending_permissions.length > prev.pending_permissions.length;
      const newPeer = nextUnread > prevUnread;
      const turnCompleted =
        prev.status === "working" && snap.status === "idle";

      if (newPermission || newPeer || turnCompleted) {
        const curSettings = settingsRef.current;
        const soundEnabled = curSettings?.notification_sound ?? true;
        const desktopEnabled = curSettings?.desktop_notifications ?? true;
        const curLocale = resolveLocale(curSettings?.language ?? "auto");
        const dict = MESSAGES[curLocale];
        const baseProjId = baseProjectId(snap.project_id);
        const projName =
          snapshotRef.current?.projects.find((p) => p.id === baseProjId)
            ?.name ?? baseProjId;
        const isViewingHere =
          typeof document !== "undefined" &&
          document.hasFocus() &&
          navRef.current === "workspace" &&
          workspaceProjectIdRef.current === baseProjId;

        if (soundEnabled) {
          playNotificationChime(
            newPermission || newPeer ? "attention" : "complete",
          );
        }

        if (turnCompleted && !isViewingHere) {
          const lastAssistant = [...snap.timeline]
            .reverse()
            .find((it) => it.kind === "assistant");
          const preview =
            lastAssistant && lastAssistant.kind === "assistant"
              ? lastAssistant.text.trim().slice(0, 140)
              : "";
          setCompletedNotices((prevList) => {
            const nextItem: CompletedTurnNotice = {
              id: `${snap.project_id}-${Date.now()}`,
              projectId: snap.project_id,
              projectName: projName,
              preview,
              timestampMs: Date.now(),
            };
            const filtered = prevList.filter(
              (item) => item.projectId !== snap.project_id,
            );
            return [nextItem, ...filtered].slice(0, 20);
          });
        }

        if (desktopEnabled && !isViewingHere) {
          if (newPermission) {
            void api
              .sendDesktopNotification(
                `${projName} — ${dict.notifPermissionTitle}`,
                dict.notifPermissionBody,
              )
              .catch(() => {});
          } else if (newPeer) {
            void api
              .sendDesktopNotification(
                `${projName} — ${dict.notifPeerTitle}`,
                dict.notifPeerBody,
              )
              .catch(() => {});
          } else if (turnCompleted) {
            void api
              .sendDesktopNotification(
                `${projName} — ${dict.notifTurnCompleteTitle}`,
                dict.notifTurnCompleteBody,
              )
              .catch(() => {});
          }
        }
      }
    }

    setSessionsByProject((prevMap) => ({ ...prevMap, [snap.project_id]: snap }));
    setBadgesByProject((prevMap) => ({
      ...prevMap,
      [snap.project_id]: badgeFromSnapshot(snap),
    }));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [s, snap, statuses] = await Promise.all([
        api.getAppSettings(),
        api.getLibrarySnapshot(),
        api.agentListStatusBadges().catch(() => [] as ProjectAgentStatusBadge[]),
      ]);
      applyThemeToDocument(s.theme);
      cacheStartupPrefs(s.theme, s.language);
      setSettings(s);
      setSnapshot(snap);
      setBadgesByProject(() => {
        const next: Record<string, ProjectAgentStatusBadge> = {};
        for (const b of statuses) {
          next[b.project_id] = b;
        }
        return next;
      });
      setLoadError(null);
      revealWindowOnce();
    } catch (err) {
      setLoadError(String(err));
      revealWindowOnce();
    }
  }, [revealWindowOnce]);

  useEffect(() => {
    // Safety fallback so window always appears even if initial IPC is slow
    const failsafe = setTimeout(revealWindowOnce, 600);
    refresh();
    return () => clearTimeout(failsafe);
  }, [refresh, revealWindowOnce]);

  // Global ACP event listener so streaming continues seamlessly across tab switches
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    api
      .onAgentEvent((ev) => {
        if (!active) return;
        handleAgentSnapshot(ev.snapshot);
      })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [handleAgentSnapshot]);

  const effectiveThemeId = settings?.theme ?? initialCached?.themeId ?? "helena-dark";
  const effectiveLanguage = settings?.language ?? initialCached?.language ?? "auto";

  useEffect(() => {
    applyThemeToDocument(effectiveThemeId);
  }, [effectiveThemeId]);

  const triggerWorkspaceShortcut = useCallback(
    (action: "new-tab" | "close-tab") => {
      if (action === "close-tab" && navRef.current !== "workspace") {
        return;
      }
      if (action === "new-tab" && navRef.current !== "workspace") {
        setNav("workspace");
      }
      shortcutSeqRef.current += 1;
      setWorkspaceShortcutRequest({ action, seq: shortcutSeqRef.current });
    },
    [],
  );

  // Listen to native macOS menu shortcuts (Cmd+T -> new-tab, Cmd+W -> close-tab with confirmation)
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    api
      .onWorkspaceShortcut((action) => {
        if (!active) return;
        triggerWorkspaceShortcut(action);
      })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [triggerWorkspaceShortcut]);

  useEffect(() => {
    const isMac = /Mac|iPhone|iPad|iPod/i.test(
      navigator.platform || navigator.userAgent,
    );
    const isTauriRuntime =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setInboxOpen((v) => !v);
        return;
      }
      // On macOS Tauri, Cmd+T / Cmd+W are handled by the native menu (onWorkspaceShortcut) so AppKit
      // never closes the window on Cmd+W. Handle them in JS on non-macOS or browser preview.
      if (!(isMac && isTauriRuntime)) {
        const tabMod = isMac
          ? e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
          : e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        if (tabMod && e.key.toLowerCase() === "t") {
          e.preventDefault();
          triggerWorkspaceShortcut("new-tab");
          return;
        }
        if (tabMod && e.key.toLowerCase() === "w") {
          e.preventDefault();
          triggerWorkspaceShortcut("close-tab");
          return;
        }
      }
      const zoomMod = isMac
        ? e.metaKey && !e.ctrlKey && !e.altKey
        : e.ctrlKey && !e.metaKey && !e.altKey;
      if (!zoomMod) return;
      if (
        e.key === "+" ||
        e.key === "=" ||
        e.code === "Equal" ||
        e.code === "NumpadAdd"
      ) {
        e.preventDefault();
        applyUiZoom(uiZoom + UI_ZOOM_STEP, true);
      } else if (
        e.key === "-" ||
        e.key === "_" ||
        e.code === "Minus" ||
        e.code === "NumpadSubtract"
      ) {
        e.preventDefault();
        applyUiZoom(uiZoom - UI_ZOOM_STEP, true);
      } else if (
        e.key === "0" ||
        e.code === "Digit0" ||
        e.code === "Numpad0"
      ) {
        e.preventDefault();
        applyUiZoom(100, true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applyUiZoom, toggleSidebar, triggerWorkspaceShortcut, uiZoom]);

  const locale = resolveLocale(effectiveLanguage);
  const t = MESSAGES[locale];
  const activeTheme = getThemeById(effectiveThemeId);

  const refreshCopilotAccounts = useCallback(async () => {
    try {
      const state = await api.getCopilotAccounts();
      setCopilotAccounts(state);
    } catch {
      // Non-fatal: Copilot CLI may not be configured yet
    }
  }, []);

  useEffect(() => {
    void refreshCopilotAccounts();
  }, [refreshCopilotAccounts]);

  const formatAccountSwitchMessage = useCallback(
    (baseMessage: string, result: CopilotAccountSwitchResult): string => {
      const parts = [baseMessage];
      if (result.restarted_projects.length > 0) {
        parts.push(
          t.copilotAccountRestartedSuffix.replace(
            "{count}",
            String(result.restarted_projects.length),
          ),
        );
      }
      if (result.skipped_busy_projects.length > 0) {
        const names = result.skipped_busy_projects
          .map(
            (pid) =>
              snapshotRef.current?.projects.find((p) => p.id === pid)?.name ||
              pid,
          )
          .join(", ");
        parts.push(
          t.copilotAccountSkippedBusySuffix
            .replace("{count}", String(result.skipped_busy_projects.length))
            .replace("{projects}", names),
        );
      }
      return parts.join(" · ");
    },
    [t],
  );

  const handleSwitchGlobalCopilotAccount = useCallback(
    async (login: string, host: string) => {
      setCopilotAccountSwitching(true);
      try {
        const result = await api.switchCopilotAccount(login, host);
        setCopilotAccounts(result.state);
        setCopilotAccountVersion((v) => v + 1);
        const msg = formatAccountSwitchMessage(
          t.copilotAccountSwitched.replace("{login}", login),
          result,
        );
        notify(msg);
      } catch (err) {
        notify(String(err), true);
      } finally {
        setCopilotAccountSwitching(false);
      }
    },
    [formatAccountSwitchMessage, notify, t],
  );

  const handleSetProjectCopilotAccount = useCallback(
    async (projectId: string, account: CopilotAccountRef | null) => {
      setCopilotAccountSwitching(true);
      try {
        const result = await api.setProjectCopilotAccount(projectId, account);
        setCopilotAccounts(result.state);
        setCopilotAccountVersion((v) => v + 1);
        await refresh();
        const base = account
          ? t.copilotAccountProjectSwitched.replace("{login}", account.login)
          : t.copilotAccountProjectFollowsGlobal.replace(
              "{login}",
              result.state.active?.login ?? "default",
            );
        notify(formatAccountSwitchMessage(base, result));
      } catch (err) {
        notify(String(err), true);
      } finally {
        setCopilotAccountSwitching(false);
      }
    },
    [formatAccountSwitchMessage, notify, refresh, t],
  );

  const handleOpenCopilotLogin = useCallback(async () => {
    try {
      await api.openCopilotLoginTerminal();
      notify(t.copilotAccountLoginOpened);
    } catch (err) {
      notify(String(err), true);
    }
  }, [notify, t]);

  async function handleSelectTheme(themeId: string) {
    if (!settings) return;
    const prev = settings;
    const next: AppSettings = { ...settings, theme: themeId };
    applyThemeToDocument(themeId);
    cacheStartupPrefs(themeId, next.language);
    setSettings(next);
    try {
      await api.updateAppSettings(next);
      notify(`${t.appearanceTitle}: ${getThemeById(themeId).name}`);
    } catch (err) {
      applyThemeToDocument(prev.theme);
      cacheStartupPrefs(prev.theme, prev.language);
      setSettings(prev);
      notify(String(err), true);
    }
  }

  function jumpToWorkspace(projectOrSessionKey: string, focusTab = false) {
    const parsed = parseSessionKey(projectOrSessionKey);
    const hasExplicitTab = projectOrSessionKey.includes(SESSION_TAB_SEPARATOR);
    guardNavigation(() => {
      setWorkspaceProjectId(parsed.projectId);
      if (hasExplicitTab || focusTab) {
        setWorkspaceRequestedTabId(parsed.tabId);
      }
      setNav("workspace");
      setCompletedNotices((prev) =>
        prev.filter(
          (item) =>
            item.projectId !== projectOrSessionKey &&
            (hasExplicitTab || focusTab
              ? true
              : baseProjectId(item.projectId) !== parsed.projectId),
        ),
      );
    });
  }

  const handleWorkspaceTabClosed = useCallback((sessionKey: string) => {
    delete prevSnapshotsRef.current[sessionKey];
    setSessionsByProject((prev) => {
      if (!(sessionKey in prev)) return prev;
      const next = { ...prev };
      delete next[sessionKey];
      return next;
    });
    setBadgesByProject((prev) => {
      if (!(sessionKey in prev)) return prev;
      const next = { ...prev };
      delete next[sessionKey];
      return next;
    });
    setCompletedNotices((prev) =>
      prev.filter((item) => item.projectId !== sessionKey),
    );
  }, []);

  function jumpToProject(projectId: string) {
    guardNavigation(() => {
      setTargetProjectId(projectId);
      setNav("projects");
    });
  }

  function jumpToSkill(skillId: string) {
    guardNavigation(() => {
      setTargetSkillId(skillId);
      setNav("skills");
    });
  }

  function jumpToMcp(mcpId: string) {
    guardNavigation(() => {
      setTargetMcpId(mcpId);
      setNav("mcps");
    });
  }

  function jumpToInstruction(layer: "global" | "repo" | "project", id: string) {
    guardNavigation(() => {
      setTargetInstLayer(layer);
      setTargetInstId(id);
      setNav("instructions");
    });
  }

  const aggregatedProjectBadges = useMemo(
    () => aggregateBadgesByProject(badgesByProject),
    [badgesByProject],
  );
  const activeAgentBadges = useMemo(
    () =>
      Object.values(badgesByProject).filter((b) => b.status !== "stopped"),
    [badgesByProject],
  );
  const anyAgentRunning = useMemo(
    () =>
      Object.values(badgesByProject).some(
        (b) =>
          b.status === "working" ||
          b.status === "starting" ||
          b.status === "awaiting_permission",
      ),
    [badgesByProject],
  );

  const desiredKeepAwake =
    manualKeepAwake || ((settings?.auto_keep_awake ?? false) && anyAgentRunning);

  useEffect(() => {
    let active = true;
    api
      .setKeepAwake(desiredKeepAwake)
      .then((actual) => {
        if (active) setKeepAwakeActive(actual);
      })
      .catch(() => {
        if (active) setKeepAwakeActive(false);
      });
    return () => {
      active = false;
    };
  }, [desiredKeepAwake]);

  const handleToggleKeepAwake = useCallback(() => {
    setManualKeepAwake((prev) => !prev);
  }, []);

  const totalPendingPermissions = useMemo(
    () =>
      Object.values(badgesByProject).reduce(
        (sum, b) => sum + b.pending_permission_count,
        0,
      ),
    [badgesByProject],
  );
  const totalUnreadPeers = useMemo(
    () =>
      Object.values(badgesByProject).reduce(
        (sum, b) => sum + b.unread_peer_count,
        0,
      ),
    [badgesByProject],
  );
  const totalInboxCount =
    totalPendingPermissions + totalUnreadPeers + completedNotices.length;

  const handleInboxRespondPermission = useCallback(
    async (projectId: string, requestId: string, optionId: string | null) => {
      await api.agentRespondPermission(projectId, requestId, optionId);
    },
    [],
  );

  const handleInboxMarkPeerRead = useCallback(async (projectId: string) => {
    await api.agentMarkPeerInboxRead(projectId);
  }, []);

  const navItems: Array<{
    key: NavKey;
    label: string;
    icon: typeof FolderKanban;
    count?: number;
    alertCount?: number;
  }> = [
    {
      key: "workspace",
      label: t.navWorkspace,
      icon: Terminal,
      count: activeAgentBadges.length > 0 ? activeAgentBadges.length : undefined,
      alertCount: totalPendingPermissions + totalUnreadPeers,
    },
    {
      key: "projects",
      label: t.navProjects,
      icon: FolderKanban,
      count: snapshot?.projects.length,
    },
    {
      key: "skills",
      label: t.navSkills,
      icon: Sparkles,
      count: snapshot?.skills.length,
    },
    {
      key: "mcps",
      label: t.navMcps,
      icon: Plug,
      count: snapshot?.mcps?.length,
    },
    {
      key: "instructions",
      label: t.navInstructions,
      icon: BookOpen,
      count: snapshot
        ? snapshot.global_instructions.length +
          snapshot.repo_instructions.length +
          (snapshot.project_instructions?.length ?? 0)
        : undefined,
    },
    {
      key: "repos",
      label: t.navRepos,
      icon: FolderGit2,
      count: snapshot ? Object.keys(snapshot.config.repos).length : undefined,
    },
    { key: "import", label: t.navImport, icon: Import },
    { key: "settings", label: t.navSettings, icon: Settings },
  ];

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden">
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Primary Navigation Rail */}
        <aside
          className={`${
            sidebarCollapsed ? "w-12" : "w-56"
          } shrink-0 select-none border-r border-slate-800 bg-slate-900/80 flex flex-col transition-[width] duration-150 ease-out`}
        >
          {sidebarCollapsed ? (
            <div className="py-3 px-1.5 border-b border-slate-800 flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={toggleSidebar}
                className="flex h-8 w-8 items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition cursor-pointer"
                title={`${t.expandSidebar} (⌘B)`}
                aria-label={t.expandSidebar}
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-800 bg-slate-950/70 hover:border-slate-700 text-indigo-400 transition cursor-pointer"
                title={`${t.commandPaletteHint} (⌘K)`}
                aria-label={t.commandPaletteHint}
              >
                <Command className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setInboxOpen(true)}
                className={`relative flex h-8 w-8 items-center justify-center rounded-md border transition cursor-pointer ${
                  totalInboxCount > 0
                    ? "border-amber-500/40 bg-amber-950/40 text-amber-300 hover:bg-amber-900/50"
                    : "border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-700 hover:text-slate-100"
                }`}
                title={t.inboxTooltip}
                aria-label={t.inboxTitle}
              >
                <Bell className="w-3.5 h-3.5" />
                {totalInboxCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-slate-950">
                    {totalInboxCount > 9 ? "9+" : totalInboxCount}
                  </span>
                )}
              </button>
            </div>
          ) : (
            <div className="px-4 py-4 border-b border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-lg font-bold tracking-tight text-slate-100 truncate">
                  Helena
                </h1>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setInboxOpen(true)}
                    className={`relative flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                      totalInboxCount > 0
                        ? "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                        : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    }`}
                    title={t.inboxTooltip}
                    aria-label={t.inboxTitle}
                  >
                    <Bell className="w-4 h-4" />
                    {totalInboxCount > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-slate-950">
                        {totalInboxCount > 9 ? "9+" : totalInboxCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition cursor-pointer"
                    title={`${t.collapseSidebar} (⌘B)`}
                    aria-label={t.collapseSidebar}
                  >
                    <PanelLeftClose className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">{t.appTagline}</p>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="w-full flex items-center justify-between rounded-md border border-slate-800 bg-slate-950/70 hover:border-slate-700 px-2.5 py-1.5 text-[11px] text-slate-400 transition cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Command className="w-3 h-3 text-indigo-400 shrink-0" />
                  <span className="truncate">{t.commandPaletteHint}</span>
                </span>
                <kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                  ⌘K
                </kbd>
              </button>
            </div>
          )}

          <nav
            className={`flex-1 ${
              sidebarCollapsed ? "p-1.5" : "p-2"
            } space-y-1 overflow-y-auto`}
          >
            {navItems.map(({ key, label, icon: Icon, count, alertCount }) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  if (nav === key) return;
                  guardNavigation(() => {
                    setOpenAdoptTrigger(0);
                    setOpenSkillImportTrigger(0);
                    setOpenInstImportTrigger(0);
                    setNav(key);
                  });
                }}
                title={
                  sidebarCollapsed
                    ? typeof count === "number"
                      ? `${label} (${count})`
                      : label
                    : undefined
                }
                aria-label={label}
                className={`relative w-full flex items-center rounded-lg text-sm transition cursor-pointer ${
                  sidebarCollapsed
                    ? "justify-center px-0 py-2"
                    : "justify-between px-3 py-2"
                } ${
                  nav === key
                    ? "bg-indigo-600 text-white font-medium"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                {sidebarCollapsed ? (
                  <>
                    <Icon className="w-4 h-4 shrink-0" />
                    {alertCount && alertCount > 0 ? (
                      <span className="absolute top-1 right-1 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-amber-500 px-0.5 text-[9px] font-bold text-slate-950">
                        {alertCount}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {alertCount && alertCount > 0 ? (
                        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-slate-950">
                          {alertCount}
                        </span>
                      ) : null}
                      {typeof count === "number" && (
                        <span
                          className={`text-xs font-mono ${
                            nav === key ? "text-white/80" : "text-slate-500"
                          }`}
                        >
                          {count}
                        </span>
                      )}
                    </span>
                  </>
                )}
              </button>
            ))}
          </nav>

          {/* Live Active Agents Quick-Switcher */}
          {snapshot && activeAgentBadges.length > 0 && (
            <div
              className={`border-t border-slate-800 ${
                sidebarCollapsed ? "p-1.5" : "p-2.5"
              } space-y-1`}
            >
              {!sidebarCollapsed && (
                <div className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {t.navWorkspace} ({activeAgentBadges.length})
                </div>
              )}
              <div className="max-h-36 space-y-0.5 overflow-y-auto">
                {activeAgentBadges.map((b) => {
                  const parsed = parseSessionKey(b.project_id);
                  const proj = snapshot.projects.find(
                    (p) => p.id === parsed.projectId,
                  );
                  const displayName = proj?.name || parsed.projectId;
                  const isActiveWorkspace =
                    nav === "workspace" &&
                    (workspaceProjectId ??
                      targetProjectId ??
                      snapshot.projects[0]?.id) === parsed.projectId;
                  return (
                    <button
                      key={b.project_id}
                      type="button"
                      onClick={() => jumpToWorkspace(b.project_id, true)}
                      title={displayName}
                      className={`relative flex w-full items-center rounded-md text-xs transition cursor-pointer ${
                        sidebarCollapsed
                          ? "justify-center px-0 py-1.5"
                          : "gap-2 px-2 py-1.5 text-left"
                      } ${
                        isActiveWorkspace
                          ? "bg-slate-800 text-slate-100"
                          : "text-slate-300 hover:bg-slate-800/70"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(b.status)}`}
                      />
                      {!sidebarCollapsed && (
                        <>
                          <span className="min-w-0 flex-1 truncate">
                            {displayName}
                          </span>
                          {b.pending_permission_count > 0 && (
                            <span className="rounded-full bg-amber-500 px-1.5 text-[9px] font-bold text-slate-950">
                              {b.pending_permission_count}
                            </span>
                          )}
                        </>
                      )}
                      {sidebarCollapsed && b.pending_permission_count > 0 && (
                        <span className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-amber-500" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* Main Content */}
        <main className="flex-1 relative overflow-hidden">
          {loadError ? (
            <div className="p-8 text-rose-300 text-sm font-mono">{loadError}</div>
          ) : !snapshot || !settings ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-500">
              {t.loading}
            </div>
          ) : (
            <>
              {nav === "workspace" && (
                <WorkspaceView
                  snapshot={snapshot}
                  selectedProjectId={workspaceProjectId ?? targetProjectId}
                  onSelectProject={(pid) => setWorkspaceProjectId(pid)}
                  onOpenProjectConfig={jumpToProject}
                  sessionsByProject={sessionsByProject}
                  badgesByProject={badgesByProject}
                  onSnapshotUpdate={handleAgentSnapshot}
                  requestedTabId={workspaceRequestedTabId}
                  onConsumedRequestedTab={() =>
                    setWorkspaceRequestedTabId(null)
                  }
                  shortcutRequest={workspaceShortcutRequest}
                  onTabClosed={handleWorkspaceTabClosed}
                  prStatusEnabled={settings?.github_pr_status ?? true}
                  prReviewPollMinutes={
                    settings?.github_pr_review_poll_minutes ?? 10
                  }
                  copilotAccounts={copilotAccounts}
                  copilotAccountVersion={copilotAccountVersion}
                  copilotAccountSwitching={copilotAccountSwitching}
                  onSwitchGlobalAccount={handleSwitchGlobalCopilotAccount}
                  onSetProjectAccount={handleSetProjectCopilotAccount}
                  onRefreshCopilotAccounts={refreshCopilotAccounts}
                  onOpenCopilotLogin={handleOpenCopilotLogin}
                  t={t}
                />
              )}
              {nav === "projects" && (
                <ProjectsView
                  snapshot={snapshot}
                  t={t}
                  onRefresh={refresh}
                  onNotify={notify}
                  initialSelectedId={targetProjectId}
                  openAdoptTrigger={openAdoptTrigger}
                  onEditRepoInstruction={(repoId) =>
                    jumpToInstruction("repo", repoId)
                  }
                  onJumpToSkill={jumpToSkill}
                  onOpenWorkspace={jumpToWorkspace}
                  badgesByProject={aggregatedProjectBadges}
                  copilotAccounts={copilotAccounts}
                  onSetProjectAccount={handleSetProjectCopilotAccount}
                  onRegisterDirtyGuard={registerDirtyGuard}
                  onGuardNavigation={guardNavigation}
                />
              )}
              {nav === "skills" && (
                <SkillsView
                  snapshot={snapshot}
                  t={t}
                  onRefresh={refresh}
                  onNotify={notify}
                  initialSelectedId={targetSkillId}
                  openImportTrigger={openSkillImportTrigger}
                  onJumpToProject={jumpToProject}
                  onRegisterDirtyGuard={registerDirtyGuard}
                  onGuardNavigation={guardNavigation}
                />
              )}
              {nav === "mcps" && (
                <McpView
                  snapshot={snapshot}
                  t={t}
                  onRefresh={refresh}
                  onNotify={notify}
                  initialSelectedId={targetMcpId}
                  openImportTrigger={openMcpImportTrigger}
                  onJumpToProject={jumpToProject}
                  onRegisterDirtyGuard={registerDirtyGuard}
                  onGuardNavigation={guardNavigation}
                />
              )}
              {nav === "instructions" && (
                <InstructionsView
                  snapshot={snapshot}
                  t={t}
                  onRefresh={refresh}
                  onNotify={notify}
                  initialLayer={targetInstLayer}
                  initialSelectedId={targetInstId}
                  openImportTrigger={openInstImportTrigger}
                  onJumpToProject={jumpToProject}
                  onRegisterDirtyGuard={registerDirtyGuard}
                  onGuardNavigation={guardNavigation}
                />
              )}
              {nav === "repos" && (
                <ReposView
                  snapshot={snapshot}
                  t={t}
                  onRefresh={refresh}
                  onNotify={notify}
                  onEditRepoInstruction={(repoId) =>
                    jumpToInstruction("repo", repoId)
                  }
                  onJumpToProject={jumpToProject}
                />
              )}
              {nav === "import" && (
                <ImportView t={t} onRefresh={refresh} onNotify={notify} />
              )}
              {nav === "settings" && (
                <SettingsView
                  settings={settings}
                  snapshot={snapshot}
                  t={t}
                  onSettingsChanged={async (next) => {
                    applyThemeToDocument(next.theme);
                    cacheStartupPrefs(next.theme, next.language);
                    setSettings(next);
                    await refresh();
                  }}
                  onNotify={notify}
                  onRegisterDirtyGuard={registerDirtyGuard}
                  copilotAccounts={copilotAccounts}
                  copilotAccountSwitching={copilotAccountSwitching}
                  onSwitchGlobalAccount={handleSwitchGlobalCopilotAccount}
                  onRefreshCopilotAccounts={refreshCopilotAccounts}
                  onOpenCopilotLogin={handleOpenCopilotLogin}
                />
              )}
            </>
          )}

          {zoomHudVisible && (
            <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900/95 px-3 py-1 text-xs font-mono text-slate-200 shadow-lg">
              <span>{uiZoom}%</span>
              {uiZoom !== 100 && (
                <button
                  type="button"
                  onClick={() => applyUiZoom(100, true)}
                  className="text-[10px] text-indigo-300 hover:text-indigo-200 underline cursor-pointer"
                >
                  100%
                </button>
              )}
            </div>
          )}

          {toast && (
            <div
              className={`fixed bottom-10 right-4 z-40 max-w-md rounded-lg border px-4 py-2.5 text-xs shadow-lg ${
                toast.isError
                  ? "border-rose-500/50 bg-rose-950/95 text-rose-100"
                  : "border-emerald-500/50 bg-slate-900/95 text-emerald-200"
              }`}
            >
              {toast.message}
            </div>
          )}
        </main>
      </div>

      {/* Bottom Developer Status Bar */}
      <footer className="h-7 shrink-0 border-t border-slate-800 bg-slate-900/95 px-3 flex items-center justify-between gap-4 text-[11px] text-slate-400">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={toggleSidebar}
            className="inline-flex items-center justify-center rounded p-0.5 hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
            title={`${sidebarCollapsed ? t.expandSidebar : t.collapseSidebar} (⌘B)`}
            aria-label={sidebarCollapsed ? t.expandSidebar : t.collapseSidebar}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-3.5 h-3.5" />
            ) : (
              <PanelLeftClose className="w-3.5 h-3.5" />
            )}
          </button>
          <span
            className="font-mono text-slate-400 truncate max-w-[380px] select-text"
            title={snapshot?.library_path}
          >
            {snapshot?.library_path ?? "..."}
          </span>
          {snapshot && (
            <span className="hidden md:inline text-slate-500 font-mono">
              {snapshot.projects.length} {t.navProjects} · {snapshot.skills.length}{" "}
              {t.navSkills} ·{" "}
              {snapshot.global_instructions.length +
                snapshot.repo_instructions.length +
                (snapshot.project_instructions?.length ?? 0)}{" "}
              {t.navInstructions} · {Object.keys(snapshot.config.repos).length}{" "}
              {t.navRepos}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {uiZoom !== 100 && (
            <>
              <button
                type="button"
                onClick={() => applyUiZoom(100, true)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-800 text-indigo-300 font-mono cursor-pointer"
                title="Reset zoom (Cmd/Ctrl+0)"
              >
                {uiZoom}%
              </button>
              <span className="text-slate-700">|</span>
            </>
          )}
          <CopilotAccountSwitcher
            accountsState={copilotAccounts}
            switching={copilotAccountSwitching}
            onSwitchGlobal={handleSwitchGlobalCopilotAccount}
            onRefresh={refreshCopilotAccounts}
            onAddAccount={handleOpenCopilotLogin}
            t={t}
          />
          <span className="text-slate-700">|</span>
          <button
            type="button"
            onClick={handleToggleKeepAwake}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-800 cursor-pointer transition ${
              keepAwakeActive
                ? "text-amber-300 bg-amber-950/50 border border-amber-500/30"
                : "text-slate-400 hover:text-slate-200"
            }`}
            title={
              keepAwakeActive ? t.keepAwakeTooltipOn : t.keepAwakeTooltipOff
            }
          >
            <Coffee className="w-3 h-3" />
            <span>{keepAwakeActive ? t.keepAwakeOn : t.keepAwakeOff}</span>
          </button>
          <span className="text-slate-700">|</span>
          <button
            type="button"
            onClick={() => guardNavigation(() => setNav("settings"))}
            className="inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-slate-800 text-slate-300 cursor-pointer"
            title={t.appearanceTitle}
          >
            <span
              className="w-2.5 h-2.5 rounded-full border border-slate-600"
              style={{ backgroundColor: activeTheme.colors.accent }}
            />
            <Palette className="w-3 h-3 text-slate-400" />
            <span>{activeTheme.name}</span>
          </button>
          <span className="text-slate-700">|</span>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-800 text-slate-300 font-mono cursor-pointer"
          >
            ⌘K
          </button>
        </div>
      </footer>

      {snapshot && (
        <AttentionInbox
          open={inboxOpen}
          onClose={() => setInboxOpen(false)}
          projects={snapshot.projects}
          sessionsByProject={sessionsByProject}
          completedNotices={completedNotices}
          onJumpToWorkspace={(key) => jumpToWorkspace(key, true)}
          onRespondPermission={handleInboxRespondPermission}
          onMarkPeerRead={handleInboxMarkPeerRead}
          onDismissCompleted={(id) =>
            setCompletedNotices((prev) => prev.filter((item) => item.id !== id))
          }
          onClearCompleted={() => setCompletedNotices([])}
          t={t}
        />
      )}

      {snapshot && (
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          snapshot={snapshot}
          currentThemeId={effectiveThemeId}
          t={t}
          onOpenWorkspace={jumpToWorkspace}
          onOpenProject={jumpToProject}
          onOpenSkill={jumpToSkill}
          onOpenMcp={jumpToMcp}
          onOpenInstruction={jumpToInstruction}
          onOpenRepos={() => guardNavigation(() => setNav("repos"))}
          onOpenAdoptWorkspace={() =>
            guardNavigation(() => {
              setOpenAdoptTrigger((n) => n + 1);
              setNav("projects");
            })
          }
          onOpenImportSkills={() =>
            guardNavigation(() => {
              setOpenSkillImportTrigger((n) => n + 1);
              setNav("skills");
            })
          }
          onOpenImportMcps={() =>
            guardNavigation(() => {
              setOpenMcpImportTrigger((n) => n + 1);
              setNav("mcps");
            })
          }
          onOpenImportInstructions={() =>
            guardNavigation(() => {
              setOpenInstImportTrigger((n) => n + 1);
              setNav("instructions");
            })
          }
          onSelectTheme={handleSelectTheme}
          copilotAccounts={copilotAccounts}
          onSwitchCopilotAccount={(login, host) => {
            void handleSwitchGlobalCopilotAccount(login, host);
          }}
        />
      )}

      {/* Custom Unsaved-Changes Confirmation Modal */}
      {pendingNavAction && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 rounded-lg bg-amber-500/15 p-2 text-amber-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-sm font-semibold text-slate-100">
                  {t.unsavedTitle}
                </h3>
                <p className="text-xs leading-relaxed text-slate-300">
                  {t.unsavedBody}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={savingBeforeLeave}
                onClick={() => setPendingNavAction(null)}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
              >
                {t.unsavedStay}
              </button>
              <button
                type="button"
                disabled={savingBeforeLeave}
                onClick={() => {
                  const next = pendingNavAction;
                  setPendingNavAction(null);
                  next();
                }}
                className="rounded-md border border-rose-500/40 bg-rose-950/60 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-900/70 cursor-pointer disabled:opacity-50"
              >
                {t.unsavedDiscard}
              </button>
              <button
                type="button"
                disabled={savingBeforeLeave}
                onClick={async () => {
                  const next = pendingNavAction;
                  setSavingBeforeLeave(true);
                  try {
                    const ok = dirtyGuardRef.current
                      ? await dirtyGuardRef.current.save()
                      : true;
                    if (ok) {
                      setPendingNavAction(null);
                      next();
                    }
                  } finally {
                    setSavingBeforeLeave(false);
                  }
                }}
                className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer disabled:opacity-50"
              >
                {savingBeforeLeave ? t.loading : t.unsavedSaveAndLeave}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
