use std::error::Error;
use std::num::NonZeroU32;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use async_trait::async_trait;
use tokio::sync::{OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock};

use tt_adapter_http::{HttpClientPool, PinnedFile, PinnedFileCache};
use tt_domain::errors::DomainError;
use tt_ports::repositories::vector_repository::{
    LocalEmbeddingModel, LocalEmbeddingRepository, LocalEmbeddingRequest,
    LocalModelDownloadEventPublisher,
};

use embedder::Embedder;
use model_spec::ModelSpec;
use progress::DownloadProgress;

mod embedder;
mod gemma3;
mod layers;
mod model_spec;
mod modernbert;
mod progress;
mod qwen3;

/// Changing the truncation limit requires a new index profile for every affected model.
const MAX_TOKENS: usize = 8_192;

type EmbeddingResult<T> = Result<T, Box<dyn Error + Send + Sync>>;

struct LoadedModel {
    model: LocalEmbeddingModel,
    embedder: Embedder,
}

type EmbedderGuard = OwnedRwLockReadGuard<Option<LoadedModel>, Embedder>;
type ModelWriteGuard = OwnedRwLockWriteGuard<Option<LoadedModel>>;

pub struct CandleLocalEmbeddingRepository {
    files: PinnedFileCache,
    downloads: Arc<dyn LocalModelDownloadEventPublisher>,
    /// Inference holds a read guard until the blocking task finishes; only then can a switch unload it.
    loaded: Arc<RwLock<Option<LoadedModel>>>,
    /// Only advanced under the write lock. Notifications can snapshot it without waiting.
    load_generation: AtomicU64,
}

impl CandleLocalEmbeddingRepository {
    pub fn new(
        cache_dir: PathBuf,
        http_clients: Arc<HttpClientPool>,
        downloads: Arc<dyn LocalModelDownloadEventPublisher>,
        max_concurrent_inferences: Option<NonZeroU32>,
    ) -> Self {
        // Each reader shares the weights but allocates its own inference buffers.
        // Keep the permit on the existing model guard, including after caller cancellation.
        let loaded = match max_concurrent_inferences {
            Some(limit) => RwLock::with_max_readers(None, limit.get()),
            None => RwLock::new(None),
        };
        Self {
            files: PinnedFileCache::new(cache_dir, http_clients),
            downloads,
            loaded: Arc::new(loaded),
            load_generation: AtomicU64::new(0),
        }
    }

    /// Capture the target at notification time, before the runtime schedules the work.
    /// Queue a writer so a cancelled reader cannot strand the pending release.
    pub fn release_idle_model(self: Arc<Self>) -> impl Future<Output = ()> + Send + 'static {
        let generation = self.load_generation.load(Ordering::Relaxed);
        async move {
            let loaded = Arc::clone(&self.loaded).write_owned().await;
            if self.load_generation.load(Ordering::Relaxed) == generation
                && let Err(error) = Self::unload(loaded).await
            {
                tracing::warn!(%error, "Failed to release idle local embedding model");
            }
        }
    }

    // Keep the write lock through destruction, even if the caller is cancelled.
    async fn unload(mut loaded: ModelWriteGuard) -> Result<ModelWriteGuard, DomainError> {
        if loaded.is_none() {
            return Ok(loaded);
        }
        tokio::task::spawn_blocking(move || {
            *loaded = None;
            loaded
        })
        .await
        .map_err(|error| {
            DomainError::InternalError(format!("Local embedding unload task failed: {error}"))
        })
    }

    async fn embedder(&self, model: LocalEmbeddingModel) -> Result<EmbedderGuard, DomainError> {
        let loaded = Arc::clone(&self.loaded).read_owned().await;
        if let Ok(embedder) =
            OwnedRwLockReadGuard::try_map(loaded, |loaded| embedder_of(loaded, model))
        {
            return Ok(embedder);
        }

        let mut loaded = Arc::clone(&self.loaded).write_owned().await;
        if embedder_of(&loaded, model).is_none() {
            self.load_generation.fetch_add(1, Ordering::Relaxed);
            loaded = Self::unload(loaded).await?;
            let files = ModelSpec::of(model).files.all();
            if let Err(error) = self.files.keep_only(&files).await {
                tracing::warn!(%error, "Local embedding model cache keeps stale files");
            }
            let paths = self.fetch(model, files).await?;
            loaded = Self::load(loaded, model, paths).await?;
        }
        Ok(OwnedRwLockWriteGuard::downgrade_map(loaded, |loaded| {
            embedder_of(loaded, model).expect("the requested model is loaded")
        }))
    }

    async fn load(
        loaded: ModelWriteGuard,
        model: LocalEmbeddingModel,
        [config, tokenizer, weights]: [PathBuf; 3],
    ) -> Result<ModelWriteGuard, DomainError> {
        // Blocking work outlives a cancelled caller. Drop an unclaimed result before
        // unlocking the slot, and only publish a model after a successful await.
        let (result, mut loaded) = tokio::task::spawn_blocking(move || {
            let result = Embedder::load(&ModelSpec::of(model), &config, &tokenizer, &weights);
            (result, loaded)
        })
        .await
        .map_err(|error| {
            DomainError::InternalError(format!("Local embedding load task failed: {error}"))
        })?;
        let embedder = result.map_err(|error| {
            DomainError::InternalError(format!(
                "Failed to load local embedding model {}: {error}",
                model.id()
            ))
        })?;
        *loaded = Some(LoadedModel { model, embedder });
        Ok(loaded)
    }

    async fn fetch<const N: usize>(
        &self,
        model: LocalEmbeddingModel,
        files: [PinnedFile; N],
    ) -> Result<[PathBuf; N], DomainError> {
        let total = files.iter().map(|file| file.size).sum();
        let mut progress = DownloadProgress::new(self.downloads.as_ref(), model, total);
        let mut paths = Vec::with_capacity(N);
        for file in files {
            paths.push(
                self.files
                    .get(file, |received| progress.receive(received))
                    .await?,
            );
            progress.complete(file.size);
        }
        Ok(paths.try_into().expect("one path for each file"))
    }
}

