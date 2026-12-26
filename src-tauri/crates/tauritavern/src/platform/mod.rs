pub mod file_transfer;
pub mod generation_background;
pub mod identity;
#[cfg(target_os = "ios")]
pub mod ios_document_picker;
#[cfg(target_os = "ios")]
mod ios_drawer_bar;
#[cfg(target_os = "ios")]
pub mod ios_memory;
#[cfg(target_os = "ios")]
pub mod ios_share_sheet;
#[cfg(target_os = "ios")]
pub mod ios_ui;
#[cfg(target_os = "ios")]
pub mod ios_window_layout;
pub mod ipc;
pub mod lan_discovery;
pub mod page_proxy;
#[cfg(target_os = "android")]
pub mod speech_synthesis;
pub mod viewport_capture;
pub mod window_layout;
#[cfg(any(target_os = "android", target_env = "ohos"))]
mod window_layout_plugin;
