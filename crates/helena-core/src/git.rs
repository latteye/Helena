use crate::error::{HelenaError, Result};
use crate::model::{ProjectProfile, ProjectRepoBinding};
use crate::store::{expand_tilde, validate_id, HelenaStore};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WorktreeState {
    Ready,
    Missing,
    Conflict,
    SourceMissing,
    InstructionsOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeStatus {
    pub repo_id: String,
    pub source_path: Option<String>,
    pub worktree_path: String,
    pub state: WorktreeState,
    pub branch: Option<String>,
    pub head_short: Option<String>,
    pub dirty: bool,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeActionResult {
    pub repo_id: String,
    pub worktree_path: String,
    pub action: String,
    pub detail: String,
}

pub fn inspect_project_worktrees(
    store: &HelenaStore,
    project: &ProjectProfile,
    workspace_dir: &Path,
) -> Result<Vec<WorktreeStatus>> {
    let workspace_dir = expand_tilde(workspace_dir);
    let config = store.load_config()?;
    let mut statuses = Vec::new();

    for binding in &project.repos {
        validate_id(&binding.repo_id)?;
        let target_path = workspace_dir.join(&binding.repo_id);
        let target_display = target_path.to_string_lossy().to_string();

        if binding.instructions_only {
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: None,
                worktree_path: target_display,
                state: WorktreeState::InstructionsOnly,
                branch: None,
                head_short: None,
                dirty: false,
                message: "Instructions-only binding (no worktree managed)".into(),
            });
            continue;
        }

        let Some(source_path) = resolve_source_path(&config.repos, binding) else {
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: None,
                worktree_path: target_display,
                state: WorktreeState::SourceMissing,
                branch: None,
                head_short: None,
                dirty: false,
                message: "No local repository path configured in catalog or binding".into(),
            });
            continue;
        };

        let source_display = source_path.to_string_lossy().to_string();
        if !source_path.is_dir() {
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: Some(source_display),
                worktree_path: target_display,
                state: WorktreeState::SourceMissing,
                branch: None,
                head_short: None,
                dirty: false,
                message: "Local source repository directory not found".into(),
            });
            continue;
        }

        let Ok(source_common) = git_common_dir(&source_path) else {
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: Some(source_display),
                worktree_path: target_display,
                state: WorktreeState::SourceMissing,
                branch: None,
                head_short: None,
                dirty: false,
                message: "Configured source path is not a valid Git repository".into(),
            });
            continue;
        };

        if fs::symlink_metadata(&target_path).is_err() {
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: Some(source_display),
                worktree_path: target_display,
                state: WorktreeState::Missing,
                branch: None,
                head_short: None,
                dirty: false,
                message: "Worktree has not been created yet".into(),
            });
            continue;
        }

        if is_matching_worktree(&target_path, &source_common)? {
            let branch = git_current_branch(&target_path).ok();
            let head_short = git_head_short(&target_path).ok();
            let dirty = git_is_dirty(&target_path).unwrap_or(false);
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: Some(source_display),
                worktree_path: target_display,
                state: WorktreeState::Ready,
                branch,
                head_short,
                dirty,
                message: "Linked Git worktree".into(),
            });
        } else {
            statuses.push(WorktreeStatus {
                repo_id: binding.repo_id.clone(),
                source_path: Some(source_display),
                worktree_path: target_display,
                state: WorktreeState::Conflict,
                branch: None,
                head_short: None,
                dirty: false,
                message: "Target path exists and is not a worktree of the configured source repo"
                    .into(),
            });
        }
    }

    Ok(statuses)
}

