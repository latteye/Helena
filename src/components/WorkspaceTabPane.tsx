import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Columns2,
  Copy,
  FileCode,
  FileDiff,
  FolderOpen,
  History,
  Layers,
  Loader2,
  MessageSquare,
  Network,
  Paperclip,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  User,
  X,
} from "lucide-react";
import { api } from "../api";
import type { I18nStrings } from "../i18n";
import type {
  AgentRunStatus,
  AgentSessionSnapshot,
  CopilotAccountRef,
  CopilotAccountUsage,
  CopilotAccountsState,
  CopilotBinaryStatus,
  LibrarySnapshot,
  PeerObservationPayload,
  PendingPermission,
  ProjectAgentStatusBadge,
  ProjectProfile,
  PromptAttachment,
  RemoteSessionInfo,
  SessionConfigOption,
  SessionSearchHit,
  WorkspaceFileEntry,
} from "../types";
import { CodeReviewPanel } from "./CodeReviewPanel";
import { ComposerControlBar } from "./ComposerControlBar";
import {
  accountRefKey,
  accountRefsEqual,
  formatAccountHostBadge,
} from "./CopilotAccountSwitcher";
import {
  EmbeddedTerminalPanel,
  type EmbeddedTerminalOpenRequest,
} from "./EmbeddedTerminalPanel";
import { QuickModelEffortPicker } from "./QuickModelEffortPicker";
import { ErrorBoundary } from "./ErrorBoundary";
import { OpenInMenu } from "./OpenInMenu";
import { SessionSearchModal } from "./SessionSearchModal";
import {
  ElapsedTimer,
  formatTokens,
  TimelineList,
} from "./workspace/MessageCards";
import { PeerCollaborationDrawer } from "./workspace/PeerCollaborationDrawer";
import { copyTextToClipboard } from "../utils/clipboard";
import {
  buildSlashSuggestions,
  parseMcpListOutput,
  tryParseDirectConfigSlash,
  type ParsedMcpServer,
  type SlashSuggestion,
} from "../utils/slashCommands";
import type { WorkspaceLayoutMode } from "../utils/workspaceTabs";

interface Props {
  snapshot: LibrarySnapshot;
  project: ProjectProfile;
  sessionKey: string;
  isActive: boolean;
  layoutMode: WorkspaceLayoutMode;
  terminalOpen: boolean;
  onLayoutModeChange: (mode: WorkspaceLayoutMode) => void;
  onTerminalOpenChange: (open: boolean) => void;
  onSelectProject: (projectId: string) => void;
  onOpenProjectConfig: (projectId: string) => void;
  sessionsByProject: Record<string, AgentSessionSnapshot>;
  badgesByProject: Record<string, ProjectAgentStatusBadge>;
  onSnapshotUpdate: (snap: AgentSessionSnapshot) => void;
  pendingResumeSessionId?: string | null;
  onConsumedPendingResume?: () => void;
  onSelectSearchHitOtherProject?: (projectId: string, sessionId: string) => void;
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

type LayoutMode = WorkspaceLayoutMode;

export function statusDotClass(status: AgentRunStatus): string {
  switch (status) {
    case "working":
      return "bg-indigo-400 animate-pulse";
    case "starting":
      return "bg-sky-400 animate-pulse";
    case "idle":
      return "bg-emerald-400";
    case "awaiting_permission":
      return "bg-amber-400 animate-pulse";
    case "error":
      return "bg-rose-400";
    case "stopped":
    default:
      return "bg-slate-500";
  }
}

function statusLabel(status: AgentRunStatus, t: I18nStrings): string {
  switch (status) {
    case "starting":
      return t.wsStatusStarting;
    case "idle":
      return t.wsStatusIdle;
    case "working":
      return t.wsStatusWorking;
    case "awaiting_permission":
      return t.wsStatusPermission;
    case "error":
      return t.wsStatusError;
    case "stopped":
    default:
      return t.wsStatusStopped;
  }
}

export function draftStorageKey(sessionKey: string) {
  return `helena.composerDraft:${sessionKey}`;
}

interface QueuedPrompt {
  text: string;
  attachments: PromptAttachment[];
}

interface PendingAttachmentItem {
  id: string;
  attachment: PromptAttachment;
  previewUrl?: string;
}

const MAX_ATTACHMENTS_PER_MSG = 6;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 256 * 1024;

function extractAtMention(
  text: string,
  cursorPos: number,
): { start: number; end: number; query: string } | null {
  const before = text.slice(0, cursorPos);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1];
  const start = cursorPos - query.length - 1;
  return { start, end: cursorPos, query };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export const WorkspaceTabPane: React.FC<Props> = ({
  snapshot,
  project,
  sessionKey,
  isActive,
  layoutMode,
  terminalOpen,
  onLayoutModeChange,
  onTerminalOpenChange,
  onSelectProject,
  onOpenProjectConfig,
  sessionsByProject,
  badgesByProject,
  onSnapshotUpdate,
  pendingResumeSessionId = null,
  onConsumedPendingResume,
  onSelectSearchHitOtherProject,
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
  const session: AgentSessionSnapshot | null =
    sessionsByProject[sessionKey] ?? null;
  const projectSessionForPeer: AgentSessionSnapshot | null =
    sessionsByProject[project.id] ?? session;

  const [copilotStatus, setCopilotStatus] =
    useState<CopilotBinaryStatus | null>(null);
  const setLayoutMode = onLayoutModeChange;
  const setTerminalOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      if (typeof next === "function") {
        onTerminalOpenChange(next(terminalOpen));
      } else {
        onTerminalOpenChange(next);
      }
    },
    [onTerminalOpenChange, terminalOpen],
  );
  const [peerDrawerOpen, setPeerDrawerOpen] = useState(false);

