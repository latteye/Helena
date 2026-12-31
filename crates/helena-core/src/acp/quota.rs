use super::types::{now_ms, CopilotAccountUsage, CopilotQuotaBucket};
use crate::error::{HelenaError, Result};
use serde_json::Value;
use std::io::Write;
use std::process::{Command, Stdio};

pub(super) fn extract_copilot_endpoint_from_keychain_meta(meta: &str) -> String {
    // Keychain `acct` attribute for `copilot-cli` looks like:
    //   "acct"<blob>="https://github.com:<login>:github"
    for line in meta.lines() {
        if let Some(idx) = line.find("\"acct\"<blob>=\"") {
            let rest = &line[idx + "\"acct\"<blob>=\"".len()..];
            if let Some(end) = rest.find('"') {
                let acct = &rest[..end];
                if let Some(host_end) = acct.find("://").and_then(|s| {
                    let after_scheme = &acct[s + 3..];
                    after_scheme.find(':').map(|p| s + 3 + p)
                }) {
                    let base = acct[..host_end].trim_end_matches('/');
                    if base.eq_ignore_ascii_case("https://github.com") {
                        return "https://api.github.com/copilot_internal/user".to_string();
                    }
                    if base.starts_with("https://") {
                        return format!("{base}/api/v3/copilot_internal/user");
                    }
                }
            }
        }
    }
    "https://api.github.com/copilot_internal/user".to_string()
}

fn resolve_copilot_api_auth() -> Result<(String, String)> {
    // 1. On macOS, Copilot CLI stores its OAuth token in Keychain under service "copilot-cli".
    #[cfg(target_os = "macos")]
    {
        let mut pw_cmd = Command::new("/usr/bin/security");
        pw_cmd.args(["find-generic-password", "-s", "copilot-cli", "-w"]);
        if let Ok(out) = pw_cmd.output() {
            if out.status.success() {
                let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !token.is_empty() {
                    let mut meta_cmd = Command::new("/usr/bin/security");
                    meta_cmd.args(["find-generic-password", "-s", "copilot-cli"]);
                    let endpoint = meta_cmd
                        .output()
                        .ok()
                        .filter(|o| o.status.success())
                        .map(|o| {
                            extract_copilot_endpoint_from_keychain_meta(
                                &String::from_utf8_lossy(&o.stdout),
                            )
                        })
                        .unwrap_or_else(|| {
                            "https://api.github.com/copilot_internal/user".to_string()
                        });
                    return Ok((endpoint, token));
                }
            }
        }
    }

    // 2. Fallback to environment tokens honored by GitHub Copilot CLI.
    for key in ["COPILOT_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim().to_string();
            if !trimmed.is_empty() {
                return Ok((
                    "https://api.github.com/copilot_internal/user".to_string(),
                    trimmed,
                ));
            }
        }
    }

    Err(HelenaError::Acp(
        "GitHub Copilot credentials not found (run `copilot` to sign in or set COPILOT_GITHUB_TOKEN)."
            .into(),
    ))
}

fn parse_quota_bucket(quota_id: &str, v: &Value) -> CopilotQuotaBucket {
    let entitlement = v
        .get("entitlement")
        .and_then(|x| x.as_f64())
        .unwrap_or(0.0);
    let remaining = v
        .get("quota_remaining")
        .or_else(|| v.get("remaining"))
        .and_then(|x| x.as_f64())
        .unwrap_or(0.0)
        .max(0.0);
    let unlimited = v
        .get("unlimited")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let used = v
        .get("credits_used")
        .and_then(|x| x.as_f64())
        .unwrap_or_else(|| (entitlement - remaining).max(0.0));
    let percent_remaining = v
        .get("percent_remaining")
        .and_then(|x| x.as_f64())
        .unwrap_or_else(|| {
            if entitlement > 0.0 {
                ((remaining / entitlement) * 100.0).clamp(0.0, 100.0)
            } else if unlimited {
                100.0
            } else {
                0.0
            }
        })
        .clamp(0.0, 100.0);
    let percent_used = if unlimited {
        0.0
    } else {
        (100.0 - percent_remaining).clamp(0.0, 100.0)
    };
    let overage_count = v
        .get("overage_count")
        .and_then(|x| x.as_f64())
        .unwrap_or(0.0);
    let overage_permitted = v
        .get("overage_permitted")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let token_based_billing = v
        .get("token_based_billing")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);

    CopilotQuotaBucket {
        quota_id: v
            .get("quota_id")
            .and_then(|x| x.as_str())
            .unwrap_or(quota_id)
            .to_string(),
        entitlement,
        remaining,
        used,
        percent_remaining,
        percent_used,
        unlimited,
        overage_count,
        overage_permitted,
        token_based_billing,
    }
}

