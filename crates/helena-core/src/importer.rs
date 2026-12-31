use crate::error::{HelenaError, Result};
use crate::model::{
    AgentClient, InstructionLayer, ProjectProfile, ProjectRepoBinding, RepoCatalogEntry,
    SkillDetail,
};
use crate::store::{
    expand_tilde, parse_mcp_json_str, parse_skill_frontmatter, path_to_posix, validate_id,
    HelenaStore,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SkillScanMode {
    Recursive,
    Stow,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillScanCandidate {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source_path: String,
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package_name: Option<String>,
    pub already_exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillScanResult {
    pub source_root: String,
    pub mode: SkillScanMode,
    pub candidates: Vec<SkillScanCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillImportItem {
    pub id: String,
    pub source_path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillBatchImportReport {
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpScanCandidate {
    pub id: String,
    pub description: String,
    pub server_names: Vec<String>,
    pub source_path: String,
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package_name: Option<String>,
    pub already_exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpScanResult {
    pub source_root: String,
    pub mode: SkillScanMode,
    pub candidates: Vec<McpScanCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpImportItem {
    pub id: String,
    pub source_path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpBatchImportReport {
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiConfigScanItem {
    pub id: String,
    pub source_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiConfigProjectInstructionScanItem {
    pub source_project_folder: String,
    pub instruction_id: String,
    pub file_name: String,
    pub source_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_project_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_workspace_folder: Option<String>,
    #[serde(default)]
    pub already_exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiConfigScanResult {
    pub source_root: String,
    pub skills: Vec<AiConfigScanItem>,
    #[serde(default)]
    pub mcps: Vec<AiConfigScanItem>,
    pub global_instructions: Vec<AiConfigScanItem>,
    pub repo_instructions: Vec<AiConfigScanItem>,
    #[serde(default)]
    pub project_instructions: Vec<AiConfigProjectInstructionScanItem>,
    pub repos: Vec<RepoCatalogEntry>,
    pub projects: Vec<AiConfigScanItem>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiConfigImportOptions {
    pub import_skills: bool,
    #[serde(default = "default_true")]
    pub import_mcps: bool,
    pub import_global_instructions: bool,
    pub import_repo_instructions: bool,
    #[serde(default = "default_true")]
    pub import_project_instructions: bool,
    pub import_repos: bool,
    pub import_projects: bool,
    pub overwrite: bool,
}

impl Default for AiConfigImportOptions {
    fn default() -> Self {
        Self {
            import_skills: true,
            import_mcps: true,
            import_global_instructions: true,
            import_repo_instructions: true,
            import_project_instructions: true,
            import_repos: true,
            import_projects: false,
            overwrite: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiConfigImportReport {
    pub skills_imported: Vec<String>,
    pub skills_skipped: Vec<String>,
    #[serde(default)]
    pub mcps_imported: Vec<String>,
    #[serde(default)]
    pub mcps_skipped: Vec<String>,
    pub global_instructions_imported: Vec<String>,
    pub global_instructions_skipped: Vec<String>,
    pub repo_instructions_imported: Vec<String>,
    pub repo_instructions_skipped: Vec<String>,
    #[serde(default)]
    pub project_instructions_imported: Vec<String>,
    #[serde(default)]
    pub project_instructions_skipped: Vec<String>,
    #[serde(default)]
    pub project_instructions_unmatched: Vec<String>,
    pub repos_imported: Vec<String>,
    pub repos_skipped: Vec<String>,
    pub projects_imported: Vec<String>,
    pub projects_skipped: Vec<String>,
}

/// Imports a single skill directory into the Helena library.
/// Accepts either a directory directly containing `SKILL.md` or a Stow-style
/// package containing `.github/skills/<name>/SKILL.md`.
pub fn import_skill_dir(
    store: &HelenaStore,
    source_dir: impl AsRef<Path>,
    skill_id_override: Option<&str>,
    overwrite: bool,
) -> Result<SkillDetail> {
    let source = expand_tilde(source_dir.as_ref());
    if !source.is_dir() {
        return Err(HelenaError::Import(format!(
            "skill source directory does not exist: {}",
            source.display()
        )));
    }

    let (resolved_dir, inferred_id) = resolve_single_skill_source(&source)?;
    let skill_id = skill_id_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or(inferred_id);
    validate_id(&skill_id)?;

    let target_dir = store.skill_dir(&skill_id)?;
    if target_dir.exists() && !overwrite {
        return Err(HelenaError::AlreadyExists(format!("skill '{skill_id}'")));
    }

    replace_dir_safely(&resolved_dir, &target_dir)?;
    store.get_skill(&skill_id)
}

const SKIP_SCAN_DIR_NAMES: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
];

const STOW_SKILL_CONTAINERS: &[&[&str]] = &[
    &[".github", "skills"],
    &[".agents", "skills"],
    &[".claude", "skills"],
    &[".codex", "skills"],
    &[".cursor", "skills"],
];

/// Scans a directory for importable skills using either unstructured recursive
/// discovery or GNU Stow (`ai-config`) package layout discovery.
pub fn scan_skills_dir(
    store: &HelenaStore,
    source_dir: impl AsRef<Path>,
    mode: SkillScanMode,
    include_archive: bool,
) -> Result<SkillScanResult> {
    let root = expand_tilde(source_dir.as_ref());
    if !root.is_dir() {
        return Err(HelenaError::Import(format!(
            "skill source directory does not exist: {}",
            root.display()
        )));
    }

    let raw_found = match mode {
        SkillScanMode::Recursive => discover_skills_recursive(&root, include_archive)?,
        SkillScanMode::Stow => discover_skills_stow(&root, include_archive)?,
    };

    let candidates = finalize_skill_candidates(store, &root, raw_found);
    Ok(SkillScanResult {
        source_root: root.to_string_lossy().to_string(),
        mode,
        candidates,
    })
}

/// Imports a selected batch of scanned skills into the Helena library.
pub fn import_skills_batch(
    store: &HelenaStore,
    items: &[SkillImportItem],
    overwrite: bool,
) -> Result<SkillBatchImportReport> {
    let mut report = SkillBatchImportReport::default();

    for item in items {
        let skill_id = item.id.trim();
        if let Err(err) = validate_id(skill_id) {
            report.failed.push(format!("{skill_id}: {err}"));
            continue;
        }

        let source_path = expand_tilde(Path::new(&item.source_path));
        if !source_path.is_dir() || find_skill_md(&source_path).is_none() {
            report.failed.push(format!(
                "{skill_id}: no SKILL.md found in {}",
                source_path.display()
            ));
            continue;
        }

        let target_dir = match store.skill_dir(skill_id) {
            Ok(dir) => dir,
            Err(err) => {
                report.failed.push(format!("{skill_id}: {err}"));
                continue;
            }
        };

        if target_dir.exists() && !overwrite {
            report.skipped.push(skill_id.to_string());
            continue;
        }

        match replace_dir_safely(&source_path, &target_dir) {
            Ok(()) => report.imported.push(skill_id.to_string()),
            Err(err) => report.failed.push(format!("{skill_id}: {err}")),
        }
    }

    Ok(report)
}

#[derive(Debug, Clone)]
struct RawSkillMatch {
    dir: PathBuf,
    skill_md: PathBuf,
    package_name: Option<String>,
}

pub(crate) fn find_skill_md(dir: &Path) -> Option<PathBuf> {
    let exact = dir.join("SKILL.md");
    if exact.is_file() {
        return Some(exact);
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file()
            && entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("skill.md"))
        {
            return Some(path);
        }
    }
    None
}

fn should_skip_dir(name: &str, is_root: bool, include_archive: bool) -> bool {
    if is_root {
        return false;
    }
    if SKIP_SCAN_DIR_NAMES.contains(&name) {
        return true;
    }
    if !include_archive && name.eq_ignore_ascii_case("archive") {
        return true;
    }
    false
}

fn discover_skills_recursive(root: &Path, include_archive: bool) -> Result<Vec<RawSkillMatch>> {
    let mut results = Vec::new();
    let mut visited = HashSet::new();
    walk_recursive_skills(root, true, include_archive, &mut visited, &mut results)?;
    Ok(results)
}

fn walk_recursive_skills(
    dir: &Path,
    is_root: bool,
    include_archive: bool,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<RawSkillMatch>,
) -> Result<()> {
    let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canonical) {
        return Ok(());
    }

    if let Some(skill_md) = find_skill_md(dir) {
        out.push(RawSkillMatch {
            dir: dir.to_path_buf(),
            skill_md,
            package_name: None,
        });
        // Prune once a skill directory is matched so helper subdirectories are not scanned as nested skills.
        return Ok(());
    }

    let mut children: Vec<PathBuf> = match fs::read_dir(dir) {
        Ok(entries) => entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect(),
        Err(_) => return Ok(()),
    };
    children.sort();

    for child in children {
        let Some(name) = child.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if should_skip_dir(name, false, include_archive) {
            continue;
        }
        if is_root && name == ".DS_Store" {
            continue;
        }
        walk_recursive_skills(&child, false, include_archive, visited, out)?;
    }

    Ok(())
}

fn has_stow_skill_container(dir: &Path) -> bool {
    STOW_SKILL_CONTAINERS.iter().any(|parts| {
        let mut p = dir.to_path_buf();
        for part in *parts {
            p.push(part);
        }
        p.is_dir()
    })
}

fn collect_skills_in_stow_package(
    pkg_dir: &Path,
    pkg_label: &str,
    out: &mut Vec<RawSkillMatch>,
) -> Result<bool> {
    let mut matched_any = false;
    for parts in STOW_SKILL_CONTAINERS {
        let mut container = pkg_dir.to_path_buf();
        for part in *parts {
            container.push(part);
        }
        if !container.is_dir() {
            continue;
        }
        let mut entries: Vec<PathBuf> = fs::read_dir(&container)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        entries.sort();

        for skill_dir in entries {
            if let Some(skill_md) = find_skill_md(&skill_dir) {
                matched_any = true;
                out.push(RawSkillMatch {
                    dir: skill_dir,
                    skill_md,
                    package_name: Some(pkg_label.to_string()),
                });
            }
        }
    }
    Ok(matched_any)
}

fn discover_skills_stow(root: &Path, include_archive: bool) -> Result<Vec<RawSkillMatch>> {
    let mut results = Vec::new();

    // Case 1: The selected folder itself is a single GNU Stow package (single skill or multi-skill bundle).
    if has_stow_skill_container(root) {
        let pkg_label = root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("package");
        collect_skills_in_stow_package(root, pkg_label, &mut results)?;
        return Ok(results);
    }

    // Case 2: The selected folder is an ai-config repository root containing `skills/`.
    let nested_skills = root.join("skills");
    let effective_root = if nested_skills.is_dir() && find_skill_md(&nested_skills).is_none() {
        let mut probe = Vec::new();
        let mut visited = HashSet::new();
        walk_stow_root(&nested_skills, &nested_skills, true, include_archive, &mut visited, &mut probe)?;
        if !probe.is_empty() {
            return Ok(probe);
        }
        root
    } else {
        root
    };

    // Case 3: The selected folder is a Stow packages directory (e.g. `skills/` or `skills/archive/`).
    let mut visited = HashSet::new();
    walk_stow_root(
        effective_root,
        effective_root,
        true,
        include_archive,
        &mut visited,
        &mut results,
    )?;
    Ok(results)
}

fn walk_stow_root(
    stow_root: &Path,
    dir: &Path,
    is_root: bool,
    include_archive: bool,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<RawSkillMatch>,
) -> Result<()> {
    let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canonical) {
        return Ok(());
    }

    if !is_root && has_stow_skill_container(dir) {
        let pkg_label = dir
            .strip_prefix(stow_root)
            .map(path_to_posix)
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| dir.file_name().and_then(|s| s.to_str()).map(ToOwned::to_owned))
            .unwrap_or_else(|| "package".to_string());
        collect_skills_in_stow_package(dir, &pkg_label, out)?;
        return Ok(());
    }

    // Support direct `<pkg>/SKILL.md` children inside a Stow packages directory for compatibility.
    if !is_root && dir.parent() == Some(stow_root) {
        if let Some(skill_md) = find_skill_md(dir) {
            let pkg_label = dir
                .file_name()
                .and_then(|s| s.to_str())
                .map(ToOwned::to_owned);
            out.push(RawSkillMatch {
                dir: dir.to_path_buf(),
                skill_md,
                package_name: pkg_label,
            });
            return Ok(());
        }
    }

    let mut children: Vec<PathBuf> = match fs::read_dir(dir) {
        Ok(entries) => entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect(),
        Err(_) => return Ok(()),
    };
    children.sort();

    for child in children {
        let Some(name) = child.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        // In Stow mode, hidden directories are target mirrors inside packages (handled by
        // `has_stow_skill_container`), not standalone package names.
        if name.starts_with('.') {
            continue;
        }
        if should_skip_dir(name, false, include_archive) {
            continue;
        }
        walk_stow_root(stow_root, &child, false, include_archive, visited, out)?;
    }

    Ok(())
}

fn finalize_skill_candidates(
    store: &HelenaStore,
    root: &Path,
    matches: Vec<RawSkillMatch>,
) -> Vec<SkillScanCandidate> {
    let mut seen_paths = HashSet::new();
    let mut used_ids = HashSet::new();
    let mut candidates = Vec::new();

    for item in matches {
        let canonical = fs::canonicalize(&item.dir).unwrap_or_else(|_| item.dir.clone());
        if !seen_paths.insert(canonical) {
            continue;
        }

        let content = fs::read_to_string(&item.skill_md).unwrap_or_default();
        let dir_name = item
            .dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("skill");
        let (parsed_name, description) = parse_skill_frontmatter(&content, dir_name);

        let mut base_id = sanitize_id(dir_name);
        if validate_id(&base_id).is_err() {
            base_id = sanitize_id(&parsed_name);
        }
        if validate_id(&base_id).is_err() {
            base_id = "skill".to_string();
        }

        let id = allocate_unique_id(&base_id, item.package_name.as_deref(), &mut used_ids);
        let already_exists = store
            .skill_dir(&id)
            .map(|p| p.exists())
            .unwrap_or(false);

        let relative_path = item
            .dir
            .strip_prefix(root)
            .map(path_to_posix)
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| ".".to_string());

        candidates.push(SkillScanCandidate {
            id,
            name: parsed_name,
            description,
            source_path: item.dir.to_string_lossy().to_string(),
            relative_path,
            package_name: item.package_name,
            already_exists,
        });
    }

    candidates.sort_by(|a, b| a.id.cmp(&b.id).then_with(|| a.relative_path.cmp(&b.relative_path)));
    candidates
}

fn allocate_unique_id(
    base_id: &str,
    package_name: Option<&str>,
    used_ids: &mut HashSet<String>,
) -> String {
    if used_ids.insert(base_id.to_string()) {
        return base_id.to_string();
    }

    if let Some(pkg) = package_name {
        let prefixed = sanitize_id(&format!("{pkg}-{base_id}"));
        if validate_id(&prefixed).is_ok() && used_ids.insert(prefixed.clone()) {
            return prefixed;
        }
    }

    let mut suffix = 2usize;
    loop {
        let candidate = format!("{base_id}-{suffix}");
        if used_ids.insert(candidate.clone()) {
            return candidate;
        }
        suffix += 1;
    }
}

pub fn workspace_last_folder(project: &ProjectProfile) -> Option<String> {
    let raw = project.workspace_path.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    let expanded = expand_tilde(Path::new(raw));
    expanded
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

/// Match a source project folder name against existing Helena projects.
/// Priority:
/// 1. Exact / case-insensitive / sanitized match on `workspace_path` last folder name.
/// 2. Fallback to `project.id` (exact / case-insensitive / sanitized).
///
/// Never matches against the editable display `project.name`.
pub fn match_project_by_folder_name<'a>(
    projects: &'a [ProjectProfile],
    folder_name: &str,
) -> Option<(&'a ProjectProfile, Option<String>)> {
    let trimmed = folder_name.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 1a. Exact workspace last-folder match
    for project in projects {
        if let Some(last) = workspace_last_folder(project) {
            if last == trimmed {
                return Some((project, Some(last)));
            }
        }
    }

    // 1b. Case-insensitive workspace last-folder match
    for project in projects {
        if let Some(last) = workspace_last_folder(project) {
            if last.eq_ignore_ascii_case(trimmed) {
                return Some((project, Some(last)));
            }
        }
    }

    let sanitized = sanitize_id(trimmed);

    // 1c. Sanitized workspace last-folder match
    if !sanitized.is_empty() {
        for project in projects {
            if let Some(last) = workspace_last_folder(project) {
                if sanitize_id(&last) == sanitized {
                    return Some((project, Some(last)));
                }
            }
        }
    }

    // 2. Fallback to project.id (never display name)
    for project in projects {
        if project.id == trimmed || project.id.eq_ignore_ascii_case(trimmed) {
            return Some((project, workspace_last_folder(project)));
        }
    }
    if !sanitized.is_empty() {
        for project in projects {
            if project.id == sanitized {
                return Some((project, workspace_last_folder(project)));
            }
        }
    }

    None
}

pub fn scan_ai_config(source_root: impl AsRef<Path>) -> Result<AiConfigScanResult> {
    scan_ai_config_inner(None, source_root.as_ref())
}

pub fn scan_ai_config_with_store(
    store: &HelenaStore,
    source_root: impl AsRef<Path>,
) -> Result<AiConfigScanResult> {
    scan_ai_config_inner(Some(store), source_root.as_ref())
}

fn scan_ai_config_inner(
    store: Option<&HelenaStore>,
    source_root: &Path,
) -> Result<AiConfigScanResult> {
    let root = expand_tilde(source_root);
    if !root.is_dir() {
        return Err(HelenaError::Import(format!(
            "ai-config directory does not exist: {}",
            root.display()
        )));
    }

    let skills = discover_ai_config_skills(&root)?;
    let mcps = discover_ai_config_mcps(&root)?;
    let global_instructions = discover_ai_config_global_instructions(&root)?;
    let repo_instructions = discover_ai_config_repo_instructions(&root)?;
    let project_instructions = discover_ai_config_project_instructions(&root, store)?;
    let repos = discover_ai_config_repos(&root)?;
    let projects = discover_ai_config_projects(&root)?;

    Ok(AiConfigScanResult {
        source_root: root.to_string_lossy().to_string(),
        skills,
        mcps,
        global_instructions,
        repo_instructions,
        project_instructions,
        repos,
        projects,
    })
}

pub fn import_ai_config(
    store: &HelenaStore,
    source_root: impl AsRef<Path>,
    options: &AiConfigImportOptions,
) -> Result<AiConfigImportReport> {
    let root = expand_tilde(source_root.as_ref());
    let scan = scan_ai_config_with_store(store, &root)?;
    let mut report = AiConfigImportReport::default();

    if options.import_skills {
        for item in &scan.skills {
            let target = store.skill_dir(&item.id)?;
            if target.exists() && !options.overwrite {
                report.skills_skipped.push(item.id.clone());
                continue;
            }
            replace_dir_safely(Path::new(&item.source_path), &target)?;
            report.skills_imported.push(item.id.clone());
        }
    }

    if options.import_mcps {
        for item in &scan.mcps {
            let exists = store.get_mcp(&item.id).is_ok();
            if exists && !options.overwrite {
                report.mcps_skipped.push(item.id.clone());
                continue;
            }
            let raw = fs::read_to_string(&item.source_path)?;
            let (desc, servers) = parse_mcp_json_str(&raw)?;
            if servers.is_empty() {
                report.mcps_skipped.push(item.id.clone());
                continue;
            }
            store.save_mcp(&item.id, &desc, servers)?;
            report.mcps_imported.push(item.id.clone());
        }
    }

    if options.import_global_instructions {
        for item in &scan.global_instructions {
            let exists = store.get_global_instruction(&item.id).is_ok();
            if exists && !options.overwrite {
                report.global_instructions_skipped.push(item.id.clone());
                continue;
            }
            let content = fs::read_to_string(&item.source_path)?;
            store.save_global_instruction(&item.id, &content)?;
            report.global_instructions_imported.push(item.id.clone());
        }
    }

    if options.import_repo_instructions {
        for item in &scan.repo_instructions {
            let exists = store
                .get_repo_instruction(&item.id)
                .map(|d| !d.content.trim().is_empty())
                .unwrap_or(false);
            if exists && !options.overwrite {
                report.repo_instructions_skipped.push(item.id.clone());
                continue;
            }
            let content = read_merged_markdown_files(Path::new(&item.source_path))?;
            store.save_repo_instruction(&item.id, &content)?;
            report.repo_instructions_imported.push(item.id.clone());
        }
    }

    if options.import_repos {
        let existing_config = store.load_config()?;
        for repo in &scan.repos {
            if existing_config.repos.contains_key(&repo.id) && !options.overwrite {
                report.repos_skipped.push(repo.id.clone());
                continue;
            }
            store.upsert_repo(repo.clone())?;
            report.repos_imported.push(repo.id.clone());
        }
    }

    if options.import_projects {
        for item in &scan.projects {
            let exists = store.get_project(&item.id).is_ok();
            if exists && !options.overwrite {
                report.projects_skipped.push(item.id.clone());
                continue;
            }
            let project_dir = Path::new(&item.source_path);
            if let Some(profile) = parse_ai_config_project(&item.id, project_dir)? {
                store.save_project(profile)?;
                report.projects_imported.push(item.id.clone());
            } else {
                report.projects_skipped.push(item.id.clone());
            }
        }
    }

    if options.import_project_instructions {
        // Reload projects after optional `import_projects` so newly created projects also match.
        let current_projects = store.list_projects()?;
        let mut existing_by_project: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for project in &current_projects {
            let ids = store
                .list_project_instructions(&project.id)
                .unwrap_or_default()
                .into_iter()
                .map(|d| d.id)
                .collect();
            existing_by_project.insert(project.id.clone(), ids);
        }

        for item in &scan.project_instructions {
            let label = format!("{}/{}", item.source_project_folder, item.instruction_id);
            let Some((matched_project, _)) =
                match_project_by_folder_name(&current_projects, &item.source_project_folder)
            else {
                report.project_instructions_unmatched.push(label);
                continue;
            };

            let target_label = format!("{}/{}", matched_project.id, item.instruction_id);
            let already_exists = existing_by_project
                .get(&matched_project.id)
                .map(|set| set.contains(&item.instruction_id))
                .unwrap_or(false);
            if already_exists && !options.overwrite {
                report.project_instructions_skipped.push(target_label);
                continue;
            }

            let content = fs::read_to_string(&item.source_path)?;
            store.save_project_instruction(&matched_project.id, &item.instruction_id, &content)?;
            existing_by_project
                .entry(matched_project.id.clone())
                .or_default()
                .insert(item.instruction_id.clone());
            report.project_instructions_imported.push(target_label);
        }
    }

    Ok(report)
}

fn resolve_single_skill_source(source: &Path) -> Result<(PathBuf, String)> {
    if find_skill_md(source).is_some() {
        let name = source
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| HelenaError::Import("cannot infer skill id from path".into()))?;
        return Ok((source.to_path_buf(), sanitize_id(name)));
    }

    let mut found = Vec::new();
    for parts in STOW_SKILL_CONTAINERS {
        let mut nested = source.to_path_buf();
        for part in *parts {
            nested.push(part);
        }
        if !nested.is_dir() {
            continue;
        }
        for entry in fs::read_dir(&nested)? {
            let entry = entry?;
            let p = entry.path();
            if p.is_dir() && find_skill_md(&p).is_some() {
                if let Some(id) = p.file_name().and_then(|s| s.to_str()).map(sanitize_id) {
                    found.push((p, id));
                }
            }
        }
    }

    if found.len() == 1 {
        return Ok(found.remove(0));
    }
    if found.len() > 1 {
        return Err(HelenaError::Import(
            "directory contains multiple skills; use Skill Scan & Batch Import".into(),
        ));
    }

    Err(HelenaError::Import(format!(
        "no SKILL.md found in {}",
        source.display()
    )))
}

fn discover_ai_config_skills(root: &Path) -> Result<Vec<AiConfigScanItem>> {
    let skills_root = root.join("skills");
    if !skills_root.is_dir() {
        return Ok(Vec::new());
    }

    let raw = discover_skills_stow(&skills_root, false)?;
    let mut items = BTreeMap::new();
    let mut seen_paths = HashSet::new();
    for matched in raw {
        let canonical = fs::canonicalize(&matched.dir).unwrap_or_else(|_| matched.dir.clone());
        if !seen_paths.insert(canonical) {
            continue;
        }
        if let Some(skill_name) = matched.dir.file_name().and_then(|s| s.to_str()) {
            let id = sanitize_id(skill_name);
            if validate_id(&id).is_ok() {
                items.insert(
                    id.clone(),
                    AiConfigScanItem {
                        id,
                        source_path: matched.dir.to_string_lossy().to_string(),
                    },
                );
            }
        }
    }

    Ok(items.into_values().collect())
}

fn discover_ai_config_global_instructions(root: &Path) -> Result<Vec<AiConfigScanItem>> {
    let mut items = BTreeMap::new();
    let dir = root.join("instructions");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }

    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let pkg_dir = entry.path();
        if !pkg_dir.is_dir() {
            continue;
        }
        let Some(pkg_name) = pkg_dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if pkg_name.starts_with('.') {
            continue;
        }

        let inst_dir = pkg_dir.join(".github").join("instructions");
        if !inst_dir.is_dir() {
            continue;
        }
        let md_files = sorted_markdown_files(&inst_dir)?;
        for md_path in md_files {
            let id = if inst_dir_has_single_file(&inst_dir)? {
                sanitize_id(pkg_name)
            } else {
                strip_instruction_stem(&md_path)?
            };
            if validate_id(&id).is_ok() {
                items.insert(
                    id.clone(),
                    AiConfigScanItem {
                        id,
                        source_path: md_path.to_string_lossy().to_string(),
                    },
                );
            }
        }
    }

    Ok(items.into_values().collect())
}

fn discover_ai_config_repo_instructions(root: &Path) -> Result<Vec<AiConfigScanItem>> {
    let mut items = Vec::new();
    let dir = root.join("repo-instructions");
    if !dir.is_dir() {
        return Ok(items);
    }

    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let repo_dir = entry.path();
        if !repo_dir.is_dir() {
            continue;
        }
        let Some(repo_name) = repo_dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if repo_name.starts_with('.') {
            continue;
        }
        let inst_dir = repo_dir.join(".github").join("instructions");
        if !inst_dir.is_dir() || sorted_markdown_files(&inst_dir)?.is_empty() {
            continue;
        }
        let id = sanitize_id(repo_name);
        if validate_id(&id).is_ok() {
            items.push(AiConfigScanItem {
                id,
                source_path: inst_dir.to_string_lossy().to_string(),
            });
        }
    }

    items.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(items)
}

fn discover_ai_config_repos(root: &Path) -> Result<Vec<RepoCatalogEntry>> {
    let path = root.join("configs").join("repo.json");
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path)?;
    let map: BTreeMap<String, serde_json::Value> = serde_json::from_str(&raw)?;
    let mut repos = Vec::new();
    for (key, value) in map {
        let id = sanitize_id(&key);
        if validate_id(&id).is_err() {
            continue;
        }
        let local_path = value.as_str().unwrap_or_default().trim().to_string();
        repos.push(RepoCatalogEntry {
            id,
            local_path,
            remote_url: None,
            default_branch: None,
            description: String::new(),
        });
    }
    Ok(repos)
}

fn discover_ai_config_project_instructions(
    root: &Path,
    store: Option<&HelenaStore>,
) -> Result<Vec<AiConfigProjectInstructionScanItem>> {
    let mut items = Vec::new();
    let dir = root.join("projects");
    if !dir.is_dir() {
        return Ok(items);
    }

    let projects = match store {
        Some(s) => s.list_projects().unwrap_or_default(),
        None => Vec::new(),
    };
    let mut existing_by_project: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    if let Some(s) = store {
        for project in &projects {
            let ids = s
                .list_project_instructions(&project.id)
                .unwrap_or_default()
                .into_iter()
                .map(|d| d.id)
                .collect();
            existing_by_project.insert(project.id.clone(), ids);
        }
    }

    let mut proj_dirs = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let p = entry?.path();
        if p.is_dir() {
            proj_dirs.push(p);
        }
    }
    proj_dirs.sort();

    for proj_dir in proj_dirs {
        let Some(folder_name) = proj_dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if folder_name.starts_with('.') {
            continue;
        }

        let matched = match_project_by_folder_name(&projects, folder_name);
        let mut seen_ids = BTreeSet::new();

        for rel_segments in STOW_INSTRUCTION_CONTAINERS {
            let mut container = proj_dir.clone();
            for seg in *rel_segments {
                container.push(seg);
            }
            if !container.is_dir() {
                continue;
            }
            for md_path in sorted_markdown_files(&container)? {
                let Ok(inst_id) = strip_instruction_stem(&md_path) else {
                    continue;
                };
                if !seen_ids.insert(inst_id.clone()) {
                    continue;
                }
                let file_name = md_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&inst_id)
                    .to_string();
                let (matched_project_id, matched_project_name, matched_workspace_folder, already_exists) =
                    if let Some((proj, ws_folder)) = matched.as_ref() {
                        let exists = existing_by_project
                            .get(&proj.id)
                            .map(|set| set.contains(&inst_id))
                            .unwrap_or(false);
                        (
                            Some(proj.id.clone()),
                            Some(proj.name.clone()),
                            ws_folder.clone(),
                            exists,
                        )
                    } else {
                        (None, None, None, false)
                    };

                items.push(AiConfigProjectInstructionScanItem {
                    source_project_folder: folder_name.to_string(),
                    instruction_id: inst_id,
                    file_name,
                    source_path: md_path.to_string_lossy().to_string(),
                    matched_project_id,
                    matched_project_name,
                    matched_workspace_folder,
                    already_exists,
                });
            }
        }
    }

    items.sort_by(|a, b| {
        a.source_project_folder
            .cmp(&b.source_project_folder)
            .then_with(|| a.instruction_id.cmp(&b.instruction_id))
    });
    Ok(items)
}

fn discover_ai_config_projects(root: &Path) -> Result<Vec<AiConfigScanItem>> {
    let mut items = Vec::new();
    let dir = root.join("projects");
    if !dir.is_dir() {
        return Ok(items);
    }

    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let proj_dir = entry.path();
        if !proj_dir.is_dir() || !proj_dir.join("ai-project.json").is_file() {
            continue;
        }
        let Some(name) = proj_dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let id = sanitize_id(name);
        if validate_id(&id).is_ok() {
            items.push(AiConfigScanItem {
                id,
                source_path: proj_dir.to_string_lossy().to_string(),
            });
        }
    }

    items.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(items)
}

#[derive(Debug, Deserialize)]
struct LegacyAiProjectJson {
    #[serde(default)]
    description: String,
    #[serde(default)]
    development_branch: Option<String>,
    #[serde(default)]
    global_skills: Vec<String>,
    #[serde(default)]
    global_mcps: Vec<String>,
    #[serde(default)]
    global_instructions: Vec<String>,
    #[serde(default)]
    agent_clients: Vec<String>,
    #[serde(default)]
    repos: BTreeMap<String, String>,
}

fn parse_ai_config_project(id: &str, project_dir: &Path) -> Result<Option<ProjectProfile>> {
    let path = project_dir.join("ai-project.json");
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path)?;
    let legacy: LegacyAiProjectJson = serde_json::from_str(&raw)?;

    let mut clients = Vec::new();
    for c in legacy.agent_clients {
        match c.as_str() {
            "github-copilot" => clients.push(AgentClient::GithubCopilot),
            "codex" => clients.push(AgentClient::Codex),
            _ => {}
        }
    }
    if clients.is_empty() {
        clients.push(AgentClient::GithubCopilot);
    }

    let repos = legacy
        .repos
        .into_iter()
        .filter_map(|(repo_key, repo_path)| {
            let repo_id = sanitize_id(&repo_key);
            validate_id(&repo_id).ok()?;
            let trimmed = repo_path.trim().to_string();
            let instructions_only = trimmed.is_empty();
            Some(ProjectRepoBinding {
                repo_id,
                local_path_override: if instructions_only {
                    None
                } else {
                    Some(trimmed)
                },
                instructions_only,
            })
        })
        .collect();

    Ok(Some(ProjectProfile {
        id: id.to_string(),
        name: id.to_string(),
        description: legacy.description,
        workspace_path: None,
        development_branch: legacy
            .development_branch
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        clients,
        skills: legacy
            .global_skills
            .into_iter()
            .map(|s| sanitize_id(&s))
            .filter(|s| validate_id(s).is_ok())
            .collect(),
        mcps: legacy
            .global_mcps
            .into_iter()
            .map(|s| sanitize_id(&s))
            .filter(|s| validate_id(s).is_ok())
            .collect(),
        global_instructions: legacy
            .global_instructions
            .into_iter()
            .map(|s| sanitize_id(&s))
            .filter(|s| validate_id(s).is_ok())
            .collect(),
        repos,
        sync_mode: None,
        copilot_account: None,
    }))
}

pub(crate) fn sorted_markdown_files(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let p = entry.path();
        if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("md") {
            files.push(p);
        }
    }
    files.sort();
    Ok(files)
}

