use serde_json::json;
use tauri::plugin::mobile::PluginInvokeError;
use tauri::{Manager, WebviewWindow};
use tt_contracts::page_proxy::PageProxyStatus;

pub(super) use super::chromium::Proxy;

struct PageProxyPlugin<R: tauri::Runtime>(tauri::plugin::PluginHandle<R>);

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("page-proxy")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let handle =
                api.register_android_plugin("com.tauritavern.client", "PageProxyPlugin")?;
            #[cfg(target_env = "ohos")]
            let handle = api.register_ohos_plugin()?;
            app.manage(PageProxyPlugin(handle));
            Ok(())
        })
        .build()
}

pub(super) async fn apply(
    window: &WebviewWindow,
    proxy: Option<Proxy>,
) -> Result<PageProxyStatus, PluginInvokeError> {
    window
        .state::<PageProxyPlugin<tauri::Wry>>()
        .0
        .run_mobile_plugin_async::<()>("setProxy", json!({ "proxy": proxy }))
        .await?;
    Ok(PageProxyStatus::Applied)
}
