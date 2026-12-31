use super::types::{CopilotAccountEntry, CopilotAccountsState};
use crate::error::{HelenaError, Result};
use crate::model::CopilotAccountRef;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub const DEFAULT_COPILOT_HOST: &str = "https://github.com";

/// Precedence order honored by GitHub Copilot CLI (`copilot help environment`).
const ENV_TOKEN_VARS: [&str; 3] = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/// Timeout for OS keychain / secret-store lookups so a dismissed or stalled
/// system authorization dialog can never wedge a background worker indefinitely.
const KEYCHAIN_TIMEOUT: Duration = Duration::from_secs(15);

/// Normalize a GitHub host string into canonical `https://<host>` form without trailing slash.
pub fn normalize_copilot_host(host: &str) -> String {
    let trimmed = host.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return DEFAULT_COPILOT_HOST.to_string();
    }
    if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("https://{}", rest.to_ascii_lowercase())
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("http://{}", rest.to_ascii_lowercase())
    } else {
        format!("https://{}", trimmed.to_ascii_lowercase())
    }
}

pub fn accounts_match(a: &CopilotAccountRef, b: &CopilotAccountRef) -> bool {
    a.login == b.login
        && normalize_copilot_host(&a.host).eq_ignore_ascii_case(&normalize_copilot_host(&b.host))
}

pub fn copilot_quota_endpoint_for_host(host: &str) -> String {
    let base = normalize_copilot_host(host);
    if base.eq_ignore_ascii_case(DEFAULT_COPILOT_HOST) {
        "https://api.github.com/copilot_internal/user".to_string()
    } else {
        format!("{base}/api/v3/copilot_internal/user")
    }
}

/// Safe filesystem key representing a specific Copilot account for per-account caches.
pub fn account_cache_key(account: Option<&CopilotAccountRef>) -> String {
    let Some(acct) = account else {
        return "default".to_string();
    };
    let host = normalize_copilot_host(&acct.host);
    let host_part = host
        .trim_start_matches("https://")
        .trim_start_matches("http://");
    let raw = format!("{host_part}__{}", acct.login);
    let sanitized: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() {
        "default".to_string()
    } else {
        sanitized
    }
}

/// Resolve the Copilot CLI home directory (`$COPILOT_HOME` or `~/.copilot`).
pub fn resolve_copilot_home() -> PathBuf {
    if let Ok(custom) = std::env::var("COPILOT_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".copilot")
}

pub fn copilot_config_path() -> PathBuf {
    resolve_copilot_home().join("config.json")
}

pub fn detect_env_token_override() -> Option<(String, String)> {
    for var in ENV_TOKEN_VARS {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim().to_string();
            if !trimmed.is_empty() {
                return Some((var.to_string(), trimmed));
            }
        }
    }
    None
}

/// Split leading `//` JSONC header comment lines from the JSON body so we can
/// preserve Copilot CLI's managed-file comment header when writing `config.json`.
pub(crate) fn split_leading_comments(raw: &str) -> (String, String) {
    let mut header = String::new();
    let mut rest_offset = 0;

    for segment in raw.split_inclusive('\n') {
        let trimmed = segment.trim_start();
        if trimmed.starts_with("//") || trimmed.is_empty() {
            header.push_str(segment);
            rest_offset += segment.len();
        } else {
            break;
        }
    }
    (header, raw[rest_offset..].to_string())
}

