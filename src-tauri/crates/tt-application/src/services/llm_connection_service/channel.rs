//! Connection Manager keeps its channels ("Model Targets") in the user settings. A connection ID
//! of the form `model-target-<channel>` reads the channel from there, so that Agents and the chat
//! always use the same address, key and parameters.

use serde::Deserialize;
use serde_json::Value;

use crate::errors::ApplicationError;
use tt_domain::json_document::JsonDocument;
use tt_domain::models::chat_completion_source::ChatCompletionSource;
use tt_domain::models::llm_connection::{
    LLM_CONNECTION_KIND, LLM_CONNECTION_SCHEMA_VERSION, LlmConnectionAdapterHints,
    LlmConnectionAuth, LlmConnectionCapabilities, LlmConnectionDefinition, LlmConnectionEndpoint,
    LlmConnectionId, LlmConnectionProvider, LlmConnectionReverseProxy, LlmConnectionRouting,
    LlmConnectionSecretRef,
};

const CONNECTION_ID_PREFIX: &str = "model-target-";
const CHANNEL_KIND: &str = "tauritavern.modelTarget";
const NO_PROXY_PRESET: &str = "None";

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
struct Channel {
    #[serde(default)]
    name: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    api: String,
    api_url: Option<String>,
    custom_api_format: Option<String>,
    proxy: Option<String>,
    #[serde(rename = "secretRef")]
    secret_ref: Option<LlmConnectionSecretRef>,
    #[serde(rename = "adapterHints")]
    adapter_hints: Option<LlmConnectionAdapterHints>,
}

pub(super) fn is_channel(id: &LlmConnectionId) -> bool {
    id.as_str().starts_with(CONNECTION_ID_PREFIX)
}

/// Channels change in Connection Manager only.
pub(super) fn reject_change(id: &LlmConnectionId) -> Result<(), ApplicationError> {
    if is_channel(id) {
        return Err(ApplicationError::ValidationError(format!(
            "llm_connection.channel_read_only: `{}` is saved in Connection Manager",
            id.as_str()
        )));
    }
    Ok(())
}

/// The channel's connection as saved now; `None` when no channel has this ID.
pub(super) fn find_connection(
    settings: &JsonDocument,
    id: &LlmConnectionId,
) -> Result<Option<LlmConnectionDefinition>, ApplicationError> {
    let invalid = |error: serde_json::Error| {
        ApplicationError::ValidationError(format!(
            "llm_connection.channel_invalid: saved model of `{}` cannot be read: {error}",
            id.as_str()
        ))
    };
    let channels: Option<Vec<Value>> = settings
        .get(&["extension_settings", "connectionManager", "modelTargets"])
        .map_err(invalid)?;
    let Some(channel) = channels.into_iter().flatten().find(|channel| {
        channel.get("kind").and_then(Value::as_str) == Some(CHANNEL_KIND)
            && channel
                .get("id")
                .and_then(Value::as_str)
                .map(connection_id)
                .as_deref()
                == Some(id.as_str())
    }) else {
        return Ok(None);
    };
    serde_json::from_value::<Channel>(channel)
        .map_err(invalid)?
        .into_connection(id)
        .map(Some)
}

/// The counterpart of `modelTargetConnectionRef` in the frontend.
fn connection_id(channel_id: &str) -> String {
    let mut slug = String::new();
    let mut in_gap = false;
    for character in channel_id.trim().to_lowercase().chars() {
        let kept = matches!(character, 'a'..='z' | '0'..='9' | '-' | '_');
        if kept {
            slug.push(character);
        } else if !in_gap {
            slug.push('-');
        }
        in_gap = !kept;
    }
    format!("{CONNECTION_ID_PREFIX}{}", slug.trim_matches('-'))
}

impl Channel {
    fn into_connection(
        self,
        id: &LlmConnectionId,
    ) -> Result<LlmConnectionDefinition, ApplicationError> {
        let unsupported = |reason: &str| {
            ApplicationError::ValidationError(format!(
                "llm_connection.channel_unsupported: saved model `{}` {reason}",
                self.name
            ))
        };
        if self.mode != "cc" {
            return Err(unsupported("is not a Chat Completion model"));
        }
        let api = self.api.trim().to_lowercase();
        if api.is_empty() {
            return Err(unsupported("has no API"));
        }
        // The API panel lists each format of the Custom source as an API of its own.
        let format_of_api = api.strip_prefix("custom_");
        let source = match format_of_api {
            Some(_) => ChatCompletionSource::Custom,
            None => ChatCompletionSource::parse(&api)
                .ok_or_else(|| unsupported(&format!("uses the unknown API `{api}`")))?,
        };
        let format = non_empty(self.custom_api_format.as_deref())
            .or(format_of_api)
            .unwrap_or("openai_compat")
            .to_string();

        let mut endpoint = LlmConnectionEndpoint::default();
        let mut set = |key: &str, value: &str| {
            endpoint
                .source_specific
                .insert(key.to_string(), Value::from(value));
        };
        let api_url = non_empty(self.api_url.as_deref());
        if let (Some(key), Some(value)) = (api_url_field(source), api_url) {
            set(key, value);
        }
        if source == ChatCompletionSource::OpenCode {
            set("opencode_api_format", &format);
        }
        if self
            .secret_ref
            .as_ref()
            .is_some_and(|secret| secret.key.trim() == "vertexai_service_account_json")
        {
            set("vertexai_auth_mode", "full");
        }
        let is_custom = source == ChatCompletionSource::Custom;
        if is_custom {
            endpoint.base_url = api_url.map(str::to_string);
        }

        let proxy = non_empty(self.proxy.as_deref())
            .filter(|proxy| source.supports_reverse_proxy() && *proxy != NO_PROXY_PRESET);
        Ok(LlmConnectionDefinition {
            schema_version: LLM_CONNECTION_SCHEMA_VERSION,
            kind: LLM_CONNECTION_KIND.to_string(),
            id: id.clone(),
            display_name: non_empty(Some(&self.name))
                .unwrap_or(id.as_str())
                .to_string(),
            description: None,
            provider: LlmConnectionProvider {
                chat_completion_source: source.key().to_string(),
                custom_api_format: is_custom.then_some(format),
            },
            endpoint,
            routing: LlmConnectionRouting {
                reverse_proxy: proxy.map(|preset| LlmConnectionReverseProxy::Preset {
                    preset: preset.to_string(),
                }),
            },
            auth: LlmConnectionAuth {
                secret_ref: self.secret_ref,
            },
            adapter_hints: self.adapter_hints.unwrap_or_default(),
            capabilities: LlmConnectionCapabilities::default(),
        })
    }
}

/// Where a source other than Custom takes the channel's address or region.
fn api_url_field(source: ChatCompletionSource) -> Option<&'static str> {
    match source {
        ChatCompletionSource::OpenCode => Some("opencode_endpoint"),
        ChatCompletionSource::Zai => Some("zai_endpoint"),
        ChatCompletionSource::SiliconFlow => Some("siliconflow_endpoint"),
        ChatCompletionSource::MiniMax => Some("minimax_endpoint"),
        ChatCompletionSource::Moonshot => Some("moonshot_endpoint"),
        ChatCompletionSource::VertexAi => Some("vertexai_region"),
        ChatCompletionSource::Pollinations => Some("pollinations_endpoint"),
        _ => None,
    }
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}
