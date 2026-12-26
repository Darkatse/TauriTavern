use tt_domain::models::request_proxy::{BypassRule, RequestProxy};
use url::Position;

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub(super) struct Proxy {
    pub(super) server: String,
    pub(super) bypass: Vec<String>,
}

impl Proxy {
    /// Chromium takes no credentials with the address and knows no SOCKS4a.
    pub(super) fn new(proxy: &RequestProxy) -> Option<Self> {
        let server = &proxy.server;
        if !server.username().is_empty() || server.password().is_some() {
            return None;
        }
        let scheme = match server.scheme() {
            "socks4a" => return None,
            "socks5" | "socks5h" => "socks",
            scheme => scheme,
        };
        let address = &server[Position::BeforeHost..Position::AfterPort];
        let mut bypass = Vec::new();
        for rule in &proxy.bypass {
            bypass.push(rule.to_string());
            // A domain pattern matches that host only; a leading dot matches its subdomains.
            if let BypassRule::Domain(domain) = rule {
                bypass.push(format!(".{domain}"));
            }
        }
        Some(Self {
            server: format!("{scheme}://{address}"),
            bypass,
        })
    }
}

#[cfg(test)]
mod tests {
    use tt_domain::models::settings::RequestProxySettings;

    use super::Proxy;

    fn proxy(url: &str, bypass: &[&str]) -> Option<Proxy> {
        let settings = RequestProxySettings {
            enabled: true,
            url: url.to_string(),
            bypass: bypass.iter().map(ToString::to_string).collect(),
        };
        Proxy::new(&settings.proxy().unwrap().unwrap())
    }

    #[test]
    fn a_domain_is_bypassed_with_its_subdomains() {
        let proxy = proxy("socks5h://127.0.0.1:7891", &["10.0.0.0/8, example.com"]).unwrap();
        assert_eq!(proxy.server, "socks://127.0.0.1:7891");
        assert_eq!(proxy.bypass, ["10.0.0.0/8", "example.com", ".example.com"]);
    }

    #[test]
    fn a_proxy_chromium_cannot_use_is_refused() {
        assert!(proxy("http://user:pass@proxy.example:8080", &[]).is_none());
        assert!(proxy("socks4a://127.0.0.1:1080", &[]).is_none());
    }
}