/// Strip `//` line comments outside JSON string literals so JSONC files parse cleanly.
pub(crate) fn strip_jsonc_line_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_string = false;
    let mut escaped = false;
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            out.push(b as char);
            i += 1;
        } else if b == b'"' {
            in_string = true;
            out.push('"');
            i += 1;
        } else if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            // Skip until newline, preserving the newline itself.
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn read_config_json(path: &Path) -> Result<(String, Map<String, Value>)> {
    if !path.exists() {
        return Ok((String::new(), Map::new()));
    }
    let raw = std::fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok((String::new(), Map::new()));
    }
    let (header, body) = split_leading_comments(&raw);
    let cleaned = strip_jsonc_line_comments(&body);
    let parsed: Value = serde_json::from_str(&cleaned).map_err(|e| {
        HelenaError::Acp(format!(
            "Failed to parse Copilot config '{}': {e}",
            path.display()
        ))
    })?;
    let obj = parsed.as_object().cloned().ok_or_else(|| {
        HelenaError::Acp(format!(
            "Copilot config '{}' is not a JSON object",
            path.display()
        ))
    })?;
    Ok((header, obj))
}

fn parse_account_ref(val: &Value) -> Option<CopilotAccountRef> {
    let login = val
        .get("login")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let host = val
        .get("host")
        .and_then(|v| v.as_str())
        .map(normalize_copilot_host)
        .unwrap_or_else(|| DEFAULT_COPILOT_HOST.to_string());
    Some(CopilotAccountRef { login, host })
}

/// Read all logged-in Copilot accounts and active account from a `config.json` path.
pub fn list_copilot_accounts_from_file(path: &Path) -> Result<CopilotAccountsState> {
    let (_, obj) = read_config_json(path)?;

    let active = obj
        .get("lastLoggedInUser")
        .or_else(|| obj.get("last_logged_in_user"))
        .and_then(parse_account_ref);

    let raw_users = obj
        .get("loggedInUsers")
        .or_else(|| obj.get("logged_in_users"))
        .and_then(|v| v.as_array());

    let mut accounts: Vec<CopilotAccountEntry> = Vec::new();
    if let Some(arr) = raw_users {
        for item in arr {
            let Some(acct_ref) = parse_account_ref(item) else {
                continue;
            };
            if accounts.iter().any(|existing| {
                existing.login == acct_ref.login
                    && normalize_copilot_host(&existing.host)
                        .eq_ignore_ascii_case(&acct_ref.host)
            }) {
                continue;
            }
            let kind = item
                .get("kind")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let is_active = active
                .as_ref()
                .map(|act| accounts_match(act, &acct_ref))
                .unwrap_or(false);
            accounts.push(CopilotAccountEntry {
                login: acct_ref.login,
                host: acct_ref.host,
                kind,
                is_active,
            });
        }
    }

    // Ensure `lastLoggedInUser` is always represented even if `loggedInUsers` is missing/stale.
    if let Some(act) = &active {
        if !accounts.iter().any(|e| {
            e.login == act.login
                && normalize_copilot_host(&e.host).eq_ignore_ascii_case(&act.host)
        }) {
            accounts.insert(
                0,
                CopilotAccountEntry {
                    login: act.login.clone(),
                    host: act.host.clone(),
                    kind: None,
                    is_active: true,
                },
            );
        }
    }

    let env_override_var = detect_env_token_override().map(|(var, _)| var);

    Ok(CopilotAccountsState {
        accounts,
        active,
        env_override_var,
        config_path: path.to_string_lossy().to_string(),
    })
}

pub fn list_copilot_accounts() -> Result<CopilotAccountsState> {
    list_copilot_accounts_from_file(&copilot_config_path())
}

