import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  FolderDown,
  FolderKanban,
  FolderOpen,
  GitBranch,
  Layers,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { DirtyGuardRegistration } from "../App";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import type {
  InstructionBatchImportReport,
  InstructionDoc,
  InstructionLayer,
  InstructionScanCandidate,
  InstructionScanMode,
  InstructionScanResult,
  LibrarySnapshot,
} from "../types";
import { MarkdownEditor } from "./MarkdownEditor";

interface Props {
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  initialLayer?: InstructionLayer;
  initialSelectedId?: string | null;
  openImportTrigger?: number;
  onJumpToProject?: (projectId: string) => void;
  onRegisterDirtyGuard?: (guard: DirtyGuardRegistration | null) => void;
  onGuardNavigation?: (action: () => void) => void;
}

function docKey(doc: InstructionDoc): string {
  return doc.layer === "project" ? `${doc.project_id ?? ""}::${doc.id}` : doc.id;
}

function candidateKey(c: InstructionScanCandidate): string {
  return `${c.target_project_id ?? c.package_name ?? ""}::${c.id}::${c.source_path}`;
}

function workspaceLastFolder(workspacePath?: string | null): string | null {
  if (!workspacePath) return null;
  const trimmed = workspacePath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : null;
}

export function InstructionsView({
  snapshot,
  t,
  onRefresh,
  onNotify,
  initialLayer,
  initialSelectedId,
  openImportTrigger,
  onJumpToProject,
  onRegisterDirtyGuard,
  onGuardNavigation,
}: Props) {
  const [tab, setTab] = useState<InstructionLayer>(initialLayer ?? "global");
  const projectDocs = snapshot.project_instructions ?? [];
  const docs: InstructionDoc[] =
    tab === "global"
      ? snapshot.global_instructions
      : tab === "repo"
        ? snapshot.repo_instructions
        : projectDocs;

  const projectById = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p])),
    [snapshot.projects],
  );

  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (initialSelectedId) {
      const matched = docs.find(
        (d) => docKey(d) === initialSelectedId || d.id === initialSelectedId,
      );
      if (matched) return docKey(matched);
    }
    return docs[0] ? docKey(docs[0]) : null;
  });
  const [draft, setDraft] = useState(docs[0]?.content ?? "");
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState("");
  const [newTargetProjectId, setNewTargetProjectId] = useState(
    snapshot.projects[0]?.id ?? "",
  );
  const [listFilter, setListFilter] = useState("");

  // Two-mode Instruction Import state
  const [importOpen, setImportOpen] = useState(Boolean(openImportTrigger));
  const [scanMode, setScanMode] = useState<InstructionScanMode>("stow");
  const [importDir, setImportDir] = useState("");
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [scanResult, setScanResult] = useState<InstructionScanResult | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [overwrite, setOverwrite] = useState(false);
  const [lastReport, setLastReport] =
    useState<InstructionBatchImportReport | null>(null);

  useEffect(() => {
    if (initialLayer) {
      setTab(initialLayer);
    }
  }, [initialLayer]);

  useEffect(() => {
    if (initialSelectedId) {
      const matched = docs.find(
        (d) => docKey(d) === initialSelectedId || d.id === initialSelectedId,
      );
      setSelectedKey(matched ? docKey(matched) : initialSelectedId);
      setImportOpen(false);
    }
  }, [initialSelectedId]);

  useEffect(() => {
    if (openImportTrigger && openImportTrigger > 0) {
      setImportOpen(true);
    }
  }, [openImportTrigger]);

  useEffect(() => {
    if (
      snapshot.projects.length > 0 &&
      !snapshot.projects.some((p) => p.id === newTargetProjectId)
    ) {
      setNewTargetProjectId(snapshot.projects[0].id);
    }
  }, [snapshot.projects, newTargetProjectId]);

  const lastLoadedDocRef = useRef<{ key: string; content: string } | null>(null);

  useEffect(() => {
    const found =
      docs.find((d) => docKey(d) === selectedKey) ?? docs[0] ?? null;
    const foundKey = found ? docKey(found) : null;
    if (foundKey !== selectedKey) {
      setSelectedKey(foundKey);
    }
    const nextKey = found ? `${tab}:${foundKey}` : "";
    const nextContent = found?.content ?? "";
    if (
      !lastLoadedDocRef.current ||
      lastLoadedDocRef.current.key !== nextKey ||
      lastLoadedDocRef.current.content !== nextContent
    ) {
      lastLoadedDocRef.current = { key: nextKey, content: nextContent };
      setDraft(nextContent);
    }
  }, [tab, selectedKey, docs]);

  const filteredDocs = useMemo(() => {
    const q = listFilter.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) => {
      if (d.id.toLowerCase().includes(q) || d.content.toLowerCase().includes(q)) {
        return true;
      }
      if (d.project_id) {
        if (d.project_id.toLowerCase().includes(q)) return true;
        const proj = projectById.get(d.project_id);
        const wsFolder = workspaceLastFolder(proj?.workspace_path);
        if (
          proj?.name.toLowerCase().includes(q) ||
          wsFolder?.toLowerCase().includes(q)
        ) {
          return true;
        }
      }
      return false;
    });
  }, [docs, listFilter, projectById]);

  const activeDoc = docs.find((d) => docKey(d) === selectedKey) ?? null;
  const isDirty = activeDoc ? draft !== activeDoc.content : false;

  const usedByProjects = useMemo(() => {
    if (!activeDoc) return [];
    if (tab === "project") {
      const owner = activeDoc.project_id
        ? projectById.get(activeDoc.project_id)
        : undefined;
      return owner ? [owner] : [];
    }
    return snapshot.projects.filter((p) =>
      tab === "global"
        ? p.global_instructions.includes(activeDoc.id)
        : p.repos.some((r) => r.repo_id === activeDoc.id),
    );
  }, [activeDoc, projectById, snapshot.projects, tab]);

  function selectDoc(doc: InstructionDoc) {
    setImportOpen(false);
    setSelectedKey(docKey(doc));
    setDraft(doc.content);
  }

  async function handleCreate() {
    const id = newId.trim();
    if (!id) return;
    if (tab === "project" && !newTargetProjectId) {
      onNotify(t.noProjectsAvailable, true);
      return;
    }
    try {
      const header =
        tab === "global"
          ? `# ${id}\n\n`
          : tab === "repo"
            ? `# ${id} Repository Instructions\n\n`
            : `# ${id} Project Instructions\n\n`;
      if (tab === "global") {
        await api.saveGlobalInstruction(id, header);
      } else if (tab === "repo") {
        await api.saveRepoInstruction(id, header);
      } else {
        await api.saveProjectInstruction(newTargetProjectId, id, header);
      }
      setNewId("");
      setCreating(false);
      await onRefresh();
      setSelectedKey(
        tab === "project" ? `${newTargetProjectId}::${id}` : id,
      );
      setDraft(header);
      setImportOpen(false);
      onNotify(t.saved);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleSave(): Promise<boolean> {
    if (!activeDoc) return true;
    try {
      if (tab === "global") {
        await api.saveGlobalInstruction(activeDoc.id, draft);
      } else if (tab === "repo") {
        await api.saveRepoInstruction(activeDoc.id, draft);
      } else if (activeDoc.project_id) {
        await api.saveProjectInstruction(activeDoc.project_id, activeDoc.id, draft);
      }
      await onRefresh();
      onNotify(t.saved);
      return true;
    } catch (e) {
      onNotify(String(e), true);
      return false;
    }
  }

  const dirtyHandlersRef = useRef<DirtyGuardRegistration>({
    isDirty: () => false,
    save: async () => true,
  });
  dirtyHandlersRef.current = {
    isDirty: () => isDirty,
    save: handleSave,
  };

  useEffect(() => {
    if (!onRegisterDirtyGuard) return;
    onRegisterDirtyGuard({
      isDirty: () => dirtyHandlersRef.current.isDirty(),
      save: () => dirtyHandlersRef.current.save(),
    });
    return () => onRegisterDirtyGuard(null);
  }, [onRegisterDirtyGuard]);

  function runGuarded(action: () => void) {
    if (onGuardNavigation) {
      onGuardNavigation(action);
    } else {
      action();
    }
  }

  async function handleDelete() {
    if (!activeDoc) return;
    try {
      if (tab === "global") {
        await api.deleteGlobalInstruction(activeDoc.id);
      } else if (tab === "repo") {
        await api.deleteRepoInstruction(activeDoc.id);
      } else if (activeDoc.project_id) {
        await api.deleteProjectInstruction(activeDoc.project_id, activeDoc.id);
      }
      setSelectedKey(null);
      setDraft("");
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  function isCandidateSelectable(
    c: InstructionScanCandidate,
    layer: InstructionLayer,
  ): boolean {
    return layer !== "project" || Boolean(c.target_project_id);
  }

  async function runScan(
    dir: string,
    mode: InstructionScanMode,
    layer: InstructionLayer,
    preserveReport = false,
  ) {
    if (!dir.trim()) return;
    setScanning(true);
    if (!preserveReport) {
      setLastReport(null);
    }
    try {
      const res = await api.scanInstructionsFolder(dir.trim(), mode, layer, null);
      setScanResult(res);
      setSelectedKeys(
        new Set(
          res.candidates
            .filter((c) => isCandidateSelectable(c, layer) && !c.already_exists)
            .map((c) => candidateKey(c)),
        ),
      );
    } catch (err) {
      onNotify(String(err), true);
    } finally {
      setScanning(false);
    }
  }

  async function handleBrowseImportDir() {
    try {
      const dir = await pickDirectory(t.instImportTitle);
      if (!dir) return;
      setImportDir(dir);
      await runScan(dir, scanMode, tab);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  function handleChangeScanMode(nextMode: InstructionScanMode) {
    setScanMode(nextMode);
    if (importDir.trim()) {
      void runScan(importDir, nextMode, tab);
    }
  }

  function handleSwitchTab(nextTab: InstructionLayer) {
    if (nextTab === tab) return;
    runGuarded(() => {
      setTab(nextTab);
      setCreating(false);
      if (importOpen && importDir.trim()) {
        void runScan(importDir, scanMode, nextTab);
      } else {
        setScanResult(null);
        setLastReport(null);
      }
    });
  }

  async function handleBatchImport() {
    if (!scanResult || selectedKeys.size === 0) return;
    setImporting(true);
    try {
      const items = scanResult.candidates
        .filter(
          (c) =>
            selectedKeys.has(candidateKey(c)) && isCandidateSelectable(c, tab),
        )
        .map((c) => ({
          source_path: c.source_path,
          id: c.id,
          project_id: tab === "project" ? (c.target_project_id ?? null) : null,
        }));
      const report = await api.importInstructionsSelection(
        tab,
        null,
        items,
        overwrite,
      );
      setLastReport(report);
      await onRefresh();
      await runScan(importDir, scanMode, tab, true);
      onNotify(
        `${t.importDone}: ${report.imported.length} imported, ${report.skipped.length} skipped`,
      );
    } catch (err) {
      onNotify(String(err), true);
    } finally {
      setImporting(false);
    }
  }

  const matchedCandidateCount = useMemo(() => {
    if (!scanResult || tab !== "project") return 0;
    return scanResult.candidates.filter((c) => Boolean(c.target_project_id)).length;
  }, [scanResult, tab]);

  const unmatchedCandidateCount = useMemo(() => {
    if (!scanResult || tab !== "project") return 0;
    return scanResult.candidates.length - matchedCandidateCount;
  }, [scanResult, tab, matchedCandidateCount]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left List Column */}
      <div className="w-80 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/50">
        <div className="p-2 border-b border-slate-800 grid grid-cols-3 gap-1">
          <button
            onClick={() => handleSwitchTab("global")}
            className={`rounded-md px-2 py-1.5 text-xs font-medium cursor-pointer truncate ${
              tab === "global"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            {t.globalTab} ({snapshot.global_instructions.length})
          </button>
          <button
            onClick={() => handleSwitchTab("repo")}
            className={`rounded-md px-2 py-1.5 text-xs font-medium cursor-pointer truncate ${
              tab === "repo"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            {t.repoTab} ({snapshot.repo_instructions.length})
          </button>
          <button
            onClick={() => handleSwitchTab("project")}
            className={`rounded-md px-2 py-1.5 text-xs font-medium cursor-pointer truncate ${
              tab === "project"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            {t.projectTab} ({projectDocs.length})
          </button>
        </div>

        <div className="p-3 border-b border-slate-800 space-y-2">
          <div className="flex gap-1.5">
            <button
              onClick={() => setCreating((v) => !v)}
              className="flex-1 inline-flex items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {tab === "global"
                ? t.newGlobalInstruction
                : tab === "repo"
                  ? t.newRepoInstruction
                  : t.newProjectInstruction}
            </button>
            <button
              onClick={() => setImportOpen((v) => !v)}
              title={t.importInstructionsBtn}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium cursor-pointer ${
                importOpen
                  ? "border-indigo-500 bg-indigo-600 text-white"
                  : "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
              }`}
            >
              <FolderDown className="w-3.5 h-3.5" />
              {t.importInstructionsBtn}
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              value={listFilter}
              onChange={(e) => setListFilter(e.target.value)}
              placeholder={t.searchInstructionsPlaceholder}
              className="w-full rounded-md bg-slate-950 border border-slate-800 pl-8 pr-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 select-text"
            />
          </div>

          {tab === "repo" && (
            <p className="text-[11px] text-slate-400 leading-snug">
              {t.repoMappingHint}
            </p>
          )}
          {tab === "project" && (
            <p className="text-[11px] text-slate-400 leading-snug">
              {t.projectInstMatchHint}
            </p>
          )}
          {creating && (
            <div className="space-y-1.5">
              {tab === "project" && (
                snapshot.projects.length === 0 ? (
                  <p className="text-[11px] text-amber-300">
                    {t.noProjectsAvailable}
                  </p>
                ) : (
                  <select
                    value={newTargetProjectId}
                    onChange={(e) => setNewTargetProjectId(e.target.value)}
                    className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                  >
                    {snapshot.projects.map((p) => {
                      const folder = workspaceLastFolder(p.workspace_path);
                      return (
                        <option key={p.id} value={p.id}>
                          {folder ? `${folder} (${p.id})` : p.id}
                        </option>
                      );
                    })}
                  </select>
                )
              )}
              <div className="flex gap-1.5">
                <input
                  value={newId}
                  onChange={(e) => setNewId(e.target.value)}
                  placeholder={
                    tab === "global"
                      ? "e.g. coding-standards"
                      : tab === "repo"
                        ? "e.g. backend-api"
                        : "e.g. project-rules"
                  }
                  className="flex-1 rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100 select-text"
                  onKeyDown={(e) => e.key === "Enter" && void handleCreate()}
                />
                <button
                  onClick={() => void handleCreate()}
                  disabled={tab === "project" && snapshot.projects.length === 0}
                  className="rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-2.5 py-1 text-xs text-white cursor-pointer"
                >
                  {t.create}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredDocs.length === 0 ? (
            <p className="text-xs text-slate-500 p-3">{t.empty}</p>
          ) : (
            filteredDocs.map((doc) => {
              const key = docKey(doc);
              const inCatalog =
                tab === "repo" && Boolean(snapshot.config.repos[doc.id]);
              const ownerProject =
                tab === "project" && doc.project_id
                  ? projectById.get(doc.project_id)
                  : undefined;
              const ownerFolder = workspaceLastFolder(ownerProject?.workspace_path);
              const usageCount =
                tab === "project"
                  ? 0
                  : snapshot.projects.filter((p) =>
                      tab === "global"
                        ? p.global_instructions.includes(doc.id)
                        : p.repos.some((r) => r.repo_id === doc.id),
                    ).length;
              return (
                <button
                  key={key}
                  onClick={() => {
                    if (!importOpen && selectedKey === key) return;
                    runGuarded(() => selectDoc(doc));
                  }}
                  className={`w-full text-left rounded-md px-3 py-2 transition cursor-pointer ${
                    !importOpen && selectedKey === key
                      ? "bg-indigo-600/20 border border-indigo-500/40 text-indigo-100"
                      : "hover:bg-slate-800/70 border border-transparent text-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium truncate">
                      {doc.id}
                    </span>
                    {tab === "repo" && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                          inCatalog
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {inCatalog ? t.catalogLinked : t.catalogUnlinked}
                      </span>
                    )}
                    {tab === "project" && doc.project_id && (
                      <span
                        title={ownerProject?.workspace_path ?? doc.project_id}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 max-w-[130px] truncate bg-amber-500/15 text-amber-300 border border-amber-500/25"
                      >
                        {ownerFolder || doc.project_id}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 mt-0.5">
                    <span>
                      {doc.content.trim()
                        ? `${doc.content.split("\n").length} ${t.mdLines}`
                        : "(empty)"}
                    </span>
                    {tab === "project" &&
                      ownerFolder &&
                      doc.project_id &&
                      ownerFolder !== doc.project_id && (
                        <span className="font-mono text-[10px] text-slate-500 truncate max-w-[120px]">
                          {doc.project_id}
                        </span>
                      )}
                    {usageCount > 0 && (
                      <span className="text-indigo-300 font-mono text-[10px]">
                        {usageCount} {t.projectsUnit}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: Two-Mode Import OR Markdown Editor */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {importOpen ? (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <FolderDown className="w-4 h-4 text-indigo-400" />
                  {t.instImportTitle} (
                  {tab === "global"
                    ? t.layerGlobalBadge
                    : tab === "repo"
                      ? t.layerRepoBadge
                      : t.layerProjectBadge}
                  )
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {tab === "global"
                    ? t.instImportGlobalHint
                    : tab === "repo"
                      ? t.instImportRepoHint
                      : t.projectInstMatchHint}
                </p>
              </div>
              <button
                onClick={() => setImportOpen(false)}
                className="rounded-md p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 border-b border-slate-800 bg-slate-900/30">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {(
                  [
                    {
                      mode: "stow" as const,
                      title: t.instScanModeStow,
                      desc: t.instScanModeStowDesc,
                    },
                    {
                      mode: "recursive" as const,
                      title: t.instScanModeRecursive,
                      desc: t.instScanModeRecursiveDesc,
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.mode}
                    type="button"
                    onClick={() => handleChangeScanMode(item.mode)}
                    className={`rounded-lg border p-3 text-left transition cursor-pointer ${
                      scanMode === item.mode
                        ? "border-indigo-500 bg-indigo-950/50"
                        : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                      <Layers className="w-3.5 h-3.5 text-indigo-400" />
                      {item.title}
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      {item.desc}
                    </p>
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  value={importDir}
                  onChange={(e) => setImportDir(e.target.value)}
                  placeholder={
                    tab === "project"
                      ? "/path/to/ai-config (or ai-config/projects)"
                      : "/path/to/instructions"
                  }
                  className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100 select-text"
                />
                <button
                  type="button"
                  onClick={() => void handleBrowseImportDir()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {t.browse}
                </button>
                <button
                  type="button"
                  disabled={!importDir.trim() || scanning}
                  onClick={() => void runScan(importDir, scanMode, tab)}
                  className="rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  {scanning ? t.loading : t.scanDir}
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-2">
              {!scanResult ? (
                <p className="text-xs text-slate-500 text-center py-8">
                  {t.browse} → {t.scanDir}
                </p>
              ) : scanResult.candidates.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-8">
                  {t.empty}
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between pb-2 flex-wrap gap-2">
                    <span className="text-xs text-slate-400">
                      {scanResult.candidates.length} found
                      {tab === "project" && (
                        <>
                          {" · "}
                          <span className="text-emerald-300">
                            {matchedCandidateCount} {t.matchedCountLabel}
                          </span>
                          {unmatchedCandidateCount > 0 && (
                            <>
                              {" · "}
                              <span className="text-amber-300">
                                {unmatchedCandidateCount} {t.unmatchedCountLabel}
                              </span>
                            </>
                          )}
                        </>
                      )}
                      {" · "}
                      {selectedKeys.size} selected
                    </span>
                    <div className="flex gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedKeys(
                            new Set(
                              scanResult.candidates
                                .filter((c) => isCandidateSelectable(c, tab))
                                .map((c) => candidateKey(c)),
                            ),
                          )
                        }
                        className="text-indigo-400 hover:underline cursor-pointer"
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedKeys(
                            new Set(
                              scanResult.candidates
                                .filter(
                                  (c) =>
                                    isCandidateSelectable(c, tab) &&
                                    !c.already_exists,
                                )
                                .map((c) => candidateKey(c)),
                            ),
                          )
                        }
                        className="text-emerald-400 hover:underline cursor-pointer"
                      >
                        {t.newToLibrary}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedKeys(new Set())}
                        className="text-slate-400 hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {scanResult.candidates.map((c) => {
                    const key = candidateKey(c);
                    const selectable = isCandidateSelectable(c, tab);
                    const checked = selectable && selectedKeys.has(key);
                    return (
                      <label
                        key={key}
                        className={`flex items-start gap-2.5 rounded-lg border p-3 ${
                          selectable
                            ? "border-slate-800 bg-slate-900/60 cursor-pointer hover:border-slate-700"
                            : "border-amber-500/20 bg-amber-950/15 opacity-75 cursor-not-allowed"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!selectable}
                          onChange={() => {
                            if (!selectable) return;
                            setSelectedKeys((prev) => {
                              const next = new Set(prev);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            });
                          }}
                          className="mt-0.5 accent-indigo-500 disabled:opacity-40"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-mono font-semibold text-slate-100">
                              {c.id}
                            </span>
                            {tab === "project" && c.package_name && (
                              <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                                {c.package_name}
                              </span>
                            )}
                            {tab === "project" ? (
                              c.target_project_id ? (
                                <span className="rounded bg-emerald-950 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                                  →{" "}
                                  {c.matched_workspace_folder ||
                                    c.target_project_id}
                                  {c.matched_workspace_folder &&
                                  c.matched_workspace_folder !==
                                    c.target_project_id
                                    ? ` (${c.target_project_id})`
                                    : ""}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded bg-amber-950/80 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  <AlertTriangle className="w-3 h-3" />
                                  {t.unmatchedWillSkip}
                                </span>
                              )
                            ) : null}
                            {selectable && (
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] ${
                                  c.already_exists
                                    ? "bg-slate-800 text-slate-400"
                                    : "bg-emerald-950 text-emerald-300 border border-emerald-500/30"
                                }`}
                              >
                                {c.already_exists ? t.inLibrary : t.newToLibrary}
                              </span>
                            )}
                            <span className="text-[10px] font-mono text-slate-500">
                              {c.relative_path} · {c.line_count} {t.mdLines}
                            </span>
                          </div>
                          {c.preview && (
                            <p className="text-[11px] text-slate-400 truncate mt-1">
                              {c.preview}
                            </p>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </>
              )}
            </div>

            {lastReport && (
              <div className="px-5 py-2 border-t border-slate-800 bg-slate-950/70 text-xs flex gap-3">
                <span className="text-emerald-400">
                  {lastReport.imported.length} imported
                </span>
                <span className="text-slate-400">
                  {lastReport.skipped.length} skipped
                </span>
                {lastReport.failed.length > 0 && (
                  <span className="text-rose-400">
                    {lastReport.failed.length} failed
                  </span>
                )}
              </div>
            )}

            <div className="px-5 py-3 border-t border-slate-800 bg-slate-900/50 flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.target.checked)}
                  className="accent-indigo-500"
                />
                {t.overwriteExisting}
              </label>
              <button
                type="button"
                disabled={selectedKeys.size === 0 || importing}
                onClick={() => void handleBatchImport()}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                <FolderDown className="w-3.5 h-3.5" />
                {importing
                  ? t.loading
                  : `${t.importInstructionsBtn} (${selectedKeys.size})`}
              </button>
            </div>
          </div>
        ) : !activeDoc ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-500 gap-2">
            {tab === "global" ? (
              <BookOpen className="w-8 h-8 opacity-40" />
            ) : tab === "repo" ? (
              <GitBranch className="w-8 h-8 opacity-40" />
            ) : (
              <FolderKanban className="w-8 h-8 opacity-40" />
            )}
            <p className="text-sm">{t.empty}</p>
          </div>
        ) : (
          <div className="flex-1 flex flex-col overflow-hidden p-5">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                      tab === "global"
                        ? "bg-indigo-950 text-indigo-300 border-indigo-500/40"
                        : tab === "repo"
                          ? "bg-sky-950 text-sky-300 border-sky-500/40"
                          : "bg-amber-950 text-amber-300 border-amber-500/40"
                    }`}
                  >
                    {tab === "global"
                      ? t.layerGlobalBadge
                      : tab === "repo"
                        ? t.layerRepoBadge
                        : t.layerProjectBadge}
                  </span>
                  <h2 className="text-base font-semibold text-slate-100 font-mono">
                    {activeDoc.id}
                  </h2>
                </div>
                <p className="text-xs text-slate-400 font-mono truncate mt-0.5 select-text">
                  {activeDoc.path}
                </p>
                <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-[11px] text-slate-400">
                  {usedByProjects.length === 0 ? (
                    <span className="text-slate-500">{t.notUsedYet}</span>
                  ) : (
                    <>
                      <span>{t.usedByProjects}:</span>
                      {usedByProjects.map((p) => {
                        const folder = workspaceLastFolder(p.workspace_path);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => onJumpToProject?.(p.id)}
                            className="rounded bg-slate-800 hover:bg-indigo-600/30 border border-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300 cursor-pointer"
                          >
                            {folder && folder !== p.id
                              ? `${folder} (${p.id})`
                              : p.id}
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
              <button
                onClick={() => void handleDelete()}
                className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 hover:bg-rose-900/50 px-3 py-1.5 text-xs text-rose-200 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t.delete}
              </button>
            </div>

            <MarkdownEditor
              value={draft}
              onChange={setDraft}
              onSave={handleSave}
              dirty={isDirty}
              defaultMode="edit"
              t={t}
            />
          </div>
        )}
      </div>
    </div>
  );
}
