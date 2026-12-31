import React, { useEffect, useRef, useState } from "react";
import {
  Clock,
  FolderGit2,
  Loader2,
  MessageSquare,
  Play,
  Search,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { api } from "../api";
import type { I18nStrings } from "../i18n";
import type { SessionSearchHit } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
  currentProjectId: string | null;
  currentProjectName: string | null;
  onSelectHit: (hit: SessionSearchHit) => void;
  t: I18nStrings;
}

function HighlightedText({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  const qLower = q.toLowerCase();
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === qLower ? (
          <mark
            key={i}
            className="rounded bg-amber-500/30 px-0.5 text-amber-200"
          >
            {part}
          </mark>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      )}
    </>
  );
}

export const SessionSearchModal: React.FC<Props> = ({
  open,
  onClose,
  currentProjectId,
  currentProjectName,
  onSelectHit,
  t,
}) => {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"project" | "all">(
    currentProjectId ? "project" : "all",
  );
  const [hits, setHits] = useState<SessionSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (open) {
      setScope(currentProjectId ? "project" : "all");
      setActiveIndex(0);
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    }
  }, [open, currentProjectId]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setHits([]);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      const targetProj = scope === "project" ? currentProjectId : null;
      api
        .agentSearchSessions(trimmed, targetProj, 40)
        .then((res) => {
          if (reqSeqRef.current !== seq) return;
          setHits(res);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (reqSeqRef.current !== seq) return;
          setError(String(err));
        })
        .finally(() => {
          if (reqSeqRef.current === seq) setLoading(false);
        });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, query, scope, currentProjectId]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown" && hits.length > 0) {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % hits.length);
      return;
    }
    if (e.key === "ArrowUp" && hits.length > 0) {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + hits.length) % hits.length);
      return;
    }
    if (e.key === "Enter" && hits[activeIndex]) {
      e.preventDefault();
      const chosen = hits[activeIndex];
      if (chosen.project_id) {
        onSelectHit(chosen);
        onClose();
      }
    }
  };

  const roleBadge = (role: string) => {
    if (role === "user") {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-indigo-950/80 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300 border border-indigo-500/30">
          <User className="h-2.5 w-2.5" />
          {t.searchRoleUser}
        </span>
      );
    }
    if (role === "assistant") {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-emerald-950/80 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 border border-emerald-500/30">
          <Sparkles className="h-2.5 w-2.5" />
          {t.searchRoleAssistant}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 border border-slate-700">
        <MessageSquare className="h-2.5 w-2.5" />
        {t.searchRoleTitle}
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-16 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="flex max-h-[75vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header & Search Input */}
        <div className="border-b border-slate-800 px-4 py-3">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
              <Search className="h-4 w-4 text-indigo-400" />
              <span>{t.searchHistoryTitle}</span>
            </div>
            <div className="flex items-center gap-2">
              {currentProjectId && (
                <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setScope("project")}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      scope === "project"
                        ? "bg-indigo-600 text-white"
                        : "text-slate-300 hover:text-slate-100"
                    }`}
                  >
                    {currentProjectName
                      ? `${t.searchScopeProject} (${currentProjectName})`
                      : t.searchScopeProject}
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope("all")}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      scope === "all"
                        ? "bg-indigo-600 text-white"
                        : "text-slate-300 hover:text-slate-100"
                    }`}
                  >
                    {t.searchScopeAll}
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                title="Esc"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.searchHistoryPlaceholder}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-9 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            {loading && (
              <Loader2 className="absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 animate-spin text-indigo-400" />
            )}
          </div>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto p-3">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {!error && query.trim().length < 2 && (
            <div className="py-10 text-center text-xs text-slate-400">
              {t.searchMinCharsHint}
            </div>
          )}

          {!error && query.trim().length >= 2 && !loading && hits.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-400">
              {t.searchNoResults}
            </div>
          )}

          {hits.length > 0 && (
            <div className="space-y-1.5">
              {hits.map((hit, idx) => {
                const canResume = Boolean(hit.project_id);
                const isSameProject =
                  hit.project_id && hit.project_id === currentProjectId;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={`${hit.session_id}-${idx}`}
                    type="button"
                    disabled={!canResume}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      if (!canResume) return;
                      onSelectHit(hit);
                      onClose();
                    }}
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition ${
                      isActive
                        ? "border-indigo-500/60 bg-slate-800/90"
                        : "border-slate-800 bg-slate-950/70 hover:border-slate-700 hover:bg-slate-800/60"
                    } ${!canResume ? "cursor-default opacity-75" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-100">
                        <HighlightedText text={hit.title} query={query} />
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {roleBadge(hit.role)}
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          {hit.total_matches_in_session} {t.searchMatchesCount}
                        </span>
                      </div>
                    </div>

                    <div className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-300">
                      <HighlightedText text={hit.snippet} query={query} />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                      <div className="flex items-center gap-2">
                        {hit.project_name ? (
                          <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-medium text-slate-200">
                            <FolderGit2 className="h-2.5 w-2.5 text-indigo-400" />
                            {hit.project_name}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900/60 px-1.5 py-0.5 font-mono text-slate-500">
                            {t.searchExternalSession}: {hit.cwd || hit.session_id.slice(0, 12)}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Clock className="h-2.5 w-2.5" />
                          {(hit.timestamp || hit.updated_at).slice(0, 16).replace("T", " ")}
                        </span>
                      </div>
                      {canResume && (
                        <span className="inline-flex items-center gap-1 font-medium text-indigo-300">
                          <Play className="h-2.5 w-2.5" />
                          {isSameProject
                            ? t.searchResumeAction
                            : t.searchSwitchAndResume}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
