use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{self, Cursor, ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use brotli_decompressor::Decompressor;
use flate2::read::GzDecoder;
use miktik::{
    ARTIFACT_VERSION, Framing, Model, Source, Tokenizer, TokenizerError, TokenizerRegistry,
};
use serde_json::Value;
use tokio::sync::{Mutex, OnceCell};

use tt_adapter_http::{HttpClientPool, PinnedFile, PinnedFileCache};
use tt_domain::errors::DomainError;
use tt_ports::repositories::tokenizer_repository::{
    Estimated, PreparedTokenizer, TokenizerRepository,
};

// The bundled sources and their origins are listed in resources/tokenizers/NOTICE.md.
const CLAUDE_JSON_BROTLI: &[u8] = include_bytes!("../../../resources/tokenizers/claude.json.br");
const DEEPSEEK_JSON_BROTLI: &[u8] =
    include_bytes!("../../../resources/tokenizers/deepseek.json.br");
const GEMMA3_MODEL_BROTLI: &[u8] = include_bytes!("../../../resources/tokenizers/gemma3.model.br");
const GLM_JSON_BROTLI: &[u8] = include_bytes!("../../../resources/tokenizers/glm.json.br");
const KIMI_TIKTOKEN_BROTLI: &[u8] =
    include_bytes!("../../../resources/tokenizers/kimi.tiktoken.br");
const QWEN2_JSON_BROTLI: &[u8] = include_bytes!("../../../resources/tokenizers/qwen2.json.br");
const QWEN3_5_JSON_BROTLI: &[u8] = include_bytes!("../../../resources/tokenizers/qwen3.5.json.br");

const BROTLI_BUFFER_BYTES: usize = 64 * 1024;
const SOURCES_DIR: &str = "sources";

macro_rules! sillytavern {
    ($file:literal) => {
        concat!(
            "https://raw.githubusercontent.com/SillyTavern/SillyTavern/7e8663cd9c184a550b37238218bdd32c6efc68e9/src/tokenizers/",
            $file
        )
    };
}
macro_rules! sillytavern_tokenizers {
    ($file:literal) => {
        concat!(
            "https://raw.githubusercontent.com/SillyTavern/SillyTavern-Tokenizers/798bcd823dfd04227a79b487e1cf29e6de9aaece/",
            $file
        )
    };
}

/// Counts names MikTik resolves to no model, and estimates for models whose source cannot be
/// downloaded.
const FALLBACK_TOKENIZER: &str = "gpt-4o";
/// How long estimates use the fallback tokenizer after a source could not be downloaded, before
/// the next preparation downloads it again.
const DOWNLOAD_RETRY_AFTER: Duration = Duration::from_secs(10 * 60);
/// The tokens SillyTavern's message count adds for the reply to every request, whatever the
/// model's own reply primer: its frontend takes two of them off each message it counts on its own,
/// so a message counts its framing and one token more.
const SILLYTAVERN_REPLY_TOKENS: usize = 3;
/// The bytes of segment text whose estimates each tokenizer keeps.
const SEGMENT_CACHE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy)]
enum ResourceCompression {
    Gzip,
    Brotli,
}

#[derive(Clone, Copy)]
enum SourceOrigin {
    /// An OpenAI encoding built into MikTik.
    Builtin,
    /// Brotli-compressed source bytes.
    Bundled(&'static [u8]),
    /// The digest covers the downloaded bytes before decompression.
    Remote {
        file: PinnedFile,
        compression: Option<ResourceCompression>,
    },
}

/// Where a model's tokenizer comes from.
#[derive(Clone, Copy)]
struct TokenizerSource {
    /// The encoding's name, or the source's file name. A model's artifact is named after its
    /// source, so a source under a new name makes the old artifact stale.
    name: &'static str,
    origin: SourceOrigin,
}

#[derive(Default)]
struct ModelCache {
    states: HashMap<&'static str, TokenizerState>,
    recent: VecDeque<Arc<Tokenizer>>,
    /// A request that began before a trim may finish but cannot refill the cache.
    trim_generation: u64,
}

impl ModelCache {
    /// Call under the same lock as lookup or insertion so discard cannot race promotion.
    fn retain_recent(
        &mut self,
        tokenizer: &Arc<Tokenizer>,
        generation: u64,
        limit: usize,
    ) -> Option<Arc<Tokenizer>> {
        if generation != self.trim_generation || limit == 0 {
            return None;
        }
        self.recent.retain(|entry| !Arc::ptr_eq(entry, tokenizer));
        self.recent.push_back(Arc::clone(tokenizer));
        if self.recent.len() > limit {
            self.recent.pop_front()
        } else {
            None
        }
    }
}

enum TokenizerState {
    Ready {
        tokenizer: Weak<Tokenizer>,
        generation: u64,
    },
    /// The source could not be downloaded: until `retry_at`, estimates use the fallback tokenizer
    /// and exact methods fail with `error`.
    Unavailable { error: String, retry_at: Instant },
}

/// Why a tokenizer could not be prepared.
#[derive(Debug)]
enum PrepareError {
    /// Its source could not be downloaded, or arrived with another SHA-256.
    Download(String),
    Other(DomainError),
}

impl From<DomainError> for PrepareError {
    fn from(error: DomainError) -> Self {
        Self::Other(error)
    }
}

/// Tokenizers from MikTik, kept as artifacts in the cache directory.
///
/// A model's tokenizer is compiled from its source once, written as an artifact, and loaded from
/// the artifact from then on: in milliseconds, and holding only what estimates need until an
/// exact method first runs.
pub struct MiktikTokenizerRepository {
    cache_dir: PathBuf,
    sources: PinnedFileCache,
    /// Each model's tokenizer by model id, once its preparation finished.
    cache: StdMutex<ModelCache>,
    model_cache_limit: usize,
    /// One lock per model id, held while that model's tokenizer is prepared.
    preparing: HashMap<&'static str, Mutex<()>>,
    /// Set once stale files were removed from the cache, before the first preparation.
    swept: OnceCell<()>,
}

impl MiktikTokenizerRepository {
    pub fn new(cache_dir: PathBuf, http_clients: Arc<HttpClientPool>) -> Self {
        Self {
            sources: PinnedFileCache::new(cache_dir.join(SOURCES_DIR), http_clients),
            cache_dir,
            cache: StdMutex::default(),
            model_cache_limit: usize::MAX,
            preparing: Model::all()
                .iter()
                .map(|model| (model.id(), Mutex::new(())))
                .collect(),
            swept: OnceCell::new(),
        }
    }

