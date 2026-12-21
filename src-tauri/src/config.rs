/// Resolution and validation of the remote server URL for the desktop client.
/// Precedence: HARNESS_DESKTOP_URL, VIBE_DESKTOP_URL, desktop.json in the app config dir, the URL
/// set at build time with HARNESS_DESKTOP_DEFAULT_URL, a local manager.

pub const DEFAULT_SERVER_URL: &str = "http://127.0.0.1:3000";
/// Android has no process environment to read, so an installer carries its server URL.
const BUILD_SERVER_URL: Option<&str> = option_env!("HARNESS_DESKTOP_DEFAULT_URL");
pub const ENV_PRIMARY: &str = "HARNESS_DESKTOP_URL";
pub const ENV_FALLBACK: &str = "VIBE_DESKTOP_URL";
pub const CONFIG_FILE: &str = "desktop.json";

/// Accepts only absolute HTTP(S) URLs without credentials, query or fragment.
pub fn normalize_server_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = tauri::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return None;
    }
    Some(parsed.to_string().trim_end_matches('/').to_string())
}

/// First valid env value wins, falling back from HARNESS_DESKTOP_URL to VIBE_DESKTOP_URL.
pub fn parse_env_url(primary: Option<&str>, fallback: Option<&str>) -> Option<String> {
    [primary, fallback]
        .into_iter()
        .flatten()
        .find_map(normalize_server_url)
}

/// Reads `server_url` from the local desktop.json content when valid.
pub fn parse_desktop_json(raw: &str) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_str(raw).ok()?;
    let candidate = parsed.get("server_url")?.as_str()?;
    normalize_server_url(candidate)
}

/// Resolves the URL used by the desktop window, defaulting to the build URL.
pub fn resolve_server_url(
    primary: Option<&str>,
    fallback: Option<&str>,
    config_json: Option<&str>,
) -> String {
    parse_env_url(primary, fallback)
        .or_else(|| config_json.and_then(parse_desktop_json))
        .or_else(|| BUILD_SERVER_URL.and_then(normalize_server_url))
        .unwrap_or_else(|| DEFAULT_SERVER_URL.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_http_and_https_without_credentials_query_or_fragment() {
        assert_eq!(
            normalize_server_url(" https://harness.example.com/app/ ").as_deref(),
            Some("https://harness.example.com/app")
        );
        assert_eq!(
            normalize_server_url("http://127.0.0.1:3000").as_deref(),
            Some("http://127.0.0.1:3000")
        );
        assert_eq!(
            normalize_server_url("https://harness.example.com").as_deref(),
            Some("https://harness.example.com")
        );
    }

    #[test]
    fn rejects_dangerous_or_malformed_urls() {
        for candidate in [
            "",
            "   ",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,x",
            "https://user:pass@harness.example.com",
            "https://harness.example.com/?token=1",
            "https://harness.example.com/#frag",
            "not a url",
        ] {
            assert_eq!(normalize_server_url(candidate), None, "should reject {candidate}");
        }
    }

    fn build_default() -> String {
        BUILD_SERVER_URL
            .and_then(normalize_server_url)
            .unwrap_or_else(|| DEFAULT_SERVER_URL.to_string())
    }

    #[test]
    fn resolves_env_then_file_then_default() {
        assert_eq!(
            resolve_server_url(Some("https://a.example.com"), Some("https://b.example.com"), Some(r#"{"server_url":"https://c.example.com"}"#)),
            "https://a.example.com"
        );
        assert_eq!(
            resolve_server_url(Some("file:///bad"), Some("https://b.example.com"), Some(r#"{"server_url":"https://c.example.com"}"#)),
            "https://b.example.com"
        );
        assert_eq!(
            resolve_server_url(None, None, Some(r#"{"server_url":"https://c.example.com"}"#)),
            "https://c.example.com"
        );
        assert_eq!(
            resolve_server_url(None, None, Some(r#"{"server_url":"javascript:alert(1)"}"#)),
            build_default()
        );
        assert_eq!(resolve_server_url(None, None, None), build_default());
    }

    #[test]
    fn reads_desktop_json_server_url() {
        assert_eq!(
            parse_desktop_json(r#"{"server_url":"https://harness.example.com/"}"#).as_deref(),
            Some("https://harness.example.com")
        );
        assert_eq!(parse_desktop_json("{"), None);
        assert_eq!(parse_desktop_json(r#"{"other":true}"#), None);
    }
}