fn embedder_of(loaded: &Option<LoadedModel>, model: LocalEmbeddingModel) -> Option<&Embedder> {
    loaded
        .as_ref()
        .filter(|loaded| loaded.model == model)
        .map(|loaded| &loaded.embedder)
}

#[async_trait]
impl LocalEmbeddingRepository for CandleLocalEmbeddingRepository {
    async fn embed(&self, request: LocalEmbeddingRequest) -> Result<Vec<Vec<f32>>, DomainError> {
        let LocalEmbeddingRequest {
            model,
            texts,
            is_query,
        } = request;
        let embedder = self.embedder(model).await?;
        tokio::task::spawn_blocking(move || {
            texts
                .into_iter()
                .map(|text| embedder.embed(&text, is_query))
                .collect::<EmbeddingResult<Vec<_>>>()
        })
        .await
        .map_err(|error| {
            DomainError::InternalError(format!("Local embedding task failed: {error}"))
        })?
        .map_err(|error| {
            DomainError::InternalError(format!(
                "Local embedding inference failed for {}: {error}",
                model.id()
            ))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use candle_core::{DType, Device, Tensor};
    use tokenizers::Tokenizer;
    use tt_contracts::vector::LocalModelDownloadEvent;

    const MODEL: LocalEmbeddingModel = LocalEmbeddingModel::Qwen3Embedding06B;

    struct NoDownloads;

    impl LocalModelDownloadEventPublisher for NoDownloads {
        fn publish_local_model_download(&self, _: LocalModelDownloadEvent) {
            panic!("a cached model should not download files");
        }
    }

    fn model_files(dir: &std::path::Path) -> [PathBuf; 3] {
        // Seed the temporary cache with a two-dimensional model and no transformer layers.
        let [config, tokenizer, weights] = ModelSpec::of(MODEL)
            .files
            .all()
            .map(|file| dir.join(file.sha256));
        let data = serde_json::json!({
            "vocab_size": 1, "hidden_size": 2, "intermediate_size": 2,
            "num_hidden_layers": 0, "num_attention_heads": 1, "head_dim": 2,
            "attention_bias": false, "num_key_value_heads": 1, "max_position_embeddings": 8,
            "max_window_layers": 0, "tie_word_embeddings": false, "rope_theta": 10000.0,
            "rms_norm_eps": 1e-6, "use_sliding_window": false, "hidden_act": "silu"
        });
        std::fs::write(&config, data.to_string()).unwrap();
        let words = tokenizers::models::wordlevel::WordLevel::builder()
            .vocab([("hello".to_owned(), 0)].into_iter().collect())
            .build()
            .unwrap();
        Tokenizer::new(words).save(&tokenizer, false).unwrap();
        let tensors = std::collections::HashMap::from([
            (
                "embed_tokens.weight",
                Tensor::ones((1, 2), DType::F16, &Device::Cpu).unwrap(),
            ),
            (
                "norm.weight",
                Tensor::ones(2, DType::F16, &Device::Cpu).unwrap(),
            ),
        ]);
        candle_core::safetensors::save(&tensors, &weights).unwrap();
        [config, tokenizer, weights]
    }

    fn offline_repository(
        dir: &std::path::Path,
        limit: Option<NonZeroU32>,
    ) -> Arc<CandleLocalEmbeddingRepository> {
        let pool = Arc::new(HttpClientPool::new("TauriTavern/test"));
        pool.block_requests_for_invalid_proxy();
        Arc::new(CandleLocalEmbeddingRepository::new(
            dir.into(),
            pool,
            Arc::new(NoDownloads),
            limit,
        ))
    }

    #[tokio::test]
    async fn delayed_pressure_does_not_unload_a_newly_reloaded_model() {
        let dir = tempfile::tempdir().unwrap();
        model_files(dir.path());
        let repository = offline_repository(dir.path(), Some(NonZeroU32::MIN));
        drop(repository.embedder(MODEL).await.unwrap());
        let delayed = Arc::clone(&repository).release_idle_model();
        Arc::clone(&repository).release_idle_model().await;
        assert!(repository.loaded.read().await.is_none());

        drop(repository.embedder(MODEL).await.unwrap());
        delayed.await;
        assert!(repository.loaded.read().await.is_some());
    }

    #[test]
    fn cancelled_load_keeps_the_slot_until_the_worker_discards_its_model() {
        let dir = tempfile::tempdir().unwrap();
        let files = model_files(dir.path());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            // Hold the only blocking worker until the caller has dropped its future.
            let (resume, paused) = tokio::sync::oneshot::channel();
            let blocker = tokio::task::spawn_blocking(move || paused.blocking_recv());
            let slot = Arc::new(RwLock::new(None));
            let mut loading = Box::pin(CandleLocalEmbeddingRepository::load(
                Arc::clone(&slot).write_owned().await,
                MODEL,
                files,
            ));
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(loading.as_mut().poll(&mut cx).is_pending());
            drop(loading);
            assert!(slot.try_write().is_err());
            resume.send(()).unwrap();
            blocker.await.unwrap().unwrap();
            assert!(slot.read().await.is_none());
        });
    }

    #[tokio::test]
    async fn pressure_during_loading_respects_active_and_cancelled_readers() {
        let dir = tempfile::tempdir().unwrap();
        let files = model_files(dir.path());
        let request = || LocalEmbeddingRequest {
            model: MODEL,
            texts: vec!["hello".to_owned()],
            is_query: false,
        };
        for (limit, cancel) in [
            (None, false),
            (Some(NonZeroU32::MIN), false),
            (Some(NonZeroU32::MIN), true),
        ] {
            let repository = offline_repository(dir.path(), limit);
            let loading = Arc::clone(&repository.loaded).write_owned().await;
            let mut queued = repository.embed(request());
            let mut release = Box::pin(Arc::clone(&repository).release_idle_model());
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(queued.as_mut().poll(&mut cx).is_pending());
            assert!(release.as_mut().poll(&mut cx).is_pending());

            let loading = CandleLocalEmbeddingRepository::load(loading, MODEL, files.clone())
                .await
                .unwrap();
            let first = OwnedRwLockWriteGuard::downgrade(loading);
            let expected = vec![
                embedder_of(&first, MODEL)
                    .unwrap()
                    .embed("hello", false)
                    .unwrap(),
            ];
            if limit.is_some() {
                assert!(queued.as_mut().poll(&mut cx).is_pending());
                drop(first);
                if cancel {
                    // The queued reader already owns the permit, but has not resumed yet.
                    drop(queued);
                } else {
                    assert_eq!(queued.await.unwrap(), expected);
                }
            } else {
                assert_eq!(queued.await.unwrap(), expected);
                drop(first);
            }
            release.await;
            assert!(repository.loaded.read().await.is_none());
        }
    }
}
