use std::sync::OnceLock;

use tauri::WebviewWindow;
use tt_contracts::page_proxy::PageProxyStatus;
use tt_domain::models::settings::RequestProxySettings;

pub(super) use super::chromium::Proxy;

/// wry's own arguments, which a window's arguments replace. Baseline: wry 0.57.0.
const WRY_ARGUMENTS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// WebView2 takes a proxy only when its window is created, and keeps it until the app restarts.
static STARTED_WITH: OnceLock<Proxy> = OnceLock::new();

pub fn browser_arguments(settings: &RequestProxySettings) -> Option<String> {
    let proxy = Proxy::new(&settings.proxy().ok().flatten()?)?;
    let proxy = STARTED_WITH.get_or_init(|| proxy);
    Some(format!(
        "{WRY_ARGUMENTS} --proxy-server={} --proxy-bypass-list={}",
        proxy.server,
        proxy.bypass.join(";")
    ))
}

pub(super) async fn apply(
    _window: &WebviewWindow,
    proxy: Option<Proxy>,
) -> tauri::Result<PageProxyStatus> {
    Ok(if proxy.as_ref() == STARTED_WITH.get() {
        PageProxyStatus::Applied
    } else {
        PageProxyStatus::AfterRestart
    })
}
