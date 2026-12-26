use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use base64::Engine;
use serde::Deserialize;
use serde_json::{Map, Number, Value, json};
use tokio::fs;
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;
use tokio::time::{Duration, sleep};
use url::Url;

use crate::workers_ai_models::{fetch_workers_ai_models, workers_ai_model_name};
use tt_adapter_http::{HttpClientPool, HttpClientProfile, upstream};
use tt_domain::errors::DomainError;
use tt_domain::models::endpoint_url::append_endpoint_path;
use tt_domain::models::filename::sanitize_filename;
use tt_domain::models::workers_ai::WorkersAiAccount;
use tt_ports::repositories::stable_diffusion_repository::{
    SdRouteCredentials, SdRouteRequest, SdRouteResponse, SdRouteResponseKind,
    StableDiffusionRepository,
};

pub struct HttpStableDiffusionRepository {
    http_clients: Arc<HttpClientPool>,
    comfy_workflows_dir: PathBuf,
}

impl HttpStableDiffusionRepository {
    pub fn new(http_clients: Arc<HttpClientPool>, comfy_workflows_dir: PathBuf) -> Self {
        Self {
            http_clients,
            comfy_workflows_dir,
        }
    }
}

#[async_trait]
impl StableDiffusionRepository for HttpStableDiffusionRepository {
    async fn handle(
        &self,
        request: SdRouteRequest,
        cancel: watch::Receiver<bool>,
    ) -> Result<SdRouteResponse, DomainError> {
        let path = request.path.trim().trim_start_matches('/').to_string();

        match path.as_str() {
            // WebUI / SD.Next (local chain)
            "ping" => webui_ping(&self.http_clients, &request.body).await,
            "upscalers" => webui_upscalers(&self.http_clients, &request.body).await,
            "sd-next/upscalers" => webui_sdnext_upscalers(&self.http_clients, &request.body).await,
            "vaes" => webui_vaes(&self.http_clients, &request.body).await,
            "samplers" => webui_samplers(&self.http_clients, &request.body).await,
            "schedulers" => webui_schedulers(&self.http_clients, &request.body).await,
            "models" => webui_models(&self.http_clients, &request.body).await,
            "get-model" => webui_get_model(&self.http_clients, &request.body).await,
            "set-model" => webui_set_model(&self.http_clients, &request.body, cancel).await,
            "generate" => webui_generate(&self.http_clients, request.body, cancel).await,

            // ComfyUI (local chain)
            "comfy/ping" => comfy_ping(&self.http_clients, &request.body).await,
            "comfy/samplers" => comfy_samplers(&self.http_clients, &request.body).await,
            "comfy/models" => comfy_models(&self.http_clients, &request.body).await,
            "comfy/schedulers" => comfy_schedulers(&self.http_clients, &request.body).await,
            "comfy/vaes" => comfy_vaes(&self.http_clients, &request.body).await,
            "comfy/generate" => comfy_generate(&self.http_clients, &request.body, cancel).await,

            // Comfy workflows (local files)
            "comfy/workflows" => comfy_list_workflows(&self.comfy_workflows_dir).await,
            "comfy/workflow" => comfy_read_workflow(&self.comfy_workflows_dir, &request.body).await,
            "comfy/save-workflow" => {
                comfy_save_workflow(&self.comfy_workflows_dir, &request.body).await
            }
            "comfy/delete-workflow" => {
                comfy_delete_workflow(&self.comfy_workflows_dir, &request.body).await
            }
            "comfy/rename-workflow" => {
                comfy_rename_workflow(&self.comfy_workflows_dir, &request.body).await
            }

            // stable-diffusion.cpp (local chain)
            "sdcpp/ping" => sdcpp_ping(&self.http_clients, &request.body).await,
            "sdcpp/models" => sdcpp_models(&self.http_clients, &request.body).await,
            "sdcpp/generate" => sdcpp_generate(&self.http_clients, &request.body, cancel).await,

            // Cloudflare Workers AI (cloud chain)
            "workersai/models" => workers_ai_models(&self.http_clients, &request).await,
            "workersai/generate" => workers_ai_generate(&self.http_clients, &request, cancel).await,

            // NanoGPT (cloud chain)
            "nanogpt/models" | "nanogpt/generate" => {
                nanogpt_request(
                    &self.http_clients,
                    &request,
                    cancel,
                    "https://nano-gpt.com/api",
                )
                .await
            }

            // DrawThings (local chain)
            "drawthings/ping" => drawthings_ping(&self.http_clients, &request.body).await,
            "drawthings/get-model" => {
                drawthings_get_field(&self.http_clients, &request.body, "model").await
            }
            "drawthings/get-upscaler" => {
                drawthings_get_field(&self.http_clients, &request.body, "upscaler").await
            }
            "drawthings/generate" => {
                drawthings_generate(&self.http_clients, &request.body, cancel).await
            }

            // Cloud endpoints intentionally not implemented in this build.
            _ => Ok(text(
                501,
                "Cloud provider endpoints are not implemented in this build.",
            )),
        }
    }
}

fn json_response(status: u16, body: Value) -> SdRouteResponse {
    SdRouteResponse {
        status,
        kind: SdRouteResponseKind::Json,
        body,
    }
}

fn text(status: u16, message: impl Into<String>) -> SdRouteResponse {
    SdRouteResponse {
        status,
        kind: SdRouteResponseKind::Text,
        body: Value::String(message.into()),
    }
}

fn empty(status: u16) -> SdRouteResponse {
    SdRouteResponse {
        status,
        kind: SdRouteResponseKind::Empty,
        body: Value::Null,
    }
}

fn user_endpoint_client(
    http_clients: &HttpClientPool,
    url: &str,
) -> Result<reqwest::Client, DomainError> {
    http_clients.user_endpoint_client(HttpClientProfile::ImageGeneration, url)
}