fn inst_dir_has_single_file(dir: &Path) -> Result<bool> {
    Ok(sorted_markdown_files(dir)?.len() == 1)
}

fn read_merged_markdown_files(dir: &Path) -> Result<String> {
    let files = sorted_markdown_files(dir)?;
    let mut parts = Vec::new();
    for file in files {
        let content = fs::read_to_string(&file)?;
        if !content.trim().is_empty() {
            parts.push(content.trim_end().to_string());
        }
    }
    if parts.is_empty() {
        Ok(String::new())
    } else {
        Ok(format!("{}\n", parts.join("\n\n")))
    }
}

pub(crate) fn strip_instruction_stem(path: &Path) -> Result<String> {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| HelenaError::Import("invalid markdown filename".into()))?;
    let stem = file_name
        .strip_suffix(".instructions.md")
        .or_else(|| file_name.strip_suffix(".md"))
        .unwrap_or(file_name);
    let sanitized = sanitize_id(stem);
    validate_id(&sanitized)?;
    Ok(sanitized)
}

pub(crate) fn sanitize_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    out.trim_matches('.').to_string()
}

pub(crate) fn copy_dir_clean(src: &Path, dst: &Path) -> Result<()> {
    let resolved_src = fs::canonicalize(src).unwrap_or_else(|_| src.to_path_buf());
    fs::create_dir_all(dst)?;
    for entry in WalkDir::new(&resolved_src).follow_links(false) {
        let entry = entry.map_err(|e| std::io::Error::other(e.to_string()))?;
        let rel = entry
            .path()
            .strip_prefix(&resolved_src)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let first_component = rel
            .components()
            .next()
            .and_then(|c| c.as_os_str().to_str())
            .unwrap_or("");
        if first_component == ".git" || first_component == ".DS_Store" {
            continue;
        }

        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(entry.path(), &target)?;
        }
    }

    // Normalize case-insensitive `skill.md` at skill root to canonical `SKILL.md`.
    // Inspect actual directory entry names so this works on case-insensitive filesystems
    // (macOS APFS / Windows NTFS) where `dst.join("SKILL.md").is_file()` returns true for `skill.md`.
    if let Ok(entries) = fs::read_dir(dst) {
        let mut exact_exists = false;
        let mut alt_path: Option<PathBuf> = None;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if name_str == "SKILL.md" {
                exact_exists = true;
                break;
            }
            if name_str.eq_ignore_ascii_case("SKILL.md") && entry.path().is_file() {
                alt_path = Some(entry.path());
            }
        }
        if !exact_exists {
            if let Some(alt) = alt_path {
                let tmp = dst.join(".SKILL.md.helena-rename-tmp");
                let canonical_skill_md = dst.join("SKILL.md");
                fs::rename(&alt, &tmp)?;
                fs::rename(&tmp, &canonical_skill_md)?;
            }
        }
    }

    Ok(())
}

