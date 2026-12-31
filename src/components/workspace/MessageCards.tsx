import React, { useEffect, useMemo, useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FileCode,
  Image as ImageIcon,
  Loader2,
  Network,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import type { I18nStrings } from "../../i18n";
import type { TimelineItem, ToolCallEntry } from "../../types";
import { copyTextToClipboard } from "../../utils/clipboard";
import { ErrorBoundary } from "../ErrorBoundary";
import { RichMessageContent } from "../RichMessageContent";

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatElapsed(startedMs: number, nowMs: number): string {
  if (!startedMs || nowMs < startedMs) return "0s";
  const secs = Math.floor((nowMs - startedMs) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

/**
 * Self-contained 1s elapsed timer so ticking does not re-render WorkspaceView
 * or the conversation timeline every second while the agent is working.
 */
export const ElapsedTimer = React.memo(function ElapsedTimer({
  startedAtMs,
}: {
  startedAtMs: number;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAtMs]);

  return (
    <span className="inline-flex items-center gap-1 font-mono text-indigo-300">
      <Clock className="h-3 w-3" />
      {formatElapsed(startedAtMs, nowMs)}
    </span>
  );
});

export const ToolCallCard = React.memo(function ToolCallCard({
  tool,
}: {
  tool: ToolCallEntry;
}) {
  const [expanded, setExpanded] = useState(false);
  const running =
    tool.status === "in_progress" ||
    tool.status === "pending" ||
    tool.status === "running";
  const failed = tool.status === "failed" || tool.status === "error";

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/70 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-slate-900/80"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        )}
        {running ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
        ) : failed ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        )}
        <Wrench className="h-3 w-3 shrink-0 text-slate-400" />
        <span className="min-w-0 flex-1 truncate font-medium text-slate-200">
          {tool.title || tool.kind || "Tool"}
        </span>
        {tool.read_only && (
          <span className="rounded border border-emerald-500/35 bg-emerald-950/60 px-1.5 py-0.5 text-[10px] text-emerald-300">
            read-only
          </span>
        )}
        <span className="font-mono text-[10px] text-slate-400">
          {tool.status}
        </span>
      </button>
      {expanded && (tool.input_preview || tool.output_preview) && (
        <div className="space-y-2 border-t border-slate-800 p-2.5 font-mono text-[11px]">
          {tool.input_preview && (
            <div>
              <div className="mb-1 font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Input
              </div>
              <pre className="max-h-36 overflow-auto rounded bg-slate-900 p-2 text-slate-200 whitespace-pre-wrap break-all">
                {tool.input_preview}
              </pre>
            </div>
          )}
          {tool.output_preview && (
            <div>
              <div className="mb-1 font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Output
              </div>
              <pre className="max-h-48 overflow-auto rounded bg-slate-900 p-2 text-slate-300 whitespace-pre-wrap break-all">
                {tool.output_preview}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function isCompletedToolCall(tool: ToolCallEntry): boolean {
  const s = (tool.status || "").toLowerCase();
  return s === "completed" || s === "done" || s === "success";
}

const ToolCallGroupCard = React.memo(function ToolCallGroupCard({
  tools,
  t,
}: {
  tools: ToolCallEntry[];
  t: I18nStrings;
}) {
  const [expanded, setExpanded] = useState(false);

  const kindCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const tc of tools) {
      const k = (tc.kind || "tool").toLowerCase();
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return Array.from(map.entries()).slice(0, 4);
  }, [tools]);

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/55 text-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition hover:bg-slate-800/60"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        )}
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <span className="font-medium text-slate-200">
          {tools.length} {t.wsToolGroupSummary}
        </span>
        <div className="ml-1 flex flex-wrap items-center gap-1">
          {kindCounts.map(([k, count]) => (
            <span
              key={k}
              className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
            >
              {k} ×{count}
            </span>
          ))}
        </div>
        <span className="ml-auto shrink-0 text-[10px] text-slate-400">
          {expanded ? t.wsCollapseAll : t.wsExpandAll}
        </span>
      </button>
      {expanded && (
        <div className="space-y-1.5 border-t border-slate-800 p-2">
          {tools.map((tc) => (
            <ToolCallCard key={tc.tool_call_id} tool={tc} />
          ))}
        </div>
      )}
    </div>
  );
});

const ToolCallList = React.memo(function ToolCallList({
  tools,
  streaming,
  t,
}: {
  tools: ToolCallEntry[];
  streaming: boolean;
  t: I18nStrings;
}) {
  const segments = useMemo(() => {
    const out: Array<
      | { kind: "single"; tool: ToolCallEntry }
      | { kind: "group"; tools: ToolCallEntry[] }
    > = [];
    const minGroupSize = streaming ? 3 : 2;
    let buf: ToolCallEntry[] = [];
    const flush = () => {
      if (buf.length >= minGroupSize) {
        out.push({ kind: "group", tools: buf });
      } else {
        for (const tc of buf) out.push({ kind: "single", tool: tc });
      }
      buf = [];
    };
    for (const tc of tools) {
      if (isCompletedToolCall(tc)) {
        buf.push(tc);
      } else {
        flush();
        out.push({ kind: "single", tool: tc });
      }
    }
    flush();
    return out;
  }, [tools, streaming]);

  return (
    <div className="space-y-1.5">
      {segments.map((seg) =>
        seg.kind === "single" ? (
          <ToolCallCard key={seg.tool.tool_call_id} tool={seg.tool} />
        ) : (
          <ToolCallGroupCard
            key={`grp-${seg.tools[0].tool_call_id}`}
            tools={seg.tools}
            t={t}
          />
        ),
      )}
    </div>
  );
});

export const CopyMessageButton = React.memo(function CopyMessageButton({
  text,
  t,
  className = "",
}: {
  text: string;
  t: I18nStrings;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? t.copied : t.copy}
      className={`inline-flex select-none items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition ${className}`}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-400" />
          <span>{t.copied}</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>{t.copy}</span>
        </>
      )}
    </button>
  );
});