fn require_string(body: &Value, key: &str) -> Result<String, DomainError> {
    body.get(key)
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| DomainError::InvalidData(format!("Missing required field: {}", key)))
}

fn optional_string(body: &Value, key: &str) -> String {
    body.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn invalid_json(error: serde_json::Error) -> DomainError {
    DomainError::InternalError(format!(
        "Image generation response is not valid JSON: {error}"
    ))
}

fn basic_auth_header(auth: &str) -> String {
    let encoded = base64::engine::general_purpose::STANDARD.encode(auth);
    format!("Basic {encoded}")
}

fn unset_override_settings_forge_additional_modules(body: &mut Value) {
    let Some(override_settings) = body.get_mut("override_settings") else {
        return;
    };
    let Some(map) = override_settings.as_object_mut() else {
        return;
    };
    map.remove("forge_additional_modules");
}

fn ensure_json_extension(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
}

async fn read_workflow_names(dir: &Path) -> Result<Vec<String>, DomainError> {
    let mut entries = fs::read_dir(dir)
        .await
        .map_err(|error| DomainError::InternalError(error.to_string()))?;

    let mut names = Vec::new();
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| DomainError::InternalError(error.to_string()))?
    {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        let Some(file_name) = path.file_name().and_then(OsStr::to_str) else {
            continue;
        };

        if file_name.starts_with('.') {
            continue;
        }

        if !ensure_json_extension(file_name) {
            continue;
        }

        names.push(file_name.to_string());
    }

    names.sort();
    Ok(names)
}

#[derive(Debug, Deserialize)]
struct NamedItem {
    name: String,
}

#[derive(Debug, Deserialize)]
struct TitleItem {
    title: String,
}

#[derive(Debug, Deserialize)]
struct ProgressInner {
    job_count: u64,
}

#[derive(Debug, Deserialize)]
struct ProgressState {
    progress: f64,
    state: ProgressInner,
}

async fn webui_ping(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let options_url = append_endpoint_path(&url, "sdapi/v1/options")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .get(options_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD WebUI returned an error.".to_string(),
        ));
    }

    Ok(empty(200))
}

async fn webui_upscalers(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let upscalers_url = append_endpoint_path(&url, "sdapi/v1/upscalers")?;
    let latent_url = append_endpoint_path(&url, "sdapi/v1/latent-upscale-modes")?;

    let upscalers_fut = client
        .get(upscalers_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send();

    let latent_fut = client
        .get(latent_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send();

    let (upscalers_res, latent_res) =
        tokio::try_join!(upscalers_fut, latent_fut).map_err(upstream::request_failure)?;

    if !upscalers_res.status().is_success() || !latent_res.status().is_success() {
        return Err(DomainError::InternalError(
            "SD WebUI returned an error.".to_string(),
        ));
    }

    let upscalers =
        serde_json::from_slice::<Vec<NamedItem>>(&upstream::read_body(upscalers_res).await?)
            .map_err(invalid_json)?
            .into_iter()
            .map(|item| item.name)
            .collect::<Vec<_>>();

    let latent = serde_json::from_slice::<Vec<NamedItem>>(&upstream::read_body(latent_res).await?)
        .map_err(invalid_json)?
        .into_iter()
        .map(|item| item.name)
        .collect::<Vec<_>>();

    let mut merged = upscalers;
    let insert_at = merged.len().min(1);
    merged.splice(insert_at..insert_at, latent);

    Ok(json_response(200, json!(merged)))
}

async fn webui_sdnext_upscalers(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let upscalers_url = append_endpoint_path(&url, "sdapi/v1/upscalers")?;

    let response = client
        .get(upscalers_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD.Next returned an error.".to_string(),
        ));
    }

    let mut names = serde_json::from_slice::<Vec<NamedItem>>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?
        .into_iter()
        .map(|item| item.name)
        .collect::<Vec<_>>();

    // Vlad doesn't provide latent upscalers through the API (upstream hardcodes them).
    let latent = vec![
        "Latent",
        "Latent (antialiased)",
        "Latent (bicubic)",
        "Latent (bicubic antialiased)",
        "Latent (nearest)",
        "Latent (nearest-exact)",
    ]
    .into_iter()
    .map(String::from)
    .collect::<Vec<_>>();

    let insert_at = names.len().min(1);
    names.splice(insert_at..insert_at, latent);

    Ok(json_response(200, json!(names)))
}

async fn webui_vaes(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let auto_url = append_endpoint_path(&url, "sdapi/v1/sd-vae")?;
    let forge_url = append_endpoint_path(&url, "sdapi/v1/sd-modules")?;

    let request = |target: Url| {
        client
            .get(target)
            .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
            .send()
    };

    let results = futures_util::future::join_all([request(auto_url), request(forge_url)]).await;

    for result in results {
        let response = match result {
            Ok(response) if response.status().is_success() => response,
            _ => continue,
        };

        let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
            .map_err(invalid_json)?;

        let Some(array) = value.as_array() else {
            continue;
        };

        let names = array
            .iter()
            .filter_map(|item| item.get("model_name").and_then(Value::as_str))
            .map(|value| value.to_string())
            .collect::<Vec<_>>();

        return Ok(json_response(200, json!(names)));
    }

    Err(DomainError::InternalError(
        "SD WebUI returned an error.".to_string(),
    ))
}

async fn webui_samplers(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let samplers_url = append_endpoint_path(&url, "sdapi/v1/samplers")?;

    let response = client
        .get(samplers_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD WebUI returned an error.".to_string(),
        ));
    }

    let names = serde_json::from_slice::<Vec<NamedItem>>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?
        .into_iter()
        .map(|item| item.name)
        .collect::<Vec<_>>();

    Ok(json_response(200, json!(names)))
}

async fn webui_schedulers(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let schedulers_url = append_endpoint_path(&url, "sdapi/v1/schedulers")?;

    let response = client
        .get(schedulers_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD WebUI returned an error.".to_string(),
        ));
    }

    let names = serde_json::from_slice::<Vec<NamedItem>>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?
        .into_iter()
        .map(|item| item.name)
        .collect::<Vec<_>>();

    Ok(json_response(200, json!(names)))
}

