import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  MessageSquare,
  Send,
  X,
  XCircle,
} from "lucide-react";
import type { I18nStrings } from "../../i18n";
import type {
  BranchPrInfo,
  PrNewInlineComment,
  PrReviewSubmitEvent,
} from "../../types";
import { formatLineRange, type ReviewComment } from "./reviewUtils";

interface Props {
  pr: BranchPrInfo;
  repoName: string;
  viewerLogin?: string | null;
  localComments: ReviewComment[];
  onSubmit: (
    event: PrReviewSubmitEvent,
    body: string,
    inlineComments: PrNewInlineComment[],
    clearIncludedLocalComments: boolean,
  ) => Promise<void>;
  onClose: () => void;
  t: I18nStrings;
}

export const SubmitPrReviewModal: React.FC<Props> = ({
  pr,
  repoName,
  viewerLogin,
  localComments,
  onSubmit,
  onClose,
  t,
}) => {
  const isSelfAuthor = Boolean(
    viewerLogin &&
      pr.author &&
      viewerLogin.trim().toLowerCase() === pr.author.trim().toLowerCase(),
  );

  const [event, setEvent] = useState<PrReviewSubmitEvent>("COMMENT");
  const [body, setBody] = useState("");
  const [includeInline, setIncludeInline] = useState(localComments.length > 0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, submitting]);

  const convertedInlineComments = useMemo<PrNewInlineComment[]>(() => {
    if (!includeInline) return [];
    return localComments
      .filter((c) => c.lineNumber > 0 && c.body.trim().length > 0)
      .map((c) => {
        const startLine =
          c.endLine && c.endLine !== c.lineNumber
            ? Math.min(c.lineNumber, c.endLine)
            : null;
        const endLine =
          c.endLine && c.endLine !== c.lineNumber
            ? Math.max(c.lineNumber, c.endLine)
            : c.lineNumber;
        return {
          path: c.filePath,
          line: endLine,
          start_line: startLine,
          side: c.side === "old" ? "LEFT" : "RIGHT",
          body: c.body.trim(),
        };
      });
  }, [includeInline, localComments]);

  const canSubmit =
    !submitting &&
    (event === "APPROVE" ||
      body.trim().length > 0 ||
      convertedInlineComments.length > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(
        event,
        body.trim(),
        convertedInlineComments,
        includeInline && convertedInlineComments.length > 0,
      );
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100">
              {t.prSubmitReviewTitle}
            </h3>
            <p className="mt-0.5 truncate text-xs text-slate-400">
              <span className="font-mono text-indigo-300">#{pr.number}</span> ·{" "}
              {pr.title} ({repoName})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-4">
          {isSelfAuthor && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t.prSubmitReviewSelfWarning}</span>
            </div>
          )}

          {/* Review event cards */}
          <div className="space-y-2">
            {(
              [
                {
                  id: "COMMENT" as PrReviewSubmitEvent,
                  title: t.prSubmitReviewEventComment,
                  desc: t.prSubmitReviewEventCommentDesc,
                  icon: <MessageSquare className="h-4 w-4 text-sky-400" />,
                  disabled: false,
                  activeClass: "border-sky-500/60 bg-sky-500/10",
                },
                {
                  id: "APPROVE" as PrReviewSubmitEvent,
                  title: t.prSubmitReviewEventApprove,
                  desc: t.prSubmitReviewEventApproveDesc,
                  icon: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
                  disabled: isSelfAuthor,
                  activeClass: "border-emerald-500/60 bg-emerald-500/10",
                },
                {
                  id: "REQUEST_CHANGES" as PrReviewSubmitEvent,
                  title: t.prSubmitReviewEventRequestChanges,
                  desc: t.prSubmitReviewEventRequestChangesDesc,
                  icon: <XCircle className="h-4 w-4 text-rose-400" />,
                  disabled: isSelfAuthor,
                  activeClass: "border-rose-500/60 bg-rose-500/10",
                },
              ] as const
            ).map((opt) => (
              <label
                key={opt.id}
                className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition ${
                  opt.disabled
                    ? "cursor-not-allowed border-slate-800 bg-slate-950/40 opacity-50"
                    : event === opt.id
                      ? `cursor-pointer ${opt.activeClass}`
                      : "cursor-pointer border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <input
                  type="radio"
                  name="pr-review-event"
                  value={opt.id}
                  checked={event === opt.id}
                  disabled={opt.disabled}
                  onChange={() => setEvent(opt.id)}
                  className="mt-0.5 accent-indigo-500"
                />
                <div className="mt-0.5 shrink-0">{opt.icon}</div>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-100">{opt.title}</div>
                  <div className="text-[11px] text-slate-400">{opt.desc}</div>
                </div>
              </label>
            ))}
          </div>

          {/* Review summary body */}
          <div>
            <textarea
              rows={3}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t.prSubmitReviewBodyPlaceholder}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {/* Queued local inline comments */}
          {localComments.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeInline}
                  onChange={(e) => setIncludeInline(e.target.checked)}
                  className="accent-indigo-500"
                />
                <span>
                  {t.prSubmitReviewIncludeInline} ({localComments.length})
                </span>
              </label>
              {includeInline && (
                <div className="max-h-32 divide-y divide-slate-800/80 overflow-y-auto pl-5 text-[11px]">
                  {localComments.map((c) => (
                    <div key={c.id} className="py-1">
                      <span className="font-mono text-indigo-300">
                        {c.filePath} {formatLineRange(c.lineNumber, c.endLine)}
                        {c.side === "old" ? ` (${t.reviewOldSide})` : ""}
                      </span>
                      <div className="truncate text-slate-400">{c.body}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-slate-800 pt-3">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold text-white transition disabled:opacity-50 cursor-pointer ${
                event === "APPROVE"
                  ? "bg-emerald-600 hover:bg-emerald-500"
                  : event === "REQUEST_CHANGES"
                    ? "bg-rose-600 hover:bg-rose-500"
                    : "bg-indigo-600 hover:bg-indigo-500"
              }`}
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {submitting ? t.prSubmitReviewSubmitting : t.prSubmitReviewBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
