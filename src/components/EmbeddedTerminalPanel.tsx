import { useCallback, useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  Eraser,
  ExternalLink,
  Plus,
  RotateCw,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { api } from "../api";
import type { I18nDict } from "../i18n";
import type { TerminalSessionInfo } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";

export interface EmbeddedTerminalOpenRequest {
  path: string;
  seq: number;
}

interface Props {
  projectId: string;
  defaultCwd: string;
  openRequest?: EmbeddedTerminalOpenRequest | null;
  active?: boolean;
  onClosePanel: () => void;
  onOpenExternalTerminal?: (cwd: string) => void;
  onError?: (err: string) => void;
  t: I18nDict;
}

function bytesFromBase64(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function base64FromString(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function normalizePath(p: string): string {
  return p.trim().replace(/[\\/]+$/, "");
}

function bytesEndWith(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  const offset = haystack.length - needle.length;
  for (let i = 0; i < needle.length; i++) {
    if (haystack[offset + i] !== needle[i]) return false;
  }
  return true;
}

function resolveTerminalTheme(): ITheme {
  const base = document.documentElement.dataset.themeBase;
  if (base === "light") {
    return {
      background: "#f8fafc",
      foreground: "#0f172a",
      cursor: "#4f46e5",
      cursorAccent: "#f8fafc",
      selectionBackground: "rgba(99, 102, 241, 0.25)",
      black: "#0f172a",
      red: "#dc2626",
      green: "#16a34a",
      yellow: "#ca8a04",
      blue: "#2563eb",
      magenta: "#9333ea",
      cyan: "#0891b2",
      white: "#64748b",
      brightBlack: "#475569",
      brightRed: "#ef4444",
      brightGreen: "#22c55e",
      brightYellow: "#eab308",
      brightBlue: "#3b82f6",
      brightMagenta: "#a855f7",
      brightCyan: "#06b6d4",
      brightWhite: "#0f172a",
    };
  }
  return {
    background: "#090d16",
    foreground: "#e2e8f0",
    cursor: "#818cf8",
    cursorAccent: "#090d16",
    selectionBackground: "rgba(99, 102, 241, 0.35)",
    black: "#1e293b",
    red: "#f87171",
    green: "#4ade80",
    yellow: "#facc15",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#e2e8f0",
    brightBlack: "#64748b",
    brightRed: "#fca5a5",
    brightGreen: "#86efac",
    brightYellow: "#fde047",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#f8fafc",
  };
}

export function EmbeddedTerminalPanel({
  projectId,
  defaultCwd,
  openRequest,
  active = true,
  onClosePanel,
  onOpenExternalTerminal,
  onError,
  t,
}: Props) {
  const [tabs, setTabs] = useState<TerminalSessionInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [spawning, setSpawning] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const replayingRef = useRef(false);
  const pendingChunksRef = useRef<Uint8Array[]>([]);
  const lastHandledSeqRef = useRef<number>(0);
  const tabsRef = useRef<TerminalSessionInfo[]>([]);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  activeIdRef.current = activeId;
  tabsRef.current = tabs;

  const getCurrentGridSize = useCallback((): { cols: number; rows: number } => {
    const term = termRef.current;
    if (term && term.cols >= 20 && term.rows >= 6) {
      return { cols: term.cols, rows: term.rows };
    }
    const host = hostRef.current;
    if (host) {
      const rect = host.getBoundingClientRect();
      const cols = Math.max(40, Math.floor((rect.width - 16) / 7.8));
      const rows = Math.max(10, Math.floor((rect.height - 12) / 18));
      return { cols, rows };
    }
    return { cols: 80, rows: 24 };
  }, []);

  const spawnTab = useCallback(
    async (cwd: string) => {
      const target = cwd.trim() || defaultCwd.trim();
      if (!target) return;
      setSpawning(true);
      try {
        const { cols, rows } = getCurrentGridSize();
        const info = await api.terminalSpawn(projectId, target, cols, rows);
        setTabs((prev) => [...prev, info]);
        setActiveId(info.id);
      } catch (err) {
        onErrorRef.current?.(String(err));
      } finally {
        setSpawning(false);
      }
    },
    [projectId, defaultCwd, getCurrentGridSize],
  );

  // Load existing sessions for the current project (or spawn one if none exist)
  useEffect(() => {
    let cancelled = false;
    setTabs([]);
    setActiveId(null);

    void (async () => {
      try {
        const existing = await api.terminalList(projectId);
        if (cancelled) return;
        if (existing.length > 0) {
          setTabs(existing);
          const preferred =
            [...existing].reverse().find((s) => s.alive) ??
            existing[existing.length - 1];
          setActiveId(preferred.id);
          return;
        }
        const initialCwd = openRequest?.path || defaultCwd;
        if (openRequest) {
          lastHandledSeqRef.current = openRequest.seq;
        }
        if (initialCwd.trim()) {
          const { cols, rows } = getCurrentGridSize();
          const created = await api.terminalSpawn(
            projectId,
            initialCwd,
            cols,
            rows,
          );
          if (cancelled) return;
          setTabs([created]);
          setActiveId(created.id);
        }
      } catch (err) {
        if (!cancelled) {
          onErrorRef.current?.(String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // Intentionally keyed on projectId so switching projects restores that project's terminals
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Handle explicit open-in-embedded-terminal requests (e.g. from OpenInMenu or Code Review)
  useEffect(() => {
    if (!openRequest || openRequest.seq === lastHandledSeqRef.current) return;
    lastHandledSeqRef.current = openRequest.seq;

    const requested = normalizePath(openRequest.path);
    const existingMatch = tabsRef.current.find(
      (tab) => tab.alive && normalizePath(tab.cwd) === requested,
    );
    if (existingMatch) {
      setActiveId(existingMatch.id);
      requestAnimationFrame(() => termRef.current?.focus());
      return;
    }
    void spawnTab(openRequest.path);
  }, [openRequest, spawnTab]);

  // Global Tauri terminal output & exit event listeners
  useEffect(() => {
    let unlistenOut: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;
    let disposed = false;

    void api
      .onTerminalOutput((ev) => {
        if (ev.id !== activeIdRef.current) return;
        const bytes = bytesFromBase64(ev.data_b64);
        if (bytes.length === 0) return;
        if (replayingRef.current) {
          pendingChunksRef.current.push(bytes);
        } else {
          termRef.current?.write(bytes);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenOut = fn;
      });

    void api
      .onTerminalExit((ev) => {
        setTabs((prev) =>
          prev.map((tab) =>
            tab.id === ev.id
              ? { ...tab, alive: false, exit_code: ev.exit_code ?? null }
              : tab,
          ),
        );
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenExit = fn;
      });

    return () => {
      disposed = true;
      unlistenOut?.();
      unlistenExit?.();
    };
  }, []);

  // Mount & bind xterm.js whenever activeId changes
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !activeId) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.25,
      fontFamily:
        'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      scrollback: 5000,
      theme: resolveTerminalTheme(),
      allowProposedApi: false,
    });
    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      void api.openExternalUrl(uri);
    });
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);

    host.innerHTML = "";
    term.open(host);

    termRef.current = term;
    fitRef.current = fitAddon;

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === "keydown") {
        const lower = ev.key.toLowerCase();
        // Let workspace tab shortcuts (Cmd/Ctrl+T, Cmd/Ctrl+W) bubble to the app.
        if (
          (ev.metaKey || ev.ctrlKey) &&
          !ev.altKey &&
          !ev.shiftKey &&
          (lower === "t" || lower === "w")
        ) {
          return false;
        }
        if (
          lower === "c" &&
          (ev.metaKey || (ev.ctrlKey && ev.shiftKey)) &&
          term.hasSelection()
        ) {
          const selection = term.getSelection();
          if (selection) {
            void copyTextToClipboard(selection);
          }
          return false;
        }
      }
      return true;
    });

    const dataDisposable = term.onData((data) => {
      if (!activeIdRef.current) return;
      const b64 = base64FromString(data);
      void api.terminalWrite(activeIdRef.current, b64).catch(() => {
        // Ignore writes to an already-exited shell
      });
    });

    const fitAndSync = () => {
      try {
        fitAddon.fit();
        if (term.cols >= 20 && term.rows >= 6) {
          void api
            .terminalResize(activeId, term.cols, term.rows)
            .catch(() => {});
        }
      } catch {
        // Container may be temporarily zero-sized during layout transition
      }
    };

    // Replay buffered scrollback cleanly without dropping or duplicating concurrent chunks
    replayingRef.current = true;
    pendingChunksRef.current = [];
    let cancelled = false;

    requestAnimationFrame(() => {
      if (cancelled) return;
      fitAndSync();
      term.focus();
      void api
        .terminalGetScrollback(activeId)
        .then((b64) => {
          if (cancelled) return;
          const sb = bytesFromBase64(b64);
          if (sb.length > 0) {
            term.write(sb);
          }
          const queued = pendingChunksRef.current;
          pendingChunksRef.current = [];
          replayingRef.current = false;
          for (const chunk of queued) {
            if (!bytesEndWith(sb, chunk)) {
              term.write(chunk);
            }
          }
        })
        .catch(() => {
          replayingRef.current = false;
          pendingChunksRef.current = [];
        });
    });

    // ResizeObserver for split dragging & window resizing
    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        fitAndSync();
      });
    });
    ro.observe(host);

    // Keep xterm colors synced when user switches Helena theme
    const mo = new MutationObserver(() => {
      term.options.theme = resolveTerminalTheme();
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-theme-base"],
    });

    return () => {
      cancelled = true;
      replayingRef.current = false;
      pendingChunksRef.current = [];
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      ro.disconnect();
      mo.disconnect();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [activeId]);

  // Re-fit xterm when switching back to a previously hidden workspace tab
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      const term = termRef.current;
      const fit = fitRef.current;
      const id = activeIdRef.current;
      if (!term || !fit || !id) return;
      try {
        fit.fit();
        if (term.cols >= 20 && term.rows >= 6) {
          void api.terminalResize(id, term.cols, term.rows).catch(() => {});
        }
      } catch {
        // ignore transient hidden container
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

  const handleCloseTab = async (tabId: string) => {
    try {
      await api.terminalClose(tabId);
    } catch {
      // ignore if already gone
    }
    const remaining = tabs.filter((tab) => tab.id !== tabId);
    setTabs(remaining);
    if (remaining.length === 0) {
      setActiveId(null);
      onClosePanel();
    } else if (activeId === tabId) {
      setActiveId(remaining[remaining.length - 1].id);
    }
  };

  const handleRestartTab = async (tab: TerminalSessionInfo) => {
    const cwd = tab.cwd;
    try {
      await api.terminalClose(tab.id);
    } catch {
      // ignore
    }
    setTabs((prev) => prev.filter((item) => item.id !== tab.id));
    await spawnTab(cwd);
  };

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Compact Tab & Action Bar */}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-slate-800 bg-slate-900/90 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.length === 0 ? (
            <span className="inline-flex items-center gap-1.5 px-2 text-xs text-slate-400">
              <TerminalIcon className="h-3.5 w-3.5 text-emerald-400" />
              {t.terminalTitle}
            </span>
          ) : (
            tabs.map((tab, idx) => {
              const selected = tab.id === activeId;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveId(tab.id)}
                  title={tab.cwd}
                  className={`group inline-flex max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition ${
                    selected
                      ? "border-indigo-500/40 bg-slate-800 text-slate-100"
                      : "border-transparent text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      tab.alive ? "bg-emerald-400" : "bg-slate-500"
                    }`}
                  />
                  <span className="truncate font-mono">
                    {tab.title}
                    {tabs.length > 1 ? ` #${idx + 1}` : ""}
                  </span>
                  {!tab.alive && (
                    <span className="text-[10px] text-amber-400 shrink-0">
                      ({t.terminalExited})
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCloseTab(tab.id);
                    }}
                    title={t.terminalCloseTab}
                    className="ml-0.5 rounded p-0.5 text-slate-500 opacity-70 hover:bg-slate-700 hover:text-slate-100 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
          <button
            type="button"
            disabled={spawning || !defaultCwd.trim()}
            onClick={() => void spawnTab(activeTab?.cwd || defaultCwd)}
            title={t.terminalNewTab}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right Toolbar Controls */}
        <div className="flex shrink-0 items-center gap-1">
          {activeTab && !activeTab.alive && (
            <button
              type="button"
              onClick={() => void handleRestartTab(activeTab)}
              title={t.terminalRestart}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-950/60 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/60 cursor-pointer"
            >
              <RotateCw className="h-3 w-3" />
              {t.terminalRestart}
            </button>
          )}
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            title={t.terminalClear}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          >
            <Eraser className="h-3.5 w-3.5" />
          </button>
          {onOpenExternalTerminal && (
            <button
              type="button"
              onClick={() =>
                onOpenExternalTerminal(activeTab?.cwd || defaultCwd)
              }
              title={t.terminalOpenExternal}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClosePanel}
            title={t.terminalHide}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* xterm.js Canvas Host */}
      <div
        ref={hostRef}
        onClick={() => termRef.current?.focus()}
        className="min-h-0 flex-1 overflow-hidden px-2 py-1.5"
      />
    </div>
  );
}