    fn resolve(name: &str) -> &'static Model {
        Model::resolve(name).unwrap_or_else(Self::fallback)
    }

    fn fallback() -> &'static Model {
        Model::resolve(FALLBACK_TOKENIZER)
            .expect("the fallback tokenizer is a row of MikTik's model table")
    }

    fn source(model: &Model) -> Option<TokenizerSource> {
        let encoding = match model.source() {
            Source::Builtin(encoding) => encoding,
            Source::Registered(_) => return Self::registered_source(model.id()),
        };
        Some(TokenizerSource {
            name: encoding.name(),
            origin: SourceOrigin::Builtin,
        })
    }

    fn registered_source(id: &str) -> Option<TokenizerSource> {
        let bundled = |name, bytes| (name, SourceOrigin::Bundled(bytes));
        let remote = |name, urls: &'static [&'static str], compression, sha256, size| {
            (
                name,
                SourceOrigin::Remote {
                    file: PinnedFile { sha256, size, urls },
                    compression,
                },
            )
        };
        let (name, origin) = match id {
            "claude" => bundled("claude.json", CLAUDE_JSON_BROTLI),
            "deepseek" => bundled("deepseek.json", DEEPSEEK_JSON_BROTLI),
            "gemini" | "gemma" => bundled("gemma3.model", GEMMA3_MODEL_BROTLI),
            "kimi" | "kimi-k3" => bundled("kimi.tiktoken", KIMI_TIKTOKEN_BROTLI),
            "qwen2" => bundled("qwen2.json", QWEN2_JSON_BROTLI),
            "qwen3.5" => bundled("qwen3.5.json", QWEN3_5_JSON_BROTLI),
            "glm" => bundled("glm.json", GLM_JSON_BROTLI),
            // Download at runtime to avoid redistributing the tokenizer under MiniMax's license.
            "minimax" => remote(
                "minimax.json",
                &[
                    "https://huggingface.co/MiniMaxAI/MiniMax-M3/resolve/8f11016727d9e05be3ca12d45ce8ad88ccb2bafe/tokenizer.json",
                    "https://modelscope.cn/models/MiniMax/MiniMax-M3/resolve/4b6f7c82f6bb10ca1abeae6edaf97168ec8ae6f3/tokenizer.json",
                ],
                None,
                "bb1f1626cf01448f1e3b6036d0a061ffc66c91d9046aada14ea23a5441b5ad6e",
                9_731_500,
            ),
            "llama3" => remote(
                "llama3.json",
                &[sillytavern!("llama3.json")],
                None,
                "7a413fb6f10a3e285a400d7cc9b8959c32116caf81ba8a60a4ec26b9aca2bd25",
                6_082_250,
            ),
            "llama" => remote(
                "llama.model",
                &[sillytavern!("llama.model")],
                None,
                "9e556afd44213b6bd1be2b850ebbbd98f5481437a8021afaf58ee7fb1818d347",
                499_723,
            ),
            "mistral" => remote(
                "mistral.model",
                &[sillytavern!("mistral.model")],
                None,
                "dadfd56d766715c61d2ef780a525ab43b8e6da4de6865bda3d95fdef5e134055",
                493_443,
            ),
            "yi" => remote(
                "yi.model",
                &[sillytavern!("yi.model")],
                None,
                "386c49cf943d71aa110361135338c50e38beeff0a66593480421f37b319e1a39",
                1_033_105,
            ),
            "jamba" => remote(
                "jamba.model",
                &[sillytavern!("jamba.model")],
                None,
                "8b0df4fb43262c452ef37061951a06df4c63ca191d02a60ea08f14428af24376",
                1_124_714,
            ),
            "nerdstash" => remote(
                "nerdstash.model",
                &[sillytavern!("nerdstash.model")],
                None,
                "578fa0ed4d6dbee435f21d7f7a741506d09cdd93cce241008abf725407cbdb41",
                1_033_724,
            ),
            "nerdstash_v2" => remote(
                "nerdstash_v2.model",
                &[sillytavern!("nerdstash_v2.model")],
                None,
                "005ad680b10f1abd406bdb0ca9c6a5d83fc1f6e0a855bdd1942c1ceab1fb47ab",
                1_033_744,
            ),
            "command-r" => remote(
                "command-r.json",
                &[sillytavern_tokenizers!("command-r.json.gz")],
                Some(ResourceCompression::Gzip),
                "132fc87df0e48b604b0888c2519f920f63757b9a85d74be698f3a1851d840007",
                3_688_933,
            ),
            "command-a" => remote(
                "command-a.json",
                &[sillytavern_tokenizers!("command-a.json.gz")],
                Some(ResourceCompression::Gzip),
                "cb15a5c52a21d51f342cc47360285715364a1cf60eedc078e1f97dd9f0c16e0c",
                3_689_028,
            ),
            "nemo" => remote(
                "nemo.json",
                &[sillytavern_tokenizers!("nemo.json.gz")],
                Some(ResourceCompression::Gzip),
                "97bb0b00f9c33bd9919283325eca46213c0aa991e984ea6799203d2872a63086",
                2_345_925,
            ),
            _ => return None,
        };
        Some(TokenizerSource { name, origin })
    }

    fn artifact_path(&self, model: &Model, source: TokenizerSource) -> PathBuf {
        self.cache_dir
            .join("compiled")
            .join(format!("v{ARTIFACT_VERSION}"))
            .join(format!("{}-{}.mtk", model.id(), source.name))
    }

    /// Retain at most this many recently used model engines between requests.
    /// In-flight requests own their tokenizers until they finish.
    pub fn with_model_cache_limit(mut self, limit: usize) -> Self {
        self.model_cache_limit = limit;
        self
    }

    /// Drop older resident engines without invalidating an in-flight request or a
    /// download retry deadline. Run on a blocking thread, outside the UI loop.
    pub fn trim_model_cache(&self, keep_recent: usize) {
        let released = {
            let mut cache = self.cache();
            let generation = cache.trim_generation.wrapping_add(1);
            cache.trim_generation = generation;
            let count = cache.recent.len().saturating_sub(keep_recent);
            let released = cache.recent.drain(..count).collect::<Vec<_>>();
            // Retained engines still participate in normal LRU promotion. Others
            // remain shareable only for the lifetime of outstanding requests.
            let ModelCache { states, recent, .. } = &mut *cache;
            for engine in recent {
                if let Some(TokenizerState::Ready {
                    generation: kept, ..
                }) = states.get_mut(engine.model().id())
                {
                    *kept = generation;
                }
            }
            released
        };
        // Destroying an exact engine can be expensive. Other models need the lock.
        drop(released);
    }

    fn cache(&self) -> MutexGuard<'_, ModelCache> {
        self.cache.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A weak entry also finds an engine still in use after it left the recent list.
    /// The per-model lock serializes cold loads without blocking other models.
    async fn acquire(
        &self,
        model: &'static Model,
        generation: u64,
    ) -> Result<Arc<Tokenizer>, PrepareError> {
        let id = model.id();
        let preparing = self.preparing[id].lock().await;
        let loaded = {
            let mut cache = self.cache();
            let ready = match cache.states.get(id) {
                Some(TokenizerState::Ready {
                    tokenizer,
                    generation,
                }) => tokenizer.upgrade().map(|engine| (engine, *generation)),
                Some(TokenizerState::Unavailable { error, retry_at })
                    if Instant::now() < *retry_at =>
                {
                    return Err(PrepareError::Download(error.clone()));
                }
                _ => None,
            };
            ready.map(|(tokenizer, loaded_generation)| {
                let evicted = if loaded_generation == generation {
                    cache.retain_recent(&tokenizer, generation, self.model_cache_limit)
                } else {
                    None
                };
                (tokenizer, evicted)
            })
        };
        let (tokenizer, evicted) = match loaded {
            Some(hit) => hit,
            None => match self.prepare(model).await {
                Ok(tokenizer) => {
                    let mut cache = self.cache();
                    cache.states.insert(
                        id,
                        TokenizerState::Ready {
                            tokenizer: Arc::downgrade(&tokenizer),
                            generation,
                        },
                    );
                    let evicted =
                        cache.retain_recent(&tokenizer, generation, self.model_cache_limit);
                    (tokenizer, evicted)
                }
                Err(PrepareError::Download(error)) => {
                    tracing::warn!(model = id, %error, "Estimating with the fallback tokenizer until the tokenizer source downloads");
                    self.cache().states.insert(
                        id,
                        TokenizerState::Unavailable {
                            error: error.clone(),
                            retry_at: Instant::now() + DOWNLOAD_RETRY_AFTER,
                        },
                    );
                    return Err(PrepareError::Download(error));
                }
                Err(error) => return Err(error),
            },
        };
        drop(preparing);
        // An exact engine can own hundreds of thousands of allocations.
        if let Some(evicted) = evicted {
            blocking("Tokenizer release", move || drop(evicted)).await?;
        }
        Ok(tokenizer)
    }

    /// Loads the model's artifact, compiling it first when there is none or it does not load.
    async fn prepare(&self, model: &'static Model) -> Result<Arc<Tokenizer>, PrepareError> {
        let id = model.id();
        let source = Self::source(model).ok_or_else(|| {
            DomainError::NotFound(format!("No tokenizer source is known for '{id}'"))
        })?;
        let artifact_path = self.artifact_path(model, source);

        match tokio::fs::read(&artifact_path).await {
            Ok(artifact) => {
                match blocking("Tokenizer load", move || load(model, artifact)).await? {
                    Ok(tokenizer) => return Ok(tokenizer),
                    Err(error) => tracing::warn!(
                        model = id,
                        %error,
                        "Rebuilding a tokenizer artifact that does not load"
                    ),
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(DomainError::InternalError(format!(
                    "Failed to read tokenizer artifact '{}': {error}",
                    artifact_path.display()
                ))
                .into());
            }
        }

        let source_bytes = match source.origin {
            SourceOrigin::Builtin => None,
            SourceOrigin::Bundled(bytes) => Some(
                blocking("Tokenizer source", move || {
                    decompress(bytes, ResourceCompression::Brotli, source.name)
                })
                .await??,
            ),
            SourceOrigin::Remote { file, compression } => {
                Some(self.remote_source(source.name, file, compression).await?)
            }
        };
        let artifact = blocking("Tokenizer compile", move || {
            build_artifact(model, source_bytes)
        })
        .await??;
        self.write_bytes(&artifact_path, &artifact).await?;
        let tokenizer = blocking("Tokenizer load", move || load(model, artifact))
            .await?
            .map_err(|error| tokenizer_error("load the compiled tokenizer", id, error))?;
        Ok(tokenizer)
    }

    async fn remote_source(
        &self,
        name: &'static str,
        file: PinnedFile,
        compression: Option<ResourceCompression>,
    ) -> Result<Vec<u8>, PrepareError> {
        let path = self
            .sources
            .get(file, |_| {})
            .await
            .map_err(|error| match error {
                error @ DomainError::FileIo { .. } => PrepareError::Other(error),
                error => PrepareError::Download(error.to_string()),
            })?;
        let payload = tokio::fs::read(&path).await.map_err(|error| {
            DomainError::InternalError(format!(
                "Failed to read tokenizer source '{}': {error}",
                path.display()
            ))
        })?;
        let Some(compression) = compression else {
            return Ok(payload);
        };
        Ok(blocking("Tokenizer source", move || {
            decompress(&payload, compression, name)
        })
        .await??)
    }

    async fn write_bytes(&self, path: &Path, bytes: &[u8]) -> Result<(), DomainError> {
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|error| {
                DomainError::InternalError(format!(
                    "Failed to create tokenizer cache directory '{}': {}",
                    parent.display(),
                    error
                ))
            })?;
        }

        let temp_path = Self::temp_cache_path(path);
        tokio::fs::write(&temp_path, bytes).await.map_err(|error| {
            DomainError::InternalError(format!(
                "Failed to persist tokenizer resource to '{}': {}",
                temp_path.display(),
                error
            ))
        })?;

        if let Err(error) = tokio::fs::rename(&temp_path, path).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(DomainError::InternalError(format!(
                "Failed to publish tokenizer resource to '{}': {}",
                path.display(),
                error
            )));
        }

        Ok(())
    }

    fn temp_cache_path(path: &Path) -> PathBuf {
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("tokenizer");
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default();
        path.with_file_name(format!(".{file_name}.{}.{}.tmp", std::process::id(), nonce))
    }

    /// Removes what this version does not use from the cache directory: artifacts of another
    /// artifact version or another source, sources no model downloads, and interrupted writes.
    async fn remove_stale_files(&self) -> Result<(), DomainError> {
        let mut used = HashSet::from([self.cache_dir.join(SOURCES_DIR)]);
        let mut downloaded = Vec::new();
        for model in Model::all() {
            let Some(source) = Self::source(model) else {
                continue;
            };
            used.insert(self.artifact_path(model, source));
            if let SourceOrigin::Remote { file, .. } = source.origin {
                downloaded.push(file);
            }
        }
        let cache_dir = self.cache_dir.clone();
        blocking("Tokenizer cache sweep", move || {
            remove_unused(&cache_dir, &used)
        })
        .await?
        .map_err(|error| {
            DomainError::InternalError(format!(
                "Failed to remove stale tokenizer cache files: {error}"
            ))
        })?;
        self.sources.keep_only(&downloaded).await
    }

    /// Forgets `tokenizer`, whose artifact holds a definition MikTik cannot read, and removes the
    /// artifact, so that the next preparation compiles it again. A tokenizer that is no longer the
    /// model's is left alone: the model is prepared again only once it holds no ready tokenizer,
    /// so under the cache lock its artifact is still the one `tokenizer` was loaded from.
    fn discard(&self, tokenizer: &Arc<Tokenizer>) {
        let model = tokenizer.model();
        let mut cache = self.cache();
        if !matches!(
            cache.states.get(model.id()),
            Some(TokenizerState::Ready { tokenizer: current, .. }) if current.as_ptr() == Arc::as_ptr(tokenizer)
        ) {
            return;
        }
        cache.states.remove(model.id());
        cache.recent.retain(|entry| !Arc::ptr_eq(entry, tokenizer));
        let Some(source) = Self::source(model) else {
            return;
        };
        let path = self.artifact_path(model, source);
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => tracing::warn!(
                path = %path.display(),
                %error,
                "Failed to remove an unusable tokenizer artifact"
            ),
        }
    }

    /// The error of an exact method. An artifact whose definition turns out unusable is
    /// discarded, so that the next call works again.
    fn exact_error(
        &self,
        action: &str,
        tokenizer: &Arc<Tokenizer>,
        error: TokenizerError,
    ) -> DomainError {
        if matches!(error, TokenizerError::Artifact(_)) {
            self.discard(tokenizer);
        }
        tokenizer_error(action, tokenizer.model().id(), error)
    }
}

