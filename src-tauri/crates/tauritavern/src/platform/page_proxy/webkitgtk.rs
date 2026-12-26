use tauri::WebviewWindow;
use tauri::webview::PlatformWebview;
use tt_contracts::page_proxy::PageProxyStatus;
use tt_domain::models::request_proxy::RequestProxy;
use url::Position;
use webkit2gtk::{NetworkProxyMode, NetworkProxySettings, WebViewExt, WebsiteDataManagerExt};

pub(super) struct Proxy {
    uri: String,
    bypass: Vec<String>,
}

impl Proxy {
    pub(super) fn new(proxy: &RequestProxy) -> Option<Self> {
        let server = &proxy.server;
        // GLib's socks5 already leaves name resolution to the proxy.
        let scheme = match server.scheme() {
            "socks5h" => "socks5",
            scheme => scheme,
        };
        let address = &server[Position::BeforeUsername..Position::AfterPort];
        Some(Self {
            uri: format!("{scheme}://{address}"),
            bypass: proxy.bypass.iter().map(ToString::to_string).collect(),
        })
    }
}

pub(super) async fn apply(
    window: &WebviewWindow,
    proxy: Option<Proxy>,
) -> tauri::Result<PageProxyStatus> {
    window.with_webview(|webview| set_proxy(webview, proxy))?;
    Ok(PageProxyStatus::Applied)
}

fn set_proxy(webview: PlatformWebview, proxy: Option<Proxy>) {
    let data = webview
        .inner()
        .website_data_manager()
        .expect("a web view has a website data manager");
    match proxy {
        Some(proxy) => {
            let bypass: Vec<&str> = proxy.bypass.iter().map(String::as_str).collect();
            let mut settings = NetworkProxySettings::new(Some(&proxy.uri), &bypass);
            data.set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut settings));
        }
        None => data.set_network_proxy_settings(NetworkProxyMode::Default, None),
    }
}