async fn webui_models(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let models_url = append_endpoint_path(&url, "sdapi/v1/sd-models")?;

    let response = client
        .get(models_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD WebUI returned an error.".to_string(),
        ));
    }

    let models = serde_json::from_slice::<Vec<TitleItem>>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?
        .into_iter()
        .map(|item| {
            let title = item.title;
            json!({ "value": &title, "text": &title })
        })
        .collect::<Vec<_>>();

    Ok(json_response(200, json!(models)))
}

async fn webui_get_model(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    let options_url = append_endpoint_path(&url, "sdapi/v1/options")?;

    let response = client
        .get(options_url)
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?;

    let name = value
        .get("sd_model_checkpoint")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    Ok(text(200, name))
}

async fn webui_set_model(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
    mut cancel: watch::Receiver<bool>,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");
    let model = require_string(body, "model")?;
    let client = user_endpoint_client(http_clients, &url)?;

    let options_url = append_endpoint_path(&url, "sdapi/v1/options")?;

    let response = client
        .post(options_url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .json(&json!({ "sd_model_checkpoint": model }))
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD WebUI returned an error.".to_string(),
        ));
    }

    let progress_url = append_endpoint_path(&url, "sdapi/v1/progress")?;

    const MAX_ATTEMPTS: usize = 10;
    const CHECK_INTERVAL: Duration = Duration::from_millis(2000);

    for _ in 0..MAX_ATTEMPTS {
        if *cancel.borrow() {
            return Err(DomainError::generation_cancelled_by_user());
        }

        let progress_fut = client
            .get(progress_url.clone())
            .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
            .send();

        let response = tokio::select! {
            res = progress_fut => res.map_err(upstream::request_failure)?,
            changed = cancel.changed() => {
                let _ = changed;
                return Err(DomainError::generation_cancelled_by_user());
            }
        };

        let progress =
            serde_json::from_slice::<ProgressState>(&upstream::read_body(response).await?)
                .map_err(invalid_json)?;

        if progress.progress == 0.0 && progress.state.job_count == 0 {
            break;
        }

        tokio::select! {
            _ = sleep(CHECK_INTERVAL) => {},
            changed = cancel.changed() => {
                let _ = changed;
                return Err(DomainError::generation_cancelled_by_user());
            }
        }
    }

    Ok(empty(200))
}

async fn webui_generate(
    http_clients: &Arc<HttpClientPool>,
    mut body: Value,
    mut cancel: watch::Receiver<bool>,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(&body, "url")?;
    let auth = optional_string(&body, "auth");
    let client = user_endpoint_client(http_clients, &url)?;

    // Forge compatibility: try to remove forge_additional_modules if remote is not Forge.
    if let Ok(options_url) = append_endpoint_path(&url, "sdapi/v1/options") {
        let options_result = client
            .get(options_url)
            .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
            .send()
            .await;

        if let Ok(response) = options_result
            && response.status().is_success()
            && let Ok(value) = response.json::<Value>().await
        {
            let is_forge = value.get("forge_preset").is_some();
            if !is_forge {
                unset_override_settings_forge_additional_modules(&mut body);
            }
        }
    }

    let txt2img_url = append_endpoint_path(&url, "sdapi/v1/txt2img")?;

    let request_fut = client
        .post(txt2img_url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .json(&body)
        .send();

    let response = tokio::select! {
        res = request_fut => res.map_err(upstream::request_failure)?,
        changed = cancel.changed() => {
            let _ = changed;

            if *cancel.borrow() {
                let interrupt_url = append_endpoint_path(&url, "sdapi/v1/interrupt")?;
                let _ = client
                    .post(interrupt_url)
                    .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
                    .send()
                    .await;
                return Err(DomainError::generation_cancelled_by_user());
            }

            return Err(DomainError::generation_cancelled_by_user());
        }
    };

    if !response.status().is_success() {
        let text = response
            .text()
            .await
            .unwrap_or_else(|_| "SD WebUI returned an error.".to_string());
        return Err(DomainError::InternalError(format!(
            "SD WebUI returned an error: {}",
            text.trim()
        )));
    }

    let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?;

    Ok(json_response(200, value))
}

async fn comfy_ping(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "system_stats")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .get(target)
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "ComfyUI returned an error.".to_string(),
        ));
    }

    Ok(empty(200))
}

async fn comfy_object_info(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<Value, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "object_info")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .get(target)
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "ComfyUI returned an error.".to_string(),
        ));
    }

    serde_json::from_slice::<Value>(&upstream::read_body(response).await?).map_err(invalid_json)
}

fn json_pointer<'a>(value: &'a Value, pointer: &str) -> Result<&'a Value, DomainError> {
    value.pointer(pointer).ok_or_else(|| {
        DomainError::InternalError(format!("ComfyUI response missing field: {}", pointer))
    })
}

fn as_string_vec(value: &Value) -> Result<Vec<String>, DomainError> {
    let Some(array) = value.as_array() else {
        return Err(DomainError::InternalError("Expected array".to_string()));
    };

    Ok(array
        .iter()
        .filter_map(Value::as_str)
        .map(|value| value.to_string())
        .collect::<Vec<_>>())
}

async fn comfy_samplers(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let info = comfy_object_info(http_clients, body).await?;
    let value = json_pointer(&info, "/KSampler/input/required/sampler_name/0")?;
    Ok(json_response(200, json!(as_string_vec(value)?)))
}

async fn comfy_schedulers(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let info = comfy_object_info(http_clients, body).await?;
    let value = json_pointer(&info, "/KSampler/input/required/scheduler/0")?;
    Ok(json_response(200, json!(as_string_vec(value)?)))
}