pub(super) fn parse_copilot_account_usage(v: &Value) -> CopilotAccountUsage {
    let login = v
        .get("login")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let plan = v
        .get("copilot_plan")
        .and_then(|x| x.as_str())
        .unwrap_or("unknown")
        .to_string();
    let sku = v
        .get("access_type_sku")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let quota_reset_date = v
        .get("quota_reset_date")
        .or_else(|| v.get("limited_user_reset_date"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let quota_reset_date_utc = v
        .get("quota_reset_date_utc")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());

    let snapshots = v.get("quota_snapshots");
    let mut premium = snapshots
        .and_then(|s| s.get("premium_interactions"))
        .map(|b| parse_quota_bucket("premium_interactions", b));
    let mut chat = snapshots
        .and_then(|s| s.get("chat"))
        .map(|b| parse_quota_bucket("chat", b));
    let mut completions = snapshots
        .and_then(|s| s.get("completions"))
        .map(|b| parse_quota_bucket("completions", b));

    // Legacy / Copilot Free shape: `monthly_quotas` + `limited_user_quotas`
    if premium.is_none() && chat.is_none() {
        if let (Some(monthly), Some(limited)) =
            (v.get("monthly_quotas"), v.get("limited_user_quotas"))
        {
            let make_legacy = |key: &str| -> Option<CopilotQuotaBucket> {
                let ent = monthly.get(key).and_then(|x| x.as_f64())?;
                let rem = limited.get(key).and_then(|x| x.as_f64())?.max(0.0);
                let used = (ent - rem).max(0.0);
                let pct_rem = if ent > 0.0 {
                    ((rem / ent) * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                };
                Some(CopilotQuotaBucket {
                    quota_id: key.to_string(),
                    entitlement: ent,
                    remaining: rem,
                    used,
                    percent_remaining: pct_rem,
                    percent_used: (100.0 - pct_rem).clamp(0.0, 100.0),
                    unlimited: false,
                    overage_count: 0.0,
                    overage_permitted: false,
                    token_based_billing: false,
                })
            };
            chat = make_legacy("chat");
            completions = make_legacy("completions");
            if let Some(c) = chat.clone() {
                premium = Some(c);
            }
        }
    }

    CopilotAccountUsage {
        login,
        plan,
        sku,
        quota_reset_date,
        quota_reset_date_utc,
        premium,
        chat,
        completions,
        fetched_at_ms: now_ms(),
    }
}

/// Fetch monthly GitHub Copilot account quota (Plan, AI Credits / Premium Requests,
/// percent used, and monthly reset date) from GitHub's `copilot_internal/user` API.
/// Passes the Authorization header to curl via stdin (`--config -`) so credentials
/// never appear in process arguments or logs.
pub fn fetch_copilot_account_usage() -> Result<CopilotAccountUsage> {
    let (endpoint, token) = resolve_copilot_api_auth()?;

    let mut cmd = Command::new("curl");
    cmd.args([
        "--silent",
        "--show-error",
        "--max-time",
        "10",
        "--config",
        "-",
        &endpoint,
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| HelenaError::Acp(format!("Failed to run curl for Copilot quota: {e}")))?;

    if let Some(mut stdin) = child.stdin.take() {
        let safe_token = token.replace(['\r', '\n', '"'], "");
        let cfg = format!(
            "header = \"Authorization: token {safe_token}\"\n\
             header = \"Accept: application/json\"\n\
             header = \"X-GitHub-Api-Version: 2022-11-28\"\n\
             header = \"User-Agent: Helena\"\n"
        );
        let _ = stdin.write_all(cfg.as_bytes());
    }

    let output = child
        .wait_with_output()
        .map_err(|e| HelenaError::Acp(format!("Copilot quota request failed: {e}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(HelenaError::Acp(if stderr.is_empty() {
            "Failed to query GitHub Copilot account quota".into()
        } else {
            format!("Failed to query GitHub Copilot account quota: {stderr}")
        }));
    }

    let body = String::from_utf8_lossy(&output.stdout);
    let parsed: Value = serde_json::from_str(body.trim())
        .map_err(|e| HelenaError::Acp(format!("Invalid Copilot quota response: {e}")))?;

    if let Some(msg) = parsed.get("message").and_then(|x| x.as_str()) {
        if parsed.get("quota_snapshots").is_none() && parsed.get("copilot_plan").is_none() {
            return Err(HelenaError::Acp(format!(
                "GitHub Copilot API error: {msg}"
            )));
        }
    }

    Ok(parse_copilot_account_usage(&parsed))
}
