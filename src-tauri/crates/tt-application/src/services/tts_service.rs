use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde_json::Value;

use crate::dto::tts_dto::TtsRouteResponseDto;
use crate::errors::ApplicationError;
use tt_domain::models::endpoint_url::{HostLabel, parse_user_http_endpoint};
use tt_domain::models::secret::SecretKeys;
use tt_ports::repositories::secret_repository::SecretRepository;
use tt_ports::repositories::tts_repository::{
    AzureTtsRequest, ElectronHubTtsRequest, ElevenLabsTtsRequest, ElevenLabsVoiceFile,
    GoogleGeminiTtsRequest, GoogleTranslateTtsRequest, GrokOutputFormat, MinimaxGenerateRequest,
    OpenAiTtsRequest, PollinationsTtsRequest, TtsRepository, TtsRequest, TtsRouteResponse,
    VolcengineTtsRequest,
};
use url::Url;

const MINIMAX_API_HOST: &str = "https://api.minimax.io";
const MINIMAX_API_HOST_CN: &str = "https://api.minimaxi.com";
const GOOGLE_AI_STUDIO_API: &str = "https://generativelanguage.googleapis.com";
const VOLCENGINE_TTS_ENDPOINT: &str = "https://openspeech.bytedance.com/api/v3/tts/unidirectional";

pub struct TtsService {
    tts_repository: Arc<dyn TtsRepository>,
    secret_repository: Arc<dyn SecretRepository>,
}

impl TtsService {
    pub fn new(
        tts_repository: Arc<dyn TtsRepository>,
        secret_repository: Arc<dyn SecretRepository>,
    ) -> Self {
        Self {
            tts_repository,
            secret_repository,
        }
    }

    /// Endpoint parse errors are reported as HTTP 400 by `handle_request`.
    pub fn resolve_user_endpoint(&self, path: &str, body: &Value) -> Option<Url> {
        match normalize_path(path).as_str() {
            "openai/custom/generate-voice" => compatible_endpoint(body).ok(),
            "google/generate-native-tts" => gemini_reverse_proxy(body).and_then(Result::ok),
            "volcengine/generate-voice" => volcengine_user_endpoint(body).and_then(Result::ok),
            _ => None,
        }
    }