async fn comfy_vaes(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let info = comfy_object_info(http_clients, body).await?;
    let value = json_pointer(&info, "/VAELoader/input/required/vae_name/0")?;
    Ok(json_response(200, json!(as_string_vec(value)?)))
}

async fn comfy_models(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let info = comfy_object_info(http_clients, body).await?;

    let ckpts = info
        .pointer("/CheckpointLoaderSimple/input/required/ckpt_name/0")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let unets = info
        .pointer("/UNETLoader/input/required/unet_name/0")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let ggufs = info
        .pointer("/UnetLoaderGGUF/input/required/unet_name/0")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut models = Vec::new();

    for item in ckpts {
        if let Some(name) = item.as_str() {
            models.push(json!({ "value": name, "text": name }));
        }
    }

    for item in unets {
        if let Some(name) = item.as_str() {
            models.push(json!({ "value": name, "text": format!("UNet: {}", name) }));
        }
    }

    for item in ggufs {
        if let Some(name) = item.as_str() {
            models.push(json!({ "value": name, "text": format!("GGUF: {}", name) }));
        }
    }

    for model in models.iter_mut() {
        let Some(text) = model
            .get("text")
            .and_then(Value::as_str)
            .map(|value| value.to_string())
        else {
            continue;
        };

        let pretty = text
            .rsplit_once('.')
            .map(|(stem, _)| stem)
            .unwrap_or(&text)
            .replace('_', " ");

        if let Some(map) = model.as_object_mut() {
            map.insert("text".to_string(), Value::String(pretty));
        }
    }

    Ok(json_response(200, json!(models)))
}

#[derive(Debug, Deserialize)]
struct ComfyPromptResponse {
    prompt_id: String,
}

async fn comfy_generate(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
    mut cancel: watch::Receiver<bool>,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let prompt = require_string(body, "prompt")?;

    let prompt_url = append_endpoint_path(&url, "prompt")?;
    let interrupt_url = append_endpoint_path(&url, "interrupt")?;

    let client = user_endpoint_client(http_clients, &url)?;

    let prompt_request = client
        .post(prompt_url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(prompt);

    let prompt_response = tokio::select! {
        res = prompt_request.send() => res.map_err(upstream::request_failure)?,
        changed = cancel.changed() => {
            let _ = changed;
            let _ = client.post(interrupt_url).send().await;
            return Err(DomainError::generation_cancelled_by_user());
        }
    };

    if !prompt_response.status().is_success() {
        let text = prompt_response
            .text()
            .await
            .unwrap_or_else(|_| "ComfyUI returned an error.".to_string());
        return Err(DomainError::InternalError(format!(
            "ComfyUI returned an error: {}",
            text.trim()
        )));
    }

    let prompt_json =
        serde_json::from_slice::<ComfyPromptResponse>(&upstream::read_body(prompt_response).await?)
            .map_err(invalid_json)?;
    let id = prompt_json.prompt_id;
    let history_url = append_endpoint_path(&url, &format!("history/{id}"))?;

    let item = loop {
        if *cancel.borrow() {
            let _ = client.post(interrupt_url.clone()).send().await;
            return Err(DomainError::generation_cancelled_by_user());
        }

        let history_request = client.get(history_url.clone());
        let history_response = tokio::select! {
            res = history_request.send() => res.map_err(upstream::request_failure)?,
            changed = cancel.changed() => {
                let _ = changed;
                let _ = client.post(interrupt_url.clone()).send().await;
                return Err(DomainError::generation_cancelled_by_user());
            }
        };

        if !history_response.status().is_success() {
            return Err(DomainError::InternalError(
                "ComfyUI returned an error.".to_string(),
            ));
        }

        let history =
            serde_json::from_slice::<Value>(&upstream::read_body(history_response).await?)
                .map_err(invalid_json)?;

        let Some(entry) = history.get(&id) else {
            tokio::select! {
                _ = sleep(Duration::from_millis(100)) => {},
                changed = cancel.changed() => {
                    let _ = changed;
                    let _ = client.post(interrupt_url.clone()).send().await;
                    return Err(DomainError::generation_cancelled_by_user());
                }
            }
            continue;
        };

        break entry.clone();
    };

    // If ComfyUI reports an execution error, surface the traceback text like upstream.
    if item
        .pointer("/status/status_str")
        .and_then(Value::as_str)
        .is_some_and(|status| status == "error")
    {
        let mut lines = Vec::new();

        if let Some(messages) = item.pointer("/status/messages").and_then(Value::as_array) {
            for message in messages {
                let Some(array) = message.as_array() else {
                    continue;
                };
                if array.len() < 2 {
                    continue;
                }
                if array[0].as_str() != Some("execution_error") {
                    continue;
                }

                let payload = &array[1];
                let node_type = payload
                    .get("node_type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let node_id = payload.get("node_id").and_then(Value::as_i64).unwrap_or(0);
                let exception_type = payload
                    .get("exception_type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let exception_message = payload
                    .get("exception_message")
                    .and_then(Value::as_str)
                    .unwrap_or("");

                let line = format!(
                    "{} [{}] {}: {}",
                    node_type, node_id, exception_type, exception_message
                )
                .trim()
                .to_string();

                if !line.is_empty() {
                    lines.push(line);
                }
            }
        }

        let detail = if lines.is_empty() {
            "ComfyUI generation did not succeed.".to_string()
        } else {
            format!(
                "ComfyUI generation did not succeed.\n\n{}",
                lines.join("\n")
            )
        };

        return Err(DomainError::InternalError(detail));
    }

    let outputs = item
        .get("outputs")
        .and_then(Value::as_object)
        .ok_or_else(|| DomainError::InternalError("ComfyUI did not return outputs.".to_string()))?;

    let mut image_info = None;

    for output in outputs.values() {
        if let Some(images) = output.get("images").and_then(Value::as_array)
            && let Some(first) = images.first()
        {
            image_info = Some(first.clone());
            break;
        }
    }

    if image_info.is_none() {
        for output in outputs.values() {
            if let Some(gifs) = output.get("gifs").and_then(Value::as_array)
                && let Some(first) = gifs.first()
            {
                image_info = Some(first.clone());
                break;
            }
        }
    }

    let Some(info) = image_info else {
        return Err(DomainError::InternalError(
            "ComfyUI did not return any recognizable outputs.".to_string(),
        ));
    };

    let filename = info
        .get("filename")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            DomainError::InternalError("ComfyUI output missing filename.".to_string())
        })?;
    let subfolder = info.get("subfolder").and_then(Value::as_str).unwrap_or("");
    let kind = info.get("type").and_then(Value::as_str).unwrap_or("output");

    let mut view_url = append_endpoint_path(&url, "view")?;
    view_url
        .query_pairs_mut()
        .append_pair("filename", filename)
        .append_pair("subfolder", subfolder)
        .append_pair("type", kind);

    let view_request = client.get(view_url);
    let view_response = tokio::select! {
        res = view_request.send() => res.map_err(upstream::request_failure)?,
        changed = cancel.changed() => {
            let _ = changed;
            return Err(DomainError::generation_cancelled_by_user());
        }
    };

    if !view_response.status().is_success() {
        return Err(DomainError::InternalError(
            "ComfyUI returned an error.".to_string(),
        ));
    }

    let bytes = upstream::read_body(view_response).await?;
    let format = Path::new(filename)
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("png")
        .to_lowercase();
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);

    Ok(json_response(
        200,
        json!({ "format": format, "data": encoded }),
    ))
}