pub fn ensure_project_worktrees(
    store: &HelenaStore,
    project: &ProjectProfile,
    workspace_dir: &Path,
) -> Result<Vec<WorktreeActionResult>> {
    let workspace_dir = expand_tilde(workspace_dir);
    let config = store.load_config()?;
    let mut results = Vec::new();

    if let Some(branch) = project
        .development_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if branch.starts_with('-') {
            return Err(HelenaError::InvalidInput(format!(
                "Invalid git branch name: '{branch}'"
            )));
        }
        run_git(None, &["check-ref-format", "--branch", branch])?;
    }

    for binding in &project.repos {
        validate_id(&binding.repo_id)?;
        let target_path = workspace_dir.join(&binding.repo_id);
        let target_display = target_path.to_string_lossy().to_string();

        if binding.instructions_only {
            results.push(WorktreeActionResult {
                repo_id: binding.repo_id.clone(),
                worktree_path: target_display,
                action: "skipped".into(),
                detail: "Instructions-only binding".into(),
            });
            continue;
        }

        let Some(source_path) = resolve_source_path(&config.repos, binding) else {
            return Err(HelenaError::Git(format!(
                "repository '{}' has no configured local path",
                binding.repo_id
            )));
        };

        if !source_path.is_dir() {
            return Err(HelenaError::Git(format!(
                "local repository not found for '{}': {}",
                binding.repo_id,
                source_path.display()
            )));
        }

        let source_common = git_common_dir(&source_path)?;

        if fs::symlink_metadata(&target_path).is_ok() {
            if is_matching_worktree(&target_path, &source_common)? {
                results.push(WorktreeActionResult {
                    repo_id: binding.repo_id.clone(),
                    worktree_path: target_display,
                    action: "preserved".into(),
                    detail: "Existing worktree preserved unchanged".into(),
                });
                continue;
            }
            return Err(HelenaError::Conflict(format!(
                "{} exists and is not a worktree of {}",
                target_path.display(),
                source_path.display()
            )));
        }

        let catalog_default = config
            .repos
            .get(&binding.repo_id)
            .and_then(|e| e.default_branch.as_deref());
        let base_ref = resolve_base_ref(&source_path, catalog_default)?;
        let target_str = target_path.to_string_lossy().to_string();

        if let Some(dev_branch) = project
            .development_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let branch_ref = format!("refs/heads/{dev_branch}");
            if git_ref_exists(&source_path, &branch_ref) {
                run_git(Some(&source_path), &["worktree", "add", &target_str, dev_branch])?;
                results.push(WorktreeActionResult {
                    repo_id: binding.repo_id.clone(),
                    worktree_path: target_display,
                    action: "created".into(),
                    detail: format!("Checked out existing local branch '{dev_branch}'"),
                });
            } else {
                run_git(
                    Some(&source_path),
                    &["worktree", "add", "-b", dev_branch, &target_str, &base_ref],
                )?;
                results.push(WorktreeActionResult {
                    repo_id: binding.repo_id.clone(),
                    worktree_path: target_display,
                    action: "created".into(),
                    detail: format!("Created branch '{dev_branch}' from '{base_ref}'"),
                });
            }
        } else {
            run_git(
                Some(&source_path),
                &["worktree", "add", "--detach", &target_str, &base_ref],
            )?;
            results.push(WorktreeActionResult {
                repo_id: binding.repo_id.clone(),
                worktree_path: target_display,
                action: "created".into(),
                detail: format!("Created detached worktree at '{base_ref}'"),
            });
        }
    }

    Ok(results)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitRepoProbe {
    pub path: String,
    pub exists: bool,
    pub is_git_repo: bool,
    pub is_worktree: bool,
    pub source_repo_path: Option<String>,
    pub current_branch: Option<String>,
    pub default_branch: Option<String>,
    pub head_commit: Option<String>,
    pub dirty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredWorkspaceRepo {
    pub folder_name: String,
    pub folder_path: String,
    pub source_repo_path: String,
    pub is_worktree: bool,
    pub current_branch: Option<String>,
    pub default_branch: Option<String>,
    pub head_commit: Option<String>,
    pub dirty: bool,
}

/// Inspect a local filesystem path to check if it is a valid Git repository or linked worktree.
pub fn probe_git_repo(path: impl AsRef<Path>) -> GitRepoProbe {
    let raw = path.as_ref();
    let expanded = expand_tilde(raw);
    let mut probe = GitRepoProbe {
        path: expanded.to_string_lossy().to_string(),
        exists: expanded.is_dir(),
        is_git_repo: false,
        is_worktree: false,
        source_repo_path: None,
        current_branch: None,
        default_branch: None,
        head_commit: None,
        dirty: false,
    };

    if !probe.exists {
        return probe;
    }

    let dot_git = expanded.join(".git");
    let dot_git_is_file = dot_git.is_file();
    let dot_git_is_dir = dot_git.is_dir();
    if !dot_git_is_file && !dot_git_is_dir {
        return probe;
    }

    let Some(common_dir) = fast_git_common_dir(&expanded, dot_git_is_dir, dot_git_is_file)
        .or_else(|| git_common_dir(&expanded).ok())
    else {
        return probe;
    };

    let Ok((current_branch, head_commit, dirty)) = git_status_summary(&expanded) else {
        return probe;
    };

    probe.is_git_repo = true;
    probe.is_worktree = dot_git_is_file;

    let canonical_common = canonical_or_self(&common_dir);
    let source_path = if canonical_common
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n == ".git")
    {
        canonical_common
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| canonical_or_self(&expanded))
    } else {
        canonical_or_self(&expanded)
    };
    probe.source_repo_path = Some(source_path.to_string_lossy().to_string());
    probe.current_branch = current_branch;
    probe.head_commit = head_commit;
    probe.dirty = dirty;
    probe.default_branch = fast_default_branch(
        &canonical_common,
        &source_path,
        probe.head_commit.is_some(),
    );

    probe
}

