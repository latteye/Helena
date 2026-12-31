use crate::error::{HelenaError, Result};
use crate::git::{ensure_project_worktrees, WorktreeActionResult};
use crate::model::{AgentClient, InstructionLayer, ProjectProfile, ResolvedSyncMode};
use crate::store::{collect_relative_files, expand_tilde, HelenaStore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const SYNC_MANIFEST_FILE: &str = ".helena-sync.json";
pub const COPILOT_MCP_REL_PATH: &str = ".github/mcp.json";
pub const CODEX_AGENTS_MARKER: &str = "<!-- Managed by Helena (Codex) -->";
pub const LEGACY_AI_SYNC_CODEX_MARKER: &str = "<!-- Managed by ai-sync.sh (Codex) -->";

pub fn is_legacy_ai_sync_agents_md(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    fs::read_to_string(path)
        .map(|content| content.starts_with(LEGACY_AI_SYNC_CODEX_MARKER))
        .unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ManagedEntryKind {
    File,
    Symlink,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedEntry {
    pub kind: ManagedEntryKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symlink_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncManifest {
    pub schema_version: u32,
    pub project_id: String,
    pub library_path: String,
    pub entries: BTreeMap<String, ManagedEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub managed_mcp_servers: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SyncChangeKind {
    Create,
    Update,
    Remove,
    Unchanged,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncChange {
    pub relative_path: String,
    pub kind: SyncChangeKind,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPlan {
    pub project_id: String,
    pub workspace_path: String,
    pub resolved_mode: ResolvedSyncMode,
    pub changes: Vec<SyncChange>,
    pub warnings: Vec<String>,
}

impl SyncPlan {
    pub fn has_conflicts(&self) -> bool {
        self.changes
            .iter()
            .any(|c| c.kind == SyncChangeKind::Conflict)
    }

    pub fn conflicts(&self) -> Vec<&SyncChange> {
        self.changes
            .iter()
            .filter(|c| c.kind == SyncChangeKind::Conflict)
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncApplyResult {
    pub plan: SyncPlan,
    pub worktrees: Vec<WorktreeActionResult>,
}

#[derive(Debug, Clone)]
enum DesiredTarget {
    Symlink { source: PathBuf },
    GeneratedFile { content: Vec<u8> },
    CopiedFile { source: PathBuf },
}

pub fn plan_sync(
    store: &HelenaStore,
    project_id: &str,
    workspace_override: Option<&Path>,
) -> Result<SyncPlan> {
    let project = store.get_project(project_id)?;
    let workspace = resolve_workspace_path(&project, workspace_override)?;
    let config = store.load_config()?;
    let mode = project
        .sync_mode
        .unwrap_or(config.default_sync_mode)
        .resolve();

    let (desired, mut warnings) = compute_desired_targets(store, &project, mode)?;
    let manifest = load_manifest(&workspace)?;
    let mut changes = diff_against_workspace(&workspace, &desired, manifest.as_ref())?;
    let mcp_plan = plan_mcp_sync(store, &project, &workspace, manifest.as_ref(), &mut warnings)?;
    if let Some(mcp_change) = mcp_plan.change {
        changes.push(mcp_change);
        changes.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    }

    Ok(SyncPlan {
        project_id: project.id,
        workspace_path: workspace.to_string_lossy().to_string(),
        resolved_mode: mode,
        changes,
        warnings,
    })
}

pub fn apply_sync(
    store: &HelenaStore,
    project_id: &str,
    workspace_override: Option<&Path>,
    provision_worktrees: bool,
) -> Result<SyncApplyResult> {
    let project = store.get_project(project_id)?;
    let workspace = resolve_workspace_path(&project, workspace_override)?;
    fs::create_dir_all(&workspace)?;

    let config = store.load_config()?;
    let mode = project
        .sync_mode
        .unwrap_or(config.default_sync_mode)
        .resolve();

    let (desired, mut warnings) = compute_desired_targets(store, &project, mode)?;
    let manifest = load_manifest(&workspace)?;
    let mut changes = diff_against_workspace(&workspace, &desired, manifest.as_ref())?;
    let mcp_plan = plan_mcp_sync(store, &project, &workspace, manifest.as_ref(), &mut warnings)?;
    if let Some(mcp_change) = mcp_plan.change.clone() {
        changes.push(mcp_change);
        changes.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    }

    let plan = SyncPlan {
        project_id: project.id.clone(),
        workspace_path: workspace.to_string_lossy().to_string(),
        resolved_mode: mode,
        changes,
        warnings,
    };

    if plan.has_conflicts() {
        let paths = plan
            .conflicts()
            .into_iter()
            .map(|c| c.relative_path.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(HelenaError::Conflict(format!(
            "cannot apply sync due to conflicts with unmanaged or modified files: {paths}"
        )));
    }

    let mut current_entries: BTreeMap<String, ManagedEntry> = manifest
        .as_ref()
        .map(|m| m.entries.clone())
        .unwrap_or_default();
    let unchanged_set: std::collections::BTreeSet<&str> = plan
        .changes
        .iter()
        .filter(|c| c.kind == SyncChangeKind::Unchanged)
        .map(|c| c.relative_path.as_str())
        .collect();

    // Apply removals first so stale managed entries are cleared cleanly.
    for change in &plan.changes {
        if change.kind == SyncChangeKind::Remove && change.relative_path != COPILOT_MCP_REL_PATH {
            let full = safe_workspace_join(&workspace, &change.relative_path)?;
            remove_path_if_exists(&full)?;
            prune_empty_parents(&full, &workspace);
            current_entries.remove(&change.relative_path);
        }
    }

    let prev_managed_mcps = manifest
        .as_ref()
        .map(|m| m.managed_mcp_servers.clone())
        .unwrap_or_default();
    let mut current_managed_mcps = prev_managed_mcps;

    let mut new_entries = BTreeMap::new();
    let apply_res: Result<()> = (|| {
        for (rel, target) in &desired {
            let full = safe_workspace_join(&workspace, rel)?;
            if unchanged_set.contains(rel.as_str()) {
                if let Some(existing) = current_entries.get(rel) {
                    new_entries.insert(rel.clone(), existing.clone());
                    continue;
                }
            }
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)?;
                ensure_no_symlink_ancestors(&workspace, parent)?;
            }

            let managed_entry = match target {
                DesiredTarget::Symlink { source } => {
                    remove_path_if_exists(&full)?;
                    create_file_symlink(source, &full)?;
                    ManagedEntry {
                        kind: ManagedEntryKind::Symlink,
                        sha256: None,
                        symlink_target: Some(source.to_string_lossy().to_string()),
                    }
                }
                DesiredTarget::CopiedFile { source } => {
                    let bytes = fs::read(source)?;
                    let hash = sha256_hex(&bytes);
                    remove_path_if_exists(&full)?;
                    fs::write(&full, &bytes)?;
                    ManagedEntry {
                        kind: ManagedEntryKind::File,
                        sha256: Some(hash),
                        symlink_target: None,
                    }
                }
                DesiredTarget::GeneratedFile { content } => {
                    let hash = sha256_hex(content);
                    remove_path_if_exists(&full)?;
                    fs::write(&full, content)?;
                    ManagedEntry {
                        kind: ManagedEntryKind::File,
                        sha256: Some(hash),
                        symlink_target: None,
                    }
                }
            };
            current_entries.insert(rel.clone(), managed_entry.clone());
            new_entries.insert(rel.clone(), managed_entry);
        }

        apply_mcp_sync_plan(&workspace, &mcp_plan)?;
        current_managed_mcps = mcp_plan.next_managed_servers.clone();
        Ok(())
    })();

    if let Err(err) = apply_res {
        // Persist whatever entries were already updated/removed so Helena never loses ownership tracking.
        let partial_manifest = SyncManifest {
            schema_version: 1,
            project_id: project.id.clone(),
            library_path: store.root().to_string_lossy().to_string(),
            entries: current_entries,
            managed_mcp_servers: current_managed_mcps,
        };
        let _ = save_manifest(&workspace, &partial_manifest);
        return Err(err);
    }

    let next_manifest = SyncManifest {
        schema_version: 1,
        project_id: project.id.clone(),
        library_path: store.root().to_string_lossy().to_string(),
        entries: new_entries,
        managed_mcp_servers: mcp_plan.next_managed_servers,
    };
    save_manifest(&workspace, &next_manifest)?;

    let worktrees = if provision_worktrees {
        ensure_project_worktrees(store, &project, &workspace)?
    } else {
        Vec::new()
    };

    Ok(SyncApplyResult { plan, worktrees })
}

pub fn remove_sync(workspace_dir: impl AsRef<Path>) -> Result<SyncPlan> {
    let workspace = expand_tilde(workspace_dir.as_ref());
    let Some(manifest) = load_manifest(&workspace)? else {
        return Ok(SyncPlan {
            project_id: String::new(),
            workspace_path: workspace.to_string_lossy().to_string(),
            resolved_mode: ResolvedSyncMode::Copy,
            changes: Vec::new(),
            warnings: vec!["No Helena sync manifest found in workspace.".into()],
        });
    };

    let mut changes = Vec::new();
    let mut remaining = BTreeMap::new();

    for (rel, entry) in &manifest.entries {
        let full = safe_workspace_join(&workspace, rel)?;
        if fs::symlink_metadata(&full).is_err() {
            continue;
        }
        if is_entry_still_owned(&full, rel, entry)? {
            remove_path_if_exists(&full)?;
            prune_empty_parents(&full, &workspace);
            changes.push(SyncChange {
                relative_path: rel.clone(),
                kind: SyncChangeKind::Remove,
                detail: "Removed Helena-managed file".into(),
            });
        } else {
            remaining.insert(rel.clone(), entry.clone());
            changes.push(SyncChange {
                relative_path: rel.clone(),
                kind: SyncChangeKind::Conflict,
                detail: "Preserved file because it was modified outside Helena".into(),
            });
        }
    }

    let remaining_mcps = remove_managed_mcps(&workspace, &manifest.managed_mcp_servers, &mut changes)?;

    if remaining.is_empty() && remaining_mcps.is_empty() {
        let manifest_path = workspace.join(SYNC_MANIFEST_FILE);
        if manifest_path.exists() {
            fs::remove_file(manifest_path)?;
        }
    } else {
        let updated = SyncManifest {
            entries: remaining,
            managed_mcp_servers: remaining_mcps,
            ..manifest.clone()
        };
        save_manifest(&workspace, &updated)?;
    }

    Ok(SyncPlan {
        project_id: manifest.project_id,
        workspace_path: workspace.to_string_lossy().to_string(),
        resolved_mode: ResolvedSyncMode::Copy,
        changes,
        warnings: Vec::new(),
    })
}

fn resolve_workspace_path(
    project: &ProjectProfile,
    workspace_override: Option<&Path>,
) -> Result<PathBuf> {
    if let Some(path) = workspace_override {
        return Ok(expand_tilde(path));
    }
    let Some(raw) = project
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Err(HelenaError::InvalidInput(format!(
            "project '{}' has no workspace_path configured",
            project.id
        )));
    };
    Ok(expand_tilde(Path::new(raw)))
}

fn compute_desired_targets(
    store: &HelenaStore,
    project: &ProjectProfile,
    mode: ResolvedSyncMode,
) -> Result<(BTreeMap<String, DesiredTarget>, Vec<String>)> {
    let mut desired = BTreeMap::new();
    let mut warnings = Vec::new();
    let resolved_instructions = store.resolve_project_instructions(project)?;

    let make_source_target = |source: PathBuf| match mode {
        ResolvedSyncMode::Symlink => DesiredTarget::Symlink { source },
        ResolvedSyncMode::Copy => DesiredTarget::CopiedFile { source },
    };

    for client in &project.clients {
        match client {
            AgentClient::GithubCopilot => {
                for skill_id in &project.skills {
                    let skill_dir = store.skill_dir(skill_id)?;
                    if !skill_dir.join("SKILL.md").is_file() {
                        warnings.push(format!("Selected skill '{skill_id}' was not found in library."));
                        continue;
                    }
                    for rel_file in collect_relative_files(&skill_dir)? {
                        let target_rel = format!(".github/skills/{skill_id}/{rel_file}");
                        let source = skill_dir.join(validate_manifest_rel_path(&rel_file)?);
                        desired.insert(target_rel, make_source_target(source));
                    }
                }

                for doc in &resolved_instructions {
                    if doc.content.trim().is_empty() {
                        continue;
                    }
                    let prefix = match doc.layer {
                        InstructionLayer::Global => "global",
                        InstructionLayer::Repo => "repo",
                        InstructionLayer::Project => "project",
                    };
                    let target_rel =
                        format!(".github/instructions/{prefix}-{}.instructions.md", doc.id);
                    desired.insert(target_rel, make_source_target(PathBuf::from(&doc.path)));
                }
            }
            AgentClient::Codex => {
                for skill_id in &project.skills {
                    let skill_dir = store.skill_dir(skill_id)?;
                    if !skill_dir.join("SKILL.md").is_file() {
                        warnings.push(format!("Selected skill '{skill_id}' was not found in library."));
                        continue;
                    }
                    for rel_file in collect_relative_files(&skill_dir)? {
                        let target_rel = format!(".agents/skills/{skill_id}/{rel_file}");
                        let source = skill_dir.join(validate_manifest_rel_path(&rel_file)?);
                        desired.insert(target_rel, make_source_target(source));
                    }
                }

                let agents_md = render_codex_agents_md(project, &resolved_instructions);
                desired.insert(
                    "AGENTS.md".to_string(),
                    DesiredTarget::GeneratedFile {
                        content: agents_md.into_bytes(),
                    },
                );
            }
        }
    }

    Ok((desired, warnings))
}

pub(crate) fn render_codex_agents_md(
    project: &ProjectProfile,
    instructions: &[crate::model::InstructionDoc],
) -> String {
    let mut out = String::new();
    out.push_str(CODEX_AGENTS_MARKER);
    out.push('\n');
    out.push_str(&format!(
        "<!-- Project: {} | Edit instruction sources in Helena, not this generated file. -->\n",
        project.id
    ));

    let mut non_empty = 0;
    for doc in instructions {
        let trimmed = doc.content.trim();
        if trimmed.is_empty() {
            continue;
        }
        non_empty += 1;
        let layer_name = match doc.layer {
            InstructionLayer::Global => "global",
            InstructionLayer::Repo => "repo",
            InstructionLayer::Project => "project",
        };
        out.push_str(&format!(
            "\n<!-- Source: {layer_name}/{} -->\n{}\n",
            doc.id, trimmed
        ));
    }

    if non_empty == 0 {
        out.push_str("\n<!-- No non-empty instructions configured for this project yet. -->\n");
    }

    out
}

fn diff_against_workspace(
    workspace: &Path,
    desired: &BTreeMap<String, DesiredTarget>,
    manifest: Option<&SyncManifest>,
) -> Result<Vec<SyncChange>> {
    let mut changes = Vec::new();
    let prev_entries = manifest.map(|m| &m.entries);

    for (rel, target) in desired {
        let full = safe_workspace_join(workspace, rel)?;
        let meta = fs::symlink_metadata(&full);
        let prev = prev_entries.and_then(|e| e.get(rel));

        match meta {
            Err(_) => changes.push(SyncChange {
                relative_path: rel.clone(),
                kind: SyncChangeKind::Create,
                detail: describe_target(target),
            }),
            Ok(_) => {
                let owned = match prev {
                    Some(entry) => is_entry_still_owned(&full, rel, entry)?,
                    None => is_codex_agents_marker_owned(&full, rel)?,
                };
                if !owned {
                    changes.push(SyncChange {
                        relative_path: rel.clone(),
                        kind: SyncChangeKind::Conflict,
                        detail: "Existing unmanaged or externally modified file would be overwritten"
                            .into(),
                    });
                } else if target_matches_disk(&full, target)? {
                    changes.push(SyncChange {
                        relative_path: rel.clone(),
                        kind: SyncChangeKind::Unchanged,
                        detail: "Already up to date".into(),
                    });
                } else {
                    changes.push(SyncChange {
                        relative_path: rel.clone(),
                        kind: SyncChangeKind::Update,
                        detail: describe_target(target),
                    });
                }
            }
        }
    }

    if let Some(entries) = prev_entries {
        for (rel, entry) in entries {
            if desired.contains_key(rel) {
                continue;
            }
            let full = safe_workspace_join(workspace, rel)?;
            if fs::symlink_metadata(&full).is_err() {
                continue;
            }
            if is_entry_still_owned(&full, rel, entry)? {
                changes.push(SyncChange {
                    relative_path: rel.clone(),
                    kind: SyncChangeKind::Remove,
                    detail: "Stale Helena-managed file".into(),
                });
            } else {
                changes.push(SyncChange {
                    relative_path: rel.clone(),
                    kind: SyncChangeKind::Conflict,
                    detail: "Stale file was modified externally; will not delete automatically"
                        .into(),
                });
            }
        }
    }

    changes.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(changes)
}

fn describe_target(target: &DesiredTarget) -> String {
    match target {
        DesiredTarget::Symlink { source } => format!("Symlink -> {}", source.display()),
        DesiredTarget::CopiedFile { source } => format!("Managed copy <- {}", source.display()),
        DesiredTarget::GeneratedFile { .. } => "Generated managed file".into(),
    }
}

fn is_codex_agents_marker_owned(path: &Path, rel: &str) -> Result<bool> {
    if rel != "AGENTS.md" {
        return Ok(false);
    }
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Ok(false);
    }
    let text = fs::read_to_string(path).unwrap_or_default();
    Ok(text.lines().next().map(str::trim) == Some(CODEX_AGENTS_MARKER))
}

fn is_entry_still_owned(path: &Path, rel: &str, entry: &ManagedEntry) -> Result<bool> {
    let meta = fs::symlink_metadata(path)?;
    match entry.kind {
        ManagedEntryKind::Symlink => {
            if !meta.file_type().is_symlink() {
                return Ok(false);
            }
            let current = fs::read_link(path)?;
            Ok(entry
                .symlink_target
                .as_deref()
                .map(|expected| current == Path::new(expected))
                .unwrap_or(false))
        }
        ManagedEntryKind::File => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Ok(false);
            }
            if is_codex_agents_marker_owned(path, rel)? {
                return Ok(true);
            }
            let bytes = fs::read(path)?;
            let current_hash = sha256_hex(&bytes);
            Ok(entry.sha256.as_deref() == Some(current_hash.as_str()))
        }
    }
}

fn target_matches_disk(path: &Path, target: &DesiredTarget) -> Result<bool> {
    let meta = fs::symlink_metadata(path)?;
    match target {
        DesiredTarget::Symlink { source } => {
            if !meta.file_type().is_symlink() {
                return Ok(false);
            }
            Ok(fs::read_link(path)? == *source)
        }
        DesiredTarget::CopiedFile { source } => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Ok(false);
            }
            let src_bytes = fs::read(source)?;
            let dst_bytes = fs::read(path)?;
            Ok(src_bytes == dst_bytes)
        }
        DesiredTarget::GeneratedFile { content } => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Ok(false);
            }
            let dst_bytes = fs::read(path)?;
            Ok(dst_bytes == *content)
        }
    }
}