#[async_trait::async_trait]
impl TokenizerRepository for MiktikTokenizerRepository {
    async fn prepare_model(
        self: Arc<Self>,
        name: &str,
    ) -> Result<Arc<dyn PreparedTokenizer>, DomainError> {
        // Include queued preparation, cache sweep and any fallback in the same request.
        let generation = self.cache().trim_generation;
        self.swept
            .get_or_init(|| async {
                if let Err(error) = self.remove_stale_files().await {
                    tracing::warn!(%error, "Tokenizer cache keeps stale files");
                }
            })
            .await;
        let model = Self::resolve(name);
        let (tokenizer, unavailable) = match self.acquire(model, generation).await {
            Ok(tokenizer) => (tokenizer, None),
            Err(PrepareError::Other(error)) => return Err(error),
            Err(PrepareError::Download(error)) => {
                let fallback = self.acquire(Self::fallback(), generation).await.map_err(
                    |error| match error {
                        PrepareError::Other(error) => error,
                        PrepareError::Download(error) => DomainError::InternalError(error),
                    },
                )?;
                (
                    fallback,
                    Some(format!(
                        "The tokenizer for '{}' is unavailable: {error}",
                        model.id()
                    )),
                )
            }
        };
        Ok(Arc::new(PreparedModel {
            repository: self,
            tokenizer,
            unavailable,
        }))
    }
}

