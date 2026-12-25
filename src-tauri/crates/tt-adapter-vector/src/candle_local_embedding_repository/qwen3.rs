//! Qwen3 embedding uses one complete sequence. Each layer can release its keys
//! and values immediately because there is no subsequent decoding step.

use candle_core::{DType, Module, Result, Tensor, bail};
use candle_nn::{Embedding, Linear, RmsNorm, VarBuilder, embedding, linear_b, rms_norm};
use candle_transformers::models::qwen3::Config;

use super::MAX_TOKENS;
use super::layers::{GatedMlp, Rope, Span, attend};

struct Layer {
    input_norm: RmsNorm,
    q_proj: Linear,
    k_proj: Linear,
    v_proj: Linear,
    q_norm: RmsNorm,
    k_norm: RmsNorm,
    o_proj: Linear,
    post_norm: RmsNorm,
    mlp: GatedMlp,
}

impl Layer {
    fn new(cfg: &Config, vb: VarBuilder) -> Result<Self> {
        let hidden = cfg.hidden_size;
        let query = cfg.num_attention_heads * cfg.head_dim;
        let kv = cfg.num_key_value_heads * cfg.head_dim;
        let attn = vb.pp("self_attn");
        let projection =
            |name, input, output| linear_b(input, output, cfg.attention_bias, attn.pp(name));
        Ok(Self {
            input_norm: rms_norm(hidden, cfg.rms_norm_eps, vb.pp("input_layernorm"))?,
            q_proj: projection("q_proj", hidden, query)?,
            k_proj: projection("k_proj", hidden, kv)?,
            v_proj: projection("v_proj", hidden, kv)?,
            q_norm: rms_norm(cfg.head_dim, cfg.rms_norm_eps, attn.pp("q_norm"))?,
            k_norm: rms_norm(cfg.head_dim, cfg.rms_norm_eps, attn.pp("k_norm"))?,
            o_proj: projection("o_proj", query, hidden)?,
            post_norm: rms_norm(hidden, cfg.rms_norm_eps, vb.pp("post_attention_layernorm"))?,
            mlp: GatedMlp::new(hidden, cfg.intermediate_size, cfg.hidden_act, vb.pp("mlp"))?,
        })
    }

    fn attention(&self, x: &Tensor, rope: &Rope, head_dim: usize) -> Result<Tensor> {
        let (batch, len, _) = x.dims3()?;
        let project =
            |projection: &Linear| x.apply(projection)?.reshape((batch, len, (), head_dim));
        // Match Candle's CPU path: normalize and rotate at model precision, then
        // accumulate attention in F32. Keep the sequence-major layout throughout.
        let rotate = |projection, norm: &RmsNorm| {
            rope.apply(&project(projection)?.apply(norm)?)?
                .to_dtype(DType::F32)
        };
        let q = rotate(&self.q_proj, &self.q_norm)?;
        let k = rotate(&self.k_proj, &self.k_norm)?;
        let v = project(&self.v_proj)?.to_dtype(DType::F32)?;
        let scale = 1.0 / (head_dim as f32).sqrt();
        attend(&q, &k, &v, scale, Span::Causal)?
            .to_dtype(x.dtype())?
            .apply(&self.o_proj)
    }
}

pub(super) struct Qwen3Text {
    tokens: Embedding,
    layers: Vec<Layer>,
    rope: Rope,
    head_dim: usize,
    norm: RmsNorm,
}

impl Qwen3Text {
    pub(super) fn new(cfg: &Config, vb: VarBuilder) -> Result<Self> {
        if cfg.use_sliding_window {
            bail!("Qwen3 embeddings require full causal attention");
        }
        let positions = cfg.max_position_embeddings.min(MAX_TOKENS);
        Ok(Self {
            tokens: embedding(cfg.vocab_size, cfg.hidden_size, vb.pp("embed_tokens"))?,
            layers: (0..cfg.num_hidden_layers)
                .map(|i| Layer::new(cfg, vb.pp(format!("layers.{i}"))))
                .collect::<Result<_>>()?,
            rope: Rope::with_table(
                cfg.rope_theta,
                cfg.head_dim,
                vb.device(),
                positions,
                vb.dtype(),
            )?,
            head_dim: cfg.head_dim,
            norm: rms_norm(cfg.hidden_size, cfg.rms_norm_eps, vb.pp("norm"))?,
        })
    }

    pub(super) fn forward(&self, input: &Tensor) -> Result<Tensor> {
        let mut x = self.tokens.forward(input)?;
        for layer in &self.layers {
            let attention =
                layer.attention(&x.apply(&layer.input_norm)?, &self.rope, self.head_dim)?;
            x = (x + attention)?;
            let feed_forward = x.apply(&layer.post_norm)?.apply(&layer.mlp)?;
            x = (x + feed_forward)?;
        }
        x.apply(&self.norm)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use candle_core::Device;
    use candle_nn::{Activation, VarMap};
    use candle_transformers::models::qwen3::Model;

    #[test]
    fn independent_sequences_match_candle_with_grouped_query_attention() -> Result<()> {
        let cfg = Config {
            vocab_size: 19,
            hidden_size: 16,
            intermediate_size: 32,
            num_hidden_layers: 3,
            num_attention_heads: 4,
            head_dim: 8,
            num_key_value_heads: 2,
            attention_bias: false,
            max_position_embeddings: 256,
            sliding_window: None,
            max_window_layers: 0,
            tie_word_embeddings: false,
            rope_theta: 1_000_000.0,
            rms_norm_eps: 1e-6,
            use_sliding_window: false,
            hidden_act: Activation::Silu,
        };
        // Build one tiny nontrivial checkpoint for both implementations, with
        // distinct projections and no network or preexisting model cache.
        let device = &Device::Cpu;
        let vars = VarMap::new();
        Model::new(&cfg, VarBuilder::from_varmap(&vars, DType::F32, device))?;
        let mut weights = std::collections::HashMap::new();
        for (name, weight) in vars.data().lock().unwrap().iter() {
            let seed = name.bytes().map(usize::from).sum::<usize>();
            let values = (0..weight.elem_count())
                .map(|i| {
                    if weight.rank() == 1 {
                        1.0
                    } else {
                        ((i * 17 + seed) % 53) as f32 / 100.0 - 0.26
                    }
                })
                .collect::<Vec<f32>>();
            weights.insert(
                name.clone(),
                Tensor::from_vec(values, weight.shape(), device)?.to_dtype(DType::F16)?,
            );
        }
        let vb = VarBuilder::from_tensors(weights, DType::F16, device);
        let model = Qwen3Text::new(&cfg, vb.pp("model"))?;
        let reference = Model::new(&cfg, vb)?;
        for len in [1, 17, 129, 3] {
            let ids = (0..len)
                .map(|i| (i % cfg.vocab_size) as u32)
                .collect::<Vec<_>>();
            let input = Tensor::from_vec(ids, (1, len), device)?;
            let expected = reference.clone().forward(&input, 0)?;
            let actual = model.forward(&input)?;
            let delta = (actual - expected)?
                .abs()?
                .max_all()?
                .to_dtype(DType::F32)?
                .to_scalar::<f32>()?;
            assert_eq!(delta, 0., "different Qwen3 embedding for {len} tokens");
        }
        Ok(())
    }
}
