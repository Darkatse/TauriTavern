use candle_core::{DType, Device, Module, Result, Tensor};
use candle_nn::attention::{AttnMask, flash_attn, flash_attn_varlen_cpu};
use candle_nn::rotary_emb::rope_thd;
use candle_nn::{Activation, Embedding, Linear, VarBuilder, linear_no_bias};

use super::MAX_TOKENS;

pub(super) fn token_embedding(
    vocab_size: usize,
    hidden_size: usize,
    vb: VarBuilder,
) -> Result<Embedding> {
    candle_nn::embedding(vocab_size, hidden_size, vb.set_dtype(DType::BF16))
}

pub(super) struct Rope {
    cos: Tensor,
    sin: Tensor,
}

impl Rope {
    pub(super) fn new(theta: f64, head_dim: usize, device: &Device) -> Result<Self> {
        Self::with_table(theta, head_dim, device, MAX_TOKENS, DType::F32)
    }

    pub(super) fn with_table(
        theta: f64,
        head_dim: usize,
        device: &Device,
        positions: usize,
        dtype: DType,
    ) -> Result<Self> {
        let inv_freq: Vec<f32> = (0..head_dim)
            .step_by(2)
            .map(|i| 1.0 / theta.powf(i as f64 / head_dim as f64) as f32)
            .collect();
        let inv_freq = Tensor::from_vec(inv_freq, (1, head_dim / 2), device)?;
        let positions = Tensor::arange(0, positions as u32, device)?
            .to_dtype(DType::F32)?
            .reshape((positions, 1))?;
        let freqs = positions.matmul(&inv_freq)?;
        Ok(Self {
            cos: freqs.cos()?.to_dtype(dtype)?,
            sin: freqs.sin()?.to_dtype(dtype)?,
        })
    }

    pub(super) fn apply(&self, x: &Tensor) -> Result<Tensor> {
        rope_thd(&x.contiguous()?, &self.cos, &self.sin)
    }
}

pub(super) struct GatedMlp {
    gate_proj: Linear,
    up_proj: Linear,
    down_proj: Linear,
    act: Activation,
}

impl GatedMlp {
    pub(super) fn new(
        hidden: usize,
        intermediate: usize,
        act: Activation,
        vb: VarBuilder,
    ) -> Result<Self> {
        Ok(Self {
            gate_proj: linear_no_bias(hidden, intermediate, vb.pp("gate_proj"))?,
            up_proj: linear_no_bias(hidden, intermediate, vb.pp("up_proj"))?,
            down_proj: linear_no_bias(intermediate, hidden, vb.pp("down_proj"))?,
            act,
        })
    }
}

impl Module for GatedMlp {
    fn forward(&self, x: &Tensor) -> Result<Tensor> {
        (x.apply(&self.gate_proj)?.apply(&self.act)? * x.apply(&self.up_proj)?)?
            .apply(&self.down_proj)
    }
}

#[derive(Clone, Copy)]
pub(super) enum Span {
    Causal,
    Full,
    /// Inclusive radius on each side, not the total window width.
    Window(usize),
}

/// Inputs are F32 in (batch, seq, heads, head_dim) order; K and V may have fewer heads than Q.
pub(super) fn attend(q: &Tensor, k: &Tensor, v: &Tensor, scale: f32, span: Span) -> Result<Tensor> {
    let (batch, len, heads, head_dim) = q.dims4()?;
    let (q, k, v) = (q.contiguous()?, k.contiguous()?, v.contiguous()?);
    let flash = |mask| -> Result<Tensor> {
        // Unlike the window kernel, flash_attn returns heads before sequence positions.
        flash_attn::<f32>(&q, &k, &v, scale, mask, None, None)?.transpose(1, 2)
    };
    let context = match span {
        Span::Causal => flash(AttnMask::causal())?,
        Span::Full => flash(AttnMask::None)?,
        Span::Window(window) => {
            let lengths = Tensor::from_vec(vec![len as u32; batch], batch, q.device())?;
            flash_attn_varlen_cpu(
                &q.flatten(0, 1)?,
                &k.flatten(0, 1)?,
                &v.flatten(0, 1)?,
                None,
                &lengths,
                &lengths,
                len,
                len,
                scale,
                false,
                Some(window),
                Some(window),
            )?
        }
    };
    context.reshape((batch, len, heads * head_dim))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_span_attends_keys_within_the_window_on_both_sides() -> Result<()> {
        let device = Device::Cpu;
        let (len, heads, head_dim, window, scale) = (300, 2, 8, 64, 0.25);
        let random = || Tensor::randn(0f32, 1.0, (1, len, heads, head_dim), &device);
        let (q, k, v) = (random()?, random()?, random()?);
        let band: Vec<f32> = (0..len)
            .flat_map(|query| {
                (0..len).map(move |key| {
                    if query.abs_diff(key) <= window {
                        0.0
                    } else {
                        f32::NEG_INFINITY
                    }
                })
            })
            .collect();
        let band = Tensor::from_vec(band, (len, len), &device)?;

        let expected = flash_attn::<f32>(&q, &k, &v, scale, AttnMask::Mask(band), None, None)?
            .transpose(1, 2)?
            .reshape((1, len, heads * head_dim))?;
        let actual = attend(&q, &k, &v, scale, Span::Window(window))?;

        let difference = (expected - actual)?.abs()?.max_all()?.to_scalar::<f32>()?;
        assert!(difference < 1e-5, "max difference {difference}");
        Ok(())
    }
}
