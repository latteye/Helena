use crate::error::{HelenaError, Result};
use crate::git::{probe_git_repo, scan_workspace_git_dirs};
use crate::store::{expand_tilde, HelenaStore};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

const MAX_FULL_FILE_BYTES: u64 = 1_500_000;
const MAX_UNTRACKED_DIFF_BYTES: u64 = 512_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DiffMode {
    #[default]
    VsBase,
    WorkingTree,
    Committed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewRepoSummary {
    pub id: String,
    pub name: String,
    pub path: String,
    pub branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_url: Option<String>,
    pub default_base_ref: String,
    pub available_refs: Vec<String>,
    pub ahead: usize,
    pub behind: usize,
    pub modified_count: usize,
    pub untracked_count: usize,
    pub is_worktree: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffFileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Untracked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffFileEntry {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: DiffFileStatus,
    pub additions: usize,
    pub deletions: usize,
    pub binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoDiffSummary {
    pub repo_path: String,
    pub mode: DiffMode,
    pub base_ref: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_base_sha: Option<String>,
    pub total_additions: usize,
    pub total_deletions: usize,
    pub files: Vec<DiffFileEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffLineKind {
    Context,
    Add,
    Del,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffLine {
    pub kind: DiffLineKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_line: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileDiffDetail {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: DiffFileStatus,
    pub binary: bool,
    pub truncated: bool,
    pub additions: usize,
    pub deletions: usize,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FullFileContent {
    pub path: String,
    pub content: String,
    pub line_count: usize,
    pub language: String,
    pub binary: bool,
    pub truncated: bool,
    pub from_base_ref: bool,
    /// 1-based line numbers added or modified in the active diff mode.
    pub changed_lines: Vec<u32>,
}

fn run_git_bytes(repo_path: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .arg("-C")
        .arg(repo_path)
        .args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output()
}

fn run_git_stdout(repo_path: &Path, args: &[&str]) -> Option<String> {
    let out = run_git_bytes(repo_path, args).ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        None
    }
}

fn validate_git_ref_name(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains("..")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(HelenaError::InvalidInput(format!(
            "Invalid git reference: '{raw}'"
        )));
    }
    Ok(trimmed.to_string())
}

enum SafeRepoFile {
    Regular { path: PathBuf },
    Symlink { target_display: String },
    Missing,
}

/// Resolves `repo_path.join(rel)` without ever following symlinks outside `repo_path`.
fn inspect_safe_repo_file(repo_path: &Path, rel: &Path) -> Result<SafeRepoFile> {
    let canon_repo = fs::canonicalize(repo_path)?;
    let full_path = repo_path.join(rel);

    // Ensure no existing ancestor directory is a symlink escaping the repository root.
    let mut cur = repo_path.to_path_buf();
    if let Some(parent) = rel.parent() {
        for comp in parent.components() {
            let Component::Normal(seg) = comp else {
                return Err(HelenaError::InvalidInput(format!(
                    "Invalid relative path: {}",
                    rel.display()
                )));
            };
            cur.push(seg);
            if let Ok(meta) = fs::symlink_metadata(&cur) {
                if meta.file_type().is_symlink() {
                    let canon_dir = fs::canonicalize(&cur).map_err(|_| {
                        HelenaError::InvalidInput(format!(
                            "Refusing to traverse symlinked directory: {}",
                            cur.display()
                        ))
                    })?;
                    if !canon_dir.starts_with(&canon_repo) {
                        return Err(HelenaError::InvalidInput(format!(
                            "Symlinked directory escapes repository root: {}",
                            rel.display()
                        )));
                    }
                }
            }
        }
    }

    let Ok(meta) = fs::symlink_metadata(&full_path) else {
        return Ok(SafeRepoFile::Missing);
    };
    if meta.file_type().is_symlink() {
        let target_display = fs::read_link(&full_path)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| "<unreadable symlink>".into());
        return Ok(SafeRepoFile::Symlink { target_display });
    }
    if !meta.file_type().is_file() {
        return Ok(SafeRepoFile::Missing);
    }

    let canon_file = fs::canonicalize(&full_path)?;
    if !canon_file.starts_with(&canon_repo) {
        return Err(HelenaError::InvalidInput(format!(
            "File path escapes repository root: {}",
            rel.display()
        )));
    }
    Ok(SafeRepoFile::Regular { path: canon_file })
}

fn read_capped_bytes(path: &Path, max_bytes: u64) -> Result<(Vec<u8>, bool)> {
    let file = fs::File::open(path)?;
    let mut buf = Vec::new();
    file.take(max_bytes + 1).read_to_end(&mut buf)?;
    let truncated = (buf.len() as u64) > max_bytes;
    if truncated {
        buf.truncate(max_bytes as usize);
    }
    Ok((buf, truncated))
}

fn validate_rel_path(rel_path: &str) -> Result<PathBuf> {
    if rel_path.is_empty() {
        return Err(HelenaError::InvalidInput("File path cannot be empty".into()));
    }
    let p = Path::new(rel_path);
    if p.is_absolute() {
        return Err(HelenaError::InvalidInput(format!(
            "File path must be repository-relative: {rel_path}"
        )));
    }
    for comp in p.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(HelenaError::InvalidInput(format!(
                    "Invalid relative path: {rel_path}"
                )));
            }
            _ => {}
        }
    }
    Ok(p.to_path_buf())
}

fn detect_default_base_ref(repo_path: &Path, preferred: Option<&str>) -> String {
    let mut candidates: Vec<String> = Vec::new();
    if let Some(pref) = preferred {
        if !pref.trim().is_empty() {
            candidates.push(pref.trim().to_string());
        }
    }
    // Check origin/HEAD symbolic ref if configured.
    if let Some(sym) = run_git_stdout(repo_path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) {
        let trimmed = sym.trim();
        if !trimmed.is_empty() {
            if let Some(short) = trimmed.strip_prefix("origin/") {
                candidates.push(short.to_string());
            }
            candidates.push(trimmed.to_string());
        }
    }
    for c in ["master", "main", "origin/master", "origin/main", "HEAD"] {
        candidates.push(c.to_string());
    }
    for c in candidates {
        if validate_git_ref_name(&c).is_err() {
            continue;
        }
        if run_git_stdout(
            repo_path,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                &format!("{c}^{{commit}}"),
            ],
        )
        .is_some()
        {
            return c;
        }
    }
    "HEAD".to_string()
}

