import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileUp,
  FolderGit2,
  FolderInput,
  FolderOpen,
  Layers,
  Layers3,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  Undo2,
  User,
  X,
} from "lucide-react";
import type { DirtyGuardRegistration } from "../App";
import { api, pickDirectory, pickMarkdownFile } from "../api";
import type { I18nDict } from "../i18n";
import type {
  AgentClient,
  CopilotAccountRef,
  CopilotAccountsState,
  InstructionDoc,
  LibrarySnapshot,
  ProjectAgentStatusBadge,
  ProjectProfile,
  SyncApplyResult,
  SyncPlan,
  WorktreeStatus,
} from "../types";
import { AdoptWorkspaceModal } from "./AdoptWorkspaceModal";
import {
  accountRefKey,
  accountRefsEqual,
  formatAccountHostBadge,
} from "./CopilotAccountSwitcher";
import { EffectiveStackModal } from "./EffectiveStackModal";
import { MarkdownEditor } from "./MarkdownEditor";
import { OpenInMenu } from "./OpenInMenu";
import { statusDotClass } from "./WorkspaceView";

interface Props {
  snapshot: LibrarySnapshot;
  t: I18nDict;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  initialSelectedId?: string | null;
  openAdoptTrigger?: number;
  onEditRepoInstruction?: (repoId: string) => void;
  onJumpToSkill?: (skillId: string) => void;
  onOpenWorkspace?: (projectId: string) => void;
  badgesByProject?: Record<string, ProjectAgentStatusBadge>;
  copilotAccounts?: CopilotAccountsState | null;
  onSetProjectAccount?: (
    projectId: string,
    account: CopilotAccountRef | null,
  ) => Promise<void>;
  onRegisterDirtyGuard?: (guard: DirtyGuardRegistration | null) => void;
  onGuardNavigation?: (action: () => void) => void;
}