    pub async fn handle_request(
        &self,
        path: String,
        body: Value,
    ) -> Result<TtsRouteResponseDto, ApplicationError> {
        let request = match normalize_path(&path).as_str() {
            "azure/list" => {
                let Some(api_key) = self.read_secret(SecretKeys::AZURE_TTS).await? else {
                    return Ok(text_response(403, "Azure TTS API key is required").into());
                };
                let region = match azure_region(&body) {
                    Ok(region) => region,
                    Err(response) => return Ok(response.into()),
                };
                TtsRequest::Azure(AzureTtsRequest::List { api_key, region })
            }
            "azure/generate" => {
                let Some(api_key) = self.read_secret(SecretKeys::AZURE_TTS).await? else {
                    return Ok(text_response(403, "Azure TTS API key is required").into());
                };
                let region = match azure_region(&body) {
                    Ok(region) => region,
                    Err(response) => return Ok(response.into()),
                };
                let Some(text) = optional_content(&body, "text") else {
                    return Ok(text_response(400, "No text provided").into());
                };
                let Some(voice) = optional_string(&body, "voice") else {
                    return Ok(text_response(400, "No Azure TTS voice provided").into());
                };
                TtsRequest::Azure(AzureTtsRequest::Generate {
                    api_key,
                    region,
                    text,
                    voice,
                })
            }
            "google/list-voices" => {
                TtsRequest::GoogleTranslate(GoogleTranslateTtsRequest::ListVoices)
            }
            "google/generate-voice" => {
                let Some(text) = string_list(&body, "text") else {
                    return Ok(text_response(400, "No text provided").into());
                };
                TtsRequest::GoogleTranslate(GoogleTranslateTtsRequest::Generate {
                    text,
                    voice: string_or_default(&body, "voice", "en"),
                })
            }
            "google/list-native-voices" => {
                TtsRequest::GoogleGemini(GoogleGeminiTtsRequest::ListVoices)
            }
            "google/generate-native-tts" => {
                let Some(text) = optional_content(&body, "text") else {
                    return Ok(json_error_response(400, "No text provided").into());
                };
                let Some(voice) = optional_string(&body, "voice") else {
                    return Ok(json_error_response(400, "No Google TTS voice provided").into());
                };
                let Some(model) = optional_string(&body, "model") else {
                    return Ok(json_error_response(400, "No Google TTS model provided").into());
                };

                let (base_url, api_key, user_configured_endpoint) =
                    match gemini_reverse_proxy(&body) {
                        Some(Ok(proxy)) => (
                            proxy.into(),
                            optional_content(&body, "proxy_password").unwrap_or_default(),
                            true,
                        ),
                        Some(Err(response)) => return Ok(response.into()),
                        None => {
                            let Some(api_key) = self.read_secret(SecretKeys::MAKERSUITE).await?
                            else {
                                return Ok(json_error_response(
                                    400,
                                    "Google AI Studio API key is required",
                                )
                                .into());
                            };
                            (GOOGLE_AI_STUDIO_API.to_string(), api_key, false)
                        }
                    };

                TtsRequest::GoogleGemini(GoogleGeminiTtsRequest::Generate {
                    text,
                    voice,
                    model,
                    base_url,
                    user_configured_endpoint,
                    api_key,
                })
            }
            "novelai/generate-voice" => {
                let Some(api_key) = self.read_secret(SecretKeys::NOVEL).await? else {
                    return Ok(text_response(400, "NovelAI access token is required").into());
                };
                let Some(text) = optional_content(&body, "text") else {
                    return Ok(text_response(400, "No text provided").into());
                };
                let Some(voice) = optional_string(&body, "voice") else {
                    return Ok(text_response(400, "No NovelAI voice provided").into());
                };
                TtsRequest::NovelAiGenerate {
                    api_key,
                    text,
                    voice,
                }
            }
            "openai/generate-voice" => {
                let Some(api_key) = self.read_secret(SecretKeys::OPENAI).await? else {
                    return Ok(text_response(400, "OpenAI API key is required").into());
                };
                TtsRequest::OpenAi(OpenAiTtsRequest::Generate {
                    api_key,
                    text: optional_content(&body, "text").unwrap_or_default(),
                    voice: string_or_default(&body, "voice", "alloy"),
                    model: string_or_default(&body, "model", "tts-1"),
                    speed: finite_f64_or_default(&body, "speed", 1.0).unwrap_or(1.0),
                    instructions: optional_content(&body, "instructions"),
                })
            }
            "openai/custom/generate-voice" => {
                let endpoint = match compatible_endpoint(&body) {
                    Ok(endpoint) => endpoint,
                    Err(response) => return Ok(response.into()),
                };
                TtsRequest::OpenAi(OpenAiTtsRequest::CompatibleGenerate {
                    api_key: self.read_secret(SecretKeys::CUSTOM_OPENAI_TTS).await?,
                    endpoint,
                    input: optional_content(&body, "input").unwrap_or_default(),
                    voice: string_or_default(&body, "voice", "alloy"),
                    model: string_or_default(&body, "model", "tts-1"),
                    response_format: string_or_default(&body, "response_format", "mp3"),
                    speed: finite_f64_or_default(&body, "speed", 1.0).unwrap_or(1.0),
                })
            }
            "openai/electronhub/models" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELECTRONHUB).await? else {
                    return Ok(text_response(400, "ElectronHub API key is required").into());
                };
                TtsRequest::ElectronHub(ElectronHubTtsRequest::Models { api_key })
            }
            "openai/electronhub/generate-voice" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELECTRONHUB).await? else {
                    return Ok(text_response(400, "ElectronHub API key is required").into());
                };
                if !body.is_object() {
                    return Ok(
                        text_response(400, "ElectronHub request body must be an object").into(),
                    );
                }
                TtsRequest::ElectronHub(ElectronHubTtsRequest::Generate {
                    api_key,
                    payload: body,
                })
            }
            "openai/chutes/generate-voice" => {
                let Some(api_key) = self.read_secret(SecretKeys::CHUTES).await? else {
                    return Ok(text_response(400, "Chutes API key is required").into());
                };
                TtsRequest::ChutesGenerate {
                    api_key,
                    input: optional_content(&body, "input").unwrap_or_default(),
                    voice: string_or_default(&body, "voice", "af_heart"),
                    speed: finite_f64_or_default(&body, "speed", 1.0).unwrap_or(1.0),
                }
            }
            "speech/elevenlabs/voices" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELEVENLABS).await? else {
                    return Ok(text_response(400, "ElevenLabs API key is required").into());
                };
                TtsRequest::ElevenLabs(ElevenLabsTtsRequest::Voices { api_key })
            }
            "speech/elevenlabs/voice-settings" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELEVENLABS).await? else {
                    return Ok(text_response(400, "ElevenLabs API key is required").into());
                };
                TtsRequest::ElevenLabs(ElevenLabsTtsRequest::VoiceSettings { api_key })
            }
            "speech/elevenlabs/synthesize" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELEVENLABS).await? else {
                    return Ok(text_response(400, "ElevenLabs API key is required").into());
                };
                let Some(voice_id) = optional_string(&body, "voiceId") else {
                    return Ok(text_response(400, "ElevenLabs voice ID is required").into());
                };
                let Some(request) = body
                    .get("request")
                    .filter(|value| !value.is_null())
                    .cloned()
                else {
                    return Ok(text_response(400, "ElevenLabs request body is required").into());
                };
                TtsRequest::ElevenLabs(ElevenLabsTtsRequest::Synthesize {
                    api_key,
                    voice_id,
                    request,
                })
            }
            "speech/elevenlabs/history" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELEVENLABS).await? else {
                    return Ok(text_response(400, "ElevenLabs API key is required").into());
                };
                TtsRequest::ElevenLabs(ElevenLabsTtsRequest::History { api_key })
            }
            "speech/elevenlabs/history-audio" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELEVENLABS).await? else {
                    return Ok(text_response(400, "ElevenLabs API key is required").into());
                };
                let Some(history_item_id) = optional_string(&body, "historyItemId") else {
                    return Ok(text_response(400, "ElevenLabs history item ID is required").into());
                };
                TtsRequest::ElevenLabs(ElevenLabsTtsRequest::HistoryAudio {
                    api_key,
                    history_item_id,
                })
            }
            "speech/elevenlabs/voices/add" => {
                let Some(api_key) = self.read_secret(SecretKeys::ELEVENLABS).await? else {
                    return Ok(text_response(400, "ElevenLabs API key is required").into());
                };
                let files = match elevenlabs_voice_files(&body) {
                    Ok(files) => files,
                    Err(response) => return Ok(response.into()),
                };
                TtsRequest::ElevenLabs(ElevenLabsTtsRequest::AddVoice {
                    api_key,
                    name: string_or_default(&body, "name", "Custom Voice"),
                    description: string_or_default(
                        &body,
                        "description",
                        "Uploaded via SillyTavern",
                    ),
                    labels: optional_content(&body, "labels").unwrap_or_default(),
                    files,
                })
            }
            "speech/pollinations/voices" => {
                TtsRequest::Pollinations(PollinationsTtsRequest::Voices {
                    model: string_or_default(&body, "model", "openai-audio"),
                })
            }
            "speech/pollinations/generate" => {
                let Some(api_key) = self.read_secret(SecretKeys::POLLINATIONS).await? else {
                    return Ok(text_response(400, "Pollinations API key is required").into());
                };
                TtsRequest::Pollinations(PollinationsTtsRequest::Generate {
                    api_key,
                    text: optional_content(&body, "text").unwrap_or_default(),
                    model: string_or_default(&body, "model", "openai-audio"),
                    voice: string_or_default(&body, "voice", "alloy"),
                })
            }
            "volcengine/generate-voice" => {
                let Some(app_id) = self.read_secret(SecretKeys::VOLCENGINE_APP_ID).await? else {
                    return Ok(text_response(403, "Volcengine App ID is required").into());
                };
                let Some(access_key) = self.read_secret(SecretKeys::VOLCENGINE_ACCESS_KEY).await?
                else {
                    return Ok(text_response(403, "Volcengine access key is required").into());
                };
                let Some(resource_id) = optional_string(&body, "resource_id") else {
                    return Ok(text_response(400, "Volcengine resource ID is required").into());
                };
                let Some(text) = optional_content(&body, "text") else {
                    return Ok(text_response(400, "No text provided").into());
                };
                let Some(voice_speaker) = optional_string(&body, "voice_speaker") else {
                    return Ok(text_response(400, "Volcengine voice speaker is required").into());
                };
                let (provider_endpoint, user_configured_endpoint) =
                    match volcengine_user_endpoint(&body) {
                        Some(Ok(endpoint)) => (endpoint.into(), true),
                        Some(Err(response)) => return Ok(response.into()),
                        None => (VOLCENGINE_TTS_ENDPOINT.to_string(), false),
                    };
                TtsRequest::Volcengine(VolcengineTtsRequest {
                    app_id,
                    access_key,
                    provider_endpoint,
                    user_configured_endpoint,
                    resource_id,
                    text,
                    voice_speaker,
                    speed: integer_or_default(&body, "speed", 0),
                })
            }
            "grok/voices" => {
                let Some(api_key) = self.read_secret(SecretKeys::XAI).await? else {
                    return Ok(text_response(400, "xAI API key is required").into());
                };

                TtsRequest::GrokVoices { api_key }
            }
            "grok/generate" => {
                let Some(api_key) = self.read_secret(SecretKeys::XAI).await? else {
                    return Ok(text_response(400, "xAI API key is required").into());
                };

                let text = optional_string(&body, "text").unwrap_or_default();
                if text.is_empty() {
                    return Ok(text_response(400, "No text provided").into());
                }

                let voice_id = string_or_default(&body, "voiceId", "eve").to_lowercase();
                if voice_id.is_empty() {
                    return Ok(text_response(400, "No Grok voice provided").into());
                }

                let language = string_or_default(&body, "language", "auto");
                let output_format = body
                    .as_object()
                    .and_then(|object| object.get("outputFormat"))
                    .filter(|value| value.is_object())
                    .unwrap_or(&Value::Null);

                TtsRequest::GrokGenerate {
                    api_key,
                    text,
                    voice_id,
                    language,
                    output_format: GrokOutputFormat {
                        codec: string_or_default(output_format, "codec", "mp3"),
                        sample_rate: number_or_default(output_format, "sampleRate", 24_000),
                        bit_rate: number_or_default(output_format, "bitRate", 128_000),
                    },
                }
            }
            "mimo/generate" => {
                let Some(api_key) = self.read_secret(SecretKeys::MIMO).await? else {
                    return Ok(text_response(400, "MiMo API key is required").into());
                };

                let text = optional_string(&body, "text").unwrap_or_default();
                if text.is_empty() {
                    return Ok(text_response(400, "No text provided").into());
                }

                let voice_id = string_or_default(&body, "voiceId", "mimo_default");
                let model = string_or_default(&body, "model", "mimo-v2-tts");
                let format = string_or_default(&body, "format", "wav").to_lowercase();

                TtsRequest::MimoGenerate {
                    api_key,
                    text,
                    voice_id,
                    model,
                    format,
                    instructions: optional_string(&body, "instructions"),
                }
            }
            "minimax/generate-voice" => {
                let Some(api_key) = self.read_secret(SecretKeys::MINIMAX).await? else {
                    return Ok(json_error_response(400, "MiniMax API key is required").into());
                };

                let text = optional_string(&body, "text").unwrap_or_default();
                if text.is_empty() {
                    return Ok(json_error_response(400, "No text provided").into());
                }

                let voice_id = string_or_default(&body, "voiceId", "");
                if voice_id.is_empty() {
                    return Ok(json_error_response(400, "No MiniMax voice provided").into());
                }

                let api_host = match minimax_api_host(&body) {
                    Ok(api_host) => api_host.to_string(),
                    Err(response) => return Ok(response.into()),
                };
                let Some(speed) = finite_f64_or_default(&body, "speed", 1.0) else {
                    return Ok(json_error_response(400, "MiniMax speed must be a number").into());
                };
                let Some(volume) = finite_f64_or_default(&body, "volume", 1.0) else {
                    return Ok(json_error_response(400, "MiniMax volume must be a number").into());
                };
                let Some(pitch) = minimax_pitch(&body) else {
                    return Ok(json_error_response(400, "MiniMax pitch must be an integer").into());
                };

                TtsRequest::MinimaxGenerate {
                    request: MinimaxGenerateRequest {
                        api_key,
                        text,
                        voice_id,
                        api_host,
                        model: string_or_default(&body, "model", "speech-02-hd"),
                        speed,
                        volume,
                        pitch,
                        audio_sample_rate: number_or_default(&body, "audioSampleRate", 32_000),
                        bitrate: number_or_default(&body, "bitrate", 128_000),
                        format: string_or_default(&body, "format", "mp3").to_lowercase(),
                        language_boost: optional_string(&body, "language"),
                    },
                }
            }
            _ => {
                return Err(ApplicationError::NotFound(format!(
                    "Unsupported TTS route: {path}"
                )));
            }
        };

        Ok(self.tts_repository.handle(request).await?.into())
    }

    async fn read_secret(&self, key: &str) -> Result<Option<String>, ApplicationError> {
        Ok(self
            .secret_repository
            .read_secret(key, None)
            .await?
            .map(|secret| secret.trim().to_string())
            .filter(|secret| !secret.is_empty()))
    }
}