fn list_available_refs(repo_path: &Path, default_base: &str) -> Vec<String> {
    let mut refs: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    if seen.insert(default_base.to_string()) {
        refs.push(default_base.to_string());
    }
    if let Some(out) = run_git_stdout(
        repo_path,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)",
            "refs/heads",
            "refs/remotes/origin",
        ],
    ) {
        for line in out.lines() {
            let r = line.trim();
            if r.is_empty() || r == "origin/HEAD" || r == "origin" {
                continue;
            }
            if seen.insert(r.to_string()) {
                refs.push(r.to_string());
            }
            if refs.len() >= 25 {
                break;
            }
        }
    }
    refs
}

fn count_ahead_behind(repo_path: &Path, base_ref: &str) -> (usize, usize) {
    let range = format!("{base_ref}...HEAD");
    if let Some(out) = run_git_stdout(repo_path, &["rev-list", "--left-right", "--count", &range]) {
        let parts: Vec<&str> = out.split_whitespace().collect();
        if parts.len() == 2 {
            let behind = parts[0].parse().unwrap_or(0);
            let ahead = parts[1].parse().unwrap_or(0);
            return (ahead, behind);
        }
    }
    (0, 0)
}

fn count_porcelain(repo_path: &Path) -> (usize, usize) {
    let mut modified = 0usize;
    let mut untracked = 0usize;
    if let Some(out) = run_git_stdout(repo_path, &["status", "--porcelain"]) {
        for line in out.lines() {
            if line.starts_with("?? ") {
                untracked += 1;
            } else if !line.trim().is_empty() {
                modified += 1;
            }
        }
    }
    (modified, untracked)
}

