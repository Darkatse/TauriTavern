use std::sync::Arc;

use candle_core::{D, DType, Module, Result, Tensor, bail};
use candle_nn::{Activation, Embedding, Linear, VarBuilder, linear_no_bias};
use serde::Deserialize;

use super::layers::{Rope, Span, attend, token_embedding};

#[derive(Deserialize)]
pub(super) struct Config {
    vocab_size: usize,
    hidden_size: usize,
    intermediate_size: usize,
    num_hidden_layers: usize,
    num_attention_heads: usize,
    num_key_value_heads: usize,
    head_dim: usize,
    hidden_activation: Activation,
    rms_norm_eps: f64,
    rope_theta: f64,
    query_pre_attn_scalar: f64,
    attention_bias: bool,
    attn_logit_softcapping: Option<f64>,
    use_bidirectional_attention: bool,
    layer_types: Vec<String>,
}

struct RmsNorm {
    scale: Tensor,
    eps: f64,
}

impl RmsNorm {
    fn new(dim: usize, eps: f64, vb: VarBuilder) -> Result<Self> {
        let scale = (vb.get(dim, "weight")?.to_dtype(DType::F32)? + 1.0)?;
        Ok(Self { scale, eps })
    }
}

impl Module for RmsNorm {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        let dtype = x.dtype();
        let x = x.to_dtype(DType::F32)?;
        let rms = (x.sqr()?.mean_keepdim(D::Minus1)? + self.eps)?.sqrt()?;
        x.broadcast_div(&rms)?
            .broadcast_mul(&self.scale)?
            .to_dtype(dtype)
    }
}

struct Attention {
    q_proj: Linear,
    k_proj: Linear,
    v_proj: Linear,
    o_proj: Linear,
    q_norm: RmsNorm,
    k_norm: RmsNorm,
    rope: Arc<Rope>,
    heads: usize,
    kv_heads: usize,
    head_dim: usize,
    scale: f32,
}

impl Attention {
    fn new(cfg: &Config, rope: Arc<Rope>, vb: VarBuilder) -> Result<Self> {
        let (hidden, head_dim) = (cfg.hidden_size, cfg.head_dim);
        let (heads, kv_heads) = (cfg.num_attention_heads, cfg.num_key_value_heads);
        Ok(Self {
            q_proj: linear_no_bias(hidden, heads * head_dim, vb.pp("q_proj"))?,
            k_proj: linear_no_bias(hidden, kv_heads * head_dim, vb.pp("k_proj"))?,
            v_proj: linear_no_bias(hidden, kv_heads * head_dim, vb.pp("v_proj"))?,
            o_proj: linear_no_bias(heads * head_dim, hidden, vb.pp("o_proj"))?,
            q_norm: RmsNorm::new(head_dim, cfg.rms_norm_eps, vb.pp("q_norm"))?,
            k_norm: RmsNorm::new(head_dim, cfg.rms_norm_eps, vb.pp("k_norm"))?,
            rope,
            heads,
            kv_heads,
            head_dim,
            scale: (1.0 / cfg.query_pre_attn_scalar.sqrt()) as f32,
        })
    }
}

impl Module for Attention {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        let (batch, len, _) = x.dims3()?;
        let project = |proj: &Linear, heads: usize| -> Result<Tensor> {
            x.apply(proj)?.reshape((batch, len, heads, self.head_dim))
        };
        let q = project(&self.q_proj, self.heads)?.apply(&self.q_norm)?;
        let k = project(&self.k_proj, self.kv_heads)?.apply(&self.k_norm)?;
        let v = project(&self.v_proj, self.kv_heads)?;
        let q = self.rope.apply(&q.to_dtype(DType::F32)?)?;
        let k = self.rope.apply(&k.to_dtype(DType::F32)?)?;
        let v = v.to_dtype(DType::F32)?;
        attend(&q, &k, &v, self.scale, Span::Causal)?
            .to_dtype(x.dtype())?
            .apply(&self.o_proj)
    }
}

