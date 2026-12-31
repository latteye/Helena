import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Columns2,
  Copy,
  FileCode2,
  FileDiff,
  Folder,
  FolderOpen,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  List,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Send,
  Square,
  Trash2,
  UnfoldVertical,
  X,
} from "lucide-react";
import { api } from "../api";
import type { I18nStrings } from "../i18n";
import { copyTextToClipboard } from "../utils/clipboard";
import { BranchPrStatusBar } from "./BranchPrStatusBar";
import { OpenInMenu } from "./OpenInMenu";
import { BaseRefDropdown } from "./review/BaseRefDropdown";
import { PrDiscussionDrawer } from "./review/PrDiscussionDrawer";
import { PrThreadCard } from "./review/PrThreadCard";
import { ReviewCommentsTray } from "./review/ReviewCommentsTray";
import { SubmitPrReviewModal } from "./review/SubmitPrReviewModal";
import {
  buildFileTree,
  buildSplitRows,
  commentsStorageKey,
  formatLineRange,
  highlightHunkLines,
  loadStoredComments,
  reviewedStorageKey,
  splitDirAndFile,
  statusBadgeMeta,
  type CommentSide,
  type DraftAnchor,
  type ExpandedContextLine,
  type FileTreeNode,
  type ReviewComment,
} from "./review/reviewUtils";
import {
  detectLanguageFromPath,
  displayLanguageLabel,
  escapeHtml,
  highlightLines,
} from "../lib/syntax";
import type {
  BranchPrLookup,
  DiffFileEntry,
  DiffHunk,
  DiffMode,
  FileDiffDetail,
  FullFileContent,
  PrNewInlineComment,
  PrReviewDiscussion,
  PrReviewSubmitEvent,
  PrReviewThread,
  RepoDiffSummary,
  ReviewRepoSummary,
} from "../types";

const prDiscussionCache = new Map<string, PrReviewDiscussion>();

