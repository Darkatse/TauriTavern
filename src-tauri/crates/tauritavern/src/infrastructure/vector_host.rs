use std::sync::Arc;

use tauri::{AppHandle, Emitter};

use tt_contracts::vector::LocalModelDownloadEvent;
use tt_ports::repositories::vector_repository::LocalModelDownloadEventPublisher;

pub(crate) fn local_model_download_events(
    app_handle: &AppHandle,
) -> Arc<dyn LocalModelDownloadEventPublisher> {
    Arc::new(TauriLocalModelDownloadEvents {
        app_handle: app_handle.clone(),
    })
}

struct TauriLocalModelDownloadEvents {
    app_handle: AppHandle,
}

impl LocalModelDownloadEventPublisher for TauriLocalModelDownloadEvents {
    fn publish_local_model_download(&self, event: LocalModelDownloadEvent) {
        if let Err(error) = self.app_handle.emit("vector:local_model_download", event) {
            tracing::warn!("Failed to emit local model download event: {}", error);
        }
    }
}