/// Probe multiple local repository paths concurrently using a bounded worker pool,
/// preserving the input order in the returned vector.
pub fn probe_git_repos_batch(paths: &[String]) -> Vec<GitRepoProbe> {
    if paths.is_empty() {
        return Vec::new();
    }
    if paths.len() == 1 {
        return vec![probe_git_repo(&paths[0])];
    }

    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(paths.len());
    let next_idx = AtomicUsize::new(0);

    let per_worker: Vec<Vec<(usize, GitRepoProbe)>> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            handles.push(scope.spawn(|| {
                let mut local = Vec::new();
                loop {
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= paths.len() {
                        break;
                    }
                    local.push((idx, probe_git_repo(&paths[idx])));
                }
                local
            }));
        }
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_default())
            .collect()
    });

    let mut ordered: Vec<Option<GitRepoProbe>> = vec![None; paths.len()];
    for chunk in per_worker {
        for (idx, probe) in chunk {
            ordered[idx] = Some(probe);
        }
    }
    ordered
        .into_iter()
        .enumerate()
        .map(|(i, p)| p.unwrap_or_else(|| probe_git_repo(&paths[i])))
        .collect()
}

/// Scan immediate child directories of a workspace for Git worktrees and standalone repositories.
pub fn scan_workspace_git_dirs(workspace_dir: &Path) -> Result<Vec<DiscoveredWorkspaceRepo>> {
    if !workspace_dir.is_dir() {
        return Ok(Vec::new());
    }

    let mut candidates: Vec<(String, PathBuf)> = Vec::new();
    for entry in fs::read_dir(workspace_dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        let dot_git = path.join(".git");
        if !dot_git.exists() {
            continue;
        }
        candidates.push((name, path));
    }

    let path_strings: Vec<String> = candidates
        .iter()
        .map(|(_, p)| p.to_string_lossy().to_string())
        .collect();
    let probes = probe_git_repos_batch(&path_strings);

    let mut found = Vec::new();
    for ((name, path), probe) in candidates.into_iter().zip(probes) {
        if !probe.is_git_repo {
            continue;
        }
        let source_repo_path = probe
            .source_repo_path
            .unwrap_or_else(|| path.to_string_lossy().to_string());
        found.push(DiscoveredWorkspaceRepo {
            folder_name: name,
            folder_path: path.to_string_lossy().to_string(),
            source_repo_path,
            is_worktree: probe.is_worktree,
            current_branch: probe.current_branch,
            default_branch: probe.default_branch,
            head_commit: probe.head_commit,
            dirty: probe.dirty,
        });
    }

    found.sort_by(|a, b| a.folder_name.cmp(&b.folder_name));
    Ok(found)
}