function normalizeRelPath(p: string): string {
  return p.replace(/^\.?\//, "");
}

interface Props {
  projectId: string;
  t: I18nStrings;
  onAskAgent?: (promptText: string) => void;
  onSendDiffToPeer?: (diffPayload: string) => void;
  onOpenEmbeddedTerminal?: (path: string) => void;
  compact?: boolean;
  refreshSignal?: number;
  prStatusEnabled?: boolean;
  prReviewPollMinutes?: number;
}

export const CodeReviewPanel: React.FC<Props> = ({
  projectId,
  t,
  onAskAgent,
  onSendDiffToPeer,
  onOpenEmbeddedTerminal,
  compact = false,
  refreshSignal = 0,
  prStatusEnabled = true,
  prReviewPollMinutes = 10,
}) => {
  const [repos, setRepos] = useState<ReviewRepoSummary[]>([]);
  const [selectedRepoPath, setSelectedRepoPath] = useState<string>("");
  const [mode, setMode] = useState<DiffMode>("vs_base");
  const [baseRef, setBaseRef] = useState<string>("");

  const [loadingRepos, setLoadingRepos] = useState(false);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState<RepoDiffSummary | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState("");
  const [showFileList, setShowFileList] = useState(true);
  const [fileListMode, setFileListMode] = useState<"flat" | "tree">(() => {
    try {
      const saved = localStorage.getItem("helena.review.fileListMode");
      if (saved === "tree" || saved === "flat") return saved;
    } catch {
      // ignore
    }
    return "tree";
  });
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [filePaneWidth, setFilePaneWidth] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem("helena.review.filePaneWidth"));
      if (Number.isFinite(raw) && raw >= 180 && raw <= 440) return raw;
    } catch {
      // ignore
    }
    return 248;
  });
  const [draggingFilePane, setDraggingFilePane] = useState(false);
  const [expandedGaps, setExpandedGaps] = useState<
    Record<string, ExpandedContextLine[]>
  >({});
  const [expandingGapKey, setExpandingGapKey] = useState<string | null>(null);

  const [viewKind, setViewKind] = useState<"diff" | "full">("diff");
  const [diffLayout, setDiffLayout] = useState<"unified" | "split">("unified");
  const [fileDiff, setFileDiff] = useState<FileDiffDetail | null>(null);
  const [fullFile, setFullFile] = useState<FullFileContent | null>(null);
  const [targetLine, setTargetLine] = useState<number | null>(null);
  const [inFileQuery, setInFileQuery] = useState("");
  const [copiedFull, setCopiedFull] = useState(false);
  const [reviewedSet, setReviewedSet] = useState<Set<string>>(new Set());

  // Inline review comments (persisted per project)
  const [comments, setComments] = useState<ReviewComment[]>(() =>
    loadStoredComments(projectId),
  );
  const [draftAnchor, setDraftAnchor] = useState<DraftAnchor | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [postingInlineToPr, setPostingInlineToPr] = useState(false);
  const [inlinePrError, setInlinePrError] = useState<string | null>(null);
  const [trayExpanded, setTrayExpanded] = useState(false);
  const [activeHunkIdx, setActiveHunkIdx] = useState(0);

  // Bidirectional GitHub PR Review sync state
  const [prLookup, setPrLookup] = useState<BranchPrLookup | null>(null);
  const [prDiscussion, setPrDiscussion] = useState<PrReviewDiscussion | null>(
    null,
  );
  const [prDiscussionLoading, setPrDiscussionLoading] = useState(false);
  const [prDiscussionError, setPrDiscussionError] = useState<string | null>(
    null,
  );
  const [prDiscussionOpen, setPrDiscussionOpen] = useState(false);
  const [submitPrReviewOpen, setSubmitPrReviewOpen] = useState(false);
  const [unanchoredPrOpen, setUnanchoredPrOpen] = useState(false);
  const [prRefreshTrigger, setPrRefreshTrigger] = useState(0);
  const [prToast, setPrToast] = useState<string | null>(null);
  const prDiscussionReqIdRef = useRef(0);

  const fullFileContainerRef = useRef<HTMLDivElement | null>(null);
  const diffContainerRef = useRef<HTMLDivElement | null>(null);
  const reposReqIdRef = useRef(0);
  const summaryReqIdRef = useRef(0);
  const fileReqIdRef = useRef(0);
  const pendingJumpFileRef = useRef<string | null>(null);
  const [targetSide, setTargetSide] = useState<CommentSide | null>(null);

  useEffect(() => {
    setComments(loadStoredComments(projectId));
    setDraftAnchor(null);
    setDraftBody("");
  }, [projectId]);

  useEffect(() => {
    try {
      localStorage.setItem(commentsStorageKey(projectId), JSON.stringify(comments));
    } catch {
      // ignore storage quota errors
    }
  }, [projectId, comments]);

  useEffect(() => {
    setDraftAnchor(null);
    setDraftBody("");
    setActiveHunkIdx(0);
    setExpandedGaps({});
    setExpandingGapKey(null);
  }, [selectedRepoPath, selectedFile, mode, baseRef]);

  const setAndPersistFileListMode = (next: "flat" | "tree") => {
    setFileListMode(next);
    try {
      localStorage.setItem("helena.review.fileListMode", next);
    } catch {
      // ignore
    }
  };

  const toggleDirCollapsed = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleFilePanePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = filePaneWidth;
      setDraggingFilePane(true);
      const onMove = (ev: PointerEvent) => {
        const next = Math.max(180, Math.min(440, startW + (ev.clientX - startX)));
        setFilePaneWidth(next);
      };
      const onUp = () => {
        setDraggingFilePane(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setFilePaneWidth((latest) => {
          try {
            localStorage.setItem("helena.review.filePaneWidth", String(latest));
          } catch {
            // ignore
          }
          return latest;
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [filePaneWidth],
  );

  const selectedRepo = useMemo(
    () => repos.find((r) => r.path === selectedRepoPath) ?? null,
    [repos, selectedRepoPath],
  );

  const activePr =
    prLookup?.status === "found" && prLookup.pr ? prLookup.pr : null;
  const activeOpenPr = activePr && activePr.state === "OPEN" ? activePr : null;
  const activeRemoteUrl = selectedRepo?.remote_url?.trim() || "";

  const fetchPrDiscussion = useCallback(
    async (remoteUrl: string, prNumber: number, force = false) => {
      const key = `${remoteUrl}::${prNumber}`;
      if (!force) {
        const cached = prDiscussionCache.get(key);
        if (cached) {
          setPrDiscussion(cached);
          setPrDiscussionError(null);
          return;
        }
      }
      const myReq = ++prDiscussionReqIdRef.current;
      setPrDiscussionLoading(true);
      setPrDiscussionError(null);
      try {
        const data = await api.getPrReviewDiscussion(remoteUrl, prNumber);
        if (prDiscussionReqIdRef.current !== myReq) return;
        prDiscussionCache.set(key, data);
        setPrDiscussion(data);
      } catch (err) {
        if (prDiscussionReqIdRef.current !== myReq) return;
        setPrDiscussionError(String(err));
      } finally {
        if (prDiscussionReqIdRef.current === myReq) {
          setPrDiscussionLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    setPrDiscussionOpen(false);
    setSubmitPrReviewOpen(false);
    setUnanchoredPrOpen(false);
    setInlinePrError(null);
    if (!prStatusEnabled || !activeRemoteUrl || !activePr) {
      setPrDiscussion(null);
      setPrDiscussionError(null);
      setPrDiscussionLoading(false);
      return;
    }
    void fetchPrDiscussion(activeRemoteUrl, activePr.number, false);
  }, [prStatusEnabled, activeRemoteUrl, activePr?.number, fetchPrDiscussion]);

  const handleRefreshPrDiscussion = useCallback(() => {
    if (!activeRemoteUrl || !activePr) return;
    void fetchPrDiscussion(activeRemoteUrl, activePr.number, true);
  }, [activeRemoteUrl, activePr, fetchPrDiscussion]);

  const handleReplyPrThread = useCallback(
    async (threadId: string, body: string) => {
      if (!activeRemoteUrl || !activePr) {
        throw new Error("No active PR");
      }
      const newComment = await api.replyPrReviewThread(
        activeRemoteUrl,
        threadId,
        body,
      );
      setPrDiscussion((prev) => {
        if (!prev) return prev;
        const next: PrReviewDiscussion = {
          ...prev,
          threads: prev.threads.map((th) =>
            th.id === threadId
              ? { ...th, comments: [...th.comments, newComment] }
              : th,
          ),
        };
        prDiscussionCache.set(`${activeRemoteUrl}::${activePr.number}`, next);
        return next;
      });
    },
    [activeRemoteUrl, activePr],
  );

  const handleToggleResolvePrThread = useCallback(
    async (threadId: string, resolved: boolean) => {
      if (!activeRemoteUrl || !activePr) {
        throw new Error("No active PR");
      }
      const res = await api.setPrReviewThreadResolved(
        activeRemoteUrl,
        threadId,
        resolved,
      );
      setPrDiscussion((prev) => {
        if (!prev) return prev;
        const next: PrReviewDiscussion = {
          ...prev,
          threads: prev.threads.map((th) =>
            th.id === threadId
              ? {
                  ...th,
                  is_resolved: res.is_resolved,
                  resolved_by: res.resolved_by ?? null,
                }
              : th,
          ),
        };
        prDiscussionCache.set(`${activeRemoteUrl}::${activePr.number}`, next);
        return next;
      });
    },
    [activeRemoteUrl, activePr],
  );

  const handleAddPrIssueComment = useCallback(
    async (body: string) => {
      if (!activeRemoteUrl || !activePr) {
        throw new Error("No active PR");
      }
      const created = await api.addPrIssueComment(
        activeRemoteUrl,
        activePr.number,
        body,
      );
      setPrDiscussion((prev) => {
        if (!prev) return prev;
        const next: PrReviewDiscussion = {
          ...prev,
          issue_comments: [...prev.issue_comments, created],
        };
        prDiscussionCache.set(`${activeRemoteUrl}::${activePr.number}`, next);
        return next;
      });
    },
    [activeRemoteUrl, activePr],
  );

  const handleSubmitFullPrReview = useCallback(
    async (
      event: PrReviewSubmitEvent,
      body: string,
      inlineComments: PrNewInlineComment[],
      clearIncludedLocalComments: boolean,
    ) => {
      if (!activeRemoteUrl || !activeOpenPr) {
        throw new Error("No active open PR");
      }
      const commitId =
        activeOpenPr.head_ref_oid ?? prDiscussion?.head_ref_oid ?? null;
      await api.submitPrReview(
        activeRemoteUrl,
        activeOpenPr.number,
        event,
        body,
        inlineComments,
        commitId,
      );
      if (clearIncludedLocalComments && selectedRepoPath) {
        setComments((prev) =>
          prev.filter((c) => c.repoPath !== selectedRepoPath),
        );
        setTrayExpanded(false);
      }
      setPrToast(t.prSubmitReviewSuccess);
      window.setTimeout(() => setPrToast(null), 3500);
      setPrRefreshTrigger((n) => n + 1);
      await fetchPrDiscussion(activeRemoteUrl, activeOpenPr.number, true);
    },
    [
      activeRemoteUrl,
      activeOpenPr,
      prDiscussion?.head_ref_oid,
      selectedRepoPath,
      fetchPrDiscussion,
      t.prSubmitReviewSuccess,
    ],
  );

  const handlePostInlineDraftToPr = useCallback(async () => {
    if (
      !draftAnchor ||
      !selectedFile ||
      !activeRemoteUrl ||
      !activeOpenPr ||
      postingInlineToPr
    ) {
      return;
    }
    const text = draftBody.trim();
    if (!text) return;
    setPostingInlineToPr(true);
    setInlinePrError(null);
    try {
      const normalizedEnd =
        draftAnchor.endLine && draftAnchor.endLine > draftAnchor.lineNumber
          ? draftAnchor.endLine
          : null;
      const inlineComment: PrNewInlineComment = {
        path: selectedFile,
        line: normalizedEnd ?? draftAnchor.lineNumber,
        start_line: normalizedEnd ? draftAnchor.lineNumber : null,
        side: draftAnchor.side === "old" ? "LEFT" : "RIGHT",
        body: text,
      };
      const commitId =
        activeOpenPr.head_ref_oid ?? prDiscussion?.head_ref_oid ?? null;
      await api.submitPrReview(
        activeRemoteUrl,
        activeOpenPr.number,
        "COMMENT",
        "",
        [inlineComment],
        commitId,
      );
      setDraftAnchor(null);
      setDraftBody("");
      setPrToast(t.prSubmitReviewSuccess);
      window.setTimeout(() => setPrToast(null), 3500);
      await fetchPrDiscussion(activeRemoteUrl, activeOpenPr.number, true);
    } catch (err) {
      setInlinePrError(String(err));
    } finally {
      setPostingInlineToPr(false);
    }
  }, [
    draftAnchor,
    draftBody,
    selectedFile,
    activeRemoteUrl,
    activeOpenPr,
    postingInlineToPr,
    prDiscussion?.head_ref_oid,
    fetchPrDiscussion,
    t.prSubmitReviewSuccess,
  ]);

  const handleAskAgentPrThread = useCallback(
    (thread: PrReviewThread) => {
      if (!onAskAgent) return;
      const repoLabel = selectedRepo?.name ?? "repo";
      const prLabel = activePr ? ` (PR #${activePr.number})` : "";
      const endLine = thread.line ?? thread.original_line;
      const startLine = thread.start_line ?? thread.original_start_line;
      const lineStr = endLine
        ? startLine && startLine !== endLine
          ? `L${Math.min(startLine, endLine)}-L${Math.max(startLine, endLine)}`
          : `L${endLine}`
        : "";
      const conv = thread.comments
        .map((c) => `- **@${c.author}**:\n  ${c.body.replace(/\n/g, "\n  ")}`)
        .join("\n");
      const prompt = `Please address this GitHub PR review thread${prLabel} in \`${repoLabel}\` · \`${thread.path}\`${lineStr ? ` (${lineStr})` : ""}:\n\n${conv}\n\nPlease inspect the code and apply the requested fix directly, or explain if a trade-off discussion is needed.`;
      onAskAgent(prompt);
    },
    [onAskAgent, selectedRepo?.name, activePr],
  );

  const prReviewThreadStats = useMemo(() => {
    if (!activePr) return null;
    const threads = prDiscussion?.threads ?? [];
    return {
      unresolved: threads.filter((th) => !th.is_resolved).length,
      total: threads.length,
      conversationCount: prDiscussion?.issue_comments.length ?? 0,
      loading: prDiscussionLoading,
    };
  }, [activePr, prDiscussion, prDiscussionLoading]);

  const prUnresolvedCountByFile = useMemo(() => {
    const map = new Map<string, number>();
    if (!prDiscussion) return map;
    for (const th of prDiscussion.threads) {
      if (th.is_resolved) continue;
      const norm = normalizeRelPath(th.path);
      map.set(norm, (map.get(norm) ?? 0) + 1);
    }
    return map;
  }, [prDiscussion]);

  const currentFilePrThreads = useMemo(() => {
    if (!prDiscussion || !selectedFile) return [];
    const target = normalizeRelPath(selectedFile);
    return prDiscussion.threads.filter(
      (th) => normalizeRelPath(th.path) === target,
    );
  }, [prDiscussion, selectedFile]);

  const renderedDiffLineKeys = useMemo(() => {
    const set = new Set<string>();
    if (!fileDiff) return set;
    for (const hunk of fileDiff.hunks) {
      for (const line of hunk.lines) {
        if (line.old_line !== null) set.add(`LEFT:${line.old_line}`);
        if (line.new_line !== null) set.add(`RIGHT:${line.new_line}`);
      }
    }
    for (const lines of Object.values(expandedGaps)) {
      for (const ex of lines) {
        set.add(`RIGHT:${ex.newLine}`);
      }
    }
    return set;
  }, [fileDiff, expandedGaps]);

  const anchoredPrThreadsForLine = useCallback(
    (oldLine: number | null, newLine: number | null): PrReviewThread[] => {
      if (currentFilePrThreads.length === 0) return [];
      return currentFilePrThreads.filter((th) => {
        if (th.is_outdated || !th.line) return false;
        if (th.diff_side === "LEFT") {
          return oldLine !== null && th.line === oldLine;
        }
        return newLine !== null && th.line === newLine;
      });
    },
    [currentFilePrThreads],
  );

  const unanchoredFilePrThreads = useMemo(() => {
    if (currentFilePrThreads.length === 0) return [];
    return currentFilePrThreads.filter((th) => {
      if (th.is_outdated || !th.line) return true;
      if (viewKind === "full") {
        return th.diff_side === "LEFT";
      }
      const key = `${th.diff_side === "LEFT" ? "LEFT" : "RIGHT"}:${th.line}`;
      return !renderedDiffLineKeys.has(key);
    });
  }, [currentFilePrThreads, viewKind, renderedDiffLineKeys]);

  const currentRepoComments = useMemo(
    () =>
      selectedRepoPath
        ? comments.filter((c) => c.repoPath === selectedRepoPath)
        : [],
    [comments, selectedRepoPath],
  );

  // Load repos for project
  const refreshRepos = useCallback(async () => {
    const reqId = ++reposReqIdRef.current;
    setLoadingRepos(true);
    setError(null);
    try {
      const list = await api.listProjectReviewRepos(projectId);
      if (reqId !== reposReqIdRef.current) return;
      setRepos(list);
      if (list.length === 0) {
        setSelectedRepoPath("");
        setBaseRef("");
        setSummary(null);
        setSelectedFile(null);
      } else {
        setSelectedRepoPath((prev) => {
          const existing = list.find((r) => r.path === prev);
          if (existing) return existing.path;
          return list[0].path;
        });
      }
    } catch (err) {
      if (reqId !== reposReqIdRef.current) return;
      setError(String(err));
    } finally {
      if (reqId === reposReqIdRef.current) {
        setLoadingRepos(false);
      }
    }
  }, [projectId]);

  useEffect(() => {
    setSelectedRepoPath("");
    setBaseRef("");
    setSummary(null);
    setSelectedFile(null);
    setFileDiff(null);
    setFullFile(null);
    setViewKind("diff");
    refreshRepos();
  }, [refreshRepos]);

  // Keep baseRef synchronized when switching repos
  useEffect(() => {
    if (!selectedRepo) return;
    setBaseRef((prev) => {
      if (prev && selectedRepo.available_refs.includes(prev)) return prev;
      return selectedRepo.default_base_ref;
    });
  }, [selectedRepo]);

  // Load reviewed checkboxes from localStorage
  useEffect(() => {
    if (!selectedRepoPath) return;
    try {
      const raw = localStorage.getItem(
        reviewedStorageKey(selectedRepoPath, mode, baseRef),
      );
      if (raw) {
        setReviewedSet(new Set(JSON.parse(raw) as string[]));
      } else {
        setReviewedSet(new Set());
      }
    } catch {
      setReviewedSet(new Set());
    }
  }, [selectedRepoPath, mode, baseRef]);

  const toggleReviewed = (filePath: string) => {
    setReviewedSet((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      if (selectedRepoPath) {
        try {
          localStorage.setItem(
            reviewedStorageKey(selectedRepoPath, mode, baseRef),
            JSON.stringify(Array.from(next)),
          );
        } catch {
          // ignore quota errors
        }
      }
      return next;
    });
  };

  // Load diff summary when repo / mode / baseRef changes
  const refreshSummary = useCallback(async () => {
    if (!selectedRepoPath) return;
    const reqId = ++summaryReqIdRef.current;
    setLoadingSummary(true);
    setError(null);
    try {
      const res = await api.getReviewDiffSummary(
        selectedRepoPath,
        mode,
        baseRef || null,
      );
      if (reqId !== summaryReqIdRef.current) return;
      setSummary(res);
      setSelectedFile((prev) => {
        const pending = pendingJumpFileRef.current;
        if (pending && res.files.some((f) => f.path === pending)) {
          pendingJumpFileRef.current = null;
          return pending;
        }
        if (prev && res.files.some((f) => f.path === prev)) return prev;
        pendingJumpFileRef.current = null;
        return res.files[0]?.path ?? null;
      });
    } catch (err) {
      if (reqId !== summaryReqIdRef.current) return;
      setError(String(err));
      setSummary(null);
    } finally {
      if (reqId === summaryReqIdRef.current) {
        setLoadingSummary(false);
      }
    }
  }, [selectedRepoPath, mode, baseRef]);

  useEffect(() => {
    if (!selectedRepoPath) return;
    refreshSummary();
  }, [selectedRepoPath, mode, baseRef, refreshSummary]);

  // Load diff or full file for selectedFile
  const loadSelectedFileContent = useCallback(
    async (kind: "diff" | "full", file: string | null) => {
      const reqId = ++fileReqIdRef.current;
      if (!selectedRepoPath || !file) {
        setFileDiff(null);
        setFullFile(null);
        setLoadingFile(false);
        return;
      }
      setLoadingFile(true);
      setError(null);
      try {
        if (kind === "diff") {
          const detail = await api.getReviewFileDiff(
            selectedRepoPath,
            file,
            mode,
            baseRef || null,
          );
          if (reqId !== fileReqIdRef.current) return;
          setFileDiff(detail);
        } else {
          const full = await api.readReviewFileFull(
            selectedRepoPath,
            file,
            mode,
            baseRef || null,
          );
          if (reqId !== fileReqIdRef.current) return;
          setFullFile(full);
        }
      } catch (err) {
        if (reqId !== fileReqIdRef.current) return;
        setError(String(err));
      } finally {
        if (reqId === fileReqIdRef.current) {
          setLoadingFile(false);
        }
      }
    },
    [selectedRepoPath, mode, baseRef],
  );

  useEffect(() => {
    loadSelectedFileContent(viewKind, selectedFile);
  }, [viewKind, selectedFile, loadSelectedFileContent]);

  // Auto-refresh when parent signals (e.g. after an Agent turn completes)
  useEffect(() => {
    if (!refreshSignal) return;
    refreshRepos();
    if (selectedRepoPath) {
      refreshSummary();
      if (selectedFile) {
        loadSelectedFileContent(viewKind, selectedFile);
      }
    }
  }, [refreshSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll to target line once fullFile loads
  useEffect(() => {
    if (viewKind !== "full" || !fullFile || !targetLine) return;
    const timer = setTimeout(() => {
      const el = fullFileContainerRef.current?.querySelector<HTMLElement>(
        `[data-line="${targetLine}"]`,
      );
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [viewKind, fullFile, targetLine]);

  // Scroll to target line once fileDiff loads (e.g., jumping to an inline comment)
  useEffect(() => {
    if (viewKind !== "diff" || !fileDiff || !targetLine) return;
    if (selectedFile && fileDiff.path !== selectedFile) return;
    const timer = setTimeout(() => {
      const container = diffContainerRef.current;
      if (!container) return;
      const primaryAttr =
        targetSide === "old" ? "data-old-line" : "data-new-line";
      const fallbackAttr =
        targetSide === "old" ? "data-new-line" : "data-old-line";
      const el =
        container.querySelector<HTMLElement>(`[${primaryAttr}="${targetLine}"]`) ??
        container.querySelector<HTMLElement>(`[${fallbackAttr}="${targetLine}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 40);
    return () => clearTimeout(timer);
  }, [viewKind, fileDiff, selectedFile, targetLine, targetSide]);

  const jumpToFullFile = (lineNo?: number | null) => {
    setTargetLine(lineNo && lineNo > 0 ? lineNo : 1);
    setViewKind("full");
  };

  const filteredFiles = useMemo(() => {
    if (!summary) return [] as DiffFileEntry[];
    const q = fileFilter.trim().toLowerCase();
    if (!q) return summary.files;
    return summary.files.filter((f) => f.path.toLowerCase().includes(q));
  }, [summary, fileFilter]);

  const reviewedCount = useMemo(() => {
    if (!summary) return 0;
    return summary.files.filter((f) => reviewedSet.has(f.path)).length;
  }, [summary, reviewedSet]);

  const changedLineSet = useMemo(
    () => new Set(fullFile?.changed_lines ?? []),
    [fullFile],
  );

  const fullFileLines = useMemo(
    () => (fullFile ? fullFile.content.split("\n") : []),
    [fullFile],
  );

  const detectedLang = useMemo(
    () => detectLanguageFromPath(selectedFile),
    [selectedFile],
  );

  const langLabel = useMemo(
    () => (selectedFile ? displayLanguageLabel(null, selectedFile) : ""),
    [selectedFile],
  );

  const highlightedFullLines = useMemo(
    () => highlightLines(fullFileLines, detectedLang),
    [fullFileLines, detectedLang],
  );

  const highlightedHunks = useMemo(() => {
    if (!fileDiff) return [] as string[][];
    return fileDiff.hunks.map((hunk) => highlightHunkLines(hunk, detectedLang));
  }, [fileDiff, detectedLang]);

  const fileCommentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of comments) {
      if (c.repoPath === selectedRepoPath) {
        counts.set(c.filePath, (counts.get(c.filePath) ?? 0) + 1);
      }
    }
    return counts;
  }, [comments, selectedRepoPath]);

  const currentFileComments = useMemo(() => {
    if (!selectedFile) return [] as ReviewComment[];
    return comments.filter(
      (c) => c.repoPath === selectedRepoPath && c.filePath === selectedFile,
    );
  }, [comments, selectedRepoPath, selectedFile]);

  const openCommentComposer = (
    side: CommentSide,
    lineNumber: number,
    lineContent: string,
    shiftKey = false,
  ) => {
    if (
      shiftKey &&
      draftAnchor &&
      !draftAnchor.editingId &&
      draftAnchor.side === side
    ) {
      const lo = Math.min(draftAnchor.lineNumber, lineNumber);
      const hi = Math.max(draftAnchor.lineNumber, lineNumber);
      setDraftAnchor({
        side,
        lineNumber: lo,
        endLine: hi > lo ? hi : undefined,
        lineContent: draftAnchor.lineContent,
      });
      return;
    }
    setDraftAnchor({ side, lineNumber, lineContent });
    setDraftBody("");
  };

  const openEditComment = (comment: ReviewComment) => {
    setDraftAnchor({
      side: comment.side,
      lineNumber: comment.lineNumber,
      endLine: comment.endLine,
      lineContent: comment.lineContent,
      editingId: comment.id,
    });
    setDraftBody(comment.body);
  };

  const isLineInDraftRange = (side: CommentSide, lineNo: number | null) => {
    if (!draftAnchor || lineNo === null) return false;
    const sideMatches =
      draftAnchor.side === side ||
      ((draftAnchor.side === "new" || draftAnchor.side === "full") &&
        (side === "new" || side === "full"));
    if (!sideMatches) return false;
    const hi = draftAnchor.endLine ?? draftAnchor.lineNumber;
    return lineNo >= draftAnchor.lineNumber && lineNo <= hi;
  };

  const saveDraftComment = () => {
    if (!draftAnchor || !selectedRepo || !selectedFile) return;
    const text = draftBody.trim();
    if (!text) return;
    const normalizedEnd =
      draftAnchor.endLine && draftAnchor.endLine > draftAnchor.lineNumber
        ? draftAnchor.endLine
        : undefined;
    if (draftAnchor.editingId) {
      setComments((prev) =>
        prev.map((c) =>
          c.id === draftAnchor.editingId
            ? { ...c, body: text, endLine: normalizedEnd }
            : c,
        ),
      );
    } else {
      const next: ReviewComment = {
        id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        repoName: selectedRepo.name,
        repoPath: selectedRepo.path,
        filePath: selectedFile,
        side: draftAnchor.side,
        lineNumber: draftAnchor.lineNumber,
        endLine: normalizedEnd,
        lineContent: draftAnchor.lineContent,
        body: text,
        createdAt: Date.now(),
      };
      setComments((prev) => [...prev, next]);
    }
    setDraftAnchor(null);
    setDraftBody("");
  };

  const deleteComment = (id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id));
    if (draftAnchor?.editingId === id) {
      setDraftAnchor(null);
      setDraftBody("");
    }
  };

  const jumpToComment = (comment: ReviewComment) => {
    pendingJumpFileRef.current = comment.filePath;
    if (comment.repoPath !== selectedRepoPath) {
      setSelectedRepoPath(comment.repoPath);
    }
    setSelectedFile(comment.filePath);
    setTargetSide(comment.side);
    setTargetLine(comment.lineNumber);
    if (comment.side === "full") {
      setViewKind("full");
    } else {
      setViewKind("diff");
    }
    setTrayExpanded(false);
  };

  const handleSendAllComments = () => {
    if (!onAskAgent || comments.length === 0) return;
    const grouped = new Map<string, ReviewComment[]>();
    for (const c of comments) {
      const key = `${c.repoName}::${c.filePath}`;
      const list = grouped.get(key) ?? [];
      list.push(c);
      grouped.set(key, list);
    }

    const sections: string[] = [];
    for (const [, list] of grouped.entries()) {
      const first = list[0];
      const sorted = [...list].sort((a, b) => a.lineNumber - b.lineNumber);
      const items = sorted.map((c) => {
        const sideLabel = c.side === "old" ? " (old)" : "";
        const lineLabel =
          c.endLine && c.endLine > c.lineNumber
            ? `Lines ${c.lineNumber}-${c.endLine}`
            : `Line ${c.lineNumber}`;
        const snippet = c.lineContent.trim();
        const snippetPart = snippet ? ` — \`${snippet.slice(0, 120)}\`` : "";
        return `- **${lineLabel}${sideLabel}**${snippetPart}\n  ${c.body.replace(/\n/g, "\n  ")}`;
      });
      sections.push(`### \`${first.repoName}\` · \`${first.filePath}\`\n${items.join("\n")}`);
    }

    const prompt = `Please address these ${comments.length} inline code review comment(s):\n\n${sections.join("\n\n")}\n\nPlease apply the requested fixes directly where clear, or explain if any item needs trade-off discussion.`;
    onAskAgent(prompt);
    setTrayExpanded(false);
  };

  const jumpHunk = useCallback(
    (direction: "next" | "prev") => {
      if (!fileDiff || fileDiff.hunks.length === 0) return;
      const total = fileDiff.hunks.length;
      const nextIdx =
        direction === "next"
          ? (activeHunkIdx + 1) % total
          : (activeHunkIdx - 1 + total) % total;
      setActiveHunkIdx(nextIdx);
      const el = diffContainerRef.current?.querySelector(
        `[data-hunk-index="${nextIdx}"]`,
      );
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    },
    [fileDiff, activeHunkIdx],
  );

  const jumpChangedLine = (direction: "next" | "prev") => {
    if (!fullFile || fullFile.changed_lines.length === 0) return;
    const sorted = fullFile.changed_lines;
    const current = targetLine ?? 0;
    let nextLine: number;
    if (direction === "next") {
      nextLine = sorted.find((n) => n > current) ?? sorted[0];
    } else {
      const prevs = sorted.filter((n) => n < current);
      nextLine =
        prevs.length > 0 ? prevs[prevs.length - 1] : sorted[sorted.length - 1];
    }
    setTargetLine(nextLine);
  };

  const shortcutsRef = useRef({
    filteredFiles,
    selectedFile,
    viewKind,
    targetLine,
    jumpChangedLine,
    jumpHunk,
    jumpToFullFile,
    toggleReviewed,
  });
  shortcutsRef.current = {
    filteredFiles,
    selectedFile,
    viewKind,
    targetLine,
    jumpChangedLine,
    jumpHunk,
    jumpToFullFile,
    toggleReviewed,
  };

  // Review keyboard shortcuts: j/k switch files, n/p jump hunk/change, f toggle diff/full, r toggle reviewed.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (document.querySelector('[role="dialog"], .fixed.inset-0')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const cur = shortcutsRef.current;
      if (e.key === "j" || e.key === "k") {
        if (cur.filteredFiles.length === 0) return;
        e.preventDefault();
        const curIdx = cur.filteredFiles.findIndex(
          (f) => f.path === cur.selectedFile,
        );
        const nextIdx =
          e.key === "j"
            ? curIdx < 0
              ? 0
              : (curIdx + 1) % cur.filteredFiles.length
            : curIdx <= 0
              ? cur.filteredFiles.length - 1
              : curIdx - 1;
        setSelectedFile(cur.filteredFiles[nextIdx].path);
        setTargetLine(null);
      } else if (e.key === "n" || e.key === "p") {
        e.preventDefault();
        const dir = e.key === "n" ? "next" : "prev";
        if (cur.viewKind === "full") {
          cur.jumpChangedLine(dir);
        } else {
          cur.jumpHunk(dir);
        }
      } else if (e.key === "f" && cur.selectedFile) {
        e.preventDefault();
        if (cur.viewKind === "diff") {
          cur.jumpToFullFile(cur.targetLine ?? 1);
        } else {
          setViewKind("diff");
        }
      } else if (e.key === "r" && cur.selectedFile) {
        e.preventDefault();
        cur.toggleReviewed(cur.selectedFile);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const fileTree = useMemo(() => buildFileTree(filteredFiles), [filteredFiles]);

  const handleExpandContext = async (
    gapKey: string,
    gapStart: number,
    gapEnd: number,
    oldOffset: number,
  ) => {
    if (!selectedRepoPath || !selectedFile || gapEnd < gapStart) return;
    setExpandingGapKey(gapKey);
    try {
      let source = fullFile;
      if (!source || source.path !== selectedFile) {
        source = await api.readReviewFileFull(
          selectedRepoPath,
          selectedFile,
          mode,
          baseRef || null,
        );
        setFullFile(source);
      }
      if (source.binary) return;
      const allLines = source.content.split("\n");
      const safeStart = Math.max(1, gapStart);
      const safeEnd = Math.min(allLines.length, gapEnd);
      if (safeEnd < safeStart) return;
      const rawSlice = allLines.slice(safeStart - 1, safeEnd);
      const htmlSlice = detectedLang
        ? highlightLines(rawSlice, detectedLang)
        : rawSlice.map((l) => escapeHtml(l));
      const built: ExpandedContextLine[] = rawSlice.map((text, idx) => {
        const newLine = safeStart + idx;
        const oldLine = newLine + oldOffset;
        return {
          oldLine: oldLine >= 1 ? oldLine : null,
          newLine,
          text,
          html: htmlSlice[idx] ?? escapeHtml(text),
        };
      });
      setExpandedGaps((prev) => ({ ...prev, [gapKey]: built }));
    } catch (err) {
      setError(String(err));
    } finally {
      setExpandingGapKey(null);
    }
  };

  const renderInlineCommentCards = (
    matched: ReviewComment[],
    colSpan: number,
    isComposingHere: boolean,
    matchedPrThreads: PrReviewThread[] = [],
  ) => {
    if (
      matched.length === 0 &&
      matchedPrThreads.length === 0 &&
      !isComposingHere
    ) {
      return null;
    }
    return (
      <tr className="bg-slate-900/80">
        <td colSpan={colSpan} className="border-y border-slate-800 px-3 py-2 font-sans">
          <div className="space-y-2">
            {matchedPrThreads.map((thread) => (
              <PrThreadCard
                key={thread.id}
                thread={thread}
                onReply={handleReplyPrThread}
                onToggleResolve={handleToggleResolvePrThread}
                onAskAgent={onAskAgent ? handleAskAgentPrThread : undefined}
                t={t}
              />
            ))}

            {matched.map((c) => {
              const isEditingThis = draftAnchor?.editingId === c.id;
              if (isEditingThis) return null;
              return (
                <div
                  key={c.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-indigo-500/35 bg-indigo-950/35 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center gap-1.5 text-[10px] font-medium text-indigo-300">
                      <MessageSquare className="h-3 w-3" />
                      <span>
                        {formatLineRange(c.lineNumber, c.endLine)}
                        {c.side === "old" ? ` (${t.reviewOldSide})` : ""}
                      </span>
                    </div>
                    <div className="whitespace-pre-wrap break-words text-slate-100">
                      {c.body}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditComment(c)}
                      title={t.reviewEditComment}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteComment(c.id)}
                      title={t.reviewDeleteComment}
                      className="rounded p-1 text-slate-400 hover:bg-rose-950/60 hover:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}

            {isComposingHere && draftAnchor && (
              <div className="rounded-lg border border-indigo-500/50 bg-slate-950 p-2.5 shadow-sm">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-indigo-300">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <MessageSquarePlus className="h-3.5 w-3.5" />
                      {formatLineRange(draftAnchor.lineNumber, draftAnchor.endLine)}
                      {draftAnchor.side === "old" ? ` (${t.reviewOldSide})` : ""}
                    </span>
                    <label className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                      <span>{t.reviewEndLine}:</span>
                      <input
                        type="number"
                        min={draftAnchor.lineNumber}
                        value={draftAnchor.endLine ?? ""}
                        placeholder={String(draftAnchor.lineNumber)}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          setDraftAnchor((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  endLine:
                                    Number.isFinite(v) && v > prev.lineNumber
                                      ? v
                                      : undefined,
                                }
                              : null,
                          );
                        }}
                        className="w-16 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 focus:border-indigo-500 focus:outline-none"
                      />
                    </label>
                    <span className="text-[10px] text-slate-500">
                      {t.reviewRangeHint}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftAnchor(null);
                      setDraftBody("");
                    }}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <textarea
                  autoFocus
                  rows={2}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setDraftAnchor(null);
                      setDraftBody("");
                    } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      saveDraftComment();
                    }
                  }}
                  placeholder={t.reviewCommentPlaceholder}
                  className="w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                {inlinePrError && (
                  <div className="mt-1.5 rounded border border-rose-500/35 bg-rose-950/40 px-2 py-1 text-[11px] text-rose-300">
                    {inlinePrError}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={postingInlineToPr}
                    onClick={() => {
                      setDraftAnchor(null);
                      setDraftBody("");
                      setInlinePrError(null);
                    }}
                    className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-45"
                  >
                    {t.cancel}
                  </button>
                  {activeOpenPr && !draftAnchor.editingId && (
                    <button
                      type="button"
                      disabled={!draftBody.trim() || postingInlineToPr}
                      onClick={() => void handlePostInlineDraftToPr()}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-600/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-600/35 disabled:opacity-45 cursor-pointer"
                    >
                      {postingInlineToPr ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Send className="h-3 w-3" />
                      )}
                      {postingInlineToPr
                        ? t.prPostingInline
                        : t.prPostInlineNow}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!draftBody.trim() || postingInlineToPr}
                    onClick={saveDraftComment}
                    className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
                  >
                    <Check className="h-3 w-3" />
                    {draftAnchor.editingId
                      ? t.reviewUpdateComment
                      : t.reviewSaveComment}
                  </button>
                </div>
              </div>
            )}
          </div>
        </td>
      </tr>
    );
  };

  const handleAskAboutFile = () => {
    if (!onAskAgent || !selectedRepo || !selectedFile) return;
    onAskAgent(
      `Please review \`${selectedFile}\` in repository \`${selectedRepo.name}\` (branch \`${selectedRepo.branch}\`, diff mode \`${mode}\` vs \`${baseRef || selectedRepo.default_base_ref}\`). Check for correctness bugs, edge cases, and maintainability.`,
    );
  };

  const handleSendFileDiffToPeer = () => {
    if (!onSendDiffToPeer || !selectedRepo || !selectedFile) return;
    const hunksText = fileDiff?.hunks
      ? fileDiff.hunks
          .map((h) => {
            const lines = h.lines
              .map((l) => {
                const prefix =
                  l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ";
                return `${prefix}${l.content}`;
              })
              .join("\n");
            return `${h.header}\n${lines}`;
          })
          .join("\n")
      : "";
    const capped = hunksText.split("\n").slice(0, 120).join("\n");
    const payload = [
      `Please review my diff in \`${selectedFile}\` (repo \`${selectedRepo.name}\`, branch \`${selectedRepo.branch}\`, vs \`${baseRef || selectedRepo.default_base_ref}\`):`,
      capped ? `\n\`\`\`diff\n${capped}\n\`\`\`` : "",
      "\nCheck for API/contract compatibility, bugs, and edge cases.",
    ]
      .filter(Boolean)
      .join("\n");
    onSendDiffToPeer(payload);
  };

  const handleAskAboutHunk = (hunk: DiffHunk) => {
    if (!onAskAgent || !selectedRepo || !selectedFile) return;
    const preview = hunk.lines
      .slice(0, 40)
      .map((l) => {
        const prefix = l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ";
        return `${prefix}${l.content}`;
      })
      .join("\n");
    onAskAgent(
      `Please review this diff hunk in \`${selectedFile}\` (${selectedRepo.name}, around line ${hunk.new_start}):\n\n\`\`\`diff\n${hunk.header}\n${preview}\n\`\`\`\n\nAre there any bugs, subtle regressions, or cleaner ways to write this?`,
    );
  };

  const handleCopyFullFile = () => {
    if (!fullFile) return;
    void copyTextToClipboard(fullFile.content).then((ok) => {
      if (!ok) return;
      setCopiedFull(true);
      setTimeout(() => setCopiedFull(false), 1500);
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-100">
      {/* Top Bar: Repo selector, Diff Mode, Base Ref, Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
            <select
              value={selectedRepoPath}
              onChange={(e) => {
                setSelectedRepoPath(e.target.value);
                setViewKind("diff");
                setTargetLine(null);
              }}
              disabled={loadingRepos || repos.length === 0}
              className="max-w-[230px] rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-medium text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {repos.length === 0 ? (
                <option value="">{t.reviewNoRepos}</option>
              ) : (
                repos.map((r) => (
                  <option key={r.path} value={r.path}>
                    {r.name} ({r.branch})
                    {r.is_worktree ? " · wt" : ""}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Mode tabs */}
          <div className="flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
            {(
              [
                ["vs_base", t.reviewModeVsBase],
                ["working_tree", t.reviewModeWorking],
                ["committed", t.reviewModeCommitted],
              ] as Array<[DiffMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  mode === m
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Base ref selector */}
          {mode !== "working_tree" && selectedRepo && (
            <div className="flex items-center gap-1 text-xs">
              <span className="text-slate-400">{t.reviewBase}:</span>
              <BaseRefDropdown
                value={baseRef}
                options={selectedRepo.available_refs}
                onChange={setBaseRef}
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {summary && (
            <div className="flex items-center gap-2 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px]">
              <span className="text-slate-300">
                {summary.files.length} {t.reviewFiles}
              </span>
              <span className="font-mono text-emerald-300">
                +{summary.total_additions}
              </span>
              <span className="font-mono text-rose-300">
                -{summary.total_deletions}
              </span>
              {summary.files.length > 0 && (
                <span className="text-slate-400">
                  · {reviewedCount}/{summary.files.length} ✓
                </span>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowFileList((s) => !s)}
            title={t.reviewToggleFilePane}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
          >
            {showFileList ? (
              <PanelLeftClose className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            )}
            {!compact && (showFileList ? t.reviewHideFiles : t.reviewShowFiles)}
          </button>

          <button
            type="button"
            onClick={async () => {
              await refreshRepos();
              if (selectedRepoPath) {
                await refreshSummary();
              }
            }}
            title={t.refresh}
            className="rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-slate-100"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                loadingRepos || loadingSummary ? "animate-spin" : ""
              }`}
            />
          </button>
        </div>
      </div>

      {/* Repo metadata strip */}
      {selectedRepo && (
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-800/80 bg-slate-950/80 px-3 py-1.5 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1 font-mono text-slate-200">
            <GitCommitHorizontal className="h-3.5 w-3.5 text-indigo-400" />
            {selectedRepo.branch}
          </span>
          {selectedRepo.is_worktree && (
            <span className="rounded border border-indigo-500/35 bg-indigo-950/60 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
              worktree
            </span>
          )}
          <span>
            ↑{selectedRepo.ahead} / ↓{selectedRepo.behind}
          </span>
          <span className="truncate font-mono text-slate-400">
            {selectedRepo.path}
          </span>
        </div>
      )}

      {/* Current branch GitHub PR status bar (only when repo has remote_url & enabled) */}
      <BranchPrStatusBar
        repo={selectedRepo}
        enabled={prStatusEnabled}
        reviewPollMinutes={prReviewPollMinutes}
        refreshTrigger={prRefreshTrigger}
        onPrLookupChange={setPrLookup}
        onManualRefresh={handleRefreshPrDiscussion}
        reviewThreadStats={prReviewThreadStats}
        discussionOpen={prDiscussionOpen}
        onToggleDiscussion={() => setPrDiscussionOpen((v) => !v)}
        onOpenSubmitReview={
          activeOpenPr ? () => setSubmitPrReviewOpen(true) : undefined
        }
        t={t}
      />

      {prToast && (
        <div className="border-b border-emerald-500/40 bg-emerald-950/60 px-3 py-1.5 text-xs font-medium text-emerald-200">
          {prToast}
        </div>
      )}

      {prDiscussionOpen && activePr && (
        <PrDiscussionDrawer
          pr={activePr}
          discussion={prDiscussion}
          loading={prDiscussionLoading}
          error={prDiscussionError}
          onRefresh={handleRefreshPrDiscussion}
          onClose={() => setPrDiscussionOpen(false)}
          onOpenSubmitReview={
            activeOpenPr ? () => setSubmitPrReviewOpen(true) : undefined
          }
          onJumpToFile={(path, line) => {
            const norm = normalizeRelPath(path);
            const matched = summary?.files.find(
              (f) => normalizeRelPath(f.path) === norm,
            );
            setSelectedFile(matched ? matched.path : norm);
            setTargetLine(line ?? null);
          }}
          onReplyThread={handleReplyPrThread}
          onToggleResolveThread={handleToggleResolvePrThread}
          onAddIssueComment={handleAddPrIssueComment}
          onAskAgentThread={onAskAgent ? handleAskAgentPrThread : undefined}
          t={t}
        />
      )}

      {error && (
        <div className="border-b border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Body: Left changed files list + Right diff/full-file viewer */}
      {repos.length === 0 && !loadingRepos ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <GitBranch className="mb-3 h-8 w-8 text-slate-500" />
          <p className="text-sm font-medium text-slate-200">
            {t.reviewNoReposTitle}
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-400">
            {t.reviewNoReposHint}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Changed files sidebar */}
          {showFileList && (
            <>
              <div
                style={{ width: filePaneWidth }}
                className="flex shrink-0 flex-col border-r border-slate-800 bg-slate-900/50"
              >
                <div className="flex items-center gap-1.5 border-b border-slate-800 p-2">
                  <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      value={fileFilter}
                      onChange={(e) => setFileFilter(e.target.value)}
                      placeholder={t.reviewFilterFiles}
                      className="w-full rounded-md border border-slate-700 bg-slate-950 py-1 pr-2 pl-7 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex shrink-0 rounded-md border border-slate-700 bg-slate-950 p-0.5">
                    <button
                      type="button"
                      onClick={() => setAndPersistFileListMode("tree")}
                      title={t.reviewListTree}
                      className={`rounded p-1 transition ${
                        fileListMode === "tree"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <FolderTree className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setAndPersistFileListMode("flat")}
                      title={t.reviewListFlat}
                      className={`rounded p-1 transition ${
                        fileListMode === "flat"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                  {loadingSummary && !summary ? (
                    <div className="p-4 text-center text-xs text-slate-400">
                      {t.loading}
                    </div>
                  ) : filteredFiles.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-400">
                      {t.reviewCleanTree}
                    </div>
                  ) : fileListMode === "flat" ? (
                    filteredFiles.map((f) => {
                      const active = selectedFile === f.path;
                      const reviewed = reviewedSet.has(f.path);
                      const badge = statusBadgeMeta(f.status);
                      const { dir, file } = splitDirAndFile(f.path);
                      return (
                        <div
                          key={f.path}
                          className={`group flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
                            active
                              ? "bg-indigo-600/20 border border-indigo-500/40 text-slate-100"
                              : "border border-transparent text-slate-300 hover:bg-slate-800/70"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleReviewed(f.path);
                            }}
                            title={t.reviewMarkReviewed}
                            className="mt-0.5 shrink-0 text-slate-400 hover:text-emerald-300"
                          >
                            {reviewed ? (
                              <CheckSquare className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Square className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedFile(f.path);
                              setTargetLine(null);
                            }}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                              <span
                                className={`truncate font-medium ${
                                  reviewed
                                    ? "text-slate-400 line-through"
                                    : "text-slate-100"
                                }`}
                              >
                                {file}
                              </span>
                            </div>
                            {dir && (
                              <div className="mt-0.5 truncate pl-5 font-mono text-[10px] text-slate-400">
                                {dir}
                              </div>
                            )}
                            <div className="mt-0.5 flex items-center gap-2 pl-5 font-mono text-[10px]">
                              {f.binary ? (
                                <span className="text-slate-400">binary</span>
                              ) : (
                                <>
                                  {f.additions > 0 && (
                                    <span className="text-emerald-300">
                                      +{f.additions}
                                    </span>
                                  )}
                                  {f.deletions > 0 && (
                                    <span className="text-rose-300">
                                      -{f.deletions}
                                    </span>
                                  )}
                                  {(fileCommentCounts.get(f.path) ?? 0) > 0 && (
                                    <span className="inline-flex items-center gap-0.5 rounded border border-indigo-500/40 bg-indigo-950/70 px-1 py-0 text-[10px] font-medium text-indigo-300">
                                      <MessageSquare className="h-2.5 w-2.5" />
                                      {fileCommentCounts.get(f.path)}
                                    </span>
                                  )}
                                  {(prUnresolvedCountByFile.get(
                                    normalizeRelPath(f.path),
                                  ) ?? 0) > 0 && (
                                    <span
                                      title={t.prThreadsBadge}
                                      className="inline-flex items-center gap-0.5 rounded border border-sky-500/45 bg-sky-950/70 px-1 py-0 text-[10px] font-medium text-sky-300"
                                    >
                                      PR{" "}
                                      {prUnresolvedCountByFile.get(
                                        normalizeRelPath(f.path),
                                      )}
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                          </button>
                        </div>
                      );
                    })
                  ) : (
                    (() => {
                      const renderTreeNodes = (
                        nodes: FileTreeNode[],
                        depth: number,
                      ): React.ReactNode =>
                        nodes.map((node) => {
                          if (node.kind === "dir") {
                            const collapsed = collapsedDirs.has(node.fullPath);
                            return (
                              <div key={`dir:${node.fullPath}`}>
                                <button
                                  type="button"
                                  onClick={() => toggleDirCollapsed(node.fullPath)}
                                  style={{ paddingLeft: 6 + depth * 12 }}
                                  className="flex w-full items-center gap-1 rounded-md py-1 pr-2 text-left text-[11px] font-medium text-slate-300 hover:bg-slate-800/60"
                                >
                                  {collapsed ? (
                                    <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                                  )}
                                  {collapsed ? (
                                    <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                                  ) : (
                                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />
                                  )}
                                  <span className="truncate font-mono">
                                    {node.name}
                                  </span>
                                </button>
                                {!collapsed &&
                                  renderTreeNodes(node.children, depth + 1)}
                              </div>
                            );
                          }
                          const f = node.file;
                          const active = selectedFile === f.path;
                          const reviewed = reviewedSet.has(f.path);
                          const badge = statusBadgeMeta(f.status);
                          const commentCount = fileCommentCounts.get(f.path) ?? 0;
                          return (
                            <div
                              key={f.path}
                              style={{ paddingLeft: 6 + depth * 12 }}
                              className={`group flex items-center gap-1.5 rounded-md py-1 pr-2 text-xs transition ${
                                active
                                  ? "bg-indigo-600/20 border border-indigo-500/40 text-slate-100"
                                  : "border border-transparent text-slate-300 hover:bg-slate-800/70"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleReviewed(f.path);
                                }}
                                title={t.reviewMarkReviewed}
                                className="shrink-0 text-slate-400 hover:text-emerald-300"
                              >
                                {reviewed ? (
                                  <CheckSquare className="h-3.5 w-3.5 text-emerald-400" />
                                ) : (
                                  <Square className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedFile(f.path);
                                  setTargetLine(null);
                                }}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                  <span
                                    className={`truncate font-medium ${
                                      reviewed
                                        ? "text-slate-400 line-through"
                                        : "text-slate-100"
                                    }`}
                                  >
                                    {node.name}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 pl-5 font-mono text-[10px]">
                                  {f.binary ? (
                                    <span className="text-slate-400">binary</span>
                                  ) : (
                                    <>
                                      {f.additions > 0 && (
                                        <span className="text-emerald-300">
                                          +{f.additions}
                                        </span>
                                      )}
                                      {f.deletions > 0 && (
                                        <span className="text-rose-300">
                                          -{f.deletions}
                                        </span>
                                      )}
                                      {commentCount > 0 && (
                                        <span className="inline-flex items-center gap-0.5 rounded border border-indigo-500/40 bg-indigo-950/70 px-1 py-0 text-[10px] font-medium text-indigo-300">
                                          <MessageSquare className="h-2.5 w-2.5" />
                                          {commentCount}
                                        </span>
                                      )}
                                      {(prUnresolvedCountByFile.get(
                                        normalizeRelPath(f.path),
                                      ) ?? 0) > 0 && (
                                        <span
                                          title={t.prThreadsBadge}
                                          className="inline-flex items-center gap-0.5 rounded border border-sky-500/45 bg-sky-950/70 px-1 py-0 text-[10px] font-medium text-sky-300"
                                        >
                                          PR{" "}
                                          {prUnresolvedCountByFile.get(
                                            normalizeRelPath(f.path),
                                          )}
                                        </span>
                                      )}
                                    </>
                                  )}
                                </div>
                              </button>
                            </div>
                          );
                        });
                      return renderTreeNodes(fileTree, 0);
                    })()
                  )}
                </div>
                <div className="border-t border-slate-800 px-2.5 py-1.5 text-[10px] text-slate-500">
                  {t.reviewShortcutsHint}
                </div>
              </div>
              {/* Draggable file sidebar resize handle */}
              <div
                role="separator"
                aria-orientation="vertical"
                title={t.wsResizeSplitHint}
                onPointerDown={handleFilePanePointerDown}
                onDoubleClick={() => {
                  setFilePaneWidth(248);
                  try {
                    localStorage.setItem("helena.review.filePaneWidth", "248");
                  } catch {
                    // ignore
                  }
                }}
                className={`w-1 shrink-0 cursor-col-resize transition-colors ${
                  draggingFilePane
                    ? "bg-indigo-500"
                    : "bg-slate-800/60 hover:bg-indigo-500/70"
                }`}
              />
            </>
          )}

          {/* Main Diff / Full File Viewer */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
            {!selectedFile ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-slate-400">
                <FileDiff className="mb-2 h-7 w-7 text-slate-500" />
                {summary && summary.files.length === 0
                  ? t.reviewCleanTree
                  : t.reviewSelectFile}
              </div>
            ) : (
              <>
                {/* File action header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {viewKind === "full" && (
                      <button
                        type="button"
                        onClick={() => setViewKind("diff")}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        {t.reviewBackToDiff}
                      </button>
                    )}
                    <span className="truncate font-mono text-xs font-semibold text-slate-100">
                      {selectedFile}
                    </span>
                    {langLabel && (
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {langLabel}
                      </span>
                    )}
                    {fullFile?.from_base_ref && viewKind === "full" && (
                      <span className="rounded border border-rose-500/40 bg-rose-950/60 px-1.5 py-0.5 text-[10px] text-rose-300">
                        {t.reviewDeletedFromBase}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedRepoPath && selectedFile && (
                      <OpenInMenu
                        path={`${selectedRepoPath.replace(/[\\/]+$/, "")}/${selectedFile}`}
                        line={targetLine}
                        t={t}
                        compact
                        onOpenEmbeddedTerminal={onOpenEmbeddedTerminal}
                        onError={(e) => setError(e)}
                      />
                    )}
                    {/* Diff vs Full File toggle */}
                    <div className="flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setViewKind("diff")}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
                          viewKind === "diff"
                            ? "bg-indigo-600 text-white"
                            : "text-slate-300 hover:text-slate-100"
                        }`}
                      >
                        <FileDiff className="h-3 w-3" />
                        {t.reviewDiffTab}
                      </button>
                      <button
                        type="button"
                        onClick={() => jumpToFullFile(targetLine ?? 1)}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
                          viewKind === "full"
                            ? "bg-indigo-600 text-white"
                            : "text-slate-300 hover:text-slate-100"
                        }`}
                      >
                        <FileCode2 className="h-3 w-3" />
                        {t.reviewFullFileTab}
                      </button>
                    </div>

                    {viewKind === "diff" && (
                      <div className="flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setDiffLayout("unified")}
                          title={t.reviewUnified}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                            diffLayout === "unified"
                              ? "bg-slate-700 text-slate-100"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <Rows3 className="h-3 w-3" />
                          {t.reviewUnified}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDiffLayout("split")}
                          title={t.reviewSplit}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                            diffLayout === "split"
                              ? "bg-slate-700 text-slate-100"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <Columns2 className="h-3 w-3" />
                          {t.reviewSplit}
                        </button>
                      </div>
                    )}

                    {viewKind === "full" && fullFile && (
                      <>
                        {fullFile.changed_lines.length > 0 && (
                          <div className="flex items-center gap-0.5 rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => jumpChangedLine("prev")}
                              title={t.reviewPrevChange}
                              className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </button>
                            <span className="px-1 text-[10px] text-emerald-300">
                              {fullFile.changed_lines.length} {t.reviewChangedLines}
                            </span>
                            <button
                              type="button"
                              onClick={() => jumpChangedLine("next")}
                              title={t.reviewNextChange}
                              className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                        <input
                          value={inFileQuery}
                          onChange={(e) => setInFileQuery(e.target.value)}
                          placeholder={t.reviewFindInFile}
                          className="w-32 rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleCopyFullFile}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                        >
                          {copiedFull ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copiedFull ? t.copied : t.copy}
                        </button>
                      </>
                    )}

                    {onSendDiffToPeer && (
                      <button
                        type="button"
                        onClick={handleSendFileDiffToPeer}
                        className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-950/60 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-900/60"
                      >
                        <Network className="h-3.5 w-3.5" />
                        {t.reviewSendToPeer}
                      </button>
                    )}

                    {onAskAgent && (
                      <button
                        type="button"
                        onClick={handleAskAboutFile}
                        className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-950/70 px-2.5 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-900/70"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                        {t.reviewAskAgent}
                      </button>
                    )}
                  </div>
                </div>

                {/* Content pane */}
                {!loadingFile && unanchoredFilePrThreads.length > 0 && (
                  <div className="border-b border-amber-500/30 bg-slate-900/90 px-3 py-1.5 font-sans">
                    <button
                      type="button"
                      onClick={() => setUnanchoredPrOpen((v) => !v)}
                      className="flex w-full items-center justify-between gap-2 text-left text-[11px] font-medium text-amber-300 hover:text-amber-200 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {unanchoredPrOpen ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        {t.prUnanchoredThreadsTitle} (
                        {unanchoredFilePrThreads.length})
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {
                          unanchoredFilePrThreads.filter((th) => !th.is_resolved)
                            .length
                        }{" "}
                        {t.prThreadsUnresolved}
                      </span>
                    </button>
                    {unanchoredPrOpen && (
                      <div className="mt-2 space-y-2">
                        {unanchoredFilePrThreads.map((thread) => (
                          <PrThreadCard
                            key={thread.id}
                            thread={thread}
                            onReply={handleReplyPrThread}
                            onToggleResolve={handleToggleResolvePrThread}
                            onAskAgent={
                              onAskAgent ? handleAskAgentPrThread : undefined
                            }
                            t={t}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {loadingFile ? (
                  <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
                    {t.loading}
                  </div>
                ) : viewKind === "diff" ? (
                  <div
                    ref={diffContainerRef}
                    className="flex-1 overflow-auto font-mono text-xs"
                  >
                    {!fileDiff ? null : fileDiff.binary ? (
                      <div className="p-6 text-center text-slate-400">
                        {t.reviewBinaryFile}
                      </div>
                    ) : fileDiff.hunks.length === 0 ? (
                      <div className="p-6 text-center text-slate-400">
                        {t.reviewNoTextDiff}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-800">
                        {fileDiff.hunks.map((hunk, hi) => {
                          const hunkHtmlLines = highlightedHunks[hi] ?? [];
                          const prevHunk = hi > 0 ? fileDiff.hunks[hi - 1] : null;
                          const gapStart = prevHunk
                            ? prevHunk.new_start + prevHunk.new_count
                            : 1;
                          const gapEnd = hunk.new_start - 1;
                          const gapCount =
                            hunk.new_start > 0 && gapEnd >= gapStart
                              ? gapEnd - gapStart + 1
                              : 0;
                          const oldOffset = hunk.old_start - hunk.new_start;
                          const gapKey = `gap-${hi}`;
                          const expandedLines = expandedGaps[gapKey];

                          return (
                            <div key={hi} data-hunk-index={hi}>
                              {/* Expand hidden context lines before this hunk */}
                              {gapCount > 0 && !expandedLines && (
                                <button
                                  type="button"
                                  disabled={expandingGapKey === gapKey}
                                  onClick={() =>
                                    handleExpandContext(
                                      gapKey,
                                      gapStart,
                                      gapEnd,
                                      oldOffset,
                                    )
                                  }
                                  className="flex w-full items-center justify-center gap-1.5 border-b border-slate-800/80 bg-slate-900/60 px-3 py-1 font-sans text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-950/50 hover:text-indigo-200 disabled:opacity-60"
                                >
                                  <UnfoldVertical className="h-3.5 w-3.5" />
                                  <span>
                                    {expandingGapKey === gapKey
                                      ? t.loading
                                      : `${t.reviewExpandContext} (${gapCount} ${t.reviewHiddenLines})`}
                                  </span>
                                </button>
                              )}
                              {expandedLines && expandedLines.length > 0 && (
                                diffLayout === "unified" ? (
                                  <table className="w-full border-collapse bg-slate-950/70">
                                    <tbody>
                                      {expandedLines.map((ex) => {
                                        const inRange = isLineInDraftRange(
                                          "new",
                                          ex.newLine,
                                        );
                                        const matchedComments =
                                          currentFileComments.filter(
                                            (c) =>
                                              (c.side === "new" ||
                                                c.side === "full") &&
                                              c.lineNumber === ex.newLine,
                                          );
                                        const isComposingHere =
                                          draftAnchor !== null &&
                                          (draftAnchor.side === "new" ||
                                            draftAnchor.side === "full") &&
                                          draftAnchor.lineNumber === ex.newLine;
                                        return (
                                          <React.Fragment
                                            key={`ex-u-${ex.newLine}`}
                                          >
                                            <tr
                                              className={`group ${inRange ? "bg-indigo-600/20" : ""} hover:bg-slate-800/40`}
                                            >
                                              <td className="w-6 select-none px-1 py-0.5 text-center">
                                                <button
                                                  type="button"
                                                  onClick={(e) =>
                                                    openCommentComposer(
                                                      "new",
                                                      ex.newLine,
                                                      ex.text,
                                                      e.shiftKey,
                                                    )
                                                  }
                                                  title={t.reviewAddComment}
                                                  className={`inline-flex h-4 w-4 items-center justify-center rounded bg-indigo-600 text-white transition ${
                                                    matchedComments.length > 0
                                                      ? "opacity-100"
                                                      : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                                                  } hover:bg-indigo-500`}
                                                >
                                                  <Plus className="h-3 w-3" />
                                                </button>
                                              </td>
                                              <td
                                                onClick={() =>
                                                  jumpToFullFile(ex.newLine)
                                                }
                                                className="w-11 cursor-pointer select-none border-r border-slate-800/80 px-2 py-0.5 text-right text-[11px] text-slate-500 hover:text-indigo-300"
                                              >
                                                {ex.oldLine ?? ""}
                                              </td>
                                              <td
                                                onClick={() =>
                                                  jumpToFullFile(ex.newLine)
                                                }
                                                className="w-11 cursor-pointer select-none border-r border-slate-800/80 px-2 py-0.5 text-right text-[11px] text-slate-500 hover:text-indigo-300"
                                              >
                                                {ex.newLine}
                                              </td>
                                              <td className="w-5 select-none px-1.5 py-0.5 text-center text-slate-600">
                                                {" "}
                                              </td>
                                              <td
                                                className="whitespace-pre px-2 py-0.5 text-slate-300"
                                                dangerouslySetInnerHTML={{
                                                  __html: ex.html,
                                                }}
                                              />
                                            </tr>
                                            {renderInlineCommentCards(
                                              matchedComments,
                                              5,
                                              isComposingHere,
                                              anchoredPrThreadsForLine(
                                                null,
                                                ex.newLine,
                                              ),
                                            )}
                                          </React.Fragment>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                ) : (
                                  <table className="w-full table-fixed border-collapse bg-slate-950/70">
                                    <tbody>
                                      {expandedLines.map((ex) => {
                                        const inRange = isLineInDraftRange(
                                          "new",
                                          ex.newLine,
                                        );
                                        const matchedComments =
                                          currentFileComments.filter(
                                            (c) =>
                                              (c.side === "new" ||
                                                c.side === "full") &&
                                              c.lineNumber === ex.newLine,
                                          );
                                        const isComposingHere =
                                          draftAnchor !== null &&
                                          (draftAnchor.side === "new" ||
                                            draftAnchor.side === "full") &&
                                          draftAnchor.lineNumber === ex.newLine;
                                        return (
                                          <React.Fragment
                                            key={`ex-s-${ex.newLine}`}
                                          >
                                            <tr
                                              className={`group ${inRange ? "bg-indigo-600/20" : ""}`}
                                            >
                                              <td className="w-14 select-none border-r border-slate-800/80 px-1 py-0.5 text-right text-[11px] text-slate-500">
                                                <span
                                                  onClick={() =>
                                                    jumpToFullFile(ex.newLine)
                                                  }
                                                  className="cursor-pointer hover:text-indigo-300"
                                                >
                                                  {ex.oldLine ?? ""}
                                                </span>
                                              </td>
                                              <td
                                                className="w-1/2 overflow-hidden whitespace-pre-wrap break-all border-r border-slate-800 px-2 py-0.5 text-slate-300"
                                                dangerouslySetInnerHTML={{
                                                  __html: ex.html,
                                                }}
                                              />
                                              <td className="w-14 select-none border-r border-slate-800/80 px-1 py-0.5 text-right text-[11px] text-slate-500">
                                                <div className="flex items-center justify-end gap-1">
                                                  <button
                                                    type="button"
                                                    onClick={(e) =>
                                                      openCommentComposer(
                                                        "new",
                                                        ex.newLine,
                                                        ex.text,
                                                        e.shiftKey,
                                                      )
                                                    }
                                                    title={t.reviewAddComment}
                                                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded bg-indigo-600 text-white opacity-0 transition group-hover:opacity-100 hover:bg-indigo-500"
                                                  >
                                                    <Plus className="h-2.5 w-2.5" />
                                                  </button>
                                                  <span
                                                    onClick={() =>
                                                      jumpToFullFile(ex.newLine)
                                                    }
                                                    className="cursor-pointer hover:text-indigo-300"
                                                  >
                                                    {ex.newLine}
                                                  </span>
                                                </div>
                                              </td>
                                              <td
                                                className="w-1/2 overflow-hidden whitespace-pre-wrap break-all px-2 py-0.5 text-slate-300"
                                                dangerouslySetInnerHTML={{
                                                  __html: ex.html,
                                                }}
                                              />
                                            </tr>
                                            {renderInlineCommentCards(
                                              matchedComments,
                                              4,
                                              isComposingHere,
                                              anchoredPrThreadsForLine(
                                                null,
                                                ex.newLine,
                                              ),
                                            )}
                                          </React.Fragment>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                )
                              )}
                              {/* Hunk Header with one-click Jump to Full File */}
                              <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-y border-slate-800 bg-slate-900/95 px-3 py-1.5 text-[11px]">
                                <span className="font-mono text-indigo-300">
                                  {hunk.header}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      jumpToFullFile(
                                        hunk.new_start > 0
                                          ? hunk.new_start
                                          : hunk.old_start,
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-sans font-medium text-slate-200 hover:border-indigo-500/50 hover:text-indigo-300"
                                  >
                                    <FileCode2 className="h-3 w-3" />
                                    {t.reviewJumpToLine}{" "}
                                    {hunk.new_start > 0
                                      ? hunk.new_start
                                      : hunk.old_start}
                                  </button>
                                  {onAskAgent && (
                                    <button
                                      type="button"
                                      onClick={() => handleAskAboutHunk(hunk)}
                                      className="inline-flex items-center gap-1 rounded border border-indigo-500/35 bg-indigo-950/60 px-2 py-0.5 text-[11px] font-sans font-medium text-indigo-300 hover:bg-indigo-900/70"
                                    >
                                      <MessageSquarePlus className="h-3 w-3" />
                                      {t.reviewAskHunk}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {diffLayout === "unified" ? (
                                <table className="w-full border-collapse">
                                  <tbody>
                                    {hunk.lines.map((line, li) => {
                                      const rowCls =
                                        line.kind === "add"
                                          ? "bg-emerald-950/45"
                                          : line.kind === "del"
                                            ? "bg-rose-950/45"
                                            : "";
                                      const prefixCls =
                                        line.kind === "add"
                                          ? "text-emerald-300"
                                          : line.kind === "del"
                                            ? "text-rose-300"
                                            : "text-slate-500";
                                      const jumpNo =
                                        line.new_line ?? line.old_line ?? 1;
                                      const commentSide: CommentSide =
                                        line.kind === "del" ? "old" : "new";
                                      const commentLineNo =
                                        line.kind === "del"
                                          ? (line.old_line ?? 1)
                                          : (line.new_line ?? line.old_line ?? 1);
                                      const matchedComments =
                                        currentFileComments.filter(
                                          (c) =>
                                            (line.old_line !== null &&
                                              c.side === "old" &&
                                              c.lineNumber === line.old_line) ||
                                            (line.new_line !== null &&
                                              (c.side === "new" ||
                                                c.side === "full") &&
                                              c.lineNumber === line.new_line),
                                        );
                                      const isComposingHere =
                                        draftAnchor !== null &&
                                        ((line.old_line !== null &&
                                          draftAnchor.side === "old" &&
                                          draftAnchor.lineNumber ===
                                            line.old_line) ||
                                          (line.new_line !== null &&
                                            (draftAnchor.side === "new" ||
                                              draftAnchor.side === "full") &&
                                            draftAnchor.lineNumber ===
                                              line.new_line));
                                      const inDraftRange = isLineInDraftRange(
                                        commentSide,
                                        commentLineNo,
                                      );
                                      const lineHtml =
                                        hunkHtmlLines[li] ??
                                        escapeHtml(line.content);

                                      return (
                                        <React.Fragment key={li}>
                                          <tr
                                            data-old-line={
                                              line.old_line ?? undefined
                                            }
                                            data-new-line={
                                              line.new_line ?? undefined
                                            }
                                            className={`group ${
                                              inDraftRange
                                                ? "bg-indigo-600/25 ring-1 ring-inset ring-indigo-500/40"
                                                : rowCls
                                            } hover:bg-slate-800/40`}
                                          >
                                            <td className="w-6 select-none px-1 py-0.5 text-center">
                                              <button
                                                type="button"
                                                onClick={(e) =>
                                                  openCommentComposer(
                                                    commentSide,
                                                    commentLineNo,
                                                    line.content,
                                                    e.shiftKey,
                                                  )
                                                }
                                                title={`${t.reviewAddComment} (${t.reviewRangeHint})`}
                                                className={`inline-flex h-4 w-4 items-center justify-center rounded bg-indigo-600 text-white transition ${
                                                  matchedComments.length > 0
                                                    ? "opacity-100"
                                                    : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                                                } hover:bg-indigo-500`}
                                              >
                                                <Plus className="h-3 w-3" />
                                              </button>
                                            </td>
                                            <td
                                              onClick={() =>
                                                jumpToFullFile(jumpNo)
                                              }
                                              title={t.reviewClickToOpenFull}
                                              className="w-11 cursor-pointer select-none border-r border-slate-800/80 px-2 py-0.5 text-right text-[11px] text-slate-500 hover:text-indigo-300"
                                            >
                                              {line.old_line ?? ""}
                                            </td>
                                            <td
                                              onClick={() =>
                                                jumpToFullFile(jumpNo)
                                              }
                                              title={t.reviewClickToOpenFull}
                                              className="w-11 cursor-pointer select-none border-r border-slate-800/80 px-2 py-0.5 text-right text-[11px] text-slate-500 hover:text-indigo-300"
                                            >
                                              {line.new_line ?? ""}
                                            </td>
                                            <td
                                              className={`w-5 select-none px-1.5 py-0.5 text-center font-bold ${prefixCls}`}
                                            >
                                              {line.kind === "add"
                                                ? "+"
                                                : line.kind === "del"
                                                  ? "-"
                                                  : " "}
                                            </td>
                                            <td
                                              className="whitespace-pre px-2 py-0.5 text-slate-100"
                                              dangerouslySetInnerHTML={{
                                                __html: lineHtml,
                                              }}
                                            />
                                          </tr>
                                          {renderInlineCommentCards(
                                            matchedComments,
                                            5,
                                            isComposingHere,
                                            anchoredPrThreadsForLine(
                                              line.old_line ?? null,
                                              line.new_line ?? null,
                                            ),
                                          )}
                                        </React.Fragment>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              ) : (
                                <table className="w-full table-fixed border-collapse">
                                  <tbody>
                                    {buildSplitRows(
                                      hunk.lines,
                                      hunkHtmlLines,
                                    ).map((row, ri) => {
                                      const leftNo = row.left?.old_line ?? null;
                                      const rightNo =
                                        row.right?.new_line ?? null;
                                      const matchedComments =
                                        currentFileComments.filter(
                                          (c) =>
                                            (leftNo !== null &&
                                              c.side === "old" &&
                                              c.lineNumber === leftNo) ||
                                            (rightNo !== null &&
                                              (c.side === "new" ||
                                                c.side === "full") &&
                                              c.lineNumber === rightNo),
                                        );
                                      const isComposingHere =
                                        draftAnchor !== null &&
                                        ((leftNo !== null &&
                                          draftAnchor.side === "old" &&
                                          draftAnchor.lineNumber === leftNo) ||
                                          (rightNo !== null &&
                                            (draftAnchor.side === "new" ||
                                              draftAnchor.side === "full") &&
                                            draftAnchor.lineNumber ===
                                              rightNo));
                                      const leftInRange = isLineInDraftRange(
                                        "old",
                                        leftNo,
                                      );
                                      const rightInRange = isLineInDraftRange(
                                        "new",
                                        rightNo,
                                      );

                                      return (
                                        <React.Fragment key={ri}>
                                          <tr
                                            data-old-line={leftNo ?? undefined}
                                            data-new-line={rightNo ?? undefined}
                                            className="group"
                                          >
                                            {/* Left (Old) */}
                                            <td
                                              className={`w-14 select-none border-r border-slate-800/80 px-1 py-0.5 text-right text-[11px] text-slate-500 ${
                                                leftInRange
                                                  ? "bg-indigo-600/25"
                                                  : row.left?.kind === "del"
                                                    ? "bg-rose-950/50"
                                                    : ""
                                              }`}
                                            >
                                              <div className="flex items-center justify-end gap-1">
                                                {row.left && leftNo && (
                                                  <button
                                                    type="button"
                                                    onClick={(e) =>
                                                      openCommentComposer(
                                                        "old",
                                                        leftNo,
                                                        row.left!.content,
                                                        e.shiftKey,
                                                      )
                                                    }
                                                    title={`${t.reviewAddComment} (${t.reviewRangeHint})`}
                                                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded bg-indigo-600 text-white opacity-0 transition group-hover:opacity-100 hover:bg-indigo-500"
                                                  >
                                                    <Plus className="h-2.5 w-2.5" />
                                                  </button>
                                                )}
                                                <span
                                                  onClick={() =>
                                                    leftNo &&
                                                    jumpToFullFile(leftNo)
                                                  }
                                                  className="cursor-pointer hover:text-indigo-300"
                                                >
                                                  {leftNo ?? ""}
                                                </span>
                                              </div>
                                            </td>
                                            <td
                                              className={`w-1/2 overflow-hidden whitespace-pre-wrap break-all border-r border-slate-800 px-2 py-0.5 text-slate-100 ${
                                                leftInRange
                                                  ? "bg-indigo-600/20"
                                                  : row.left?.kind === "del"
                                                    ? "bg-rose-950/40"
                                                    : row.left === null
                                                      ? "bg-slate-900/50"
                                                      : ""
                                              }`}
                                              dangerouslySetInnerHTML={{
                                                __html: row.leftHtml,
                                              }}
                                            />

                                            {/* Right (New) */}
                                            <td
                                              className={`w-14 select-none border-r border-slate-800/80 px-1 py-0.5 text-right text-[11px] text-slate-500 ${
                                                rightInRange
                                                  ? "bg-indigo-600/25"
                                                  : row.right?.kind === "add"
                                                    ? "bg-emerald-950/50"
                                                    : ""
                                              }`}
                                            >
                                              <div className="flex items-center justify-end gap-1">
                                                {row.right && rightNo && (
                                                  <button
                                                    type="button"
                                                    onClick={(e) =>
                                                      openCommentComposer(
                                                        "new",
                                                        rightNo,
                                                        row.right!.content,
                                                        e.shiftKey,
                                                      )
                                                    }
                                                    title={`${t.reviewAddComment} (${t.reviewRangeHint})`}
                                                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded bg-indigo-600 text-white opacity-0 transition group-hover:opacity-100 hover:bg-indigo-500"
                                                  >
                                                    <Plus className="h-2.5 w-2.5" />
                                                  </button>
                                                )}
                                                <span
                                                  onClick={() =>
                                                    rightNo &&
                                                    jumpToFullFile(rightNo)
                                                  }
                                                  className="cursor-pointer hover:text-indigo-300"
                                                >
                                                  {rightNo ?? ""}
                                                </span>
                                              </div>
                                            </td>
                                            <td
                                              className={`w-1/2 overflow-hidden whitespace-pre-wrap break-all px-2 py-0.5 text-slate-100 ${
                                                rightInRange
                                                  ? "bg-indigo-600/20"
                                                  : row.right?.kind === "add"
                                                    ? "bg-emerald-950/40"
                                                    : row.right === null
                                                      ? "bg-slate-900/50"
                                                      : ""
                                              }`}
                                              dangerouslySetInnerHTML={{
                                                __html: row.rightHtml,
                                              }}
                                            />
                                          </tr>
                                          {renderInlineCommentCards(
                                            matchedComments,
                                            4,
                                            isComposingHere,
                                            anchoredPrThreadsForLine(
                                              leftNo,
                                              rightNo,
                                            ),
                                          )}
                                        </React.Fragment>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  /* Full File Source Viewer with Syntax Highlight, Changed-Line Markers & Inline Comments */
                  <div
                    ref={fullFileContainerRef}
                    className="flex-1 overflow-auto font-mono text-xs"
                  >
                    {!fullFile ? null : fullFile.binary ? (
                      <div className="p-6 text-center text-slate-400">
                        {t.reviewBinaryFile}
                      </div>
                    ) : (
                      <table className="w-full border-collapse">
                        <tbody>
                          {fullFileLines.map((lineText, idx) => {
                            const lineNo = idx + 1;
                            const isChanged = changedLineSet.has(lineNo);
                            const isTarget = targetLine === lineNo;
                            const matchesSearch =
                              inFileQuery.trim().length > 0 &&
                              lineText
                                .toLowerCase()
                                .includes(inFileQuery.trim().toLowerCase());
                            const inDraftRange = isLineInDraftRange(
                              "full",
                              lineNo,
                            );
                            const rowBg = inDraftRange
                              ? "bg-indigo-600/25 ring-1 ring-inset ring-indigo-500/40"
                              : isTarget
                                ? "bg-indigo-600/25 ring-1 ring-inset ring-indigo-400/50"
                                : matchesSearch
                                  ? "bg-amber-950/55"
                                  : isChanged
                                    ? "bg-emerald-950/35"
                                    : "";
                            const matchedComments = currentFileComments.filter(
                              (c) =>
                                c.lineNumber === lineNo &&
                                (c.side === "full" || c.side === "new"),
                            );
                            const isComposingHere =
                              draftAnchor !== null &&
                              draftAnchor.lineNumber === lineNo &&
                              (draftAnchor.side === "full" ||
                                draftAnchor.side === "new");
                            const lineHtml =
                              highlightedFullLines[idx] ?? escapeHtml(lineText);

                            return (
                              <React.Fragment key={lineNo}>
                                <tr
                                  data-line={lineNo}
                                  className={`group ${rowBg} hover:bg-slate-800/40`}
                                >
                                  <td
                                    className={`w-1.5 select-none p-0 ${
                                      isChanged ? "bg-emerald-500" : ""
                                    }`}
                                  />
                                  <td className="w-6 select-none px-1 py-0.5 text-center">
                                    <button
                                      type="button"
                                      onClick={(e) =>
                                        openCommentComposer(
                                          "full",
                                          lineNo,
                                          lineText,
                                          e.shiftKey,
                                        )
                                      }
                                      title={`${t.reviewAddComment} (${t.reviewRangeHint})`}
                                      className={`inline-flex h-4 w-4 items-center justify-center rounded bg-indigo-600 text-white transition ${
                                        matchedComments.length > 0
                                          ? "opacity-100"
                                          : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                                      } hover:bg-indigo-500`}
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </td>
                                  <td
                                    onClick={() => setTargetLine(lineNo)}
                                    className={`w-12 cursor-pointer select-none border-r border-slate-800/80 px-2 py-0.5 text-right text-[11px] ${
                                      isTarget
                                        ? "font-bold text-indigo-300"
                                        : isChanged
                                          ? "text-emerald-300"
                                          : "text-slate-500"
                                    }`}
                                  >
                                    {lineNo}
                                  </td>
                                  <td
                                    className="whitespace-pre px-3 py-0.5 text-slate-100"
                                    dangerouslySetInnerHTML={{
                                      __html: lineHtml,
                                    }}
                                  />
                                </tr>
                                {renderInlineCommentCards(
                                  matchedComments,
                                  4,
                                  isComposingHere,
                                  anchoredPrThreadsForLine(null, lineNo),
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Queued Inline Review Comments Tray */}
      <ReviewCommentsTray
        comments={comments}
        trayExpanded={trayExpanded}
        onToggleTray={() => setTrayExpanded((v) => !v)}
        onJumpToComment={jumpToComment}
        onDeleteComment={deleteComment}
        onClearComments={() => {
          setComments([]);
          setTrayExpanded(false);
        }}
        onSendAllComments={onAskAgent ? handleSendAllComments : undefined}
        onSubmitToPr={
          activeOpenPr && currentRepoComments.length > 0
            ? () => setSubmitPrReviewOpen(true)
            : undefined
        }
        t={t}
      />

      {/* Submit Full GitHub PR Review Modal */}
      {submitPrReviewOpen && activeOpenPr && selectedRepo && (
        <SubmitPrReviewModal
          pr={activeOpenPr}
          repoName={selectedRepo.name}
          viewerLogin={prDiscussion?.viewer_login ?? null}
          localComments={currentRepoComments}
          onSubmit={handleSubmitFullPrReview}
          onClose={() => setSubmitPrReviewOpen(false)}
          t={t}
        />
      )}
    </div>
  );
};
