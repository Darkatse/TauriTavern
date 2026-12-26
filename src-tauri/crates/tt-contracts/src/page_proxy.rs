use serde::Serialize;

/// Whether requests the page sends itself follow the saved Request Proxy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PageProxyStatus {
    Applied,
    AfterRestart,
    UnsupportedProxy,
    UnsupportedSystem,
}