fn fast_git_common_dir(
    repo_dir: &Path,
    dot_git_is_dir: bool,
    dot_git_is_file: bool,
) -> Option<PathBuf> {
    let dot_git = repo_dir.join(".git");
    if dot_git_is_dir {
        return dot_git.join("HEAD").is_file().then_some(dot_git);
    }
    if dot_git_is_file {
        let raw = fs::read_to_string(&dot_git).ok()?;
        let line = raw.lines().next()?.trim();
        let gitdir_str = line.strip_prefix("gitdir:")?.trim();
        if gitdir_str.is_empty() {
            return None;
        }
        let gitdir_path = Path::new(gitdir_str);
        let resolved_gitdir = if gitdir_path.is_absolute() {
            gitdir_path.to_path_buf()
        } else {
            repo_dir.join(gitdir_path)
        };
        if !resolved_gitdir.is_dir() {
            return None;
        }
        let commondir_file = resolved_gitdir.join("commondir");
        if commondir_file.is_file() {
            let rel = fs::read_to_string(&commondir_file).ok()?;
            let rel_trimmed = rel.trim();
            if !rel_trimmed.is_empty() {
                let rel_path = Path::new(rel_trimmed);
                let common = if rel_path.is_absolute() {
                    rel_path.to_path_buf()
                } else {
                    resolved_gitdir.join(rel_path)
                };
                if common.is_dir() {
                    return Some(common);
                }
            }
        }
        if resolved_gitdir.join("HEAD").is_file() {
            return Some(resolved_gitdir);
        }
    }
    None
}

fn git_status_summary(repo_dir: &Path) -> Result<(Option<String>, Option<String>, bool)> {
    let out = run_git(Some(repo_dir), &["status", "--porcelain=v2", "--branch"])?;
    let mut head_commit: Option<String> = None;
    let mut raw_branch: Option<String> = None;
    let mut dirty = false;

    for line in out.lines() {
        if let Some(oid) = line.strip_prefix("# branch.oid ") {
            let oid = oid.trim();
            if !oid.is_empty() && oid != "(initial)" {
                head_commit = Some(oid.chars().take(7).collect());
            }
        } else if let Some(head) = line.strip_prefix("# branch.head ") {
            let head = head.trim();
            if !head.is_empty() {
                raw_branch = Some(if head == "(detached)" {
                    "HEAD".to_string()
                } else {
                    head.to_string()
                });
            }
        } else if !line.starts_with('#') && !line.trim().is_empty() {
            dirty = true;
            break;
        }
    }

    let current_branch = if head_commit.is_some() {
        raw_branch
    } else {
        None
    };

    Ok((current_branch, head_commit, dirty))
}

fn fast_default_branch(common_dir: &Path, source_path: &Path, has_head: bool) -> Option<String> {
    if common_dir.join("reftable").exists() {
        return resolve_base_ref(source_path, None)
            .ok()
            .map(|r| r.strip_prefix("refs/heads/").unwrap_or(&r).to_string());
    }
    if common_dir.join("refs/heads/main").is_file() {
        return Some("main".to_string());
    }
    if common_dir.join("refs/heads/master").is_file() {
        return Some("master".to_string());
    }
    if let Ok(packed) = fs::read_to_string(common_dir.join("packed-refs")) {
        let mut has_main = false;
        let mut has_master = false;
        for line in packed.lines() {
            if line.starts_with('#') || line.starts_with('^') {
                continue;
            }
            if let Some(refname) = line.split_whitespace().nth(1) {
                if refname == "refs/heads/main" {
                    has_main = true;
                    break;
                }
                if refname == "refs/heads/master" {
                    has_master = true;
                }
            }
        }
        if has_main {
            return Some("main".to_string());
        }
        if has_master {
            return Some("master".to_string());
        }
    }
    has_head.then(|| "HEAD".to_string())
}

