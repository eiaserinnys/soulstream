//! 외부 navigation 정책 가드.
//!
//! `is_external_http`는 webview의 navigation/new-window 핸들러가 호출하는 순수 함수다.
//! HTTP(S) scheme이면서 등록된 dashboard origin과 다른 origin인 경우 `true`를 반환한다.
//! 호출자가 `true`를 받으면 navigation을 취소하고 `open::that_detached(url)`로 OS 기본 브라우저에
//! 위임한다. 비-HTTP(S) scheme(about/javascript/mailto/tel/blob 등)은 `false`로 분류되며,
//! 호출자는 별도 정책으로 처리한다.

use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationAction {
    Allow,
    OpenExternal,
    Block,
    StartLogin,
}

/// 외부 HTTP(S) navigation인지 판단한다.
///
/// - scheme이 `http` 또는 `https`가 아니면 `false`를 반환한다(외부 분류 대상 아님).
/// - Tauri app origin과 debug 전용 Vite URL(`http://localhost:1420`)은 내부로 취급한다.
/// - HTTP(S)이면서 `allowed_origins`의 어느 항목과도 origin이 일치하지 않으면 `true`다.
pub fn is_external_http(url: &Url, allowed_origins: &[Url]) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if is_tauri_app_url(url) {
        return false;
    }
    !allowed_origins
        .iter()
        .any(|allowed| same_origin(url, allowed))
}

pub fn classify_navigation(url: &Url, allowed_origins: &[Url]) -> NavigationAction {
    if is_tauri_app_url(url) {
        NavigationAction::Allow
    } else if !matches!(url.scheme(), "http" | "https") {
        NavigationAction::Block
    } else if is_external_http(url, allowed_origins) {
        NavigationAction::OpenExternal
    } else if is_oidc_start(url) {
        NavigationAction::StartLogin
    } else {
        NavigationAction::Allow
    }
}

pub fn should_open_new_window_in_external_browser(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && !is_tauri_app_url(url)
}

/// Tauri가 번들 React app을 로드할 때 쓰는 내부 URL인지 판단한다.
///
/// Tauri v1/v2와 플랫폼 차이를 모두 허용하기 위해 legacy `tauri:` scheme과
/// v2 custom protocol host인 `tauri.localhost`를 함께 내부로 본다.
pub fn is_tauri_app_url(url: &Url) -> bool {
    if url.scheme() == "tauri"
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"))
    {
        return true;
    }

    #[cfg(debug_assertions)]
    {
        return url.scheme() == "http"
            && url.host_str() == Some("localhost")
            && url.port_or_known_default() == Some(1420);
    }

    #[cfg(not(debug_assertions))]
    false
}

/// 두 URL의 origin이 동일한지 비교한다(scheme + host + port).
///
/// `port_or_known_default`를 사용하여 명시되지 않은 표준 포트(http:80, https:443)도 정합한다.
pub fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

