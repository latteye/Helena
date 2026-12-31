import React, { useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  MessageSquare,
  Reply,
  RotateCcw,
  Send,
} from "lucide-react";
import { api } from "../../api";
import type { I18nStrings } from "../../i18n";
import type { PrReviewThread } from "../../types";

interface Props {
  thread: PrReviewThread;
  showFileHeader?: boolean;
  onJumpToFile?: (path: string, line?: number | null) => void;
  onReply: (threadId: string, body: string) => Promise<void>;
  onToggleResolve: (threadId: string, resolved: boolean) => Promise<void>;
  onAskAgent?: (thread: PrReviewThread) => void;
  t: I18nStrings;
}

function formatShortTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return d.toLocaleDateString();
}

function formatThreadLine(thread: PrReviewThread): string {
  const end = thread.line ?? thread.original_line;
  const start = thread.start_line ?? thread.original_start_line;
  if (!end) return "";
  if (start && start !== end) {
    return `L${Math.min(start, end)}-L${Math.max(start, end)}`;
  }
  return `L${end}`;
}

export const PrThreadCard: React.FC<Props> = React.memo(
  ({
    thread,
    showFileHeader = false,
    onJumpToFile,
    onReply,
    onToggleResolve,
    onAskAgent,
    t,
  }) => {
    const [collapsed, setCollapsed] = useState(thread.is_resolved);
    const [replyOpen, setReplyOpen] = useState(false);
    const [replyBody, setReplyBody] = useState("");
    const [replying, setReplying] = useState(false);
    const [resolving, setResolving] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);

    const firstComment = thread.comments[0];
    const lineLabel = formatThreadLine(thread);

    const handleSendReply = async () => {
      const trimmed = replyBody.trim();
      if (!trimmed || replying) return;
      setReplying(true);
      setActionError(null);
      try {
        await onReply(thread.id, trimmed);
        setReplyBody("");
        setReplyOpen(false);
        setCollapsed(false);
      } catch (err) {
        setActionError(String(err));
      } finally {
        setReplying(false);
      }
    };

    const handleToggleResolve = async () => {
      if (resolving) return;
      setResolving(true);
      setActionError(null);
      const nextResolved = !thread.is_resolved;
      try {
        await onToggleResolve(thread.id, nextResolved);
        setCollapsed(nextResolved);
      } catch (err) {
        setActionError(String(err));
      } finally {
        setResolving(false);
      }
    };

    const openCommentUrl = (url?: string | null) => {
      if (!url) return;
      api.openExternalUrl(url).catch(() => {});
    };

    // Compact collapsed view for resolved threads
    if (collapsed && thread.is_resolved) {
      return (
        <div className="my-1.5 rounded-lg border border-emerald-500/25 bg-slate-900/80 px-2.5 py-1.5 font-sans text-xs shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              className="inline-flex items-center gap-1.5 text-left text-[11px] text-slate-300 hover:text-slate-100 cursor-pointer min-w-0"
            >
              <ChevronRight className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              <span className="font-medium text-emerald-300 shrink-0">
                {t.prThreadResolved}
              </span>
              {showFileHeader && (
                <span className="font-mono text-[11px] text-indigo-300 truncate max-w-[240px]">
                  {thread.path}
                </span>
              )}
              {lineLabel && (
                <span className="rounded border border-slate-700 bg-slate-800 px-1 py-0 font-mono text-[10px] text-slate-400 shrink-0">
                  {lineLabel}
                </span>
              )}
              {firstComment && (
                <span className="truncate text-slate-400 max-w-[340px]">
                  @{firstComment.author}: {firstComment.body.split("\n")[0]}
                </span>
              )}
              {thread.comments.length > 1 && (
                <span className="text-[10px] text-slate-500 shrink-0">
                  ({thread.comments.length})
                </span>
              )}
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {t.prThreadShowResolved}
              </button>
              <button
                type="button"
                onClick={handleToggleResolve}
                disabled={resolving}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
              >
                {resolving ? (
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-2.5 w-2.5" />
                )}
                {t.prThreadUnresolve}
              </button>
            </div>
          </div>
          {actionError && (
            <div className="mt-1 text-[11px] text-rose-400">{actionError}</div>
          )}
        </div>
      );
    }

    return (
      <div
        className={`my-1.5 rounded-lg border font-sans text-xs shadow-sm ${
          thread.is_resolved
            ? "border-emerald-500/30 bg-slate-900/90"
            : "border-sky-500/40 bg-slate-900/95"
        }`}
      >
        {/* Thread header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-2.5 py-1.5 rounded-t-lg">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <MessageSquare
              className={`h-3.5 w-3.5 shrink-0 ${
                thread.is_resolved ? "text-emerald-400" : "text-sky-400"
              }`}
            />
            <span className="text-[11px] font-semibold text-sky-300">
              GitHub PR
            </span>
            {showFileHeader && (
              <button
                type="button"
                onClick={() =>
                  onJumpToFile?.(
                    thread.path,
                    thread.line ?? thread.original_line,
                  )
                }
                className="font-mono text-[11px] text-indigo-300 hover:underline truncate max-w-[280px] cursor-pointer"
                title={thread.path}
              >
                {thread.path}
              </button>
            )}
            {lineLabel && (
              <span className="rounded border border-sky-500/30 bg-sky-950/50 px-1.5 py-0 font-mono text-[10px] text-sky-300">
                {lineLabel}
                {thread.diff_side === "LEFT" ? ` (${t.reviewOldSide})` : ""}
              </span>
            )}
            {thread.is_outdated && (
              <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0 text-[10px] font-medium text-amber-300">
                {t.prThreadOutdated}
              </span>
            )}
            {thread.is_resolved && (
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0 text-[10px] font-medium text-emerald-300">
                <CheckCircle2 className="h-2.5 w-2.5" />
                {t.prThreadResolved}
                {thread.resolved_by ? ` · @${thread.resolved_by}` : ""}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {thread.is_resolved && (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                className="inline-flex items-center gap-0.5 text-[10px] text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <ChevronDown className="h-3 w-3" />
                {t.prThreadHideResolved}
              </button>
            )}
            {onAskAgent && (
              <button
                type="button"
                onClick={() => onAskAgent(thread)}
                className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-950/60 px-2 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-900/60 hover:text-indigo-200 cursor-pointer"
              >
                <Bot className="h-3 w-3" />
                {t.prThreadAskAgent}
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleResolve}
              disabled={resolving}
              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium transition disabled:opacity-50 cursor-pointer ${
                thread.is_resolved
                  ? "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                  : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
              }`}
            >
              {resolving ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
              ) : thread.is_resolved ? (
                <RotateCcw className="h-2.5 w-2.5" />
              ) : (
                <CheckCircle2 className="h-2.5 w-2.5" />
              )}
              {thread.is_resolved ? t.prThreadUnresolve : t.prThreadResolve}
            </button>
          </div>
        </div>

        {/* Comments list */}
        <div className="divide-y divide-slate-800/70">
          {thread.comments.map((comment) => (
            <div key={comment.id} className="px-3 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-slate-200">
                    @{comment.author}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {formatShortTime(comment.created_at)}
                  </span>
                </div>
                {comment.url && (
                  <button
                    type="button"
                    onClick={() => openCommentUrl(comment.url)}
                    title={t.prOpenInBrowser}
                    className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-200">
                {comment.body}
              </div>
            </div>
          ))}
        </div>

        {/* Reply area */}
        <div className="border-t border-slate-800/70 bg-slate-950/40 px-2.5 py-1.5 rounded-b-lg">
          {actionError && (
            <div className="mb-1.5 rounded border border-rose-500/35 bg-rose-950/40 px-2 py-1 text-[11px] text-rose-300">
              {actionError}
            </div>
          )}
          {!replyOpen ? (
            <button
              type="button"
              onClick={() => setReplyOpen(true)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
            >
              <Reply className="h-3 w-3" />
              {t.prThreadReply}
            </button>
          ) : (
            <div className="space-y-1.5">
              <textarea
                rows={2}
                autoFocus
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleSendReply();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setReplyOpen(false);
                  }
                }}
                placeholder={t.prThreadReplyPlaceholder}
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setReplyOpen(false);
                    setReplyBody("");
                    setActionError(null);
                  }}
                  disabled={replying}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  onClick={handleSendReply}
                  disabled={replying || !replyBody.trim()}
                  className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                >
                  {replying ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Send className="h-3 w-3" />
                  )}
                  {t.prThreadSendReply}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  },
);
PrThreadCard.displayName = "PrThreadCard";
