import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import type {
  GitRepoProbe,
  LibrarySnapshot,
  ProjectProfile,
  RepoCatalogEntry,
} from "../types";

interface CachedRepoProbe {
  path: string;
  probe: GitRepoProbe;
  checkedAt: number;
}

const PROBE_CACHE_TTL_MS = 60_000;
const repoProbeCache = new Map<string, CachedRepoProbe>();

function readCachedProbes(
  repos: Record<string, RepoCatalogEntry>,
): Record<string, GitRepoProbe> {
  const result: Record<string, GitRepoProbe> = {};
  for (const repo of Object.values(repos)) {
    const trimmed = repo.local_path.trim();
    if (!trimmed) continue;
    const cached = repoProbeCache.get(repo.id);
    if (cached && cached.path === trimmed) {
      result[repo.id] = cached.probe;
    }
  }
  return result;
}

interface Props {
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onEditRepoInstruction?: (repoId: string) => void;
  onJumpToProject?: (projectId: string) => void;
}

export function ReposView({
  snapshot,
  t,
  onRefresh,
  onNotify,
  onEditRepoInstruction,
  onJumpToProject,
}: Props) {
  const [id, setId] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("");
  const [description, setDescription] = useState("");
  const [editingRepoId, setEditingRepoId] = useState<string | null>(null);
  const [detectingRemote, setDetectingRemote] = useState(false);
  const [probes, setProbes] = useState<Record<string, GitRepoProbe>>(() =>
    readCachedProbes(snapshot.config.repos),
  );
  const [probing, setProbing] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);

  const repos = useMemo(
    () =>
      Object.values(snapshot.config.repos).sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    [snapshot.config.repos],
  );

  const readyInstructionIds = useMemo(() => {
    const ready = new Set<string>();
    for (const doc of snapshot.repo_instructions) {
      if (doc.content.trim()) {
        ready.add(doc.id);
      }
    }
    return ready;
  }, [snapshot.repo_instructions]);

  const usedByByRepo = useMemo(() => {
    const map = new Map<string, ProjectProfile[]>();
    for (const project of snapshot.projects) {
      for (const binding of project.repos) {
        let list = map.get(binding.repo_id);
        if (!list) {
          list = [];
          map.set(binding.repo_id, list);
        }
        list.push(project);
      }
    }
    return map;
  }, [snapshot.projects]);

  const probeReqIdRef = useRef(0);

  const probeAll = useCallback(
    async (force = false) => {
      const reqId = ++probeReqIdRef.current;
      const entries = Object.values(snapshot.config.repos);
      if (entries.length === 0) {
        setProbes({});
        setProbing(false);
        return;
      }

      const now = Date.now();
      const baseMap = readCachedProbes(snapshot.config.repos);
      setProbes(baseMap);

      const toProbe = entries.filter((repo) => {
        const trimmed = repo.local_path.trim();
        if (!trimmed) return false;
        if (force) return true;
        const cached = repoProbeCache.get(repo.id);
        return (
          !cached ||
          cached.path !== trimmed ||
          now - cached.checkedAt >= PROBE_CACHE_TTL_MS
        );
      });

      if (toProbe.length === 0) {
        setProbing(false);
        return;
      }

      setProbing(true);
      try {
        const batchResults = await api.probeGitRepoPaths(
          toProbe.map((r) => r.local_path.trim()),
        );
        if (probeReqIdRef.current !== reqId) return;
        const checkedAt = Date.now();
        const nextMap: Record<string, GitRepoProbe> = { ...baseMap };
        toProbe.forEach((repo, idx) => {
          const probe = batchResults[idx];
          if (!probe) return;
          const trimmed = repo.local_path.trim();
          repoProbeCache.set(repo.id, { path: trimmed, probe, checkedAt });
          nextMap[repo.id] = probe;
        });
        setProbes(nextMap);
      } catch {
        // Keep any cached probes visible if a background probe fails
      } finally {
        if (probeReqIdRef.current === reqId) {
          setProbing(false);
        }
      }
    },
    [snapshot.config.repos],
  );

  useEffect(() => {
    void probeAll(false);
  }, [probeAll]);

  function isHttpUrl(url?: string | null): boolean {
    if (!url) return false;
    const lower = url.trim().toLowerCase();
    return lower.startsWith("https://") || lower.startsWith("http://");
  }

  function resetForm() {
    setId("");
    setLocalPath("");
    setRemoteUrl("");
    setDefaultBranch("");
    setDescription("");
    setEditingRepoId(null);
  }

  function handleStartEdit(repo: RepoCatalogEntry) {
    setEditingRepoId(repo.id);
    setId(repo.id);
    setLocalPath(repo.local_path);
    setRemoteUrl(repo.remote_url ?? "");
    setDefaultBranch(repo.default_branch ?? "");
    setDescription(repo.description);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function handleOpenRemote(url: string) {
    try {
      await api.openExternalUrl(url);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function handleDetectRemote() {
    const trimmedPath = localPath.trim();
    if (!trimmedPath) return;
    setDetectingRemote(true);
    try {
      const p = await api.probeGitRepoPath(trimmedPath);
      if (p.default_branch && !defaultBranch.trim()) {
        setDefaultBranch(p.default_branch);
      }
      if (p.remote_url) {
        setRemoteUrl(p.remote_url);
        onNotify(`${t.remoteUrlDetected}: ${p.remote_url}`);
      } else {
        onNotify(t.remoteUrlNotFound, true);
      }
    } catch (err) {
      onNotify(String(err), true);
    } finally {
      setDetectingRemote(false);
    }
  }

  async function handleApplyDetectedRemote(
    repo: RepoCatalogEntry,
    detectedUrl: string,
  ) {
    try {
      await api.upsertRepo({
        ...repo,
        remote_url: detectedUrl,
      });
      await onRefresh();
      onNotify(t.saved);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function handleBrowse() {
    try {
      const dir = await pickDirectory(t.localPath);
      if (!dir) return;
      setLocalPath(dir);
      if (!id.trim()) {
        const segments = dir.replace(/\\/g, "/").split("/").filter(Boolean);
        const inferred = segments[segments.length - 1];
        if (inferred) setId(inferred);
      }
      try {
        const p = await api.probeGitRepoPath(dir);
        if (p.default_branch && !defaultBranch.trim()) {
          setDefaultBranch(p.default_branch);
        }
        if (p.remote_url && !remoteUrl.trim()) {
          setRemoteUrl(p.remote_url);
        }
      } catch {
        // ignore probe error during browse
      }
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!id.trim()) return;
    const entry: RepoCatalogEntry = {
      id: id.trim(),
      local_path: localPath.trim(),
      remote_url: remoteUrl.trim() || null,
      default_branch: defaultBranch.trim() || null,
      description: description.trim(),
    };
    try {
      await api.upsertRepo(entry);
      resetForm();
      await onRefresh();
      onNotify(t.saved);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function handleDelete(repoId: string) {
    try {
      await api.deleteRepo(repoId);
      if (editingRepoId === repoId) {
        resetForm();
      }
      await onRefresh();
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6 max-w-4xl">
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className={`rounded-xl border p-5 space-y-4 ${
          editingRepoId
            ? "border-indigo-500/50 bg-slate-900/80"
            : "border-slate-800 bg-slate-900/60"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              {editingRepoId ? `${t.editRepo}: ${editingRepoId}` : t.addRepo}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">{t.repoCatalogHint}</p>
          </div>
          {editingRepoId && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-300 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              {t.cancel}
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              {t.repoId}
            </label>
            <input
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="e.g. backend-api"
              required
              disabled={editingRepoId !== null}
              className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100 select-text disabled:opacity-60 disabled:cursor-not-allowed"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              {t.defaultBranch}
            </label>
            <input
              value={defaultBranch}
              onChange={(e) => setDefaultBranch(e.target.value)}
              placeholder="main / master"
              className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100 select-text"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              {t.localPath}
            </label>
            <div className="flex gap-2">
              <input
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="/path/to/local/git/repo"
                className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm font-mono text-slate-100 select-text"
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                {t.browse}
              </button>
            </div>
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              {t.remoteUrl}
            </label>
            <div className="flex gap-2">
              <input
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
                placeholder={t.remoteUrlPlaceholder}
                className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm font-mono text-slate-100 select-text"
              />
              <button
                type="button"
                onClick={() => void handleDetectRemote()}
                disabled={!localPath.trim() || detectingRemote}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-xs text-slate-200 cursor-pointer shrink-0"
              >
                <Sparkles className={`w-3.5 h-3.5 ${detectingRemote ? "animate-pulse" : ""}`} />
                {t.detectRemoteUrl}
              </button>
            </div>
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              {t.description}
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100 select-text"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            {editingRepoId ? (
              <Save className="w-3.5 h-3.5" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
            {editingRepoId ? t.save : t.addRepo}
          </button>
          {editingRepoId && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
            >
              {t.cancel}
            </button>
          )}
        </div>
      </form>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300">
            {t.navRepos} ({repos.length})
          </span>
          {repos.length > 0 && (
            <button
              type="button"
              onClick={() => void probeAll(true)}
              disabled={probing}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${probing ? "animate-spin" : ""}`} />
              {t.repoCheckHealth}
            </button>
          )}
        </div>

        {repos.length === 0 ? (
          <p className="text-sm text-slate-500">{t.empty}</p>
        ) : (
          repos.map((repo) => {
            const hasNonEmptyInst = readyInstructionIds.has(repo.id);
            const probe = probes[repo.id];
            const usedBy = usedByByRepo.get(repo.id) ?? [];

            return (
              <div
                key={repo.id}
                className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3.5 flex items-start justify-between gap-4"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-slate-100 font-mono">
                      {repo.id}
                    </span>

                    {/* Health badge */}
                    {repo.local_path.trim() && probe && (
                      probe.is_git_repo ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/60 px-2 py-0.5 text-[10px] text-emerald-300">
                          <CheckCircle2 className="w-2.5 h-2.5" />
                          {t.repoValidGit}
                          {probe.default_branch ? ` · ${probe.default_branch}` : ""}
                        </span>
                      ) : !probe.exists ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-950/60 px-2 py-0.5 text-[10px] text-rose-300">
                          <AlertCircle className="w-2.5 h-2.5" />
                          {t.repoMissingPath}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-950/60 px-2 py-0.5 text-[10px] text-amber-300">
                          <AlertCircle className="w-2.5 h-2.5" />
                          {t.repoNotGit}
                        </span>
                      )
                    )}

                    {probe?.is_git_repo && probe.dirty && (
                      <span className="rounded-full border border-amber-500/30 bg-amber-950/50 px-2 py-0.5 text-[10px] text-amber-300">
                        {t.repoDirty}
                      </span>
                    )}

                    {repo.default_branch && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                        {repo.default_branch}
                      </span>
                    )}

                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded border ${
                        hasNonEmptyInst
                          ? "bg-indigo-950/60 border-indigo-500/30 text-indigo-300"
                          : "bg-slate-800 border-slate-700 text-slate-400"
                      }`}
                    >
                      {hasNonEmptyInst
                        ? t.repoInstructionReady
                        : t.repoInstructionEmpty}
                    </span>
                  </div>

                  <p className="text-xs font-mono text-slate-400 truncate select-text">
                    {repo.local_path || "(instructions only)"}
                  </p>

                  {repo.remote_url ? (
                    <div className="flex items-center gap-1.5 text-xs text-sky-300 min-w-0">
                      <Globe className="w-3 h-3 shrink-0 text-sky-400/80" />
                      {isHttpUrl(repo.remote_url) ? (
                        <button
                          type="button"
                          onClick={() => void handleOpenRemote(repo.remote_url!)}
                          title={t.openRemoteUrl}
                          className="inline-flex items-center gap-1 font-mono text-sky-300 hover:text-sky-200 hover:underline truncate cursor-pointer select-text"
                        >
                          <span className="truncate">{repo.remote_url}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </button>
                      ) : (
                        <span className="font-mono text-slate-400 truncate select-text">
                          {repo.remote_url}
                        </span>
                      )}
                    </div>
                  ) : probe?.remote_url ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handleApplyDetectedRemote(repo, probe.remote_url!)
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-800/70 hover:bg-slate-800 hover:border-sky-500/40 px-2 py-0.5 text-[11px] text-slate-300 hover:text-sky-200 cursor-pointer max-w-full"
                      >
                        <Sparkles className="w-3 h-3 shrink-0 text-sky-400" />
                        <span className="shrink-0">{t.applyDetectedRemote}:</span>
                        <span className="font-mono truncate text-sky-300">
                          {probe.remote_url}
                        </span>
                      </button>
                    </div>
                  ) : null}

                  {repo.description && (
                    <p className="text-xs text-slate-500">{repo.description}</p>
                  )}

                  {usedBy.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap pt-1 text-[11px] text-slate-400">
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
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleStartEdit(repo)}
                    className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
                    title={t.editRepo}
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  {onEditRepoInstruction && (
                    <button
                      type="button"
                      onClick={() => onEditRepoInstruction(repo.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs text-slate-200 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5 text-indigo-400" />
                      {t.editRepoInstruction}
                    </button>
                  )}
                  <button
                    onClick={() => void handleDelete(repo.id)}
                    className="p-1.5 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-950/40 cursor-pointer"
                    title={t.delete}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