async fn comfy_list_workflows(dir: &Path) -> Result<SdRouteResponse, DomainError> {
    let names = read_workflow_names(dir).await?;
    Ok(json_response(200, json!(names)))
}

async fn comfy_read_workflow(dir: &Path, body: &Value) -> Result<SdRouteResponse, DomainError> {
    let raw = require_string(body, "file_name")?;
    let sanitized = sanitize_filename(&raw);

    if sanitized.is_empty() {
        return Err(DomainError::InvalidData(
            "Invalid workflow filename".to_string(),
        ));
    }

    let mut path = dir.join(&sanitized);
    if !path.exists() {
        path = dir.join("Default_Comfy_Workflow.json");
    }

    let content = fs::read_to_string(&path)
        .await
        .map_err(|error| DomainError::InternalError(error.to_string()))?;

    Ok(json_response(200, Value::String(content)))
}

async fn comfy_save_workflow(dir: &Path, body: &Value) -> Result<SdRouteResponse, DomainError> {
    let raw = require_string(body, "file_name")?;
    let sanitized = sanitize_filename(&raw);

    if sanitized.is_empty() {
        return Err(DomainError::InvalidData(
            "Invalid workflow filename".to_string(),
        ));
    }

    let workflow = body
        .get("workflow")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let dest = dir.join(&sanitized);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|error| DomainError::InternalError(error.to_string()))?;
    }
    let temp_path = dir.join(format!(
        ".tauritavern-{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .await
        .map_err(|error| {
            DomainError::InternalError(format!(
                "Failed to create workflow temp file {}: {error}",
                temp_path.display()
            ))
        })?;
    let result = async {
        file.write_all(workflow.as_bytes()).await?;
        file.flush().await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&temp_path, &dest).await
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&temp_path).await;
    }
    result.map_err(|error| {
        DomainError::InternalError(format!(
            "Failed to save workflow {}: {error}",
            dest.display()
        ))
    })?;

    let names = read_workflow_names(dir).await?;
    Ok(json_response(200, json!(names)))
}

async fn comfy_delete_workflow(dir: &Path, body: &Value) -> Result<SdRouteResponse, DomainError> {
    let raw = require_string(body, "file_name")?;
    let sanitized = sanitize_filename(&raw);

    if sanitized.is_empty() {
        return Err(DomainError::InvalidData(
            "Invalid workflow filename".to_string(),
        ));
    }

    let path = dir.join(&sanitized);
    match fs::remove_file(&path).await {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(DomainError::InternalError(error.to_string())),
    }

    Ok(empty(200))
}

async fn comfy_rename_workflow(dir: &Path, body: &Value) -> Result<SdRouteResponse, DomainError> {
    let old_raw = require_string(body, "old_name")?;
    let new_raw = require_string(body, "new_name")?;

    let old_sanitized = sanitize_filename(&old_raw);
    let new_sanitized = sanitize_filename(&new_raw);

    if old_sanitized.is_empty() || new_sanitized.is_empty() {
        return Ok(text(400, "Invalid workflow filename"));
    }

    if !ensure_json_extension(&old_sanitized) || !ensure_json_extension(&new_sanitized) {
        return Ok(text(400, "Only JSON workflow files are allowed"));
    }

    let old_path = dir.join(&old_sanitized);
    let new_path = dir.join(&new_sanitized);

    if !old_path.exists() {
        return Ok(text(404, "Workflow not found"));
    }

    if new_path.exists() {
        return Ok(text(409, "A workflow with that name already exists"));
    }

    fs::rename(&old_path, &new_path)
        .await
        .map_err(|error| DomainError::InternalError(error.to_string()))?;

    Ok(empty(204))
}

async fn sdcpp_ping(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "v1/images/generations")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .request(reqwest::Method::OPTIONS, target)
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "stable-diffusion.cpp server returned an error.".to_string(),
        ));
    }

    Ok(empty(200))
}

async fn sdcpp_models(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "v1/models")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .get(target)
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "stable-diffusion.cpp server returned an error.".to_string(),
        ));
    }

    let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?;

    Ok(json_response(200, value))
}

fn maybe_insert(map: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    let Some(value) = value else {
        return;
    };

    if value.is_null() {
        return;
    }

    if value.as_str().is_some_and(|text| text.is_empty()) {
        return;
    }

    map.insert(key.to_string(), value.clone());
}