fn summarize_repo(
    id: String,
    name: String,
    path: &Path,
    preferred_base: Option<&str>,
    remote_url: Option<String>,
    is_worktree: bool,
) -> Option<ReviewRepoSummary> {
    let probe = probe_git_repo(path);
    if !probe.is_git_repo {
        return None;
    }
    let default_base_ref = detect_default_base_ref(path, preferred_base.or(probe.default_branch.as_deref()));
    let available_refs = list_available_refs(path, &default_base_ref);
    let (ahead, behind) = count_ahead_behind(path, &default_base_ref);
    let (modified_count, untracked_count) = count_porcelain(path);
    let head_sha = run_git_stdout(path, &["rev-parse", "HEAD"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let branch = probe
        .current_branch
        .unwrap_or_else(|| "HEAD (detached)".to_string());

    Some(ReviewRepoSummary {
        id,
        name,
        path: path.to_string_lossy().to_string(),
        branch,
        head_sha,
        remote_url: remote_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        default_base_ref,
        available_refs,
        ahead,
        behind,
        modified_count,
        untracked_count,
        is_worktree,
    })
}

/// Discovers all Git repositories and worktrees associated with a project so
/// the user can inspect diffs inside Helena without opening another tool.
pub fn list_project_repos_for_review(
    store: &HelenaStore,
    project_id: &str,
) -> Result<Vec<ReviewRepoSummary>> {
    let project = store.get_project(project_id)?;
    let config = store.load_config()?;
    let mut seen_paths: BTreeSet<PathBuf> = BTreeSet::new();
    let mut results: Vec<ReviewRepoSummary> = Vec::new();

    let workspace = project
        .workspace_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| expand_tilde(Path::new(s)));

    // 1. Bound repos: prefer worktree under workspace_path/<repo_id>, else fallback to source repo path.
    for binding in &project.repos {
        let catalog_entry = config.repos.get(&binding.repo_id);
        let preferred_base = catalog_entry.and_then(|e| e.default_branch.as_deref());
        let remote_url = catalog_entry.and_then(|e| e.remote_url.clone());

        let worktree_candidate = workspace.as_ref().map(|w| w.join(&binding.repo_id));
        if let Some(wt) = worktree_candidate.filter(|p| p.exists()) {
            let canon = fs::canonicalize(&wt).unwrap_or_else(|_| wt.clone());
            if seen_paths.insert(canon.clone()) {
                if let Some(summary) = summarize_repo(
                    binding.repo_id.clone(),
                    binding.repo_id.clone(),
                    &canon,
                    preferred_base,
                    remote_url.clone(),
                    true,
                ) {
                    results.push(summary);
                    continue;
                }
            } else {
                continue;
            }
        }

        let fallback_path = binding
            .local_path_override
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| catalog_entry.map(|e| e.local_path.as_str()));

        if let Some(src) = fallback_path {
            let p = expand_tilde(Path::new(src));
            if p.exists() {
                let canon = fs::canonicalize(&p).unwrap_or(p);
                if seen_paths.insert(canon.clone()) {
                    if let Some(summary) = summarize_repo(
                        binding.repo_id.clone(),
                        binding.repo_id.clone(),
                        &canon,
                        preferred_base,
                        remote_url.clone(),
                        false,
                    ) {
                        results.push(summary);
                    }
                }
            }
        }
    }

    // Build a lookup from canonical local path -> configured remote_url so
    // discovered workspace repos inherit their catalog remote_url if registered.
    let mut catalog_remote_by_path: BTreeMap<PathBuf, String> = BTreeMap::new();
    for entry in config.repos.values() {
        if let Some(ref url) = entry.remote_url {
            let p = expand_tilde(Path::new(&entry.local_path));
            if p.exists() {
                let canon = fs::canonicalize(&p).unwrap_or(p);
                catalog_remote_by_path.insert(canon, url.clone());
            }
        }
    }

    // 2. If workspace_path itself is a git repository, include it.
    if let Some(ws) = workspace.as_ref().filter(|p| p.exists()) {
        let canon = fs::canonicalize(ws).unwrap_or_else(|_| ws.clone());
        if seen_paths.insert(canon.clone()) {
            let name = canon
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| project.name.clone());
            let remote_url = catalog_remote_by_path
                .get(&canon)
                .cloned()
                .or_else(|| config.repos.get(&name).and_then(|e| e.remote_url.clone()));
            if let Some(summary) = summarize_repo(name.clone(), name, &canon, None, remote_url, false) {
                results.push(summary);
            }
        }

        // 3. Also scan immediate child git repos / worktrees inside workspace_path.
        if let Ok(discovered) = scan_workspace_git_dirs(ws) {
            for item in discovered {
                let p = PathBuf::from(&item.folder_path);
                let canon = fs::canonicalize(&p).unwrap_or(p);
                if seen_paths.insert(canon.clone()) {
                    let remote_url = catalog_remote_by_path
                        .get(&canon)
                        .cloned()
                        .or_else(|| {
                            config
                                .repos
                                .get(&item.folder_name)
                                .and_then(|e| e.remote_url.clone())
                        });
                    if let Some(summary) = summarize_repo(
                        item.folder_name.clone(),
                        item.folder_name,
                        &canon,
                        item.default_branch.as_deref(),
                        remote_url,
                        item.is_worktree,
                    ) {
                        results.push(summary);
                    }
                }
            }
        }
    }

    Ok(results)
}