/// Safely replaces `dst` with a clean copy of `src`.
/// - If `src` and `dst` resolve to the exact same directory (e.g. re-adopting a workspace whose
///   skill symlink already points into Helena's library), this is a safe no-op rather than
///   self-destructing `dst`.
/// - Rejects overlapping parent/child directories.
/// - Copies into a sibling staging directory first so a mid-copy error never destroys `dst`.
pub(crate) fn replace_dir_safely(src: &Path, dst: &Path) -> Result<()> {
    let canon_src = fs::canonicalize(src)?;
    if dst.exists() {
        let canon_dst = fs::canonicalize(dst)?;
        if canon_src == canon_dst {
            return Ok(());
        }
        if canon_dst.starts_with(&canon_src) || canon_src.starts_with(&canon_dst) {
            return Err(HelenaError::InvalidInput(format!(
                "source '{}' and destination '{}' overlap; refusing destructive overwrite",
                src.display(),
                dst.display()
            )));
        }
    }

    let parent = dst.parent().ok_or_else(|| {
        HelenaError::InvalidInput(format!("invalid destination directory: {}", dst.display()))
    })?;
    fs::create_dir_all(parent)?;

    let name = dst
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("skill");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let staging = parent.join(format!(
        ".{name}.helena-stage-{}-{nonce}",
        std::process::id()
    ));

    if let Err(err) = copy_dir_clean(&canon_src, &staging) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }

    if dst.exists() {
        let backup = parent.join(format!(
            ".{name}.helena-bak-{}-{nonce}",
            std::process::id()
        ));
        fs::rename(dst, &backup)?;
        if let Err(err) = fs::rename(&staging, dst) {
            // Roll back original directory on swap failure.
            let _ = fs::rename(&backup, dst);
            let _ = fs::remove_dir_all(&staging);
            return Err(err.into());
        }
        let _ = fs::remove_dir_all(&backup);
    } else if let Err(err) = fs::rename(&staging, dst) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err.into());
    }

    Ok(())
}

