import { useEffect, useState } from "react";
import { Check, Copy, FileText, Layers, Loader2, X } from "lucide-react";
import { api } from "../api";
import type { I18nDict } from "../i18n";
import type { EffectiveInstructionPreview } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";
import { MarkdownPreview } from "./MarkdownEditor";

interface Props {
  projectId: string | null;
  onClose: () => void;
  t: I18nDict;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function EffectiveStackModal({ projectId, onClose, t, onNotify }: Props) {
  const [data, setData] = useState<EffectiveInstructionPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"stack" | "codex" | "copilot">("stack");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!projectId) {
      setData(null);
      return;
    }
    setLoading(true);
    setTab("stack");
    api
      .previewProjectEffectiveInstructions(projectId)
      .then((res) => setData(res))
      .catch((err) => onNotify(String(err), true))
      .finally(() => setLoading(false));
  }, [projectId, onNotify]);

  if (!projectId) return null;

  async function handleCopyCodex() {
    if (!data) return;
    const ok = await copyTextToClipboard(data.codex_agents_md);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[86vh] flex flex-col rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-400" />
              {t.effectiveStackTitle} — <span className="font-mono text-indigo-300">{projectId}</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {t.effectiveStackSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 py-2.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5">
            {(
              [
                { id: "stack", label: `1→2→3 Stack (${data?.layers.length ?? 0})` },
                { id: "copilot", label: `Copilot (${data?.copilot_files.length ?? 0})` },
                { id: "codex", label: "Codex AGENTS.md" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`rounded-md px-3 py-1 text-xs transition cursor-pointer ${
                  tab === item.id
                    ? "bg-indigo-600 text-white font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {data && (
            <div className="text-[11px] font-mono text-slate-400">
              {data.total_lines} {t.mdLines} · {data.total_chars} {t.mdChars}
            </div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              {t.loading}
            </div>
          ) : !data || data.layers.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              {t.effectiveNoInstructions}
            </div>
          ) : tab === "stack" ? (
            <div className="space-y-4">
              {data.layers.map((doc, idx) => {
                const badge =
                  doc.layer === "global"
                    ? { label: t.layerGlobalBadge, cls: "bg-indigo-950 text-indigo-300 border-indigo-500/40" }
                    : doc.layer === "repo"
                      ? { label: t.layerRepoBadge, cls: "bg-sky-950 text-sky-300 border-sky-500/40" }
                      : { label: t.layerProjectBadge, cls: "bg-emerald-950 text-emerald-300 border-emerald-500/40" };
                return (
                  <div
                    key={`${doc.layer}:${doc.id}:${idx}`}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 overflow-hidden"
                  >
                    <div className="px-4 py-2 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-mono text-slate-500">
                          #{idx + 1}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                        <span className="text-xs font-mono font-semibold text-slate-100">
                          {doc.id}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono text-slate-500">
                        {doc.content.split("\n").length} {t.mdLines}
                      </span>
                    </div>
                    <div className="p-4">
                      <MarkdownPreview content={doc.content} />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : tab === "copilot" ? (
            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-300 mb-2">
                {t.effectiveCopilotFiles}
              </div>
              {data.copilot_files.map((file, idx) => (
                <div
                  key={file}
                  className="flex items-center gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2 font-mono text-xs text-slate-200"
                >
                  <span className="text-slate-500">#{idx + 1}</span>
                  <FileText className="w-3.5 h-3.5 text-indigo-400" />
                  <span>{file}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-300">
                  {t.effectiveCodexOutput}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyCodex()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copied ? t.saved : "Copy"}
                </button>
              </div>
              <pre className="rounded-lg border border-slate-800 bg-slate-950 p-4 font-mono text-xs text-slate-200 whitespace-pre-wrap leading-relaxed select-text">
                {data.codex_agents_md}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
