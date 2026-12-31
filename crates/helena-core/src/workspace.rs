use crate::error::{HelenaError, Result};
use crate::git::scan_workspace_git_dirs;
use crate::importer::{
    build_markdown_preview, find_skill_md, replace_dir_safely, sanitize_id, strip_instruction_stem,
};
use crate::model::{
    AgentClient, InstructionLayer, ProjectProfile, ProjectRepoBinding, RepoCatalogEntry, SyncMode,
};
use crate::store::{
    expand_tilde, parse_skill_frontmatter, path_to_posix, validate_id, HelenaStore,
};
use crate::sync::{
    apply_sync, is_legacy_ai_sync_agents_md, SyncApplyResult, CODEX_AGENTS_MARKER,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceDiscoveredSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source_path: String,
    pub relative_path: String,
    pub is_symlink: bool,
    pub symlink_target: Option<String>,
    pub already_in_library: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceDiscoveredInstruction {
    pub id: String,
    pub layer: InstructionLayer,
    pub repo_id: Option<String>,
    pub source_path: String,
    pub relative_path: String,
    pub is_symlink: bool,
    pub symlink_target: Option<String>,
    pub already_in_library: bool,
    pub line_count: usize,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceDiscoveredRepo {
    pub id: String,
    pub folder_name: String,
    pub source_repo_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_url: Option<String>,
    pub is_worktree: bool,
    pub current_branch: Option<String>,
    pub default_branch: Option<String>,
    pub head_commit: Option<String>,
    pub dirty: bool,
    pub already_in_catalog: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceScanResult {
    pub workspace_path: String,
    pub suggested_project_id: String,
    pub project_already_exists: bool,
    pub description: String,
    pub development_branch: Option<String>,
    pub clients: Vec<AgentClient>,
    pub has_ai_project_json: bool,
    pub ai_project_json_source: Option<String>,
    pub skills: Vec<WorkspaceDiscoveredSkill>,
    pub instructions: Vec<WorkspaceDiscoveredInstruction>,
    pub repos: Vec<WorkspaceDiscoveredRepo>,
    pub legacy_managed_paths: Vec<String>,
    pub has_unmanaged_agents_md: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceAdoptRequest {
    pub workspace_path: String,
    pub project_id: String,
    #[serde(default)]
    pub name: String,
    pub description: String,
    pub development_branch: Option<String>,
    pub clients: Vec<AgentClient>,
    pub sync_mode: Option<SyncMode>,
    pub skill_ids: Vec<String>,
    pub global_instruction_ids: Vec<String>,
    pub repo_instruction_ids: Vec<String>,
    pub project_instruction_ids: Vec<String>,
    pub repo_ids: Vec<String>,
    pub overwrite_library_items: bool,
    pub take_over_legacy_links: bool,
    pub run_sync_after: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WorkspaceAdoptReport {
    pub project: Option<ProjectProfile>,
    pub imported_skills: Vec<String>,
    pub imported_global_instructions: Vec<String>,
    pub imported_repo_instructions: Vec<String>,
    pub imported_project_instructions: Vec<String>,
    pub registered_repos: Vec<String>,
    pub migrated_legacy_paths: Vec<String>,
    pub sync_result: Option<SyncApplyResult>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
struct WorkspaceAiProjectJson {
    #[serde(default)]
    description: String,
    #[serde(default)]
    development_branch: Option<String>,
    #[serde(default)]
    global_skills: Vec<String>,
    #[serde(default)]
    global_instructions: Vec<String>,
    #[serde(default)]
    agent_clients: Vec<String>,
    #[serde(default)]
    repos: BTreeMap<String, String>,
}

/// Inspect an existing project workspace directory on disk so the user can review
/// and adopt its skills, 3-layer instructions, Git worktrees/repos, and legacy symlinks.
pub fn scan_existing_workspace(
    store: &HelenaStore,
    workspace_dir: impl AsRef<Path>,
) -> Result<WorkspaceScanResult> {
    let workspace = expand_tilde(workspace_dir.as_ref());
    if !workspace.is_dir() {
        return Err(HelenaError::Import(format!(
            "workspace directory does not exist: {}",
            workspace.display()
        )));
    }

    let folder_name = workspace
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("workspace");
    let mut suggested_project_id = sanitize_id(folder_name);
    if validate_id(&suggested_project_id).is_err() {
        suggested_project_id = "workspace".to_string();
    }
    let project_already_exists = store.get_project(&suggested_project_id).is_ok();

    let mut warnings = Vec::new();
    let mut legacy_managed_paths = Vec::new();

    // 1. Inspect optional ai-project.json (regular file or symlink to ai-config).
    let ai_project_path = workspace.join("ai-project.json");
    let mut has_ai_project_json = false;
    let mut ai_project_json_source = None;
    let mut legacy_meta = WorkspaceAiProjectJson::default();

    if let Ok(meta) = fs::symlink_metadata(&ai_project_path) {
        has_ai_project_json = true;
        if meta.file_type().is_symlink() {
            ai_project_json_source = fs::read_link(&ai_project_path)
                .ok()
                .map(|p| p.to_string_lossy().to_string());
        }
        match fs::read_to_string(&ai_project_path) {
            Ok(raw) => match serde_json::from_str::<WorkspaceAiProjectJson>(&raw) {
                Ok(parsed) => legacy_meta = parsed,
                Err(e) => warnings.push(format!("ai-project.json could not be parsed: {e}")),
            },
            Err(e) => warnings.push(format!("ai-project.json could not be read: {e}")),
        }
    }

    // 2. Discover Git worktrees and standalone repos in the workspace + ai-project.json repos.
    let catalog = store.load_config()?.repos;
    let git_dirs = scan_workspace_git_dirs(&workspace)?;
    let mut repos_by_id: BTreeMap<String, WorkspaceDiscoveredRepo> = BTreeMap::new();

    for d in git_dirs {
        let id = sanitize_id(&d.folder_name);
        if validate_id(&id).is_err() {
            continue;
        }
        let already_in_catalog = catalog.contains_key(&id);
        repos_by_id.insert(
            id.clone(),
            WorkspaceDiscoveredRepo {
                id,
                folder_name: d.folder_name,
                source_repo_path: d.source_repo_path,
                remote_url: d.remote_url,
                is_worktree: d.is_worktree,
                current_branch: d.current_branch,
                default_branch: d.default_branch,
                head_commit: d.head_commit,
                dirty: d.dirty,
                already_in_catalog,
            },
        );
    }

    for (repo_name, repo_path) in &legacy_meta.repos {
        let id = sanitize_id(repo_name);
        if validate_id(&id).is_err() || repos_by_id.contains_key(&id) {
            continue;
        }
        repos_by_id.insert(
            id.clone(),
            WorkspaceDiscoveredRepo {
                id: id.clone(),
                folder_name: repo_name.clone(),
                source_repo_path: repo_path.trim().to_string(),
                remote_url: None,
                is_worktree: false,
                current_branch: None,
                default_branch: None,
                head_commit: None,
                dirty: false,
                already_in_catalog: catalog.contains_key(&id),
            },
        );
    }
    let repos: Vec<WorkspaceDiscoveredRepo> = repos_by_id.into_values().collect();
    let known_repo_ids: BTreeSet<String> = repos.iter().map(|r| r.id.clone()).collect();

    // 3. Discover Skills under `.github/skills/*` and `.agents/skills/*`.
    let existing_skills: BTreeSet<String> = store
        .list_skills()?
        .into_iter()
        .map(|s| s.id)
        .collect();
    let mut skills_by_id: BTreeMap<String, WorkspaceDiscoveredSkill> = BTreeMap::new();

    for container_rel in [".github/skills", ".agents/skills"] {
        let container = workspace.join(container_rel);
        if !container.is_dir() {
            continue;
        }
        let Ok(rd) = fs::read_dir(&container) else {
            continue;
        };
        let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        entries.sort();

        for entry_path in entries {
            let Ok(meta) = fs::symlink_metadata(&entry_path) else {
                continue;
            };
            let is_symlink = meta.file_type().is_symlink();
            let symlink_target = if is_symlink {
                fs::read_link(&entry_path)
                    .ok()
                    .map(|p| p.to_string_lossy().to_string())
            } else {
                None
            };
            let rel_path = entry_path
                .strip_prefix(&workspace)
                .map(path_to_posix)
                .unwrap_or_default();

            if !entry_path.is_dir() {
                if is_symlink {
                    warnings.push(format!("Broken symlink ignored: {rel_path}"));
                }
                continue;
            }

            let Some(skill_md) = find_skill_md(&entry_path) else {
                continue;
            };
            let raw_name = entry_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let id = sanitize_id(raw_name);
            if validate_id(&id).is_err() {
                continue;
            }
            if is_symlink {
                legacy_managed_paths.push(rel_path.clone());
            }
            if skills_by_id.contains_key(&id) {
                continue;
            }

            let content = fs::read_to_string(&skill_md).unwrap_or_default();
            let (name, description) = parse_skill_frontmatter(&content, &id);
            let resolved_src =
                fs::canonicalize(&entry_path).unwrap_or_else(|_| entry_path.clone());

            skills_by_id.insert(
                id.clone(),
                WorkspaceDiscoveredSkill {
                    already_in_library: existing_skills.contains(&id),
                    id,
                    name,
                    description,
                    source_path: resolved_src.to_string_lossy().to_string(),
                    relative_path: rel_path,
                    is_symlink,
                    symlink_target,
                },
            );
        }
    }

    // Also capture skills declared in ai-project.json that already exist in Helena's library
    // (for example, if the workspace has not been synced yet).
    for declared in &legacy_meta.global_skills {
        let id = sanitize_id(declared);
        if validate_id(&id).is_ok() && !skills_by_id.contains_key(&id) && existing_skills.contains(&id)
        {
            if let Ok(detail) = store.get_skill(&id) {
                skills_by_id.insert(
                    id.clone(),
                    WorkspaceDiscoveredSkill {
                        id,
                        name: detail.summary.name,
                        description: detail.summary.description,
                        source_path: detail.summary.path,
                        relative_path: "ai-project.json".into(),
                        is_symlink: false,
                        symlink_target: None,
                        already_in_library: true,
                    },
                );
            }
        }
    }
    let skills: Vec<WorkspaceDiscoveredSkill> = skills_by_id.into_values().collect();

    // 4. Discover 3-layer Instructions under `.github/instructions/*.md` & root files.
    let existing_global: BTreeSet<String> = store
        .list_global_instructions()?
        .into_iter()
        .map(|d| d.id)
        .collect();
    let existing_repo: BTreeSet<String> = store
        .list_repo_instructions()?
        .into_iter()
        .map(|d| d.id)
        .collect();
    let declared_globals: BTreeSet<String> = legacy_meta
        .global_instructions
        .iter()
        .map(|s| sanitize_id(s))
        .collect();

    let mut instructions: Vec<WorkspaceDiscoveredInstruction> = Vec::new();
    let mut seen_instruction_keys: BTreeSet<(InstructionLayer, String)> = BTreeSet::new();

    let gh_inst_dir = workspace.join(".github").join("instructions");
    if gh_inst_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&gh_inst_dir) {
            let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
            entries.sort();

            for path in entries {
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                let is_symlink = meta.file_type().is_symlink();
                let symlink_target = if is_symlink {
                    fs::read_link(&path)
                        .ok()
                        .map(|p| p.to_string_lossy().to_string())
                } else {
                    None
                };
                let rel_path = path
                    .strip_prefix(&workspace)
                    .map(path_to_posix)
                    .unwrap_or_default();

                if !path.is_file()
                    || path.extension().and_then(|s| s.to_str()) != Some("md")
                {
                    continue;
                }

                let Ok(raw_stem) = strip_instruction_stem(&path) else {
                    continue;
                };
                if is_symlink {
                    legacy_managed_paths.push(rel_path.clone());
                }
                let resolved_path = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                let resolved_posix = path_to_posix(&resolved_path);

                let (layer, id, repo_id) = classify_workspace_instruction(
                    &raw_stem,
                    &resolved_posix,
                    &declared_globals,
                    &existing_global,
                    &known_repo_ids,
                );

                if !seen_instruction_keys.insert((layer, id.clone())) {
                    continue;
                }

                let content = fs::read_to_string(&resolved_path).unwrap_or_default();
                let line_count = content.lines().count();
                let preview = build_markdown_preview(&content);
                let already_in_library = match layer {
                    InstructionLayer::Global => existing_global.contains(&id),
                    InstructionLayer::Repo => existing_repo.contains(&id),
                    InstructionLayer::Project => false,
                };

                instructions.push(WorkspaceDiscoveredInstruction {
                    id,
                    layer,
                    repo_id,
                    source_path: resolved_path.to_string_lossy().to_string(),
                    relative_path: rel_path,
                    is_symlink,
                    symlink_target,
                    already_in_library,
                    line_count,
                    preview,
                });
            }
        }
    }

    // Check `.github/copilot-instructions.md` as an optional Project instruction.
    let copilot_root_inst = workspace.join(".github").join("copilot-instructions.md");
    if copilot_root_inst.is_file() {
        let id = "copilot-instructions".to_string();
        if seen_instruction_keys.insert((InstructionLayer::Project, id.clone())) {
            let content = fs::read_to_string(&copilot_root_inst).unwrap_or_default();
            instructions.push(WorkspaceDiscoveredInstruction {
                id,
                layer: InstructionLayer::Project,
                repo_id: None,
                source_path: copilot_root_inst.to_string_lossy().to_string(),
                relative_path: ".github/copilot-instructions.md".into(),
                is_symlink: fs::symlink_metadata(&copilot_root_inst)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false),
                symlink_target: None,
                already_in_library: false,
                line_count: content.lines().count(),
                preview: build_markdown_preview(&content),
            });
        }
    }

    // 5. Inspect root `AGENTS.md`: distinguish Helena-managed, legacy ai-sync.sh-managed, vs user-authored!
    let agents_md = workspace.join("AGENTS.md");
    let mut has_unmanaged_agents_md = false;
    if agents_md.is_file() {
        if is_legacy_ai_sync_agents_md(&agents_md) {
            legacy_managed_paths.push("AGENTS.md".into());
        } else if let Ok(content) = fs::read_to_string(&agents_md) {
            if !content.starts_with(CODEX_AGENTS_MARKER) {
                has_unmanaged_agents_md = true;
                warnings.push(
                    "AGENTS.md is user-authored (not managed by ai-sync.sh or Helena); Helena will NOT overwrite it."
                        .into(),
                );
            }
        }
    }

    // 6. Infer clients and development branch.
    let mut clients = Vec::new();
    for c in &legacy_meta.agent_clients {
        match c.as_str() {
            "github-copilot" if !clients.contains(&AgentClient::GithubCopilot) => {
                clients.push(AgentClient::GithubCopilot)
            }
            "codex" if !clients.contains(&AgentClient::Codex) => clients.push(AgentClient::Codex),
            _ => {}
        }
    }
    if clients.is_empty() {
        if workspace.join(".github").is_dir() {
            clients.push(AgentClient::GithubCopilot);
        }
        if workspace.join(".agents").is_dir() || agents_md.is_file() {
            clients.push(AgentClient::Codex);
        }
    }
    if clients.is_empty() {
        clients.push(AgentClient::GithubCopilot);
    }

    let development_branch = legacy_meta
        .development_branch
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| infer_common_worktree_branch(&repos));

    legacy_managed_paths.sort();
    legacy_managed_paths.dedup();

    Ok(WorkspaceScanResult {
        workspace_path: workspace.to_string_lossy().to_string(),
        suggested_project_id,
        project_already_exists,
        description: legacy_meta.description,
        development_branch,
        clients,
        has_ai_project_json,
        ai_project_json_source,
        skills,
        instructions,
        repos,
        legacy_managed_paths,
        has_unmanaged_agents_md,
        warnings,
    })
}

/// Adopt an existing project workspace directory into Helena:
/// imports selected Skills / Instructions / Repos, saves the Project profile,
/// optionally migrates verified legacy symlinks & ai-sync.sh AGENTS.md, and optionally runs Sync.
pub fn adopt_existing_workspace(
    store: &HelenaStore,
    req: WorkspaceAdoptRequest,
) -> Result<WorkspaceAdoptReport> {
    let project_id = sanitize_id(req.project_id.trim());
    validate_id(&project_id)?;

    let scan = scan_existing_workspace(store, &req.workspace_path)?;
    let workspace = PathBuf::from(&scan.workspace_path);
    let mut report = WorkspaceAdoptReport::default();

    let want_skills: BTreeSet<&str> = req.skill_ids.iter().map(String::as_str).collect();
    let want_globals: BTreeSet<&str> = req
        .global_instruction_ids
        .iter()
        .map(String::as_str)
        .collect();
    let want_repo_insts: BTreeSet<&str> = req
        .repo_instruction_ids
        .iter()
        .map(String::as_str)
        .collect();
    let want_proj_insts: BTreeSet<&str> = req
        .project_instruction_ids
        .iter()
        .map(String::as_str)
        .collect();
    let want_repos: BTreeSet<&str> = req.repo_ids.iter().map(String::as_str).collect();

    // Step 1: Copy/import selected skills into Helena library FIRST (before removing any legacy links!).
    let mut bound_skills = Vec::new();
    for s in &scan.skills {
        if !want_skills.contains(s.id.as_str()) {
            continue;
        }
        bound_skills.push(s.id.clone());
        let dst = store.skill_dir(&s.id)?;
        if !dst.exists() || req.overwrite_library_items {
            let src = PathBuf::from(&s.source_path);
            if src.is_dir() {
                replace_dir_safely(&src, &dst)?;
                report.imported_skills.push(s.id.clone());
            } else {
                report
                    .warnings
                    .push(format!("Skill '{}' source missing: {}", s.id, s.source_path));
            }
        }
    }

    // Step 2: Import selected Global & Repo instructions into Helena library.
    let mut bound_globals = Vec::new();
    for inst in &scan.instructions {
        match inst.layer {
            InstructionLayer::Global if want_globals.contains(inst.id.as_str()) => {
                bound_globals.push(inst.id.clone());
                let exists = store.get_global_instruction(&inst.id).is_ok();
                if !exists || req.overwrite_library_items {
                    let content = fs::read_to_string(&inst.source_path)?;
                    store.save_global_instruction(&inst.id, &content)?;
                    report.imported_global_instructions.push(inst.id.clone());
                }
            }
            InstructionLayer::Repo if want_repo_insts.contains(inst.id.as_str()) => {
                let exists = store.get_repo_instruction(&inst.id).is_ok();
                if !exists || req.overwrite_library_items {
                    let content = fs::read_to_string(&inst.source_path)?;
                    store.save_repo_instruction(&inst.id, &content)?;
                    report.imported_repo_instructions.push(inst.id.clone());
                }
            }
            _ => {}
        }
    }

    // Step 3: Register discovered source repos in Repo Catalog.
    let mut bound_repos = Vec::new();
    for repo in &scan.repos {
        if !want_repos.contains(repo.id.as_str()) {
            continue;
        }
        bound_repos.push(ProjectRepoBinding {
            repo_id: repo.id.clone(),
            local_path_override: None,
            instructions_only: repo.source_repo_path.trim().is_empty(),
        });
        let config = store.load_config()?;
        let existing = config.repos.get(&repo.id);
        let should_upsert = existing.is_none()
            || (req.overwrite_library_items && !repo.source_repo_path.is_empty())
            || existing.is_some_and(|e| e.local_path.trim().is_empty() && !repo.source_repo_path.is_empty());
        if should_upsert {
            store.upsert_repo(RepoCatalogEntry {
                id: repo.id.clone(),
                local_path: repo.source_repo_path.clone(),
                remote_url: existing
                    .and_then(|e| e.remote_url.clone())
                    .or_else(|| repo.remote_url.clone()),
                default_branch: repo.default_branch.clone(),
                description: existing.map(|e| e.description.clone()).unwrap_or_default(),
            })?;
            report.registered_repos.push(repo.id.clone());
        }
    }

    // Step 4: Save the ProjectProfile itself.
    let clients = if req.clients.is_empty() {
        vec![AgentClient::GithubCopilot]
    } else {
        req.clients.clone()
    };

    let display_name = if req.name.trim().is_empty() {
        project_id.clone()
    } else {
        req.name.trim().to_string()
    };

    let profile = store.save_project(ProjectProfile {
        id: project_id.clone(),
        name: display_name,
        description: req.description.trim().to_string(),
        workspace_path: Some(scan.workspace_path.clone()),
        development_branch: req
            .development_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        clients,
        skills: bound_skills,
        mcps: Vec::new(),
        global_instructions: bound_globals,
        repos: bound_repos,
        sync_mode: req.sync_mode,
        copilot_account: None,
    })?;

    // Step 5: Import selected Project-level instructions into `projects/<id>/instructions/`.
    for inst in &scan.instructions {
        if inst.layer == InstructionLayer::Project && want_proj_insts.contains(inst.id.as_str()) {
            let content = fs::read_to_string(&inst.source_path)?;
            store.save_project_instruction(&profile.id, &inst.id, &content)?;
            report.imported_project_instructions.push(inst.id.clone());
        }
    }

    // Step 6: Safely migrate ONLY legacy symlinks corresponding to the user's SELECTED items
    // (plus ai-sync.sh-marked AGENTS.md / ai-project.json symlink).
    // NEVER deletes unselected symlinks or any regular user-owned file or directory.
    if req.take_over_legacy_links {
        let mut allowed_legacy_paths: BTreeSet<String> = BTreeSet::new();
        allowed_legacy_paths.insert("AGENTS.md".into());
        allowed_legacy_paths.insert("ai-project.json".into());
        for s in &scan.skills {
            if want_skills.contains(s.id.as_str()) {
                if !s.relative_path.is_empty() {
                    allowed_legacy_paths.insert(s.relative_path.clone());
                }
                allowed_legacy_paths.insert(format!(".github/skills/{}", s.id));
                allowed_legacy_paths.insert(format!(".agents/skills/{}", s.id));
            }
        }
        for inst in &scan.instructions {
            let selected = match inst.layer {
                InstructionLayer::Global => want_globals.contains(inst.id.as_str()),
                InstructionLayer::Repo => want_repo_insts.contains(inst.id.as_str()),
                InstructionLayer::Project => want_proj_insts.contains(inst.id.as_str()),
            };
            if selected && !inst.relative_path.is_empty() {
                allowed_legacy_paths.insert(inst.relative_path.clone());
            }
        }

        for rel in &scan.legacy_managed_paths {
            if !allowed_legacy_paths.contains(rel.as_str()) {
                continue;
            }
            let full = workspace.join(rel);
            let Ok(meta) = fs::symlink_metadata(&full) else {
                continue;
            };
            let safe_to_remove = if rel == "AGENTS.md" {
                is_legacy_ai_sync_agents_md(&full)
            } else {
                meta.file_type().is_symlink()
            };
            if safe_to_remove {
                let res = if rel == "AGENTS.md" {
                    fs::remove_file(&full)
                } else {
                    remove_symlink_cross_platform(&full)
                };
                if let Err(e) = res {
                    report
                        .warnings
                        .push(format!("Could not migrate legacy path '{rel}': {e}"));
                } else {
                    report.migrated_legacy_paths.push(rel.clone());
                }
            }
        }
    }

    // Step 7: Optionally run Helena Sync so `.helena-sync.json` takes ownership immediately.
    if req.run_sync_after {
        match apply_sync(store, &profile.id, None, false) {
            Ok(res) => {
                if res.plan.has_conflicts() {
                    report.warnings.push(
                        "Sync detected unmanaged files in workspace; inspect conflicts in the Sync tab."
                            .into(),
                    );
                }
                report.sync_result = Some(res);
            }
            Err(e) => report
                .warnings
                .push(format!("Project adopted, but initial sync reported: {e}")),
        }
    }

    report.project = Some(profile);
    Ok(report)
}

fn classify_workspace_instruction(
    raw_stem: &str,
    resolved_posix: &str,
    declared_globals: &BTreeSet<String>,
    existing_globals: &BTreeSet<String>,
    known_repo_ids: &BTreeSet<String>,
) -> (InstructionLayer, String, Option<String>) {
    // 1. Check Helena's own prefix convention first (`global-`, `repo-`, `project-`).
    if let Some(rest) = raw_stem.strip_prefix("global-") {
        if validate_id(rest).is_ok() {
            return (InstructionLayer::Global, rest.to_string(), None);
        }
    }
    if let Some(rest) = raw_stem.strip_prefix("repo-") {
        if validate_id(rest).is_ok() {
            return (
                InstructionLayer::Repo,
                rest.to_string(),
                Some(rest.to_string()),
            );
        }
    }
    if let Some(rest) = raw_stem.strip_prefix("project-") {
        if validate_id(rest).is_ok() {
            return (InstructionLayer::Project, rest.to_string(), None);
        }
    }

    // 2. Inspect symlink destination path (e.g., ai-config layout).
    if let Some(repo_pkg) = extract_segment_after(resolved_posix, "/repo-instructions/") {
        let rid = sanitize_id(&repo_pkg);
        if validate_id(&rid).is_ok() {
            return (InstructionLayer::Repo, rid.clone(), Some(rid));
        }
    }
    if let Some(global_pkg) = extract_segment_after(resolved_posix, "/instructions/") {
        let gid = sanitize_id(&global_pkg);
        // Ignore `.github/instructions/<file>` which isn't a package directory.
        if (!resolved_posix.contains("/.github/instructions/")
            || resolved_posix.find("/instructions/")
                < resolved_posix.find("/.github/instructions/"))
            && validate_id(&gid).is_ok()
        {
            return (InstructionLayer::Global, gid, None);
        }
    }
    if resolved_posix.contains("/projects/") {
        return (InstructionLayer::Project, raw_stem.to_string(), None);
    }

    // 3. Fallback: match against known repos or declared/existing globals.
    if known_repo_ids.contains(raw_stem) {
        return (
            InstructionLayer::Repo,
            raw_stem.to_string(),
            Some(raw_stem.to_string()),
        );
    }
    if declared_globals.contains(raw_stem) || existing_globals.contains(raw_stem) {
        return (InstructionLayer::Global, raw_stem.to_string(), None);
    }

    (InstructionLayer::Project, raw_stem.to_string(), None)
}

fn extract_segment_after(posix_path: &str, marker: &str) -> Option<String> {
    let idx = posix_path.find(marker)?;
    let rest = &posix_path[idx + marker.len()..];
    let seg = rest.split('/').next()?;
    if seg.is_empty() || seg.ends_with(".md") {
        None
    } else {
        Some(seg.to_string())
    }
}

fn infer_common_worktree_branch(repos: &[WorkspaceDiscoveredRepo]) -> Option<String> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for r in repos {
        if let Some(branch) = r.current_branch.as_deref() {
            if !branch.is_empty() && branch != "HEAD" && branch != "main" && branch != "master" {
                *counts.entry(branch).or_insert(0) += 1;
            }
        }
    }
    counts
        .into_iter()
        .max_by_key(|(_, c)| *c)
        .map(|(b, _)| b.to_string())
}

fn remove_symlink_cross_platform(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) => {
            #[cfg(windows)]
            {
                if fs::remove_dir(path).is_ok() {
                    return Ok(());
                }
            }
            Err(err)
        }
    }
}