// =========================================================================
// Two-mode Instruction Discovery & Batch Import (Recursive + Stow)
// =========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InstructionScanMode {
    Recursive,
    Stow,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstructionScanCandidate {
    pub id: String,
    pub file_name: String,
    pub source_path: String,
    pub relative_path: String,
    pub package_name: Option<String>,
    pub preview: String,
    pub line_count: usize,
    pub already_exists: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_project_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_workspace_folder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstructionScanResult {
    pub source_root: String,
    pub mode: InstructionScanMode,
    pub layer: InstructionLayer,
    pub candidates: Vec<InstructionScanCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstructionImportItem {
    pub source_path: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct InstructionBatchImportReport {
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
}

struct RawInstructionMatch {
    source_path: PathBuf,
    preferred_id: String,
    package_name: Option<String>,
}

const STOW_INSTRUCTION_CONTAINERS: &[&[&str]] = &[
    &[".github", "instructions"],
    &[".agents", "instructions"],
    &[".claude", "instructions"],
    &[".codex", "instructions"],
    &[".cursor", "rules"],
];

pub fn scan_instructions_dir(
    store: &HelenaStore,
    source_root: impl AsRef<Path>,
    mode: InstructionScanMode,
    layer: InstructionLayer,
    project_id: Option<&str>,
) -> Result<InstructionScanResult> {
    let root = expand_tilde(source_root.as_ref());
    if !root.exists() {
        return Err(HelenaError::Import(format!(
            "source path does not exist: {}",
            root.display()
        )));
    }

    let raw_matches = if root.is_file() {
        let id = strip_instruction_stem(&root).unwrap_or_else(|_| "instruction".into());
        let package_name = if layer == InstructionLayer::Project {
            infer_project_folder_from_path(root.parent().unwrap_or(&root), &root)
        } else {
            None
        };
        vec![RawInstructionMatch {
            source_path: root.clone(),
            preferred_id: id,
            package_name,
        }]
    } else {
        match mode {
            InstructionScanMode::Recursive => discover_instructions_recursive(&root, layer)?,
            InstructionScanMode::Stow => discover_instructions_stow(&root, layer)?,
        }
    };

    let candidates = if layer == InstructionLayer::Project && project_id.is_none() {
        let projects = store.list_projects()?;
        let mut existing_by_project: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for project in &projects {
            let ids = store
                .list_project_instructions(&project.id)
                .unwrap_or_default()
                .into_iter()
                .map(|d| d.id)
                .collect();
            existing_by_project.insert(project.id.clone(), ids);
        }
        finalize_project_instruction_candidates(
            &root,
            raw_matches,
            &projects,
            &existing_by_project,
        )?
    } else {
        let existing_ids: BTreeSet<String> = match layer {
            InstructionLayer::Global => store
                .list_global_instructions()?
                .into_iter()
                .map(|d| d.id)
                .collect(),
            InstructionLayer::Repo => store
                .list_repo_instructions()?
                .into_iter()
                .map(|d| d.id)
                .collect(),
            InstructionLayer::Project => {
                if let Some(pid) = project_id {
                    store
                        .list_project_instructions(pid)
                        .unwrap_or_default()
                        .into_iter()
                        .map(|d| d.id)
                        .collect()
                } else {
                    BTreeSet::new()
                }
            }
        };
        let fixed_project = project_id.and_then(|pid| store.get_project(pid).ok());
        let mut candidates = finalize_instruction_candidates(&root, raw_matches, &existing_ids)?;
        if let Some(proj) = fixed_project {
            let ws_folder = workspace_last_folder(&proj);
            for c in &mut candidates {
                c.target_project_id = Some(proj.id.clone());
                c.target_project_name = Some(proj.name.clone());
                c.matched_workspace_folder = ws_folder.clone();
            }
        }
        candidates
    };

    Ok(InstructionScanResult {
        source_root: root.to_string_lossy().to_string(),
        mode,
        layer,
        candidates,
    })
}

pub fn import_instructions_batch(
    store: &HelenaStore,
    layer: InstructionLayer,
    project_id: Option<&str>,
    items: &[InstructionImportItem],
    overwrite: bool,
) -> Result<InstructionBatchImportReport> {
    let mut report = InstructionBatchImportReport::default();

    for item in items {
        let clean_id = sanitize_id(item.id.trim());
        if validate_id(&clean_id).is_err() {
            report
                .failed
                .push(format!("{}: invalid instruction ID '{}'", item.source_path, item.id));
            continue;
        }

        let resolved_project_id = item
            .project_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(project_id);

        let exists = match layer {
            InstructionLayer::Global => store.get_global_instruction(&clean_id).is_ok(),
            InstructionLayer::Repo => store.get_repo_instruction(&clean_id).is_ok(),
            InstructionLayer::Project => {
                let Some(pid) = resolved_project_id else {
                    report.skipped.push(clean_id);
                    continue;
                };
                if store.get_project(pid).is_err() {
                    report.skipped.push(format!("{pid}/{clean_id}"));
                    continue;
                }
                store
                    .list_project_instructions(pid)
                    .map(|docs| docs.iter().any(|d| d.id == clean_id))
                    .unwrap_or(false)
            }
        };

        let report_label = match (layer, resolved_project_id) {
            (InstructionLayer::Project, Some(pid)) if project_id.is_none() => {
                format!("{pid}/{clean_id}")
            }
            _ => clean_id.clone(),
        };

        if exists && !overwrite {
            report.skipped.push(report_label);
            continue;
        }

        let src = expand_tilde(Path::new(&item.source_path));
        let content = if src.is_dir() {
            match read_merged_markdown_files(&src) {
                Ok(c) => c,
                Err(e) => {
                    report.failed.push(format!("{report_label}: {e}"));
                    continue;
                }
            }
        } else {
            match fs::read_to_string(&src) {
                Ok(c) => c,
                Err(e) => {
                    report.failed.push(format!("{report_label}: {e}"));
                    continue;
                }
            }
        };

        let save_res = match layer {
            InstructionLayer::Global => store.save_global_instruction(&clean_id, &content),
            InstructionLayer::Repo => store.save_repo_instruction(&clean_id, &content),
            InstructionLayer::Project => {
                let pid = resolved_project_id.expect("checked above");
                store.save_project_instruction(pid, &clean_id, &content)
            }
        };

        match save_res {
            Ok(_) => report.imported.push(report_label),
            Err(e) => report.failed.push(format!("{report_label}: {e}")),
        }
    }

    Ok(report)
}

fn is_candidate_instruction_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    if !lower.ends_with(".md") {
        return false;
    }
    if lower.ends_with(".instructions.md") {
        return true;
    }
    !matches!(
        lower.as_str(),
        "skill.md" | "readme.md" | "license.md" | "changelog.md" | "contributing.md" | "agents.md"
    )
}

fn discover_instructions_recursive(
    root: &Path,
    layer: InstructionLayer,
) -> Result<Vec<RawInstructionMatch>> {
    let mut matches = Vec::new();
    let mut visited_dirs = BTreeSet::new();
    walk_recursive_instructions(root, root, true, layer, &mut visited_dirs, &mut matches)?;
    Ok(matches)
}

fn infer_project_folder_from_path(root: &Path, file_path: &Path) -> Option<String> {
    // 1. Check if the file lives inside a known stow container like `<folder>/.github/instructions/<file>.md`.
    if let Some(parent) = file_path.parent() {
        for rel_segments in STOW_INSTRUCTION_CONTAINERS {
            let mut cursor = Some(parent);
            let mut matched = true;
            for seg in rel_segments.iter().rev() {
                match cursor.and_then(|p| p.file_name()).and_then(|s| s.to_str()) {
                    Some(name) if name == *seg => {
                        cursor = cursor.and_then(|p| p.parent());
                    }
                    _ => {
                        matched = false;
                        break;
                    }
                }
            }
            if matched {
                if let Some(folder) = cursor
                    .and_then(|p| p.file_name())
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.is_empty() && *s != "projects")
                {
                    return Some(folder.to_string());
                }
            }
        }
    }

    // 2. Fallback: first non-`projects` directory component under `root`.
    if let Ok(rel) = file_path.strip_prefix(root) {
        let dir_parts: Vec<&str> = rel
            .parent()
            .into_iter()
            .flat_map(|p| p.components())
            .filter_map(|c| c.as_os_str().to_str())
            .filter(|s| !s.is_empty() && !s.starts_with('.'))
            .collect();
        if let Some(first) = dir_parts.first() {
            if *first == "projects" {
                if let Some(second) = dir_parts.get(1) {
                    return Some((*second).to_string());
                }
            } else {
                return Some((*first).to_string());
            }
        }
    }

    None
}

fn walk_recursive_instructions(
    root: &Path,
    dir: &Path,
    is_root: bool,
    layer: InstructionLayer,
    visited: &mut BTreeSet<PathBuf>,
    out: &mut Vec<RawInstructionMatch>,
) -> Result<()> {
    let canonical = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canonical) {
        return Ok(());
    }

    let mut entries = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in rd.flatten() {
        entries.push(entry.path());
    }
    entries.sort();

    for path in entries {
        if path.is_file() && is_candidate_instruction_file(&path) {
            if let Ok(id) = strip_instruction_stem(&path) {
                let package_name = if layer == InstructionLayer::Project {
                    infer_project_folder_from_path(root, &path)
                } else {
                    None
                };
                out.push(RawInstructionMatch {
                    source_path: path,
                    preferred_id: id,
                    package_name,
                });
            }
        } else if path.is_dir() {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if should_skip_dir(name, false, false) {
                continue;
            }
            if is_root && name == "skills" {
                continue;
            }
            walk_recursive_instructions(root, &path, false, layer, visited, out)?;
        }
    }
    Ok(())
}