impl From<TtsRouteResponse> for TtsRouteResponseDto {
    fn from(response: TtsRouteResponse) -> Self {
        Self {
            status: response.status,
            content_type: response.content_type,
            body_base64: BASE64_STANDARD.encode(response.body),
            status_text: response.status_text,
        }
    }
}

fn text_response(status: u16, message: impl Into<String>) -> TtsRouteResponse {
    TtsRouteResponse::text(status, message)
}

fn json_error_response(status: u16, message: impl Into<String>) -> TtsRouteResponse {
    TtsRouteResponse::json_error(status, message)
}

fn normalize_path(path: &str) -> String {
    path.trim().trim_matches('/').to_lowercase()
}

fn optional_string(body: &Value, key: &str) -> Option<String> {
    body.as_object()
        .and_then(|object| object.get(key))
        .and_then(|value| value.as_str())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn optional_content(body: &Value, key: &str) -> Option<String> {
    body.as_object()
        .and_then(|object| object.get(key))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn string_or_default(body: &Value, key: &str, default: &str) -> String {
    optional_string(body, key).unwrap_or_else(|| default.to_string())
}

fn number_or_default(body: &Value, key: &str, default: u32) -> u32 {
    let Some(value) = body.as_object().and_then(|object| object.get(key)) else {
        return default;
    };

    if let Some(number) = value.as_u64().and_then(|number| u32::try_from(number).ok()) {
        return number;
    }

    value
        .as_str()
        .and_then(|raw| raw.trim().parse::<u32>().ok())
        .unwrap_or(default)
}

fn integer_or_default(body: &Value, key: &str, default: i64) -> i64 {
    let Some(value) = body.as_object().and_then(|object| object.get(key)) else {
        return default;
    };

    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number.trunc() as i64))
        .or_else(|| {
            value
                .as_str()
                .and_then(|raw| raw.trim().parse::<f64>().ok())
                .map(|number| number.trunc() as i64)
        })
        .unwrap_or(default)
}

