use crate::git::normalize_remote_url_to_https;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GhAuthHost {
    pub host: String,
    pub login: String,
    pub active: bool,
    pub authenticated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_protocol: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GhCliStatus {
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub hosts: Vec<GhAuthHost>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitHubRepoRef {
    pub host: String,
    pub owner: String,
    pub repo: String,
    pub https_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrCheckStatus {
    Passed,
    Pending,
    Failed,
    Neutral,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrCheckItem {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_name: Option<String>,
    pub status: PrCheckStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conclusion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrChecksSummary {
    pub status: PrCheckStatus,
    pub total: usize,
    pub passed: usize,
    pub pending: usize,
    pub failed: usize,
    pub neutral: usize,
    pub checks: Vec<PrCheckItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrReviewStatus {
    Approved,
    ChangesRequested,
    Commented,
    Pending,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrReviewSummary {
    pub status: PrReviewStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_decision: Option<String>,
    pub approved_by: Vec<String>,
    pub changes_requested_by: Vec<String>,
    pub commented_by: Vec<String>,
    pub pending_reviewers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchPrInfo {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// OPEN, MERGED, or CLOSED
    pub state: String,
    pub is_draft: bool,
    pub head_ref_name: String,
    pub base_ref_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_ref_oid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_state_status: Option<String>,
    pub checks: PrChecksSummary,
    pub review: PrReviewSummary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BranchPrLookupStatus {
    Found,
    NoPr,
    GhMissing,
    HostNotAuthenticated,
    NoRemote,
    DetachedHead,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchPrLookup {
    pub status: BranchPrLookupStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_full_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr: Option<BranchPrInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Discovers the `gh` CLI binary across PATH and common macOS/Linux/Windows
/// installation locations so packaged GUI builds launched outside a login shell
/// can still locate it.
pub fn resolve_gh_binary() -> Option<PathBuf> {
    #[cfg(windows)]
    let bin_names: &[&str] = &["gh.exe", "gh.cmd", "gh.bat"];
    #[cfg(not(windows))]
    let bin_names: &[&str] = &["gh"];

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for bin_name in bin_names {
                let candidate = dir.join(bin_name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        extra_dirs.push(home.join(".local/bin"));
        extra_dirs.push(home.join("bin"));
        #[cfg(windows)]
        {
            extra_dirs.push(home.join("scoop/shims"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        extra_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
        extra_dirs.push(PathBuf::from("/usr/bin"));
    }
    #[cfg(windows)]
    {
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            extra_dirs.push(PathBuf::from(pf).join("GitHub CLI"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            extra_dirs.push(PathBuf::from(local).join("Programs/GitHub CLI"));
        }
    }

    for dir in extra_dirs {
        for bin_name in bin_names {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn gh_command(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0");
    cmd
}

/// Parses a repository remote URL (HTTPS, HTTP, SSH, or SCP-style) into
/// `(host, owner, repo)` for targeting `gh --repo <https_url>`.
pub fn parse_github_remote(remote_url: &str) -> Option<GitHubRepoRef> {
    let trimmed = remote_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = normalize_remote_url_to_https(trimmed)?;
    let rest = normalized
        .strip_prefix("https://")
        .or_else(|| normalized.strip_prefix("http://"))?;

    let mut parts = rest.split('/').filter(|s| !s.is_empty());
    let host = parts.next()?.trim().to_ascii_lowercase();
    let owner = parts.next()?.trim();
    let raw_repo = parts.next()?.trim();
    let repo = raw_repo.strip_suffix(".git").unwrap_or(raw_repo);

    if host.is_empty() || !host.contains('.') || owner.is_empty() || repo.is_empty() {
        return None;
    }

    let scheme = if normalized.starts_with("http://") {
        "http"
    } else {
        "https"
    };

    Some(GitHubRepoRef {
        https_url: format!("{scheme}://{host}/{owner}/{repo}"),
        host,
        owner: owner.to_string(),
        repo: repo.to_string(),
    })
}

#[derive(Debug, Deserialize)]
struct RawGhAuthJson {
    #[serde(default)]
    hosts: BTreeMap<String, Vec<RawGhAuthHostEntry>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGhAuthHostEntry {
    #[serde(default)]
    state: String,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    token_source: Option<String>,
    #[serde(default)]
    scopes: Option<String>,
    #[serde(default)]
    git_protocol: Option<String>,
}

fn parse_gh_auth_json(stdout: &str) -> Option<Vec<GhAuthHost>> {
    let parsed: RawGhAuthJson = serde_json::from_str(stdout).ok()?;
    let mut hosts = Vec::new();
    for (host_key, entries) in parsed.hosts {
        for entry in entries {
            let host = entry
                .host
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&host_key)
                .to_string();
            let login = entry.login.unwrap_or_default();
            let authenticated = entry.state.eq_ignore_ascii_case("success");
            hosts.push(GhAuthHost {
                host,
                login,
                active: entry.active,
                authenticated,
                git_protocol: entry
                    .git_protocol
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                scopes: entry
                    .scopes
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                token_source: entry
                    .token_source
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
            });
        }
    }
    sort_auth_hosts(&mut hosts);
    Some(hosts)
}

/// Fallback parser for older `gh` CLI versions that do not support
/// `gh auth status --json hosts`.
fn parse_gh_auth_text(text: &str) -> Vec<GhAuthHost> {
    let mut hosts: Vec<GhAuthHost> = Vec::new();
    let mut current_host: Option<String> = None;

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Host header lines are unindented and contain a hostname (e.g. "github.com").
        if !raw_line.starts_with(' ')
            && !raw_line.starts_with('\t')
            && !trimmed.contains(' ')
            && trimmed.contains('.')
        {
            current_host = Some(trimmed.trim_end_matches(':').to_string());
            continue;
        }

        if let Some(rest) = trimmed.split("Logged in to ").nth(1) {
            // Format: "Logged in to github.com account alice (keyring)" or
            // "Logged in to github.com as alice (keyring)"
            let mut tokens = rest.split_whitespace();
            let host = tokens
                .next()
                .map(|s| s.to_string())
                .or_else(|| current_host.clone())
                .unwrap_or_default();
            let mut login = String::new();
            let rest_after_host: Vec<&str> = tokens.collect();
            for (idx, tok) in rest_after_host.iter().enumerate() {
                if (*tok == "account" || *tok == "as") && idx + 1 < rest_after_host.len() {
                    login = rest_after_host[idx + 1]
                        .trim_matches(|c| c == '\'' || c == '"' || c == ',')
                        .to_string();
                    break;
                }
            }
            if !host.is_empty() {
                current_host = Some(host.clone());
                hosts.push(GhAuthHost {
                    host,
                    login,
                    active: true,
                    authenticated: true,
                    git_protocol: None,
                    scopes: None,
                    token_source: None,
                });
            }
            continue;
        }

        if let Some(last) = hosts.last_mut() {
            if let Some(val) = trimmed.strip_prefix("- Active account:") {
                last.active = val.trim().eq_ignore_ascii_case("true");
            } else if let Some(val) = trimmed.strip_prefix("- Git operations protocol:") {
                let proto = val.trim();
                if !proto.is_empty() {
                    last.git_protocol = Some(proto.to_string());
                }
            } else if let Some(val) = trimmed.strip_prefix("- Token scopes:") {
                let cleaned = val.trim().replace('\'', "");
                if !cleaned.is_empty() {
                    last.scopes = Some(cleaned);
                }
            }
        }
    }

    sort_auth_hosts(&mut hosts);
    hosts
}

fn sort_auth_hosts(hosts: &mut [GhAuthHost]) {
    hosts.sort_by(|a, b| {
        b.authenticated
            .cmp(&a.authenticated)
            .then_with(|| b.active.cmp(&a.active))
            .then_with(|| a.host.cmp(&b.host))
            .then_with(|| a.login.cmp(&b.login))
    });
}

/// Probes whether `gh` CLI is installed and lists all authenticated GitHub hosts.
pub fn probe_gh_cli_status() -> GhCliStatus {
    let Some(bin) = resolve_gh_binary() else {
        return GhCliStatus {
            available: false,
            binary_path: None,
            version: None,
            hosts: Vec::new(),
            error: None,
        };
    };

    let binary_path = Some(bin.to_string_lossy().to_string());
    let version = gh_command(&bin)
        .arg("--version")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .next()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });

    // Prefer structured JSON output when supported by the installed gh version.
    match gh_command(&bin)
        .args(["auth", "status", "--json", "hosts"])
        .output()
    {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Some(hosts) = parse_gh_auth_json(&stdout) {
                return GhCliStatus {
                    available: true,
                    binary_path,
                    version,
                    hosts,
                    error: None,
                };
            }
            // Fall back to plain text `gh auth status` (older gh versions or
            // non-JSON error output).
            match gh_command(&bin).args(["auth", "status"]).output() {
                Ok(plain) => {
                    let combined = format!(
                        "{}\n{}",
                        String::from_utf8_lossy(&plain.stdout),
                        String::from_utf8_lossy(&plain.stderr)
                    );
                    let hosts = parse_gh_auth_text(&combined);
                    let error = if hosts.is_empty() && !plain.status.success() {
                        let lower = combined.to_ascii_lowercase();
                        if lower.contains("not logged into any github hosts") {
                            None
                        } else {
                            combined
                                .lines()
                                .find(|l| !l.trim().is_empty())
                                .map(|s| s.trim().to_string())
                        }
                    } else {
                        None
                    };
                    GhCliStatus {
                        available: true,
                        binary_path,
                        version,
                        hosts,
                        error,
                    }
                }
                Err(err) => GhCliStatus {
                    available: true,
                    binary_path,
                    version,
                    hosts: Vec::new(),
                    error: Some(err.to_string()),
                },
            }
        }
        Err(err) => GhCliStatus {
            available: true,
            binary_path,
            version,
            hosts: Vec::new(),
            error: Some(err.to_string()),
        },
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGhPr {
    number: u64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    is_draft: bool,
    #[serde(default)]
    head_ref_name: String,
    #[serde(default)]
    base_ref_name: String,
    #[serde(default)]
    head_ref_oid: Option<String>,
    #[serde(default)]
    author: Option<RawGhActor>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    merge_state_status: Option<String>,
    #[serde(default)]
    review_decision: Option<String>,
    #[serde(default)]
    latest_reviews: Vec<RawGhReview>,
    #[serde(default)]
    review_requests: Vec<RawGhReviewRequest>,
    #[serde(default)]
    status_check_rollup: Vec<RawGhStatusCheck>,
}

#[derive(Debug, Deserialize)]
struct RawGhActor {
    #[serde(default)]
    login: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawGhReview {
    #[serde(default)]
    author: Option<RawGhActor>,
    #[serde(default)]
    state: String,
}

#[derive(Debug, Deserialize)]
struct RawGhReviewRequest {
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    slug: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGhStatusCheck {
    #[serde(rename = "__typename", default)]
    typename: String,
    // CheckRun fields
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    workflow_name: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    details_url: Option<String>,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    completed_at: Option<String>,
    // StatusContext fields (e.g., Jenkins / external CI)
    #[serde(default)]
    context: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    target_url: Option<String>,
}

fn classify_check_run(status: Option<&str>, conclusion: Option<&str>) -> PrCheckStatus {
    let status_upper = status.unwrap_or("").trim().to_ascii_uppercase();
    let concl_upper = conclusion.unwrap_or("").trim().to_ascii_uppercase();

    if !status_upper.is_empty() && status_upper != "COMPLETED" {
        return PrCheckStatus::Pending;
    }
    match concl_upper.as_str() {
        "SUCCESS" => PrCheckStatus::Passed,
        "NEUTRAL" | "SKIPPED" => PrCheckStatus::Neutral,
        "FAILURE" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" | "STALE" => {
            PrCheckStatus::Failed
        }
        "" => {
            if status_upper == "COMPLETED" {
                PrCheckStatus::Neutral
            } else {
                PrCheckStatus::Pending
            }
        }
        _ => PrCheckStatus::Pending,
    }
}

fn classify_status_context(state: Option<&str>) -> PrCheckStatus {
    match state.unwrap_or("").trim().to_ascii_uppercase().as_str() {
        "SUCCESS" => PrCheckStatus::Passed,
        "PENDING" | "EXPECTED" | "" => PrCheckStatus::Pending,
        "FAILURE" | "ERROR" => PrCheckStatus::Failed,
        _ => PrCheckStatus::Pending,
    }
}

fn summarize_checks(raw_checks: Vec<RawGhStatusCheck>) -> PrChecksSummary {
    // Deduplicate checks with the same (workflow_name, name), keeping the most
    // recent run by timestamp (or the later entry when timestamps are absent).
    let mut dedup: BTreeMap<(String, String), (String, PrCheckItem)> = BTreeMap::new();

    for entry in raw_checks {
        let is_status_context =
            entry.typename == "StatusContext" || (entry.name.is_none() && entry.context.is_some());

        let (name, workflow_name, status, conclusion, details_url, ts) = if is_status_context {
            let ctx = entry
                .context
                .unwrap_or_else(|| "status".to_string())
                .trim()
                .to_string();
            let st = classify_status_context(entry.state.as_deref());
            let concl = entry.state.filter(|s| !s.trim().is_empty());
            let url = entry.target_url.filter(|s| !s.trim().is_empty());
            (ctx, None, st, concl, url, String::new())
        } else {
            let nm = entry
                .name
                .unwrap_or_else(|| "check".to_string())
                .trim()
                .to_string();
            let wf = entry
                .workflow_name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let st = classify_check_run(entry.status.as_deref(), entry.conclusion.as_deref());
            let concl = entry
                .conclusion
                .filter(|s| !s.trim().is_empty())
                .or_else(|| entry.status.filter(|s| !s.trim().is_empty()));
            let url = entry.details_url.filter(|s| !s.trim().is_empty());
            let ts = entry
                .completed_at
                .or(entry.started_at)
                .unwrap_or_default();
            (nm, wf, st, concl, url, ts)
        };

        if name.is_empty() {
            continue;
        }
        let key = (workflow_name.clone().unwrap_or_default(), name.clone());
        let item = PrCheckItem {
            name,
            workflow_name,
            status,
            conclusion,
            details_url,
        };

        match dedup.get(&key) {
            Some((existing_ts, _)) if !existing_ts.is_empty() && !ts.is_empty() && ts < *existing_ts => {
                // Existing entry is newer; keep it.
            }
            _ => {
                dedup.insert(key, (ts, item));
            }
        }
    }

    let mut checks: Vec<PrCheckItem> = dedup.into_values().map(|(_, item)| item).collect();
    // Show failed checks first, then pending, then passed, then neutral.
    checks.sort_by_key(|c| match c.status {
        PrCheckStatus::Failed => 0,
        PrCheckStatus::Pending => 1,
        PrCheckStatus::Passed => 2,
        PrCheckStatus::Neutral => 3,
        PrCheckStatus::None => 4,
    });

    let mut passed = 0;
    let mut pending = 0;
    let mut failed = 0;
    let mut neutral = 0;

    for c in &checks {
        match c.status {
            PrCheckStatus::Passed => passed += 1,
            PrCheckStatus::Pending => pending += 1,
            PrCheckStatus::Failed => failed += 1,
            PrCheckStatus::Neutral => neutral += 1,
            PrCheckStatus::None => {}
        }
    }

    let total = checks.len();
    let overall = if total == 0 {
        PrCheckStatus::None
    } else if failed > 0 {
        PrCheckStatus::Failed
    } else if pending > 0 {
        PrCheckStatus::Pending
    } else if passed > 0 {
        PrCheckStatus::Passed
    } else {
        PrCheckStatus::Neutral
    };

    PrChecksSummary {
        status: overall,
        total,
        passed,
        pending,
        failed,
        neutral,
        checks,
    }
}

fn summarize_reviews(
    review_decision: Option<String>,
    latest_reviews: Vec<RawGhReview>,
    review_requests: Vec<RawGhReviewRequest>,
) -> PrReviewSummary {
    let mut approved_set: BTreeSet<String> = BTreeSet::new();
    let mut changes_set: BTreeSet<String> = BTreeSet::new();
    let mut commented_set: BTreeSet<String> = BTreeSet::new();

    for rev in latest_reviews {
        let login = rev
            .author
            .and_then(|a| a.login)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "reviewer".to_string());
        match rev.state.trim().to_ascii_uppercase().as_str() {
            "APPROVED" => {
                approved_set.insert(login);
            }
            "CHANGES_REQUESTED" => {
                changes_set.insert(login);
            }
            "COMMENTED" => {
                commented_set.insert(login);
            }
            _ => {}
        }
    }

    // Remove logins from commented if they also have an explicit approve or changes_requested.
    for login in approved_set.iter().chain(changes_set.iter()) {
        commented_set.remove(login);
    }

    let mut pending_set: BTreeSet<String> = BTreeSet::new();
    for req in review_requests {
        if let Some(name) = req
            .login
            .or(req.slug)
            .or(req.name)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            pending_set.insert(name);
        }
    }

    let decision = review_decision
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty());

    let status = if decision.as_deref() == Some("CHANGES_REQUESTED") || !changes_set.is_empty() {
        PrReviewStatus::ChangesRequested
    } else if decision.as_deref() == Some("APPROVED") || !approved_set.is_empty() {
        PrReviewStatus::Approved
    } else if !commented_set.is_empty() && decision.as_deref() != Some("REVIEW_REQUIRED") {
        PrReviewStatus::Commented
    } else {
        PrReviewStatus::Pending
    };

    PrReviewSummary {
        status,
        review_decision: decision,
        approved_by: approved_set.into_iter().collect(),
        changes_requested_by: changes_set.into_iter().collect(),
        commented_by: commented_set.into_iter().collect(),
        pending_reviewers: pending_set.into_iter().collect(),
    }
}

fn select_best_pr(prs: Vec<RawGhPr>) -> Option<BranchPrInfo> {
    if prs.is_empty() {
        return None;
    }
    // Prefer an OPEN PR; otherwise pick the most recently updated PR.
    let best = prs
        .into_iter()
        .max_by(|a, b| {
            let a_open = a.state.eq_ignore_ascii_case("OPEN");
            let b_open = b.state.eq_ignore_ascii_case("OPEN");
            a_open
                .cmp(&b_open)
                .then_with(|| a.updated_at.cmp(&b.updated_at))
                .then_with(|| a.number.cmp(&b.number))
        })?;

    let checks = summarize_checks(best.status_check_rollup);
    let review = summarize_reviews(best.review_decision, best.latest_reviews, best.review_requests);

    Some(BranchPrInfo {
        number: best.number,
        title: best.title,
        url: best.url,
        state: best.state.to_ascii_uppercase(),
        is_draft: best.is_draft,
        head_ref_name: best.head_ref_name,
        base_ref_name: best.base_ref_name,
        head_ref_oid: best.head_ref_oid.filter(|s| !s.trim().is_empty()),
        author: best.author.and_then(|a| a.login).filter(|s| !s.is_empty()),
        updated_at: best.updated_at.filter(|s| !s.trim().is_empty()),
        merge_state_status: best.merge_state_status.filter(|s| !s.trim().is_empty()),
        checks,
        review,
    })
}

fn looks_like_auth_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("not logged into")
        || lower.contains("to get started with github cli")
        || lower.contains("authentication")
        || lower.contains("gh auth login")
        || lower.contains("http 401")
        || lower.contains("bad credentials")
        || lower.contains("no oauth token")
}

/// Queries the PR corresponding to `branch` on the GitHub repository identified
/// by `remote_url`, using the locally authenticated `gh` CLI.
pub fn lookup_branch_pr(remote_url: &str, branch: &str) -> BranchPrLookup {
    let branch_trimmed = branch.trim();
    if branch_trimmed.is_empty()
        || branch_trimmed == "HEAD"
        || branch_trimmed.starts_with("HEAD ")
    {
        return BranchPrLookup {
            status: BranchPrLookupStatus::DetachedHead,
            host: None,
            repo_full_name: None,
            pr: None,
            message: None,
        };
    }

    let Some(repo_ref) = parse_github_remote(remote_url) else {
        return BranchPrLookup {
            status: BranchPrLookupStatus::NoRemote,
            host: None,
            repo_full_name: None,
            pr: None,
            message: Some("Invalid or unsupported remote URL".to_string()),
        };
    };

    let repo_full_name = format!("{}/{}", repo_ref.owner, repo_ref.repo);

    let Some(bin) = resolve_gh_binary() else {
        return BranchPrLookup {
            status: BranchPrLookupStatus::GhMissing,
            host: Some(repo_ref.host),
            repo_full_name: Some(repo_full_name),
            pr: None,
            message: None,
        };
    };

    let fields = "number,title,url,state,isDraft,headRefName,baseRefName,headRefOid,reviewDecision,latestReviews,reviewRequests,statusCheckRollup,mergeStateStatus,author,updatedAt";
    let output = match gh_command(&bin)
        .args([
            "pr",
            "list",
            "--repo",
            &repo_ref.https_url,
            "--head",
            branch_trimmed,
            "--state",
            "all",
            "--limit",
            "5",
            "--json",
            fields,
        ])
        .output()
    {
        Ok(o) => o,
        Err(err) => {
            return BranchPrLookup {
                status: BranchPrLookupStatus::Error,
                host: Some(repo_ref.host),
                repo_full_name: Some(repo_full_name),
                pr: None,
                message: Some(err.to_string()),
            };
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if looks_like_auth_error(&stderr) {
            return BranchPrLookup {
                status: BranchPrLookupStatus::HostNotAuthenticated,
                host: Some(repo_ref.host),
                repo_full_name: Some(repo_full_name),
                pr: None,
                message: if stderr.is_empty() { None } else { Some(stderr) },
            };
        }
        return BranchPrLookup {
            status: BranchPrLookupStatus::Error,
            host: Some(repo_ref.host),
            repo_full_name: Some(repo_full_name),
            pr: None,
            message: Some(if stderr.is_empty() {
                "gh pr list failed".to_string()
            } else {
                stderr
            }),
        };
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let raw_prs: Vec<RawGhPr> = match serde_json::from_str(&stdout) {
        Ok(v) => v,
        Err(err) => {
            return BranchPrLookup {
                status: BranchPrLookupStatus::Error,
                host: Some(repo_ref.host),
                repo_full_name: Some(repo_full_name),
                pr: None,
                message: Some(format!("Failed to parse gh output: {err}")),
            };
        }
    };

    match select_best_pr(raw_prs) {
        Some(pr) => BranchPrLookup {
            status: BranchPrLookupStatus::Found,
            host: Some(repo_ref.host),
            repo_full_name: Some(repo_full_name),
            pr: Some(pr),
            message: None,
        },
        None => BranchPrLookup {
            status: BranchPrLookupStatus::NoPr,
            host: Some(repo_ref.host),
            repo_full_name: Some(repo_full_name),
            pr: None,
            message: None,
        },
    }
}

// ---------------------------------------------------------------------------
// PR Review Discussion Sync & Mutations (Phase 1 + Phase 2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrReviewComment {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database_id: Option<u64>,
    pub author: String,
    pub body: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrReviewThread {
    pub id: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_start_line: Option<u32>,
    /// `"RIGHT"` (new/head side) or `"LEFT"` (old/base side).
    pub diff_side: String,
    pub is_resolved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
    pub is_outdated: bool,
    pub comments: Vec<PrReviewComment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrConversationComment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrReviewDiscussion {
    pub pr_number: u64,
    pub pr_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_ref_oid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer_login: Option<String>,
    pub threads: Vec<PrReviewThread>,
    pub issue_comments: Vec<PrConversationComment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrReviewThreadResolvedResult {
    pub id: String,
    pub is_resolved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrNewInlineComment {
    pub path: String,
    pub line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_line: Option<u32>,
    /// `"RIGHT"` or `"LEFT"` (also accepts `"new"`/`"old"`/`"full"` and normalizes).
    pub side: String,
    pub body: String,
}

fn require_gh_and_repo(remote_url: &str) -> Result<(PathBuf, GitHubRepoRef), String> {
    let repo_ref = parse_github_remote(remote_url)
        .ok_or_else(|| "Invalid or unsupported GitHub remote URL.".to_string())?;
    let bin = resolve_gh_binary()
        .ok_or_else(|| "GitHub CLI (`gh`) is not installed or not found in PATH.".to_string())?;
    Ok((bin, repo_ref))
}

fn run_gh_graphql(
    bin: &Path,
    host: &str,
    query: &str,
    str_vars: &[(&str, &str)],
    typed_vars: &[(&str, String)],
) -> Result<serde_json::Value, String> {
    let mut cmd = gh_command(bin);
    cmd.arg("api")
        .arg("--hostname")
        .arg(host)
        .arg("graphql")
        .arg("-f")
        .arg(format!("query={query}"));
    for (k, v) in str_vars {
        cmd.arg("-f").arg(format!("{k}={v}"));
    }
    for (k, v) in typed_vars {
        cmd.arg("-F").arg(format!("{k}={v}"));
    }
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to invoke `gh api graphql`: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if !output.status.success() {
        if looks_like_auth_error(&stderr) {
            return Err(format!(
                "Host `{host}` is not authenticated in `gh`. Run `gh auth login -h {host}`."
            ));
        }
        // GraphQL errors sometimes appear in stdout JSON even on non-zero exit.
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stdout) {
            if let Some(msg) = extract_graphql_error_message(&val) {
                return Err(msg);
            }
        }
        return Err(if stderr.is_empty() {
            format!("`gh api graphql` failed with exit code {:?}", output.status.code())
        } else {
            stderr
        });
    }

    let val: serde_json::Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse GitHub GraphQL response: {e}"))?;
    if let Some(msg) = extract_graphql_error_message(&val) {
        return Err(msg);
    }
    Ok(val)
}

fn run_gh_rest_json(
    bin: &Path,
    host: &str,
    method: &str,
    endpoint: &str,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let serialized = serde_json::to_vec(payload)
        .map_err(|e| format!("Failed to serialize GitHub API payload: {e}"))?;

    let mut cmd = gh_command(bin);
    cmd.arg("api")
        .arg("--hostname")
        .arg(host)
        .arg("--method")
        .arg(method)
        .arg(endpoint)
        .arg("--input")
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `gh api`: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(&serialized)
            .map_err(|e| format!("Failed to write request body to `gh api`: {e}"))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed to wait for `gh api`: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if !output.status.success() {
        if looks_like_auth_error(&stderr) {
            return Err(format!(
                "Host `{host}` is not authenticated in `gh`. Run `gh auth login -h {host}`."
            ));
        }
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stdout) {
            if let Some(msg) = val.get("message").and_then(|m| m.as_str()) {
                let mut full = msg.to_string();
                if let Some(errs) = val.get("errors").and_then(|e| e.as_array()) {
                    let details: Vec<String> = errs
                        .iter()
                        .filter_map(|e| {
                            e.as_str()
                                .map(|s| s.to_string())
                                .or_else(|| e.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()))
                        })
                        .collect();
                    if !details.is_empty() {
                        full = format!("{full}: {}", details.join("; "));
                    }
                }
                return Err(full);
            }
        }
        return Err(if stderr.is_empty() {
            format!("`gh api {endpoint}` failed with exit code {:?}", output.status.code())
        } else {
            stderr
        });
    }

    if stdout.trim().is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse GitHub REST response: {e}"))
}

fn extract_graphql_error_message(val: &serde_json::Value) -> Option<String> {
    let errors = val.get("errors")?.as_array()?;
    let msgs: Vec<String> = errors
        .iter()
        .filter_map(|e| e.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()))
        .collect();
    if msgs.is_empty() {
        None
    } else {
        Some(msgs.join("; "))
    }
}

fn parse_graphql_discussion_response(
    pr_number: u64,
    val: &serde_json::Value,
) -> Result<PrReviewDiscussion, String> {
    let data = val
        .get("data")
        .ok_or_else(|| "GitHub GraphQL response missing `data` field.".to_string())?;
    let viewer_login = data
        .get("viewer")
        .and_then(|v| v.get("login"))
        .and_then(|l| l.as_str())
        .map(|s| s.to_string());
    let pr = data
        .get("repository")
        .and_then(|r| r.get("pullRequest"))
        .ok_or_else(|| format!("Pull Request #{pr_number} not found."))?;

    let pr_node_id = pr
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let head_ref_oid = pr
        .get("headRefOid")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut threads = Vec::new();
    if let Some(nodes) = pr
        .get("reviewThreads")
        .and_then(|rt| rt.get("nodes"))
        .and_then(|n| n.as_array())
    {
        for node in nodes {
            if node.is_null() {
                continue;
            }
            let id = node
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let path = node
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            if id.is_empty() || path.is_empty() {
                continue;
            }
            let line = node.get("line").and_then(|v| v.as_u64()).map(|n| n as u32);
            let start_line = node
                .get("startLine")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            let original_line = node
                .get("originalLine")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            let original_start_line = node
                .get("originalStartLine")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            let diff_side = node
                .get("diffSide")
                .and_then(|v| v.as_str())
                .unwrap_or("RIGHT")
                .to_ascii_uppercase();
            let is_resolved = node
                .get("isResolved")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let is_outdated = node
                .get("isOutdated")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let resolved_by = node
                .get("resolvedBy")
                .and_then(|rb| rb.get("login"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let mut comments = Vec::new();
            if let Some(c_nodes) = node
                .get("comments")
                .and_then(|c| c.get("nodes"))
                .and_then(|n| n.as_array())
            {
                for cn in c_nodes {
                    if cn.is_null() {
                        continue;
                    }
                    if let Some(parsed) = parse_review_comment_node(cn) {
                        comments.push(parsed);
                    }
                }
            }

            threads.push(PrReviewThread {
                id,
                path,
                line,
                start_line,
                original_line,
                original_start_line,
                diff_side,
                is_resolved,
                resolved_by,
                is_outdated,
                comments,
            });
        }
    }

    let mut issue_comments = Vec::new();
    if let Some(nodes) = pr
        .get("comments")
        .and_then(|c| c.get("nodes"))
        .and_then(|n| n.as_array())
    {
        for node in nodes {
            if node.is_null() {
                continue;
            }
            let id = node
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let body = node
                .get("body")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let author = node
                .get("author")
                .and_then(|a| a.get("login"))
                .and_then(|v| v.as_str())
                .unwrap_or("ghost")
                .to_string();
            let created_at = node
                .get("createdAt")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let url = node
                .get("url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if !id.is_empty() {
                issue_comments.push(PrConversationComment {
                    id,
                    author,
                    body,
                    created_at,
                    url,
                });
            }
        }
    }

    Ok(PrReviewDiscussion {
        pr_number,
        pr_node_id,
        head_ref_oid,
        viewer_login,
        threads,
        issue_comments,
    })
}

fn parse_review_comment_node(node: &serde_json::Value) -> Option<PrReviewComment> {
    let id = node.get("id")?.as_str()?.to_string();
    let author = node
        .get("author")
        .and_then(|a| a.get("login"))
        .and_then(|v| v.as_str())
        .unwrap_or("ghost")
        .to_string();
    let body = node
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let created_at = node
        .get("createdAt")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let updated_at = node
        .get("updatedAt")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let url = node
        .get("url")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let database_id = node.get("databaseId").and_then(|v| v.as_u64());
    Some(PrReviewComment {
        id,
        database_id,
        author,
        body,
        created_at,
        updated_at,
        url,
    })
}

/// Fetches all inline review threads and top-level conversation comments for a PR.
pub fn fetch_pr_review_discussion(
    remote_url: &str,
    pr_number: u64,
) -> Result<PrReviewDiscussion, String> {
    let (bin, repo_ref) = require_gh_and_repo(remote_url)?;
    const QUERY: &str = r#"
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id
      headRefOid
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          startLine
          originalLine
          originalStartLine
          diffSide
          resolvedBy { login }
          comments(first: 50) {
            nodes {
              id
              databaseId
              author { login }
              body
              createdAt
              updatedAt
              url
            }
          }
        }
      }
      comments(last: 50) {
        nodes {
          id
          author { login }
          body
          createdAt
          url
        }
      }
    }
  }
}
"#;
    let val = run_gh_graphql(
        &bin,
        &repo_ref.host,
        QUERY,
        &[("owner", &repo_ref.owner), ("repo", &repo_ref.repo)],
        &[("number", pr_number.to_string())],
    )?;
    parse_graphql_discussion_response(pr_number, &val)
}

/// Replies to an existing PR inline review thread and returns the created comment.
pub fn reply_to_pr_review_thread(
    remote_url: &str,
    thread_id: &str,
    body: &str,
) -> Result<PrReviewComment, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err("Reply body cannot be empty.".to_string());
    }
    let (bin, repo_ref) = require_gh_and_repo(remote_url)?;
    const MUTATION: &str = r#"
mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment {
      id
      databaseId
      author { login }
      body
      createdAt
      updatedAt
      url
    }
  }
}
"#;
    let val = run_gh_graphql(
        &bin,
        &repo_ref.host,
        MUTATION,
        &[("threadId", thread_id), ("body", trimmed)],
        &[],
    )?;
    let comment_node = val
        .get("data")
        .and_then(|d| d.get("addPullRequestReviewThreadReply"))
        .and_then(|r| r.get("comment"))
        .ok_or_else(|| "GitHub did not return the created reply comment.".to_string())?;
    parse_review_comment_node(comment_node)
        .ok_or_else(|| "Failed to parse created reply comment.".to_string())
}

/// Resolves or unresolves a PR inline review thread.
pub fn set_pr_review_thread_resolved(
    remote_url: &str,
    thread_id: &str,
    resolved: bool,
) -> Result<PrReviewThreadResolvedResult, String> {
    let (bin, repo_ref) = require_gh_and_repo(remote_url)?;
    let (mutation, field_name) = if resolved {
        (
            r#"
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
      resolvedBy { login }
    }
  }
}
"#,
            "resolveReviewThread",
        )
    } else {
        (
            r#"
mutation($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) {
    thread {
      id
      isResolved
      resolvedBy { login }
    }
  }
}
"#,
            "unresolveReviewThread",
        )
    };

    let val = run_gh_graphql(&bin, &repo_ref.host, mutation, &[("threadId", thread_id)], &[])?;
    let thread = val
        .get("data")
        .and_then(|d| d.get(field_name))
        .and_then(|r| r.get("thread"))
        .ok_or_else(|| "GitHub did not return the updated review thread.".to_string())?;
    Ok(PrReviewThreadResolvedResult {
        id: thread
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(thread_id)
            .to_string(),
        is_resolved: thread
            .get("isResolved")
            .and_then(|v| v.as_bool())
            .unwrap_or(resolved),
        resolved_by: thread
            .get("resolvedBy")
            .and_then(|rb| rb.get("login"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    })
}

/// Posts a top-level conversation comment on a PR.
pub fn add_pr_issue_comment(
    remote_url: &str,
    pr_number: u64,
    body: &str,
) -> Result<PrConversationComment, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err("Comment body cannot be empty.".to_string());
    }
    let (bin, repo_ref) = require_gh_and_repo(remote_url)?;
    let endpoint = format!(
        "repos/{}/{}/issues/{}/comments",
        repo_ref.owner, repo_ref.repo, pr_number
    );
    let payload = serde_json::json!({ "body": trimmed });
    let val = run_gh_rest_json(&bin, &repo_ref.host, "POST", &endpoint, &payload)?;
    let id = val
        .get("node_id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| val.get("id").and_then(|v| v.as_u64()).map(|n| n.to_string()))
        .unwrap_or_else(|| format!("comment-{pr_number}"));
    let author = val
        .get("user")
        .and_then(|u| u.get("login"))
        .and_then(|v| v.as_str())
        .unwrap_or("you")
        .to_string();
    let created_at = val
        .get("created_at")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let ret_body = val
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or(trimmed)
        .to_string();

    Ok(PrConversationComment {
        id,
        author,
        body: ret_body,
        created_at,
        url,
    })
}

fn normalize_review_side(side: &str) -> &'static str {
    match side.trim().to_ascii_lowercase().as_str() {
        "left" | "old" => "LEFT",
        _ => "RIGHT",
    }
}

fn build_submit_review_payload(
    event: &str,
    body: &str,
    comments: &[PrNewInlineComment],
    commit_id: Option<&str>,
) -> Result<serde_json::Value, String> {
    let normalized_event = match event.trim().to_ascii_uppercase().as_str() {
        "APPROVE" => "APPROVE",
        "REQUEST_CHANGES" => "REQUEST_CHANGES",
        "COMMENT" => "COMMENT",
        other => return Err(format!("Unsupported PR review event: {other}")),
    };

    let trimmed_body = body.trim();
    let mut formatted_comments = Vec::new();
    for item in comments {
        let c_body = item.body.trim();
        let c_path = item.path.trim();
        if c_body.is_empty() || c_path.is_empty() || item.line == 0 {
            continue;
        }
        let side = normalize_review_side(&item.side);
        let mut obj = serde_json::Map::new();
        obj.insert("path".into(), serde_json::Value::String(c_path.to_string()));
        obj.insert("line".into(), serde_json::Value::Number(item.line.into()));
        obj.insert("side".into(), serde_json::Value::String(side.to_string()));
        obj.insert("body".into(), serde_json::Value::String(c_body.to_string()));
        if let Some(start) = item.start_line {
            if start > 0 && start < item.line {
                obj.insert("start_line".into(), serde_json::Value::Number(start.into()));
                obj.insert(
                    "start_side".into(),
                    serde_json::Value::String(side.to_string()),
                );
            }
        }
        formatted_comments.push(serde_json::Value::Object(obj));
    }

    if normalized_event != "APPROVE" && trimmed_body.is_empty() && formatted_comments.is_empty() {
        return Err(
            "Please provide a review comment or at least one inline comment before submitting."
                .to_string(),
        );
    }

    let mut root = serde_json::Map::new();
    root.insert(
        "event".into(),
        serde_json::Value::String(normalized_event.to_string()),
    );
    if !trimmed_body.is_empty() {
        root.insert(
            "body".into(),
            serde_json::Value::String(trimmed_body.to_string()),
        );
    }
    if let Some(sha) = commit_id.map(str::trim).filter(|s| !s.is_empty()) {
        root.insert(
            "commit_id".into(),
            serde_json::Value::String(sha.to_string()),
        );
    }
    if !formatted_comments.is_empty() {
        root.insert(
            "comments".into(),
            serde_json::Value::Array(formatted_comments),
        );
    }

    Ok(serde_json::Value::Object(root))
}

/// Submits a GitHub PR Review (`COMMENT`, `APPROVE`, or `REQUEST_CHANGES`) with
/// optional summary body and inline diff comments in one atomic API call.
pub fn submit_pr_review(
    remote_url: &str,
    pr_number: u64,
    event: &str,
    body: &str,
    comments: Vec<PrNewInlineComment>,
    commit_id: Option<&str>,
) -> Result<(), String> {
    let (bin, repo_ref) = require_gh_and_repo(remote_url)?;
    let payload = build_submit_review_payload(event, body, &comments, commit_id)?;
    let endpoint = format!(
        "repos/{}/{}/pulls/{}/reviews",
        repo_ref.owner, repo_ref.repo, pr_number
    );
    run_gh_rest_json(&bin, &repo_ref.host, "POST", &endpoint, &payload)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_github_and_enterprise_remote_urls() {
        let gh = parse_github_remote("https://github.com/acme/widget.git").unwrap();
        assert_eq!(gh.host, "github.com");
        assert_eq!(gh.owner, "acme");
        assert_eq!(gh.repo, "widget");
        assert_eq!(gh.https_url, "https://github.com/acme/widget");

        let ghe = parse_github_remote("git@git.example.org:platform/core-service.git").unwrap();
        assert_eq!(ghe.host, "git.example.org");
        assert_eq!(ghe.owner, "platform");
        assert_eq!(ghe.repo, "core-service");
        assert_eq!(ghe.https_url, "https://git.example.org/platform/core-service");

        let with_extra_path =
            parse_github_remote("https://git.example.org/platform/core-service/pulls").unwrap();
        assert_eq!(with_extra_path.repo, "core-service");
        assert_eq!(
            with_extra_path.https_url,
            "https://git.example.org/platform/core-service"
        );

        assert!(parse_github_remote("").is_none());
        assert!(parse_github_remote("https://github.com/only-owner").is_none());
    }

    #[test]
    fn parses_gh_auth_status_json_multi_host() {
        let sample = r#"{
            "hosts": {
                "github.com": [{
                    "state": "success",
                    "active": true,
                    "host": "github.com",
                    "login": "octocat",
                    "tokenSource": "keyring",
                    "scopes": "repo, read:org",
                    "gitProtocol": "https"
                }],
                "git.example.org": [{
                    "state": "success",
                    "active": true,
                    "host": "git.example.org",
                    "login": "devuser",
                    "tokenSource": "keyring",
                    "scopes": "repo",
                    "gitProtocol": "ssh"
                }]
            }
        }"#;
        let hosts = parse_gh_auth_json(sample).unwrap();
        assert_eq!(hosts.len(), 2);
        assert_eq!(hosts[0].host, "git.example.org");
        assert!(hosts[0].authenticated);
        assert_eq!(hosts[0].login, "devuser");
        assert_eq!(hosts[1].host, "github.com");
        assert_eq!(hosts[1].git_protocol.as_deref(), Some("https"));
    }

    #[test]
    fn parses_gh_auth_status_plain_text_fallback() {
        let sample = "\
github.com
  ✓ Logged in to github.com account octocat (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token scopes: 'gist', 'read:org', 'repo'

git.example.org
  ✓ Logged in to git.example.org account devuser (keyring)
  - Active account: true
  - Git operations protocol: ssh
";
        let hosts = parse_gh_auth_text(sample);
        assert_eq!(hosts.len(), 2);
        assert_eq!(hosts[0].host, "git.example.org");
        assert_eq!(hosts[0].login, "devuser");
        assert_eq!(hosts[0].git_protocol.as_deref(), Some("ssh"));
        assert_eq!(hosts[1].host, "github.com");
        assert_eq!(hosts[1].login, "octocat");
        assert_eq!(hosts[1].scopes.as_deref(), Some("gist, read:org, repo"));
    }

    #[test]
    fn separates_automated_checks_and_human_review_approvals() {
        let sample = r#"[
            {
                "number": 42,
                "title": "Add remote status",
                "url": "https://git.example.org/acme/demo/pull/42",
                "state": "OPEN",
                "isDraft": false,
                "headRefName": "feat/status",
                "baseRefName": "main",
                "headRefOid": "abc1234",
                "author": {"login": "alice"},
                "updatedAt": "2026-01-02T10:00:00Z",
                "reviewDecision": "",
                "latestReviews": [
                    {"author": {"login": "bob"}, "state": "APPROVED"},
                    {"author": {"login": "carol"}, "state": "COMMENTED"}
                ],
                "reviewRequests": [
                    {"login": "dave"}
                ],
                "statusCheckRollup": [
                    {
                        "__typename": "CheckRun",
                        "name": "Build",
                        "workflowName": "CI",
                        "status": "COMPLETED",
                        "conclusion": "FAILURE",
                        "startedAt": "2026-01-02T09:00:00Z",
                        "completedAt": "2026-01-02T09:02:00Z",
                        "detailsUrl": "https://git.example.org/runs/1"
                    },
                    {
                        "__typename": "CheckRun",
                        "name": "Build",
                        "workflowName": "CI",
                        "status": "COMPLETED",
                        "conclusion": "SUCCESS",
                        "startedAt": "2026-01-02T09:10:00Z",
                        "completedAt": "2026-01-02T09:12:00Z",
                        "detailsUrl": "https://git.example.org/runs/2"
                    },
                    {
                        "__typename": "StatusContext",
                        "context": "ci/jenkins",
                        "state": "SUCCESS",
                        "targetUrl": "https://jenkins.example.org/job/42"
                    }
                ]
            }
        ]"#;
        let raw: Vec<RawGhPr> = serde_json::from_str(sample).unwrap();
        let pr = select_best_pr(raw).unwrap();
        assert_eq!(pr.number, 42);
        // Newer Build run succeeded + Jenkins succeeded -> overall passed
        assert_eq!(pr.checks.status, PrCheckStatus::Passed);
        assert_eq!(pr.checks.total, 2);
        assert_eq!(pr.checks.passed, 2);
        assert_eq!(pr.checks.failed, 0);
        // Even with empty reviewDecision (no branch protection), Bob's approval is detected
        assert_eq!(pr.review.status, PrReviewStatus::Approved);
        assert_eq!(pr.review.approved_by, vec!["bob"]);
        assert_eq!(pr.review.commented_by, vec!["carol"]);
        assert_eq!(pr.review.pending_reviewers, vec!["dave"]);
    }

    #[test]
    fn parses_pr_review_discussion_graphql_response() {
        let sample: serde_json::Value = serde_json::json!({
            "data": {
                "viewer": { "login": "alice" },
                "repository": {
                    "pullRequest": {
                        "id": "PR_kwDO123",
                        "headRefOid": "deadbeef1234",
                        "reviewThreads": {
                            "nodes": [
                                {
                                    "id": "PRRT_1",
                                    "isResolved": false,
                                    "isOutdated": false,
                                    "path": "src/main.rs",
                                    "line": 45,
                                    "startLine": 42,
                                    "originalLine": 45,
                                    "originalStartLine": 42,
                                    "diffSide": "RIGHT",
                                    "resolvedBy": null,
                                    "comments": {
                                        "nodes": [
                                            {
                                                "id": "PRRC_1",
                                                "databaseId": 1001,
                                                "author": { "login": "bob" },
                                                "body": "Please handle empty input here.",
                                                "createdAt": "2026-01-03T10:00:00Z",
                                                "updatedAt": "2026-01-03T10:00:00Z",
                                                "url": "https://git.example.org/acme/demo/pull/42#discussion_r1001"
                                            }
                                        ]
                                    }
                                },
                                {
                                    "id": "PRRT_2",
                                    "isResolved": true,
                                    "isOutdated": true,
                                    "path": "src/lib.rs",
                                    "line": null,
                                    "startLine": null,
                                    "originalLine": 12,
                                    "originalStartLine": null,
                                    "diffSide": "LEFT",
                                    "resolvedBy": { "login": "alice" },
                                    "comments": { "nodes": [] }
                                }
                            ]
                        },
                        "comments": {
                            "nodes": [
                                {
                                    "id": "IC_1",
                                    "author": { "login": "carol" },
                                    "body": "Overall looks great!",
                                    "createdAt": "2026-01-03T11:00:00Z",
                                    "url": "https://git.example.org/acme/demo/pull/42#issuecomment-1"
                                }
                            ]
                        }
                    }
                }
            }
        });
        let discussion = parse_graphql_discussion_response(42, &sample).unwrap();
        assert_eq!(discussion.pr_number, 42);
        assert_eq!(discussion.pr_node_id, "PR_kwDO123");
        assert_eq!(discussion.viewer_login.as_deref(), Some("alice"));
        assert_eq!(discussion.threads.len(), 2);
        assert_eq!(discussion.threads[0].path, "src/main.rs");
        assert_eq!(discussion.threads[0].start_line, Some(42));
        assert_eq!(discussion.threads[0].line, Some(45));
        assert_eq!(discussion.threads[0].comments[0].author, "bob");
        assert!(discussion.threads[1].is_resolved);
        assert!(discussion.threads[1].is_outdated);
        assert_eq!(discussion.threads[1].resolved_by.as_deref(), Some("alice"));
        assert_eq!(discussion.issue_comments.len(), 1);
        assert_eq!(discussion.issue_comments[0].author, "carol");
    }

    #[test]
    fn builds_submit_review_payload_with_multiline_comments_and_validation() {
        let payload = build_submit_review_payload(
            "REQUEST_CHANGES",
            "A few small items",
            &[PrNewInlineComment {
                path: "src/app.ts".into(),
                line: 25,
                start_line: Some(20),
                side: "old".into(),
                body: "Avoid mutating prop directly".into(),
            }],
            Some("abc123"),
        )
        .unwrap();
        assert_eq!(payload["event"], "REQUEST_CHANGES");
        assert_eq!(payload["body"], "A few small items");
        assert_eq!(payload["commit_id"], "abc123");
        assert_eq!(payload["comments"][0]["side"], "LEFT");
        assert_eq!(payload["comments"][0]["start_side"], "LEFT");
        assert_eq!(payload["comments"][0]["start_line"], 20);
        assert_eq!(payload["comments"][0]["line"], 25);

        // Bare APPROVE without body/comments is valid and omits empty comments array
        let approve = build_submit_review_payload("APPROVE", "", &[], None).unwrap();
        assert_eq!(approve["event"], "APPROVE");
        assert!(approve.get("comments").is_none());

        // COMMENT with neither body nor inline comments is rejected
        assert!(build_submit_review_payload("COMMENT", "  ", &[], None).is_err());
    }
}