struct Mlp {
    gate_proj: Linear,
    up_proj: Linear,
    down_proj: Linear,
    act: Activation,
}

impl Mlp {
    fn new(cfg: &Config, vb: VarBuilder) -> Result<Self> {
        let (hidden, intermediate) = (cfg.hidden_size, cfg.intermediate_size);
        Ok(Self {
            gate_proj: linear_no_bias(hidden, intermediate, vb.pp("gate_proj"))?,
            up_proj: linear_no_bias(hidden, intermediate, vb.pp("up_proj"))?,
            down_proj: linear_no_bias(intermediate, hidden, vb.pp("down_proj"))?,
            act: cfg.hidden_activation,
        })
    }
}

impl Module for Mlp {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        (x.apply(&self.gate_proj)?.apply(&self.act)? * x.apply(&self.up_proj)?)?
            .apply(&self.down_proj)
    }
}

struct Layer {
    input_layernorm: RmsNorm,
    attention: Attention,
    post_attention_layernorm: RmsNorm,
    pre_feedforward_layernorm: RmsNorm,
    mlp: Mlp,
    post_feedforward_layernorm: RmsNorm,
}

impl Layer {
    fn new(cfg: &Config, rope: Arc<Rope>, vb: VarBuilder) -> Result<Self> {
        let norm = |name| RmsNorm::new(cfg.hidden_size, cfg.rms_norm_eps, vb.pp(name));
        Ok(Self {
            input_layernorm: norm("input_layernorm")?,
            attention: Attention::new(cfg, rope, vb.pp("self_attn"))?,
            post_attention_layernorm: norm("post_attention_layernorm")?,
            pre_feedforward_layernorm: norm("pre_feedforward_layernorm")?,
            mlp: Mlp::new(cfg, vb.pp("mlp"))?,
            post_feedforward_layernorm: norm("post_feedforward_layernorm")?,
        })
    }
}

impl Module for Layer {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        let attended = x
            .apply(&self.input_layernorm)?
            .apply(&self.attention)?
            .apply(&self.post_attention_layernorm)?;
        let x = (x + attended)?;
        let fed = x
            .apply(&self.pre_feedforward_layernorm)?
            .apply(&self.mlp)?
            .apply(&self.post_feedforward_layernorm)?;
        x + fed
    }
}

pub(super) struct Gemma3Text {
    embed_tokens: Embedding,
    embed_scale: f64,
    layers: Vec<Layer>,
    norm: RmsNorm,
    dtype: DType,
}

impl Gemma3Text {
    pub(super) fn new(cfg: &Config, vb: VarBuilder) -> Result<Self> {
        if cfg.attention_bias
            || cfg.attn_logit_softcapping.is_some()
            || cfg.use_bidirectional_attention
            || cfg
                .layer_types
                .iter()
                .any(|layer| layer != "full_attention")
        {
            bail!("only causal full attention without biases or softcapping is implemented");
        }
        let rope = Arc::new(Rope::new(cfg.rope_theta, cfg.head_dim, vb.device())?);
        let layers = (0..cfg.num_hidden_layers)
            .map(|i| Layer::new(cfg, rope.clone(), vb.pp(format!("layers.{i}"))))
            .collect::<Result<_>>()?;
        Ok(Self {
            embed_tokens: token_embedding(cfg.vocab_size, cfg.hidden_size, vb.pp("embed_tokens"))?,
            embed_scale: (cfg.hidden_size as f64).sqrt(),
            layers,
            norm: RmsNorm::new(cfg.hidden_size, cfg.rms_norm_eps, vb.pp("norm"))?,
            dtype: vb.dtype(),
        })
    }

    pub(super) fn forward(&self, input: &Tensor) -> Result<Tensor> {
        let embedded = self.embed_tokens.forward(input)?.to_dtype(self.dtype)?;
        let mut x = (embedded * self.embed_scale)?;
        for layer in &self.layers {
            x = x.apply(layer)?;
        }
        x.apply(&self.norm)
    }
}
