import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Import,
  Search,
} from "lucide-react";
import { api, pickDirectory } from "../api";
import type { I18nDict } from "../i18n";
import type {
  AiConfigImportOptions,
  AiConfigImportReport,
  AiConfigScanResult,
} from "../types";

interface Props {
  t: I18nDict;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function ImportView({ t, onRefresh, onNotify }: Props) {
  const [sourceDir, setSourceDir] = useState("");
  const [scan, setScan] = useState<AiConfigScanResult | null>(null);
  const [report, setReport] = useState<AiConfigImportReport | null>(null);
  const [options, setOptions] = useState<AiConfigImportOptions>({
    import_skills: true,
    import_mcps: true,
    import_global_instructions: true,
    import_repo_instructions: true,
    import_project_instructions: true,
    import_repos: true,
    import_projects: false,
    overwrite: false,
  });

  async function handleBrowse() {
    try {
      const dir = await pickDirectory(t.importTitle);
      if (dir) {
        setSourceDir(dir);
        const result = await api.scanAiConfigDir(dir);
        setScan(result);
        setReport(null);
      }
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleScan() {
    if (!sourceDir.trim()) return;
    try {
      const result = await api.scanAiConfigDir(sourceDir.trim());
      setScan(result);
      setReport(null);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  async function handleImport() {
    if (!sourceDir.trim()) return;
    try {
      const res = await api.importAiConfigDir(sourceDir.trim(), options);
      setReport(res);
      await onRefresh();
      // Re-scan so matched/already_exists preview stays up to date after import.
      const refreshedScan = await api.scanAiConfigDir(sourceDir.trim());
      setScan(refreshedScan);
      onNotify(t.importDone);
    } catch (e) {
      onNotify(String(e), true);
    }
  }

  const projectInstItems = scan?.project_instructions ?? [];
  const matchedProjectInstCount = projectInstItems.filter(
    (item) => Boolean(item.matched_project_id),
  ).length;
  const unmatchedProjectInstCount =
    projectInstItems.length - matchedProjectInstCount;

  return (
    <div className="h-full overflow-y-auto p-6 max-w-4xl space-y-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">{t.importTitle}</h2>
          <p className="text-xs text-slate-400 mt-1">{t.importSubtitle}</p>
        </div>

        <div className="flex gap-2">
          <input
            value={sourceDir}
            onChange={(e) => setSourceDir(e.target.value)}
            placeholder="/path/to/ai-config"
            className="flex-1 rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm font-mono text-slate-100 select-text"
          />
          <button
            onClick={handleBrowse}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            {t.browse}
          </button>
          <button
            onClick={handleScan}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            {t.scanDir}
          </button>
        </div>
      </div>

      {scan && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            {(
              [
                ["import_skills", t.importSkills, String(scan.skills.length)],
                ["import_mcps", t.importMcps, String((scan.mcps ?? []).length)],
                [
                  "import_global_instructions",
                  t.importGlobalInst,
                  String(scan.global_instructions.length),
                ],
                [
                  "import_repo_instructions",
                  t.importRepoInst,
                  String(scan.repo_instructions.length),
                ],
                [
                  "import_project_instructions",
                  t.importProjectInst,
                  projectInstItems.length > 0
                    ? `${matchedProjectInstCount}/${projectInstItems.length}`
                    : "0",
                ],
                ["import_repos", t.importRepos, String(scan.repos.length)],
                ["import_projects", t.importProjects, String(scan.projects.length)],
              ] as const
            ).map(([key, label, countText]) => (
              <label
                key={key}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 cursor-pointer"
              >
                <span className="flex items-center gap-2 text-slate-200">
                  <input
                    type="checkbox"
                    checked={options[key]}
                    onChange={(e) =>
                      setOptions((prev) => ({ ...prev, [key]: e.target.checked }))
                    }
                  />
                  {label}
                </span>
                <span className="text-xs font-mono text-indigo-300">{countText}</span>
              </label>
            ))}
          </div>

          {projectInstItems.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-200">
                  {t.importProjectInst}
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono">
                  <span className="text-emerald-300">
                    {matchedProjectInstCount} {t.matchedCountLabel}
                  </span>
                  {unmatchedProjectInstCount > 0 && (
                    <span className="text-amber-300">
                      {unmatchedProjectInstCount} {t.unmatchedCountLabel}
                    </span>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-slate-400 leading-snug">
                {t.projectInstMatchHint}
              </p>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80 rounded-md border border-slate-800/80 bg-slate-900/50">
                {projectInstItems.map((item) => {
                  const matched = Boolean(item.matched_project_id);
                  return (
                    <div
                      key={item.source_path}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-slate-300">
                          projects/{item.source_project_folder}
                        </span>
                        <span className="text-slate-600">/</span>
                        <span className="font-mono font-medium text-slate-100">
                          {item.instruction_id}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {matched ? (
                          <>
                            <span className="rounded bg-emerald-950 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                              →{" "}
                              {item.matched_workspace_folder ||
                                item.matched_project_id}
                              {item.matched_workspace_folder &&
                              item.matched_workspace_folder !==
                                item.matched_project_id
                                ? ` (${item.matched_project_id})`
                                : ""}
                            </span>
                            {item.already_exists && (
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                {t.inLibrary}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-950/70 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300">
                            <AlertTriangle className="w-3 h-3" />
                            {t.unmatchedWillSkip}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-slate-800">
            <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={options.overwrite}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, overwrite: e.target.checked }))
                }
              />
              {t.overwriteExisting}
            </label>
            <button
              onClick={handleImport}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
            >
              <Import className="w-3.5 h-3.5" />
              {t.runImport}
            </button>
          </div>
        </div>
      )}

      {report && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-5 space-y-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-300 font-semibold text-sm">
            <CheckCircle2 className="w-4 h-4" />
            {t.importDone}
          </div>
          <p className="text-slate-300">
            Skills: +{report.skills_imported.length} (skipped{" "}
            {report.skills_skipped.length})
          </p>
          <p className="text-slate-300">
            MCP Packages: +{(report.mcps_imported ?? []).length} (skipped{" "}
            {(report.mcps_skipped ?? []).length})
          </p>
          <p className="text-slate-300">
            Global Instructions: +{report.global_instructions_imported.length} (skipped{" "}
            {report.global_instructions_skipped.length})
          </p>
          <p className="text-slate-300">
            Repo Instructions: +{report.repo_instructions_imported.length} (skipped{" "}
            {report.repo_instructions_skipped.length})
          </p>
          <p className="text-slate-300">
            Project Instructions: +{report.project_instructions_imported.length}{" "}
            (skipped {report.project_instructions_skipped.length}, unmatched{" "}
            {report.project_instructions_unmatched.length})
          </p>
          <p className="text-slate-300">
            Repositories: +{report.repos_imported.length} (skipped{" "}
            {report.repos_skipped.length})
          </p>
          <p className="text-slate-300">
            Projects: +{report.projects_imported.length} (skipped{" "}
            {report.projects_skipped.length})
          </p>
        </div>
      )}
    </div>
  );
}
