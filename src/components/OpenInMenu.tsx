import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Code2,
  Copy,
  ExternalLink,
  FolderOpen,
  Terminal,
} from "lucide-react";
import { api } from "../api";
import type { I18nDict } from "../i18n";
import type { EditorInfo } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";

let cachedEditors: EditorInfo[] | null = null;
let pendingEditorsPromise: Promise<EditorInfo[]> | null = null;

function loadDetectedEditors(): Promise<EditorInfo[]> {
  if (cachedEditors) return Promise.resolve(cachedEditors);
  if (!pendingEditorsPromise) {
    pendingEditorsPromise = api
      .detectInstalledEditors()
      .then((list) => {
        cachedEditors = list;
        return list;
      })
      .catch(() => []);
  }
  return pendingEditorsPromise;
}

interface OpenInMenuProps {
  path: string;
  t: I18nDict;
  line?: number | null;
  compact?: boolean;
  align?: "left" | "right";
  onOpenEmbeddedTerminal?: (path: string) => void;
  onError?: (err: string) => void;
  onCopied?: (text: string) => void;
}

export function OpenInMenu({
  path,
  t,
  line,
  compact = false,
  align = "right",
  onOpenEmbeddedTerminal,
  onError,
  onCopied,
}: OpenInMenuProps) {
  const [open, setOpen] = useState(false);
  const [editors, setEditors] = useState<EditorInfo[]>(cachedEditors ?? []);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    void loadDetectedEditors().then((list) => {
      if (active) setEditors(list);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const availableEditors = editors.filter((e) => e.available);
  const displayTarget = line ? `${path}:${line}` : path;

  const handleOpen = async (editorId: string) => {
    setOpen(false);
    try {
      await api.openInEditor(editorId, path, line ?? null);
    } catch (err) {
      onError?.(String(err));
    }
  };

  const handleCopyPath = async () => {
    setOpen(false);
    const ok = await copyTextToClipboard(displayTarget);
    if (ok) {
      setCopied(true);
      onCopied?.(displayTarget);
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      onError?.("Failed to copy path to clipboard");
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!path.trim()}
        className={`inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-800 hover:border-slate-600 disabled:opacity-40 transition ${
          compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1 text-xs"
        }`}
        title={t.openInTooltip}
      >
        <ExternalLink className={compact ? "w-3 h-3" : "w-3.5 h-3.5"} />
        <span>{t.openInButton}</span>
        <ChevronDown className="w-3 h-3 text-slate-400" />
      </button>

      {open && (
        <div
          className={`absolute top-full mt-1 z-40 w-52 rounded-lg border border-slate-700 bg-slate-900 shadow-xl py-1 text-xs ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {availableEditors.length > 0 && (
            <>
              <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-slate-500">
                {t.openInEditors}
              </div>
              {availableEditors.map((ed) => (
                <button
                  key={ed.id}
                  type="button"
                  onClick={() => void handleOpen(ed.id)}
                  className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-200 hover:bg-indigo-600/20 hover:text-indigo-200 transition cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="truncate">{ed.name}</span>
                  {line ? (
                    <span className="ml-auto text-[10px] font-mono text-slate-500">
                      :{line}
                    </span>
                  ) : null}
                </button>
              ))}
              <div className="my-1 border-t border-slate-800" />
            </>
          )}

          {onOpenEmbeddedTerminal ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenEmbeddedTerminal(path);
                }}
                className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-200 hover:bg-emerald-600/15 hover:text-emerald-200 transition cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>{t.openInEmbeddedTerminal}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleOpen("terminal")}
                className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-300 hover:bg-slate-800 transition cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{t.openInExternalTerminal}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleOpen("terminal")}
              className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-200 hover:bg-slate-800 transition cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{t.openInTerminal}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleOpen("file_manager")}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-200 hover:bg-slate-800 transition cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>{t.openInFileManager}</span>
          </button>

          <div className="my-1 border-t border-slate-800" />

          <button
            type="button"
            onClick={() => void handleCopyPath()}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-200 hover:bg-slate-800 transition cursor-pointer"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span>
              {line ? t.openInCopyPathLine : t.openInCopyPath}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