struct PreparedModel {
    repository: Arc<MiktikTokenizerRepository>,
    tokenizer: Arc<Tokenizer>,
    /// Only estimates may use a fallback. Exact methods report the original failure.
    unavailable: Option<String>,
}

impl PreparedModel {
    fn estimate_with<T>(
        &self,
        estimate: impl FnOnce(&Tokenizer) -> T,
    ) -> Result<Estimated<T>, DomainError> {
        Ok(Estimated {
            value: estimate(&self.tokenizer),
            fallback: self.unavailable.is_some(),
        })
    }

    fn exact(&self) -> Result<&Tokenizer, DomainError> {
        if let Some(error) = &self.unavailable {
            return Err(DomainError::InternalError(error.clone()));
        }
        Ok(&self.tokenizer)
    }
}

impl PreparedTokenizer for PreparedModel {
    fn encode(&self, text: &str) -> Result<Vec<u32>, DomainError> {
        self.exact()?.encode(text).map_err(|error| {
            self.repository
                .exact_error("encode text", &self.tokenizer, error)
        })
    }

    fn decode(&self, token_ids: &[u32]) -> Result<String, DomainError> {
        self.exact()?.decode(token_ids).map_err(|error| {
            self.repository
                .exact_error("decode token ids", &self.tokenizer, error)
        })
    }