async fn sdcpp_generate(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
    mut cancel: watch::Receiver<bool>,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "sdapi/v1/txt2img")?;

    let mut payload = Map::new();
    for key in [
        "model",
        "prompt",
        "negative_prompt",
        "width",
        "height",
        "steps",
        "cfg_scale",
        "seed",
        "batch_size",
        "sampler_name",
        "scheduler",
    ] {
        maybe_insert(&mut payload, key, body.get(key));
    }
    if let Some(clip_skip) = optional_number_value(body, "clip_skip")?
        && clip_skip.as_f64().is_some_and(|clip_skip| clip_skip > 1.0)
    {
        payload.insert("clip_skip".to_string(), clip_skip);
    }

    let client = user_endpoint_client(http_clients, &url)?;
    let request = client
        .post(target)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&Value::Object(payload));

    let response = tokio::select! {
        res = request.send() => res.map_err(upstream::request_failure)?,
        changed = cancel.changed() => {
            let _ = changed;
            return Err(DomainError::generation_cancelled_by_user());
        }
    };

    if !response.status().is_success() {
        let text = response
            .text()
            .await
            .unwrap_or_else(|_| "stable-diffusion.cpp server returned an error.".to_string());
        return Err(DomainError::InternalError(format!(
            "stable-diffusion.cpp server returned an error: {}",
            text.trim()
        )));
    }

    let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?;

    Ok(json_response(200, value))
}

async fn nanogpt_request(
    http_clients: &HttpClientPool,
    request: &SdRouteRequest,
    mut cancel: watch::Receiver<bool>,
    api_base: &str,
) -> Result<SdRouteResponse, DomainError> {
    let api_key = match &request.credentials {
        SdRouteCredentials::NanoGpt { api_key } if !api_key.trim().is_empty() => api_key,
        _ => return Ok(text(400, "NanoGPT API key is required")),
    };
    // Keep cancellation active until the response body has finished downloading.
    let operation = async {
        let client = http_clients.client(HttpClientProfile::ImageGenerationNoRedirect)?;
        let models = request.path.trim().trim_start_matches('/') == "nanogpt/models";
        // These are the endpoints and payload used by SillyTavern's NanoGPT integration.
        let builder = if models {
            client.get(format!("{api_base}/models"))
        } else {
            client
                .post(format!("{api_base}/generate-image"))
                .json(&request.body)
        };
        let response = builder
            .header("x-api-key", api_key)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::USER_AGENT, "Mozilla/5.0")
            .send()
            .await
            .map_err(upstream::request_failure)?;
        if !response.status().is_success() {
            // Provider error bodies can include prompts or credentials; do not expose them.
            return Ok(text(
                500,
                format!(
                    "NanoGPT returned an error (HTTP {}).",
                    response.status().as_u16()
                ),
            ));
        }
        let data = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
            .map_err(invalid_json)?;
        if models {
            let entries: Vec<&Value> = match data.pointer("/models/image") {
                Some(Value::Object(models)) => models.values().collect(),
                Some(Value::Array(models)) => models.iter().collect(),
                _ => {
                    return Ok(text(
                        500,
                        "NanoGPT returned an invalid image model catalog.",
                    ));
                }
            };
            let mut options = Vec::with_capacity(entries.len());
            for entry in entries {
                let (Some(model), Some(name)) = (
                    entry.get("model").and_then(Value::as_str),
                    entry.get("name").and_then(Value::as_str),
                ) else {
                    return Ok(text(
                        500,
                        "NanoGPT returned an invalid image model catalog.",
                    ));
                };
                options.push(json!({ "value": model, "text": name }));
            }
            Ok(json_response(200, Value::Array(options)))
        } else {
            let Some(image) = data
                .pointer("/data/0/b64_json")
                .and_then(Value::as_str)
                .filter(|image| !image.is_empty())
            else {
                return Ok(text(500, "NanoGPT returned JSON without image data."));
            };
            Ok(json_response(200, json!({ "image": image })))
        }
    };
    if *cancel.borrow() {
        return Err(DomainError::generation_cancelled_by_user());
    }
    tokio::select! {
        result = operation => result,
        _ = cancel.changed() => Err(DomainError::generation_cancelled_by_user()),
    }
}

fn workers_ai_api_key(request: &SdRouteRequest) -> Result<&str, SdRouteResponse> {
    match &request.credentials {
        SdRouteCredentials::WorkersAi { api_key } => {
            let api_key = api_key.trim();
            if api_key.is_empty() {
                Err(text(400, "Cloudflare Workers AI API key is required"))
            } else {
                Ok(api_key)
            }
        }
        SdRouteCredentials::None | SdRouteCredentials::NanoGpt { .. } => {
            Err(text(400, "Cloudflare Workers AI API key is required"))
        }
    }
}