fn string_list(body: &Value, key: &str) -> Option<Vec<String>> {
    let value = body.as_object()?.get(key)?;
    let values = match value {
        Value::String(value) if !value.is_empty() => vec![value.clone()],
        Value::Array(values) => values
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()?
            .into_iter()
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .collect(),
        _ => return None,
    };

    (!values.is_empty()).then_some(values)
}

fn elevenlabs_voice_files(body: &Value) -> Result<Vec<ElevenLabsVoiceFile>, TtsRouteResponse> {
    let Some(values) = body.get("files") else {
        return Ok(Vec::new());
    };
    let Some(values) = values.as_array() else {
        return Err(text_response(
            400,
            "ElevenLabs voice files must be an array",
        ));
    };

    values
        .iter()
        .map(|value| {
            let Some(value) = value.as_str() else {
                return Err(text_response(
                    400,
                    "ElevenLabs voice file must be a base64 data URL",
                ));
            };
            let Some((mime_type, encoded)) = value
                .strip_prefix("data:")
                .and_then(|value| value.split_once(";base64,"))
            else {
                return Err(text_response(
                    400,
                    "ElevenLabs voice file must be a base64 data URL",
                ));
            };
            let bytes = BASE64_STANDARD.decode(encoded).map_err(|error| {
                text_response(
                    400,
                    format!("ElevenLabs voice file is not valid base64: {error}"),
                )
            })?;
            Ok(ElevenLabsVoiceFile {
                mime_type: mime_type.to_string(),
                bytes,
            })
        })
        .collect()
}