fn resolve_base_commit(
    repo_path: &Path,
    mode: DiffMode,
    base_ref: &str,
) -> Result<(String, Option<String>)> {
    match mode {
        DiffMode::WorkingTree => {
            if !base_ref.trim().is_empty() {
                validate_git_ref_name(base_ref)?;
            }
            let sha = run_git_stdout(repo_path, &["rev-parse", "--short", "HEAD"])
                .map(|s| s.trim().to_string());
            Ok(("HEAD".to_string(), sha))
        }
        DiffMode::VsBase | DiffMode::Committed => {
            let effective_ref = if base_ref.trim().is_empty() {
                detect_default_base_ref(repo_path, None)
            } else {
                validate_git_ref_name(base_ref)?
            };
            // Always resolve `effective_ref` to a verified full commit SHA first so no git option
            // or unnormalized ref string can ever be passed to `merge-base`, `diff`, or `show`.
            let verified_sha = run_git_stdout(
                repo_path,
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    "--end-of-options",
                    &format!("{effective_ref}^{{commit}}"),
                ],
            )
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                HelenaError::Git(format!(
                    "Cannot resolve git reference '{effective_ref}' in {}",
                    repo_path.display()
                ))
            })?;

            // Prefer merge-base(verified_sha, HEAD) so changes on base_ref after branching don't pollute the diff.
            if let Some(mb) = run_git_stdout(repo_path, &["merge-base", &verified_sha, "HEAD"]) {
                let mb_trimmed = mb.trim().to_string();
                if !mb_trimmed.is_empty() {
                    let short = run_git_stdout(repo_path, &["rev-parse", "--short", &mb_trimmed])
                        .map(|s| s.trim().to_string())
                        .or_else(|| Some(mb_trimmed.chars().take(8).collect()));
                    return Ok((mb_trimmed, short));
                }
            }
            let short = run_git_stdout(repo_path, &["rev-parse", "--short", &verified_sha])
                .map(|s| s.trim().to_string())
                .or_else(|| Some(verified_sha.chars().take(8).collect()));
            Ok((verified_sha, short))
        }
    }
}

fn list_untracked_files(repo_path: &Path) -> Vec<String> {
    let Some(out) = run_git_stdout(repo_path, &["ls-files", "--others", "--exclude-standard", "-z"])
    else {
        return Vec::new();
    };
    out.split('\0')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect()
}

fn looks_binary(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(8192);
    bytes[..check_len].contains(&0)
}

fn count_file_lines(repo_path: &Path, rel: &str) -> (usize, bool) {
    let Ok(rel_path) = validate_rel_path(rel) else {
        return (0, false);
    };
    let Ok(SafeRepoFile::Regular { path }) = inspect_safe_repo_file(repo_path, &rel_path) else {
        return (0, false);
    };
    let Ok(meta) = fs::metadata(&path) else {
        return (0, false);
    };
    if meta.len() > MAX_FULL_FILE_BYTES {
        return (0, true);
    }
    let Ok((bytes, truncated)) = read_capped_bytes(&path, MAX_FULL_FILE_BYTES) else {
        return (0, false);
    };
    if truncated || looks_binary(&bytes) {
        return (0, true);
    }
    let text = String::from_utf8_lossy(&bytes);
    (text.lines().count(), false)
}

fn parse_status_code(code: &str) -> DiffFileStatus {
    match code.chars().next().unwrap_or('M') {
        'A' => DiffFileStatus::Added,
        'D' => DiffFileStatus::Deleted,
        'R' | 'C' => DiffFileStatus::Renamed,
        _ => DiffFileStatus::Modified,
    }
}