    fn estimate_messages(
        &self,
        requests: &[&[Value]],
    ) -> Result<Estimated<Vec<usize>>, DomainError> {
        self.estimate_with(|tokenizer| {
            let estimate = |text: &str| tokenizer.estimate_tokens(text);
            match MessageFraming::of(tokenizer.model()) {
                Some(framing) => requests
                    .iter()
                    .map(|messages| framing.total(messages, estimate))
                    .collect(),
                None => {
                    let mut text = String::new();
                    requests
                        .iter()
                        .map(|messages| estimate(message_values_text(messages, &mut text)))
                        .collect()
                }
            }
        })
    }

    fn estimate_text(&self, text: &str) -> Result<Estimated<usize>, DomainError> {
        self.estimate_with(|tokenizer| tokenizer.estimate_tokens(text))
    }

    fn estimate_text_prefixes(
        &self,
        base: &str,
        suffixes: &[String],
        stop_at: Option<usize>,
    ) -> Result<Estimated<Vec<usize>>, DomainError> {
        self.estimate_with(|tokenizer| {
            let framing_tokens = MessageFraming::of(tokenizer.model())
                .map_or(0, |framing| framing.content_message());

            // Empty text has no message around it, as the frontend counts it.
            let empty_prefixes = if base.is_empty() {
                suffixes
                    .iter()
                    .take_while(|suffix| suffix.is_empty())
                    .count()
            } else {
                0
            };
            let mut estimates = vec![0; empty_prefixes];
            if empty_prefixes == suffixes.len() || (empty_prefixes > 0 && stop_at == Some(0)) {
                estimates.resize(suffixes.len(), 0);
                return estimates;
            }

            let content_stop_at = stop_at.map(|limit| limit.saturating_sub(framing_tokens));
            estimates.extend(
                tokenizer
                    .estimate_cumulative_token_counts(
                        base,
                        &suffixes[empty_prefixes..],
                        content_stop_at,
                    )
                    .into_iter()
                    .map(|estimate| estimate + framing_tokens),
            );
            estimates
        })
    }
}

/// SillyTavern's count of OpenAI-style message JSON, for models whose provider frames each
/// message: every message adds the model's framing and the tokens of each of its values, a `name`
/// key adjusts that, and the reply adds SillyTavern's tokens.
struct MessageFraming {
    per_message: usize,
    per_name: isize,
    per_reply: usize,
}

impl MessageFraming {
    /// `None` when only message content counts.
    fn of(model: &Model) -> Option<Self> {
        let Framing::ChatMl { per_message, .. } = model.framing() else {
            return None;
        };
        // This snapshot counts a name in place of the role, and since 2023-10 adds up to nine
        // tokens to every request.
        let legacy = model.id() == "gpt-3.5-turbo-0301";
        Some(Self {
            per_message,
            per_name: if legacy { -1 } else { 1 },
            per_reply: SILLYTAVERN_REPLY_TOKENS + if legacy { 9 } else { 0 },
        })
    }

    fn total(&self, messages: &[Value], estimate: impl Fn(&str) -> usize) -> usize {
        let mut total = self.per_reply;
        for message in messages {
            total += self.per_message;
            match message {
                Value::Object(map) => {
                    for (key, value) in map {
                        total += estimate(&value_text(value));
                        if key == "name" {
                            total = total.saturating_add_signed(self.per_name);
                        }
                    }
                }
                _ => total += estimate(&value_text(message)),
            }
        }
        total
    }

    /// The tokens a message of only content adds to its content.
    fn content_message(&self) -> usize {
        self.per_message + self.per_reply
    }
}

fn value_text(value: &Value) -> Cow<'_, str> {
    match value {
        Value::String(text) => Cow::Borrowed(text),
        _ => Cow::Owned(value.to_string()),
    }
}

/// The values of every message, as one text written into `text`.
fn message_values_text<'a>(messages: &[Value], text: &'a mut String) -> &'a str {
    text.clear();
    let mut first = true;
    let mut push = |value: &Value| {
        if !std::mem::take(&mut first) {
            text.push_str("\n\n");
        }
        text.push_str(&value_text(value));
    };
    for message in messages {
        match message {
            Value::Object(map) => map.values().for_each(&mut push),
            _ => push(message),
        }
    }
    text
}

