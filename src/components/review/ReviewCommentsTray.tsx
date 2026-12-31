import React from "react";
import {
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Send,
  Trash2,
} from "lucide-react";
import type { I18nStrings } from "../../i18n";
import { formatLineRange, type ReviewComment } from "./reviewUtils";

interface Props {
  comments: ReviewComment[];
  trayExpanded: boolean;
  onToggleTray: () => void;
  onJumpToComment: (comment: ReviewComment) => void;
  onDeleteComment: (id: string) => void;
  onClearComments: () => void;
  onSendAllComments?: () => void;
  onSubmitToPr?: () => void;
  t: I18nStrings;
}

export const ReviewCommentsTray: React.FC<Props> = React.memo(
  ({
    comments,
    trayExpanded,
    onToggleTray,
    onJumpToComment,
    onDeleteComment,
    onClearComments,
    onSendAllComments,
    onSubmitToPr,
    t,
  }) => {
    if (comments.length === 0) return null;

    return (
      <div className="border-t border-indigo-500/40 bg-slate-900">
        {trayExpanded && (
          <div className="max-h-52 divide-y divide-slate-800 overflow-y-auto border-b border-slate-800 bg-slate-950/90 px-3 py-1">
            {comments.map((c) => (
              <div
                key={c.id}
                className="flex items-start justify-between gap-2 py-2 text-xs"
              >
                <button
                  type="button"
                  onClick={() => onJumpToComment(c)}
                  className="min-w-0 flex-1 text-left hover:text-indigo-300"
                >
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-indigo-300">
                    <span className="truncate font-semibold">{c.filePath}</span>
                    <span className="rounded border border-indigo-500/35 bg-indigo-950/60 px-1 py-0 text-[10px]">
                      {formatLineRange(c.lineNumber, c.endLine)}
                      {c.side === "old" ? ` (${t.reviewOldSide})` : ""}
                    </span>
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-slate-200">
                    {c.body}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteComment(c.id)}
                  title={t.reviewDeleteComment}
                  className="rounded p-1 text-slate-400 hover:bg-rose-950/60 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <button
            type="button"
            onClick={onToggleTray}
            className="inline-flex items-center gap-2 text-xs font-medium text-indigo-300 hover:text-indigo-200"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>
              {comments.length} {t.reviewCommentsQueued}
            </span>
            {trayExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" />
            )}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClearComments}
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700 hover:text-slate-100"
            >
              {t.reviewClearComments}
            </button>
            {onSubmitToPr && (
              <button
                type="button"
                onClick={onSubmitToPr}
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-600/20 px-3 py-1 text-xs font-semibold text-emerald-200 shadow-xs hover:bg-emerald-600/35 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                {t.prTraySubmitToPr} ({comments.length})
              </button>
            )}
            {onSendAllComments && (
              <button
                type="button"
                onClick={onSendAllComments}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500"
              >
                <Send className="h-3.5 w-3.5" />
                {t.reviewSendAllComments} ({comments.length})
              </button>
            )}
          </div>
        </div>
      </div>
    );
  },
);
ReviewCommentsTray.displayName = "ReviewCommentsTray";