fn load_manifest(workspace: &Path) -> Result<Option<SyncManifest>> {
    let path = workspace.join(SYNC_MANIFEST_FILE);
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return Ok(None);
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(HelenaError::InvalidInput(format!(
            "refusing to read unsafe sync manifest at {}",
            path.display()
        )));
    }
    let raw = fs::read_to_string(&path)?;
    let manifest: SyncManifest = serde_json::from_str(&raw)?;
    for rel in manifest.entries.keys() {
        validate_manifest_rel_path(rel)?;
    }
    Ok(Some(manifest))
}

fn save_manifest(workspace: &Path, manifest: &SyncManifest) -> Result<()> {
    let path = workspace.join(SYNC_MANIFEST_FILE);
    let json = serde_json::to_string_pretty(manifest)?;
    let tmp = workspace.join(format!(
        "{SYNC_MANIFEST_FILE}.tmp-{}",
        std::process::id()
    ));
    fs::write(&tmp, format!("{json}\n"))?;
    #[cfg(windows)]
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path)?;
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn validate_manifest_rel_path(rel: &str) -> Result<PathBuf> {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.contains('\\')
        || rel.contains('\0')
    {
        return Err(HelenaError::InvalidInput(format!(
            "invalid sync manifest relative path: '{rel}'"
        )));
    }
    let mut out = PathBuf::new();
    for segment in rel.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment.contains(':') {
            return Err(HelenaError::InvalidInput(format!(
                "unsafe segment in sync manifest relative path: '{rel}'"
            )));
        }
        out.push(segment);
    }
    if out.as_os_str().is_empty()
        || !out
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err(HelenaError::InvalidInput(format!(
            "invalid sync manifest relative path: '{rel}'"
        )));
    }
    Ok(out)
}