/// Update `lastLoggedInUser` (or `last_logged_in_user` when the file uses snake_case)
/// atomically while preserving leading JSONC comments and all unrelated fields.
pub fn set_active_copilot_account_in_file(
    path: &Path,
    target: &CopilotAccountRef,
) -> Result<CopilotAccountsState> {
    let target_login = target.login.trim();
    if target_login.is_empty() {
        return Err(HelenaError::InvalidInput(
            "Copilot account login cannot be empty".into(),
        ));
    }
    let target_host = normalize_copilot_host(&target.host);
    let normalized_target = CopilotAccountRef {
        login: target_login.to_string(),
        host: target_host.clone(),
    };

    let current = list_copilot_accounts_from_file(path)?;
    let exists = current.accounts.iter().any(|entry| {
        entry.login == normalized_target.login
            && normalize_copilot_host(&entry.host)
                .eq_ignore_ascii_case(&normalized_target.host)
    });
    if !exists {
        return Err(HelenaError::NotFound(format!(
            "Copilot account '@{}' ({}) is not signed in. Run `copilot login` first.",
            normalized_target.login, normalized_target.host
        )));
    }

    let (header, mut obj) = read_config_json(path)?;
    let use_snake_case = obj.contains_key("last_logged_in_user")
        && !obj.contains_key("lastLoggedInUser");
    let key = if use_snake_case {
        "last_logged_in_user"
    } else {
        "lastLoggedInUser"
    };

    obj.insert(
        key.to_string(),
        json!({
            "host": normalized_target.host,
            "login": normalized_target.login,
        }),
    );

    let pretty = serde_json::to_string_pretty(&Value::Object(obj))?;
    let mut output = String::with_capacity(header.len() + pretty.len() + 2);
    if !header.is_empty() {
        output.push_str(&header);
        if !header.ends_with('\n') {
            output.push('\n');
        }
    }
    output.push_str(&pretty);
    output.push('\n');

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("config.json"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);
    if let Err(e) = std::fs::write(&tmp_path, output.as_bytes()) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e.into());
    }
    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e.into());
    }

    list_copilot_accounts_from_file(path)
}

pub fn set_active_copilot_account(target: &CopilotAccountRef) -> Result<CopilotAccountsState> {
    set_active_copilot_account_in_file(&copilot_config_path(), target)
}

fn run_command_with_timeout(
    mut cmd: Command,
    timeout: Duration,
) -> Option<std::process::Output> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return child.wait_with_output().ok(),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Candidate credential account keys Copilot CLI uses across versions.
fn keychain_account_candidates(acct: &CopilotAccountRef) -> Vec<String> {
    let host = normalize_copilot_host(&acct.host);
    vec![
        format!("{host}:{}:github", acct.login),
        format!("{host}:{}", acct.login),
    ]
}

