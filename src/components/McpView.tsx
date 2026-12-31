import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  FolderOpen,
  Import,
  Plug,
  Plus,
  Save,
  Search,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import type {
  LibrarySnapshot,
  McpPackage,
  McpScanResult,
  SkillScanMode,
} from "../types";

interface Props {
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  initialSelectedId?: string | null;
  openImportTrigger?: number;
  onJumpToProject?: (projectId: string) => void;
  onRegisterDirtyGuard?: (
    guard: { isDirty: () => boolean; save: () => Promise<boolean> } | null,
  ) => void;
  onGuardNavigation?: (action: () => void) => void;
}

function parseServersFromEditor(
  text: string,
): { servers: Record<string, unknown> } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { error: String(e) };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "Root JSON value must be an object." };
  }
  const obj = parsed as Record<string, unknown>;
  let map: unknown = obj;
  if ("mcpServers" in obj) {
    map = obj.mcpServers;
  } else if ("servers" in obj) {
    map = obj.servers;
  }
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return { error: "`mcpServers` must be a JSON object." };
  }
  const entries = map as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entries)) {
    const trimmed = k.trim();
    if (!trimmed) return { error: "Server name cannot be empty." };
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      return { error: `Server '${trimmed}' must be a JSON object.` };
    }
    clean[trimmed] = v;
  }
  return { servers: clean };
}

function formatPackageJson(servers: Record<string, unknown>): string {
  return JSON.stringify({ mcpServers: servers }, null, 2);
}

function describeServer(cfg: unknown): { kind: string; detail: string } {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    return { kind: "custom", detail: "" };
  }
  const c = cfg as Record<string, unknown>;
  const typeStr = typeof c.type === "string" ? c.type : "";
  if (typeof c.url === "string") {
    return { kind: typeStr || "http", detail: c.url };
  }
  if (typeof c.command === "string") {
    const args = Array.isArray(c.args)
      ? c.args.filter((a) => typeof a === "string").join(" ")
      : "";
    return {
      kind: typeStr || "stdio",
      detail: args ? `${c.command} ${args}` : c.command,
    };
  }
  return { kind: typeStr || "server", detail: Object.keys(c).join(", ") };
}

