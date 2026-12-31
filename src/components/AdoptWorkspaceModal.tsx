import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FolderGit2,
  FolderInput,
  FolderOpen,
  Link2,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import type {
  AgentClient,
  WorkspaceAdoptReport,
  WorkspaceAdoptRequest,
  WorkspaceScanResult,
} from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
  t: I18nDict;
  onAdopted: (projectId: string, report: WorkspaceAdoptReport) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function AdoptWorkspaceModal({
  open,
  onClose,
  t,
  onAdopted,
  onNotify,
}: Props) {
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [scanning, setScanning] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [scan, setScan] = useState<WorkspaceScanResult | null>(null);

  const [projectId, setProjectId] = useState("");
  const [projectName, setProjectName] = useState("");
  const [description, setDescription] = useState("");
  const [devBranch, setDevBranch] = useState("");
  const [clients, setClients] = useState<AgentClient[]>(["github-copilot", "codex"]);

  const [selectedSkills, setSelectedSkills] = useState<Record<string, boolean>>({});
  const [selectedGlobalInst, setSelectedGlobalInst] = useState<Record<string, boolean>>({});
  const [selectedRepoInst, setSelectedRepoInst] = useState<Record<string, boolean>>({});
  const [selectedProjectInst, setSelectedProjectInst] = useState<Record<string, boolean>>({});
  const [selectedRepos, setSelectedRepos] = useState<Record<string, boolean>>({});

  const [takeOverLegacy, setTakeOverLegacy] = useState(true);
  const [overwriteLibrary, setOverwriteLibrary] = useState(false);
  const [runSyncAfter, setRunSyncAfter] = useState(true);

  const scanReqIdRef = useRef(0);

  useEffect(() => {
    if (!open) {
      scanReqIdRef.current++;
      setScan(null);
      setWorkspaceDir("");
      setScanning(false);
      setAdopting(false);
    }
  }, [open]);

  if (!open) return null;

  const isPathDirty = Boolean(scan && workspaceDir.trim() !== scan.workspace_path);

  async function runScan(dir: string) {
    const trimmed = dir.trim();
    if (!trimmed) return;
    const reqId = ++scanReqIdRef.current;
    setScanning(true);
    try {
      const res = await api.scanWorkspaceFolder(trimmed);
      if (scanReqIdRef.current !== reqId) return;
      setScan(res);
      setWorkspaceDir(res.workspace_path);
      setProjectId(res.suggested_project_id);
      setProjectName(res.suggested_project_id);
      setDescription(res.description);
      setDevBranch(res.development_branch ?? "");
      setClients(res.clients.length ? res.clients : ["github-copilot", "codex"]);

      const skillMap: Record<string, boolean> = {};
      for (const s of res.skills) skillMap[s.id] = true;
      setSelectedSkills(skillMap);

      const gMap: Record<string, boolean> = {};
      const rMap: Record<string, boolean> = {};
      const pMap: Record<string, boolean> = {};
      for (const inst of res.instructions) {
        if (inst.layer === "global") gMap[inst.id] = true;
        else if (inst.layer === "repo") rMap[inst.id] = true;
        else pMap[inst.id] = true;
      }
      setSelectedGlobalInst(gMap);
      setSelectedRepoInst(rMap);
      setSelectedProjectInst(pMap);

      const repoMap: Record<string, boolean> = {};
      for (const repo of res.repos) repoMap[repo.id] = true;
      setSelectedRepos(repoMap);

      setTakeOverLegacy(res.legacy_managed_paths.length > 0);
      setOverwriteLibrary(false);
      setRunSyncAfter(true);
    } catch (err) {
      if (scanReqIdRef.current === reqId) {
        onNotify(String(err), true);
      }
    } finally {
      if (scanReqIdRef.current === reqId) {
        setScanning(false);
      }
    }
  }

  async function handleBrowse() {
    try {
      const dir = await pickDirectory(t.adoptPickFolder);
      if (!dir) return;
      setWorkspaceDir(dir);
      await runScan(dir);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  function toggleClient(c: AgentClient) {
    setClients((prev) =>
      prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c],
    );
  }

  async function handleAdopt() {
    if (!scan || !projectId.trim()) return;
    setAdopting(true);
    try {
      const request: WorkspaceAdoptRequest = {
        workspace_path: scan.workspace_path,
        project_id: projectId.trim(),
        name: projectName.trim() || projectId.trim(),
        description: description.trim(),
        development_branch: devBranch.trim() || null,
        clients: clients.length ? clients : ["github-copilot"],
        sync_mode: null,
        skill_ids: Object.entries(selectedSkills)
          .filter(([, v]) => v)
          .map(([k]) => k),
        global_instruction_ids: Object.entries(selectedGlobalInst)
          .filter(([, v]) => v)
          .map(([k]) => k),
        repo_instruction_ids: Object.entries(selectedRepoInst)
          .filter(([, v]) => v)
          .map(([k]) => k),
        project_instruction_ids: Object.entries(selectedProjectInst)
          .filter(([, v]) => v)
          .map(([k]) => k),
        repo_ids: Object.entries(selectedRepos)
          .filter(([, v]) => v)
          .map(([k]) => k),
        overwrite_library_items: overwriteLibrary,
        take_over_legacy_links: takeOverLegacy,
        run_sync_after: runSyncAfter,
      };
      const report = await api.adoptWorkspaceFolder(request);
      const adoptedId = report.project?.id ?? request.project_id;
      await onAdopted(adoptedId, report);
      onClose();
    } catch (err) {
      onNotify(String(err), true);
    } finally {
      setAdopting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !adopting) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <FolderInput className="w-4 h-4 text-indigo-400" />
              {t.adoptTitle}
            </h2>
            <p className="text-xs text-slate-400 mt-1">{t.adoptSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={adopting}
            className="rounded-md p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Folder Picker Bar */}
        <div className="px-5 py-3 border-b border-slate-800 bg-slate-950/60 flex gap-2">
          <input
            value={workspaceDir}
            onChange={(e) => setWorkspaceDir(e.target.value)}
            placeholder={t.adoptPickFolder}
            className="flex-1 rounded-md bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100 select-text"
          />
          <button
            type="button"
            onClick={handleBrowse}
            disabled={scanning || adopting}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            {t.browse}
          </button>
          <button
            type="button"
            onClick={() => void runScan(workspaceDir)}
            disabled={!workspaceDir.trim() || scanning || adopting}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            {scanning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t.scanDir}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {scanning ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              {t.adoptScanning}
            </div>
          ) : !scan ? (
            <div className="py-12 text-center space-y-2 text-xs text-slate-400">
              <FolderInput className="w-8 h-8 mx-auto text-slate-600" />
              <p>{t.adoptPickFolder}</p>
            </div>
          ) : (
            <>
              {/* Discovery status banner */}
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    scan.has_ai_project_json
                      ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
                      : "border-sky-500/40 bg-sky-950/60 text-sky-300"
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {scan.has_ai_project_json
                    ? t.adoptFoundAiProject
                    : t.adoptNoAiProject}
                </span>
                {scan.ai_project_json_source && (
                  <span className="text-[11px] font-mono text-slate-400 truncate max-w-md">
                    → {scan.ai_project_json_source}
                  </span>
                )}
              </div>

              {/* Warnings */}
              {(scan.has_unmanaged_agents_md || scan.warnings.length > 0) && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 p-3 space-y-1 text-xs text-amber-200">
                  {scan.has_unmanaged_agents_md && (
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>{t.adoptUnmanagedAgentsWarning}</span>
                    </div>
                  )}
                  {scan.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Project Profile Inputs */}
              <section className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-3">
                <h3 className="text-xs font-semibold text-slate-200">
                  {t.adoptProjectSection}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      {t.projectId}
                    </label>
                    <input
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                      className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-slate-100 select-text"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      {t.projectName}
                    </label>
                    <input
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                      className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 select-text"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      {t.devBranch}
                    </label>
                    <input
                      value={devBranch}
                      onChange={(e) => setDevBranch(e.target.value)}
                      placeholder="feat/..."
                      className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-slate-100 select-text"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      {t.clients}
                    </label>
                    <div className="flex gap-2 pt-0.5">
                      {(["github-copilot", "codex"] as AgentClient[]).map((c) => {
                        const active = clients.includes(c);
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() => toggleClient(c)}
                            className={`rounded-md border px-2.5 py-1 text-xs font-mono cursor-pointer ${
                              active
                                ? "border-indigo-500 bg-indigo-950 text-indigo-300"
                                : "border-slate-700 bg-slate-900 text-slate-400"
                            }`}
                          >
                            {c}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {t.description}
                  </label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 select-text"
                  />
                </div>
              </section>

              {/* Discovered Skills */}
              <section className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  {t.adoptSkillsSection} ({scan.skills.length})
                </h3>
                {scan.skills.length === 0 ? (
                  <p className="text-xs text-slate-500">{t.empty}</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {scan.skills.map((s) => (
                      <label
                        key={s.id}
                        className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 cursor-pointer hover:border-slate-700"
                      >
                        <input
                          type="checkbox"
                          checked={!!selectedSkills[s.id]}
                          onChange={(e) =>
                            setSelectedSkills((prev) => ({
                              ...prev,
                              [s.id]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-indigo-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-mono font-medium text-slate-100">
                              {s.id}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.2 text-[10px] ${
                                s.already_in_library
                                  ? "bg-slate-800 text-slate-400"
                                  : "bg-emerald-950 text-emerald-300 border border-emerald-500/30"
                              }`}
                            >
                              {s.already_in_library ? t.inLibrary : t.newToLibrary}
                            </span>
                            {s.is_symlink && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-sky-400">
                                <Link2 className="w-2.5 h-2.5" /> symlink
                              </span>
                            )}
                          </div>
                          {s.description && (
                            <p className="text-[11px] text-slate-400 truncate mt-0.5">
                              {s.description}
                            </p>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </section>

              {/* Discovered 3-Layer Instructions */}
              <section className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-indigo-400" />
                  {t.adoptInstructionsSection} ({scan.instructions.length})
                </h3>
                {scan.instructions.length === 0 ? (
                  <p className="text-xs text-slate-500">{t.empty}</p>
                ) : (
                  <div className="space-y-1.5">
                    {scan.instructions.map((inst) => {
                      const checked =
                        inst.layer === "global"
                          ? !!selectedGlobalInst[inst.id]
                          : inst.layer === "repo"
                            ? !!selectedRepoInst[inst.id]
                            : !!selectedProjectInst[inst.id];
                      const onToggle = (val: boolean) => {
                        if (inst.layer === "global") {
                          setSelectedGlobalInst((p) => ({ ...p, [inst.id]: val }));
                        } else if (inst.layer === "repo") {
                          setSelectedRepoInst((p) => ({ ...p, [inst.id]: val }));
                        } else {
                          setSelectedProjectInst((p) => ({ ...p, [inst.id]: val }));
                        }
                      };
                      const layerBadge =
                        inst.layer === "global"
                          ? { text: t.layerGlobalBadge, cls: "bg-indigo-950 text-indigo-300 border-indigo-500/30" }
                          : inst.layer === "repo"
                            ? { text: t.layerRepoBadge, cls: "bg-sky-950 text-sky-300 border-sky-500/30" }
                            : { text: t.layerProjectBadge, cls: "bg-emerald-950 text-emerald-300 border-emerald-500/30" };

                      return (
                        <label
                          key={`${inst.layer}:${inst.id}:${inst.relative_path}`}
                          className="flex items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 cursor-pointer hover:border-slate-700"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => onToggle(e.target.checked)}
                            className="mt-0.5 accent-indigo-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`rounded border px-1.5 py-0.2 text-[10px] font-medium ${layerBadge.cls}`}
                              >
                                {layerBadge.text}
                              </span>
                              <span className="text-xs font-mono font-medium text-slate-100">
                                {inst.id}
                              </span>
                              <span className="text-[10px] font-mono text-slate-500">
                                {inst.relative_path} · {inst.line_count} {t.mdLines}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.2 text-[10px] ${
                                  inst.already_in_library
                                    ? "bg-slate-800 text-slate-400"
                                    : "bg-emerald-950 text-emerald-300 border border-emerald-500/30"
                                }`}
                              >
                                {inst.already_in_library ? t.inLibrary : t.newToLibrary}
                              </span>
                            </div>
                            {inst.preview && (
                              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                {inst.preview}
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Discovered Repos & Worktrees */}
              <section className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <FolderGit2 className="w-3.5 h-3.5 text-indigo-400" />
                  {t.adoptReposSection} ({scan.repos.length})
                </h3>
                {scan.repos.length === 0 ? (
                  <p className="text-xs text-slate-500">{t.empty}</p>
                ) : (
                  <div className="space-y-1.5">
                    {scan.repos.map((r) => (
                      <label
                        key={r.id}
                        className="flex items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 cursor-pointer hover:border-slate-700"
                      >
                        <input
                          type="checkbox"
                          checked={!!selectedRepos[r.id]}
                          onChange={(e) =>
                            setSelectedRepos((prev) => ({
                              ...prev,
                              [r.id]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-indigo-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-mono font-semibold text-slate-100">
                              {r.id}
                            </span>
                            <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.2 text-[10px] text-slate-300">
                              {r.is_worktree ? t.worktreeBadge : t.standaloneRepoBadge}
                            </span>
                            {r.current_branch && (
                              <span className="text-[10px] font-mono text-indigo-300">
                                {r.current_branch}
                              </span>
                            )}
                            {r.dirty && (
                              <span className="rounded bg-amber-950 border border-amber-500/30 px-1.5 py-0.2 text-[10px] text-amber-300">
                                {t.repoDirty}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                            {r.source_repo_path}
                          </div>
                          {r.remote_url && (
                            <div className="text-[11px] font-mono text-sky-400/90 truncate">
                              {r.remote_url}
                            </div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </section>

              {/* Legacy Links & Safety Options */}
              <section className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2.5">
                {scan.legacy_managed_paths.length > 0 && (
                  <div className="pb-2 border-b border-slate-800">
                    <div className="text-xs font-semibold text-slate-200 mb-1.5">
                      {t.adoptLegacySection} ({scan.legacy_managed_paths.length})
                    </div>
                    <div className="max-h-24 overflow-y-auto rounded bg-slate-900 border border-slate-800 p-2 font-mono text-[10px] text-slate-400 space-y-0.5">
                      {scan.legacy_managed_paths.map((p) => (
                        <div key={p}>{p}</div>
                      ))}
                    </div>
                  </div>
                )}

                <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={takeOverLegacy}
                    onChange={(e) => setTakeOverLegacy(e.target.checked)}
                    className="mt-0.5 accent-indigo-500"
                  />
                  <div>
                    <div>{t.adoptTakeOverLegacy}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {t.adoptTakeOverLegacyHint}
                    </div>
                  </div>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overwriteLibrary}
                    onChange={(e) => setOverwriteLibrary(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>{t.adoptOverwriteLibrary}</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={runSyncAfter}
                    onChange={(e) => setRunSyncAfter(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>{t.adoptRunSyncAfter}</span>
                </label>
              </section>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={adopting}
            className="rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-1.5 text-xs text-slate-200 cursor-pointer"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            onClick={() => void handleAdopt()}
            disabled={!scan || isPathDirty || !projectId.trim() || scanning || adopting}
            title={isPathDirty ? t.scanDir : undefined}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            {adopting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t.adoptButton}
          </button>
        </div>
      </div>
    </div>
  );
}