fn lookup_plaintext_token_in_config(path: &Path, acct: &CopilotAccountRef) -> Option<String> {
    let (_, obj) = read_config_json(path).ok()?;
    let tokens = obj
        .get("copilot_tokens")
        .or_else(|| obj.get("copilotTokens"))
        .and_then(|v| v.as_object())?;
    for key in keychain_account_candidates(acct) {
        if let Some(tok) = tokens
            .get(&key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(tok.to_string());
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn lookup_os_keychain_token_for_account(acct: &CopilotAccountRef) -> Option<String> {
    for key in keychain_account_candidates(acct) {
        let mut cmd = Command::new("/usr/bin/security");
        cmd.args(["find-generic-password", "-s", "copilot-cli", "-a", &key, "-w"]);
        if let Some(out) = run_command_with_timeout(cmd, KEYCHAIN_TIMEOUT) {
            if out.status.success() {
                let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !token.is_empty() {
                    return Some(token);
                }
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn lookup_os_keychain_token_for_account(acct: &CopilotAccountRef) -> Option<String> {
    for key in keychain_account_candidates(acct) {
        let mut cmd = Command::new("secret-tool");
        cmd.args(["lookup", "service", "copilot-cli", "account", &key]);
        if let Some(out) = run_command_with_timeout(cmd, KEYCHAIN_TIMEOUT) {
            if out.status.success() {
                let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !token.is_empty() {
                    return Some(token);
                }
            }
        }
    }
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn lookup_os_keychain_token_for_account(_acct: &CopilotAccountRef) -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
fn lookup_generic_macos_keychain() -> Option<(String, String)> {
    let mut pw_cmd = Command::new("/usr/bin/security");
    pw_cmd.args(["find-generic-password", "-s", "copilot-cli", "-w"]);
    let out = run_command_with_timeout(pw_cmd, KEYCHAIN_TIMEOUT)?;
    if !out.status.success() {
        return None;
    }
    let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if token.is_empty() {
        return None;
    }
    let mut meta_cmd = Command::new("/usr/bin/security");
    meta_cmd.args(["find-generic-password", "-s", "copilot-cli"]);
    let endpoint = run_command_with_timeout(meta_cmd, KEYCHAIN_TIMEOUT)
        .filter(|o| o.status.success())
        .map(|o| {
            super::quota::extract_copilot_endpoint_from_keychain_meta(
                &String::from_utf8_lossy(&o.stdout),
            )
        })
        .unwrap_or_else(|| copilot_quota_endpoint_for_host(DEFAULT_COPILOT_HOST));
    Some((endpoint, token))
}

/// Resolve `(quota_endpoint, oauth_token, resolved_account)` for either an explicit
/// account (e.g. a per-project pinned Copilot user) or the current global Copilot user.
pub fn resolve_copilot_api_auth_for(
    explicit_target: Option<&CopilotAccountRef>,
) -> Result<(String, String, Option<CopilotAccountRef>)> {
    let cfg_path = copilot_config_path();

    // When an explicit account is requested (e.g., per-project override), look up that
    // exact account's stored credential directly without falling back to another user.
    if let Some(target) = explicit_target {
        let normalized = CopilotAccountRef {
            login: target.login.trim().to_string(),
            host: normalize_copilot_host(&target.host),
        };
        let endpoint = copilot_quota_endpoint_for_host(&normalized.host);
        if let Some(tok) = lookup_plaintext_token_in_config(&cfg_path, &normalized)
            .or_else(|| lookup_os_keychain_token_for_account(&normalized))
        {
            return Ok((endpoint, tok, Some(normalized)));
        }
        return Err(HelenaError::Acp(format!(
            "Credentials for Copilot account '@{}' ({}) could not be read from the system credential store. Run `copilot login` or grant Keychain access.",
            normalized.login, normalized.host
        )));
    }

    // No explicit target: match Copilot CLI's precedence (env token overrides stored config).
    if let Some((_var, tok)) = detect_env_token_override() {
        let host = std::env::var("COPILOT_GH_HOST")
            .or_else(|_| std::env::var("GH_HOST"))
            .map(|h| normalize_copilot_host(&h))
            .unwrap_or_else(|_| DEFAULT_COPILOT_HOST.to_string());
        return Ok((copilot_quota_endpoint_for_host(&host), tok, None));
    }

    // Look up the active account (`lastLoggedInUser`) from `~/.copilot/config.json`.
    if let Ok(state) = list_copilot_accounts_from_file(&cfg_path) {
        if let Some(active) = state.active {
            let endpoint = copilot_quota_endpoint_for_host(&active.host);
            if let Some(tok) = lookup_plaintext_token_in_config(&cfg_path, &active)
                .or_else(|| lookup_os_keychain_token_for_account(&active))
            {
                return Ok((endpoint, tok, Some(active)));
            }
        }
    }

    // Legacy fallback: single-account Keychain item without config.json.
    #[cfg(target_os = "macos")]
    if let Some((endpoint, token)) = lookup_generic_macos_keychain() {
        return Ok((endpoint, token, None));
    }

    Err(HelenaError::Acp(
        "GitHub Copilot credentials not found (run `copilot login` to sign in or set COPILOT_GITHUB_TOKEN)."
            .into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn jsonc_config_parses_and_switches_preserving_comments_and_keys() {
        let dir = TempDir::new().unwrap();
        let cfg = dir.path().join("config.json");
        let initial = r#"// User settings belong in settings.json.
// This file is managed automatically.
{
  "loggedInUsers": [
    {
      "host": "https://github.com",
      "kind": "githubDotCom",
      "login": "alice"
    },
    {
      "host": "https://github.com",
      "kind": "githubDotCom",
      "login": "bob"
    }
  ],
  "lastLoggedInUser": {
    "host": "https://github.com",
    "login": "alice"
  },
  "trustedFolders": ["/tmp/demo"]
}
"#;
        std::fs::write(&cfg, initial).unwrap();

        let state = list_copilot_accounts_from_file(&cfg).unwrap();
        assert_eq!(state.accounts.len(), 2);
        assert_eq!(state.active.as_ref().unwrap().login, "alice");
        assert!(state.accounts[0].is_active);
        assert!(!state.accounts[1].is_active);

        let updated = set_active_copilot_account_in_file(
            &cfg,
            &CopilotAccountRef {
                login: "bob".into(),
                host: "https://github.com/".into(),
            },
        )
        .unwrap();
        assert_eq!(updated.active.as_ref().unwrap().login, "bob");
        assert!(!updated.accounts[0].is_active);
        assert!(updated.accounts[1].is_active);

        // Verify leading comments and unrelated fields survived verbatim.
        let rewritten = std::fs::read_to_string(&cfg).unwrap();
        assert!(rewritten.starts_with("// User settings belong in settings.json.\n// This file is managed automatically.\n"));
        assert!(rewritten.contains("\"trustedFolders\""));
        assert!(rewritten.contains("/tmp/demo"));
    }

    #[test]
    fn snake_case_config_schema_is_supported_and_preserved() {
        let dir = TempDir::new().unwrap();
        let cfg = dir.path().join("config.json");
        let initial = r#"{
  "logged_in_users": [
    { "host": "https://github.com", "login": "alice" },
    { "host": "https://ghe.example.com", "login": "bob" }
  ],
  "last_logged_in_user": { "host": "https://github.com", "login": "alice" }
}"#;
        std::fs::write(&cfg, initial).unwrap();

        let updated = set_active_copilot_account_in_file(
            &cfg,
            &CopilotAccountRef {
                login: "bob".into(),
                host: "ghe.example.com".into(),
            },
        )
        .unwrap();
        assert_eq!(updated.active.as_ref().unwrap().login, "bob");
        assert_eq!(
            updated.active.as_ref().unwrap().host,
            "https://ghe.example.com"
        );
        let rewritten = std::fs::read_to_string(&cfg).unwrap();
        assert!(rewritten.contains("\"last_logged_in_user\""));
    }

    #[test]
    fn switching_to_unsigned_account_returns_not_found() {
        let dir = TempDir::new().unwrap();
        let cfg = dir.path().join("config.json");
        std::fs::write(
            &cfg,
            r#"{"loggedInUsers":[{"host":"https://github.com","login":"alice"}]}"#,
        )
        .unwrap();

        let err = set_active_copilot_account_in_file(
            &cfg,
            &CopilotAccountRef {
                login: "charlie".into(),
                host: "https://github.com".into(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, HelenaError::NotFound(_)));
    }

    #[test]
    fn endpoint_and_cache_key_handle_dotcom_and_ghe() {
        assert_eq!(
            copilot_quota_endpoint_for_host("https://github.com/"),
            "https://api.github.com/copilot_internal/user"
        );
        assert_eq!(
            copilot_quota_endpoint_for_host("https://corp.ghe.example/"),
            "https://corp.ghe.example/api/v3/copilot_internal/user"
        );
        assert_eq!(
            account_cache_key(Some(&CopilotAccountRef {
                login: "alice".into(),
                host: "https://github.com".into(),
            })),
            "github.com__alice"
        );
    }

    #[test]
    fn strip_jsonc_preserves_urls_inside_strings() {
        let raw = r#"{"host": "https://github.com"} // trailing comment"#;
        let stripped = strip_jsonc_line_comments(raw);
        let v: Value = serde_json::from_str(&stripped).unwrap();
        assert_eq!(v["host"], "https://github.com");
    }
}