fn ensure_no_symlink_ancestors(workspace: &Path, dir: &Path) -> Result<()> {
    let Ok(rel) = dir.strip_prefix(workspace) else {
        return Err(HelenaError::InvalidInput(format!(
            "target directory '{}' escapes workspace '{}'",
            dir.display(),
            workspace.display()
        )));
    };
    let mut cur = workspace.to_path_buf();
    for comp in rel.components() {
        let std::path::Component::Normal(seg) = comp else {
            return Err(HelenaError::InvalidInput(format!(
                "non-normal component inside workspace path '{}'",
                dir.display()
            )));
        };
        cur.push(seg);
        if let Ok(meta) = fs::symlink_metadata(&cur) {
            if meta.file_type().is_symlink() {
                return Err(HelenaError::InvalidInput(format!(
                    "refusing to traverse symlinked directory '{}' inside workspace",
                    cur.display()
                )));
            }
        }
    }
    Ok(())
}

fn safe_workspace_join(workspace: &Path, rel: &str) -> Result<PathBuf> {
    let rel_path = validate_manifest_rel_path(rel)?;
    let full = workspace.join(&rel_path);
    if let Some(parent) = full.parent() {
        ensure_no_symlink_ancestors(workspace, parent)?;
    }
    Ok(full)
}

