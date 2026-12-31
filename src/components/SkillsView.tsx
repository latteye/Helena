import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckSquare,
  FileText,
  FolderDown,
  FolderOpen,
  Layers,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { DirtyGuardRegistration } from "../App";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import type {
  LibrarySnapshot,
  SkillBatchImportReport,
  SkillDetail,
  SkillScanMode,
  SkillScanResult,
} from "../types";
import { MarkdownEditor } from "./MarkdownEditor";

interface Props {
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  initialSelectedId?: string | null;
  openImportTrigger?: number;
  onJumpToProject?: (projectId: string) => void;
  onRegisterDirtyGuard?: (guard: DirtyGuardRegistration | null) => void;
  onGuardNavigation?: (action: () => void) => void;
}

export function SkillsView({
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
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId ?? snapshot.skills[0]?.id ?? null,
  );
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [viewingFile, setViewingFile] = useState<{
    path: string;
    content: string;
  } | null>(null);
  const [creating, setCreating] = useState(false);
  const [newSkillId, setNewSkillId] = useState("");
  const [listFilter, setListFilter] = useState("");

  // Two-mode skill import state
  const [importOpen, setImportOpen] = useState(Boolean(openImportTrigger));
  const [scanMode, setScanMode] = useState<SkillScanMode>("stow");
  const [includeArchive, setIncludeArchive] = useState(false);
  const [importDir, setImportDir] = useState("");
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [scanResult, setScanResult] = useState<SkillScanResult | null>(null);
  const [candidateFilter, setCandidateFilter] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [overwrite, setOverwrite] = useState(false);
  const [lastReport, setLastReport] = useState<SkillBatchImportReport | null>(null);

  useEffect(() => {
    if (initialSelectedId) {
      setSelectedId(initialSelectedId);
      setImportOpen(false);
    }
  }, [initialSelectedId]);

  useEffect(() => {
    if (openImportTrigger && openImportTrigger > 0) {
      setImportOpen(true);
    }
  }, [openImportTrigger]);

  const selectedSkillExists = useMemo(
    () => Boolean(selectedId && snapshot.skills.some((s) => s.id === selectedId)),
    [selectedId, snapshot.skills],
  );

  useEffect(() => {
    setViewingFile(null);
    if (!selectedId || !selectedSkillExists) {
      if (snapshot.skills.length > 0) {
        setSelectedId(snapshot.skills[0].id);
      } else {
        setDetail(null);
        setDraft("");
      }
      return;
    }
    let cancelled = false;
    api
      .getSkill(selectedId)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        setDraft(d.skill_md);
      })
      .catch((e) => {
        if (!cancelled) onNotify(String(e), true);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedSkillExists, snapshot.skills, onNotify]);

  const filteredLibrarySkills = useMemo(() => {
    const q = listFilter.trim().toLowerCase();
    if (!q) return snapshot.skills;
    return snapshot.skills.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [snapshot.skills, listFilter]);

  const filteredCandidates = useMemo(() => {
    if (!scanResult) return [];
    const q = candidateFilter.trim().toLowerCase();
    if (!q) return scanResult.candidates;
    return scanResult.candidates.filter(
      (c) =>
        c.id.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.relative_path.toLowerCase().includes(q) ||
        (c.package_name ?? "").toLowerCase().includes(q),
    );
  }, [scanResult, candidateFilter]);

  async function runScan(
    dir: string,
    mode: SkillScanMode,
    withArchive: boolean,
  ) {
    const trimmed = dir.trim();
    if (!trimmed) return;
    setScanning(true);
    setLastReport(null);
    try {
      const res = await api.scanSkillsFolder(trimmed, mode, withArchive);
      setScanResult(res);
      // Pre-select new skills by default, or all if everything already exists.
      const newOnes = res.candidates.filter((c) => !c.already_exists);
      const initial = newOnes.length > 0 ? newOnes : res.candidates;
      setSelectedKeys(new Set(initial.map((c) => c.id)));
    } catch (e) {
      setScanResult(null);
      setSelectedKeys(new Set());
      onNotify(String(e), true);
    } finally {
      setScanning(false);
    }
  }

  async function handleBrowseImportDir() {
    const dir = await pickDirectory(t.skillImportTitle);
    if (!dir) return;
    setImportDir(dir);
    await runScan(dir, scanMode, includeArchive);
  }

  function handleChangeMode(nextMode: SkillScanMode) {
    setScanMode(nextMode);
    if (importDir.trim()) {
      void runScan(importDir, nextMode, includeArchive);
    }
  }

  function handleToggleArchive(checked: boolean) {
    setIncludeArchive(checked);
    if (importDir.trim()) {
      void runScan(importDir, scanMode, checked);
    }
  }

  function toggleCandidate(id: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const c of filteredCandidates) next.add(c.id);
      return next;
    });
  }

  function selectNewVisible() {
    setSelectedKeys(
      new Set(filteredCandidates.filter((c) => !c.already_exists).map((c) => c.id)),
    );
  }

  function clearSelection() {
    setSelectedKeys(new Set());
  }

  async function handleBatchImport() {
    if (!scanResult || selectedKeys.size === 0) return;
    const items = scanResult.candidates
      .filter((c) => selectedKeys.has(c.id))
      .map((c) => ({ id: c.id, source_path: c.source_path }));

    setImporting(true);
    try {
      const report = await api.importSkillsSelection(items, overwrite);
      setLastReport(report);
      await onRefresh();
      if (report.imported.length > 0) {
        setSelectedId(report.imported[0]);
      }
      // Refresh scan status so `already_exists` badges reflect the newly imported skills.
      if (importDir.trim()) {
        const refreshed = await api.scanSkillsFolder(
          importDir.trim(),
          scanMode,
          includeArchive,
        );
        setScanResult(refreshed);
      }
      const msg = `${t.importDone}: +${report.imported.length} / skip ${report.skipped.length}${
        report.failed.length > 0 ? ` / err ${report.failed.length}` : ""
      }`;
      onNotify(msg, report.failed.length > 0 && report.imported.length === 0);
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setImporting(false);
    }
  }

  async function handleCreate() {
    const id = newSkillId.trim();
    if (!id) return;
    try {
      const template = `---\nname: ${id}\ndescription: Describe when and how this skill should be used.\n---\n\n# ${id}\n\n`;
      await api.saveSkillMd(id, template);
      setCreating(false);
      setNewSkillId("");
      setImportOpen(false);
      await onRefresh();
      setSelectedId(id);
      onNotify(t.saved);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleSave(): Promise<boolean> {
    if (!selectedId) return true;
    try {
      const updated = await api.saveSkillMd(selectedId, draft);
      setDetail(updated);
      await onRefresh();
      onNotify(t.saved);
      return true;
    } catch (e) {
      onNotify(String(e), true);
      return false;
    }
  }

  const isDirty = detail ? draft !== detail.skill_md : false;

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
    if (!selectedId) return;
    try {
      await api.deleteSkill(selectedId);
      setSelectedId(null);
      setDetail(null);
      await onRefresh();
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left sidebar: library skills */}
      <div className="w-72 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/50">
        <div className="p-3 border-b border-slate-800 space-y-2">
          <div className="flex gap-2">
            <button
              onClick={() => setImportOpen((v) => !v)}
              className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium cursor-pointer transition ${
                importOpen
                  ? "bg-indigo-500 text-white ring-1 ring-indigo-300/50"
                  : "bg-indigo-600 hover:bg-indigo-500 text-white"
              }`}
            >
              <FolderDown className="w-3.5 h-3.5" />
              {t.importSkillFolder}
            </button>
            <button
              onClick={() => setCreating((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
              title={t.newSkill}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {creating && (
            <div className="flex gap-1.5 pt-1">
              <input
                value={newSkillId}
                onChange={(e) => setNewSkillId(e.target.value)}
                placeholder={t.skillId}
                className="flex-1 rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                onKeyDown={(e) => e.key === "Enter" && handleCreate()}
              />
              <button
                onClick={handleCreate}
                className="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-xs text-white cursor-pointer"
              >
                {t.create}
              </button>
            </div>
          )}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              value={listFilter}
              onChange={(e) => setListFilter(e.target.value)}
              placeholder={t.skillFilterPlaceholder}
              className="w-full rounded-md bg-slate-950 border border-slate-800 pl-8 pr-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500/60"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredLibrarySkills.length === 0 ? (
            <p className="text-xs text-slate-500 p-3">{t.empty}</p>
          ) : (
            filteredLibrarySkills.map((s) => (
              <button
                key={s.id}
                onClick={() => {
                  if (!importOpen && selectedId === s.id) return;
                  runGuarded(() => {
                    setSelectedId(s.id);
                    setImportOpen(false);
                  });
                }}
                className={`w-full text-left rounded-md px-3 py-2 transition cursor-pointer ${
                  !importOpen && selectedId === s.id
                    ? "bg-indigo-600/20 border border-indigo-500/40 text-indigo-100"
                    : "hover:bg-slate-800/70 border border-transparent text-slate-300"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium truncate">{s.id}</span>
                  <span className="text-[11px] text-slate-500">{s.file_count}f</span>
                </div>
                {s.description && (
                  <p className="text-xs text-slate-400 line-clamp-2 mt-0.5">
                    {s.description}
                  </p>
                )}
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right pane: either Two-Mode Skill Importer or SKILL.md Editor */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {importOpen ? (
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Importer Header */}
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between bg-slate-900/40">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  {t.skillImportTitle}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t.skillImportSubtitle}
                </p>
              </div>
              <button
                onClick={() => setImportOpen(false)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                {t.skillCloseImport}
              </button>
            </div>

            {/* Mode Cards + Directory Picker */}
            <div className="px-5 py-4 border-b border-slate-800 space-y-3 bg-slate-950/50">
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => handleChangeMode("stow")}
                  className={`text-left rounded-lg border p-3 transition cursor-pointer ${
                    scanMode === "stow"
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                    <Layers className="w-4 h-4 text-indigo-400" />
                    {t.skillModeStow}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                    {t.skillModeStowDesc}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeMode("recursive")}
                  className={`text-left rounded-lg border p-3 transition cursor-pointer ${
                    scanMode === "recursive"
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                    <FolderOpen className="w-4 h-4 text-emerald-400" />
                    {t.skillModeRecursive}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                    {t.skillModeRecursiveDesc}
                  </p>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={importDir}
                  onChange={(e) => setImportDir(e.target.value)}
                  onKeyDown={(e) =>
                    e.key === "Enter" &&
                    void runScan(importDir, scanMode, includeArchive)
                  }
                  placeholder={t.skillSourceDir}
                  className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={handleBrowseImportDir}
                  className="rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
                >
                  {t.browse}
                </button>
                <button
                  type="button"
                  disabled={!importDir.trim() || scanning}
                  onClick={() => void runScan(importDir, scanMode, includeArchive)}
                  className="rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  {scanning ? t.loading : t.skillScanAction}
                </button>
              </div>

              <div className="flex items-center justify-between gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeArchive}
                    onChange={(e) => handleToggleArchive(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-900"
                  />
                  {t.skillIncludeArchive}
                </label>

                {scanResult && (
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <span>
                      {t.skillFoundCount}:{" "}
                      <strong className="text-slate-200">
                        {scanResult.candidates.length}
                      </strong>
                    </span>
                    <span>·</span>
                    <span>
                      {t.skillSelectedCount}:{" "}
                      <strong className="text-indigo-300">
                        {selectedKeys.size}
                      </strong>
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Candidate toolbar + list */}
            <div className="flex-1 flex flex-col overflow-hidden">
              {scanResult && scanResult.candidates.length > 0 ? (
                <>
                  <div className="px-5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-3 bg-slate-900/30">
                    <div className="relative flex-1 max-w-sm">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
                      <input
                        value={candidateFilter}
                        onChange={(e) => setCandidateFilter(e.target.value)}
                        placeholder={t.skillFilterPlaceholder}
                        className="w-full rounded-md bg-slate-950 border border-slate-800 pl-8 pr-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500/60"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={selectAllVisible}
                        className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-200 cursor-pointer"
                      >
                        {t.skillSelectAll}
                      </button>
                      <button
                        type="button"
                        onClick={selectNewVisible}
                        className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-200 cursor-pointer"
                      >
                        {t.skillSelectNew}
                      </button>
                      <button
                        type="button"
                        onClick={clearSelection}
                        className="rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-400 cursor-pointer"
                      >
                        {t.skillClearSelection}
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto px-5 py-3 space-y-1.5">
                    {filteredCandidates.map((c) => {
                      const checked = selectedKeys.has(c.id);
                      return (
                        <label
                          key={`${c.id}:${c.source_path}`}
                          className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 cursor-pointer transition ${
                            checked
                              ? "border-indigo-500/50 bg-indigo-500/10"
                              : "border-slate-800/90 bg-slate-900/40 hover:border-slate-700"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCandidate(c.id)}
                            className="mt-0.5 rounded border-slate-700 bg-slate-950"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center flex-wrap gap-2">
                              <span className="text-xs font-semibold font-mono text-slate-100">
                                {c.id}
                              </span>
                              {c.package_name && (
                                <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                                  stow: {c.package_name}
                                </span>
                              )}
                              {c.already_exists ? (
                                <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  {t.skillBadgeExists}
                                </span>
                              ) : (
                                <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                  {t.skillBadgeNew}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                              {c.relative_path}
                            </p>
                            {c.description && (
                              <p className="text-xs text-slate-400 line-clamp-1 mt-0.5">
                                {c.description}
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-slate-500 gap-2 px-6 text-center">
                  <CheckSquare className="w-8 h-8 opacity-30" />
                  <p className="text-xs max-w-md">
                    {scanResult ? t.skillNoCandidates : t.skillImportSubtitle}
                  </p>
                </div>
              )}

              {lastReport && (
                <div className="px-5 py-2 border-t border-slate-800 bg-slate-900/70 text-xs text-slate-300 flex flex-wrap gap-3">
                  <span className="text-emerald-400">
                    +{lastReport.imported.length} imported
                  </span>
                  {lastReport.skipped.length > 0 && (
                    <span className="text-amber-300">
                      {lastReport.skipped.length} skipped
                    </span>
                  )}
                  {lastReport.failed.length > 0 && (
                    <span className="text-rose-400">
                      {lastReport.failed.length} failed ({lastReport.failed[0]})
                    </span>
                  )}
                </div>
              )}

              {/* Footer Action Bar */}
              <div className="px-5 py-3 border-t border-slate-800 bg-slate-900/50 flex items-center justify-between gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overwrite}
                    onChange={(e) => setOverwrite(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-900"
                  />
                  {t.overwriteExisting}
                </label>
                <button
                  type="button"
                  disabled={selectedKeys.size === 0 || importing}
                  onClick={handleBatchImport}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
                >
                  <FolderDown className="w-3.5 h-3.5" />
                  {importing
                    ? t.loading
                    : `${t.skillImportSelected} (${selectedKeys.size})`}
                </button>
              </div>
            </div>
          </div>
        ) : !detail ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-500 gap-2">
            <Sparkles className="w-8 h-8 opacity-40" />
            <p className="text-sm">{t.noSkillSelected}</p>
          </div>
        ) : (
          <>
            <div className="px-5 py-3 border-b border-slate-800 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-100">
                  {detail.summary.name}
                </h2>
                <p className="text-xs text-slate-400 font-mono truncate select-text">
                  {detail.summary.path}
                </p>
                {(() => {
                  const usedBy = snapshot.projects.filter((p) =>
                    p.skills.includes(detail.summary.id),
                  );
                  return (
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-[11px] text-slate-400">
                      {usedBy.length === 0 ? (
                        <span className="text-slate-500">{t.notUsedYet}</span>
                      ) : (
                        <>
                          <span>{t.usedByProjects}:</span>
                          {usedBy.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => onJumpToProject?.(p.id)}
                              className="rounded bg-slate-800 hover:bg-indigo-600/30 border border-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300 cursor-pointer"
                            >
                              {p.id}
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>
              <button
                onClick={handleDelete}
                className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 hover:bg-rose-900/50 px-3 py-1.5 text-xs text-rose-200 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t.delete}
              </button>
            </div>
            <div className="flex-1 flex overflow-hidden">
              <div className="flex-1 flex flex-col overflow-hidden p-4">
                {viewingFile ? (
                  <div className="flex-1 flex flex-col overflow-hidden">
                    <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span className="text-xs font-mono text-slate-100 truncate">
                          {viewingFile.path}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          ({t.skillReadOnlyPreview})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setViewingFile(null)}
                        className="rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                      >
                        ← {t.skillBackToMain}
                      </button>
                    </div>
                    {viewingFile.path.toLowerCase().endsWith(".md") ? (
                      <MarkdownEditor
                        value={viewingFile.content}
                        readOnly
                        t={t}
                      />
                    ) : (
                      <pre className="flex-1 overflow-auto rounded-lg border border-slate-800 bg-slate-900/70 p-4 font-mono text-xs text-slate-200 leading-relaxed whitespace-pre-wrap select-text">
                        {viewingFile.content}
                      </pre>
                    )}
                  </div>
                ) : (
                  <MarkdownEditor
                    value={draft}
                    onChange={setDraft}
                    onSave={handleSave}
                    dirty={draft !== detail.skill_md}
                    defaultMode="edit"
                    t={t}
                  />
                )}
              </div>

              <div className="w-60 border-l border-slate-800 p-3 bg-slate-900/30 overflow-y-auto">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  {t.skillPackageFiles} ({detail.files.length})
                </h3>
                <ul className="space-y-1 font-mono text-xs">
                  {detail.files.map((f) => {
                    const isMain = f === "SKILL.md";
                    const isActive = isMain
                      ? !viewingFile
                      : viewingFile?.path === f;
                    return (
                      <li key={f}>
                        <button
                          type="button"
                          onClick={async () => {
                            if (isMain) {
                              setViewingFile(null);
                              return;
                            }
                            try {
                              const content = await api.readSkillFile(
                                detail.summary.id,
                                f,
                              );
                              setViewingFile({ path: f, content });
                            } catch (err) {
                              onNotify(String(err), true);
                            }
                          }}
                          title={f}
                          className={`w-full text-left rounded px-2 py-1 truncate transition cursor-pointer ${
                            isActive
                              ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/40"
                              : "text-slate-300 hover:bg-slate-800/70 border border-transparent"
                          }`}
                        >
                          {f}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
