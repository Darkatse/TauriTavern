use core::net::IpAddr;
use std::fmt;
use std::str::FromStr;

use ipnet::IpNet;
use url::{Host, Url};

use crate::errors::DomainError;

#[derive(Debug, Clone)]
pub struct RequestProxy {
    pub server: Url,
    pub bypass: Vec<BypassRule>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BypassRule {
    Range(IpNet),
    /// The domain and its subdomains.
    Domain(String),
}

impl FromStr for BypassRule {
    type Err = DomainError;

    fn from_str(entry: &str) -> Result<Self, Self::Err> {
        if let Ok(range) = entry.parse::<IpNet>() {
            return Ok(Self::Range(range.trunc()));
        }
        if let Ok(address) = entry.parse::<IpAddr>() {
            return Ok(Self::Range(address.into()));
        }
        let domain = entry
            .strip_prefix("*.")
            .or_else(|| entry.strip_prefix('.'))
            .unwrap_or(entry);
        match Host::parse(domain) {
            Ok(Host::Domain(domain)) if !domain.contains('*') => Ok(Self::Domain(domain)),
            _ => Err(DomainError::InvalidData(format!(
                "Request proxy bypass entry `{entry}` must be an IP address, an address range such as 192.168.0.0/16, or a domain"
            ))),
        }
    }
}

impl fmt::Display for BypassRule {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Range(range) => range.fmt(formatter),
            Self::Domain(domain) => domain.fmt(formatter),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::BypassRule;

    #[test]
    fn a_bypass_entry_is_an_address_range_or_a_domain() {
        for (entry, rule) in [
            ("::1", "::1/128"),
            ("192.168.1.1/16", "192.168.0.0/16"),
            ("example.com", "example.com"),
            (".example.com", "example.com"),
            ("*.example.com", "example.com"),
        ] {
            assert_eq!(entry.parse::<BypassRule>().unwrap().to_string(), rule);
        }
        for entry in [
            "*",
            "192.168.*",
            "<-loopback>",
            "example.com:443",
            "x --disable-web-security",
        ] {
            assert!(entry.parse::<BypassRule>().is_err(), "{entry}");
        }
    }
}
