//! Long inputs must not materialize a sequence-length-squared attention matrix.

use std::sync::Arc;

use candle_core::{D, DType, IndexOp, Module, Result, Tensor, bail};
use candle_nn::{Activation, Embedding, LayerNorm, Linear, VarBuilder, linear_no_bias};
use serde::Deserialize;

use super::layers::{Rope, Span, attend, token_embedding};

#[derive(Deserialize)]
pub(super) struct Config {
    vocab_size: usize,
    hidden_size: usize,
    intermediate_size: usize,
    num_hidden_layers: usize,
    num_attention_heads: usize,
    hidden_activation: Activation,
    norm_eps: f64,
    global_attn_every_n_layers: usize,
    global_rope_theta: f64,
    local_rope_theta: f64,
    local_attention: usize,
    attention_bias: bool,
    mlp_bias: bool,
    norm_bias: bool,
}

fn layer_norm(cfg: &Config, vb: VarBuilder) -> Result<LayerNorm> {
    Ok(LayerNorm::new_no_bias(
        vb.get(cfg.hidden_size, "weight")?,
        cfg.norm_eps,
    ))
}

struct Attention {
    wqkv: Linear,
    wo: Linear,
    rope: Arc<Rope>,
    heads: usize,
    head_dim: usize,
    span: Span,
}

impl Module for Attention {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        let (batch, len, _) = x.dims3()?;
        let qkv = x.apply(&self.wqkv)?.to_dtype(DType::F32)?;
        let qkv = qkv.reshape((batch, len, 3, self.heads, self.head_dim))?;
        let q = self.rope.apply(&qkv.i((.., .., 0))?)?;
        let k = self.rope.apply(&qkv.i((.., .., 1))?)?;
        let v = qkv.i((.., .., 2))?;
        let scale = 1.0 / (self.head_dim as f32).sqrt();
        attend(&q, &k, &v, scale, self.span)?
            .to_dtype(x.dtype())?
            .apply(&self.wo)
    }
}

struct Mlp {
    wi: Linear,
    wo: Linear,
    act: Activation,
}

impl Module for Mlp {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        let halves = x.apply(&self.wi)?.chunk(2, D::Minus1)?;
        (halves[0].apply(&self.act)? * &halves[1])?.apply(&self.wo)
    }
}

struct Layer {
    attn_norm: Option<LayerNorm>,
    attention: Attention,
    mlp_norm: LayerNorm,
    mlp: Mlp,
}

impl Layer {
    fn new(
        cfg: &Config,
        index: usize,
        global_rope: &Arc<Rope>,
        local_rope: &Arc<Rope>,
        vb: VarBuilder,
    ) -> Result<Self> {
        let hidden = cfg.hidden_size;
        let global = index.is_multiple_of(cfg.global_attn_every_n_layers);
        Ok(Self {
            attn_norm: (index > 0)
                .then(|| layer_norm(cfg, vb.pp("attn_norm")))
                .transpose()?,
            attention: Attention {
                wqkv: linear_no_bias(hidden, 3 * hidden, vb.pp("attn.Wqkv"))?,
                wo: linear_no_bias(hidden, hidden, vb.pp("attn.Wo"))?,
                rope: Arc::clone(if global { global_rope } else { local_rope }),
                heads: cfg.num_attention_heads,
                head_dim: hidden / cfg.num_attention_heads,
                span: if global {
                    Span::Full
                } else {
                    Span::Window(cfg.local_attention / 2)
                },
            },
            mlp_norm: layer_norm(cfg, vb.pp("mlp_norm"))?,
            mlp: Mlp {
                wi: linear_no_bias(hidden, 2 * cfg.intermediate_size, vb.pp("mlp.Wi"))?,
                wo: linear_no_bias(cfg.intermediate_size, hidden, vb.pp("mlp.Wo"))?,
                act: cfg.hidden_activation,
            },
        })
    }
}

impl Module for Layer {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        let normed = match &self.attn_norm {
            Some(norm) => x.apply(norm)?,
            None => x.clone(),
        };
        let x = (x + normed.apply(&self.attention)?)?;
        let fed = x.apply(&self.mlp_norm)?.apply(&self.mlp)?;
        x + fed
    }
}

pub(super) struct ModernBert {
    tok_embeddings: Embedding,
    embeddings_norm: LayerNorm,
    layers: Vec<Layer>,
    final_norm: LayerNorm,
    dtype: DType,
}

impl ModernBert {
    pub(super) fn new(cfg: &Config, vb: VarBuilder) -> Result<Self> {
        if cfg.attention_bias || cfg.mlp_bias || cfg.norm_bias {
            bail!("only ModernBERT without biases is implemented");
        }
        let head_dim = cfg.hidden_size / cfg.num_attention_heads;
        let global_rope = Arc::new(Rope::new(cfg.global_rope_theta, head_dim, vb.device())?);
        let local_rope = Arc::new(Rope::new(cfg.local_rope_theta, head_dim, vb.device())?);
        let layers = (0..cfg.num_hidden_layers)
            .map(|i| {
                Layer::new(
                    cfg,
                    i,
                    &global_rope,
                    &local_rope,
                    vb.pp(format!("layers.{i}")),
                )
            })
            .collect::<Result<_>>()?;
        Ok(Self {
            tok_embeddings: token_embedding(
                cfg.vocab_size,
                cfg.hidden_size,
                vb.pp("embeddings.tok_embeddings"),
            )?,
            embeddings_norm: layer_norm(cfg, vb.pp("embeddings.norm"))?,
            layers,
            final_norm: layer_norm(cfg, vb.pp("final_norm"))?,
            dtype: vb.dtype(),
        })
    }

    pub(super) fn forward(&self, input: &Tensor) -> Result<Tensor> {
        let mut x = self
            .tok_embeddings
            .forward(input)?
            .to_dtype(self.dtype)?
            .apply(&self.embeddings_norm)?;
        for layer in &self.layers {
            x = x.apply(layer)?;
        }
        x.apply(&self.final_norm)
    }
}