fn workers_ai_account(request: &SdRouteRequest) -> Result<WorkersAiAccount, SdRouteResponse> {
    let account_id = request
        .body
        .get("account_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    WorkersAiAccount::parse(account_id)
        .map_err(|_| text(400, "Cloudflare Workers AI account ID is required"))
}

fn required_body_string_response(
    body: &Value,
    key: &str,
    message: &str,
) -> Result<String, SdRouteResponse> {
    body.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
        .ok_or_else(|| text(400, message))
}

fn optional_number_value(body: &Value, key: &str) -> Result<Option<Value>, DomainError> {
    let Some(value) = body.get(key) else {
        return Ok(None);
    };

    if value.is_null() || value.as_str().is_some_and(|text| text.trim().is_empty()) {
        return Ok(None);
    }

    if value.is_number() {
        return Ok(Some(value.clone()));
    }

    let Some(text) = value.as_str().map(str::trim) else {
        return Err(DomainError::InvalidData(format!(
            "Invalid numeric field: {key}"
        )));
    };

    let number = text.parse::<f64>().map_err(|error| {
        DomainError::InvalidData(format!("Invalid numeric field {key}: {error}"))
    })?;
    let number = Number::from_f64(number)
        .ok_or_else(|| DomainError::InvalidData(format!("Invalid numeric field: {key}")))?;

    Ok(Some(Value::Number(number)))
}

fn optional_nonnegative_number_value(
    body: &Value,
    key: &str,
) -> Result<Option<Value>, DomainError> {
    let Some(value) = optional_number_value(body, key)? else {
        return Ok(None);
    };

    if value.as_f64().is_some_and(|number| number >= 0.0) {
        Ok(Some(value))
    } else {
        Ok(None)
    }
}

fn maybe_insert_number(
    payload: &mut Map<String, Value>,
    target_key: &str,
    body: &Value,
    body_key: &str,
) -> Result<(), DomainError> {
    if let Some(value) = optional_number_value(body, body_key)? {
        payload.insert(target_key.to_string(), value);
    }
    Ok(())
}

fn maybe_insert_nonnegative_number(
    payload: &mut Map<String, Value>,
    target_key: &str,
    body: &Value,
    body_key: &str,
) -> Result<(), DomainError> {
    if let Some(value) = optional_nonnegative_number_value(body, body_key)? {
        payload.insert(target_key.to_string(), value);
    }
    Ok(())
}

fn form_text_value(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(value) => value.to_string(),
        _ => value.to_string(),
    }
}

fn workers_ai_multipart_form(payload: &Map<String, Value>) -> reqwest::multipart::Form {
    let mut form = reqwest::multipart::Form::new();
    for (key, value) in payload {
        form = form.text(key.clone(), form_text_value(value));
    }
    form
}

async fn workers_ai_models(
    http_clients: &Arc<HttpClientPool>,
    request: &SdRouteRequest,
) -> Result<SdRouteResponse, DomainError> {
    let api_key = match workers_ai_api_key(request) {
        Ok(api_key) => api_key,
        Err(response) => return Ok(response),
    };
    let account = match workers_ai_account(request) {
        Ok(account) => account,
        Err(response) => return Ok(response),
    };

    let client = http_clients.client(HttpClientProfile::ProviderMetadata)?;
    let models = fetch_workers_ai_models(&client, api_key, &account, "Text-to-Image", 1000)
        .await?
        .into_iter()
        .map(|model| {
            let name = workers_ai_model_name(&model)?.to_string();
            Ok(json!({ "value": &name, "text": &name }))
        })
        .collect::<Result<Vec<_>, DomainError>>()?;

    Ok(json_response(200, json!(models)))
}

async fn workers_ai_generate(
    http_clients: &Arc<HttpClientPool>,
    request: &SdRouteRequest,
    mut cancel: watch::Receiver<bool>,
) -> Result<SdRouteResponse, DomainError> {
    let api_key = match workers_ai_api_key(request) {
        Ok(api_key) => api_key,
        Err(response) => return Ok(response),
    };
    let account = match workers_ai_account(request) {
        Ok(account) => account,
        Err(response) => return Ok(response),
    };
    let model = match required_body_string_response(
        &request.body,
        "model",
        "Cloudflare Workers AI model is required",
    ) {
        Ok(model) => model,
        Err(response) => return Ok(response),
    };
    let prompt = match required_body_string_response(
        &request.body,
        "prompt",
        "Cloudflare Workers AI prompt is required",
    ) {
        Ok(prompt) => prompt,
        Err(response) => return Ok(response),
    };

    let mut payload = Map::new();
    payload.insert("prompt".to_string(), Value::String(prompt));
    if let Some(negative_prompt) = request
        .body
        .get("negative_prompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        payload.insert(
            "negative_prompt".to_string(),
            Value::String(negative_prompt.to_string()),
        );
    }
    maybe_insert_number(&mut payload, "width", &request.body, "width")?;
    maybe_insert_number(&mut payload, "height", &request.body, "height")?;
    maybe_insert_number(&mut payload, "num_steps", &request.body, "steps")?;
    maybe_insert_number(&mut payload, "guidance", &request.body, "scale")?;
    maybe_insert_nonnegative_number(&mut payload, "seed", &request.body, "seed")?;

    let target = account.ai_url(&format!("run/{}", model.trim_start_matches('/')))?;
    let client = http_clients.client(HttpClientProfile::ImageGeneration)?;
    let mut builder = client
        .post(target)
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {api_key}"));

    if model.contains("flux-2") {
        builder = builder.multipart(workers_ai_multipart_form(&payload));
    } else {
        builder = builder
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&Value::Object(payload));
    }

    let response = tokio::select! {
        res = builder.send() => res.map_err(upstream::request_failure)?,
        changed = cancel.changed() => {
            let _ = changed;
            return Err(DomainError::generation_cancelled_by_user());
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().await.unwrap_or_else(|_| status.to_string());
        return Ok(text(
            500,
            format!("Cloudflare Workers AI returned an error: {}", detail.trim()),
        ));
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();

    if content_type.contains("application/json") {
        let data = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
            .map_err(invalid_json)?;
        let image = data
            .pointer("/result/image")
            .or_else(|| data.get("image"))
            .and_then(Value::as_str)
            .ok_or_else(|| {
                DomainError::InternalError(
                    "Cloudflare Workers AI returned JSON without image data.".to_string(),
                )
            })?;

        return Ok(json_response(
            200,
            json!({ "format": "png", "image": image }),
        ));
    }

    let bytes = upstream::read_body(response).await?;
    let image = base64::engine::general_purpose::STANDARD.encode(bytes);

    Ok(json_response(
        200,
        json!({ "format": "png", "image": image }),
    ))
}

async fn drawthings_ping(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .head(target)
        .send()
        .await
        .map_err(upstream::request_failure)?;

    if !response.status().is_success() {
        return Err(DomainError::InternalError(
            "SD DrawThings API returned an error.".to_string(),
        ));
    }

    Ok(empty(200))
}

async fn drawthings_get_field(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
    field: &str,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let target = append_endpoint_path(&url, "")?;

    let client = user_endpoint_client(http_clients, &url)?;
    let response = client
        .get(target)
        .send()
        .await
        .map_err(upstream::request_failure)?;

    let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?;

    let field_value = value
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(text(200, field_value))
}

async fn drawthings_generate(
    http_clients: &Arc<HttpClientPool>,
    body: &Value,
    mut cancel: watch::Receiver<bool>,
) -> Result<SdRouteResponse, DomainError> {
    let url = require_string(body, "url")?;
    let auth = optional_string(body, "auth");

    let target = append_endpoint_path(&url, "sdapi/v1/txt2img")?;

    let mut cloned = body.clone();
    if let Some(map) = cloned.as_object_mut() {
        map.remove("url");
        map.remove("auth");
    }

    let client = user_endpoint_client(http_clients, &url)?;
    let request = client
        .post(target)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::AUTHORIZATION, basic_auth_header(&auth))
        .json(&cloned);

    let response = tokio::select! {
        res = request.send() => res.map_err(upstream::request_failure)?,
        changed = cancel.changed() => {
            let _ = changed;
            return Err(DomainError::generation_cancelled_by_user());
        }
    };

    if !response.status().is_success() {
        let text = response
            .text()
            .await
            .unwrap_or_else(|_| "SD DrawThings API returned an error.".to_string());
        return Err(DomainError::InternalError(format!(
            "SD DrawThings API returned an error: {}",
            text.trim()
        )));
    }

    let value = serde_json::from_slice::<Value>(&upstream::read_body(response).await?)
        .map_err(invalid_json)?;

    Ok(json_response(200, value))
}

