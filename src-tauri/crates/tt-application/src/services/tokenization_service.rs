use std::collections::HashMap;
use std::sync::Arc;

use crate::dto::tokenization_dto::{
    DecodeTokensRequestDto, DecodeTokensResponseDto, EncodeTokensRequestDto,
    EncodeTokensResponseDto, LogitBiasEntryDto, OpenAiLogitBiasRequestDto,
    OpenAiLogitBiasResponseDto, OpenAiTokenCountBatchRequestDto, OpenAiTokenCountBatchResponseDto,
    OpenAiTokenPrefixCountRequestDto, TextTokenCountRequestDto, TextTokenCountResponseDto,
};
use crate::errors::ApplicationError;
use serde_json::Value;
use tt_domain::errors::DomainError;
use tt_ports::repositories::tokenizer_repository::{
    Estimated, PreparedTokenizer, TokenizerRepository,
};

const REPLACEMENT_CHARACTER: &str = "\u{fffd}";

pub struct TokenizationService {
    tokenizer_repository: Arc<dyn TokenizerRepository>,
}

impl TokenizationService {
    pub fn new(tokenizer_repository: Arc<dyn TokenizerRepository>) -> Self {
        Self {
            tokenizer_repository,
        }
    }

    pub async fn count_openai_tokens_batch(
        &self,
        dto: OpenAiTokenCountBatchRequestDto,
    ) -> Result<OpenAiTokenCountBatchResponseDto, ApplicationError> {
        let OpenAiTokenCountBatchRequestDto { model, requests } = dto;

        let Estimated {
            value: token_counts,
            fallback,
        } = self
            .blocking("Token count batch", &model, move |tokenizer| {
                let requests: Vec<&[Value]> = requests
                    .iter()
                    .map(|request| request.messages.as_slice())
                    .collect();
                tokenizer.estimate_messages(&requests)
            })
            .await?;

        Ok(OpenAiTokenCountBatchResponseDto {
            token_counts,
            fallback,
        })
    }

    pub async fn count_openai_token_prefixes(
        &self,
        dto: OpenAiTokenPrefixCountRequestDto,
    ) -> Result<OpenAiTokenCountBatchResponseDto, ApplicationError> {
        let OpenAiTokenPrefixCountRequestDto {
            model,
            base,
            suffixes,
            stop_at,
        } = dto;

        let Estimated {
            value: token_counts,
            fallback,
        } = self
            .blocking("Token prefix count", &model, move |tokenizer| {
                tokenizer.estimate_text_prefixes(&base, &suffixes, stop_at)
            })
            .await?;

        Ok(OpenAiTokenCountBatchResponseDto {
            token_counts,
            fallback,
        })
    }

    pub async fn count_text_tokens(
        &self,
        dto: TextTokenCountRequestDto,
    ) -> Result<TextTokenCountResponseDto, ApplicationError> {
        let TextTokenCountRequestDto { model, text } = dto;

        let Estimated {
            value: count,
            fallback,
        } = self
            .blocking("Text token count", &model, move |tokenizer| {
                tokenizer.estimate_text(&text)
            })
            .await?;

        Ok(TextTokenCountResponseDto { count, fallback })
    }

    pub async fn encode_tokens(
        &self,
        dto: EncodeTokensRequestDto,
    ) -> Result<EncodeTokensResponseDto, ApplicationError> {
        let EncodeTokensRequestDto { model, text } = dto;

        self.blocking("Token encode", &model, move |tokenizer| {
            let ids = tokenizer.encode(&text)?;
            let chunks = decode_token_chunks(tokenizer, &ids);
            Ok(EncodeTokensResponseDto {
                count: ids.len(),
                ids,
                chunks,
            })
        })
        .await
    }

    pub async fn decode_tokens(
        &self,
        dto: DecodeTokensRequestDto,
    ) -> Result<DecodeTokensResponseDto, ApplicationError> {
        let DecodeTokensRequestDto { model, ids } = dto;

        self.blocking("Token decode", &model, move |tokenizer| {
            let text = tokenizer.decode(&ids)?;
            let chunks = decode_token_chunks(tokenizer, &ids);
            Ok(DecodeTokensResponseDto { text, chunks })
        })
        .await
    }

    pub async fn build_openai_logit_bias(
        &self,
        dto: OpenAiLogitBiasRequestDto,
    ) -> Result<OpenAiLogitBiasResponseDto, ApplicationError> {
        let OpenAiLogitBiasRequestDto { model, entries } = dto;

        let log_model = model.clone();
        self.blocking("Logit bias", &model, move |tokenizer| {
            let mut bias: HashMap<String, f32> = HashMap::new();
            for (entry_index, entry) in entries.into_iter().enumerate() {
                let token_ids = match entry_tokens(tokenizer, &entry) {
                    Ok(token_ids) => token_ids,
                    Err(error) => {
                        tracing::warn!(
                            model = log_model,
                            entry_index,
                            %error,
                            "Skipping logit bias entry that could not be encoded"
                        );
                        continue;
                    }
                };

                for token_id in token_ids {
                    bias.insert(token_id.to_string(), entry.value);
                }
            }
            Ok(bias)
        })
        .await
    }

