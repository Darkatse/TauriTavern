use std::path::Path;

use candle_core::{DType, Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use tokenizers::{Tokenizer, TruncationParams};

use super::gemma3::Gemma3Text;
use super::model_spec::{Architecture, ModelSpec, Pooling};
use super::modernbert::ModernBert;
use super::qwen3::Qwen3Text;
use super::{EmbeddingResult, MAX_TOKENS};

enum Backbone {
    Qwen3(Qwen3Text),
    Gemma3(Gemma3Text),
    ModernBert(ModernBert),
}

pub(super) struct Embedder {
    backbone: Backbone,
    tokenizer: Tokenizer,
    pooling: Pooling,
    query_prefix: &'static str,
}

impl Embedder {
    pub(super) fn load(
        spec: &ModelSpec,
        config: &Path,
        tokenizer: &Path,
        weights: &Path,
    ) -> EmbeddingResult<Self> {
        let config = std::fs::read(config)?;
        // SAFETY: the cache never modifies the published weights while they are mapped.
        let weights =
            unsafe { VarBuilder::from_mmaped_safetensors(&[weights], spec.dtype, &Device::Cpu)? };
        let backbone = match spec.architecture {
            Architecture::Qwen3 => {
                Backbone::Qwen3(Qwen3Text::new(&serde_json::from_slice(&config)?, weights)?)
            }
            Architecture::Gemma3 => {
                Backbone::Gemma3(Gemma3Text::new(&serde_json::from_slice(&config)?, weights)?)
            }
            Architecture::ModernBert => {
                Backbone::ModernBert(ModernBert::new(&serde_json::from_slice(&config)?, weights)?)
            }
        };
        let mut tokenizer = Tokenizer::from_file(tokenizer)?;
        tokenizer.with_truncation(Some(TruncationParams {
            max_length: MAX_TOKENS,
            ..Default::default()
        }))?;
        Ok(Self {
            backbone,
            tokenizer,
            pooling: spec.pooling,
            query_prefix: spec.query_prefix,
        })
    }

    pub(super) fn embed(&self, text: &str, is_query: bool) -> EmbeddingResult<Vec<f32>> {
        // Inference consumes only IDs. No offset mapping back to the text is needed.
        let encoding = if is_query {
            self.tokenizer
                .encode_fast(format!("{}{text}", self.query_prefix), true)?
        } else {
            self.tokenizer.encode_fast(text, true)?
        };
        let ids = encoding.get_ids();
        let Some(last) = ids.len().checked_sub(1) else {
            return Err("the tokenizer produced no tokens".into());
        };
        let input = Tensor::new(ids, &Device::Cpu)?.unsqueeze(0)?;
        // Release the encoding and overflow segments before allocating inference buffers.
        drop(encoding);
        let hidden = match &self.backbone {
            Backbone::Qwen3(model) => model.forward(&input)?,
            Backbone::Gemma3(model) => model.forward(&input)?,
            Backbone::ModernBert(model) => model.forward(&input)?,
        }
        .squeeze(0)?;
        let pooled = match self.pooling {
            Pooling::LastToken => hidden.i(last)?,
            Pooling::Mean => hidden.to_dtype(DType::F32)?.mean(0)?,
        };
        Ok(pooled.to_dtype(DType::F32)?.to_vec1()?)
    }
}