fn remove_path_if_exists(path: &Path) -> Result<()> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            if let Err(err) = fs::remove_file(path) {
                #[cfg(windows)]
                {
                    fs::remove_dir(path)?;
                    return Ok(());
                }
                #[cfg(not(windows))]
                return Err(err.into());
            }
        } else if meta.file_type().is_dir() {
            fs::remove_dir_all(path)?;
        } else {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn prune_empty_parents(path: &Path, stop_at: &Path) {
    let mut current = path.parent();
    while let Some(dir) = current {
        if dir == stop_at || !dir.starts_with(stop_at) {
            break;
        }
        let is_empty = fs::read_dir(dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);
        if !is_empty {
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        current = dir.parent();
    }
}

#[cfg(unix)]
fn create_file_symlink(src: &Path, dst: &Path) -> Result<()> {
    std::os::unix::fs::symlink(src, dst)?;
    Ok(())
}

#[cfg(windows)]
fn create_file_symlink(src: &Path, dst: &Path) -> Result<()> {
    std::os::windows::fs::symlink_file(src, dst)?;
    Ok(())
}

// --- Safe Non-Destructive `.github/mcp.json` Merge ---

#[derive(Debug, Clone)]
enum McpWriteAction {
    None,
    Write(String),
    DeleteFile,
}

#[derive(Debug, Clone)]
struct McpSyncPlan {
    change: Option<SyncChange>,
    action: McpWriteAction,
    next_managed_servers: Vec<String>,
}

fn plan_mcp_sync(
    store: &HelenaStore,
    project: &ProjectProfile,
    workspace: &Path,
    manifest: Option<&SyncManifest>,
    warnings: &mut Vec<String>,
) -> Result<McpSyncPlan> {
    let prev_managed_vec: Vec<String> = manifest
        .map(|m| m.managed_mcp_servers.clone())
        .unwrap_or_default();
    let prev_managed: std::collections::BTreeSet<String> =
        prev_managed_vec.iter().cloned().collect();

    let has_copilot = project.clients.contains(&AgentClient::GithubCopilot);
    let mut desired_servers: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    let mut server_owner: BTreeMap<String, String> = BTreeMap::new();
    let mut duplicate_conflicts: Vec<String> = Vec::new();

    if has_copilot {
        for mcp_id in &project.mcps {
            match store.get_mcp(mcp_id) {
                Ok(pkg) => {
                    for (srv_name, srv_val) in pkg.servers {
                        if let Some(first_pkg) = server_owner.get(&srv_name) {
                            duplicate_conflicts.push(format!(
                                "server '{srv_name}' is defined by both '{first_pkg}' and '{mcp_id}'"
                            ));
                        } else {
                            server_owner.insert(srv_name.clone(), mcp_id.clone());
                            desired_servers.insert(srv_name, srv_val);
                        }
                    }
                }
                Err(_) => {
                    warnings.push(format!(
                        "Selected MCP package '{mcp_id}' was not found in library."
                    ));
                }
            }
        }
    }

    if !duplicate_conflicts.is_empty() {
        return Ok(McpSyncPlan {
            change: Some(SyncChange {
                relative_path: COPILOT_MCP_REL_PATH.into(),
                kind: SyncChangeKind::Conflict,
                detail: format!(
                    "Duplicate MCP server name(s) across selected packages: {}",
                    duplicate_conflicts.join("; ")
                ),
            }),
            action: McpWriteAction::None,
            next_managed_servers: prev_managed_vec,
        });
    }

    if desired_servers.is_empty() && prev_managed.is_empty() {
        return Ok(McpSyncPlan {
            change: None,
            action: McpWriteAction::None,
            next_managed_servers: Vec::new(),
        });
    }

    let full = safe_workspace_join(workspace, COPILOT_MCP_REL_PATH)?;
    let next_managed_servers: Vec<String> = desired_servers.keys().cloned().collect();

    match fs::symlink_metadata(&full) {
        Err(_) => {
            // File does not exist yet
            if desired_servers.is_empty() {
                return Ok(McpSyncPlan {
                    change: None,
                    action: McpWriteAction::None,
                    next_managed_servers: Vec::new(),
                });
            }
            let mut root = serde_json::Map::new();
            let servers_map: serde_json::Map<String, serde_json::Value> = desired_servers
                .into_iter()
                .collect();
            root.insert("mcpServers".into(), serde_json::Value::Object(servers_map));
            let rendered = format!("{}\n", serde_json::to_string_pretty(&root)?);
            Ok(McpSyncPlan {
                change: Some(SyncChange {
                    relative_path: COPILOT_MCP_REL_PATH.into(),
                    kind: SyncChangeKind::Create,
                    detail: format!(
                        "Create .github/mcp.json with {} MCP server(s): {}",
                        next_managed_servers.len(),
                        next_managed_servers.join(", ")
                    ),
                }),
                action: McpWriteAction::Write(rendered),
                next_managed_servers,
            })
        }
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.file_type().is_file() {
                return Ok(McpSyncPlan {
                    change: Some(SyncChange {
                        relative_path: COPILOT_MCP_REL_PATH.into(),
                        kind: SyncChangeKind::Conflict,
                        detail: "Existing .github/mcp.json is a symlink or directory; refusing to overwrite".into(),
                    }),
                    action: McpWriteAction::None,
                    next_managed_servers: prev_managed_vec,
                });
            }

            let raw = fs::read_to_string(&full)?;
            let parsed: serde_json::Value = match serde_json::from_str(&raw) {
                Ok(v) => v,
                Err(err) => {
                    return Ok(McpSyncPlan {
                        change: Some(SyncChange {
                            relative_path: COPILOT_MCP_REL_PATH.into(),
                            kind: SyncChangeKind::Conflict,
                            detail: format!("Existing .github/mcp.json is not valid JSON: {err}"),
                        }),
                        action: McpWriteAction::None,
                        next_managed_servers: prev_managed_vec,
                    });
                }
            };
            let Some(existing_root) = parsed.as_object() else {
                return Ok(McpSyncPlan {
                    change: Some(SyncChange {
                        relative_path: COPILOT_MCP_REL_PATH.into(),
                        kind: SyncChangeKind::Conflict,
                        detail: "Existing .github/mcp.json root must be a JSON object".into(),
                    }),
                    action: McpWriteAction::None,
                    next_managed_servers: prev_managed_vec,
                });
            };

            let existing_servers: serde_json::Map<String, serde_json::Value> =
                match existing_root.get("mcpServers") {
                    None => serde_json::Map::new(),
                    Some(v) => match v.as_object() {
                        Some(m) => m.clone(),
                        None => {
                            return Ok(McpSyncPlan {
                                change: Some(SyncChange {
                                    relative_path: COPILOT_MCP_REL_PATH.into(),
                                    kind: SyncChangeKind::Conflict,
                                    detail: "Existing .github/mcp.json \"mcpServers\" field is not an object".into(),
                                }),
                                action: McpWriteAction::None,
                                next_managed_servers: prev_managed_vec,
                            });
                        }
                    },
                };

            // Detect unmanaged server name collisions.
            let mut unmanaged_collisions: Vec<String> = Vec::new();
            for name in desired_servers.keys() {
                if existing_servers.contains_key(name) && !prev_managed.contains(name) {
                    unmanaged_collisions.push(name.clone());
                }
            }
            if !unmanaged_collisions.is_empty() {
                return Ok(McpSyncPlan {
                    change: Some(SyncChange {
                        relative_path: COPILOT_MCP_REL_PATH.into(),
                        kind: SyncChangeKind::Conflict,
                        detail: format!(
                            "Unmanaged MCP server(s) already exist in .github/mcp.json: {}",
                            unmanaged_collisions.join(", ")
                        ),
                    }),
                    action: McpWriteAction::None,
                    next_managed_servers: prev_managed_vec,
                });
            }

            let mut next_servers = existing_servers.clone();
            for old_name in &prev_managed {
                if !desired_servers.contains_key(old_name) {
                    next_servers.remove(old_name);
                }
            }
            for (name, val) in &desired_servers {
                next_servers.insert(name.clone(), val.clone());
            }

            let has_other_top_level_keys = existing_root.keys().any(|k| k != "mcpServers");
            if next_servers.is_empty() && !has_other_top_level_keys {
                return Ok(McpSyncPlan {
                    change: Some(SyncChange {
                        relative_path: COPILOT_MCP_REL_PATH.into(),
                        kind: SyncChangeKind::Remove,
                        detail: "Remove .github/mcp.json (no managed or unmanaged servers remain)"
                            .into(),
                    }),
                    action: McpWriteAction::DeleteFile,
                    next_managed_servers: Vec::new(),
                });
            }

            let mut next_root = existing_root.clone();
            next_root.insert(
                "mcpServers".into(),
                serde_json::Value::Object(next_servers),
            );

            let prev_sorted: Vec<String> = prev_managed.iter().cloned().collect();
            if &next_root == existing_root && prev_sorted == next_managed_servers {
                return Ok(McpSyncPlan {
                    change: Some(SyncChange {
                        relative_path: COPILOT_MCP_REL_PATH.into(),
                        kind: SyncChangeKind::Unchanged,
                        detail: format!(
                            "{} managed MCP server(s) already up to date",
                            next_managed_servers.len()
                        ),
                    }),
                    action: McpWriteAction::None,
                    next_managed_servers,
                });
            }

            let rendered = format!("{}\n", serde_json::to_string_pretty(&next_root)?);
            let detail = if next_managed_servers.is_empty() {
                "Remove Helena-managed MCP server(s); preserve existing unmanaged entries".into()
            } else {
                format!(
                    "Merge {} MCP server(s) into .github/mcp.json (preserving unmanaged entries): {}",
                    next_managed_servers.len(),
                    next_managed_servers.join(", ")
                )
            };
            Ok(McpSyncPlan {
                change: Some(SyncChange {
                    relative_path: COPILOT_MCP_REL_PATH.into(),
                    kind: SyncChangeKind::Update,
                    detail,
                }),
                action: McpWriteAction::Write(rendered),
                next_managed_servers,
            })
        }
    }
}

fn apply_mcp_sync_plan(workspace: &Path, plan: &McpSyncPlan) -> Result<()> {
    let full = safe_workspace_join(workspace, COPILOT_MCP_REL_PATH)?;
    match &plan.action {
        McpWriteAction::None => Ok(()),
        McpWriteAction::Write(content) => {
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)?;
                ensure_no_symlink_ancestors(workspace, parent)?;
            }
            fs::write(&full, content)?;
            Ok(())
        }
        McpWriteAction::DeleteFile => {
            remove_path_if_exists(&full)?;
            prune_empty_parents(&full, workspace);
            Ok(())
        }
    }
}

