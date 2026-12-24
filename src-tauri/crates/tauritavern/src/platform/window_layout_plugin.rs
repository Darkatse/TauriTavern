//! Plugin transport shared by Android and OpenHarmony window owners.
use base64::Engine;
use tauri::plugin::mobile::PluginInvokeError;
use tauri::webview::Color;
use tauri::{AppHandle, Manager};
use tt_adapter_media::window_backdrop::{BackdropStrip, StripEdge};
use tt_contracts::window_layout::{WindowBackdropRequest, WindowSnapshot};
use tt_domain::errors::DomainError;

use super::window_layout::WallpaperRenderTarget;

pub const WEBVIEW_BACKGROUND: Color = Color(255, 255, 255, 255);

struct WindowLayoutPlugin<R: tauri::Runtime>(tauri::plugin::PluginHandle<R>);

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("window-layout")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let handle =
                api.register_android_plugin("com.tauritavern.client", "WindowLayoutPlugin")?;
            #[cfg(target_env = "ohos")]
            let handle = api.register_ohos_plugin()?;
            app.manage(WindowLayoutPlugin(handle));
            Ok(())
        })
        .build()
}

async fn invoke<T: serde::de::DeserializeOwned>(
    app: &AppHandle,
    method: &str,
    args: serde_json::Value,
) -> Result<T, PluginInvokeError> {
    app.state::<WindowLayoutPlugin<tauri::Wry>>()
        .0
        .run_mobile_plugin_async(method, args)
        .await
}

async fn call<T: serde::de::DeserializeOwned>(
    app: &AppHandle,
    method: &str,
    args: serde_json::Value,
) -> Result<T, DomainError> {
    invoke(app, method, args)
        .await
        .map_err(|error| DomainError::InternalError(format!("Native window {method}: {error}")))
}

pub(super) async fn snapshot(app: &AppHandle) -> Result<WindowSnapshot, DomainError> {
    call(app, "snapshot", serde_json::json!({})).await
}

pub(super) async fn capture_viewport(app: &AppHandle) -> Result<Vec<u8>, String> {
    #[derive(serde::Deserialize)]
    struct Capture {
        png: String,
    }
    let capture: Capture = invoke(app, "captureViewport", serde_json::json!({}))
        .await
        .map_err(|error| error.to_string())?;
    base64::engine::general_purpose::STANDARD
        .decode(capture.png)
        .map_err(|error| format!("PNG base64: {error}"))
}

pub(super) async fn begin_backdrop(
    app: &AppHandle,
    request: &WindowBackdropRequest,
) -> Result<Option<WallpaperRenderTarget>, DomainError> {
    #[derive(serde::Deserialize)]
    struct Acceptance {
        target: Option<WallpaperRenderTarget>,
    }
    let [red, green, blue, alpha] = request.color.map(u32::from);
    let color = [
        (red, WEBVIEW_BACKGROUND.0),
        (green, WEBVIEW_BACKGROUND.1),
        (blue, WEBVIEW_BACKGROUND.2),
    ]
    .map(|(page, base)| (page * alpha + u32::from(base) * (255 - alpha) + 127) / 255);
    Ok(call::<Acceptance>(
        app,
        "beginBackdrop",
        serde_json::json!({
            "windowRevision": request.window_revision,
            "color": color,
            "replaceWallpaper": request.wallpaper.is_some(),
        }),
    )
    .await?
    .target)
}

pub(super) async fn apply_backdrop(
    app: &AppHandle,
    target: WallpaperRenderTarget,
    strips: Vec<BackdropStrip>,
) -> Result<(), DomainError> {
    let strips: Vec<_> = strips
        .into_iter()
        .map(|strip| {
            let edge = match strip.edge {
                StripEdge::Top => "top",
                StripEdge::Bottom => "bottom",
                StripEdge::Left => "left",
                StripEdge::Right => "right",
            };
            serde_json::json!({
                "edge": edge, "average": strip.average,
                "x": strip.x, "y": strip.y,
                "png": base64::engine::general_purpose::STANDARD.encode(strip.png),
            })
        })
        .collect();
    call::<serde_json::Value>(app, "applyBackdrop", serde_json::json!({
        "windowRevision": target.window.revision, "wallpaperToken": target.token, "strips": strips,
    })).await?;
    Ok(())
}