fn is_oidc_start(url: &Url) -> bool {
    let Some(path) = url.path().strip_prefix("/api/auth/oidc/") else {
        return false;
    };
    path.strip_suffix("/start")
        .is_some_and(|provider| !provider.is_empty() && !provider.contains('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).expect("test URL parse")
    }

    #[test]
    fn non_http_scheme_returns_false() {
        // about:blank, javascript:, mailto:, tel: 등은 외부 분류 대상 아님 — 호출자가 별도 처리.
        assert!(!is_external_http(&url("about:blank"), &[]));
        assert!(!is_external_http(&url("javascript:void(0)"), &[]));
        assert!(!is_external_http(&url("mailto:a@b.com"), &[]));
        assert!(!is_external_http(&url("tel:+82-10-0000-0000"), &[]));
    }

    #[test]
    fn tauri_app_urls_are_internal() {
        assert!(is_tauri_app_url(&url("tauri://localhost/index.html")));
        assert!(is_tauri_app_url(&url("http://tauri.localhost/")));
        assert!(is_tauri_app_url(&url(
            "https://tauri.localhost/assets/app.js"
        )));
        assert_eq!(
            is_tauri_app_url(&url("http://localhost:1420/")),
            cfg!(debug_assertions),
        );
    }

    #[test]
    fn dev_server_is_internal_only_in_debug_builds() {
        let dev_url = url("http://localhost:1420/@vite/client");
        assert_eq!(is_external_http(&dev_url, &[]), !cfg!(debug_assertions));
    }

    #[test]
    fn tauri_localhost_is_not_external_without_dashboard_origin() {
        assert!(!is_external_http(&url("http://tauri.localhost/"), &[]));
        assert!(!is_external_http(
            &url("http://tauri.localhost/assets/index.js"),
            &[]
        ));
    }

    #[test]
    fn empty_allowed_treats_all_http_as_external() {
        // dashboard origin 등록 전(setup 화면)에서는 앱 내부 origin을 제외한 HTTP(S)이 외부로 분류된다.
        assert!(is_external_http(&url("https://x.com/path"), &[]));
        assert!(is_external_http(&url("http://localhost:3000"), &[]));
    }

    #[test]
    fn same_origin_is_not_external() {
        let allowed = vec![url("https://soul.example.me")];
        assert!(!is_external_http(
            &url("https://soul.example.me/path?x=1"),
            &allowed
        ));
    }

    #[test]
    fn different_origin_is_external() {
        let allowed = vec![url("https://soul.example.me")];
        // dashboard origin 등록 후, 다른 host로의 navigation은 외부.
        // MarkdownContent/SessionMetadata의 target=_blank 외부 링크가 이 분기로 진입한다.
        assert!(is_external_http(&url("https://github.com/repo"), &allowed));
    }

    #[test]
    fn different_port_is_external() {
        let allowed = vec![url("https://soul.example.me")];
        // 명시된 다른 포트는 다른 origin.
        assert!(is_external_http(
            &url("https://soul.example.me:8443/"),
            &allowed
        ));
    }

    #[test]
    fn different_scheme_is_external() {
        let allowed = vec![url("https://soul.example.me")];
        // http vs https는 다른 origin.
        assert!(is_external_http(&url("http://soul.example.me/"), &allowed));
    }

    #[test]
    fn provider_navigation_and_popups_open_externally() {
        let allowed = [url("https://soul.example.me")];
        for target in [
            "https://identity.example.com/authorize",
            "http://identity.example.com/authorize",
        ] {
            let provider = url(target);
            assert_eq!(
                classify_navigation(&provider, &allowed),
                NavigationAction::OpenExternal
            );
            assert!(should_open_new_window_in_external_browser(&provider));
        }
    }

    #[test]
    fn login_and_password_return_stay_in_webview() {
        let allowed = [url("https://soul.example.me")];
        for path in ["/?return_to=%2Fsessions", "/sessions"] {
            assert_eq!(
                classify_navigation(&allowed[0].join(path).unwrap(), &allowed),
                NavigationAction::Allow
            );
        }
    }

    #[test]
    fn tailscale_dashboard_stays_in_webview() {
        for host in ["https://dashboard.example.ts.net", "http://100.64.1.2:8080"] {
            let allowed = [url(host)];
            assert_eq!(
                classify_navigation(&allowed[0].join("/sessions").unwrap(), &allowed),
                NavigationAction::Allow
            );
        }
    }

    #[test]
    fn only_dashboard_oidc_start_launches_login() {
        let allowed = [url("https://soul.example.me")];
        let path = "/api/auth/oidc/provider/start";
        assert_eq!(
            classify_navigation(&allowed[0].join(path).unwrap(), &allowed),
            NavigationAction::StartLogin
        );
        assert_eq!(
            classify_navigation(&url("https://other.example").join(path).unwrap(), &allowed),
            NavigationAction::OpenExternal
        );
    }
}