fn finite_f64_or_default(body: &Value, key: &str, default: f64) -> Option<f64> {
    let Some(value) = body.as_object().and_then(|object| object.get(key)) else {
        return Some(default);
    };

    let number = value.as_f64().or_else(|| {
        value
            .as_str()
            .and_then(|raw| raw.trim().parse::<f64>().ok())
    })?;

    number.is_finite().then_some(number)
}

fn provider_endpoint(body: &Value) -> Option<Result<Url, TtsRouteResponse>> {
    let endpoint = optional_string(body, "provider_endpoint")?;
    Some(
        Url::parse(&endpoint)
            .map_err(|error| text_response(400, format!("Invalid provider endpoint: {error}"))),
    )
}

fn compatible_endpoint(body: &Value) -> Result<Url, TtsRouteResponse> {
    provider_endpoint(body)
        .unwrap_or_else(|| Err(text_response(400, "Provider endpoint is required")))
}

/// `None` is the built-in endpoint: the page named it, or named none.
fn volcengine_user_endpoint(body: &Value) -> Option<Result<Url, TtsRouteResponse>> {
    match provider_endpoint(body)? {
        Ok(endpoint) if endpoint.as_str() == VOLCENGINE_TTS_ENDPOINT => None,
        endpoint => Some(endpoint),
    }
}