#[cfg(test)]
mod nanogpt_tests;

#[cfg(test)]
mod tests {
    use super::optional_nonnegative_number_value;
    use serde_json::json;
    use tt_domain::models::endpoint_url::http_origin;
    use tt_ports::repositories::stable_diffusion_repository::{
        SdRouteCredentials, SdRouteRequest, StableDiffusionRepository,
    };
    use tt_ports::user_endpoint_access::UserEndpointGrantRuntime;

    #[tokio::test]
    async fn servers_the_page_names_need_approval() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let repository = super::HttpStableDiffusionRepository::new(
            super::Arc::new(super::HttpClientPool::new("TauriTavern/test")),
            temp.path().to_path_buf(),
        );
        for path in ["ping", "comfy/ping", "sdcpp/ping", "drawthings/ping"] {
            let (_cancel, cancel) = super::watch::channel(false);
            let request = SdRouteRequest {
                path: path.to_string(),
                body: json!({ "url": "http://127.0.0.1:9" }),
                credentials: SdRouteCredentials::None,
            };
            let error = repository.handle(request, cancel).await.unwrap_err();
            assert!(
                error.to_string().contains("requires approval"),
                "{path}: {error}"
            );
        }
    }

    #[tokio::test]
    async fn comfy_generation_queries_only_its_prompt_and_returns_the_image() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/comfy", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for (target, body) in [
                ("POST /comfy/prompt ", r#"{"prompt_id":"current"}"#),
                (
                    "GET /comfy/history/current ",
                    r#"{"current":{"outputs":{"text":{"text":["ignored"]},"image":{"images":[{"filename":"current.png"}]}}}}"#,
                ),
                ("GET /comfy/view?filename=current.png&", "image-bytes"),
            ] {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = BufReader::new(socket);
                let mut line = String::new();
                socket.read_line(&mut line).await.unwrap();
                assert!(line.starts_with(target), "Unexpected request: {line}");
                let mut content_length = 0;
                loop {
                    line.clear();
                    assert_ne!(socket.read_line(&mut line).await.unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(length) = line.to_ascii_lowercase().strip_prefix("content-length:")
                    {
                        content_length = length.trim().parse::<usize>().unwrap();
                    }
                }
                socket
                    .read_exact(&mut vec![0; content_length])
                    .await
                    .unwrap();
                socket
                    .get_mut()
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        });

        let pool = super::Arc::new(super::HttpClientPool::new("TauriTavern/test"));
        pool.allow_user_endpoints(&[http_origin(&url.parse().unwrap()).unwrap()]);
        let (_cancel, cancel) = super::watch::channel(false);
        let result = super::comfy_generate(&pool, &json!({ "url": url, "prompt": "{}" }), cancel)
            .await
            .unwrap();
        server.await.unwrap();
        assert_eq!(result.status, 200);
        assert_eq!(
            result.body,
            json!({ "format": "png", "data": "aW1hZ2UtYnl0ZXM=" })
        );
    }

    #[tokio::test]
    async fn comfy_workflow_save_replaces_file_and_preserves_directory_on_failure() {
        use std::io::Read;

        let temp = tempfile::tempdir().expect("create temp dir");
        let body = json!({ "file_name": "workflow.json", "workflow": "old" });
        super::comfy_save_workflow(temp.path(), &body)
            .await
            .unwrap();
        let target = temp.path().join("workflow.json");
        let mut old_file = std::fs::File::open(&target).unwrap();

        let body = json!({ "file_name": "workflow.json", "workflow": "new" });
        super::comfy_save_workflow(temp.path(), &body)
            .await
            .unwrap();
        let mut old_contents = String::new();
        old_file.read_to_string(&mut old_contents).unwrap();
        assert_eq!(old_contents, "old");
        assert_eq!(tokio::fs::read(&target).await.unwrap(), b"new");
        drop(old_file);

        tokio::fs::remove_file(&target).await.unwrap();
        tokio::fs::create_dir(&target).await.unwrap();
        super::comfy_save_workflow(temp.path(), &body)
            .await
            .unwrap_err();
        assert!(target.is_dir());
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[test]
    fn workers_ai_seed_omits_negative_values() {
        let body = json!({ "seed": -1 });

        assert_eq!(
            optional_nonnegative_number_value(&body, "seed").expect("read seed"),
            None
        );
    }
}