pub fn get_repo_diff_summary(
    repo_path: &Path,
    mode: DiffMode,
    base_ref: Option<&str>,
) -> Result<RepoDiffSummary> {
    let repo_path = expand_tilde(repo_path);
    let repo_path = repo_path.as_path();
    if !repo_path.exists() {
        return Err(HelenaError::NotFound(format!(
            "Repository path does not exist: {}",
            repo_path.display()
        )));
    }
    let base_ref_str = base_ref
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| detect_default_base_ref(repo_path, None));

    let (base_commit, resolved_base_sha) = resolve_base_commit(repo_path, mode, &base_ref_str)?;

    let mut diff_args_name_status = vec!["diff", "--name-status", "-M", "-z"];
    let mut diff_args_numstat = vec!["diff", "--numstat", "-M", "-z"];
    let committed_range = format!("{base_commit}..HEAD");

    match mode {
        DiffMode::VsBase => {
            diff_args_name_status.push(&base_commit);
            diff_args_numstat.push(&base_commit);
        }
        DiffMode::WorkingTree => {
            diff_args_name_status.push("HEAD");
            diff_args_numstat.push("HEAD");
        }
        DiffMode::Committed => {
            diff_args_name_status.push(&committed_range);
            diff_args_numstat.push(&committed_range);
        }
    }

    // Parse --name-status -z
    let mut status_map: BTreeMap<String, (DiffFileStatus, Option<String>)> = BTreeMap::new();
    if let Some(ns_out) = run_git_stdout(repo_path, &diff_args_name_status) {
        let tokens: Vec<&str> = ns_out.split('\0').collect();
        let mut idx = 0;
        while idx < tokens.len() {
            let tok = tokens[idx];
            if tok.is_empty() {
                idx += 1;
                continue;
            }
            let st = parse_status_code(tok);
            if matches!(st, DiffFileStatus::Renamed) && idx + 2 < tokens.len() {
                let old_p = tokens[idx + 1].to_string();
                let new_p = tokens[idx + 2].to_string();
                status_map.insert(new_p, (st, Some(old_p)));
                idx += 3;
            } else if idx + 1 < tokens.len() {
                let p = tokens[idx + 1].to_string();
                status_map.insert(p, (st, None));
                idx += 2;
            } else {
                break;
            }
        }
    }

    // Parse --numstat -z
    let mut numstat_map: BTreeMap<String, (usize, usize, bool)> = BTreeMap::new();
    if let Some(num_out) = run_git_stdout(repo_path, &diff_args_numstat) {
        let tokens: Vec<&str> = num_out.split('\0').collect();
        let mut idx = 0;
        while idx < tokens.len() {
            let tok = tokens[idx];
            if tok.is_empty() {
                idx += 1;
                continue;
            }
            let parts: Vec<&str> = tok.split('\t').collect();
            if parts.len() >= 3 {
                let binary = parts[0] == "-" || parts[1] == "-";
                let add = parts[0].parse().unwrap_or(0);
                let del = parts[1].parse().unwrap_or(0);
                if parts[2].is_empty() && idx + 2 < tokens.len() {
                    // Rename format with -z: "add\tdel\t\0old\0new\0"
                    let new_p = tokens[idx + 2].to_string();
                    numstat_map.insert(new_p, (add, del, binary));
                    idx += 3;
                } else {
                    let p = parts[2].to_string();
                    numstat_map.insert(p, (add, del, binary));
                    idx += 1;
                }
            } else {
                idx += 1;
            }
        }
    }

    let mut files: Vec<DiffFileEntry> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();

    for (path, (status, old_path)) in status_map {
        let (additions, deletions, binary) = numstat_map.get(&path).copied().unwrap_or((0, 0, false));
        seen.insert(path.clone());
        files.push(DiffFileEntry {
            path,
            old_path,
            status,
            additions,
            deletions,
            binary,
        });
    }

    // Include untracked files in VsBase & WorkingTree modes.
    if matches!(mode, DiffMode::VsBase | DiffMode::WorkingTree) {
        for rel in list_untracked_files(repo_path) {
            if seen.insert(rel.clone()) {
                let (lines, binary) = count_file_lines(repo_path, &rel);
                files.push(DiffFileEntry {
                    path: rel,
                    old_path: None,
                    status: DiffFileStatus::Untracked,
                    additions: lines,
                    deletions: 0,
                    binary,
                });
            }
        }
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();

    Ok(RepoDiffSummary {
        repo_path: repo_path.to_string_lossy().to_string(),
        mode,
        base_ref: base_ref_str,
        resolved_base_sha,
        total_additions,
        total_deletions,
        files,
    })
}

fn parse_hunk_header(header: &str) -> Option<(u32, u32, u32, u32)> {
    // Format: @@ -old_start[,old_count] +new_start[,new_count] @@ ...
    let rest = header.strip_prefix("@@ ")?;
    let end = rest.find(" @@")?;
    let range_part = &rest[..end];
    let mut parts = range_part.split_whitespace();
    let old_part = parts.next()?.strip_prefix('-')?;
    let new_part = parts.next()?.strip_prefix('+')?;

    let parse_pair = |s: &str| -> Option<(u32, u32)> {
        if let Some((a, b)) = s.split_once(',') {
            Some((a.parse().ok()?, b.parse().ok()?))
        } else {
            Some((s.parse().ok()?, 1))
        }
    };

    let (os, oc) = parse_pair(old_part)?;
    let (ns, nc) = parse_pair(new_part)?;
    Some((os, oc, ns, nc))
}

fn parse_unified_diff(raw: &str) -> (Vec<DiffHunk>, bool, usize, usize) {
    let mut hunks: Vec<DiffHunk> = Vec::new();
    let mut binary = false;
    let mut additions = 0usize;
    let mut deletions = 0usize;

    let mut current: Option<DiffHunk> = None;
    let mut old_ln = 0u32;
    let mut new_ln = 0u32;

    for line in raw.lines() {
        if line.starts_with("Binary files ") || line == "GIT binary patch" {
            binary = true;
            continue;
        }
        if line.starts_with("@@ ") {
            if let Some(h) = current.take() {
                hunks.push(h);
            }
            if let Some((os, oc, ns, nc)) = parse_hunk_header(line) {
                old_ln = os;
                new_ln = ns;
                current = Some(DiffHunk {
                    header: line.to_string(),
                    old_start: os,
                    old_count: oc,
                    new_start: ns,
                    new_count: nc,
                    lines: Vec::new(),
                });
            }
            continue;
        }
        if let Some(h) = current.as_mut() {
            if let Some(rest) = line.strip_prefix('+') {
                additions += 1;
                h.lines.push(DiffLine {
                    kind: DiffLineKind::Add,
                    old_line: None,
                    new_line: Some(new_ln),
                    content: rest.to_string(),
                });
                new_ln += 1;
            } else if let Some(rest) = line.strip_prefix('-') {
                deletions += 1;
                h.lines.push(DiffLine {
                    kind: DiffLineKind::Del,
                    old_line: Some(old_ln),
                    new_line: None,
                    content: rest.to_string(),
                });
                old_ln += 1;
            } else if let Some(rest) = line.strip_prefix(' ') {
                h.lines.push(DiffLine {
                    kind: DiffLineKind::Context,
                    old_line: Some(old_ln),
                    new_line: Some(new_ln),
                    content: rest.to_string(),
                });
                old_ln += 1;
                new_ln += 1;
            } else if line.starts_with("\\ No newline") {
                // ignore meta marker
            }
        }
    }
    if let Some(h) = current.take() {
        hunks.push(h);
    }
    (hunks, binary, additions, deletions)
}