fn discover_instructions_stow(
    root: &Path,
    layer: InstructionLayer,
) -> Result<Vec<RawInstructionMatch>> {
    let mut out = Vec::new();
    let preferred_subdir = match layer {
        InstructionLayer::Global => root.join("instructions"),
        InstructionLayer::Repo => root.join("repo-instructions"),
        InstructionLayer::Project => root.join("projects"),
    };

    let scan_base = if preferred_subdir.is_dir() {
        preferred_subdir
    } else {
        root.to_path_buf()
    };

    // Case 1: scan_base itself is a Stow package (contains .github/instructions/ etc.)
    let base_pkg_name = if layer == InstructionLayer::Project {
        scan_base
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty() && *s != "projects")
    } else {
        None
    };
    collect_instructions_in_stow_package(&scan_base, base_pkg_name, layer, &mut out)?;
    if !out.is_empty() {
        return Ok(out);
    }

    // Case 2: scan_base contains Stow packages (<pkg>/.github/instructions/*.md)
    let mut entries = Vec::new();
    for entry in fs::read_dir(&scan_base)? {
        let p = entry?.path();
        if p.is_dir() {
            entries.push(p);
        }
    }
    entries.sort();

    for pkg_dir in entries {
        let pkg_name = pkg_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        if pkg_name.is_empty() || should_skip_dir(&pkg_name, false, false) {
            continue;
        }
        collect_instructions_in_stow_package(&pkg_dir, Some(&pkg_name), layer, &mut out)?;
    }

    Ok(out)
}