/// The artifact of `model`'s tokenizer, from `source` or, for a built-in encoding, from MikTik.
fn build_artifact(model: &'static Model, source: Option<Vec<u8>>) -> Result<Vec<u8>, DomainError> {
    let registry = TokenizerRegistry::new();
    if let Some(source) = source {
        registry
            .register_model_bytes(model.id(), source)
            .map_err(|error| tokenizer_error("register the tokenizer source", model.id(), error))?;
    }
    registry
        .get(model.id())
        .map(|tokenizer| tokenizer.to_bytes())
        .map_err(|error| tokenizer_error("convert the tokenizer source", model.id(), error))
}

fn load(model: &'static Model, artifact: Vec<u8>) -> Result<Arc<Tokenizer>, TokenizerError> {
    let registry = TokenizerRegistry::with_segment_cache(SEGMENT_CACHE_BYTES);
    registry.register_model_bytes(model.id(), artifact)?;
    registry.get(model.id())
}

fn decompress(
    payload: &[u8],
    compression: ResourceCompression,
    source_name: &str,
) -> Result<Vec<u8>, DomainError> {
    let mut decoder: Box<dyn Read + '_> = match compression {
        ResourceCompression::Gzip => Box::new(GzDecoder::new(Cursor::new(payload))),
        ResourceCompression::Brotli => Box::new(Decompressor::new(payload, BROTLI_BUFFER_BYTES)),
    };
    let mut decompressed = Vec::new();
    decoder.read_to_end(&mut decompressed).map_err(|error| {
        DomainError::InternalError(format!(
            "Failed to decompress tokenizer payload '{}': {}",
            source_name, error
        ))
    })?;
    Ok(decompressed)
}

/// Removes every entry under `dir` that is not in `used` or on the way to it.
fn remove_unused(dir: &Path, used: &HashSet<PathBuf>) -> io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if used.contains(&path) {
            continue;
        }
        if used.iter().any(|used_path| used_path.starts_with(&path)) {
            remove_unused(&path, used)?;
        } else if entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(&path)?;
        } else {
            std::fs::remove_file(&path)?;
        }
    }
    Ok(())
}

/// Runs CPU-bound work off the async runtime.
async fn blocking<T: Send + 'static>(
    task: &'static str,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, DomainError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| DomainError::InternalError(format!("{task} task failed: {error}")))
}