export function ProjectsView({
  snapshot,
  t,
  onRefresh,
  onNotify,
  initialSelectedId,
  openAdoptTrigger,
  onEditRepoInstruction,
  onOpenWorkspace,
  badgesByProject,
  copilotAccounts,
  onSetProjectAccount,
  onRegisterDirtyGuard,
  onGuardNavigation,
}: Props) {
  const [copiedWorkspacePath, setCopiedWorkspacePath] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId ?? snapshot.projects[0]?.id ?? null,
  );
  const [draft, setDraft] = useState<ProjectProfile | null>(
    snapshot.projects[0] ? structuredClone(snapshot.projects[0]) : null,
  );
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [newWorkspacePath, setNewWorkspacePath] = useState("");

  const [showAdoptModal, setShowAdoptModal] = useState(Boolean(openAdoptTrigger));
  const [showStackModal, setShowStackModal] = useState(false);
  const [skillFilter, setSkillFilter] = useState("");
  const [mcpFilter, setMcpFilter] = useState("");
  const [globalInstFilter, setGlobalInstFilter] = useState("");

  const [projectInstructions, setProjectInstructions] = useState<InstructionDoc[]>([]);
  const [editingProjInst, setEditingProjInst] = useState<{
    id: string;
    content: string;
  } | null>(null);
  const [newProjInstId, setNewProjInstId] = useState("");

  const [worktrees, setWorktrees] = useState<WorktreeStatus[]>([]);
  const [syncPlan, setSyncPlan] = useState<SyncPlan | null>(null);
  const [syncResult, setSyncResult] = useState<SyncApplyResult | null>(null);
  const [provisionWorktrees, setProvisionWorktrees] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialSelectedId) {
      setSelectedId(initialSelectedId);
    }
  }, [initialSelectedId]);

  useEffect(() => {
    if (openAdoptTrigger && openAdoptTrigger > 0) {
      setShowAdoptModal(true);
    }
  }, [openAdoptTrigger]);

  const selectedSource = useMemo(
    () => snapshot.projects.find((p) => p.id === selectedId) ?? null,
    [snapshot.projects, selectedId],
  );

  const lastSelectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedSource) {
      lastSelectedIdRef.current = null;
      if (snapshot.projects.length > 0) {
        setSelectedId(snapshot.projects[0].id);
      } else {
        setDraft(null);
        setProjectInstructions([]);
        setEditingProjInst(null);
        setWorktrees([]);
        setSyncPlan(null);
        setSyncResult(null);
      }
      return;
    }
    const switchedProject = lastSelectedIdRef.current !== selectedSource.id;
    lastSelectedIdRef.current = selectedSource.id;
    setDraft(structuredClone(selectedSource));
    if (switchedProject) {
      setSyncPlan(null);
      setSyncResult(null);
    }

    let cancelled = false;
    if (switchedProject) {
      api
        .listProjectInstructions(selectedSource.id)
        .then((docs) => {
          if (cancelled) return;
          setProjectInstructions(docs);
          setEditingProjInst(
            docs[0] ? { id: docs[0].id, content: docs[0].content } : null,
          );
        })
        .catch((e) => {
          if (!cancelled) onNotify(String(e), true);
        });
    }
    if (selectedSource.workspace_path) {
      api
        .inspectWorktrees(selectedSource.id)
        .then((wts) => {
          if (!cancelled) setWorktrees(wts);
        })
        .catch(() => {
          if (!cancelled) setWorktrees([]);
        });
    } else {
      setWorktrees([]);
    }
    return () => {
      cancelled = true;
    };
  }, [selectedSource, snapshot.projects, onNotify]);

  const catalogRepos = useMemo(
    () => Object.values(snapshot.config.repos).sort((a, b) => a.id.localeCompare(b.id)),
    [snapshot.config.repos],
  );

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    const id = newId.trim();
    if (!id) return;
    const profile: ProjectProfile = {
      id,
      name: newName.trim() || id,
      description: "",
      workspace_path: newWorkspacePath.trim() || null,
      development_branch: null,
      clients: ["github-copilot"],
      skills: [],
      mcps: [],
      global_instructions: [],
      repos: [],
      sync_mode: null,
      copilot_account: null,
    };
    try {
      await api.saveProject(profile);
      setCreating(false);
      setNewId("");
      setNewName("");
      setNewWorkspacePath("");
      await onRefresh();
      setSelectedId(id);
      onNotify(t.saved);
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  async function handleSaveProject(): Promise<boolean> {
    if (!draft) return false;
    const prevAccount = selectedSource?.copilot_account ?? null;
    const nextAccount = draft.copilot_account ?? null;
    const accountChanged =
      (prevAccount === null) !== (nextAccount === null) ||
      (prevAccount !== null &&
        nextAccount !== null &&
        !accountRefsEqual(prevAccount, nextAccount));
    try {
      await api.saveProject(draft);
      if (accountChanged && onSetProjectAccount) {
        await onSetProjectAccount(draft.id, nextAccount);
      } else {
        await onRefresh();
        onNotify(t.saved);
      }
      return true;
    } catch (err) {
      onNotify(String(err), true);
      return false;
    }
  }

  async function handleDeleteProject() {
    if (!draft) return;
    try {
      await api.deleteProject(draft.id);
      setSelectedId(null);
      setDraft(null);
      await onRefresh();
    } catch (err) {
      onNotify(String(err), true);
    }
  }

  function toggleClient(client: AgentClient) {
    if (!draft) return;
    const exists = draft.clients.includes(client);
    const next = exists
      ? draft.clients.filter((c) => c !== client)
      : [...draft.clients, client];
    setDraft({ ...draft, clients: next });
  }

  function toggleSkill(skillId: string) {
    if (!draft) return;
    const exists = draft.skills.includes(skillId);
    const next = exists
      ? draft.skills.filter((s) => s !== skillId)
      : [...draft.skills, skillId].sort();
    setDraft({ ...draft, skills: next });
  }

  function toggleMcp(mcpId: string) {
    if (!draft) return;
    const current = draft.mcps ?? [];
    const exists = current.includes(mcpId);
    const next = exists
      ? current.filter((m) => m !== mcpId)
      : [...current, mcpId].sort();
    setDraft({ ...draft, mcps: next });
  }

  function toggleGlobalInst(instId: string) {
    if (!draft) return;
    const exists = draft.global_instructions.includes(instId);
    const next = exists
      ? draft.global_instructions.filter((i) => i !== instId)
      : [...draft.global_instructions, instId].sort();
    setDraft({ ...draft, global_instructions: next });
  }

  function toggleBoundRepo(repoId: string) {
    if (!draft) return;
    const exists = draft.repos.some((r) => r.repo_id === repoId);
    const next = exists
      ? draft.repos.filter((r) => r.repo_id !== repoId)
      : [
          ...draft.repos,
          { repo_id: repoId, local_path_override: null, instructions_only: false },
        ];
    setDraft({ ...draft, repos: next });
  }

  function toggleRepoInstructionsOnly(repoId: string) {
    if (!draft) return;
    setDraft({
      ...draft,
      repos: draft.repos.map((r) =>
        r.repo_id === repoId ? { ...r, instructions_only: !r.instructions_only } : r,
      ),
    });
  }

  async function handleAddProjectInst() {
    if (!draft || !newProjInstId.trim()) return;
    const instId = newProjInstId.trim();
    const content = `# ${instId}\n\n`;
    try {
      await api.saveProjectInstruction(draft.id, instId, content);
      setNewProjInstId("");
      const docs = await api.listProjectInstructions(draft.id);
      setProjectInstructions(docs);
      setEditingProjInst({ id: instId, content });
      onNotify(t.saved);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleSaveProjectInst(): Promise<boolean> {
    if (!draft || !editingProjInst) return true;
    try {
      await api.saveProjectInstruction(
        draft.id,
        editingProjInst.id,
        editingProjInst.content,
      );
      const docs = await api.listProjectInstructions(draft.id);
      setProjectInstructions(docs);
      onNotify(t.saved);
      return true;
    } catch (e) {
      onNotify(String(e), true);
      return false;
    }
  }

  const isProfileDirty = useMemo(() => {
    if (!draft || !selectedSource) return false;
    return JSON.stringify(draft) !== JSON.stringify(selectedSource);
  }, [draft, selectedSource]);

  const isProjInstDirty = useMemo(() => {
    if (!editingProjInst) return false;
    const orig = projectInstructions.find((d) => d.id === editingProjInst.id);
    return orig ? editingProjInst.content !== orig.content : false;
  }, [editingProjInst, projectInstructions]);

  const dirtyHandlersRef = useRef<DirtyGuardRegistration>({
    isDirty: () => false,
    save: async () => true,
  });
  dirtyHandlersRef.current = {
    isDirty: () => isProfileDirty || isProjInstDirty,
    save: async () => {
      if (isProfileDirty) {
        const ok = await handleSaveProject();
        if (!ok) return false;
      }
      if (isProjInstDirty) {
        const ok = await handleSaveProjectInst();
        if (!ok) return false;
      }
      return true;
    },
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

  async function handleDeleteProjectInst(instId: string) {
    if (!draft) return;
    try {
      await api.deleteProjectInstruction(draft.id, instId);
      const docs = await api.listProjectInstructions(draft.id);
      setProjectInstructions(docs);
      setEditingProjInst(
        docs[0] ? { id: docs[0].id, content: docs[0].content } : null,
      );
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleImportProjectInstFile() {
    if (!draft) return;
    const file = await pickMarkdownFile(t.importMarkdownFile);
    if (!file) return;
    const fileName = file.split(/[\\/]/).pop() ?? "instruction.md";
    const stem = fileName
      .replace(/\.instructions\.md$/i, "")
      .replace(/\.md$/i, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "instruction";
    try {
      const report = await api.importInstructionsSelection(
        "project",
        draft.id,
        [{ source_path: file, id: stem }],
        true,
      );
      const docs = await api.listProjectInstructions(draft.id);
      setProjectInstructions(docs);
      const importedDoc = docs.find((d) => d.id === stem) ?? docs[0] ?? null;
      if (importedDoc) {
        setEditingProjInst({ id: importedDoc.id, content: importedDoc.content });
      }
      if (report.failed.length > 0) {
        onNotify(report.failed.join("; "), true);
      } else {
        onNotify(`${t.importDone}: ${stem}.md`);
      }
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleOpenStackPreview() {
    if (!draft) return;
    const dirty =
      !selectedSource || JSON.stringify(draft) !== JSON.stringify(selectedSource);
    if (dirty) {
      const ok = await handleSaveProject();
      if (!ok) return;
    }
    setShowStackModal(true);
  }

  async function handleApplySync() {
    if (!draft) return;
    setBusy(true);
    try {
      const ok = await handleSaveProject();
      if (!ok) return;
      const res = await api.applyProjectSync(
        draft.id,
        draft.workspace_path ?? null,
        provisionWorktrees,
      );
      setSyncResult(res);
      setSyncPlan(res.plan);
      const wts = await api.inspectWorktrees(draft.id, draft.workspace_path ?? null);
      setWorktrees(wts);
      onNotify(t.syncSuccess);
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveSync() {
    if (!draft || !draft.workspace_path) {
      onNotify("Target workspace directory is not set.", true);
      return;
    }
    setBusy(true);
    try {
      const plan = await api.removeProjectSync(draft.workspace_path);
      setSyncPlan(plan);
      setSyncResult(null);
      onNotify(t.removeSuccess);
    } catch (e) {
      onNotify(String(e), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectWorktrees() {
    if (!draft) return;
    try {
      const ok = await handleSaveProject();
      if (!ok) return;
      const wts = await api.inspectWorktrees(draft.id, draft.workspace_path ?? null);
      setWorktrees(wts);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  function worktreeBadge(state: WorktreeStatus["state"]) {
    switch (state) {
      case "ready":
        return "bg-emerald-500/15 text-emerald-300";
      case "missing":
        return "bg-amber-500/15 text-amber-300";
      case "conflict":
      case "source-missing":
        return "bg-rose-500/15 text-rose-300";
      default:
        return "bg-slate-800 text-slate-400";
    }
  }

  const planSummary = useMemo(() => {
    if (!syncPlan) return null;
    const conflicts = syncPlan.changes.filter((c) => c.kind === "conflict");
    const creates = syncPlan.changes.filter((c) => c.kind === "create");
    const updates = syncPlan.changes.filter((c) => c.kind === "update");
    const removes = syncPlan.changes.filter((c) => c.kind === "remove");
    const unchanged = syncPlan.changes.filter((c) => c.kind === "unchanged");
    return { conflicts, creates, updates, removes, unchanged };
  }, [syncPlan]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* Project List Sidebar */}
      <div className="w-72 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/50">
        <div className="p-3 border-b border-slate-800 space-y-2">
          <div className="grid grid-cols-1 gap-1.5">
            <button
              onClick={() => setCreating((v) => !v)}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.newProject}
            </button>
            <button
              onClick={() => setShowAdoptModal(true)}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-950/40 hover:bg-indigo-900/50 px-3 py-1.5 text-xs font-medium text-indigo-200 cursor-pointer"
            >
              <FolderInput className="w-3.5 h-3.5" />
              {t.openExistingWorkspace}
            </button>
          </div>

          {creating && (
            <form onSubmit={handleCreateProject} className="space-y-2 pt-1">
              <input
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder={t.projectId}
                required
                className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
              />
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t.projectName}
                className="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
              />
              <div className="flex gap-1">
                <input
                  value={newWorkspacePath}
                  onChange={(e) => setNewWorkspacePath(e.target.value)}
                  placeholder={t.workspacePath}
                  className="flex-1 rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs font-mono text-slate-100"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const dir = await pickDirectory(t.workspacePath);
                    if (dir) setNewWorkspacePath(dir);
                  }}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 cursor-pointer"
                >
                  ...
                </button>
              </div>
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
          {snapshot.projects.length === 0 ? (
            <p className="text-xs text-slate-500 p-3">{t.empty}</p>
          ) : (
            snapshot.projects.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  if (selectedId === p.id) return;
                  runGuarded(() => setSelectedId(p.id));
                }}
                className={`w-full text-left rounded-md px-3 py-2.5 transition cursor-pointer ${
                  selectedId === p.id
                    ? "bg-indigo-600/20 border border-indigo-500/40 text-indigo-100"
                    : "hover:bg-slate-800/70 border border-transparent text-slate-300"
                }`}
              >
                <div className="text-sm font-medium truncate">{p.name}</div>
                <div className="text-[11px] font-mono text-slate-500 truncate">
                  {p.workspace_path || "(no target workspace)"}
                </div>
                <div className="flex gap-1.5 mt-1.5 flex-wrap">
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    {p.skills.length} skills
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    {p.repos.length} repos
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Project Workspace Detail */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {!draft ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-500 gap-2">
            <Layers className="w-8 h-8 opacity-40" />
            <p className="text-sm">{t.noProjectSelected}</p>
          </div>
        ) : (
          <>
            {/* Top Action Bar */}
            <div className="px-6 py-3 border-b border-slate-800 bg-slate-900/40 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  {draft.name}{" "}
                  <span className="text-xs font-mono text-slate-500">
                    ({draft.id})
                  </span>
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onOpenWorkspace && (
                  <button
                    onClick={() => onOpenWorkspace(draft.id)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white shadow-xs cursor-pointer"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    {t.openAgentWorkspace}
                    {badgesByProject?.[draft.id] &&
                      badgesByProject[draft.id].status !== "stopped" && (
                        <span
                          className={`ml-0.5 h-2 w-2 rounded-full ${statusDotClass(badgesByProject[draft.id].status)}`}
                        />
                      )}
                  </button>
                )}
                <button
                  onClick={handleSaveProject}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium text-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {t.save}
                </button>
                <button
                  onClick={handleOpenStackPreview}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-950/40 hover:bg-sky-900/50 px-3 py-1.5 text-xs font-medium text-sky-200 cursor-pointer disabled:opacity-50"
                >
                  <Layers3 className="w-3.5 h-3.5" />
                  {t.previewEffectiveStack}
                </button>
                <button
                  onClick={handleApplySync}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  {t.applySync}
                </button>
                <button
                  onClick={handleRemoveSync}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-950/40 hover:bg-amber-900/50 px-3 py-1.5 text-xs text-amber-200 cursor-pointer disabled:opacity-50"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  {t.removeSync}
                </button>
                <button
                  onClick={handleDeleteProject}
                  disabled={busy}
                  className="p-1.5 rounded border border-rose-500/30 text-rose-300 hover:bg-rose-950/50 cursor-pointer"
                  title={t.delete}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Sync Plan / Result Banner */}
              {syncPlan && planSummary && (
                <div
                  className={`rounded-xl border p-4 space-y-2 text-xs ${
                    planSummary.conflicts.length > 0
                      ? "border-rose-500/40 bg-rose-950/30"
                      : syncResult
                        ? "border-emerald-500/40 bg-emerald-950/20"
                        : "border-indigo-500/40 bg-indigo-950/20"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-slate-100">
                      {t.syncPlanTitle} ({syncPlan.resolved_mode})
                    </span>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-slate-400 truncate">
                        {syncPlan.workspace_path}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSyncPlan(null);
                          setSyncResult(null);
                        }}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                        aria-label={t.cancel}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {planSummary.conflicts.length > 0 ? (
                    <div className="space-y-1 text-rose-200">
                      <div className="flex items-center gap-1.5 font-medium">
                        <AlertTriangle className="w-4 h-4" />
                        {t.conflictsBlocked} ({planSummary.conflicts.length})
                      </div>
                      {planSummary.conflicts.map((c) => (
                        <div key={c.relative_path} className="font-mono pl-5">
                          {c.relative_path} — {c.detail}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-emerald-300">
                      <CheckCircle2 className="w-4 h-4" />
                      {syncResult ? t.syncSuccess : "0 conflicts"}
                    </div>
                  )}
                  <div className="flex gap-4 text-slate-300 pt-1">
                    <span>+ Create: {planSummary.creates.length}</span>
                    <span>~ Update: {planSummary.updates.length}</span>
                    <span>- Remove: {planSummary.removes.length}</span>
                    <span>= Unchanged: {planSummary.unchanged.length}</span>
                  </div>
                  {(planSummary.creates.length > 0 ||
                    planSummary.updates.length > 0 ||
                    planSummary.removes.length > 0) && (
                    <div className="max-h-36 overflow-y-auto font-mono text-[11px] bg-slate-950/70 rounded p-2 space-y-0.5">
                      {planSummary.creates.map((c) => (
                        <div key={`c-${c.relative_path}`} className="text-emerald-300">
                          + {c.relative_path}
                        </div>
                      ))}
                      {planSummary.updates.map((c) => (
                        <div key={`u-${c.relative_path}`} className="text-amber-300">
                          ~ {c.relative_path}
                        </div>
                      ))}
                      {planSummary.removes.map((c) => (
                        <div key={`r-${c.relative_path}`} className="text-rose-300">
                          - {c.relative_path}
                        </div>
                      ))}
                    </div>
                  )}
                  {syncPlan.warnings.length > 0 && (
                    <div className="text-amber-300 space-y-0.5 pt-1">
                      {syncPlan.warnings.map((w, i) => (
                        <div key={i}>! {w}</div>
                      ))}
                    </div>
                  )}
                  {syncResult && syncResult.worktrees.length > 0 && (
                    <div className="text-slate-300 pt-1 border-t border-slate-800 space-y-0.5">
                      {syncResult.worktrees.map((w) => (
                        <div key={w.repo_id} className="font-mono text-[11px]">
                          [{w.action}] {w.repo_id}: {w.detail}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Basic Workspace Settings */}
              <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      {t.projectName}
                    </label>
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      {t.devBranch}
                    </label>
                    <input
                      value={draft.development_branch ?? ""}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          development_branch: e.target.value.trim() || null,
                        })
                      }
                      placeholder={t.devBranchHint}
                      className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm font-mono text-slate-100"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs text-slate-400 mb-1">
                      {t.workspacePath}
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={draft.workspace_path ?? ""}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            workspace_path: e.target.value.trim() || null,
                          })
                        }
                        placeholder="/path/to/project/workspace"
                        className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm font-mono text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const dir = await pickDirectory(t.workspacePath);
                          if (dir) setDraft({ ...draft, workspace_path: dir });
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        {t.browse}
                      </button>
                      {draft.workspace_path && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              api
                                .openInFileManager(draft.workspace_path!)
                                .catch((e) => onNotify(String(e), true))
                            }
                            title={t.quickOpenFolder}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            <span className="hidden xl:inline">
                              {t.quickOpenFolder}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              api
                                .openInTerminal(draft.workspace_path!)
                                .catch((e) => onNotify(String(e), true))
                            }
                            title={t.quickOpenTerminal}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
                          >
                            <Terminal className="w-3.5 h-3.5" />
                            <span className="hidden xl:inline">
                              {t.quickOpenTerminal}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard
                                .writeText(draft.workspace_path!)
                                .then(() => {
                                  setCopiedWorkspacePath(true);
                                  window.setTimeout(
                                    () => setCopiedWorkspacePath(false),
                                    1500,
                                  );
                                })
                                .catch((e) => onNotify(String(e), true));
                            }}
                            title={t.quickCopyPath}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
                          >
                            {copiedWorkspacePath ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <OpenInMenu
                            path={draft.workspace_path}
                            t={t}
                            onError={(e) => onNotify(e, true)}
                            onCopied={() => onNotify(t.copiedPath)}
                          />
                        </>
                      )}
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs text-slate-400 mb-1">
                      {t.description}
                    </label>
                    <input
                      value={draft.description}
                      onChange={(e) =>
                        setDraft({ ...draft, description: e.target.value })
                      }
                      className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-slate-100"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-6 pt-2 border-t border-slate-800">
                  <div>
                    <span className="block text-xs text-slate-400 mb-1.5">
                      {t.clients}
                    </span>
                    <div className="flex gap-3">
                      {(["github-copilot", "codex"] as AgentClient[]).map((c) => (
                        <label
                          key={c}
                          className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={draft.clients.includes(c)}
                            onChange={() => toggleClient(c)}
                          />
                          {c}
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span className="block text-xs text-slate-400 mb-1.5">
                      {t.syncMode}
                    </span>
                    <select
                      value={draft.sync_mode ?? "default"}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          sync_mode:
                            e.target.value === "default"
                              ? null
                              : (e.target.value as ProjectProfile["sync_mode"]),
                        })
                      }
                      className="rounded bg-slate-950 border border-slate-700 px-2.5 py-1 text-xs text-slate-100"
                    >
                      <option value="default">
                        {t.syncModeInherit} ({snapshot.config.default_sync_mode})
                      </option>
                      <option value="auto">{t.syncModeAuto}</option>
                      <option value="symlink">{t.syncModeSymlink}</option>
                      <option value="copy">{t.syncModeCopy}</option>
                    </select>
                  </div>

                  <div>
                    <span className="flex items-center gap-1 text-xs text-slate-400 mb-1.5">
                      <User className="w-3.5 h-3.5 text-indigo-400" />
                      {t.copilotAccountProjectLabel}
                    </span>
                    <select
                      value={
                        draft.copilot_account
                          ? accountRefKey(draft.copilot_account)
                          : "__global__"
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "__global__") {
                          setDraft({ ...draft, copilot_account: null });
                          return;
                        }
                        const picked = copilotAccounts?.accounts.find(
                          (a) => accountRefKey(a) === val,
                        );
                        if (picked) {
                          setDraft({
                            ...draft,
                            copilot_account: {
                              login: picked.login,
                              host: picked.host,
                            },
                          });
                        }
                      }}
                      title={t.copilotAccountProjectHint}
                      className="rounded bg-slate-950 border border-slate-700 px-2.5 py-1 text-xs font-mono text-slate-100 max-w-[260px]"
                    >
                      <option value="__global__">
                        {t.copilotAccountProjectFollowsGlobalShort}
                        {copilotAccounts?.active
                          ? ` (@${copilotAccounts.active.login})`
                          : ""}
                      </option>
                      {(copilotAccounts?.accounts ?? []).map((acc) => {
                        const hostBadge = formatAccountHostBadge(acc.host);
                        return (
                          <option
                            key={accountRefKey(acc)}
                            value={accountRefKey(acc)}
                          >
                            @{acc.login}
                            {hostBadge ? ` (${hostBadge})` : ""}
                          </option>
                        );
                      })}
                      {draft.copilot_account &&
                        !(copilotAccounts?.accounts ?? []).some(
                          (a) =>
                            accountRefKey(a) ===
                            accountRefKey(draft.copilot_account!),
                        ) && (
                          <option value={accountRefKey(draft.copilot_account)}>
                            @{draft.copilot_account.login}{" "}
                            {t.copilotAccountMissingSuffix}
                          </option>
                        )}
                    </select>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 mt-4 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={provisionWorktrees}
                      onChange={(e) => setProvisionWorktrees(e.target.checked)}
                    />
                    {t.provisionWorktrees}
                  </label>
                </div>
              </section>

              {/* Skills Selection */}
              <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-100">
                    {t.selectedSkills} ({draft.skills.length}/{snapshot.skills.length})
                  </h3>
                  {snapshot.skills.length > 0 && (
                    <div className="relative w-52">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        value={skillFilter}
                        onChange={(e) => setSkillFilter(e.target.value)}
                        placeholder={t.searchSkillsPlaceholder}
                        className="w-full rounded-md bg-slate-950 border border-slate-800 pl-7 pr-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  )}
                </div>
                {snapshot.skills.length === 0 ? (
                  <p className="text-xs text-slate-500">{t.empty}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {snapshot.skills
                      .filter((s) => {
                        const q = skillFilter.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          s.id.toLowerCase().includes(q) ||
                          s.name.toLowerCase().includes(q) ||
                          s.description.toLowerCase().includes(q)
                        );
                      })
                      .map((s) => {
                        const active = draft.skills.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => toggleSkill(s.id)}
                            title={s.description}
                            className={`rounded-full px-3 py-1 text-xs font-medium border transition cursor-pointer ${
                              active
                                ? "bg-indigo-600/25 border-indigo-500 text-indigo-200"
                                : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600"
                            }`}
                          >
                            {s.id}
                          </button>
                        );
                      })}
                  </div>
                )}
              </section>

              {/* MCP Packages Selection */}
              <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                      <Plug className="w-4 h-4 text-indigo-400" />
                      {t.selectedMcps} ({(draft.mcps ?? []).length}/
                      {(snapshot.mcps ?? []).length})
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {t.mcpSyncSafeNote}
                    </p>
                  </div>
                  {(snapshot.mcps ?? []).length > 0 && (
                    <div className="relative w-52">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        value={mcpFilter}
                        onChange={(e) => setMcpFilter(e.target.value)}
                        placeholder={t.searchMcpsPlaceholder}
                        className="w-full rounded-md bg-slate-950 border border-slate-800 pl-7 pr-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  )}
                </div>
                {(snapshot.mcps ?? []).length === 0 ? (
                  <p className="text-xs text-slate-500">{t.empty}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {(snapshot.mcps ?? [])
                      .filter((m) => {
                        const q = mcpFilter.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          m.id.toLowerCase().includes(q) ||
                          m.description.toLowerCase().includes(q) ||
                          Object.keys(m.servers ?? {}).some((k) =>
                            k.toLowerCase().includes(q),
                          )
                        );
                      })
                      .map((m) => {
                        const active = (draft.mcps ?? []).includes(m.id);
                        const srvNames = Object.keys(m.servers ?? {});
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => toggleMcp(m.id)}
                            title={
                              m.description ||
                              `Servers: ${srvNames.join(", ") || "none"}`
                            }
                            className={`rounded-full px-3 py-1 text-xs font-medium border transition cursor-pointer inline-flex items-center gap-1.5 ${
                              active
                                ? "bg-indigo-600/25 border-indigo-500 text-indigo-200"
                                : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600"
                            }`}
                          >
                            <span className="font-mono">{m.id}</span>
                            <span className="text-[10px] opacity-75">
                              ({srvNames.length})
                            </span>
                          </button>
                        );
                      })}
                  </div>
                )}
              </section>

              {/* Bound Repositories & Worktrees */}
              <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <FolderGit2 className="w-4 h-4 text-indigo-400" />
                    {t.boundRepos} ({draft.repos.length})
                  </h3>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleInspectWorktrees}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      {t.inspectWorktrees}
                    </button>
                  </div>
                </div>

                {catalogRepos.length === 0 ? (
                  <p className="text-xs text-slate-500">{t.empty}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {catalogRepos.map((repo) => {
                      const binding = draft.repos.find((r) => r.repo_id === repo.id);
                      const active = Boolean(binding);
                      const remoteUrl = repo.remote_url?.trim();
                      const canOpenRemote = Boolean(
                        remoteUrl &&
                          (remoteUrl.toLowerCase().startsWith("https://") ||
                            remoteUrl.toLowerCase().startsWith("http://")),
                      );
                      return (
                        <div key={repo.id} className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => toggleBoundRepo(repo.id)}
                            title={remoteUrl || repo.local_path || undefined}
                            className={`rounded-md px-3 py-1.5 text-xs font-medium border transition cursor-pointer ${
                              active
                                ? "bg-emerald-600/20 border-emerald-500/60 text-emerald-200"
                                : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600"
                            }`}
                          >
                            {repo.id}
                          </button>
                          {binding && (
                            <button
                              type="button"
                              onClick={() => toggleRepoInstructionsOnly(repo.id)}
                              title={t.instructionsOnly}
                              className={`rounded px-1.5 py-1 text-[10px] border cursor-pointer ${
                                binding.instructions_only
                                  ? "border-amber-500/50 bg-amber-950/50 text-amber-200"
                                  : "border-slate-800 bg-slate-950 text-slate-500"
                              }`}
                            >
                              {binding.instructions_only ? "inst-only" : "worktree"}
                            </button>
                          )}
                          {binding && canOpenRemote && remoteUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                void api
                                  .openExternalUrl(remoteUrl)
                                  .catch((err) => onNotify(String(err), true))
                              }
                              title={`${t.openRemoteUrl}: ${remoteUrl}`}
                              className="rounded p-1 border border-slate-800 bg-slate-950 text-sky-400 hover:text-sky-300 hover:border-sky-500/50 cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {worktrees.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-800">
                    {worktrees.map((wt) => (
                      <div
                        key={wt.repo_id}
                        className="flex items-center justify-between gap-3 rounded-lg bg-slate-950/70 border border-slate-800 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-200">
                            {wt.repo_id}
                          </span>
                          {wt.branch && (
                            <span className="ml-2 font-mono text-indigo-300">
                              [{wt.branch}
                              {wt.head_short ? ` @ ${wt.head_short}` : ""}
                              {wt.dirty ? " *" : ""}]
                            </span>
                          )}
                          <p className="font-mono text-[11px] text-slate-500 truncate">
                            {wt.worktree_path}
                          </p>
                          <p className="text-[11px] text-slate-400">{wt.message}</p>
                        </div>
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded font-mono text-[11px] ${worktreeBadge(wt.state)}`}
                        >
                          {wt.state}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 3-Layer Instructions Panel */}
              <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-5">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {t.layeredInstructions}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {t.layerRepoHint}
                  </p>
                </div>

                {/* Layer 1: Global */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-sky-300">
                      {t.layerGlobal}
                    </div>
                    {snapshot.global_instructions.length > 0 && (
                      <div className="relative w-48">
                        <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
                        <input
                          value={globalInstFilter}
                          onChange={(e) => setGlobalInstFilter(e.target.value)}
                          placeholder={t.searchInstructionsPlaceholder}
                          className="w-full rounded bg-slate-950 border border-slate-800 pl-6 pr-2 py-0.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    )}
                  </div>
                  {snapshot.global_instructions.length === 0 ? (
                    <p className="text-xs text-slate-500">{t.empty}</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {snapshot.global_instructions
                        .filter((doc) => {
                          const q = globalInstFilter.trim().toLowerCase();
                          return !q || doc.id.toLowerCase().includes(q);
                        })
                        .map((doc) => {
                          const active = draft.global_instructions.includes(doc.id);
                          return (
                            <button
                              key={doc.id}
                              type="button"
                              onClick={() => toggleGlobalInst(doc.id)}
                              className={`rounded-md px-2.5 py-1 text-xs border cursor-pointer ${
                                active
                                  ? "bg-sky-500/20 border-sky-400/60 text-sky-200"
                                  : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600"
                              }`}
                            >
                              {doc.id}
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                {/* Layer 2: Repo (auto-mapped) */}
                <div className="space-y-2 pt-3 border-t border-slate-800">
                  <div className="text-xs font-semibold text-emerald-300">
                    {t.layerRepo}
                  </div>
                  {draft.repos.length === 0 ? (
                    <p className="text-xs text-slate-500">{t.empty}</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {draft.repos.map((binding) => {
                        const doc = snapshot.repo_instructions.find(
                          (d) => d.id === binding.repo_id,
                        );
                        const hasContent = Boolean(doc && doc.content.trim());
                        return (
                          <button
                            key={binding.repo_id}
                            type="button"
                            onClick={() => onEditRepoInstruction?.(binding.repo_id)}
                            title={t.editRepoInstruction}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs border transition cursor-pointer ${
                              hasContent
                                ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-200 hover:bg-emerald-500/25"
                                : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-600"
                            }`}
                          >
                            <span>
                              {binding.repo_id}
                              {hasContent ? "" : " (empty)"}
                            </span>
                            <Pencil className="w-3 h-3 opacity-75" />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Layer 3: Project-local */}
                <div className="space-y-3 pt-3 border-t border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-300">
                      {t.layerProject}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <input
                        value={newProjInstId}
                        onChange={(e) => setNewProjInstId(e.target.value)}
                        placeholder={t.instructionIdPlaceholder}
                        className="rounded bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                        onKeyDown={(e) =>
                          e.key === "Enter" && handleAddProjectInst()
                        }
                      />
                      <button
                        type="button"
                        onClick={handleAddProjectInst}
                        className="inline-flex items-center gap-1 rounded bg-amber-600 hover:bg-amber-500 px-2.5 py-1 text-xs text-white cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        {t.addProjectInstruction}
                      </button>
                      <button
                        type="button"
                        onClick={handleImportProjectInstFile}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                      >
                        <FileUp className="w-3 h-3" />
                        {t.importMarkdownFile}
                      </button>
                    </div>
                  </div>

                  {projectInstructions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {projectInstructions.map((doc) => (
                        <div
                          key={doc.id}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs ${
                            editingProjInst?.id === doc.id
                              ? "bg-amber-500/20 border-amber-400/60 text-amber-100"
                              : "bg-slate-950 border-slate-800 text-slate-300"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (editingProjInst?.id === doc.id) return;
                              const switchInst = () =>
                                setEditingProjInst({
                                  id: doc.id,
                                  content: doc.content,
                                });
                              if (isProjInstDirty) {
                                runGuarded(switchInst);
                              } else {
                                switchInst();
                              }
                            }}
                            className="cursor-pointer"
                          >
                            {doc.id}.md
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteProjectInst(doc.id)}
                            className="text-slate-500 hover:text-rose-300 cursor-pointer"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {editingProjInst && (
                    <div className="h-[340px] flex flex-col">
                      <MarkdownEditor
                        value={editingProjInst.content}
                        onChange={(val) =>
                          setEditingProjInst({
                            ...editingProjInst,
                            content: val,
                          })
                        }
                        onSave={handleSaveProjectInst}
                        dirty={
                          editingProjInst.content !==
                          (projectInstructions.find(
                            (d) => d.id === editingProjInst.id,
                          )?.content ?? "")
                        }
                        defaultMode="edit"
                        t={t}
                      />
                    </div>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </div>

      <AdoptWorkspaceModal
        open={showAdoptModal}
        onClose={() => setShowAdoptModal(false)}
        t={t}
        onAdopted={async (projectId, report) => {
          setShowAdoptModal(false);
          await onRefresh();
          setSelectedId(projectId);
          const totalInst =
            report.imported_global_instructions.length +
            report.imported_repo_instructions.length +
            report.imported_project_instructions.length;
          const syncCount = report.sync_result
            ? report.sync_result.plan.changes.filter(
                (c) => c.kind !== "unchanged" && c.kind !== "conflict",
              ).length
            : 0;
          const syncNote = report.sync_result
            ? ` · sync ${syncCount} changes`
            : "";
          onNotify(
            `${t.adoptSuccess}: ${projectId} (${report.imported_skills.length} skills, ${totalInst} instructions, ${report.registered_repos.length} repos${syncNote})`,
          );
        }}
        onNotify={onNotify}
      />

      <EffectiveStackModal
        projectId={showStackModal && draft ? draft.id : null}
        onClose={() => setShowStackModal(false)}
        t={t}
        onNotify={onNotify}
      />
    </div>
  );
}
