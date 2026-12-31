import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Loader2,
  MessageSquare,
  RefreshCw,
  UserCheck,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { I18nStrings } from "../i18n";
import type {
  BranchPrInfo,
  BranchPrLookup,
  PrCheckStatus,
  ReviewRepoSummary,
} from "../types";

type RefreshMode = "settled" | "watching_ci" | "waiting_review";

interface PrCacheEntry {
  lookup: BranchPrLookup;
  fetchedAt: number;
  headSha: string | null;
  pollCount: number;
}

const prCache = new Map<string, PrCacheEntry>();

const MAX_CI_POLLS = 20;
const MAX_REVIEW_POLLS = 48;
const MIN_REVIEW_POLL_MINUTES = 5;
const DEFAULT_REVIEW_POLL_MINUTES = 10;
const MAX_REVIEW_POLL_MINUTES = 1440;
const MANUAL_DEBOUNCE_MS = 3000;

function clampReviewPollMinutes(minutes?: number): number {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) {
    return DEFAULT_REVIEW_POLL_MINUTES;
  }
  return Math.min(
    MAX_REVIEW_POLL_MINUTES,
    Math.max(MIN_REVIEW_POLL_MINUTES, Math.round(minutes)),
  );
}

function ciBackoffMs(pollCount: number): number {
  if (pollCount < 2) return 45_000;
  if (pollCount < 5) return 60_000;
  return 90_000;
}

function classifyRefreshMode(lookup: BranchPrLookup | null): RefreshMode {
  if (!lookup || lookup.status !== "found" || !lookup.pr) {
    return "settled";
  }
  const pr = lookup.pr;
  if (pr.state !== "OPEN") {
    return "settled";
  }
  if (pr.checks.status === "pending") {
    return "watching_ci";
  }
  if (
    pr.checks.status === "failed" ||
    pr.review.status === "changes_requested"
  ) {
    return "settled";
  }
  if (pr.review.status === "approved") {
    return "settled";
  }
  if (pr.is_draft) {
    return "settled";
  }
  return "waiting_review";
}

function checkStatusIcon(status: PrCheckStatus, sizeClass = "h-3.5 w-3.5") {
  switch (status) {
    case "passed":
      return <CheckCircle2 className={`${sizeClass} text-emerald-400`} />;
    case "pending":
      return <Loader2 className={`${sizeClass} animate-spin text-amber-400`} />;
    case "failed":
      return <XCircle className={`${sizeClass} text-rose-400`} />;
    case "neutral":
      return <Clock className={`${sizeClass} text-slate-400`} />;
    case "none":
      return <Clock className={`${sizeClass} text-slate-500`} />;
  }
}

function formatPeopleList(people: string[]): string {
  if (people.length === 0) return "";
  if (people.length <= 2) return people.map((p) => `@${p}`).join(", ");
  return `@${people[0]} +${people.length - 1}`;
}

interface Props {
  repo: ReviewRepoSummary | null;
  enabled: boolean;
  reviewPollMinutes?: number;
  refreshTrigger?: number;
  onPrLookupChange?: (lookup: BranchPrLookup | null) => void;
  onManualRefresh?: () => void;
  reviewThreadStats?: {
    unresolved: number;
    total: number;
    conversationCount: number;
    loading: boolean;
  } | null;
  discussionOpen?: boolean;
  onToggleDiscussion?: () => void;
  onOpenSubmitReview?: () => void;
  t: I18nStrings;
}

