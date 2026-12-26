use std::ffi::{CStr, CString, c_char, c_void};
use std::mem::transmute;
use std::ptr;

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_foundation::NSArray;
use percent_encoding::percent_decode_str;
use tauri::WebviewWindow;
use tauri::webview::PlatformWebview;
use tt_contracts::page_proxy::PageProxyStatus;
use tt_domain::models::request_proxy::RequestProxy;
use url::Host;

pub(super) struct Proxy {
    socks: bool,
    host: CString,
    port: CString,
    credentials: Option<(CString, CString)>,
    bypass: Vec<CString>,
}

impl Proxy {
    pub(super) fn new(proxy: &RequestProxy) -> Option<Self> {
        let server = &proxy.server;
        let socks = match server.scheme() {
            "http" => false,
            "socks5" | "socks5h" => true,
            _ => return None,
        };
        let host = match server.host()? {
            Host::Domain(domain) => domain.to_owned(),
            Host::Ipv4(address) => address.to_string(),
            Host::Ipv6(address) => address.to_string(),
        };
        let port = server.port_or_known_default().unwrap_or(1080);
        let password = server.password().unwrap_or_default();
        let credentials = if server.username().is_empty() && password.is_empty() {
            None
        } else {
            Some((decoded(server.username())?, decoded(password)?))
        };
        Some(Self {
            socks,
            host: CString::new(host).ok()?,
            port: CString::new(port.to_string()).ok()?,
            credentials,
            bypass: proxy
                .bypass
                .iter()
                .map(|rule| CString::new(rule.to_string()).ok())
                .collect::<Option<_>>()?,
        })
    }

    fn configuration(&self, network: &Network) -> Retained<AnyObject> {
        unsafe {
            let endpoint = (network.create_host)(self.host.as_ptr(), self.port.as_ptr());
            let endpoint = Retained::from_raw(endpoint).expect("a host and port name an endpoint");
            let configuration = if self.socks {
                (network.create_socksv5)(Retained::as_ptr(&endpoint))
            } else {
                (network.create_http_connect)(Retained::as_ptr(&endpoint), ptr::null())
            };
            let configuration =
                Retained::from_raw(configuration).expect("an endpoint makes a proxy configuration");
            let handle = Retained::as_ptr(&configuration);
            if let Some((username, password)) = &self.credentials {
                (network.set_credentials)(handle, username.as_ptr(), password.as_ptr());
            }
            for rule in &self.bypass {
                (network.add_excluded_domain)(handle, rule.as_ptr());
            }
            configuration
        }
    }
}

fn decoded(credential: &str) -> Option<CString> {
    CString::new(percent_decode_str(credential).collect::<Vec<_>>()).ok()
}

/// Functions of macOS 14 and iOS 17. Linking them would keep the app from starting on older systems.
struct Network {
    create_host: unsafe extern "C" fn(*const c_char, *const c_char) -> *mut AnyObject,
    create_http_connect: unsafe extern "C" fn(*const AnyObject, *const AnyObject) -> *mut AnyObject,
    create_socksv5: unsafe extern "C" fn(*const AnyObject) -> *mut AnyObject,
    set_credentials: unsafe extern "C" fn(*const AnyObject, *const c_char, *const c_char),
    add_excluded_domain: unsafe extern "C" fn(*const AnyObject, *const c_char),
}

impl Network {
    fn load() -> Option<Self> {
        let library = unsafe {
            libc::dlopen(
                c"/System/Library/Frameworks/Network.framework/Network".as_ptr(),
                libc::RTLD_LAZY,
            )
        };
        if library.is_null() {
            return None;
        }
        let symbol = |name: &CStr| -> Option<*mut c_void> {
            let symbol = unsafe { libc::dlsym(library, name.as_ptr()) };
            (!symbol.is_null()).then_some(symbol)
        };
        #[allow(clippy::missing_transmute_annotations)]
        unsafe {
            Some(Self {
                create_host: transmute(symbol(c"nw_endpoint_create_host")?),
                create_http_connect: transmute(symbol(c"nw_proxy_config_create_http_connect")?),
                create_socksv5: transmute(symbol(c"nw_proxy_config_create_socksv5")?),
                set_credentials: transmute(symbol(c"nw_proxy_config_set_username_and_password")?),
                add_excluded_domain: transmute(symbol(c"nw_proxy_config_add_excluded_domain")?),
            })
        }
    }
}

pub(super) async fn apply(
    window: &WebviewWindow,
    proxy: Option<Proxy>,
) -> tauri::Result<PageProxyStatus> {
    let Some(network) = Network::load() else {
        // An older system never got a proxy, so there is none to clear.
        return Ok(if proxy.is_some() {
            PageProxyStatus::UnsupportedSystem
        } else {
            PageProxyStatus::Applied
        });
    };
    window.with_webview(move |webview| set_proxy(webview, &network, proxy))?;
    Ok(PageProxyStatus::Applied)
}

fn set_proxy(webview: PlatformWebview, network: &Network, proxy: Option<Proxy>) {
    let configurations = NSArray::from_retained_slice(
        &proxy
            .iter()
            .map(|proxy| proxy.configuration(network))
            .collect::<Vec<_>>(),
    );
    unsafe {
        let webview = &*webview.inner().cast::<AnyObject>();
        let configuration: Retained<AnyObject> = msg_send![webview, configuration];
        let store: Retained<AnyObject> = msg_send![&*configuration, websiteDataStore];
        let _: () = msg_send![&*store, setProxyConfigurations: &*configurations];
    }
}