    /// Runs tokenizer work off the async runtime: long texts take milliseconds, and the first
    /// exact call of a tokenizer builds its exact engine.
    async fn blocking<T: Send + 'static>(
        &self,
        task: &'static str,
        model: &str,
        work: impl FnOnce(&dyn PreparedTokenizer) -> Result<T, DomainError> + Send + 'static,
    ) -> Result<T, ApplicationError> {
        let tokenizer = Arc::clone(&self.tokenizer_repository)
            .prepare_model(model)
            .await?;
        tokio::task::spawn_blocking(move || work(tokenizer.as_ref()))
            .await
            .map_err(|error| {
                ApplicationError::InternalError(format!("{task} task failed: {error}"))
            })?
            .map_err(ApplicationError::from)
    }
}

fn entry_tokens(
    tokenizer: &dyn PreparedTokenizer,
    entry: &LogitBiasEntryDto,
) -> Result<Vec<u32>, DomainError> {
    if let Some(ids) = parse_inline_token_ids(&entry.text) {
        return Ok(ids);
    }

    tokenizer.encode(&entry.text)
}

fn decode_token_chunks(tokenizer: &dyn PreparedTokenizer, ids: &[u32]) -> Vec<String> {
    ids.iter()
        .map(|id| {
            // A token may contain only part of a UTF-8 sequence. Chunks are
            // display metadata, so decode them lossily without hiding a full decode error.
            tokenizer
                .decode(&[*id])
                .unwrap_or_else(|_| REPLACEMENT_CHARACTER.to_string())
        })
        .collect()
}

fn parse_inline_token_ids(text: &str) -> Option<Vec<u32>> {
    let trimmed = text.trim();

    if !trimmed.starts_with('[') || !trimmed.ends_with(']') {
        return None;
    }

    let value = serde_json::from_str::<serde_json::Value>(trimmed).ok()?;
    let array = value.as_array()?;
    let mut ids = Vec::with_capacity(array.len());

    for item in array {
        let value = item.as_u64()?;
        if value > u32::MAX as u64 {
            return None;
        }
        ids.push(value as u32);
    }

    Some(ids)
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;

    use super::*;

    struct FragmentingTokenizerRepository;

    #[async_trait]
    impl TokenizerRepository for FragmentingTokenizerRepository {
        async fn prepare_model(
            self: Arc<Self>,
            _model: &str,
        ) -> Result<Arc<dyn PreparedTokenizer>, DomainError> {
            Ok(self)
        }
    }

    impl PreparedTokenizer for FragmentingTokenizerRepository {
        fn encode(&self, text: &str) -> Result<Vec<u32>, DomainError> {
            if text == "bad" {
                return Err(DomainError::InvalidData(
                    "logit bias entry cannot be encoded".to_string(),
                ));
            }
            Ok(vec![1, 2])
        }

        fn decode(&self, token_ids: &[u32]) -> Result<String, DomainError> {
            match token_ids {
                [1] => Err(DomainError::InternalError(
                    "token is an incomplete UTF-8 fragment".to_string(),
                )),
                [2] => Ok("B".to_string()),
                [1, 2] => Ok("AB".to_string()),
                _ => Err(DomainError::InvalidData("invalid token ids".to_string())),
            }
        }

        fn estimate_messages(
            &self,
            _requests: &[&[Value]],
        ) -> Result<Estimated<Vec<usize>>, DomainError> {
            unreachable!("token chunk tests do not count messages")
        }

        fn estimate_text(&self, _text: &str) -> Result<Estimated<usize>, DomainError> {
            unreachable!("token chunk tests do not count text")
        }

        fn estimate_text_prefixes(
            &self,
            _base: &str,
            _suffixes: &[String],
            _stop_at: Option<usize>,
        ) -> Result<Estimated<Vec<usize>>, DomainError> {
            unreachable!("token chunk tests do not count prefixes")
        }
    }

    #[tokio::test]
    async fn token_chunks_are_lossy_but_full_decode_stays_strict() {
        let service = TokenizationService::new(Arc::new(FragmentingTokenizerRepository));

        let encoded = service
            .encode_tokens(EncodeTokensRequestDto {
                model: "gpt2".to_string(),
                text: "ignored".to_string(),
            })
            .await
            .expect("encoding should preserve token ids when a display chunk is partial");
        assert_eq!(encoded.ids, vec![1, 2]);
        assert_eq!(encoded.chunks, vec![REPLACEMENT_CHARACTER, "B"]);

        let decoded = service
            .decode_tokens(DecodeTokensRequestDto {
                model: "gpt2".to_string(),
                ids: vec![1, 2],
            })
            .await
            .expect("the complete token sequence should decode");
        assert_eq!(decoded.text, "AB");
        assert_eq!(decoded.chunks, vec![REPLACEMENT_CHARACTER, "B"]);

        assert!(
            service
                .decode_tokens(DecodeTokensRequestDto {
                    model: "gpt2".to_string(),
                    ids: vec![3],
                })
                .await
                .is_err(),
            "a full decode error must not be hidden by lossy chunk rendering"
        );
    }

    #[tokio::test]
    async fn logit_bias_skips_only_the_entry_that_cannot_be_encoded() {
        let service = TokenizationService::new(Arc::new(FragmentingTokenizerRepository));

        let bias = service
            .build_openai_logit_bias(OpenAiLogitBiasRequestDto {
                model: "gpt2".to_string(),
                entries: vec![
                    LogitBiasEntryDto {
                        text: "bad".to_string(),
                        value: -1.0,
                    },
                    LogitBiasEntryDto {
                        text: "good".to_string(),
                        value: 0.75,
                    },
                ],
            })
            .await
            .expect("one invalid entry should not discard valid logit bias entries");

        assert_eq!(bias.get("1"), Some(&0.75));
        assert_eq!(bias.get("2"), Some(&0.75));
    }
}