fn collect_instructions_in_stow_package(
    pkg_dir: &Path,
    pkg_name: Option<&str>,
    layer: InstructionLayer,
    out: &mut Vec<RawInstructionMatch>,
) -> Result<()> {
    for rel_segments in STOW_INSTRUCTION_CONTAINERS {
        let mut container = pkg_dir.to_path_buf();
        for seg in *rel_segments {
            container.push(seg);
        }
        if !container.is_dir() {
            continue;
        }
        let files = sorted_markdown_files(&container)?;
        if files.is_empty() {
            continue;
        }
        // For Repo layer, a package represents one repo ID (e.g. repo-instructions/<repo>/...).
        if layer == InstructionLayer::Repo {
            if let Some(pkg) = pkg_name {
                if files.len() == 1 {
                    out.push(RawInstructionMatch {
                        source_path: files[0].clone(),
                        preferred_id: sanitize_id(pkg),
                        package_name: Some(pkg.to_string()),
                    });
                } else {
                    out.push(RawInstructionMatch {
                        source_path: container,
                        preferred_id: sanitize_id(pkg),
                        package_name: Some(pkg.to_string()),
                    });
                }
                continue;
            }
        }

        for file in &files {
            // For Project layer, keep the file's own instruction stem as the ID and preserve
            // `pkg_name` (the project folder) for project matching.
            let preferred_id = if layer == InstructionLayer::Project {
                strip_instruction_stem(file).unwrap_or_else(|_| "instruction".into())
            } else if files.len() == 1 {
                pkg_name
                    .map(sanitize_id)
                    .filter(|s| validate_id(s).is_ok())
                    .unwrap_or_else(|| {
                        strip_instruction_stem(file).unwrap_or_else(|_| "instruction".into())
                    })
            } else {
                strip_instruction_stem(file).unwrap_or_else(|_| "instruction".into())
            };
            out.push(RawInstructionMatch {
                source_path: file.clone(),
                preferred_id,
                package_name: pkg_name.map(str::to_string),
            });
        }
    }
    Ok(())
}