  const [draftState, setDraftState] = useState<{
    sessionKey: string;
    text: string;
  }>({ sessionKey, text: "" });
  const draft =
    draftState.sessionKey === sessionKey ? draftState.text : "";
  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      setDraftState((prev) => {
        const curText = prev.sessionKey === sessionKey ? prev.text : "";
        const nextText = typeof next === "function" ? next(curText) : next;
        return { sessionKey, text: nextText };
      });
    },
    [sessionKey],
  );
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<
    PendingAttachmentItem[]
  >([]);
  const [dragOverChat, setDragOverChat] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mentionQuery, setMentionQuery] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [mentionResults, setMentionResults] = useState<WorkspaceFileEntry[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    name: string;
  } | null>(null);
  const activeProjectIdRef = useRef<string | null>(project.id);
  activeProjectIdRef.current = project.id;
  const activeSessionKeyRef = useRef<string>(sessionKey);
  activeSessionKeyRef.current = sessionKey;
  const drainingQueueRef = useRef(false);
  const sendingRef = useRef(false);
  // Guard against macOS WKWebView firing compositionend right before keydown(Enter) when committing IME input
  const imeComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const [promptHistory, setPromptHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  const [actionBusy, setActionBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Slash command popup state
  const [slashIndex, setSlashIndex] = useState(0);

  // Remote session history popover
  const [historyOpen, setHistoryOpen] = useState(false);
  const [remoteSessions, setRemoteSessions] = useState<RemoteSessionInfo[]>([]);
  const [loadingRemoteSessions, setLoadingRemoteSessions] = useState(false);
  const coldProbedProjectRef = useRef<string | null>(null);

  // Resizable Split Pane width (%)
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const rightColumnRef = useRef<HTMLDivElement | null>(null);
  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem("helena.workspace.splitPct"));
      if (Number.isFinite(raw) && raw >= 28 && raw <= 72) return raw;
    } catch {
      // ignore
    }
    return 46;
  });
  const [chatTermSplitPct, setChatTermSplitPct] = useState<number>(() => {
    try {
      const raw = Number(
        localStorage.getItem("helena.workspace.chatTermSplitPct"),
      );
      if (Number.isFinite(raw) && raw >= 28 && raw <= 72) return raw;
    } catch {
      // ignore
    }
    return 50;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);

  // Embedded terminal panel state & resizable height (%) when stacked under Code Review
  const [terminalOpenRequest, setTerminalOpenRequest] =
    useState<EmbeddedTerminalOpenRequest | null>(null);
  const [terminalHeightPct, setTerminalHeightPct] = useState<number>(() => {
    try {
      const raw = Number(
        localStorage.getItem("helena.workspace.terminalHeightPct"),
      );
      if (Number.isFinite(raw) && raw >= 20 && raw <= 70) return raw;
    } catch {
      // ignore
    }
    return 38;
  });
  const [draggingTermHeight, setDraggingTermHeight] = useState(false);

  // Resizable composer input height (px); null = auto-grow with content
  const [composerHeight, setComposerHeight] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem("helena.workspace.composerHeight");
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 44 && parsed <= 560) {
          return parsed;
        }
      }
    } catch {
      // ignore
    }
    return null;
  });
  const [draggingComposer, setDraggingComposer] = useState(false);

  // Default/cached ACP config options so Model & Thinking Effort are selectable before first message
  const [defaultConfigOptions, setDefaultConfigOptions] = useState<
    SessionConfigOption[]
  >([]);
  const [loadingDefaultConfig, setLoadingDefaultConfig] = useState(false);
  const [pendingConfigByProject, setPendingConfigByProject] = useState<
    Record<string, Record<string, string>>
  >({});
  const pendingConfigRef = useRef<Record<string, Record<string, string>>>({});
  pendingConfigRef.current = pendingConfigByProject;

  // GitHub Copilot monthly account quota (separate from current session context)
  const [accountUsage, setAccountUsage] = useState<CopilotAccountUsage | null>(
    null,
  );
  const [accountUsageLoading, setAccountUsageLoading] = useState(false);
  const [accountUsageError, setAccountUsageError] = useState<string | null>(
    null,
  );

  // Live Review changed-file badge & auto-refresh after agent turn
  const [reviewChangedCount, setReviewChangedCount] = useState<number | null>(
    null,
  );
  const [reviewRefreshTick, setReviewRefreshTick] = useState(0);
  const prevRunStatusRef = useRef<AgentRunStatus | null>(null);

  // Quick-action copy path feedback
  const [pathCopied, setPathCopied] = useState(false);

  // Peer collaboration drawer state
  const [peerTargetId, setPeerTargetId] = useState<string>("");
  const [peerMsgText, setPeerMsgText] = useState("");
  const [peerMode, setPeerMode] = useState<"ask" | "delegate" | "review">("ask");
  const [peerIncludeContext, setPeerIncludeContext] = useState(false);
  const [peerDeliverToAgent, setPeerDeliverToAgent] = useState(true);
  const peerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [peerWaitReply, setPeerWaitReply] = useState(false);
  const [peerBusy, setPeerBusy] = useState(false);
  const [peerObservation, setPeerObservation] =
    useState<PeerObservationPayload | null>(null);
  const [peerObserveLoading, setPeerObserveLoading] = useState<string | null>(
    null,
  );

  // Smart auto-scroll lock
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [autoScrollLocked, setAutoScrollLocked] = useState(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Check copilot CLI availability once
  useEffect(() => {
    api
      .checkCopilotStatus()
      .then(setCopilotStatus)
      .catch(() =>
        setCopilotStatus({ found: false, binary_path: null, version: null }),
      );
  }, []);

  // Load session snapshot when sessionKey changes
  useEffect(() => {
    let cancelled = false;
    api
      .agentGetSession(sessionKey)
      .then((snap) => {
        if (!cancelled) onSnapshotUpdate(snap);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionKey, onSnapshotUpdate]);

  // Restore unsent draft per tab sessionKey
  useEffect(() => {
    drainingQueueRef.current = false;
    sendingRef.current = false;
    let stored = "";
    try {
      stored = localStorage.getItem(draftStorageKey(sessionKey)) ?? "";
    } catch {
      stored = "";
    }
    setDraftState({ sessionKey, text: stored });
    setQueuedPrompts([]);
    setPendingAttachments([]);
    setMentionQuery(null);
    setMentionResults([]);
    setMentionIndex(0);
    setDragOverChat(false);
    dragDepthRef.current = 0;
    setLightboxImage(null);
    setHistoryIdx(-1);
    setErrorBanner(null);
    setHistoryOpen(false);
    setRemoteSessions([]);
    coldProbedProjectRef.current = null;
    setPeerObservation(null);
    setMcpServers([]);
    setMcpRawOutput("");
    mcpAutoFetchedSessionRef.current = null;
    setSlashDismissed(false);
    setInSessionSearchOpen(false);
    setInSessionQuery("");
    setInSessionMatchIdx(0);
  }, [sessionKey]);

  // Refresh changed-file count across project review repos
  const refreshReviewBadge = useCallback(async (projectId: string) => {
    try {
      const repos = await api.listProjectReviewRepos(projectId);
      if (activeProjectIdRef.current !== projectId) return;
      if (repos.length === 0) {
        setReviewChangedCount(0);
        return;
      }
      const counts = await Promise.all(
        repos.slice(0, 6).map(async (r) => {
          try {
            const diff = await api.getReviewDiffSummary(
              r.path,
              "working_tree",
              r.default_base_ref || null,
            );
            return diff.files.length;
          } catch {
            return 0;
          }
        }),
      );
      if (activeProjectIdRef.current !== projectId) return;
      setReviewChangedCount(counts.reduce((a, b) => a + b, 0));
    } catch {
      if (activeProjectIdRef.current === projectId) {
        setReviewChangedCount(null);
      }
    }
  }, []);

  useEffect(() => {
    if (!project) {
      setReviewChangedCount(null);
      return;
    }
    refreshReviewBadge(project.id);
  }, [project?.id, refreshReviewBadge]);

  const expectedAccount: CopilotAccountRef | null = useMemo(() => {
    if (project?.copilot_account) return project.copilot_account;
    return copilotAccounts?.active ?? null;
  }, [project?.copilot_account, copilotAccounts?.active]);

  const effectiveAccountKey = useMemo(() => {
    const refPart = expectedAccount ? accountRefKey(expectedAccount) : "none";
    return `${sessionKey}:${refPart}:v${copilotAccountVersion}`;
  }, [sessionKey, expectedAccount, copilotAccountVersion]);

  const refreshAccountUsage = useCallback(async () => {
    setAccountUsageLoading(true);
    setAccountUsageError(null);
    try {
      const data = await api.agentGetAccountUsage(sessionKey);
      setAccountUsage(data);
    } catch (err) {
      setAccountUsageError(String(err));
    } finally {
      setAccountUsageLoading(false);
    }
  }, [sessionKey]);

  // Load GitHub Copilot monthly account quota whenever project or active account changes
  useEffect(() => {
    setAccountUsage(null);
    setDefaultConfigOptions([]);
    void refreshAccountUsage();
  }, [effectiveAccountKey, refreshAccountUsage]);

  // Keep defaultConfigOptions populated so Model/Effort can be selected before sending any message
  useEffect(() => {
    if (session?.config_options && session.config_options.length > 0) {
      setDefaultConfigOptions(session.config_options);
      return;
    }
    if (copilotStatus?.found === false) return;
    if (defaultConfigOptions.length > 0) return;
    let cancelled = false;
    setLoadingDefaultConfig(true);
    api
      .agentGetConfigOptions(sessionKey)
      .then((opts) => {
        if (!cancelled && opts.length > 0) {
          setDefaultConfigOptions(opts);
        }
      })
      .catch(() => {
        // Non-fatal: will populate when session starts
      })
      .finally(() => {
        if (!cancelled) setLoadingDefaultConfig(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    sessionKey,
    copilotStatus?.found,
    session?.config_options,
    defaultConfigOptions.length,
    effectiveAccountKey,
  ]);

  // Auto-refresh Code Review badge + diff panel + Copilot account quota when Agent finishes a turn
  useEffect(() => {
    const cur = session?.status ?? "stopped";
    const prev = prevRunStatusRef.current;
    prevRunStatusRef.current = cur;
    if (
      (prev === "working" || prev === "awaiting_permission") &&
      (cur === "idle" || cur === "stopped")
    ) {
      refreshReviewBadge(project.id);
      setReviewRefreshTick((n) => n + 1);
      void refreshAccountUsage();
    }
  }, [project, session?.status, refreshReviewBadge, refreshAccountUsage]);

  // Cold-probe recent ACP sessions once when opening a stopped tab with empty timeline
  useEffect(() => {
    if (
      !project.workspace_path ||
      copilotStatus?.found === false ||
      !session ||
      session.status !== "stopped" ||
      session.timeline.length > 0
    ) {
      return;
    }
    if (coldProbedProjectRef.current === sessionKey) return;
    coldProbedProjectRef.current = sessionKey;
    let cancelled = false;
    setLoadingRemoteSessions(true);
    api
      .agentListRemoteSessions(sessionKey)
      .then((list) => {
        if (!cancelled) setRemoteSessions(list);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingRemoteSessions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    sessionKey,
    project.workspace_path,
    copilotStatus?.found,
    session?.status,
    session?.timeline.length,
  ]);

  // Drag-resize vertical split pane handler (works for Chat|Review and Chat|Terminal)
  const handleSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const container = splitContainerRef.current;
      if (!container) return;
      const isChatTermMode = layoutMode === "chat";
      setDraggingSplit(true);
      const onMove = (ev: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        const clamped = Math.max(28, Math.min(72, Math.round(pct * 10) / 10));
        if (isChatTermMode) {
          setChatTermSplitPct(clamped);
        } else {
          setSplitPct(clamped);
        }
      };
      const onUp = () => {
        setDraggingSplit(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (isChatTermMode) {
          setChatTermSplitPct((latest) => {
            try {
              localStorage.setItem(
                "helena.workspace.chatTermSplitPct",
                String(latest),
              );
            } catch {
              // ignore
            }
            return latest;
          });
        } else {
          setSplitPct((latest) => {
            try {
              localStorage.setItem("helena.workspace.splitPct", String(latest));
            } catch {
              // ignore
            }
            return latest;
          });
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [layoutMode],
  );

  const handleResetSplit = useCallback(() => {
    if (layoutMode === "chat") {
      setChatTermSplitPct(50);
      try {
        localStorage.setItem("helena.workspace.chatTermSplitPct", "50");
      } catch {
        // ignore
      }
    } else {
      setSplitPct(46);
      try {
        localStorage.setItem("helena.workspace.splitPct", "46");
      } catch {
        // ignore
      }
    }
  }, [layoutMode]);

  // Drag-resize horizontal divider between Code Review (top) and Embedded Terminal (bottom)
  const handleTermHeightPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const col = rightColumnRef.current;
      if (!col) return;
      setDraggingTermHeight(true);
      const onMove = (ev: PointerEvent) => {
        const rect = col.getBoundingClientRect();
        if (rect.height <= 0) return;
        const pct = ((rect.bottom - ev.clientY) / rect.height) * 100;
        const clamped = Math.max(20, Math.min(70, Math.round(pct * 10) / 10));
        setTerminalHeightPct(clamped);
      };
      const onUp = () => {
        setDraggingTermHeight(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setTerminalHeightPct((latest) => {
          try {
            localStorage.setItem(
              "helena.workspace.terminalHeightPct",
              String(latest),
            );
          } catch {
            // ignore
          }
          return latest;
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [],
  );

  const handleResetTermHeight = useCallback(() => {
    setTerminalHeightPct(38);
    try {
      localStorage.setItem("helena.workspace.terminalHeightPct", "38");
    } catch {
      // ignore
    }
  }, []);

  // Drag-resize composer textarea height (drag upward to grow)
  const handleComposerResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startY = e.clientY;
      const startHeight =
        textareaRef.current?.getBoundingClientRect().height ??
        composerHeight ??
        56;
      const maxH = Math.min(560, Math.max(200, Math.round(window.innerHeight * 0.6)));
      setDraggingComposer(true);
      const onMove = (ev: PointerEvent) => {
        const deltaY = startY - ev.clientY;
        const next = Math.max(44, Math.min(maxH, Math.round(startHeight + deltaY)));
        setComposerHeight(next);
      };
      const onUp = () => {
        setDraggingComposer(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setComposerHeight((latest) => {
          if (latest !== null) {
            try {
              localStorage.setItem(
                "helena.workspace.composerHeight",
                String(latest),
              );
            } catch {
              // ignore
            }
          }
          return latest;
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [composerHeight],
  );

  const handleResetComposerHeight = useCallback(() => {
    setComposerHeight(null);
    try {
      localStorage.removeItem("helena.workspace.composerHeight");
    } catch {
      // ignore
    }
  }, []);

  // Persist draft on edit (only after draft belongs to current tab sessionKey)
  useEffect(() => {
    if (draftState.sessionKey !== sessionKey) return;
    try {
      if (draftState.text) {
        localStorage.setItem(draftStorageKey(sessionKey), draftState.text);
      } else {
        localStorage.removeItem(draftStorageKey(sessionKey));
      }
    } catch {
      // ignore
    }
  }, [sessionKey, draftState]);

  // Auto-dispatch queued follow-up prompts one-at-a-time when agent returns to idle
  useEffect(() => {
    if (!session) return;
    if (session.status !== "idle") {
      drainingQueueRef.current = false;
      return;
    }
    if (queuedPrompts.length === 0 || drainingQueueRef.current) return;
    drainingQueueRef.current = true;
    const targetSessionKey = sessionKey;
    const [next, ...rest] = queuedPrompts;
    setQueuedPrompts(rest);
    api
      .agentSendPrompt(targetSessionKey, next.text, next.attachments)
      .then((snap) => {
        onSnapshotUpdate(snap);
      })
      .catch((err) => {
        if (activeSessionKeyRef.current === targetSessionKey) {
          setErrorBanner(String(err));
        }
      })
      .finally(() => {
        drainingQueueRef.current = false;
      });
  }, [sessionKey, session?.status, queuedPrompts, onSnapshotUpdate]);

  // Smart auto-scroll when timeline updates
  useEffect(() => {
    if (!autoScrollLocked || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [
    session?.timeline,
    session?.pending_permissions,
    autoScrollLocked,
    sessionKey,
  ]);

  const handleTimelineScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScrollLocked(distFromBottom < 64);
  };

  const scrollToBottom = () => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    setAutoScrollLocked(true);
  };

  // Auto-resize composer textarea cleanly when in auto-height mode; respect manual height otherwise
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (composerHeight !== null) {
      el.style.height = `${composerHeight}px`;
      el.style.overflowY = "auto";
      return;
    }
    el.style.height = "auto";
    const maxAutoHeight = 220;
    const nextHeight = Math.min(el.scrollHeight, maxAutoHeight);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxAutoHeight ? "auto" : "hidden";
  }, [draft, composerHeight, layoutMode, splitPct]);

  const otherProjects = useMemo(
    () => snapshot.projects.filter((p) => p.id !== project?.id),
    [snapshot.projects, project?.id],
  );

  useEffect(() => {
    if (otherProjects.length === 0) {
      setPeerTargetId("");
    } else if (!otherProjects.some((p) => p.id === peerTargetId)) {
      setPeerTargetId(otherProjects[0].id);
    }
  }, [otherProjects, peerTargetId]);

  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [mcpServers, setMcpServers] = useState<ParsedMcpServer[]>([]);
  const [mcpRawOutput, setMcpRawOutput] = useState("");
  const [mcpLoading, setMcpLoading] = useState(false);
  const mcpAutoFetchedSessionRef = useRef<string | null>(null);

  // Stage 3: In-session search & cross-session history search
  const [inSessionSearchOpen, setInSessionSearchOpen] = useState(false);
  const [inSessionQuery, setInSessionQuery] = useState("");
  const [inSessionMatchIdx, setInSessionMatchIdx] = useState(0);
  const inSessionInputRef = useRef<HTMLInputElement | null>(null);
  const [historySearchOpen, setHistorySearchOpen] = useState(false);

  const inSessionMatchIds = useMemo(() => {
    const q = inSessionQuery.trim().toLowerCase();
    if (!q || !session) return [];
    const ids: string[] = [];
    for (const item of session.timeline) {
      let matched = false;
      if (item.kind === "user" || item.kind === "system") {
        matched = item.text.toLowerCase().includes(q);
      } else if (item.kind === "peer_notice") {
        matched =
          item.summary.toLowerCase().includes(q) ||
          item.content.toLowerCase().includes(q) ||
          item.peer_project_name.toLowerCase().includes(q);
      } else if (item.kind === "assistant") {
        matched =
          item.text.toLowerCase().includes(q) ||
          item.thought.toLowerCase().includes(q) ||
          item.tool_calls.some(
            (tc) =>
              tc.title.toLowerCase().includes(q) ||
              tc.input_preview.toLowerCase().includes(q) ||
              tc.output_preview.toLowerCase().includes(q),
          );
      }
      if (matched) ids.push(item.id);
    }
    return ids;
  }, [inSessionQuery, session]);

  const inSessionMatchSet = useMemo(
    () => new Set(inSessionMatchIds),
    [inSessionMatchIds],
  );

  const activeInSessionMatchId =
    inSessionMatchIds.length > 0
      ? inSessionMatchIds[
          ((inSessionMatchIdx % inSessionMatchIds.length) +
            inSessionMatchIds.length) %
            inSessionMatchIds.length
        ]
      : null;

  useEffect(() => {
    setInSessionMatchIdx(0);
  }, [inSessionQuery]);

  useEffect(() => {
    if (!inSessionSearchOpen || !activeInSessionMatchId || !scrollRef.current) {
      return;
    }
    const target = scrollRef.current.querySelector(
      `[data-timeline-id="${CSS.escape(activeInSessionMatchId)}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [inSessionSearchOpen, activeInSessionMatchId, inSessionMatchIdx]);

  // Global keyboard shortcuts inside active Workspace tab: Cmd/Ctrl+F (in-session), Cmd/Ctrl+Shift+F (cross-session history)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (e.key.toLowerCase() !== "f") return;
      if (e.shiftKey) {
        e.preventDefault();
        setHistorySearchOpen(true);
      } else if (layoutMode !== "review") {
        e.preventDefault();
        setInSessionSearchOpen(true);
        window.setTimeout(() => {
          inSessionInputRef.current?.focus();
          inSessionInputRef.current?.select();
        }, 20);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, layoutMode]);

  const runSilentSlashCommand = useCallback(
    async (command: string): Promise<string> => {
      return api.agentRunSlashCommand(sessionKey, command);
    },
    [sessionKey],
  );

  const refreshMcpServers = useCallback(async () => {
    const targetKey = sessionKey;
    setMcpLoading(true);
    try {
      const out = await api.agentRunSlashCommand(targetKey, "/mcp list");
      if (activeSessionKeyRef.current !== targetKey) return;
      setMcpRawOutput(out);
      setMcpServers(parseMcpListOutput(out));
    } finally {
      if (activeSessionKeyRef.current === targetKey) {
        setMcpLoading(false);
      }
    }
  }, [sessionKey]);

  // Silently prime the MCP server list once per live ACP session when it first becomes idle
  useEffect(() => {
    if (
      !session ||
      session.status !== "idle" ||
      !session.session_id
    ) {
      return;
    }
    const key = `${sessionKey}:${session.session_id}`;
    if (mcpAutoFetchedSessionRef.current === key) return;
    mcpAutoFetchedSessionRef.current = key;
    refreshMcpServers().catch(() => {
      // Non-fatal: user can still manually refresh inside the MCP popover
    });
  }, [sessionKey, session?.status, session?.session_id, refreshMcpServers]);

  const effectiveConfigOptions = useMemo(() => {
    const isSessionLive =
      session?.status === "idle" ||
      session?.status === "working" ||
      session?.status === "awaiting_permission";
    if (isSessionLive && session?.config_options && session.config_options.length > 0) {
      return session.config_options;
    }
    const base =
      session?.config_options && session.config_options.length > 0
        ? session.config_options
        : defaultConfigOptions;
    const overrides = pendingConfigByProject[sessionKey];
    if (!overrides || Object.keys(overrides).length === 0) {
      return base;
    }
    return base.map((opt) =>
      overrides[opt.id] ? { ...opt, current_value: overrides[opt.id] } : opt,
    );
  }, [session?.status, session?.config_options, defaultConfigOptions, sessionKey, pendingConfigByProject]);

  const applyPendingConfigOverrides = useCallback(
    async (
      projectId: string,
      startedSnap: AgentSessionSnapshot,
    ): Promise<AgentSessionSnapshot> => {
      const overrides = pendingConfigRef.current[projectId];
      if (!overrides || Object.keys(overrides).length === 0) {
        return startedSnap;
      }
      // Clear pending map immediately so duplicate starts don't replay stale overrides
      setPendingConfigByProject((prev) => {
        const next = { ...prev };
        delete next[projectId];
        return next;
      });

      const orderPriority = (id: string) =>
        id === "model" ? 0 : id === "reasoning_effort" ? 1 : 2;
      const entries = Object.entries(overrides).sort(
        ([a], [b]) => orderPriority(a) - orderPriority(b),
      );

      let latestSnap = startedSnap;
      for (const [configId, value] of entries) {
        const current = latestSnap.config_options.find((o) => o.id === configId);
        if (current && current.current_value === value) continue;
        try {
          latestSnap = await api.agentSetConfigOption(projectId, configId, value);
          onSnapshotUpdate(latestSnap);
        } catch {
          // E.g. chosen reasoning_effort not supported by selected model; skip cleanly
        }
      }
      return latestSnap;
    },
    [onSnapshotUpdate],
  );

  const slashSuggestions = useMemo(() => {
    if (slashDismissed || !project) return [];
    return buildSlashSuggestions({
      draft,
      availableCommands: session?.available_commands ?? [],
      configOptions: effectiveConfigOptions,
      projectSkillIds: project.skills,
      librarySkills: snapshot.skills,
      mcpServers,
    });
  }, [
    slashDismissed,
    project,
    draft,
    session?.available_commands,
    effectiveConfigOptions,
    snapshot.skills,
    mcpServers,
  ]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashSuggestions.length, draft]);

  useEffect(() => {
    const el = slashItemRefs.current[slashIndex];
    if (el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [slashIndex]);

  const handleStartSession = async (resumeSessionId?: string | null) => {
    setActionBusy(true);
    setErrorBanner(null);
    setHistoryOpen(false);
    try {
      const snap = await api.agentStartSession(sessionKey, resumeSessionId);
      onSnapshotUpdate(snap);
      await applyPendingConfigOverrides(sessionKey, snap);
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      setActionBusy(false);
    }
  };

  // Auto-resume a session selected from cross-project history search after switching project
  useEffect(() => {
    if (!isActive || !pendingResumeSessionId) return;
    onConsumedPendingResume?.();
    void handleStartSession(pendingResumeSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, pendingResumeSessionId]);

  const handleSelectSearchHit = useCallback(
    (hit: SessionSearchHit) => {
      if (!hit.project_id) return;
      if (hit.project_id === project.id) {
        void handleStartSession(hit.session_id);
      } else if (onSelectSearchHitOtherProject) {
        onSelectSearchHitOtherProject(hit.project_id, hit.session_id);
      } else {
        onSelectProject(hit.project_id);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project.id, onSelectProject, onSelectSearchHitOtherProject],
  );

  const handleStopSession = async () => {
    setActionBusy(true);
    setErrorBanner(null);
    try {
      const snap = await api.agentStopSession(sessionKey);
      onSnapshotUpdate(snap);
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleReconnectAccount = async () => {
    const resumeId = session?.session_id ?? session?.last_session_id ?? null;
    setActionBusy(true);
    setErrorBanner(null);
    try {
      const stopped = await api.agentStopSession(sessionKey);
      onSnapshotUpdate(stopped);
      let started: AgentSessionSnapshot;
      if (resumeId) {
        try {
          started = await api.agentStartSession(sessionKey, resumeId);
        } catch {
          started = await api.agentStartSession(sessionKey, null);
        }
      } else {
        started = await api.agentStartSession(sessionKey, null);
      }
      onSnapshotUpdate(started);
      void refreshAccountUsage();
    } catch (err) {
      setErrorBanner(String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleClearCachedPreview = async () => {
    setErrorBanner(null);
    try {
      const snap = await api.agentClearSessionCache(sessionKey);
      onSnapshotUpdate(snap);
    } catch (err) {
      setErrorBanner(String(err));
    }
  };

  const handleOpenFolder = async () => {
    if (!project?.workspace_path) return;
    try {
      await api.openInFileManager(project.workspace_path);
    } catch (err) {
      setErrorBanner(String(err));
    }
  };

  const handleOpenEmbeddedTerminal = useCallback(
    (targetPath?: string) => {
      const resolved = targetPath?.trim() || project?.workspace_path?.trim();
      if (!resolved) return;
      setTerminalOpen(true);
      if (targetPath?.trim()) {
        setTerminalOpenRequest({ path: resolved, seq: Date.now() });
      }
    },
    [project?.workspace_path],
  );

  const handleToggleEmbeddedTerminal = useCallback(() => {
    if (!project?.workspace_path) return;
    setTerminalOpen((open) => !open);
  }, [project?.workspace_path]);

  const handleOpenExternalTerminal = useCallback(async (targetPath: string) => {
    if (!targetPath.trim()) return;
    try {
      await api.openInTerminal(targetPath);
    } catch (err) {
      setErrorBanner(String(err));
    }
  }, []);

  const handleCopyWorkspacePath = () => {
    if (!project?.workspace_path) return;
    void copyTextToClipboard(project.workspace_path).then((ok) => {
      if (!ok) return;
      setPathCopied(true);
      setTimeout(() => setPathCopied(false), 1500);
    });
  };

  const handleOpenSessionHistory = async () => {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    setLoadingRemoteSessions(true);
    try {
      const list = await api.agentListRemoteSessions(sessionKey);
      setRemoteSessions(list);
    } catch (err) {
      setErrorBanner(String(err));
      setRemoteSessions([]);
    } finally {
      setLoadingRemoteSessions(false);
    }
  };

  const handleConfigChange = async (configId: string, value: string) => {
    setErrorBanner(null);
    const isSessionLive =
      session?.status === "idle" ||
      session?.status === "working" ||
      session?.status === "awaiting_permission";
    if (!isSessionLive) {
      setPendingConfigByProject((prev) => ({
        ...prev,
        [sessionKey]: {
          ...(prev[sessionKey] ?? {}),
          [configId]: value,
        },
      }));
      return;
    }
    try {
      const snap = await api.agentSetConfigOption(sessionKey, configId, value);
      onSnapshotUpdate(snap);
    } catch (err) {
      setErrorBanner(String(err));
    }
  };

  // Debounced workspace file search for @file mentions
  useEffect(() => {
    if (!mentionQuery || !project?.id || !project.workspace_path) {
      setMentionResults([]);
      setMentionLoading(false);
      return;
    }
    let cancelled = false;
    setMentionLoading(true);
    const timer = window.setTimeout(() => {
      api
        .workspaceListFiles(project.id, mentionQuery.query, 40)
        .then((files) => {
          if (!cancelled) {
            setMentionResults(files);
            setMentionIndex(0);
          }
        })
        .catch(() => {
          if (!cancelled) setMentionResults([]);
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false);
        });
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionQuery?.query, project?.id, project?.workspace_path]);

  // Keep highlighted @file mention item scrolled into view
  useEffect(() => {
    if (!mentionQuery || mentionResults.length === 0) return;
    mentionItemRefs.current[mentionIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [mentionIndex, mentionResults.length, mentionQuery]);

  // Close image lightbox on Escape
  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxImage(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxImage]);

  const attachBrowserFiles = useCallback(
    async (fileList: File[]) => {
      if (fileList.length === 0) return;
      const added: PendingAttachmentItem[] = [];
      let skippedTooLarge = false;
      let hitLimit = false;
      let remaining = MAX_ATTACHMENTS_PER_MSG - pendingAttachments.length;

      for (const file of fileList) {
        if (remaining <= 0) {
          hitLimit = true;
          break;
        }
        const isImage =
          file.type.startsWith("image/") ||
          /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name);
        if (isImage) {
          if (file.size > MAX_IMAGE_BYTES) {
            skippedTooLarge = true;
            continue;
          }
          try {
            const dataUrl = await readFileAsDataUrl(file);
            const comma = dataUrl.indexOf(",");
            if (comma === -1) continue;
            const base64 = dataUrl.slice(comma + 1);
            const mime = file.type || "image/png";
            const ext = mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
            const name = file.name || `screenshot-${Date.now()}.${ext}`;
            added.push({
              id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              attachment: {
                kind: "image",
                name,
                mime_type: mime,
                data_base64: base64,
              },
              previewUrl: dataUrl,
            });
            remaining -= 1;
          } catch {
            // ignore unreadable image
          }
        } else {
          if (file.size > MAX_TEXT_FILE_BYTES) {
            skippedTooLarge = true;
            continue;
          }
          try {
            const content = await file.text();
            if (content.includes("\0")) {
              skippedTooLarge = true;
              continue;
            }
            const name = file.name || "attachment.txt";
            added.push({
              id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              attachment: {
                kind: "file",
                name,
                relative_path: name,
                content,
              },
            });
            remaining -= 1;
          } catch {
            // ignore unreadable file
          }
        }
      }

      if (added.length > 0) {
        setPendingAttachments((prev) =>
          [...prev, ...added].slice(0, MAX_ATTACHMENTS_PER_MSG),
        );
      }
      if (hitLimit) {
        setErrorBanner(t.attachMaxCount);
      } else if (skippedTooLarge) {
        setErrorBanner(t.attachTooLarge);
      }
    },
    [pendingAttachments.length, t.attachMaxCount, t.attachTooLarge],
  );

  const applyMentionSuggestion = useCallback(
    (entry: WorkspaceFileEntry) => {
      if (!mentionQuery) return;
      const before = draft.slice(0, mentionQuery.start);
      const after = draft.slice(mentionQuery.end);
      const inserted = `@${entry.relative_path} `;
      const nextText = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;
      setDraft(nextText);
      setMentionQuery(null);
      setMentionResults([]);
      setPendingAttachments((prev) => {
        if (
          prev.some(
            (p) =>
              p.attachment.kind === "file" &&
              p.attachment.relative_path === entry.relative_path,
          )
        ) {
          return prev;
        }
        if (prev.length >= MAX_ATTACHMENTS_PER_MSG) {
          setErrorBanner(t.attachMaxCount);
          return prev;
        }
        return [
          ...prev,
          {
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            attachment: {
              kind: "file",
              name: entry.name,
              relative_path: entry.relative_path,
            },
          },
        ];
      });
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [draft, mentionQuery, setDraft, t.attachMaxCount],
  );

  const handleComposerPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const files: File[] = [];
      for (const item of items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length === 0 && e.clipboardData?.files?.length) {
        files.push(...Array.from(e.clipboardData.files));
      }
      if (files.length > 0) {
        e.preventDefault();
        void attachBrowserFiles(files);
      }
    },
    [attachBrowserFiles],
  );

  const handleChatDragEnter = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragOverChat(true);
    },
    [],
  );

  const handleChatDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    [],
  );

  const handleChatDragLeave = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDragOverChat(false);
      }
    },
    [],
  );

  const handleChatDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragOverChat(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        void attachBrowserFiles(files);
      }
    },
    [attachBrowserFiles],
  );

  const sendPrompt = useCallback(
    async (textOverride?: string, forceQueue?: boolean) => {
      const targetSessionKey = sessionKey;
      const text = (textOverride ?? draft).trim();
      const attachmentsToSend: PromptAttachment[] = textOverride
        ? []
        : pendingAttachments.map((item) => item.attachment);
      const prevPending = pendingAttachments;
      if (!text && attachmentsToSend.length === 0) return;

      // Record in prompt history
      if (text) {
        setPromptHistory((prev) =>
          prev[prev.length - 1] === text ? prev : [...prev.slice(-30), text],
        );
      }
      setHistoryIdx(-1);

      if (!textOverride) {
        setDraft("");
        setPendingAttachments([]);
        setMentionQuery(null);
      }
      setErrorBanner(null);
      setAutoScrollLocked(true);

      const isStarting = session?.status === "starting";
      const isWorking =
        session?.status === "working" ||
        session?.status === "awaiting_permission";

      if (
        isStarting ||
        sendingRef.current ||
        (isWorking && (forceQueue || !session?.steering_supported))
      ) {
        setQueuedPrompts((prev) => [
          ...prev,
          { text, attachments: attachmentsToSend },
        ]);
        return;
      }

      sendingRef.current = true;
      try {
        let activeConfigOptions = session?.config_options ?? [];
        // Auto-start session seamlessly if stopped (auto-resume cached session if present)
        if (!session || session.status === "stopped" || session.status === "error") {
          setActionBusy(true);
          try {
            const preferredResume =
              session?.is_cached_preview && session.last_session_id
                ? session.last_session_id
                : null;
            let started: AgentSessionSnapshot;
            if (preferredResume) {
              try {
                started = await api.agentStartSession(
                  targetSessionKey,
                  preferredResume,
                );
              } catch {
                started = await api.agentStartSession(targetSessionKey, null);
              }
            } else {
              started = await api.agentStartSession(targetSessionKey, null);
            }
            onSnapshotUpdate(started);
            const configured = await applyPendingConfigOverrides(
              targetSessionKey,
              started,
            );
            activeConfigOptions = configured.config_options;
          } catch (err) {
            if (activeSessionKeyRef.current === targetSessionKey) {
              setErrorBanner(String(err));
              if (!textOverride) {
                setDraft(text);
                setPendingAttachments(prevPending);
              }
            }
            return;
          } finally {
            if (activeSessionKeyRef.current === targetSessionKey) {
              setActionBusy(false);
            }
          }
        }

        // Intercept direct config slash commands (e.g. /model <x>, /effort <x>, /mode <x>)
        if (attachmentsToSend.length === 0) {
          const directCfg = tryParseDirectConfigSlash(text, activeConfigOptions);
          if (directCfg) {
            const snap = await api.agentSetConfigOption(
              targetSessionKey,
              directCfg.configId,
              directCfg.value,
            );
            onSnapshotUpdate(snap);
            return;
          }
        }

        const snap = await api.agentSendPrompt(
          targetSessionKey,
          text,
          attachmentsToSend,
        );
        onSnapshotUpdate(snap);
      } catch (err) {
        if (activeSessionKeyRef.current === targetSessionKey) {
          setErrorBanner(String(err));
        }
      } finally {
        sendingRef.current = false;
      }
    },
    [
      sessionKey,
      draft,
      pendingAttachments,
      session,
      onSnapshotUpdate,
      setDraft,
      applyPendingConfigOverrides,
    ],
  );

  const handleCancelTurn = async () => {
    try {
      const snap = await api.agentCancelTurn(sessionKey);
      onSnapshotUpdate(snap);
    } catch (err) {
      setErrorBanner(String(err));
    }
  };

  const handlePermissionDecision = async (
    perm: PendingPermission,
    optionId: string | null,
  ) => {
    try {
      const snap = await api.agentRespondPermission(
        sessionKey,
        perm.request_id,
        optionId,
      );
      onSnapshotUpdate(snap);
    } catch (err) {
      setErrorBanner(String(err));
    }
  };

  const applySlashSuggestion = (
    item: SlashSuggestion,
    mode: "complete" | "execute",
  ) => {
    setSlashDismissed(false);
    if (mode === "execute" && item.immediateAction) {
      if (item.immediateAction.type === "set_config") {
        setDraft("");
        void handleConfigChange(
          item.immediateAction.configId,
          item.immediateAction.value,
        );
        textareaRef.current?.focus();
        return;
      }
      if (item.immediateAction.type === "send_prompt") {
        setDraft("");
        void sendPrompt(item.immediateAction.text);
        textareaRef.current?.focus();
        return;
      }
    }
    setDraft(item.applyText);
    textareaRef.current?.focus();
  };

  const handleComposerKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    const isImeActive =
      e.nativeEvent.isComposing ||
      imeComposingRef.current ||
      e.keyCode === 229 ||
      e.nativeEvent.keyCode === 229;
    const isPostCompositionEnter =
      e.key === "Enter" &&
      !isImeActive &&
      performance.now() - lastCompositionEndAtRef.current < 100;

    if (isImeActive) {
      return;
    }
    if (isPostCompositionEnter) {
      e.preventDefault();
      return;
    }

    if (slashSuggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex(
          (i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length,
        );
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const picked = slashSuggestions[slashIndex];
        if (picked) {
          applySlashSuggestion(picked, "complete");
        }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const picked = slashSuggestions[slashIndex];
        if (picked) {
          applySlashSuggestion(picked, "execute");
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }

    if (mentionQuery !== null && mentionResults.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionResults.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex(
          (i) => (i - 1 + mentionResults.length) % mentionResults.length,
        );
        return;
      }
      if (
        e.key === "Tab" ||
        (e.key === "Enter" && !e.shiftKey)
      ) {
        e.preventDefault();
        const picked = mentionResults[mentionIndex];
        if (picked) {
          applyMentionSuggestion(picked);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    } else if (mentionQuery !== null && e.key === "Escape") {
      e.preventDefault();
      setMentionQuery(null);
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
      return;
    }

    // Prompt history with ArrowUp / ArrowDown when input is single-line or empty
    if (
      e.key === "ArrowUp" &&
      promptHistory.length > 0 &&
      (draft === "" || !draft.includes("\n"))
    ) {
      const el = textareaRef.current;
      if (el && el.selectionStart === 0) {
        e.preventDefault();
        const nextIdx =
          historyIdx === -1
            ? promptHistory.length - 1
            : Math.max(0, historyIdx - 1);
        setHistoryIdx(nextIdx);
        setDraft(promptHistory[nextIdx]);
      }
    } else if (e.key === "ArrowDown" && historyIdx !== -1) {
      const el = textareaRef.current;
      if (el && el.selectionStart === draft.length) {
        e.preventDefault();
        if (historyIdx + 1 >= promptHistory.length) {
          setHistoryIdx(-1);
          setDraft("");
        } else {
          const nextIdx = historyIdx + 1;
          setHistoryIdx(nextIdx);
          setDraft(promptHistory[nextIdx]);
        }
      }
    }
  };

  const handleAskFromReview = (promptText: string) => {
    setDraft((prev) => (prev ? `${prev}\n\n${promptText}` : promptText));
    if (layoutMode === "review") {
      setLayoutMode("split");
    }
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  // Peer collaboration actions
  const handleTogglePeerPolicy = async (
    field: "allow_observe" | "allow_message",
  ) => {
    if (!project || !session) return;
    const targetProjectId = project.id;
    const next = {
      ...session.peer_policy,
      [field]: !session.peer_policy[field],
    };
    try {
      const snap = await api.agentSetPeerPolicy(targetProjectId, next);
      onSnapshotUpdate(snap);
    } catch (err) {
      if (activeProjectIdRef.current === targetProjectId) {
        setErrorBanner(String(err));
      }
    }
  };

  const handleObservePeer = async (targetId: string) => {
    if (!project) return;
    const sourceProjectId = project.id;
    setPeerObserveLoading(targetId);
    setErrorBanner(null);
    try {
      const obs = await api.agentObservePeerProject(
        sourceProjectId,
        targetId,
        8,
        true,
      );
      if (activeProjectIdRef.current === sourceProjectId) {
        setPeerObservation(obs);
      }
    } catch (err) {
      if (activeProjectIdRef.current === sourceProjectId) {
        setErrorBanner(String(err));
      }
    } finally {
      if (activeProjectIdRef.current === sourceProjectId) {
        setPeerObserveLoading(null);
      }
    }
  };

  const handleInjectObservation = (obs: PeerObservationPayload) => {
    const turns = obs.agent.recent_turns
      .slice(-4)
      .map((turn) => `- **${turn.role}**: ${turn.text.slice(0, 320)}`)
      .join("\n");
    const repos = (obs.git ?? [])
      .map(
        (g) =>
          `- \`${g.name}\` (\`${g.branch}\`, changed: ${g.changed_files.slice(0, 6).join(", ") || "none"})`,
      )
      .join("\n");
    const block = [
      `[Context observed from peer project "${obs.project.name}" (${obs.project.id})]`,
      `Status: ${obs.agent.status}`,
      repos ? `Repositories:\n${repos}` : "",
      turns ? `Recent agent activity:\n${turns}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    setDraft((prev) => (prev ? `${prev}\n\n${block}` : `${block}\n\n`));
    textareaRef.current?.focus();
  };

  const handleSendPeerMessage = async () => {
    if (!project || !peerTargetId || !peerMsgText.trim()) return;
    const sourceProjectId = project.id;
    setPeerBusy(true);
    setErrorBanner(null);
    try {
      const parts: string[] = [];
      if (peerMode === "delegate") {
        parts.push(
          `[DELEGATED TASK from "${project.name}"]\n${peerMsgText.trim()}\n\nPlease execute or analyze this task in your workspace and summarize your findings/result concisely.`,
        );
      } else if (peerMode === "review") {
        parts.push(
          `[CROSS-PROJECT DIFF REVIEW from "${project.name}"]\n${peerMsgText.trim()}`,
        );
      } else {
        parts.push(peerMsgText.trim());
      }

      if (peerIncludeContext && session && session.timeline.length > 0) {
        const recent = session.timeline
          .filter((it) => it.kind === "user" || it.kind === "assistant")
          .slice(-4)
          .map((it) => {
            if (it.kind === "user") {
              return `- User: ${it.text.slice(0, 260)}`;
            }
            if (it.kind === "assistant") {
              return `- Assistant: ${it.text.slice(0, 320)}`;
            }
            return "";
          })
          .filter(Boolean)
          .join("\n");
        if (recent) {
          parts.push(`\n<recent_context project="${project.name}">\n${recent}\n</recent_context>`);
        }
      }

      await api.agentRelayPeerMessage(
        sourceProjectId,
        peerTargetId,
        parts.join("\n"),
        peerDeliverToAgent,
        peerWaitReply,
      );
      if (activeProjectIdRef.current === sourceProjectId) {
        setPeerMsgText("");
        setPeerIncludeContext(false);
      }
    } catch (err) {
      if (activeProjectIdRef.current === sourceProjectId) {
        setErrorBanner(String(err));
      }
    } finally {
      if (activeProjectIdRef.current === sourceProjectId) {
        setPeerBusy(false);
      }
    }
  };

  const handleSendDiffToPeer = useCallback(
    (diffPayload: string) => {
      setPeerDrawerOpen(true);
      setPeerMode("review");
      setPeerDeliverToAgent(true);
      setPeerWaitReply(true);
      setPeerMsgText(diffPayload);
      if (!peerTargetId && otherProjects.length > 0) {
        setPeerTargetId(otherProjects[0].id);
      }
      setTimeout(() => peerTextareaRef.current?.focus(), 60);
    },
    [otherProjects, peerTargetId],
  );

  const handleMarkInboxRead = async () => {
    if (!project) return;
    const targetProjectId = project.id;
    try {
      const snap = await api.agentMarkPeerInboxRead(targetProjectId);
      onSnapshotUpdate(snap);
    } catch (err) {
      if (activeProjectIdRef.current === targetProjectId) {
        setErrorBanner(String(err));
      }
    }
  };

  const runStatus: AgentRunStatus = session?.status ?? "stopped";
  const isLive =
    runStatus === "idle" ||
    runStatus === "working" ||
    runStatus === "awaiting_permission";
  const isBusyTurn =
    runStatus === "working" || runStatus === "awaiting_permission";

  const unreadPeerCount =
    projectSessionForPeer?.peer_inbox.filter((m) => !m.read).length ?? 0;
  const activePeerCount = otherProjects.filter((p) => {
    const b = badgesByProject[p.id];
    return b && b.status !== "stopped";
  }).length;

  const usagePct =
    session?.usage && session.usage.size > 0
      ? Math.min(100, Math.round((session.usage.used / session.usage.size) * 100))
      : null;

  const starterPrompts = [
    t.wsStarterReviewDiff,
    t.wsStarterArchitectureHtml,
    t.wsStarterExplainRepo,
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-100">
      {/* Workspace Tab Action Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Live Status Pill */}
          <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-[11px] font-medium text-slate-200">
            <span
              className={`h-2 w-2 rounded-full ${statusDotClass(runStatus)}`}
            />
            <span>{statusLabel(runStatus, t)}</span>
            {runStatus === "working" && session?.turn_started_at_ms && (
              <ElapsedTimer startedAtMs={session.turn_started_at_ms} />
            )}
            {session?.active_tool_title && runStatus === "working" && (
              <span className="max-w-[180px] truncate text-slate-400">
                · {session.active_tool_title}
              </span>
            )}
          </div>

          {/* Session Start / Stop / Resume */}
          <div className="relative flex items-center gap-1.5">
            {!isLive ? (
              <>
                {session?.last_session_id || remoteSessions[0]?.session_id ? (
                  <>
                    <button
                      type="button"
                      disabled={
                        actionBusy ||
                        runStatus === "starting" ||
                        !project.workspace_path ||
                        copilotStatus?.found === false
                      }
                      onClick={() =>
                        handleStartSession(
                          session?.last_session_id ??
                            remoteSessions[0]?.session_id ??
                            null,
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {actionBusy || runStatus === "starting" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {t.wsResumeLastSession}
                    </button>
                    <button
                      type="button"
                      disabled={
                        actionBusy ||
                        runStatus === "starting" ||
                        !project.workspace_path ||
                        copilotStatus?.found === false
                      }
                      onClick={() => handleStartSession(null)}
                      title={t.wsNewSession}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {t.wsNewSession}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={
                      actionBusy ||
                      runStatus === "starting" ||
                      !project.workspace_path ||
                      copilotStatus?.found === false
                    }
                    onClick={() => handleStartSession(null)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white shadow-xs transition hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {actionBusy || runStatus === "starting" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {t.wsStartSession}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    !project.workspace_path || copilotStatus?.found === false
                  }
                  onClick={handleOpenSessionHistory}
                  title={t.wsResumeSession}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <History className="h-3.5 w-3.5" />
                  {t.wsSessions}
                </button>
                <button
                  type="button"
                  onClick={() => setHistorySearchOpen(true)}
                  title={`${t.searchHistoryBtn} (⌘⇧F / Ctrl+Shift+F)`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Search className="h-3.5 w-3.5 text-indigo-400" />
                  <span className="hidden lg:inline">{t.searchHistoryBtn}</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleOpenSessionHistory}
                  title={t.wsResumeSession}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <History className="h-3.5 w-3.5" />
                  {t.wsSessions}
                </button>
                <button
                  type="button"
                  onClick={() => setHistorySearchOpen(true)}
                  title={`${t.searchHistoryBtn} (⌘⇧F / Ctrl+Shift+F)`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Search className="h-3.5 w-3.5 text-indigo-400" />
                  <span className="hidden lg:inline">{t.searchHistoryBtn}</span>
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleStopSession}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/60 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-900/60"
                >
                  <Square className="h-3 w-3" />
                  {t.wsStopSession}
                </button>
              </>
            )}

            {/* Past ACP Sessions Popover */}
            {historyOpen && (
              <div className="absolute top-full left-0 z-30 mt-1.5 w-80 rounded-xl border border-slate-700 bg-slate-900 p-2 shadow-xl">
                <div className="mb-1.5 flex items-center justify-between px-1.5">
                  <span className="text-[11px] font-semibold text-slate-200">
                    {t.wsResumeSession}
                  </span>
                  <button
                    type="button"
                    onClick={() => setHistoryOpen(false)}
                    className="text-slate-400 hover:text-slate-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {loadingRemoteSessions ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    {t.loading}
                  </div>
                ) : remoteSessions.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    {t.wsNoPastSessions}
                  </div>
                ) : (
                  <div className="max-h-60 space-y-1 overflow-y-auto">
                    {remoteSessions.map((rs) => (
                      <button
                        key={rs.session_id}
                        type="button"
                        onClick={() => handleStartSession(rs.session_id)}
                        className="w-full rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-2 text-left text-xs hover:border-indigo-500/40 hover:bg-slate-800"
                      >
                        <div className="truncate font-medium text-slate-100">
                          {rs.title || rs.session_id}
                        </div>
                        <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-slate-400">
                          <span>{rs.session_id.slice(0, 12)}</span>
                          <span>{rs.updated_at.slice(0, 16)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Controls: Layout Switcher, Peer Drawer, Project Config */}
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            {(
              [
                ["chat", t.wsLayoutChat, MessageSquare],
                ["split", t.wsLayoutSplit, Columns2],
                ["review", t.wsLayoutReview, FileDiff],
              ] as Array<[LayoutMode, string, React.FC<{ className?: string }>]>
            ).map(([m, label, Icon]) => (
              <button
                key={m}
                type="button"
                onClick={() => setLayoutMode(m)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  layoutMode === m
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
                {m === "review" &&
                  reviewChangedCount !== null &&
                  reviewChangedCount > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-semibold ${
                        layoutMode === m
                          ? "bg-white/20 text-white"
                          : "bg-amber-950/70 text-amber-300 border border-amber-500/35"
                      }`}
                    >
                      {reviewChangedCount}
                    </span>
                  )}
              </button>
            ))}
          </div>

          {/* Workspace OS Quick Actions */}
          {project.workspace_path && (
            <div className="flex items-center gap-1.5">
              <OpenInMenu
                path={project.workspace_path}
                t={t}
                compact
                onOpenEmbeddedTerminal={handleOpenEmbeddedTerminal}
                onError={(e) => setErrorBanner(e)}
                onCopied={() => {
                  setPathCopied(true);
                  window.setTimeout(() => setPathCopied(false), 1500);
                }}
              />
              <button
                type="button"
                onClick={handleToggleEmbeddedTerminal}
                title={t.terminalToggleBtn}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  terminalOpen
                    ? "border-emerald-500/50 bg-emerald-950/60 text-emerald-300"
                    : "border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-800 hover:border-slate-600"
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{t.openInTerminal}</span>
              </button>
              <div className="hidden xl:flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                <button
                  type="button"
                  onClick={handleOpenFolder}
                  title={t.quickOpenFolder}
                  className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCopyWorkspacePath}
                  title={t.quickCopyPath}
                  className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                >
                  {pathCopied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          )}

          {project.copilot_account && (
            <span
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-indigo-500/35 bg-indigo-950/50 px-2 py-1 text-[11px] font-mono text-indigo-200"
              title={`${t.copilotAccountPinnedBadge}: @${project.copilot_account.login}${formatAccountHostBadge(project.copilot_account.host) ? ` (${formatAccountHostBadge(project.copilot_account.host)})` : ""}`}
            >
              <User className="h-3 w-3 text-indigo-400" />
              <span>@{project.copilot_account.login}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => setPeerDrawerOpen((o) => !o)}
            className={`relative inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              peerDrawerOpen
                ? "border-indigo-500/60 bg-indigo-950/70 text-indigo-300"
                : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            {t.wsPeers}
            {activePeerCount > 0 && (
              <span className="rounded-full bg-emerald-950/80 px-1.5 py-0.2 font-mono text-[10px] text-emerald-300">
                {activePeerCount}
              </span>
            )}
            {unreadPeerCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-slate-950">
                {unreadPeerCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onOpenProjectConfig(project.id)}
            title={t.wsProjectSettings}
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-slate-100"
          >
            <Settings2 className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Stale Account Banner (shown when a busy session was kept running during an account switch) */}
      {isLive &&
        session?.active_account &&
        expectedAccount &&
        !accountRefsEqual(session.active_account, expectedAccount) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-950/50 px-4 py-2 text-xs text-amber-200">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                {t.copilotAccountStaleBanner
                  .replace("{running}", session.active_account.login)
                  .replace("{expected}", expectedAccount.login)}
                {isBusyTurn && (
                  <span className="ml-1.5 text-amber-300/90">
                    {t.copilotAccountFinishTurnFirst.replace(
                      "{login}",
                      expectedAccount.login,
                    )}
                  </span>
                )}
              </span>
            </div>
            <button
              type="button"
              disabled={isBusyTurn || actionBusy || copilotAccountSwitching}
              onClick={() => void handleReconnectAccount()}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 disabled:opacity-45 cursor-pointer shrink-0"
            >
              <RefreshCw
                className={`h-3 w-3 ${actionBusy ? "animate-spin" : ""}`}
              />
              <span>
                {t.copilotAccountReconnectNow.replace(
                  "{login}",
                  expectedAccount.login,
                )}
              </span>
            </button>
          </div>
        )}

      {/* Error Banner */}
      {(errorBanner || session?.last_error) && (
        <div className="flex items-center justify-between gap-2 border-b border-rose-500/40 bg-rose-950/60 px-4 py-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorBanner || session?.last_error}</span>
          </div>
          {errorBanner && (
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-rose-300 hover:text-rose-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Main Content Split Area */}
      {(() => {
        const showEmbeddedTerminal =
          terminalOpen && Boolean(project.workspace_path);
        const hasRightPane = layoutMode !== "chat" || showEmbeddedTerminal;
        const showVerticalDivider = layoutMode !== "review" && hasRightPane;
        const leftPanePct =
          layoutMode === "chat" ? chatTermSplitPct : splitPct;

        return (
          <div
            ref={splitContainerRef}
            className={`flex min-h-0 flex-1 overflow-hidden ${
              draggingSplit || draggingTermHeight ? "select-none" : ""
            }`}
          >
            {/* Left/Main: Agent Chat Pane */}
            {layoutMode !== "review" && (
              <div
                onDragEnter={handleChatDragEnter}
                onDragOver={handleChatDragOver}
                onDragLeave={handleChatDragLeave}
                onDrop={handleChatDrop}
                style={hasRightPane ? { width: `${leftPanePct}%` } : undefined}
                className={`relative flex min-h-0 min-w-0 flex-col ${
                  hasRightPane ? "shrink-0" : "flex-1"
                }`}
              >
            {dragOverChat && (
              <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-indigo-400 bg-indigo-950/85 backdrop-blur-sm">
                <Paperclip className="h-7 w-7 text-indigo-300" />
                <span className="text-sm font-medium text-indigo-100">
                  {t.attachDropHint}
                </span>
              </div>
            )}
            {/* Cached Read-Only Preview Banner (before ACP resume) */}
            {!isLive &&
              session?.is_cached_preview &&
              session.timeline.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-500/35 bg-indigo-950/50 px-4 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-semibold text-indigo-200">
                      <History className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
                      <span>{t.wsCachedPreviewTitle}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-300">
                      {t.wsCachedPreviewHint}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {session.last_session_id && (
                      <button
                        type="button"
                        disabled={
                          actionBusy ||
                          !project.workspace_path ||
                          copilotStatus?.found === false
                        }
                        onClick={() =>
                          handleStartSession(session.last_session_id)
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        {t.wsResumeLastSession}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        actionBusy ||
                        !project.workspace_path ||
                        copilotStatus?.found === false
                      }
                      onClick={() => handleStartSession(null)}
                      className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      {t.wsNewSession}
                    </button>
                    <button
                      type="button"
                      onClick={handleClearCachedPreview}
                      className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      {t.wsClearPreview}
                    </button>
                  </div>
                </div>
              )}

            {/* Floating In-Session Search Bar (Cmd/Ctrl+F) */}
            {inSessionSearchOpen && (
              <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-900/95 px-4 py-2 text-xs">
                <Search className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                <input
                  ref={inSessionInputRef}
                  type="text"
                  value={inSessionQuery}
                  onChange={(e) => setInSessionQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setInSessionSearchOpen(false);
                    } else if (e.key === "Enter" && inSessionMatchIds.length > 0) {
                      e.preventDefault();
                      setInSessionMatchIdx((i) =>
                        e.shiftKey
                          ? (i - 1 + inSessionMatchIds.length) %
                            inSessionMatchIds.length
                          : (i + 1) % inSessionMatchIds.length,
                      );
                    }
                  }}
                  placeholder={t.searchInSessionPlaceholder}
                  className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <span className="shrink-0 font-mono text-[11px] text-slate-400">
                  {inSessionQuery.trim()
                    ? inSessionMatchIds.length > 0
                      ? `${((inSessionMatchIdx % inSessionMatchIds.length) + inSessionMatchIds.length) % inSessionMatchIds.length + 1} / ${inSessionMatchIds.length}`
                      : t.searchInSessionNoMatches
                    : ""}
                </span>
                <button
                  type="button"
                  disabled={inSessionMatchIds.length === 0}
                  onClick={() =>
                    setInSessionMatchIdx(
                      (i) =>
                        (i - 1 + inSessionMatchIds.length) %
                        inSessionMatchIds.length,
                    )
                  }
                  className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={inSessionMatchIds.length === 0}
                  onClick={() =>
                    setInSessionMatchIdx(
                      (i) => (i + 1) % inSessionMatchIds.length,
                    )
                  }
                  className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setInSessionSearchOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Conversation Timeline */}
            <div
              ref={scrollRef}
              onScroll={handleTimelineScroll}
              className="flex-1 overflow-y-auto overflow-x-hidden select-text px-4 py-4 space-y-4"
            >
              {!session || session.timeline.length === 0 ? (
                <div className="mx-auto mt-6 max-w-xl rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-950/70 text-indigo-300">
                      <Bot className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">
                        {project.name}
                      </h3>
                      <p className="text-xs text-slate-400">
                        {project.description || project.workspace_path || t.wsWorkspaceMissing}
                      </p>
                    </div>
                  </div>

                  {/* Project context pills */}
                  <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-slate-300">
                      <Sparkles className="h-3 w-3 text-indigo-400" />
                      {project.skills.length} {t.navSkills}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-slate-300">
                      <Layers className="h-3 w-3 text-emerald-400" />
                      {project.repos.length} {t.navRepos}
                    </span>
                    {project.development_branch && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-indigo-300">
                        {project.development_branch}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-950/50 px-2 py-1 text-emerald-300">
                      <Network className="h-3 w-3" />
                      {t.wsPeerBridgeReady}
                    </span>
                  </div>

                  {copilotStatus && !copilotStatus.found && (
                    <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-950/50 p-3 text-xs text-amber-200">
                      <div className="font-semibold">{t.wsCopilotMissingTitle}</div>
                      <p className="mt-1 text-amber-300/90">
                        {t.wsCopilotMissingHint}
                      </p>
                    </div>
                  )}

                  {!project.workspace_path && (
                    <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-950/50 p-3 text-xs text-amber-200">
                      <span>{t.wsWorkspaceMissing}</span>
                      <button
                        type="button"
                        onClick={() => onOpenProjectConfig(project.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {t.wsConfigureWorkspace}
                      </button>
                    </div>
                  )}

                  {project.workspace_path && copilotStatus?.found !== false && (
                    <div className="mt-5 space-y-2">
                      <div className="text-[11px] font-medium text-slate-400">
                        {t.wsQuickStarters}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {starterPrompts.map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            onClick={() => sendPrompt(sp)}
                            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-left text-xs text-slate-200 transition hover:border-indigo-500/50 hover:bg-slate-800"
                          >
                            {sp}
                          </button>
                        ))}
                      </div>

                      {/* Cold-probed Recent ACP Sessions for One-Click Resume */}
                      {(loadingRemoteSessions || remoteSessions.length > 0) && (
                        <div className="pt-3 border-t border-slate-800/80 space-y-2">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                            <History className="h-3.5 w-3.5 text-indigo-400" />
                            <span>{t.wsRecentAcpSessions}</span>
                            {loadingRemoteSessions && (
                              <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
                            )}
                          </div>
                          {remoteSessions.length > 0 && (
                            <div className="space-y-1.5">
                              {remoteSessions.slice(0, 5).map((rs) => (
                                <button
                                  key={rs.session_id}
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() =>
                                    handleStartSession(rs.session_id)
                                  }
                                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2 text-left text-xs transition hover:border-indigo-500/50 hover:bg-slate-800 disabled:opacity-50"
                                >
                                  <span className="truncate font-medium text-slate-200">
                                    {rs.title || rs.session_id}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px] text-slate-400">
                                    {rs.updated_at.slice(0, 16)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <TimelineList
                  timeline={session.timeline}
                  inSessionSearchOpen={inSessionSearchOpen}
                  activeInSessionMatchId={activeInSessionMatchId}
                  inSessionMatchSet={inSessionMatchSet}
                  onOpenLightbox={setLightboxImage}
                  t={t}
                />
              )}
            </div>

            {/* Floating Jump to Latest button when user scrolled up */}
            {!autoScrollLocked && (
              <button
                type="button"
                onClick={scrollToBottom}
                className="absolute right-5 bottom-36 z-20 inline-flex items-center gap-1 rounded-full border border-indigo-500/50 bg-slate-900/95 px-3 py-1 text-xs font-medium text-indigo-300 shadow-lg hover:bg-slate-800"
              >
                <ArrowDown className="h-3.5 w-3.5" />
                {t.wsJumpLatest}
              </button>
            )}

            {/* Pending ACP Permission Approval Cards */}
            {session && session.pending_permissions.length > 0 && (
              <div className="border-t border-amber-500/40 bg-amber-950/40 px-4 py-3 space-y-2.5">
                {session.pending_permissions.map((perm) => (
                  <div
                    key={perm.request_id}
                    className="rounded-xl border border-amber-500/40 bg-slate-900 p-3 shadow-md"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {perm.read_only ? (
                        <ShieldCheck className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-amber-400" />
                      )}
                      <span className="text-xs font-semibold text-slate-100">
                        {t.wsPermissionTitle}: {perm.title}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          perm.read_only
                            ? "border-emerald-500/35 bg-emerald-950/60 text-emerald-300"
                            : "border-amber-500/35 bg-amber-950/60 text-amber-300"
                        }`}
                      >
                        {perm.read_only ? "read-only" : perm.kind || "action"}
                      </span>
                    </div>
                    {perm.command_preview && (
                      <pre className="mt-2 max-h-28 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all">
                        {perm.command_preview}
                      </pre>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {perm.options.map((opt) => {
                        const isReject = opt.kind.includes("reject");
                        const isAllowAlways = opt.kind.includes("always");
                        return (
                          <button
                            key={opt.option_id}
                            type="button"
                            onClick={() =>
                              handlePermissionDecision(perm, opt.option_id)
                            }
                            className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                              isReject
                                ? "border border-rose-500/40 bg-rose-950/60 text-rose-300 hover:bg-rose-900/60"
                                : isAllowAlways
                                  ? "border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-900/60"
                                  : "bg-indigo-600 text-white hover:bg-indigo-500"
                            }`}
                          >
                            {opt.name}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => handlePermissionDecision(perm, null)}
                        className="ml-auto rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
                      >
                        {t.cancel}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Queued Follow-Up Chips */}
            {queuedPrompts.length > 0 && (
              <div className="border-t border-slate-800 bg-slate-900/60 px-4 py-2 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {t.wsQueuedMessages} ({queuedPrompts.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {queuedPrompts.map((q, idx) => (
                    <span
                      key={idx}
                      className="inline-flex max-w-xs items-center gap-1.5 rounded-md border border-indigo-500/35 bg-indigo-950/60 px-2 py-0.5 text-xs text-indigo-300"
                    >
                      <span className="truncate">
                        {q.text ||
                          q.attachments.map((a) => a.name).join(", ")}
                      </span>
                      {q.attachments.length > 0 && (
                        <span className="shrink-0 rounded bg-indigo-900/80 px-1 font-mono text-[10px] text-indigo-200">
                          +{q.attachments.length}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setQueuedPrompts((prev) =>
                            prev.filter((_, i) => i !== idx),
                          )
                        }
                        className="hover:text-slate-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Composer */}
            <div className="relative border-t border-slate-800 bg-slate-900/90 px-4 py-3">
              {/* Grouped two-stage slash command & skill autocomplete popup */}
              {slashSuggestions.length > 0 && (
                <div className="absolute right-4 bottom-full left-4 z-30 mb-1.5 flex max-h-72 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
                  {!isLive && (
                    <div className="border-b border-slate-800 bg-slate-950/80 px-3 py-1 text-[10px] text-amber-300">
                      {t.slashColdStartHint}
                    </div>
                  )}
                  <div className="flex-1 overflow-y-auto p-1.5">
                    {slashSuggestions.map((item, idx) => {
                      const prevSection =
                        idx > 0 ? slashSuggestions[idx - 1].section : null;
                      const showHeader = item.section !== prevSection;
                      const sectionLabel =
                        item.section === "builtin"
                          ? t.slashSectionBuiltin
                          : item.section === "skill"
                            ? t.slashSectionSkills
                            : t.slashSectionArgs;
                      return (
                        <React.Fragment key={item.id}>
                          {showHeader && (
                            <div
                              className={`px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 ${
                                idx > 0
                                  ? "mt-1 border-t border-slate-800 pt-1.5"
                                  : ""
                              }`}
                            >
                              {sectionLabel}
                            </div>
                          )}
                          <button
                            ref={(el) => {
                              slashItemRefs.current[idx] = el;
                            }}
                            type="button"
                            onMouseEnter={() => setSlashIndex(idx)}
                            onClick={() => applySlashSuggestion(item, "execute")}
                            className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                              idx === slashIndex
                                ? "bg-indigo-600 text-white"
                                : "text-slate-200 hover:bg-slate-800"
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="shrink-0 font-mono font-semibold">
                                {item.label}
                              </span>
                              {item.hint && (
                                <span
                                  className={`shrink-0 rounded px-1 py-0.5 font-mono text-[10px] ${
                                    idx === slashIndex
                                      ? "bg-white/15 text-white/90"
                                      : "bg-slate-800 text-slate-400"
                                  }`}
                                >
                                  {item.hint}
                                </span>
                              )}
                              {item.isActive && (
                                <span
                                  className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    idx === slashIndex
                                      ? "bg-white/20 text-white"
                                      : "bg-emerald-950/70 text-emerald-300"
                                  }`}
                                >
                                  <Check className="h-2.5 w-2.5" />
                                  {t.slashActiveBadge}
                                </span>
                              )}
                            </div>
                            <span
                              className={`min-w-0 truncate text-[11px] ${
                                idx === slashIndex
                                  ? "text-white/85"
                                  : "text-slate-400"
                              }`}
                            >
                              {item.description}
                            </span>
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                  <div className="border-t border-slate-800 bg-slate-950/80 px-3 py-1 text-[10px] text-slate-400">
                    {t.slashNavHint}
                  </div>
                </div>
              )}

              {/* @file workspace mention autocomplete popup */}
              {slashSuggestions.length === 0 && mentionQuery !== null && (
                <div className="absolute right-4 bottom-full left-4 z-30 mb-1.5 flex max-h-64 flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
                  <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/80 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    <span>{t.mentionFilesHeader}</span>
                    {mentionLoading && (
                      <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
                    )}
                  </div>
                  <div className="overflow-y-auto p-1">
                    {mentionResults.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-slate-500">
                        {mentionLoading ? t.loading : t.mentionNoFiles}
                      </div>
                    ) : (
                      mentionResults.map((entry, idx) => (
                        <button
                          key={entry.relative_path}
                          ref={(el) => {
                            mentionItemRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setMentionIndex(idx)}
                          onClick={() => applyMentionSuggestion(entry)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            idx === mentionIndex
                              ? "bg-indigo-600 text-white"
                              : "text-slate-200 hover:bg-slate-800"
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <FileCode className="h-3.5 w-3.5 shrink-0 opacity-80" />
                            <span className="truncate font-mono">
                              {entry.relative_path}
                            </span>
                          </div>
                          <span
                            className={`shrink-0 font-mono text-[10px] ${
                              idx === mentionIndex
                                ? "text-white/80"
                                : "text-slate-500"
                            }`}
                          >
                            {formatFileSize(entry.size_bytes)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Drag handle to freely resize composer textarea height */}
              <div
                role="separator"
                aria-orientation="horizontal"
                title={t.ctrlResizeComposerHint}
                onPointerDown={handleComposerResizePointerDown}
                onDoubleClick={handleResetComposerHeight}
                className="group -mt-1.5 mb-1 flex h-2.5 cursor-row-resize select-none items-center justify-center"
              >
                <div
                  className={`h-0.5 w-10 rounded-full transition-colors ${
                    draggingComposer
                      ? "bg-indigo-400"
                      : "bg-slate-800 group-hover:bg-indigo-500/70"
                  }`}
                />
              </div>

              {/* Pending attachment chips (screenshots & @mentioned/dropped files) */}
              {pendingAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {pendingAttachments.map((item) => (
                    <div
                      key={item.id}
                      className="inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {item.attachment.kind === "image" && item.previewUrl ? (
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              src: item.previewUrl!,
                              name: item.attachment.name,
                            })
                          }
                          className="shrink-0 overflow-hidden rounded border border-slate-700"
                        >
                          <img
                            src={item.previewUrl}
                            alt={item.attachment.name}
                            className="h-6 w-6 object-cover"
                          />
                        </button>
                      ) : (
                        <FileCode className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                      )}
                      <span
                        className="truncate font-mono"
                        title={
                          item.attachment.kind === "file"
                            ? item.attachment.relative_path
                            : item.attachment.name
                        }
                      >
                        {item.attachment.kind === "file"
                          ? item.attachment.relative_path
                          : item.attachment.name}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) =>
                            prev.filter((p) => p.id !== item.id),
                          )
                        }
                        className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        aria-label={t.cancel}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.txt,.md,.json,.ts,.tsx,.js,.jsx,.rs,.py,.go,.java,.c,.cpp,.h,.css,.html,.yaml,.yml,.toml,.sh,.sql,.xml,.csv,.log"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) {
                    void attachBrowserFiles(files);
                  }
                  e.target.value = "";
                }}
              />

              <div className="flex min-w-0 items-end gap-2 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 focus-within:border-indigo-500">
                <ComposerControlBar
                  session={session}
                  configOptions={effectiveConfigOptions}
                  configLoading={loadingDefaultConfig}
                  isLive={isLive}
                  isBusyTurn={isBusyTurn}
                  usagePct={usagePct}
                  formatTokens={formatTokens}
                  accountUsage={accountUsage}
                  accountUsageLoading={accountUsageLoading}
                  accountUsageError={accountUsageError}
                  onRefreshAccountUsage={refreshAccountUsage}
                  copilotAccounts={copilotAccounts}
                  projectAccount={project.copilot_account ?? null}
                  copilotAccountSwitching={copilotAccountSwitching}
                  onSwitchGlobalAccount={onSwitchGlobalAccount}
                  onSetProjectAccount={
                    onSetProjectAccount
                      ? (acc) => onSetProjectAccount(project.id, acc)
                      : undefined
                  }
                  onRefreshCopilotAccounts={onRefreshCopilotAccounts}
                  onOpenCopilotLogin={onOpenCopilotLogin}
                  onConfigChange={handleConfigChange}
                  onRunSilentCommand={runSilentSlashCommand}
                  onSendPrompt={(cmd) => void sendPrompt(cmd)}
                  onInsertPrompt={(text) => {
                    setSlashDismissed(false);
                    setDraft((prev) => (prev.trim() ? `${prev} ${text}` : text));
                    textareaRef.current?.focus();
                  }}
                  onOpenSlashMenu={() => {
                    setSlashDismissed(false);
                    setDraft((prev) => (prev.startsWith("/") ? prev : "/"));
                    textareaRef.current?.focus();
                  }}
                  mcpServers={mcpServers}
                  mcpRawOutput={mcpRawOutput}
                  mcpLoading={mcpLoading}
                  onRefreshMcp={refreshMcpServers}
                  t={t}
                />

                <button
                  type="button"
                  disabled={!project.workspace_path}
                  onClick={() => fileInputRef.current?.click()}
                  title={t.attachFilesTooltip}
                  className="inline-flex shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>

                <textarea
                  ref={textareaRef}
                  rows={1}
                  wrap="soft"
                  value={draft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSlashDismissed(false);
                    setDraft(nextVal);
                    const cursor = e.target.selectionStart ?? nextVal.length;
                    setMentionQuery(extractAtMention(nextVal, cursor));
                  }}
                  onClick={(e) => {
                    const el = e.currentTarget;
                    setMentionQuery(
                      extractAtMention(el.value, el.selectionStart ?? el.value.length),
                    );
                  }}
                  onPaste={handleComposerPaste}
                  onCompositionStart={() => {
                    imeComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    imeComposingRef.current = false;
                    lastCompositionEndAtRef.current = performance.now();
                  }}
                  onKeyDown={handleComposerKeyDown}
                  placeholder={
                    isBusyTurn
                      ? t.wsComposerBusyPlaceholder
                      : t.wsComposerPlaceholder
                  }
                  disabled={!project.workspace_path}
                  style={
                    composerHeight !== null
                      ? { height: `${composerHeight}px` }
                      : undefined
                  }
                  className="min-h-[28px] min-w-0 flex-1 resize-none overflow-x-hidden overflow-y-hidden break-words bg-transparent py-1 text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:outline-none disabled:opacity-50"
                />

                {isBusyTurn && (
                  <>
                    <button
                      type="button"
                      disabled={!draft.trim() && pendingAttachments.length === 0}
                      onClick={() => sendPrompt(undefined, true)}
                      title={t.wsQueueFollowUp}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    >
                      <Clock className="h-3.5 w-3.5" />
                      {t.wsQueue}
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelTurn}
                      title={t.wsStopTurn}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/70 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-900/70"
                    >
                      <Square className="h-3.5 w-3.5" />
                      {t.wsStopTurn}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  disabled={
                    (!draft.trim() && pendingAttachments.length === 0) ||
                    !project.workspace_path ||
                    actionBusy
                  }
                  onClick={() => sendPrompt()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  {isBusyTurn && session?.steering_supported
                    ? t.wsSteer
                    : t.wsSend}
                </button>
              </div>

              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                <span>{t.wsComposerHint}</span>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <QuickModelEffortPicker
                    configOptions={effectiveConfigOptions}
                    configLoading={loadingDefaultConfig}
                    onConfigChange={handleConfigChange}
                    t={t}
                  />
                  {session?.agent_name && (
                    <span className="font-mono text-slate-500">
                      {session.agent_name} {session.agent_version}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

            {/* Draggable Vertical Split Divider */}
            {showVerticalDivider && (
              <div
                role="separator"
                aria-orientation="vertical"
                title={t.wsResizeSplitHint}
                onPointerDown={handleSplitPointerDown}
                onDoubleClick={handleResetSplit}
                className={`group relative w-1.5 shrink-0 cursor-col-resize border-r border-slate-800 transition-colors ${
                  draggingSplit
                    ? "bg-indigo-500/50"
                    : "bg-slate-900/40 hover:bg-indigo-500/35"
                }`}
              >
                <div className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent group-hover:bg-indigo-400/80" />
              </div>
            )}

            {/* Right Column: Code Review (top) and/or Embedded Terminal (bottom, or full right half in Chat-only mode) */}
            {hasRightPane && (
              <div
                ref={rightColumnRef}
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              >
                {layoutMode !== "chat" && (
                  <div
                    style={
                      showEmbeddedTerminal
                        ? { height: `${100 - terminalHeightPct}%` }
                        : undefined
                    }
                    className={`min-h-0 min-w-0 overflow-hidden ${
                      showEmbeddedTerminal ? "shrink-0" : "flex-1"
                    }`}
                  >
                    <ErrorBoundary variant="panel" resetKey={sessionKey}>
                      <CodeReviewPanel
                        key={sessionKey}
                        projectId={project.id}
                        t={t}
                        compact={layoutMode === "split"}
                        refreshSignal={reviewRefreshTick}
                        prStatusEnabled={prStatusEnabled}
                        prReviewPollMinutes={prReviewPollMinutes}
                        onAskAgent={handleAskFromReview}
                        onOpenEmbeddedTerminal={handleOpenEmbeddedTerminal}
                        onSendDiffToPeer={
                          otherProjects.length > 0
                            ? handleSendDiffToPeer
                            : undefined
                        }
                      />
                    </ErrorBoundary>
                  </div>
                )}

                {layoutMode !== "chat" && showEmbeddedTerminal && (
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    title={t.terminalResizeHint}
                    onPointerDown={handleTermHeightPointerDown}
                    onDoubleClick={handleResetTermHeight}
                    className={`group relative h-1.5 shrink-0 cursor-row-resize border-y border-slate-800 transition-colors ${
                      draggingTermHeight
                        ? "bg-indigo-500/50"
                        : "bg-slate-900/40 hover:bg-indigo-500/35"
                    }`}
                  >
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-transparent group-hover:bg-indigo-400/80" />
                  </div>
                )}

                {showEmbeddedTerminal && project.workspace_path && (
                  <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
                    <ErrorBoundary
                      variant="panel"
                      resetKey={`term-${sessionKey}`}
                    >
                      <EmbeddedTerminalPanel
                        projectId={sessionKey}
                        defaultCwd={project.workspace_path}
                        active={isActive}
                        openRequest={terminalOpenRequest}
                        onClosePanel={() => setTerminalOpen(false)}
                        onOpenExternalTerminal={(cwd) =>
                          void handleOpenExternalTerminal(cwd)
                        }
                        onError={(e) => setErrorBanner(e)}
                        t={t}
                      />
                    </ErrorBoundary>
                  </div>
                )}
              </div>
            )}

            {/* Cross-Project Peer Collaboration Drawer */}
            {peerDrawerOpen && (
          <PeerCollaborationDrawer
            session={projectSessionForPeer}
            otherProjects={otherProjects}
            badgesByProject={badgesByProject}
            unreadPeerCount={unreadPeerCount}
            peerObserveLoading={peerObserveLoading}
            peerObservation={peerObservation}
            peerMode={peerMode}
            peerTargetId={peerTargetId}
            peerMsgText={peerMsgText}
            peerIncludeContext={peerIncludeContext}
            peerDeliverToAgent={peerDeliverToAgent}
            peerWaitReply={peerWaitReply}
            peerBusy={peerBusy}
            peerTextareaRef={peerTextareaRef}
            statusDotClass={statusDotClass}
            statusLabel={statusLabel}
            onClose={() => setPeerDrawerOpen(false)}
            onTogglePeerPolicy={handleTogglePeerPolicy}
            onMarkInboxRead={handleMarkInboxRead}
            onObservePeer={handleObservePeer}
            onInjectObservation={handleInjectObservation}
            onClearObservation={() => setPeerObservation(null)}
            onSelectProject={onSelectProject}
            onSetPeerMode={setPeerMode}
            onSetPeerTargetId={setPeerTargetId}
            onSetPeerMsgText={setPeerMsgText}
            onSetPeerIncludeContext={setPeerIncludeContext}
            onSetPeerDeliverToAgent={setPeerDeliverToAgent}
            onSetPeerWaitReply={setPeerWaitReply}
            onSendPeerMessage={handleSendPeerMessage}
            t={t}
          />
        )}
          </div>
        );
      })()}

      <SessionSearchModal
        open={historySearchOpen}
        onClose={() => setHistorySearchOpen(false)}
        currentProjectId={project.id}
        currentProjectName={project.name}
        onSelectHit={handleSelectSearchHit}
        t={t}
      />

      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative flex max-h-[90vh] max-w-[90vw] flex-col items-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex w-full items-center justify-between gap-4 text-xs text-slate-200">
              <span className="truncate font-mono">{lightboxImage.name}</span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="rounded-lg border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={lightboxImage.src}
              alt={lightboxImage.name}
              className="max-h-[82vh] max-w-[88vw] rounded-xl border border-slate-700 object-contain shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
};