fn resolve_source_path(
    catalog: &std::collections::BTreeMap<String, crate::model::RepoCatalogEntry>,
    binding: &ProjectRepoBinding,
) -> Option<PathBuf> {
    let raw = binding
        .local_path_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            catalog
                .get(&binding.repo_id)
                .map(|e| e.local_path.trim())
                .filter(|s| !s.is_empty())
        })?;
    Some(expand_tilde(Path::new(raw)))
}

fn is_matching_worktree(target_path: &Path, expected_common_dir: &Path) -> Result<bool> {
    let meta = fs::symlink_metadata(target_path)?;
    if meta.file_type().is_symlink() || !target_path.join(".git").is_file() {
        return Ok(false);
    }
    let Ok(existing_common) = git_common_dir(target_path) else {
        return Ok(false);
    };
    Ok(canonical_or_self(&existing_common) == canonical_or_self(expected_common_dir))
}

fn canonical_or_self(p: &Path) -> PathBuf {
    fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

fn git_common_dir(repo_dir: &Path) -> Result<PathBuf> {
    let out = run_git(
        Some(repo_dir),
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    Ok(PathBuf::from(out.trim()))
}

fn resolve_base_ref(repo_dir: &Path, preferred: Option<&str>) -> Result<String> {
    if let Some(branch) = preferred.map(str::trim).filter(|s| !s.is_empty()) {
        let full = format!("refs/heads/{branch}");
        if git_ref_exists(repo_dir, &full) {
            return Ok(full);
        }
    }
    for candidate in ["refs/heads/main", "refs/heads/master"] {
        if git_ref_exists(repo_dir, candidate) {
            return Ok(candidate.to_string());
        }
    }
    if git_ref_exists(repo_dir, "HEAD") {
        return Ok("HEAD".to_string());
    }
    Err(HelenaError::Git(format!(
        "repository {} has no commits (no main, master, or HEAD)",
        repo_dir.display()
    )))
}

fn git_command() -> Command {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn git_ref_exists(repo_dir: &Path, reference: &str) -> bool {
    git_command()
        .arg("-C")
        .arg(repo_dir)
        .args(["show-ref", "--verify", "--quiet", reference])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
        || (reference == "HEAD"
            && git_command()
                .arg("-C")
                .arg(repo_dir)
                .args(["rev-parse", "--verify", "--quiet", "HEAD"])
                .status()
                .map(|s| s.success())
                .unwrap_or(false))
}

fn git_current_branch(repo_dir: &Path) -> Result<String> {
    let out = run_git(Some(repo_dir), &["rev-parse", "--abbrev-ref", "HEAD"])?;
    Ok(out.trim().to_string())
}

fn git_head_short(repo_dir: &Path) -> Result<String> {
    let out = run_git(Some(repo_dir), &["rev-parse", "--short", "HEAD"])?;
    Ok(out.trim().to_string())
}

fn git_is_dirty(repo_dir: &Path) -> Result<bool> {
    let out = run_git(Some(repo_dir), &["status", "--porcelain"])?;
    Ok(!out.trim().is_empty())
}

fn run_git(cwd: Option<&Path>, args: &[&str]) -> Result<String> {
    let mut cmd = git_command();
    if let Some(dir) = cwd {
        cmd.arg("-C").arg(dir);
    }
    cmd.args(args);
    let output = cmd.output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(HelenaError::Git(if stderr.is_empty() {
            format!("git {:?} exited with {}", args, output.status)
        } else {
            stderr
        }));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}
