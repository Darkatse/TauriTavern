use std::collections::HashMap;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use tt_contracts::vector::LocalModelDownloadEvent;
use tt_domain::errors::DomainError;
use tt_domain::models::siliconflow::SiliconFlowEndpoint;
use tt_domain::models::vertex_ai::VertexAiConnection;
use tt_domain::models::workers_ai::WorkersAiAccount;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum LocalEmbeddingModel {
    #[default]
    Qwen3Embedding06B,
    HarrierOss270M,
    BekkoA8M,
}

impl LocalEmbeddingModel {
    pub const SUPPORTED: [Self; 3] = [
        Self::Qwen3Embedding06B,
        Self::HarrierOss270M,
        Self::BekkoA8M,
    ];

    pub const fn id(self) -> &'static str {
        match self {
            Self::Qwen3Embedding06B => "Qwen/Qwen3-Embedding-0.6B",
            Self::HarrierOss270M => "microsoft/harrier-oss-v1-270m",
            Self::BekkoA8M => "hotchpotch/bekko-embedding-v1-a8m",
        }
    }

    pub const fn profile(self) -> &'static str {
        match self {
            Self::Qwen3Embedding06B => "Qwen/Qwen3-Embedding-0.6B|f16-v1|max=8192|query-prompt-v1",
            Self::HarrierOss270M => {
                "microsoft/harrier-oss-v1-270m|bf16-v1|max=8192|query-prompt-v1"
            }
            Self::BekkoA8M => "hotchpotch/bekko-embedding-v1-a8m|f32-v1|max=8192",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        Self::SUPPORTED
            .into_iter()
            .find(|model| model.id() == value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VectorScope {
    pub collection_id: String,
    pub source: String,
    pub profile: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VectorMetadata {
    pub hash: i64,
    pub text: String,
    pub index: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VectorRecord {
    pub metadata: VectorMetadata,
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VectorMatch {
    pub metadata: VectorMetadata,
    pub score: f32,
}

#[async_trait]
pub trait VectorRepository: Send + Sync {
    async fn list_hashes(&self, scope: &VectorScope) -> Result<Vec<i64>, DomainError>;

    async fn upsert(
        &self,
        scope: &VectorScope,
        records: Vec<VectorRecord>,
    ) -> Result<(), DomainError>;

    async fn delete_hashes(&self, scope: &VectorScope, hashes: &[i64]) -> Result<(), DomainError>;

    async fn query(
        &self,
        scope: &VectorScope,
        embedding: Vec<f32>,
        limit: usize,
    ) -> Result<Vec<VectorMatch>, DomainError>;

    async fn purge_collection(&self, collection_id: &str) -> Result<(), DomainError>;

    async fn purge_all(&self) -> Result<(), DomainError>;
}

pub struct RemoteEmbeddingRequest {
    pub protocol: RemoteEmbeddingProtocol,
    pub texts: Vec<String>,
    pub is_query: bool,
}

pub struct RemoteEmbeddingBatch {
    pub embeddings: Vec<Vec<f32>>,
    pub reported_model: Option<String>,
}

pub struct LocalEmbeddingRequest {
    pub model: LocalEmbeddingModel,
    pub texts: Vec<String>,
    pub is_query: bool,
}

#[derive(Clone)]
pub enum RemoteEmbeddingProtocol {
    OpenAi {
        provider: String,
        base_url: String,
        api_key: String,
        model: String,
        omit_model: bool,
        headers: HashMap<String, String>,
    },
    Cohere {
        api_key: String,
        model: String,
    },
    Nomic {
        api_key: String,
    },
    Extras {
        base_url: String,
        api_key: Option<String>,
    },
    GoogleAiStudio {
        api_key: String,
        model: String,
    },
    VertexAi {
        model: String,
        connection: VertexAiConnection,
    },
    Ollama {
        base_url: String,
        model: String,
        keep: bool,
    },
    LlamaCpp {
        base_url: String,
        api_key: Option<String>,
    },
    Vllm {
        base_url: String,
        api_key: Option<String>,
        model: String,
    },
    KoboldCpp {
        base_url: String,
        api_key: Option<String>,
    },
}

pub enum RemoteEmbeddingCatalog {
    OpenRouter,
    NanoGpt {
        api_key: String,
    },
    Chutes {
        api_key: String,
    },
    SiliconFlow {
        api_key: String,
        endpoint: SiliconFlowEndpoint,
    },
    WorkersAi {
        api_key: String,
        account: WorkersAiAccount,
    },
}

#[async_trait]
pub trait RemoteEmbeddingRepository: Send + Sync {
    async fn embed(
        &self,
        request: RemoteEmbeddingRequest,
    ) -> Result<RemoteEmbeddingBatch, DomainError>;

    /// Entries keep the shape SillyTavern's embedding model routes return.
    async fn list_models(&self, catalog: RemoteEmbeddingCatalog)
    -> Result<Vec<Value>, DomainError>;
}

#[async_trait]
pub trait LocalEmbeddingRepository: Send + Sync {
    async fn embed(&self, request: LocalEmbeddingRequest) -> Result<Vec<Vec<f32>>, DomainError>;
}

pub trait LocalModelDownloadEventPublisher: Send + Sync {
    fn publish_local_model_download(&self, event: LocalModelDownloadEvent);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_embedding_ids_round_trip_and_profiles_are_distinct() {
        let profiles = LocalEmbeddingModel::SUPPORTED.map(|model| {
            assert_eq!(LocalEmbeddingModel::from_id(model.id()), Some(model));
            model.profile()
        });

        for (index, profile) in profiles.iter().enumerate() {
            assert!(!profiles[..index].contains(profile));
        }
        assert!(LocalEmbeddingModel::from_id("unknown").is_none());
    }
}