export const AssistantMessageCard = React.memo(function AssistantMessageCard({
  item,
  t,
}: {
  item: Extract<TimelineItem, { kind: "assistant" }>;
  t: I18nStrings;
}) {
  const [thoughtOpen, setThoughtOpen] = useState(false);

  return (
    <div className="group/msg flex gap-3">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-lg border border-indigo-500/35 bg-indigo-950/70 text-indigo-300">
        <Bot className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1 space-y-2 rounded-xl border border-slate-800 bg-slate-900/75 px-4 py-3 select-text">
        {/* Collapsible thinking block */}
        {item.thought.trim().length > 0 && (
          <div className="rounded-lg border border-slate-800 bg-slate-950/60">
            <button
              type="button"
              onClick={() => setThoughtOpen((v) => !v)}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-slate-400 hover:text-slate-200"
            >
              {thoughtOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              <Sparkles className="h-3 w-3 text-indigo-400" />
              <span className="font-medium">{t.wsThinking}</span>
              <span className="font-mono text-[10px] text-slate-500">
                ({item.thought.length} chars)
              </span>
              {item.streaming && !item.text && (
                <Loader2 className="ml-auto h-3 w-3 animate-spin text-indigo-400" />
              )}
            </button>
            {thoughtOpen && (
              <div className="max-h-56 overflow-auto border-t border-slate-800 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-400">
                {item.thought}
              </div>
            )}
          </div>
        )}

        {/* Tool call cards (consecutive completed calls grouped) */}
        {item.tool_calls.length > 0 && (
          <ToolCallList
            tools={item.tool_calls}
            streaming={item.streaming}
            t={t}
          />
        )}

        {/* Main streaming Markdown + Sandboxed HTML response */}
        {item.text.length > 0 ? (
          <ErrorBoundary
            variant="inline"
            fallbackText={item.text}
            resetKey={item.text.length}
          >
            <RichMessageContent content={item.text} streaming={item.streaming} />
          </ErrorBoundary>
        ) : item.streaming ? (
          <div className="flex items-center gap-2 py-1 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
            {t.wsGenerating}
          </div>
        ) : null}

        {/* Footer metadata */}
        {!item.streaming && (item.text.length > 0 || item.usage) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
            <div className="flex flex-wrap items-center gap-3 font-mono">
              {item.usage && (
                <span>
                  in {formatTokens(item.usage.input_tokens)} · out{" "}
                  {formatTokens(item.usage.output_tokens)}
                  {item.usage.cached_read_tokens > 0
                    ? ` · cached ${formatTokens(item.usage.cached_read_tokens)}`
                    : ""}
                </span>
              )}
              {item.stop_reason && item.stop_reason !== "end_turn" && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                  {item.stop_reason}
                </span>
              )}
            </div>
            {item.text.length > 0 && (
              <CopyMessageButton
                text={item.text}
                t={t}
                className="text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
});

export interface TimelineListProps {
  timeline: TimelineItem[];
  inSessionSearchOpen: boolean;
  activeInSessionMatchId: string | null;
  inSessionMatchSet: Set<string>;
  onOpenLightbox: (img: { src: string; name: string }) => void;
  t: I18nStrings;
}

/**
 * Memoized conversation timeline so keystrokes in the composer, slash menu navigation,
 * and panel toggles do not re-reconcile hundreds of rendered messages.
 */
export const TimelineList = React.memo(function TimelineList({
  timeline,
  inSessionSearchOpen,
  activeInSessionMatchId,
  inSessionMatchSet,
  onOpenLightbox,
  t,
}: TimelineListProps) {
  return (
    <>
      {timeline.map((item) => {
        const isSearchActive =
          inSessionSearchOpen && activeInSessionMatchId === item.id;
        const isSearchHit =
          inSessionSearchOpen && inSessionMatchSet.has(item.id);
        const searchRingCls = isSearchActive
          ? "ring-2 ring-amber-400/90 rounded-2xl transition"
          : isSearchHit
            ? "ring-1 ring-amber-400/45 rounded-2xl transition"
            : "";

        if (item.kind === "user") {
          return (
            <div
              key={item.id}
              data-timeline-id={item.id}
              className="group/user flex justify-end"
            >
              <div
                className={`max-w-[85%] rounded-2xl rounded-tr-sm border border-indigo-500/40 bg-indigo-950/75 px-4 py-2.5 text-[13.5px] text-slate-100 select-text ${searchRingCls}`}
              >
                {item.from_peer_project && (
                  <div className="mb-1 inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                    <Network className="h-3 w-3" />
                    {t.wsPeerFrom}: {item.from_peer_project}
                  </div>
                )}
                {item.attachments && item.attachments.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {item.attachments.map((att, idx) =>
                      att.kind === "image" && att.preview_data_url ? (
                        <button
                          key={`${att.name}-${idx}`}
                          type="button"
                          onClick={() =>
                            onOpenLightbox({
                              src: att.preview_data_url!,
                              name: att.name,
                            })
                          }
                          className="group relative overflow-hidden rounded-lg border border-indigo-400/40 bg-slate-950/70"
                          title={att.name}
                        >
                          <img
                            src={att.preview_data_url}
                            alt={att.name}
                            className="h-20 max-w-[160px] object-cover transition group-hover:scale-105"
                          />
                        </button>
                      ) : (
                        <span
                          key={`${att.name}-${idx}`}
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-400/35 bg-slate-950/60 px-2 py-0.5 font-mono text-[11px] text-indigo-200"
                          title={att.relative_path ?? att.name}
                        >
                          {att.kind === "image" ? (
                            <ImageIcon className="h-3 w-3 text-indigo-300" />
                          ) : (
                            <FileCode className="h-3 w-3 text-indigo-300" />
                          )}
                          <span className="max-w-[200px] truncate">
                            {att.relative_path ?? att.name}
                          </span>
                        </span>
                      ),
                    )}
                  </div>
                )}
                {item.text && (
                  <div className="whitespace-pre-wrap break-words leading-relaxed">
                    {item.text}
                  </div>
                )}
                {item.text && (
                  <div className="mt-1.5 flex justify-end">
                    <CopyMessageButton
                      text={item.text}
                      t={t}
                      className="text-indigo-200/80 opacity-60 hover:bg-indigo-900/70 hover:text-slate-100 hover:opacity-100 group-hover/user:opacity-100"
                    />
                  </div>
                )}
              </div>
            </div>
          );
        }
        if (item.kind === "assistant") {
          return (
            <div
              key={item.id}
              data-timeline-id={item.id}
              className={searchRingCls}
            >
              <AssistantMessageCard item={item} t={t} />
            </div>
          );
        }
        if (item.kind === "peer_notice") {
          const copyablePeerText = item.content
            ? `${item.summary}\n${item.content}`
            : item.summary;
          return (
            <div
              key={item.id}
              data-timeline-id={item.id}
              className={`group/peer rounded-xl border border-sky-500/35 bg-sky-950/40 px-3.5 py-2.5 text-xs select-text ${searchRingCls}`}
            >
              <div className="flex items-center gap-2 font-medium text-sky-300">
                <Network className="h-3.5 w-3.5 shrink-0" />
                <span>{item.summary}</span>
                <span className="ml-auto rounded bg-slate-900/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {item.peer_project_name}
                </span>
                <CopyMessageButton
                  text={copyablePeerText}
                  t={t}
                  className="text-sky-300/80 opacity-60 hover:bg-sky-900/60 hover:text-slate-100 hover:opacity-100 group-hover/peer:opacity-100"
                />
              </div>
              {item.content && (
                <div className="mt-1 whitespace-pre-wrap break-words text-slate-300">
                  {item.content}
                </div>
              )}
            </div>
          );
        }
        const sysCls =
          item.level === "error"
            ? "border-rose-500/40 bg-rose-950/50 text-rose-200"
            : item.level === "warning"
              ? "border-amber-500/40 bg-amber-950/50 text-amber-200"
              : "border-slate-800 bg-slate-900/60 text-slate-300";
        return (
          <div
            key={item.id}
            data-timeline-id={item.id}
            className={`group/sys flex items-start justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs select-text ${sysCls} ${searchRingCls}`}
          >
            <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
              {item.text}
            </div>
            {item.text && (
              <CopyMessageButton
                text={item.text}
                t={t}
                className="shrink-0 opacity-60 hover:bg-slate-800/70 hover:text-slate-100 hover:opacity-100 group-hover/sys:opacity-100"
              />
            )}
          </div>
        );
      })}
    </>
  );
});
