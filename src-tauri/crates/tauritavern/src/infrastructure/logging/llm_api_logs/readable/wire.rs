use std::borrow::Cow;

use serde_json::{Map, Value};

pub fn format_endpoint(base_url: &str, endpoint_path: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    let path = endpoint_path.trim();
    let joined = match (base.is_empty(), path.is_empty()) {
        (true, true) => String::new(),
        (false, true) => base.to_string(),
        (true, false) => path.to_string(),
        (false, false) if path.starts_with('/') => format!("{base}{path}"),
        (false, false) => format!("{base}/{path}"),
    };

    let Ok(mut url) = reqwest::Url::parse(&joined) else {
        return joined;
    };

    let _ = url.set_username("");
    let _ = url.set_password(None);

    let formatted = url.to_string();
    if path.is_empty() {
        formatted.trim_end_matches('/').to_string()
    } else {
        formatted
    }
}

pub fn pretty_json(value: &Value) -> String {
    format!("{value:#}")
}

pub fn extract_model(payload: &Value) -> Option<String> {
    payload
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Replaces inline media with type/size markers.
pub fn wire_log_payload(payload: Cow<'_, Value>) -> Cow<'_, Value> {
    if !contains_inline_media(&payload) {
        return payload;
    }

    match payload {
        Cow::Borrowed(value) => Cow::Owned(copy_for_log(value, None)),
        Cow::Owned(mut value) => {
            redact_inline_media(&mut value, None);
            Cow::Owned(value)
        }
    }
}

pub(super) fn parse_media_marker(value: &str) -> Option<(&str, usize)> {
    let body = value
        .strip_prefix("<inline media omitted; mime=")?
        .strip_suffix('>')?;
    let (mime_type, len_str) = body.split_once("; base64_chars=")?;
    if mime_type.is_empty() {
        return None;
    }
    let data_len = len_str.parse::<usize>().ok()?;
    Some((mime_type, data_len))
}

pub(super) fn data_url_media(value: &str) -> Option<(&str, usize)> {
    let body = value.strip_prefix("data:")?;
    let (metadata, data) = body.split_once(',')?;
    let mime_type = metadata.strip_suffix(";base64")?.trim();
    if mime_type.is_empty() || data.is_empty() {
        return None;
    }
    Some((mime_type, data.len()))
}

fn contains_inline_media(value: &Value) -> bool {
    match value {
        Value::String(text) => data_url_media(text).is_some(),
        Value::Array(values) => values.iter().any(contains_inline_media),
        Value::Object(object) => {
            inline_media(object).is_some()
                || input_audio_media(object).is_some()
                || object.values().any(contains_inline_media)
        }
        _ => false,
    }
}

// Don't clone a borrowed base64 string only to replace it immediately. Carry
// the parent's input_audio marker down so unrelated format/data pairs survive.
fn copy_for_log(value: &Value, audio_marker: Option<String>) -> Value {
    match value {
        Value::String(text) => match data_url_media(text) {
            Some((mime, len)) => Value::String(media_marker(mime, len)),
            None => value.clone(),
        },
        Value::Array(values) => {
            Value::Array(values.iter().map(|item| copy_for_log(item, None)).collect())
        }
        Value::Object(object) => {
            let mut marker = data_marker(object, audio_marker);
            let mut copy = Map::with_capacity(object.len());
            for (key, item) in object {
                let field = match key.as_str() {
                    "data" => marker
                        .take()
                        .map(Value::String)
                        .unwrap_or_else(|| copy_for_log(item, None)),
                    "input_audio" => copy_for_log(item, input_audio_marker(object)),
                    _ => copy_for_log(item, None),
                };
                copy.insert(key.clone(), field);
            }
            Value::Object(copy)
        }
        _ => value.clone(),
    }
}

fn redact_inline_media(value: &mut Value, audio_marker: Option<String>) {
    match value {
        Value::String(text) => {
            if let Some((mime_type, data_len)) = data_url_media(text) {
                *text = media_marker(mime_type, data_len);
            }
        }
        Value::Array(values) => {
            for value in values {
                redact_inline_media(value, None);
            }
        }
        Value::Object(object) => {
            if let Some(marker) = data_marker(object, audio_marker) {
                object.insert("data".to_string(), Value::String(marker));
            }
            let mut audio = input_audio_marker(object);
            for (key, value) in object {
                let marker = if key == "input_audio" {
                    audio.take()
                } else {
                    None
                };
                redact_inline_media(value, marker);
            }
        }
        _ => {}
    }
}

fn input_audio_marker(object: &Map<String, Value>) -> Option<String> {
    input_audio_media(object).map(|(mime, len)| media_marker(&mime, len))
}

fn data_marker(object: &Map<String, Value>, audio_marker: Option<String>) -> Option<String> {
    // Preserve the order of redaction for mixed formats: input_audio first,
    // then any explicit MIME type on the same object.
    match inline_media(object) {
        Some((mime, len)) => Some(media_marker(
            mime,
            audio_marker.as_ref().map_or(len, String::len),
        )),
        None => audio_marker,
    }
}

fn inline_media(object: &Map<String, Value>) -> Option<(&str, usize)> {
    let data = object
        .get("data")?
        .as_str()
        .filter(|data| !data.is_empty())?;
    let mime_type = ["media_type", "mime_type", "mimeType"]
        .iter()
        .find_map(|key| object.get(*key).and_then(Value::as_str))?;
    Some((mime_type, data.len()))
}

fn input_audio_media(object: &Map<String, Value>) -> Option<(String, usize)> {
    let audio = object.get("input_audio")?.as_object()?;
    let data = audio
        .get("data")?
        .as_str()
        .filter(|data| !data.is_empty())?;
    let format = audio
        .get("format")?
        .as_str()
        .map(str::trim)
        .filter(|format| !format.is_empty())?;
    let mime = if format.contains('/') {
        format.to_string()
    } else {
        format!("audio/{format}")
    };
    Some((mime, data.len()))
}

fn media_marker(mime_type: &str, data_len: usize) -> String {
    format!("<inline media omitted; mime={mime_type}; base64_chars={data_len}>")
}