fn tokenizer_error(action: &str, model: &str, error: TokenizerError) -> DomainError {
    DomainError::InternalError(format!("Failed to {action} for '{model}': {error}"))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::future::poll_fn;
    use std::sync::Arc;
    use std::task::Poll;

    use miktik::{Model, Tokenizer};
    use serde_json::json;

    use super::MiktikTokenizerRepository;
    use tt_adapter_http::HttpClientPool;
    use tt_ports::repositories::tokenizer_repository::{PreparedTokenizer, TokenizerRepository};

    const TEST_USER_AGENT: &str = "TauriTavern/test";

    fn repository(cache_dir: &std::path::Path) -> MiktikTokenizerRepository {
        MiktikTokenizerRepository::new(
            cache_dir.to_path_buf(),
            Arc::new(HttpClientPool::new(TEST_USER_AGENT)),
        )
    }

    async fn acquire(repository: &MiktikTokenizerRepository, name: &str) -> Arc<Tokenizer> {
        let generation = repository.cache().trim_generation;
        let model = MiktikTokenizerRepository::resolve(name);
        repository.acquire(model, generation).await.unwrap()
    }

    async fn prepared<'a>(
        cache_dir: &std::path::Path,
        models: &[&'a str],
    ) -> HashMap<&'a str, Arc<dyn PreparedTokenizer>> {
        let repository = Arc::new(repository(cache_dir));
        let mut prepared = HashMap::new();
        for &model in models {
            let tokenizer = Arc::clone(&repository)
                .prepare_model(model)
                .await
                .expect("tokenizer should prepare");
            prepared.insert(model, tokenizer);
        }
        prepared
    }

    #[test]
    fn every_miktik_model_has_a_source() {
        for model in Model::all() {
            assert!(
                MiktikTokenizerRepository::source(model).is_some(),
                "no tokenizer source for '{}'",
                model.id()
            );
        }
    }

    #[tokio::test]
    async fn bundled_models_and_unknown_names_estimate_without_network() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let names = [
            "claude-3-7-sonnet",
            "deepseek-chat",
            "gemini-2.0-flash",
            "kimi-k3",
            "qwen-plus",
            "qwen3.6-plus",
            "glm-5.3",
            "my-local-model",
            "gpt-4o",
        ];
        let repository = prepared(temp.path(), &names).await;
        let messages = [json!({"role": "user", "content": "hello world, 世界"})];

        let estimates = names.map(|name| {
            repository[name]
                .estimate_messages(&[&messages])
                .expect("prepared tokenizer should estimate")
        });

        assert!(estimates.iter().all(|estimate| estimate.value[0] > 0));
        assert_eq!(estimates[7], estimates[8], "unknown names use o200k");
        assert!(
            estimates.iter().all(|estimate| !estimate.fallback),
            "o200k is the tokenizer of unknown names, not a fallback"
        );
    }

    #[tokio::test]
    async fn local_engines_match_golden_text() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let text = "Hello, 世界 👨‍👩‍👧‍👦\n";
        let cases: [(&str, &[u32]); 3] = [
            (
                "gpt2",
                &[
                    15496, 11, 220, 10310, 244, 45911, 234, 50169, 101, 447, 235, 41840, 102, 447,
                    235, 41840, 100, 447, 235, 41840, 99, 198,
                ],
            ),
            (
                "claude",
                &[
                    10002, 16, 225, 1499, 249, 37413, 41270, 244, 106, 477, 240, 53965, 107, 477,
                    240, 53965, 105, 477, 240, 53965, 104, 203,
                ],
            ),
            // Gemma 3, as the reference SentencePiece encodes it.
            (
                "gemma",
                &[
                    9259, 236764, 84679, 236743, 243874, 237243, 243767, 237243, 244814, 237243,
                    244990, 107,
                ],
            ),
        ];
        let repository = prepared(temp.path(), &cases.map(|(model, _)| model)).await;

        for (model, expected_ids) in cases {
            let ids = repository[model]
                .encode(text)
                .expect("golden text should encode");
            assert_eq!(ids, expected_ids, "token ids changed for '{model}'");
            assert_eq!(
                repository[model]
                    .decode(&ids)
                    .expect("golden token ids should decode"),
                text,
                "roundtrip changed for '{model}'"
            );
        }
    }

    #[tokio::test]
    async fn tokenizers_load_from_artifacts_and_the_cache_keeps_only_what_is_used() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let text = "Artifacts load in milliseconds.\n世界设定 🙂\n";
        let models = ["gpt-4o", "claude"];
        let compiled = prepared(temp.path(), &models).await;
        let estimates = models.map(|model| compiled[model].estimate_text(text).unwrap().value);
        let ids = models.map(|model| compiled[model].encode(text).unwrap());

        let artifact_dir = temp
            .path()
            .join("compiled")
            .join(format!("v{}", miktik::ARTIFACT_VERSION));
        let claude_artifact = artifact_dir.join("claude-claude.json.mtk");
        let stale = [
            temp.path()
                .join("compiled")
                .join("v0")
                .join("claude-claude.json.mtk"),
            artifact_dir.join("gemma-gemma.model.mtk"),
            temp.path().join("gemma.model"),
            temp.path().join("kimi.tiktoken"),
            temp.path().join(".claude.json.1.2.tmp"),
        ];
        for path in &stale {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"stale").unwrap();
        }
        std::fs::write(&claude_artifact, b"not an artifact").unwrap();

        let loaded = prepared(temp.path(), &models).await;
        let reloaded_estimates =
            models.map(|model| loaded[model].estimate_text(text).unwrap().value);
        let reloaded_ids = models.map(|model| loaded[model].encode(text).unwrap());
        let rebuilt = std::fs::read(&claude_artifact).unwrap();
        let mut kept = std::fs::read_dir(&artifact_dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        kept.sort();
        let stale_left = stale.iter().filter(|path| path.exists()).count();

        assert_eq!(reloaded_estimates, estimates);
        assert_eq!(reloaded_ids, ids);
        assert!(
            rebuilt.starts_with(b"MIKTIK"),
            "the damaged artifact is rebuilt"
        );
        assert_eq!(kept, ["claude-claude.json.mtk", "gpt-4o-o200k_base.mtk"]);
        assert_eq!(stale_left, 0);
    }

    #[tokio::test]
    async fn sources_that_cannot_download_estimate_with_the_fallback_until_they_do() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let http_clients = Arc::new(HttpClientPool::new(TEST_USER_AGENT));
        http_clients.block_requests_for_invalid_proxy();
        let repository = Arc::new(
            MiktikTokenizerRepository::new(temp.path().to_path_buf(), http_clients)
                .with_model_cache_limit(1),
        );
        let text = "A source that cannot download.\n下载不了的源。";

        let unavailable = Arc::clone(&repository)
            .prepare_model("llama3")
            .await
            .expect("an undownloadable source should not fail estimates");
        let fallback = Arc::clone(&repository)
            .prepare_model("gpt-4o")
            .await
            .unwrap()
            .estimate_text(text)
            .unwrap();
        repository.prepare_model("gpt2").await.unwrap();
        let estimate = unavailable.estimate_text(text).unwrap();
        let exact = unavailable.encode(text);
        assert!(unavailable.decode(&[1]).is_err());

        assert_eq!(estimate.value, fallback.value);
        assert!(
            estimate.fallback,
            "an estimate of the fallback tokenizer says so"
        );
        assert!(!fallback.fallback);
        assert!(
            exact.is_err(),
            "exact methods need the model's own tokenizer"
        );
    }

    #[tokio::test]
    async fn a_late_error_of_a_replaced_tokenizer_keeps_its_replacement() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let repository = repository(temp.path());
        let artifact = temp
            .path()
            .join("compiled")
            .join(format!("v{}", miktik::ARTIFACT_VERSION))
            .join("claude-claude.json.mtk");

        let replaced = acquire(&repository, "claude").await;
        repository.discard(&replaced);
        let replacement = acquire(&repository, "claude").await;
        repository.discard(&replaced);
        let current = acquire(&repository, "claude").await;
        let artifact_kept = artifact.exists();

        assert!(Arc::ptr_eq(&current, &replacement));
        assert!(artifact_kept);
    }

    #[tokio::test]
    async fn recent_models_survive_and_evicted_requests_finish_on_their_own_engine() {
        let temp = tempfile::tempdir().unwrap();
        let repository = Arc::new(repository(temp.path()).with_model_cache_limit(2));
        let first = Arc::downgrade(&acquire(&repository, "gpt2").await);
        let in_flight = Arc::clone(&repository)
            .prepare_model("claude")
            .await
            .unwrap();
        let second = Arc::downgrade(&acquire(&repository, "claude").await);
        let text = "Reopen this chat. 再见！";
        let ids = in_flight.encode(text).unwrap();
        let decoded = in_flight.decode(&ids).unwrap();
        let count = in_flight.estimate_text(text).unwrap();
        assert!(Arc::ptr_eq(
            &first.upgrade().unwrap(),
            &acquire(&repository, "gpt2").await
        ));
        let third = Arc::downgrade(&acquire(&repository, "gpt-4o").await);
        assert!(first.upgrade().is_some());
        assert_eq!(in_flight.estimate_text(text).unwrap(), count);
        assert_eq!(in_flight.decode(&ids).unwrap(), decoded);
        drop(in_flight);
        assert!(second.upgrade().is_none());
        let reloaded = Arc::clone(&repository)
            .prepare_model("claude")
            .await
            .unwrap();
        assert_eq!(reloaded.encode(text).unwrap(), ids);
        assert_eq!(reloaded.decode(&ids).unwrap(), decoded);
        assert_eq!(reloaded.estimate_text(text).unwrap(), count);
        assert!(first.upgrade().is_none());
        assert!(third.upgrade().is_some());
    }

    #[tokio::test]
    async fn trimming_releases_idle_engines_and_reuses_a_busy_one_until_it_finishes() {
        let temp = tempfile::tempdir().unwrap();
        let repository = Arc::new(repository(temp.path()).with_model_cache_limit(2));
        let idle = Arc::downgrade(&acquire(&repository, "gpt2").await);
        let active = Arc::downgrade(&acquire(&repository, "gpt-4o").await);
        repository.trim_model_cache(1);
        assert!(idle.upgrade().is_none());
        let request = Arc::clone(&repository)
            .prepare_model("gpt-4o")
            .await
            .unwrap();
        let expected = request.estimate_text("继续聊天").unwrap();
        repository.trim_model_cache(0);
        assert!(Arc::ptr_eq(
            &active.upgrade().unwrap(),
            &acquire(&repository, "gpt-4o").await
        ));
        assert_eq!(request.estimate_text("继续聊天").unwrap(), expected);
        drop(request);
        assert!(active.upgrade().is_none());
        let reloaded = Arc::clone(&repository)
            .prepare_model("gpt-4o")
            .await
            .unwrap();
        assert_eq!(reloaded.estimate_text("继续聊天").unwrap(), expected);
        let warm = Arc::downgrade(&acquire(&repository, "gpt-4o").await);
        drop(reloaded);
        assert!(warm.upgrade().is_some());
    }

    #[tokio::test]
    async fn a_cold_request_queued_before_a_trim_cannot_refill_the_cache() {
        let temp = tempfile::tempdir().unwrap();
        let repository = Arc::new(repository(temp.path()).with_model_cache_limit(2));
        Arc::clone(&repository).prepare_model("gpt2").await.unwrap();
        let warm = Arc::downgrade(&acquire(&repository, "gpt2").await);

        let model = MiktikTokenizerRepository::resolve("claude");
        let guard = repository.preparing[model.id()].lock().await;
        let mut queued = Arc::clone(&repository).prepare_model("claude");
        assert!(
            poll_fn(|cx| Poll::Ready(queued.as_mut().poll(cx)))
                .await
                .is_pending()
        );
        repository.trim_model_cache(1);
        drop(guard);

        let request = queued.await.unwrap();
        let ids = request.encode("切到后台").unwrap();
        let shared = Arc::downgrade(&acquire(&repository, "claude").await);
        assert!(shared.upgrade().is_some());
        assert_eq!(request.decode(&ids).unwrap(), "切到后台");
        drop(request);
        assert!(shared.upgrade().is_none());
        assert!(warm.upgrade().is_some());

        let fresh = acquire(&repository, "claude").await;
        assert_eq!(fresh.encode("切到后台").unwrap(), ids);
        let retained = Arc::downgrade(&fresh);
        drop(fresh);
        assert!(retained.upgrade().is_some());
    }

    #[tokio::test]
    async fn openai_0301_keeps_legacy_message_count_rules() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let repository = prepared(temp.path(), &["gpt-3.5-turbo-0301", "gpt-4"]).await;
        let messages = [json!({"role": "user", "name": "Alice", "content": "hello"})];

        let legacy = repository["gpt-3.5-turbo-0301"]
            .estimate_messages(&[&messages])
            .unwrap()
            .value[0];
        let modern = repository["gpt-4"]
            .estimate_messages(&[&messages])
            .unwrap()
            .value[0];

        assert_eq!(legacy, modern + 8);
    }

    #[tokio::test]
    async fn prefix_estimates_equal_the_estimate_of_each_prefix() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let models = [
            "gpt-4o",
            "gpt-3.5-turbo-0301",
            "claude",
            "deepseek",
            "gemma",
        ];
        let repository = prepared(temp.path(), &models).await;
        let fragments = [
            "",
            "a",
            "bc",
            "  ",
            "\n",
            " \n ",
            "punctuation!?",
            "世界",
            "设定。",
            "\u{1f642}",
            "e\u{301}",
            "<|not-a-special-token|>",
        ];

        for model in models {
            for base_index in 0..fragments.len() {
                let base = fragments[..base_index].concat();
                let suffixes = (0..32)
                    .map(|index| fragments[(base_index + index) % fragments.len()].to_string())
                    .collect::<Vec<_>>();

                let mut content = base.clone();
                let expected = suffixes
                    .iter()
                    .map(|suffix| {
                        content.push_str(suffix);
                        if content.is_empty() {
                            return 0;
                        }
                        repository[model]
                            .estimate_messages(&[&[json!({ "content": content })]])
                            .unwrap()
                            .value[0]
                    })
                    .collect::<Vec<_>>();
                let actual = repository[model]
                    .estimate_text_prefixes(&base, &suffixes, None)
                    .unwrap()
                    .value;
                assert_eq!(actual, expected, "prefix estimates changed for {model}");

                let stop_at = expected[20];
                let stop_index = expected.iter().position(|&count| count >= stop_at).unwrap();
                let mut stopped = expected.clone();
                stopped[stop_index..].fill(expected[stop_index]);
                assert_eq!(
                    repository[model]
                        .estimate_text_prefixes(&base, &suffixes, Some(stop_at))
                        .unwrap()
                        .value,
                    stopped,
                    "prefix estimates did not stop for {model}"
                );
            }
        }
    }
}
