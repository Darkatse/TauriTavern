use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use uuid::Uuid;

use super::{ApplicationError, SettingsService, SillyTavernSettingsResponseDto};
use crate::services::host_resource_service::HostResourceService;

const MIN_SCRIPT_BYTES: usize = 16_384;

#[derive(Serialize)]
struct StartupSettingsDto {
    #[serde(flatten)]
    response: SillyTavernSettingsResponseDto,
    #[serde(rename = "deferredScripts")]
    scripts: Vec<DeferredScript>,
}

#[derive(Serialize)]
struct DeferredScript {
    path: Vec<usize>,
    key: String,
    #[serde(rename = "byteLength")]
    byte_length: usize,
}

impl SettingsService {
    /// Only the first-party startup reader can reconstruct the projected wire format.
    /// The upstream route, snapshot files and revision all describe the full settings.
    pub async fn get_startup_settings(
        &self,
        resources: &HostResourceService,
    ) -> Result<Vec<u8>, ApplicationError> {
        let page = resources.startup_page();
        let mut response = self.build_sillytavern_settings_response().await?;
        let (bytes, sources) = tokio::task::spawn_blocking(move || {
            let (scripts, sources) = project(&mut response.settings);
            serde_json::to_vec(&StartupSettingsDto { response, scripts })
                .map(|bytes| (bytes, sources))
        })
        .await
        .map_err(|error| ApplicationError::InternalError(error.to_string()))?
        .map_err(|error| {
            ApplicationError::InternalError(format!("Failed to encode startup settings: {error}"))
        })?;
        let script_count = sources.len();
        let script_bytes = sources.values().map(Vec::len).sum::<usize>();
        resources.publish_startup_scripts(page, sources)?;
        tracing::info!(
            script_count,
            script_bytes,
            "Published startup script resources"
        );
        Ok(bytes)
    }

    /// Append the immutable JSON string, including its quotes and escapes. The
    /// repository checks each frame limit and offset just as for an IPC chunk.
    pub async fn append_startup_script(
        &self,
        resources: &HostResourceService,
        session_id: &str,
        mut offset: u64,
        key: &str,
        max_frame_bytes: usize,
    ) -> Result<u64, ApplicationError> {
        if max_frame_bytes < 4 {
            return Err(ApplicationError::ValidationError(
                "Invalid settings frame limit".into(),
            ));
        }
        let bytes = resources.startup_script(key).ok_or_else(|| {
            ApplicationError::NotFound("Saved script source expired; reload settings".into())
        })?;
        for chunk in bytes.chunks(max_frame_bytes) {
            offset = self.append_commit(session_id, offset, chunk).await?;
        }
        Ok(offset)
    }
}

// Borrow only the fields that identify a script. Unknown shapes are
// ordinary extension data and travel unchanged, including arbitrary JSON escapes.
#[derive(Deserialize)]
struct Settings<'a> {
    #[serde(borrow)]
    extension_settings: Extensions<'a>,
}

#[derive(Deserialize)]
struct Extensions<'a> {
    #[serde(borrow)]
    tavern_helper: Helper<'a>,
}

#[derive(Deserialize)]
struct Helper<'a> {
    #[serde(borrow)]
    script: Folder<'a>,
}

#[derive(Deserialize)]
struct Folder<'a> {
    #[serde(borrow)]
    scripts: Vec<Script<'a>>,
}

#[derive(Deserialize)]
struct Script<'a> {
    #[serde(rename = "type", borrow)]
    kind: &'a str,
    enabled: Option<bool>,
    #[serde(borrow)]
    content: Option<&'a RawValue>,
    #[serde(borrow)]
    scripts: Option<Vec<Script<'a>>>,
}

fn deferred_scripts<'a>(
    scripts: &[Script<'a>],
    path: &mut Vec<usize>,
    found: &mut Vec<(Vec<usize>, &'a str)>,
) {
    for (index, script) in scripts.iter().enumerate() {
        path.push(index);
        match script.kind {
            "folder" => {
                if let Some(children) = &script.scripts {
                    deferred_scripts(children, path, found);
                }
            }
            "script" => {
                // Keep inline assets inside the original source. Replacing a URL
                // in executable text would change what the extension observes.
                if let Some(content) = script.content.map(RawValue::get)
                    && content.starts_with('"')
                    && content.len() >= MIN_SCRIPT_BYTES + 2
                    && (script.enabled == Some(false)
                        || (script.enabled == Some(true) && content.contains("data:")))
                {
                    found.push((path.clone(), content));
                }
            }
            _ => {}
        }
        path.pop();
    }
}

fn project(settings: &mut String) -> (Vec<DeferredScript>, HashMap<String, Vec<u8>>) {
    let mut scripts = Vec::new();
    let mut sources = HashMap::new();
    let Ok(parsed) = serde_json::from_str::<Settings<'_>>(settings) else {
        return (scripts, sources);
    };
    let mut found = Vec::new();
    deferred_scripts(
        &parsed.extension_settings.tavern_helper.script.scripts,
        &mut Vec::new(),
        &mut found,
    );
    if found.is_empty() {
        return (scripts, sources);
    }

    // Each borrowed RawValue is an exact substring of this input. Splice in
    // document order so every other byte, even an unpaired surrogate, survives.
    let mut projected = String::new();
    let mut cursor = 0;
    for (path, raw) in found {
        let start = raw.as_ptr() as usize - settings.as_ptr() as usize;
        projected.push_str(&settings[cursor..start]);
        projected.push_str("null");
        cursor = start + raw.len();
        let key = Uuid::new_v4().simple().to_string();
        sources.insert(key.clone(), raw.as_bytes().to_vec());
        scripts.push(DeferredScript {
            path,
            key,
            byte_length: raw.len(),
        });
    }
    projected.push_str(&settings[cursor..]);
    *settings = projected;
    (scripts, sources)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_script_projection_preserves_arbitrary_content_and_extension_fields() {
        let source = r#"{"extension_settings":{"tavern_helper":{"script":{"scripts":[{"type":"script","enabled":true,"id":"duplicate","content":"ACTIVE"},{"type":"folder","scripts":[{"type":"script","enabled":false,"id":"duplicate","content":"DISABLED","extra":{"z":-0.0,"a":"\ud800"}},{"type":"script","enabled":false,"content":"small"}]}]}},"other":{"content":"DISABLED"}}}"#;
        let image = "data:image/png;base64,".to_owned() + &"QUJD".repeat(6_000);
        let raw = format!(r#""\uFEFF{image}\"\\\ud800""#);
        let mut settings = source
            .replace("ACTIVE", &image)
            .replace(r#""DISABLED""#, &raw);
        let original = settings.clone();
        let (scripts, sources) = project(&mut settings);
        let active = format!(r#""{image}""#);
        assert_eq!(scripts.len(), 2);
        assert_eq!(scripts[0].path, [0]);
        assert_eq!(scripts[1].path, [1, 0]);
        assert_eq!(sources[&scripts[0].key], active.as_bytes());
        assert_eq!(sources[&scripts[1].key], raw.as_bytes());
        assert_eq!(
            settings,
            original
                .replacen(&active, "null", 1)
                .replacen(&raw, "null", 1)
        );
    }
}