fn find_rename_old_path(
    repo_path: &Path,
    mode: DiffMode,
    base_commit: &str,
    target_rel: &str,
) -> Option<String> {
    let committed_range = format!("{base_commit}..HEAD");
    let mut args = vec!["diff", "--name-status", "-M", "-z"];
    match mode {
        DiffMode::VsBase => args.push(base_commit),
        DiffMode::WorkingTree => args.push("HEAD"),
        DiffMode::Committed => args.push(&committed_range),
    }
    let ns_out = run_git_stdout(repo_path, &args)?;
    let tokens: Vec<&str> = ns_out.split('\0').collect();
    let mut idx = 0;
    while idx < tokens.len() {
        let tok = tokens[idx];
        if tok.is_empty() {
            idx += 1;
            continue;
        }
        if tok.starts_with('R') || tok.starts_with('C') {
            let old = tokens.get(idx + 1).copied().unwrap_or("");
            let new = tokens.get(idx + 2).copied().unwrap_or("");
            if new == target_rel && !old.is_empty() {
                return Some(old.to_string());
            }
            idx += 3;
        } else {
            idx += 2;
        }
    }
    None
}

pub fn get_repo_file_diff(
    repo_path: &Path,
    rel_path: &str,
    mode: DiffMode,
    base_ref: Option<&str>,
) -> Result<FileDiffDetail> {
    let repo_path = expand_tilde(repo_path);
    let repo_path = repo_path.as_path();
    let rel = validate_rel_path(rel_path)?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");

    let base_ref_str = base_ref
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| detect_default_base_ref(repo_path, None));

    let (base_commit, _) = resolve_base_commit(repo_path, mode, &base_ref_str)?;

    // Check if untracked first (in VsBase / WorkingTree).
    if matches!(mode, DiffMode::VsBase | DiffMode::WorkingTree) {
        let untracked = list_untracked_files(repo_path);
        if untracked.iter().any(|u| u == &rel_str) {
            match inspect_safe_repo_file(repo_path, &rel)? {
                SafeRepoFile::Symlink { target_display } => {
                    return Ok(FileDiffDetail {
                        path: rel_str,
                        old_path: None,
                        status: DiffFileStatus::Untracked,
                        binary: false,
                        truncated: false,
                        additions: 1,
                        deletions: 0,
                        hunks: vec![DiffHunk {
                            header: "@@ -0,0 +1,1 @@ (untracked symlink)".into(),
                            old_start: 0,
                            old_count: 0,
                            new_start: 1,
                            new_count: 1,
                            lines: vec![DiffLine {
                                kind: DiffLineKind::Add,
                                old_line: None,
                                new_line: Some(1),
                                content: format!("symlink -> {target_display}"),
                            }],
                        }],
                    });
                }
                SafeRepoFile::Missing => {
                    return Err(HelenaError::NotFound(format!(
                        "Untracked file '{rel_str}' not found"
                    )));
                }
                SafeRepoFile::Regular { path: full } => {
                    let meta = fs::metadata(&full)?;
                    if meta.len() > MAX_UNTRACKED_DIFF_BYTES {
                        return Ok(FileDiffDetail {
                            path: rel_str,
                            old_path: None,
                            status: DiffFileStatus::Untracked,
                            binary: false,
                            truncated: true,
                            additions: 0,
                            deletions: 0,
                            hunks: Vec::new(),
                        });
                    }
                    let (bytes, _) = read_capped_bytes(&full, MAX_UNTRACKED_DIFF_BYTES)?;
                    if looks_binary(&bytes) {
                        return Ok(FileDiffDetail {
                            path: rel_str,
                            old_path: None,
                            status: DiffFileStatus::Untracked,
                            binary: true,
                            truncated: false,
                            additions: 0,
                            deletions: 0,
                            hunks: Vec::new(),
                        });
                    }
                    let text = String::from_utf8_lossy(&bytes);
                    let lines: Vec<DiffLine> = text
                        .lines()
                        .enumerate()
                        .map(|(i, l)| DiffLine {
                            kind: DiffLineKind::Add,
                            old_line: None,
                            new_line: Some((i + 1) as u32),
                            content: l.to_string(),
                        })
                        .collect();
                    let count = lines.len();
                    return Ok(FileDiffDetail {
                        path: rel_str,
                        old_path: None,
                        status: DiffFileStatus::Untracked,
                        binary: false,
                        truncated: false,
                        additions: count,
                        deletions: 0,
                        hunks: vec![DiffHunk {
                            header: format!("@@ -0,0 +1,{count} @@ (new untracked file)"),
                            old_start: 0,
                            old_count: 0,
                            new_start: 1,
                            new_count: count as u32,
                            lines,
                        }],
                    });
                }
            }
        }
    }

    // Detect if this file is a rename so we include BOTH old and new paths in the pathspec;
    // passing only the new path causes Git to filter before `-M` rename detection.
    let rename_source = find_rename_old_path(repo_path, mode, &base_commit, &rel_str);

    let committed_range = format!("{base_commit}..HEAD");
    let mut args = vec!["diff", "--no-color", "--unified=3", "-M"];
    match mode {
        DiffMode::VsBase => args.push(&base_commit),
        DiffMode::WorkingTree => args.push("HEAD"),
        DiffMode::Committed => args.push(&committed_range),
    }
    args.push("--");
    if let Some(ref old_p) = rename_source {
        args.push(old_p);
    }
    args.push(&rel_str);

    let raw = run_git_stdout(repo_path, &args).unwrap_or_default();
    let (hunks, binary, additions, deletions) = parse_unified_diff(&raw);

    // Parse file-level metadata ONLY from diff header lines (before the first `@@ ` hunk)
    // so diff body lines can never spoof file status or rename paths.
    let mut status = DiffFileStatus::Modified;
    let mut header_old_path: Option<String> = None;
    for line in raw.lines() {
        if line.starts_with("@@ ") {
            break;
        }
        if line.starts_with("new file mode ") {
            status = DiffFileStatus::Added;
        } else if line.starts_with("deleted file mode ") {
            status = DiffFileStatus::Deleted;
        } else if line.starts_with("rename to ") {
            status = DiffFileStatus::Renamed;
        } else if let Some(rest) = line.strip_prefix("rename from ") {
            header_old_path = Some(rest.to_string());
        }
    }
    let old_path = header_old_path.or(rename_source);
    if old_path.is_some() && status == DiffFileStatus::Modified {
        status = DiffFileStatus::Renamed;
    }

    Ok(FileDiffDetail {
        path: rel_str,
        old_path,
        status,
        binary,
        truncated: false,
        additions,
        deletions,
        hunks,
    })
}

