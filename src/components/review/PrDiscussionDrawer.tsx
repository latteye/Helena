import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  MessageSquare,
  MessagesSquare,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import { api } from "../../api";
import type { I18nStrings } from "../../i18n";
import type {
  BranchPrInfo,
  PrReviewDiscussion,
  PrReviewThread,
} from "../../types";
import { PrThreadCard } from "./PrThreadCard";

interface Props {
  pr: BranchPrInfo;
  discussion: PrReviewDiscussion | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onClose: () => void;
  onOpenSubmitReview?: () => void;
  onJumpToFile: (path: string, line?: number | null) => void;
  onReplyThread: (threadId: string, body: string) => Promise<void>;
  onToggleResolveThread: (threadId: string, resolved: boolean) => Promise<void>;
  onAddIssueComment: (body: string) => Promise<void>;
  onAskAgentThread?: (thread: PrReviewThread) => void;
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

export const PrDiscussionDrawer: React.FC<Props> = ({
  pr,
  discussion,
  loading,
  error,
  onRefresh,
  onClose,
  onOpenSubmitReview,
  onJumpToFile,
  onReplyThread,
  onToggleResolveThread,
  onAddIssueComment,
  onAskAgentThread,
  t,
}) => {
  const [activeTab, setActiveTab] = useState<"threads" | "conversation">(
    "threads",
  );
  const [onlyUnresolved, setOnlyUnresolved] = useState(true);
  const [newCommentBody, setNewCommentBody] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);

  const threads = discussion?.threads ?? [];
  const issueComments = discussion?.issue_comments ?? [];
  const unresolvedCount = useMemo(
    () => threads.filter((th) => !th.is_resolved).length,
    [threads],
  );
  const visibleThreads = useMemo(
    () => (onlyUnresolved ? threads.filter((th) => !th.is_resolved) : threads),
    [threads, onlyUnresolved],
  );

  const handlePostIssueComment = async () => {
    const trimmed = newCommentBody.trim();
    if (!trimmed || postingComment) return;
    setPostingComment(true);
    setCommentError(null);
    try {
      await onAddIssueComment(trimmed);
      setNewCommentBody("");
    } catch (err) {
      setCommentError(String(err));
    } finally {
      setPostingComment(false);
    }
  };

  return (
    <div className="border-b border-sky-500/35 bg-slate-950/95">
      {/* Drawer Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-800 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab("threads")}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                activeTab === "threads"
                  ? "bg-sky-600/25 text-sky-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <MessageSquare className="h-3 w-3" />
              <span>{t.prDrawerTabThreads}</span>
              <span className="rounded-full bg-slate-800 px-1.5 py-0 font-mono text-[10px]">
                {unresolvedCount}/{threads.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("conversation")}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                activeTab === "conversation"
                  ? "bg-sky-600/25 text-sky-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <MessagesSquare className="h-3 w-3" />
              <span>{t.prDrawerTabConversation}</span>
              <span className="rounded-full bg-slate-800 px-1.5 py-0 font-mono text-[10px]">
                {issueComments.length}
              </span>
            </button>
          </div>

          {activeTab === "threads" && (
            <div className="inline-flex rounded-md border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setOnlyUnresolved(true)}
                className={`rounded px-2 py-0.5 cursor-pointer ${
                  onlyUnresolved
                    ? "bg-slate-800 text-slate-100 font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t.prDrawerFilterUnresolved} ({unresolvedCount})
              </button>
              <button
                type="button"
                onClick={() => setOnlyUnresolved(false)}
                className={`rounded px-2 py-0.5 cursor-pointer ${
                  !onlyUnresolved
                    ? "bg-slate-800 text-slate-100 font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t.prDrawerFilterAll} ({threads.length})
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {pr.state === "OPEN" && onOpenSubmitReview && (
            <button
              type="button"
              onClick={onOpenSubmitReview}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
            >
              <CheckCircle2 className="h-3 w-3" />
              {t.prSubmitReviewBtn}
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title={t.prRefresh}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="max-h-80 overflow-y-auto px-3 py-2.5">
        {error && (
          <div className="mb-2 rounded-md border border-rose-500/35 bg-rose-950/40 px-2.5 py-1.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        {loading && !discussion ? (
          <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
            <span>{t.loading}</span>
          </div>
        ) : activeTab === "threads" ? (
          visibleThreads.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-500">
              {threads.length > 0 && onlyUnresolved
                ? t.prThreadsAllResolved
                : t.prDrawerEmptyThreads}
            </div>
          ) : (
            <div className="space-y-2">
              {visibleThreads.map((thread) => (
                <PrThreadCard
                  key={thread.id}
                  thread={thread}
                  showFileHeader
                  onJumpToFile={(path, line) => {
                    onJumpToFile(path, line);
                    onClose();
                  }}
                  onReply={onReplyThread}
                  onToggleResolve={onToggleResolveThread}
                  onAskAgent={onAskAgentThread}
                  t={t}
                />
              ))}
            </div>
          )
        ) : (
          <div className="space-y-2.5">
            {issueComments.length === 0 ? (
              <div className="py-3 text-center text-xs text-slate-500">
                {t.prDrawerEmptyConversation}
              </div>
            ) : (
              issueComments.map((c) => (
                <div
                  key={c.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-200">
                        @{c.author}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {formatShortTime(c.created_at)}
                      </span>
                    </div>
                    {c.url && (
                      <button
                        type="button"
                        onClick={() => api.openExternalUrl(c.url!).catch(() => {})}
                        className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  <div className="mt-1 whitespace-pre-wrap break-words text-slate-200 leading-relaxed">
                    {c.body}
                  </div>
                </div>
              ))
            )}

            {/* New top-level comment composer */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 space-y-2">
              {commentError && (
                <div className="rounded border border-rose-500/35 bg-rose-950/40 px-2 py-1 text-[11px] text-rose-300">
                  {commentError}
                </div>
              )}
              <textarea
                rows={2}
                value={newCommentBody}
                onChange={(e) => setNewCommentBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    handlePostIssueComment();
                  }
                }}
                placeholder={t.prDrawerNewCommentPlaceholder}
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handlePostIssueComment}
                  disabled={postingComment || !newCommentBody.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                >
                  {postingComment ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {t.prDrawerPostComment}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
