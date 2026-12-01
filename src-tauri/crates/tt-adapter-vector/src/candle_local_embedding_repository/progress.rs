use std::time::{Duration, Instant};

use tt_contracts::vector::LocalModelDownloadEvent;
use tt_ports::repositories::vector_repository::{
    LocalEmbeddingModel, LocalModelDownloadEventPublisher,
};

const PUBLISH_INTERVAL: Duration = Duration::from_millis(250);

pub(super) struct DownloadProgress<'a> {
    events: &'a dyn LocalModelDownloadEventPublisher,
    model: LocalEmbeddingModel,
    total: u64,
    complete: u64,
    published: Option<Instant>,
}

impl<'a> DownloadProgress<'a> {
    pub(super) fn new(
        events: &'a dyn LocalModelDownloadEventPublisher,
        model: LocalEmbeddingModel,
        total: u64,
    ) -> Self {
        Self {
            events,
            model,
            total,
            complete: 0,
            published: None,
        }
    }

    pub(super) fn receive(&mut self, received: u64) {
        let now = Instant::now();
        if self
            .published
            .is_some_and(|published| now.duration_since(published) < PUBLISH_INTERVAL)
        {
            return;
        }
        self.published = Some(now);
        self.events
            .publish_local_model_download(LocalModelDownloadEvent::Progress {
                model: self.model.id().to_owned(),
                received: self.complete + received,
                total: self.total,
            });
    }

    pub(super) fn complete(&mut self, size: u64) {
        self.complete += size;
    }
}

impl Drop for DownloadProgress<'_> {
    fn drop(&mut self) {
        if self.published.is_some() {
            self.events
                .publish_local_model_download(LocalModelDownloadEvent::Ended {
                    model: self.model.id().to_owned(),
                });
        }
    }
}
