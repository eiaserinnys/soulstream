//! 외부 navigation 정책 가드.
//!
//! `is_external_http`는 webview의 navigation/new-window 핸들러가 호출하는 순수 함수다.
//! HTTP(S) scheme이면서 등록된 dashboard origin과 다른 origin인 경우 `true`를 반환한다.
//! 호출자가 `true`를 받으면 navigation을 취소하고 `open::that(url)`로 OS 기본 브라우저에
//! 위임한다. 비-HTTP(S) scheme(about/javascript/mailto/tel/blob 등)은 `false`로 분류되며,
//! 호출자는 별도 정책으로 처리한다.

use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationAction {
    Allow,
    OpenExternal,
    Block,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthFlowTransition {
    None,
    Start,
    Complete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NavigationDecision {
    pub action: NavigationAction,
    pub auth_transition: AuthFlowTransition,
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

/// main webview navigation을 어떻게 처리할지 판단한다.
///
/// OIDC redirects remain in the webview during login so the resulting cookie is
/// stored in the app. The interim policy allows HTTPS redirects while active.
pub fn classify_navigation(
    url: &Url,
    allowed_origins: &[Url],
    auth_flow_active: bool,
) -> NavigationDecision {
    if is_tauri_app_url(url) {
        return allow(AuthFlowTransition::None);
    }
    if !matches!(url.scheme(), "http" | "https") {
        return block();
    }
    if is_dashboard_oidc_url(url, allowed_origins, "start") {
        return allow(AuthFlowTransition::Start);
    }
    if is_dashboard_oidc_url(url, allowed_origins, "callback") {
        return allow(AuthFlowTransition::Complete);
    }
    if auth_flow_active && url.scheme() == "https" && !is_dashboard_origin(url, allowed_origins) {
        return allow(AuthFlowTransition::None);
    }
    if auth_flow_active && is_dashboard_origin(url, allowed_origins) {
        // 사용자가 인증을 취소하고 dashboard 내부로 돌아온 경우 stale auth state를 남기지 않는다.
        return allow(AuthFlowTransition::Complete);
    }
    if is_external_http(url, allowed_origins) {
        return NavigationDecision {
            action: NavigationAction::OpenExternal,
            auth_transition: AuthFlowTransition::None,
        };
    }
    allow(AuthFlowTransition::None)
}

/// `target=_blank`/`window.open` URL을 OS 브라우저로 열어도 되는지 판단한다.
///
/// New windows normally open in the OS browser; active OIDC URLs do not.
pub fn should_open_new_window_in_external_browser(
    url: &Url,
    allowed_origins: &[Url],
    auth_flow_active: bool,
) -> bool {
    if !matches!(url.scheme(), "http" | "https") || is_tauri_app_url(url) {
        return false;
    }
    if is_dashboard_oidc_url(url, allowed_origins, "start")
        || is_dashboard_oidc_url(url, allowed_origins, "callback")
    {
        return false;
    }
    if auth_flow_active && url.scheme() == "https" && !is_dashboard_origin(url, allowed_origins) {
        return false;
    }
    true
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

fn allow(auth_transition: AuthFlowTransition) -> NavigationDecision {
    NavigationDecision {
        action: NavigationAction::Allow,
        auth_transition,
    }
}

fn block() -> NavigationDecision {
    NavigationDecision {
        action: NavigationAction::Block,
        auth_transition: AuthFlowTransition::None,
    }
}

fn is_dashboard_oidc_url(url: &Url, allowed_origins: &[Url], action: &str) -> bool {
    let Some(segments) = url.path_segments() else {
        return false;
    };
    let parts: Vec<_> = segments.filter(|part| !part.is_empty()).collect();
    is_dashboard_origin(url, allowed_origins)
        && parts.len() == 5
        && parts[0..3] == ["api", "auth", "oidc"]
        && !parts[3].is_empty()
        && parts[4] == action
}

fn is_dashboard_origin(url: &Url, allowed_origins: &[Url]) -> bool {
    allowed_origins
        .iter()
        .any(|allowed| same_origin(url, allowed))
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
    fn dashboard_oidc_auth_start_allows_navigation_and_marks_auth_flow() {
        let allowed = vec![url("https://soul.example.me")];

        let decision = classify_navigation(
            &url("https://soul.example.me/api/auth/oidc/provider/start?return_to=%2Fsessions"),
            &allowed,
            false,
        );

        assert_eq!(decision.action, NavigationAction::Allow);
        assert_eq!(decision.auth_transition, AuthFlowTransition::Start);
    }

    #[test]
    fn https_provider_stays_internal_only_during_auth_flow() {
        let allowed = vec![url("https://soul.example.me")];
        let provider = url("https://identity.example.com/authorize");

        assert_eq!(
            classify_navigation(&provider, &allowed, false).action,
            NavigationAction::OpenExternal,
        );
        assert_eq!(
            classify_navigation(&provider, &allowed, true).action,
            NavigationAction::Allow,
        );
    }

    #[test]
    fn non_https_external_navigation_is_not_admitted_during_auth_flow() {
        let allowed = vec![url("https://soul.example.me")];
        assert_eq!(
            classify_navigation(
                &url("http://identity.example.com/authorize"),
                &allowed,
                true
            )
            .action,
            NavigationAction::OpenExternal
        );
        assert_eq!(
            classify_navigation(&url("https://unconfigured.example/"), &allowed, false).action,
            NavigationAction::OpenExternal
        );
    }

    #[test]
    fn dashboard_oidc_auth_callback_allows_navigation_and_completes_auth_flow() {
        let allowed = vec![url("https://soul.example.me")];

        let decision = classify_navigation(
            &url("https://soul.example.me/api/auth/oidc/provider/callback?code=abc&state=xyz"),
            &allowed,
            true,
        );

        assert_eq!(decision.action, NavigationAction::Allow);
        assert_eq!(decision.auth_transition, AuthFlowTransition::Complete);
    }

    #[test]
    fn same_origin_navigation_clears_stale_auth_flow_state() {
        let allowed = vec![url("https://soul.example.me")];

        let decision = classify_navigation(&url("https://soul.example.me/"), &allowed, true);

        assert_eq!(decision.action, NavigationAction::Allow);
        assert_eq!(decision.auth_transition, AuthFlowTransition::Complete);
    }

    #[test]
    fn new_window_routing_keeps_auth_urls_out_of_external_browser() {
        let allowed = vec![url("https://soul.example.me")];

        assert!(!should_open_new_window_in_external_browser(
            &url("https://soul.example.me/api/auth/oidc/provider/start"),
            &allowed,
            false,
        ));
        assert!(!should_open_new_window_in_external_browser(
            &url("https://soul.example.me/api/auth/oidc/provider/callback?code=abc&state=xyz"),
            &allowed,
            true,
        ));
        assert!(!should_open_new_window_in_external_browser(
            &url("https://identity.example.com/authorize"),
            &allowed,
            true,
        ));
        assert!(should_open_new_window_in_external_browser(
            &url("https://github.com/eiaserinnys/soulstream"),
            &allowed,
            false,
        ));
    }
}