fn detect_language(path: &str) -> String {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" => "python",
        "go" => "go",
        "json" => "json",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        "md" | "mdx" => "markdown",
        "sh" | "bash" | "zsh" => "shell",
        "css" | "scss" => "css",
        "html" | "htm" | "xml" | "svg" => "html",
        "sql" => "sql",
        "c" | "h" => "c",
        "cpp" | "cc" | "hpp" => "cpp",
        "java" => "java",
        "rb" => "ruby",
        _ => "text",
    }
    .to_string()
}

/// Reads the full source of a file (for one-click jump from Diff to Full File),
/// together with the 1-based line numbers changed under the current diff mode.
pub fn read_repo_file_full(
    repo_path: &Path,
    rel_path: &str,
    mode: DiffMode,
    base_ref: Option<&str>,
) -> Result<FullFileContent> {
    let repo_path = expand_tilde(repo_path);
    let repo_path = repo_path.as_path();
    let rel = validate_rel_path(rel_path)?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    let language = detect_language(&rel_str);

    // Collect changed line numbers from the file diff so the full viewer can highlight them.
    let changed_lines: Vec<u32> = get_repo_file_diff(repo_path, &rel_str, mode, base_ref)
        .map(|d| {
            d.hunks
                .into_iter()
                .flat_map(|h| h.lines.into_iter())
                .filter_map(|l| {
                    if l.kind == DiffLineKind::Add {
                        l.new_line
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    // In `Committed` mode, read from `HEAD` so line numbers match the committed diff
    // rather than uncommitted working-tree edits on disk.
    if mode == DiffMode::Committed {
        let head_spec = format!("HEAD:{rel_str}");
        if let Ok(out) = run_git_bytes(repo_path, &["show", &head_spec]) {
            if out.status.success() {
                let truncated = (out.stdout.len() as u64) > MAX_FULL_FILE_BYTES;
                let slice = if truncated {
                    &out.stdout[..MAX_FULL_FILE_BYTES as usize]
                } else {
                    &out.stdout[..]
                };
                if looks_binary(slice) {
                    return Ok(FullFileContent {
                        path: rel_str,
                        content: String::new(),
                        line_count: 0,
                        language,
                        binary: true,
                        truncated: false,
                        from_base_ref: false,
                        changed_lines: Vec::new(),
                    });
                }
                let content = String::from_utf8_lossy(slice).to_string();
                let line_count = content.lines().count();
                return Ok(FullFileContent {
                    path: rel_str,
                    content,
                    line_count,
                    language,
                    binary: false,
                    truncated,
                    from_base_ref: false,
                    changed_lines,
                });
            }
        }
    } else {
        match inspect_safe_repo_file(repo_path, &rel)? {
            SafeRepoFile::Symlink { target_display } => {
                let content = format!("symlink -> {target_display}");
                return Ok(FullFileContent {
                    path: rel_str,
                    content,
                    line_count: 1,
                    language: "text".into(),
                    binary: false,
                    truncated: false,
                    from_base_ref: false,
                    changed_lines,
                });
            }
            SafeRepoFile::Regular { path: safe_path } => {
                let (bytes, truncated) = read_capped_bytes(&safe_path, MAX_FULL_FILE_BYTES)?;
                if looks_binary(&bytes) {
                    return Ok(FullFileContent {
                        path: rel_str,
                        content: String::new(),
                        line_count: 0,
                        language,
                        binary: true,
                        truncated: false,
                        from_base_ref: false,
                        changed_lines: Vec::new(),
                    });
                }
                let content = String::from_utf8_lossy(&bytes).to_string();
                let line_count = content.lines().count();
                return Ok(FullFileContent {
                    path: rel_str,
                    content,
                    line_count,
                    language,
                    binary: false,
                    truncated,
                    from_base_ref: false,
                    changed_lines,
                });
            }
            SafeRepoFile::Missing => {}
        }
    }

    // File might be deleted in the working tree (or HEAD): read from base commit instead.
    let base_ref_str = base_ref
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| detect_default_base_ref(repo_path, None));
    let (base_commit, _) = resolve_base_commit(repo_path, mode, &base_ref_str)?;
    let spec = format!("{base_commit}:{rel_str}");
    let out = run_git_bytes(repo_path, &["show", &spec])?;
    if !out.status.success() {
        return Err(HelenaError::NotFound(format!(
            "File '{rel_str}' not found on disk or in {base_ref_str}"
        )));
    }
    let truncated = (out.stdout.len() as u64) > MAX_FULL_FILE_BYTES;
    let slice = if truncated {
        &out.stdout[..MAX_FULL_FILE_BYTES as usize]
    } else {
        &out.stdout[..]
    };
    if looks_binary(slice) {
        return Ok(FullFileContent {
            path: rel_str,
            content: String::new(),
            line_count: 0,
            language,
            binary: true,
            truncated: false,
            from_base_ref: true,
            changed_lines: Vec::new(),
        });
    }
    let content = String::from_utf8_lossy(slice).to_string();
    let line_count = content.lines().count();
    Ok(FullFileContent {
        path: rel_str,
        content,
        line_count,
        language,
        binary: false,
        truncated,
        from_base_ref: true,
        changed_lines: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn diff_vs_base_and_full_file_annotations_work() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        git(repo, &["init", "-b", "master"]);
        git(repo, &["config", "user.email", "dev@example.com"]);
        git(repo, &["config", "user.name", "Dev"]);

        fs::write(repo.join("app.rs"), "fn main() {\n    println!(\"v1\");\n}\n").unwrap();
        git(repo, &["add", "."]);
        git(repo, &["commit", "-m", "init"]);

        git(repo, &["checkout", "-b", "feat/review-test"]);
        fs::write(
            repo.join("app.rs"),
            "fn main() {\n    println!(\"v2\");\n    println!(\"extra\");\n}\n",
        )
        .unwrap();
        git(repo, &["add", "app.rs"]);
        git(repo, &["commit", "-m", "update app"]);

        // Add an untracked file too
        fs::write(repo.join("notes.md"), "# Notes\nLine 2\n").unwrap();

        let summary = get_repo_diff_summary(repo, DiffMode::VsBase, Some("master")).unwrap();
        assert_eq!(summary.files.len(), 2);
        assert_eq!(summary.files[0].path, "app.rs");
        assert_eq!(summary.files[0].additions, 2);
        assert_eq!(summary.files[0].deletions, 1);
        assert_eq!(summary.files[1].path, "notes.md");
        assert_eq!(summary.files[1].status, DiffFileStatus::Untracked);
        assert_eq!(summary.files[1].additions, 2);

        let file_diff = get_repo_file_diff(repo, "app.rs", DiffMode::VsBase, Some("master")).unwrap();
        assert_eq!(file_diff.hunks.len(), 1);
        assert_eq!(file_diff.additions, 2);

        let full = read_repo_file_full(repo, "app.rs", DiffMode::VsBase, Some("master")).unwrap();
        assert_eq!(full.language, "rust");
        assert_eq!(full.line_count, 4);
        assert_eq!(full.changed_lines, vec![2, 3]);
    }
}