export const BranchPrStatusBar: React.FC<Props> = ({
  repo,
  enabled,
  reviewPollMinutes = DEFAULT_REVIEW_POLL_MINUTES,
  refreshTrigger = 0,
  onPrLookupChange,
  onManualRefresh,
  reviewThreadStats,
  discussionOpen = false,
  onToggleDiscussion,
  onOpenSubmitReview,
  t,
}) => {
  const remoteUrl = repo?.remote_url?.trim() || "";
  const branch = repo?.branch?.trim() || "";
  const headSha = repo?.head_sha?.trim() || null;
  const cacheKey = remoteUrl && branch ? `${remoteUrl}::${branch}` : "";
  const reviewPollIntervalMs =
    clampReviewPollMinutes(reviewPollMinutes) * 60 * 1000;

  const [lookup, setLookup] = useState<BranchPrLookup | null>(() =>
    cacheKey ? prCache.get(cacheKey)?.lookup ?? null : null,
  );
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const reqIdRef = useRef(0);
  const lastManualAtRef = useRef(0);
  const mountedRef = useRef(true);
  const lastRefreshTriggerRef = useRef(refreshTrigger);

  useEffect(() => {
    onPrLookupChange?.(lookup);
  }, [lookup, onPrLookupChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchPr = useCallback(
    async (
      targetRemote: string,
      targetBranch: string,
      targetHeadSha: string | null,
      incrementPoll: boolean,
    ) => {
      const key = `${targetRemote}::${targetBranch}`;
      const myReq = ++reqIdRef.current;
      setLoading(true);
      try {
        const res = await api.getBranchPrStatus(targetRemote, targetBranch);
        if (!mountedRef.current || reqIdRef.current !== myReq) return;
        const prev = prCache.get(key);
        const nextPollCount = incrementPoll ? (prev?.pollCount ?? 0) + 1 : 0;
        prCache.set(key, {
          lookup: res,
          fetchedAt: Date.now(),
          headSha: targetHeadSha,
          pollCount: nextPollCount,
        });
        setLookup(res);
      } catch (err) {
        if (!mountedRef.current || reqIdRef.current !== myReq) return;
        const fallback: BranchPrLookup = {
          status: "error",
          message: String(err),
        };
        prCache.set(key, {
          lookup: fallback,
          fetchedAt: Date.now(),
          headSha: targetHeadSha,
          pollCount: 0,
        });
        setLookup(fallback);
      } finally {
        if (mountedRef.current && reqIdRef.current === myReq) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (refreshTrigger === lastRefreshTriggerRef.current) return;
    lastRefreshTriggerRef.current = refreshTrigger;
    if (!enabled || !remoteUrl || !branch || !cacheKey) return;
    void fetchPr(remoteUrl, branch, headSha, false);
  }, [refreshTrigger, enabled, remoteUrl, branch, headSha, cacheKey, fetchPr]);

  // Trigger fetch ONLY on first visit (cache miss) or when a new commit lands (head_sha changes).
  useEffect(() => {
    setExpanded(false);
    if (!enabled || !remoteUrl || !branch || !cacheKey) {
      setLookup(null);
      setLoading(false);
      return;
    }
    if (branch === "HEAD" || branch.startsWith("HEAD ")) {
      setLookup({ status: "detached_head" });
      setLoading(false);
      return;
    }

    const cached = prCache.get(cacheKey);
    if (!cached) {
      setLookup(null);
      void fetchPr(remoteUrl, branch, headSha, false);
      return;
    }

    setLookup(cached.lookup);
    // Merged PRs are final — never auto-refresh them.
    if (
      cached.lookup.status === "found" &&
      cached.lookup.pr?.state === "MERGED"
    ) {
      return;
    }
    const commitChanged =
      Boolean(headSha) &&
      Boolean(cached.headSha) &&
      headSha !== cached.headSha;
    if (commitChanged) {
      void fetchPr(remoteUrl, branch, headSha, false);
    }
  }, [enabled, remoteUrl, branch, headSha, cacheKey, fetchPr]);

  // State-driven smart polling: stops completely in settled/terminal states (including MERGED).
  const refreshMode = classifyRefreshMode(lookup);

  useEffect(() => {
    if (!enabled || !remoteUrl || !branch || !cacheKey) return;
    if (refreshMode === "settled") return;

    const cached = prCache.get(cacheKey);
    const pollCount = cached?.pollCount ?? 0;
    const maxPolls =
      refreshMode === "watching_ci" ? MAX_CI_POLLS : MAX_REVIEW_POLLS;
    if (pollCount >= maxPolls) return;

    const delayMs =
      refreshMode === "watching_ci"
        ? ciBackoffMs(pollCount)
        : reviewPollIntervalMs;

    const timer = window.setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      void fetchPr(remoteUrl, branch, headSha, true);
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [
    enabled,
    remoteUrl,
    branch,
    headSha,
    cacheKey,
    refreshMode,
    reviewPollIntervalMs,
    lookup,
    fetchPr,
  ]);

  // When returning to the Helena window, refresh once ONLY if non-settled & elapsed >= configured interval.
  useEffect(() => {
    if (!enabled || !remoteUrl || !branch || !cacheKey) return;
    if (refreshMode === "settled") return;

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const cached = prCache.get(cacheKey);
      const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;
      const staleThreshold =
        refreshMode === "watching_ci" ? 45_000 : reviewPollIntervalMs;
      if (ageMs >= staleThreshold) {
        void fetchPr(remoteUrl, branch, headSha, true);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [
    enabled,
    remoteUrl,
    branch,
    headSha,
    cacheKey,
    refreshMode,
    reviewPollIntervalMs,
    fetchPr,
  ]);

  if (!enabled || !repo || !remoteUrl) {
    return null;
  }

  const handleManualRefresh = () => {
    const now = Date.now();
    if (loading || now - lastManualAtRef.current < MANUAL_DEBOUNCE_MS) return;
    lastManualAtRef.current = now;
    void fetchPr(remoteUrl, branch, headSha, false);
    onManualRefresh?.();
  };

  const openUrl = (url: string) => {
    void api.openExternalUrl(url).catch(() => {
      // Ignore launcher errors in UI bar
    });
  };

  const renderPrStatePill = (pr: BranchPrInfo) => {
    if (pr.state === "MERGED") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-300">
          <GitMerge className="h-3 w-3" />
          {t.prStateMerged}
        </span>
      );
    }
    if (pr.state === "CLOSED") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
          <GitPullRequestClosed className="h-3 w-3" />
          {t.prStateClosed}
        </span>
      );
    }
    if (pr.is_draft) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-slate-600/60 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
          <GitPullRequestDraft className="h-3 w-3" />
          {t.prStateDraft}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
        <GitPullRequest className="h-3 w-3" />
        {t.prStateOpen}
      </span>
    );
  };

  const renderChecksBadge = (pr: BranchPrInfo) => {
    const { checks } = pr;
    let label: string = t.prChecksNone;
    let tone =
      "border-slate-700/80 bg-slate-900 text-slate-400 hover:border-slate-600";
    if (checks.status === "passed") {
      label = `${t.prChecksPassed} ${checks.passed}/${checks.total}`;
      tone =
        "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20";
    } else if (checks.status === "pending") {
      label = `${t.prChecksPending} ${checks.passed}/${checks.total}`;
      tone =
        "border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20";
    } else if (checks.status === "failed") {
      label = `${t.prChecksFailed} ${checks.failed}/${checks.total}`;
      tone =
        "border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20";
    } else if (checks.status === "neutral") {
      label = `${t.prChecksNeutral} (${checks.total})`;
    }

    return (
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${tone}`}
      >
        {checkStatusIcon(checks.status, "h-3 w-3")}
        <span>{label}</span>
      </button>
    );
  };

  const renderReviewBadge = (pr: BranchPrInfo) => {
    const { review } = pr;
    let icon = <Clock className="h-3 w-3 text-slate-400" />;
    let label: string = t.prReviewPending;
    let tone =
      "border-slate-700/80 bg-slate-900 text-slate-300 hover:border-slate-600";

    if (review.status === "approved") {
      icon = <UserCheck className="h-3 w-3 text-emerald-400" />;
      const who = formatPeopleList(review.approved_by);
      label = who ? `${t.prReviewApproved} · ${who}` : t.prReviewApproved;
      tone =
        "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20";
    } else if (review.status === "changes_requested") {
      icon = <AlertTriangle className="h-3 w-3 text-rose-400" />;
      const who = formatPeopleList(review.changes_requested_by);
      label = who
        ? `${t.prReviewChangesRequested} · ${who}`
        : t.prReviewChangesRequested;
      tone =
        "border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20";
    } else if (review.status === "commented") {
      icon = <MessageSquare className="h-3 w-3 text-sky-400" />;
      const who = formatPeopleList(review.commented_by);
      label = who ? `${t.prReviewCommented} · ${who}` : t.prReviewCommented;
      tone =
        "border-sky-500/35 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20";
    }

    return (
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${tone}`}
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  };

  // Loading initial state (no cached data yet)
  if (!lookup && loading) {
    return (
      <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-900/50 px-3 py-1.5 text-[11px] text-slate-400">
        <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />
        <span>{t.prChecking}</span>
      </div>
    );
  }

  if (!lookup || lookup.status === "no_remote" || lookup.status === "detached_head") {
    return null;
  }

  if (lookup.status !== "found" || !lookup.pr) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-2 min-w-0 text-slate-400">
          {lookup.status === "no_pr" ? (
            <>
              <GitPullRequest className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              <span className="truncate">
                {t.prNoPrForBranch}{" "}
                <code className="font-mono text-slate-300">{branch}</code>
                {lookup.repo_full_name ? (
                  <span className="text-slate-500">
                    {" "}
                    · {lookup.repo_full_name}
                  </span>
                ) : null}
              </span>
            </>
          ) : lookup.status === "gh_missing" ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span className="text-amber-300/90">{t.prGhMissing}</span>
            </>
          ) : lookup.status === "host_not_authenticated" ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span className="text-amber-300/90 truncate">
                {t.prHostNotAuth}{" "}
                <code className="font-mono">{lookup.host}</code>
                {lookup.host ? (
                  <span className="text-slate-400">
                    {" "}
                    (<code>gh auth login -h {lookup.host}</code>)
                  </span>
                ) : null}
              </span>
            </>
          ) : (
            <>
              <AlertCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
              <span className="text-rose-300 truncate">
                {lookup.message || "Failed to load PR status"}
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={loading}
          title={t.prRefresh}
          className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
          />
        </button>
      </div>
    );
  }

  const pr = lookup.pr;
  const hasUnpushedCommit =
    Boolean(headSha) &&
    Boolean(pr.head_ref_oid) &&
    !pr.head_ref_oid!.toLowerCase().startsWith(headSha!.toLowerCase()) &&
    !headSha!.toLowerCase().startsWith(pr.head_ref_oid!.toLowerCase());

  return (
    <div className="border-b border-slate-800 bg-slate-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {renderPrStatePill(pr)}

          <button
            type="button"
            onClick={() => openUrl(pr.url)}
            title={`${t.prOpenInBrowser}: ${pr.url}`}
            className="inline-flex items-center gap-1 min-w-0 max-w-[320px] text-xs font-medium text-slate-100 hover:text-indigo-300 transition cursor-pointer"
          >
            <span className="font-mono text-indigo-300 shrink-0">
              #{pr.number}
            </span>
            <span className="truncate">{pr.title}</span>
            <ExternalLink className="h-3 w-3 text-slate-400 shrink-0" />
          </button>

          <span className="hidden sm:inline font-mono text-[10px] text-slate-500">
            {pr.head_ref_name} → {pr.base_ref_name}
          </span>

          {/* Distinct Dimension 1: Automated Checks */}
          {renderChecksBadge(pr)}

          {/* Distinct Dimension 2: Human Review Approval */}
          {renderReviewBadge(pr)}

          {/* PR Review Threads & Conversation Drawer Toggle */}
          {onToggleDiscussion && (
            <button
              type="button"
              onClick={onToggleDiscussion}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                discussionOpen
                  ? "border-sky-400/60 bg-sky-500/25 text-sky-100"
                  : reviewThreadStats && reviewThreadStats.unresolved > 0
                    ? "border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                    : "border-slate-700/80 bg-slate-800/80 text-slate-300 hover:bg-slate-700"
              }`}
              title={t.prThreadsBadge}
            >
              {reviewThreadStats?.loading ? (
                <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
              ) : (
                <MessageSquare className="h-3 w-3 text-sky-400" />
              )}
              {reviewThreadStats ? (
                reviewThreadStats.unresolved > 0 ? (
                  <span>
                    {reviewThreadStats.unresolved} {t.prThreadsUnresolved}
                  </span>
                ) : reviewThreadStats.total > 0 ? (
                  <span>
                    {t.prThreadsAllResolved} ({reviewThreadStats.total})
                  </span>
                ) : (
                  <span>
                    {t.prThreadsBadge}
                    {reviewThreadStats.conversationCount > 0
                      ? ` (${reviewThreadStats.conversationCount})`
                      : ""}
                  </span>
                )
              ) : (
                <span>{t.prThreadsBadge}</span>
              )}
            </button>
          )}

          {/* Submit PR Review Button (open PRs only) */}
          {pr.state === "OPEN" && onOpenSubmitReview && (
            <button
              type="button"
              onClick={onOpenSubmitReview}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 transition cursor-pointer"
            >
              <UserCheck className="h-3 w-3" />
              <span>{t.prSubmitReviewBtn}</span>
            </button>
          )}

          {hasUnpushedCommit && (
            <span
              className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300"
              title={`Local HEAD ${headSha?.slice(0, 7)} ≠ PR HEAD ${pr.head_ref_oid?.slice(0, 7)}`}
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              {t.prUnpushedLocalCommit}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {refreshMode === "watching_ci" ? (
            <span className="hidden md:inline text-[10px] text-amber-300/80">
              {t.prAutoRefreshWatchingCi}
            </span>
          ) : refreshMode === "settled" ? (
            <span className="hidden md:inline text-[10px] text-slate-500">
              {t.prAutoRefreshSettled}
            </span>
          ) : null}

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded border border-slate-700/80 bg-slate-800/80 p-1 text-slate-300 hover:bg-slate-700 hover:text-slate-100 cursor-pointer"
            title={t.prDetailsChecks}
          >
            {expanded ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={loading}
            title={t.prRefresh}
            className="rounded border border-slate-700/80 bg-slate-800/80 p-1 text-slate-300 hover:bg-slate-700 hover:text-slate-100 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </div>

      {/* Expandable Details Drawer: Automated Checks + Human Reviews */}
      {expanded && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 border-t border-slate-800/80 bg-slate-950/70 px-3 py-2.5 text-xs">
          {/* Column 1: Automated Checks */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
              <span>{t.prDetailsChecks}</span>
              <span className="font-mono text-[10px] text-slate-400">
                {pr.checks.passed}/{pr.checks.total}
              </span>
            </div>
            {pr.checks.checks.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                {t.prChecksNone}
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                {pr.checks.checks.map((chk, idx) => (
                  <div
                    key={`${chk.workflow_name ?? ""}-${chk.name}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/60 px-2 py-1 text-[11px]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {checkStatusIcon(chk.status, "h-3 w-3 shrink-0")}
                      <span className="truncate text-slate-200">
                        {chk.workflow_name ? (
                          <span className="text-slate-400">
                            {chk.workflow_name} /{" "}
                          </span>
                        ) : null}
                        {chk.name}
                      </span>
                    </div>
                    {chk.details_url && (
                      <button
                        type="button"
                        onClick={() => openUrl(chk.details_url!)}
                        className="shrink-0 text-slate-400 hover:text-indigo-300 cursor-pointer"
                        title={chk.details_url}
                      >
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Column 2: Human Reviews */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-300">
              {t.prDetailsReviews}
            </div>
            {pr.review.approved_by.length === 0 &&
            pr.review.changes_requested_by.length === 0 &&
            pr.review.commented_by.length === 0 &&
            pr.review.pending_reviewers.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                {t.prNoReviewersYet}
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                {pr.review.approved_by.map((login) => (
                  <div
                    key={`approved-${login}`}
                    className="flex items-center justify-between rounded border border-emerald-500/25 bg-emerald-500/5 px-2 py-1 text-[11px]"
                  >
                    <span className="font-mono text-slate-200">@{login}</span>
                    <span className="inline-flex items-center gap-1 text-emerald-300">
                      <UserCheck className="h-3 w-3" />
                      {t.prReviewApproved}
                    </span>
                  </div>
                ))}
                {pr.review.changes_requested_by.map((login) => (
                  <div
                    key={`changes-${login}`}
                    className="flex items-center justify-between rounded border border-rose-500/25 bg-rose-500/5 px-2 py-1 text-[11px]"
                  >
                    <span className="font-mono text-slate-200">@{login}</span>
                    <span className="inline-flex items-center gap-1 text-rose-300">
                      <AlertTriangle className="h-3 w-3" />
                      {t.prReviewChangesRequested}
                    </span>
                  </div>
                ))}
                {pr.review.commented_by.map((login) => (
                  <div
                    key={`commented-${login}`}
                    className="flex items-center justify-between rounded border border-sky-500/25 bg-sky-500/5 px-2 py-1 text-[11px]"
                  >
                    <span className="font-mono text-slate-200">@{login}</span>
                    <span className="inline-flex items-center gap-1 text-sky-300">
                      <MessageSquare className="h-3 w-3" />
                      {t.prReviewCommented}
                    </span>
                  </div>
                ))}
                {pr.review.pending_reviewers.map((login) => (
                  <div
                    key={`pending-${login}`}
                    className="flex items-center justify-between rounded border border-slate-800 bg-slate-900/60 px-2 py-1 text-[11px]"
                  >
                    <span className="font-mono text-slate-300">@{login}</span>
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Clock className="h-3 w-3" />
                      {t.prRequestedReviewers}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