fn remove_managed_mcps(
    workspace: &Path,
    managed_servers: &[String],
    changes: &mut Vec<SyncChange>,
) -> Result<Vec<String>> {
    if managed_servers.is_empty() {
        return Ok(Vec::new());
    }
    let full = safe_workspace_join(workspace, COPILOT_MCP_REL_PATH)?;
    let Ok(meta) = fs::symlink_metadata(&full) else {
        return Ok(Vec::new());
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        changes.push(SyncChange {
            relative_path: COPILOT_MCP_REL_PATH.into(),
            kind: SyncChangeKind::Conflict,
            detail: "Preserved .github/mcp.json because it is not a regular file".into(),
        });
        return Ok(managed_servers.to_vec());
    }

    let raw = fs::read_to_string(&full)?;
    let Ok(mut parsed) = serde_json::from_str::<serde_json::Value>(&raw) else {
        changes.push(SyncChange {
            relative_path: COPILOT_MCP_REL_PATH.into(),
            kind: SyncChangeKind::Conflict,
            detail: "Preserved .github/mcp.json because it could not be parsed as JSON".into(),
        });
        return Ok(managed_servers.to_vec());
    };
    let Some(root) = parsed.as_object_mut() else {
        changes.push(SyncChange {
            relative_path: COPILOT_MCP_REL_PATH.into(),
            kind: SyncChangeKind::Conflict,
            detail: "Preserved .github/mcp.json because root is not a JSON object".into(),
        });
        return Ok(managed_servers.to_vec());
    };

    let mut removed_count = 0usize;
    if let Some(servers_val) = root.get_mut("mcpServers") {
        if let Some(servers_map) = servers_val.as_object_mut() {
            for name in managed_servers {
                if servers_map.remove(name).is_some() {
                    removed_count += 1;
                }
            }
        }
    }

    let servers_empty = root
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .map(|m| m.is_empty())
        .unwrap_or(true);
    let has_other_keys = root.keys().any(|k| k != "mcpServers");

    if servers_empty && !has_other_keys {
        remove_path_if_exists(&full)?;
        prune_empty_parents(&full, workspace);
        changes.push(SyncChange {
            relative_path: COPILOT_MCP_REL_PATH.into(),
            kind: SyncChangeKind::Remove,
            detail: "Removed Helena-managed .github/mcp.json".into(),
        });
    } else if removed_count > 0 {
        let rendered = format!("{}\n", serde_json::to_string_pretty(&parsed)?);
        fs::write(&full, rendered)?;
        changes.push(SyncChange {
            relative_path: COPILOT_MCP_REL_PATH.into(),
            kind: SyncChangeKind::Update,
            detail: format!(
                "Removed {removed_count} Helena-managed MCP server(s); preserved unmanaged entries"
            ),
        });
    }

    Ok(Vec::new())
}