export function McpView({
  snapshot,
  t,
  onRefresh,
  onNotify,
  initialSelectedId,
  openImportTrigger,
  onJumpToProject,
  onRegisterDirtyGuard,
  onGuardNavigation,
}: Props) {
  const mcps = snapshot.mcps ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId ?? mcps[0]?.id ?? null,
  );
  const [filter, setFilter] = useState("");
  const [description, setDescription] = useState("");
  const [jsonText, setJsonText] = useState("{\n  \"mcpServers\": {}\n}");
  const [baselineDesc, setBaselineDesc] = useState("");
  const [baselineJson, setBaselineJson] = useState("{\n  \"mcpServers\": {}\n}");
  const [saving, setSaving] = useState(false);

  // Create form state
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState("");
  const [newDesc, setNewDesc] = useState("");

  // Delete confirmation modal
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Batch import modal state
  const [showImport, setShowImport] = useState(false);
  const [importDir, setImportDir] = useState("");
  const [scanMode, setScanMode] = useState<SkillScanMode>("stow");
  const [scanResult, setScanResult] = useState<McpScanResult | null>(null);
  const [selectedImports, setSelectedImports] = useState<Record<string, boolean>>({});
  const [overwriteImport, setOverwriteImport] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (initialSelectedId && mcps.some((m) => m.id === initialSelectedId)) {
      setSelectedId(initialSelectedId);
    }
  }, [initialSelectedId, mcps]);

  useEffect(() => {
    if (openImportTrigger && openImportTrigger > 0) {
      setShowImport(true);
    }
  }, [openImportTrigger]);

  const selectedPkg = useMemo(
    () => mcps.find((m) => m.id === selectedId) ?? null,
    [mcps, selectedId],
  );

  useEffect(() => {
    if (!selectedPkg) {
      if (mcps.length > 0 && !selectedId) {
        setSelectedId(mcps[0].id);
      }
      return;
    }
    const formatted = formatPackageJson(selectedPkg.servers ?? {});
    setDescription(selectedPkg.description ?? "");
    setJsonText(formatted);
    setBaselineDesc(selectedPkg.description ?? "");
    setBaselineJson(formatted);
  }, [selectedPkg?.id, selectedPkg?.description, JSON.stringify(selectedPkg?.servers ?? {})]);

  const isDirty =
    Boolean(selectedPkg) &&
    (description !== baselineDesc || jsonText !== baselineJson);

  const parsedPreview = useMemo(() => parseServersFromEditor(jsonText), [jsonText]);

  async function handleSave(): Promise<boolean> {
    if (!selectedPkg) return false;
    const parsed = parseServersFromEditor(jsonText);
    if ("error" in parsed) {
      onNotify(`${t.mcpInvalidJson}: ${parsed.error}`, true);
      return false;
    }
    setSaving(true);
    try {
      const payload: McpPackage = {
        id: selectedPkg.id,
        description: description.trim(),
        servers: parsed.servers,
      };
      await api.saveMcp(payload);
      const formatted = formatPackageJson(parsed.servers);
      setJsonText(formatted);
      setBaselineDesc(payload.description);
      setBaselineJson(formatted);
      await onRefresh();
      onNotify(t.saved);
      return true;
    } catch (e) {
      onNotify(String(e), true);
      return false;
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!onRegisterDirtyGuard) return;
    onRegisterDirtyGuard({
      isDirty: () => isDirty,
      save: handleSave,
    });
    return () => onRegisterDirtyGuard(null);
  });

  function selectPackage(id: string) {
    if (id === selectedId) return;
    const act = () => setSelectedId(id);
    if (onGuardNavigation) {
      onGuardNavigation(act);
    } else {
      act();
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const id = newId.trim();
    if (!id) return;
    const starter: McpPackage = {
      id,
      description: newDesc.trim(),
      servers: {
        [id]: {
          type: "local",
          command: "npx",
          args: ["-y", `@modelcontextprotocol/server-${id}`],
          tools: ["*"],
        },
      },
    };
    try {
      await api.saveMcp(starter);
      setCreating(false);
      setNewId("");
      setNewDesc("");
      await onRefresh();
      setSelectedId(id);
      onNotify(t.saved);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function handleDeleteConfirmed(id: string) {
    try {
      await api.deleteMcp(id);
      setConfirmDeleteId(null);
      if (selectedId === id) {
        const remaining = mcps.filter((m) => m.id !== id);
        setSelectedId(remaining[0]?.id ?? null);
      }
      await onRefresh();
      onNotify(`${t.delete}: ${id}`);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function runScan(dir: string, mode: SkillScanMode) {
    if (!dir.trim()) return;
    try {
      const res = await api.scanMcpsFolder(dir.trim(), mode);
      setScanResult(res);
      const sel: Record<string, boolean> = {};
      for (const c of res.candidates) {
        sel[c.source_path] = !c.already_exists;
      }
      setSelectedImports(sel);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function handleBrowseImport() {
    const dir = await pickDirectory(t.mcpImportTitle);
    if (dir) {
      setImportDir(dir);
      await runScan(dir, scanMode);
    }
  }

  async function handleRunImport() {
    if (!scanResult) return;
    const items = scanResult.candidates
      .filter((c) => selectedImports[c.source_path])
      .map((c) => ({ source_path: c.source_path, id: c.id }));
    if (items.length === 0) return;
    setImporting(true);
    try {
      const rep = await api.importMcpsSelection(items, overwriteImport);
      await onRefresh();
      if (rep.imported.length > 0 && !selectedId) {
        setSelectedId(rep.imported[0]);
      }
      onNotify(
        `${t.importDone}: +${rep.imported.length}${
          rep.skipped.length > 0 ? ` (skipped ${rep.skipped.length})` : ""
        }${rep.failed.length > 0 ? ` (failed ${rep.failed.length})` : ""}`,
        rep.failed.length > 0,
      );
      setShowImport(false);
    } catch (err) {
      onNotify(String(err), true);
    } finally {
      setImporting(false);
    }
  }

  const filteredMcps = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return mcps;
    return mcps.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        Object.keys(m.servers ?? {}).some((k) => k.toLowerCase().includes(q)),
    );
  }, [mcps, filter]);

  const usedByProjects = useMemo(() => {
    if (!selectedPkg) return [];
    return snapshot.projects.filter((p) => (p.mcps ?? []).includes(selectedPkg.id));
  }, [snapshot.projects, selectedPkg]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left sidebar list */}
      <div className="w-72 shrink-0 border-r border-slate-800 bg-slate-900/40 flex flex-col">
        <div className="p-3 border-b border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Plug className="w-3.5 h-3.5 text-indigo-400" />
              {t.mcpTitle} ({mcps.length})
            </h2>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t.searchMcpsPlaceholder}
              className="w-full rounded-md bg-slate-950 border border-slate-800 pl-7 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 select-text"
            />
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="flex-1 inline-flex items-center justify-center gap-1 rounded-md bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.mcpNewPackage}
            </button>
            <button
              type="button"
              onClick={() => setShowImport(true)}
              title={t.mcpImportBtn}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
            >
              <Import className="w-3.5 h-3.5" />
            </button>
          </div>

          {creating && (
            <form onSubmit={handleCreate} className="space-y-2 pt-1">
              <input
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder={t.mcpPackageId}
                required
                className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs font-mono text-slate-100 select-text"
              />
              <input
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder={t.mcpDescription}
                className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100 select-text"
              />
              <div className="flex gap-1.5">
                <button
                  type="submit"
                  className="flex-1 rounded bg-emerald-600 hover:bg-emerald-500 py-1 text-xs font-medium text-white cursor-pointer"
                >
                  {t.create}
                </button>
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 cursor-pointer"
                >
                  {t.cancel}
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredMcps.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-500 space-y-2">
              <p>{t.empty}</p>
              <button
                type="button"
                onClick={() => setShowImport(true)}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
              >
                <Import className="w-3 h-3" />
                {t.mcpImportBtn}
              </button>
            </div>
          ) : (
            filteredMcps.map((pkg) => {
              const active = pkg.id === selectedId;
              const srvCount = Object.keys(pkg.servers ?? {}).length;
              return (
                <button
                  key={pkg.id}
                  type="button"
                  onClick={() => selectPackage(pkg.id)}
                  className={`w-full text-left rounded-lg px-3 py-2 border transition cursor-pointer ${
                    active
                      ? "bg-indigo-600/20 border-indigo-500/60 text-slate-100"
                      : "bg-transparent border-transparent hover:bg-slate-800/60 text-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold truncate">
                      {pkg.id}
                    </span>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                      {srvCount} {t.mcpServersCount}
                    </span>
                  </div>
                  {pkg.description && (
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">
                      {pkg.description}
                    </p>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right detail editor */}
      <div className="flex-1 min-w-0 overflow-y-auto p-6">
        {!selectedPkg ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-3">
            <div className="w-12 h-12 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Plug className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-semibold text-slate-200">{t.mcpTitle}</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              {t.mcpSubtitle}
            </p>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {t.mcpNewPackage}
              </button>
              <button
                type="button"
                onClick={() => setShowImport(true)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                <Import className="w-3.5 h-3.5" />
                {t.mcpImportBtn}
              </button>
            </div>
          </div>
        ) : (
          <div className="max-w-4xl space-y-5">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold font-mono text-slate-100">
                    {selectedPkg.id}
                  </h2>
                  {isDirty && (
                    <span className="rounded bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      Unsaved
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-0.5">{t.mcpSyncSafeNote}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!("error" in parsedPreview)) {
                      setJsonText(formatPackageJson(parsedPreview.servers));
                    }
                  }}
                  disabled={"error" in parsedPreview}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  Format
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || "error" in parsedPreview}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {t.save}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(selectedPkg.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-950/40 hover:bg-rose-900/50 px-2.5 py-1.5 text-xs text-rose-200 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t.delete}
                </button>
              </div>
            </div>

            {/* Description */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-2">
              <label className="text-xs font-medium text-slate-300">
                {t.mcpDescription}
              </label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t.mcpDescription}
                className="w-full rounded-md bg-slate-950 border border-slate-800 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-indigo-500 select-text"
              />
            </div>

            {/* Parsed Server Cards */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-indigo-400" />
                  Servers (
                  {"error" in parsedPreview
                    ? "!"
                    : Object.keys(parsedPreview.servers).length}
                  )
                </h3>
                {"error" in parsedPreview && (
                  <span className="text-[11px] text-rose-300 font-mono">
                    {parsedPreview.error}
                  </span>
                )}
              </div>

              {!("error" in parsedPreview) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {Object.entries(parsedPreview.servers).map(([name, cfg]) => {
                    const info = describeServer(cfg);
                    return (
                      <div
                        key={name}
                        className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-100 truncate">
                            {name}
                          </span>
                          <span className="rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300 uppercase">
                            {info.kind}
                          </span>
                        </div>
                        {info.detail && (
                          <p className="text-[11px] font-mono text-slate-400 truncate select-text">
                            {info.detail}
                          </p>
                        )}
                      </div>
                    );
                  })}
                  {Object.keys(parsedPreview.servers).length === 0 && (
                    <p className="text-xs text-slate-500">{t.empty}</p>
                  )}
                </div>
              )}
            </div>

            {/* JSON Editor */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-200">
                  {t.mcpServersJson}
                </label>
                <span className="text-[11px] text-slate-400">
                  {t.mcpServersJsonHint}
                </span>
              </div>
              <textarea
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                rows={16}
                spellCheck={false}
                className="w-full rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500 select-text leading-relaxed"
              />
            </div>

            {/* Used by Projects */}
            {usedByProjects.length > 0 && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  {t.navProjects} ({usedByProjects.length})
                </h3>
                <div className="flex flex-wrap gap-2">
                  {usedByProjects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onJumpToProject?.(p.id)}
                      className="rounded-full border border-indigo-500/40 bg-indigo-950/40 hover:bg-indigo-900/50 px-3 py-1 text-xs text-indigo-200 cursor-pointer"
                    >
                      {p.name || p.id}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {confirmDeleteId && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 rounded-lg bg-rose-500/15 p-2 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-100">
                  {t.mcpDeleteConfirmTitle}
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {t.mcpDeleteConfirmBody} (
                  <span className="font-mono text-rose-200">{confirmDeleteId}</span>)
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => handleDeleteConfirmed(confirmDeleteId)}
                className="rounded-md bg-rose-600 hover:bg-rose-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                {t.delete}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Import Modal */}
      {showImport && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {t.mcpImportTitle}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t.mcpImportSubtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="rounded p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["stow", t.mcpScanModeStow, t.mcpScanModeStowDesc],
                    ["recursive", t.mcpScanModeRecursive, t.mcpScanModeRecursiveDesc],
                  ] as const
                ).map(([mode, title, desc]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setScanMode(mode);
                      if (importDir.trim()) {
                        void runScan(importDir, mode);
                      }
                    }}
                    className={`text-left rounded-lg border p-3 transition cursor-pointer ${
                      scanMode === mode
                        ? "border-indigo-500 bg-indigo-600/15"
                        : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-100">
                      {title}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {desc}
                    </div>
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  value={importDir}
                  onChange={(e) => setImportDir(e.target.value)}
                  placeholder="/path/to/mcps"
                  className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100 select-text"
                />
                <button
                  type="button"
                  onClick={handleBrowseImport}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {t.browse}
                </button>
                <button
                  type="button"
                  onClick={() => void runScan(importDir, scanMode)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                  {t.scanDir}
                </button>
              </div>

              {scanResult && (
                <div className="space-y-2">
                  {scanResult.candidates.length === 0 ? (
                    <p className="text-xs text-slate-400 py-4 text-center">
                      {t.mcpNoCandidates}
                    </p>
                  ) : (
                    <div className="rounded-lg border border-slate-800 divide-y divide-slate-800 bg-slate-950/60 max-h-64 overflow-y-auto">
                      {scanResult.candidates.map((c) => {
                        const checked = Boolean(selectedImports[c.source_path]);
                        return (
                          <label
                            key={c.source_path}
                            className="flex items-start gap-2.5 px-3 py-2.5 text-xs cursor-pointer hover:bg-slate-900/60"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedImports((prev) => ({
                                  ...prev,
                                  [c.source_path]: e.target.checked,
                                }))
                              }
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono font-semibold text-slate-100">
                                  {c.id}
                                </span>
                                <span className="text-[10px] font-mono text-indigo-300">
                                  {c.server_names.join(", ")}
                                </span>
                                {c.already_exists && (
                                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                    {t.inLibrary}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono truncate">
                                {c.relative_path}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-800 flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overwriteImport}
                  onChange={(e) => setOverwriteImport(e.target.checked)}
                />
                {t.overwriteExisting}
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  disabled={
                    importing ||
                    !scanResult ||
                    !Object.values(selectedImports).some(Boolean)
                  }
                  onClick={handleRunImport}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  {t.runImport}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