fn finalize_project_instruction_candidates(
    root: &Path,
    raw_matches: Vec<RawInstructionMatch>,
    projects: &[ProjectProfile],
    existing_by_project: &BTreeMap<String, BTreeSet<String>>,
) -> Result<Vec<InstructionScanCandidate>> {
    let mut seen_paths = BTreeSet::new();
    let mut used_ids_by_bucket: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    let mut candidates = Vec::new();

    for m in raw_matches {
        let canonical = fs::canonicalize(&m.source_path).unwrap_or_else(|_| m.source_path.clone());
        if !seen_paths.insert(canonical) {
            continue;
        }

        let matched = m
            .package_name
            .as_deref()
            .and_then(|folder| match_project_by_folder_name(projects, folder));
        let bucket_key = matched
            .as_ref()
            .map(|(p, _)| format!("proj:{}", p.id))
            .unwrap_or_else(|| {
                format!(
                    "unmatched:{}",
                    m.package_name.as_deref().unwrap_or_default()
                )
            });
        let used_ids = used_ids_by_bucket.entry(bucket_key).or_default();
        let id = allocate_unique_id(&m.preferred_id, None, used_ids);

        let content = if m.source_path.is_dir() {
            read_merged_markdown_files(&m.source_path).unwrap_or_default()
        } else {
            fs::read_to_string(&m.source_path).unwrap_or_default()
        };
        let line_count = content.lines().count();
        let preview = build_markdown_preview(&content);
        let file_name = m
            .source_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&id)
            .to_string();
        let relative_path = m
            .source_path
            .strip_prefix(root)
            .map(path_to_posix)
            .unwrap_or_else(|_| m.source_path.to_string_lossy().to_string());

        let (target_project_id, target_project_name, matched_workspace_folder, already_exists) =
            if let Some((proj, ws_folder)) = matched {
                let exists = existing_by_project
                    .get(&proj.id)
                    .map(|set| set.contains(&id))
                    .unwrap_or(false);
                (
                    Some(proj.id.clone()),
                    Some(proj.name.clone()),
                    ws_folder,
                    exists,
                )
            } else {
                (None, None, None, false)
            };

        candidates.push(InstructionScanCandidate {
            already_exists,
            id,
            file_name,
            source_path: m.source_path.to_string_lossy().to_string(),
            relative_path,
            package_name: m.package_name,
            preview,
            line_count,
            target_project_id,
            target_project_name,
            matched_workspace_folder,
        });
    }

    candidates.sort_by(|a, b| {
        b.target_project_id
            .is_some()
            .cmp(&a.target_project_id.is_some())
            .then_with(|| a.package_name.cmp(&b.package_name))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(candidates)
}

fn finalize_instruction_candidates(
    root: &Path,
    raw_matches: Vec<RawInstructionMatch>,
    existing_ids: &BTreeSet<String>,
) -> Result<Vec<InstructionScanCandidate>> {
    let mut seen_paths = BTreeSet::new();
    let mut used_ids = HashSet::new();
    let mut candidates = Vec::new();

    for m in raw_matches {
        let canonical = fs::canonicalize(&m.source_path).unwrap_or_else(|_| m.source_path.clone());
        if !seen_paths.insert(canonical) {
            continue;
        }

        let id = allocate_unique_id(&m.preferred_id, m.package_name.as_deref(), &mut used_ids);
        let content = if m.source_path.is_dir() {
            read_merged_markdown_files(&m.source_path).unwrap_or_default()
        } else {
            fs::read_to_string(&m.source_path).unwrap_or_default()
        };
        let line_count = content.lines().count();
        let preview = build_markdown_preview(&content);
        let file_name = m
            .source_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&id)
            .to_string();
        let relative_path = m
            .source_path
            .strip_prefix(root)
            .map(path_to_posix)
            .unwrap_or_else(|_| m.source_path.to_string_lossy().to_string());

        candidates.push(InstructionScanCandidate {
            already_exists: existing_ids.contains(&id),
            id,
            file_name,
            source_path: m.source_path.to_string_lossy().to_string(),
            relative_path,
            package_name: m.package_name,
            preview,
            line_count,
            target_project_id: None,
            target_project_name: None,
            matched_workspace_folder: None,
        });
    }

    candidates.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(candidates)
}

pub(crate) fn build_markdown_preview(content: &str) -> String {
    let preview: String = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("<!--"))
        .take(2)
        .collect::<Vec<_>>()
        .join(" · ");
    let mut chars = preview.chars();
    let truncated: String = chars.by_ref().take(160).collect();
    if chars.next().is_some() {
        format!("{truncated}…")
    } else {
        truncated
    }
}