/// Shares the reverse proxy of Google AI Studio chat, and its normalization.
fn gemini_reverse_proxy(body: &Value) -> Option<Result<Url, TtsRouteResponse>> {
    let proxy = optional_string(body, "reverse_proxy")?;
    Some(
        parse_user_http_endpoint(&proxy)
            .map_err(|error| json_error_response(400, error.to_string())),
    )
}

fn azure_region(body: &Value) -> Result<HostLabel, TtsRouteResponse> {
    let Some(region) = optional_string(body, "region") else {
        return Err(text_response(400, "Azure TTS region is required"));
    };
    HostLabel::parse("Azure TTS region", &region)
        .map_err(|error| text_response(400, error.to_string()))
}

fn minimax_api_host(body: &Value) -> Result<&'static str, TtsRouteResponse> {
    let api_host = optional_string(body, "apiHost");
    match api_host.as_deref().map(|host| host.trim_end_matches('/')) {
        None | Some(MINIMAX_API_HOST) => Ok(MINIMAX_API_HOST),
        Some(MINIMAX_API_HOST_CN) => Ok(MINIMAX_API_HOST_CN),
        Some(other) => Err(json_error_response(
            400,
            format!("Unsupported MiniMax API host: {other}"),
        )),
    }
}

fn minimax_pitch(body: &Value) -> Option<i64> {
    let pitch = finite_f64_or_default(body, "pitch", 0.0)?;
    (pitch.fract() == 0.0).then_some(pitch as i64)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{VOLCENGINE_TTS_ENDPOINT, minimax_pitch, volcengine_user_endpoint};

    #[test]
    fn minimax_pitch_accepts_integers_without_policy_range() {
        assert_eq!(minimax_pitch(&json!({ "pitch": 0.0 })), Some(0));
        assert_eq!(minimax_pitch(&json!({ "pitch": "-12" })), Some(-12));
        assert_eq!(minimax_pitch(&json!({ "pitch": 13 })), Some(13));
        assert_eq!(minimax_pitch(&json!({ "pitch": 0.5 })), None);
    }

    #[test]
    fn volcengine_endpoint_is_built_in_unless_the_page_names_another_address() {
        let user_endpoint = |endpoint: &str| {
            volcengine_user_endpoint(&json!({ "provider_endpoint": endpoint })).map(|endpoint| {
                endpoint
                    .map(String::from)
                    .map_err(|response| response.status)
            })
        };
        let other_path = "https://openspeech.bytedance.com/api/v3/tts/bidirection";

        assert_eq!(user_endpoint(""), None);
        assert_eq!(user_endpoint(VOLCENGINE_TTS_ENDPOINT), None);
        assert_eq!(user_endpoint(other_path), Some(Ok(other_path.to_string())));
        assert_eq!(user_endpoint("not a url"), Some(Err(400)));
    }
}