/// Scans a directory for MCP package definitions (`mcp.json` / `*.json` with `mcpServers`).
/// - `Stow`: expects `<pkg>/.github/mcp.json` (or `<root>/mcps/<pkg>/.github/mcp.json`) or `<pkg>/mcp.json`.
/// - `Recursive`: recursively searches for `mcp.json` or `*.json` containing a valid `mcpServers` object.
pub fn scan_mcps_dir(
    store: &HelenaStore,
    source_root: impl AsRef<Path>,
    mode: SkillScanMode,
) -> Result<McpScanResult> {
    let root = expand_tilde(source_root.as_ref());
    if !root.is_dir() {
        return Err(HelenaError::NotFound(format!(
            "MCP source directory '{}'",
            root.display()
        )));
    }

    let existing_ids: HashSet<String> = store
        .list_mcps()?
        .into_iter()
        .map(|m| m.id)
        .collect();

    struct RawMcpMatch {
        preferred_id: String,
        package_name: Option<String>,
        source_path: PathBuf,
        description: String,
        server_names: Vec<String>,
    }

    let mut raw_matches: Vec<RawMcpMatch> = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    match mode {
        SkillScanMode::Stow => {
            let search_root = if root.join("mcps").is_dir() {
                root.join("mcps")
            } else {
                root.clone()
            };
            // Also accept a single Stow package passed directly (`<root>/.github/mcp.json`).
            let direct_github = root.join(".github").join("mcp.json");
            if direct_github.is_file() {
                if let Ok(raw) = fs::read_to_string(&direct_github) {
                    if let Ok((desc, servers)) = parse_mcp_json_str(&raw) {
                        if !servers.is_empty() {
                            let pkg = root
                                .file_name()
                                .and_then(|s| s.to_str())
                                .map(sanitize_id)
                                .unwrap_or_else(|| "mcp".into());
                            let canon = fs::canonicalize(&direct_github)
                                .unwrap_or_else(|_| direct_github.clone());
                            if seen_paths.insert(canon) {
                                raw_matches.push(RawMcpMatch {
                                    preferred_id: pkg.clone(),
                                    package_name: Some(pkg),
                                    source_path: direct_github,
                                    description: desc,
                                    server_names: servers.keys().cloned().collect(),
                                });
                            }
                        }
                    }
                }
            }
            for entry in fs::read_dir(&search_root)? {
                let entry = entry?;
                let pkg_dir = entry.path();
                if !pkg_dir.is_dir() {
                    continue;
                }
                let Some(pkg_raw) = pkg_dir.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                if pkg_raw.starts_with('.') || pkg_raw == "archive" {
                    continue;
                }
                let candidate_file = {
                    let p1 = pkg_dir.join(".github").join("mcp.json");
                    let p2 = pkg_dir.join("mcp.json");
                    if p1.is_file() {
                        Some(p1)
                    } else if p2.is_file() {
                        Some(p2)
                    } else {
                        None
                    }
                };
                let Some(mcp_file) = candidate_file else {
                    continue;
                };
                let Ok(raw) = fs::read_to_string(&mcp_file) else {
                    continue;
                };
                let Ok((desc, servers)) = parse_mcp_json_str(&raw) else {
                    continue;
                };
                if servers.is_empty() {
                    continue;
                }
                let canon = fs::canonicalize(&mcp_file).unwrap_or_else(|_| mcp_file.clone());
                if !seen_paths.insert(canon) {
                    continue;
                }
                let pkg_id = sanitize_id(pkg_raw);
                raw_matches.push(RawMcpMatch {
                    preferred_id: pkg_id.clone(),
                    package_name: Some(pkg_raw.to_string()),
                    source_path: mcp_file,
                    description: desc,
                    server_names: servers.keys().cloned().collect(),
                });
            }
        }
        SkillScanMode::Recursive => {
            for entry in WalkDir::new(&root)
                .follow_links(false)
                .max_depth(8)
                .into_iter()
                .filter_entry(|e| {
                    if e.depth() == 0 {
                        return true;
                    }
                    let Some(name) = e.file_name().to_str() else {
                        return false;
                    };
                    if e.file_type().is_dir() {
                        if name == ".github" {
                            return true;
                        }
                        if name.starts_with('.')
                            || matches!(
                                name,
                                "node_modules" | "target" | "dist" | "build" | "archive"
                            )
                        {
                            return false;
                        }
                    }
                    true
                })
                .filter_map(|e| e.ok())
            {
                if !entry.file_type().is_file() {
                    continue;
                }
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                let is_mcp_named = file_name == "mcp.json"
                    || file_name.ends_with(".mcp.json")
                    || path
                        .parent()
                        .and_then(|p| p.file_name())
                        .and_then(|s| s.to_str())
                        == Some("mcps");
                if !is_mcp_named {
                    continue;
                }
                let Ok(raw) = fs::read_to_string(path) else {
                    continue;
                };
                let Ok((desc, servers)) = parse_mcp_json_str(&raw) else {
                    continue;
                };
                if servers.is_empty() {
                    continue;
                }
                let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
                if !seen_paths.insert(canon) {
                    continue;
                }
                let (preferred_id, pkg_name) = derive_mcp_id_from_path(path, &root, &servers);
                raw_matches.push(RawMcpMatch {
                    preferred_id,
                    package_name: pkg_name,
                    source_path: path.to_path_buf(),
                    description: desc,
                    server_names: servers.keys().cloned().collect(),
                });
            }
        }
    }

    raw_matches.sort_by(|a, b| a.source_path.cmp(&b.source_path));
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut candidates = Vec::with_capacity(raw_matches.len());
    for m in raw_matches {
        let id = allocate_unique_id(&m.preferred_id, m.package_name.as_deref(), &mut used_ids);
        let relative_path = m
            .source_path
            .strip_prefix(&root)
            .map(path_to_posix)
            .unwrap_or_else(|_| m.source_path.to_string_lossy().to_string());
        candidates.push(McpScanCandidate {
            already_exists: existing_ids.contains(&id),
            id,
            description: m.description,
            server_names: m.server_names,
            source_path: m.source_path.to_string_lossy().to_string(),
            relative_path,
            package_name: m.package_name,
        });
    }
    candidates.sort_by(|a, b| a.id.cmp(&b.id));

    Ok(McpScanResult {
        source_root: root.to_string_lossy().to_string(),
        mode,
        candidates,
    })
}

pub fn import_mcps_batch(
    store: &HelenaStore,
    items: &[McpImportItem],
    overwrite: bool,
) -> Result<McpBatchImportReport> {
    let mut report = McpBatchImportReport::default();
    for item in items {
        if validate_id(&item.id).is_err() {
            report
                .failed
                .push(format!("{}: invalid MCP package ID", item.id));
            continue;
        }
        if store.get_mcp(&item.id).is_ok() && !overwrite {
            report.skipped.push(item.id.clone());
            continue;
        }
        let path = expand_tilde(Path::new(&item.source_path));
        match fs::read_to_string(&path)
            .map_err(HelenaError::from)
            .and_then(|raw| parse_mcp_json_str(&raw))
            .and_then(|(desc, servers)| store.save_mcp(&item.id, &desc, servers))
        {
            Ok(_) => report.imported.push(item.id.clone()),
            Err(err) => report.failed.push(format!("{}: {err}", item.id)),
        }
    }
    Ok(report)
}

fn derive_mcp_id_from_path(
    path: &Path,
    root: &Path,
    servers: &BTreeMap<String, serde_json::Value>,
) -> (String, Option<String>) {
    let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if file_name == "mcp.json" {
        if let Some(parent) = path.parent() {
            let parent_name = parent.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if parent_name == ".github" {
                if let Some(grand) = parent.parent() {
                    if grand != root {
                        if let Some(gname) = grand.file_name().and_then(|s| s.to_str()) {
                            return (sanitize_id(gname), Some(gname.to_string()));
                        }
                    }
                }
            } else if parent != root && !parent_name.is_empty() {
                return (sanitize_id(parent_name), Some(parent_name.to_string()));
            }
        }
        if let Some(first_server) = servers.keys().next() {
            return (sanitize_id(first_server), None);
        }
        return ("mcp".into(), None);
    }
    let stem = file_name
        .strip_suffix(".mcp.json")
        .or_else(|| file_name.strip_suffix(".json"))
        .unwrap_or("mcp");
    (sanitize_id(stem), None)
}

fn discover_ai_config_mcps(root: &Path) -> Result<Vec<AiConfigScanItem>> {
    let mcps_dir = root.join("mcps");
    if !mcps_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut found = Vec::new();
    for entry in fs::read_dir(mcps_dir)? {
        let entry = entry?;
        let pkg_dir = entry.path();
        if !pkg_dir.is_dir() {
            continue;
        }
        let Some(pkg_name) = pkg_dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if pkg_name.starts_with('.') || pkg_name == "archive" {
            continue;
        }
        let mcp_file = {
            let p1 = pkg_dir.join(".github").join("mcp.json");
            let p2 = pkg_dir.join("mcp.json");
            if p1.is_file() {
                p1
            } else if p2.is_file() {
                p2
            } else {
                continue;
            }
        };
        let Ok(raw) = fs::read_to_string(&mcp_file) else {
            continue;
        };
        let Ok((_, servers)) = parse_mcp_json_str(&raw) else {
            continue;
        };
        if servers.is_empty() {
            continue;
        }
        let id = sanitize_id(pkg_name);
        if validate_id(&id).is_ok() {
            found.push(AiConfigScanItem {
                id,
                source_path: mcp_file.to_string_lossy().to_string(),
            });
        }
    }
    found.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(found)
}
