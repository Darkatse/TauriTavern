use async_trait::async_trait;
use chrono::{DateTime, Datelike, Timelike, Utc};
use serde_json::{Number, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::fs;
use tokio::sync::{MappedMutexGuard, Mutex, MutexGuard};

use crate::file_system::{list_files_with_extension, read_json_file, write_json_file};
use tt_domain::errors::DomainError;
use tt_domain::models::group::Group;
use tt_ports::repositories::group_repository::GroupRepository;

/// File-based implementation of the GroupRepository
pub struct FileGroupRepository {
    /// Directory where group files are stored
    groups_dir: PathBuf,

    /// Directory where group chat files are stored
    group_chats_dir: PathBuf,

    /// `None` means unloaded; an empty map is a loaded, empty directory.
    cache: Mutex<Option<HashMap<String, Group>>>,
}

impl FileGroupRepository {
    /// Create a new FileGroupRepository
    pub fn new(groups_dir: PathBuf, group_chats_dir: PathBuf) -> Self {
        Self {
            groups_dir,
            group_chats_dir,
            cache: Mutex::new(None),
        }
    }

    /// Format a timestamp as a human-readable date string
    fn format_timestamp(&self, timestamp: i64) -> String {
        let dt = DateTime::<Utc>::from_timestamp(timestamp / 1000, 0).unwrap_or_else(Utc::now);
        format!(
            "{}-{}-{} @{}h {}m {}s {}ms",
            dt.year(),
            dt.month(),
            dt.day(),
            dt.hour(),
            dt.minute(),
            dt.second(),
            dt.timestamp_subsec_millis()
        )
    }

    /// Get the file path for a group
    fn get_group_file_path(&self, id: &str) -> PathBuf {
        self.groups_dir.join(format!("{}.json", id))
    }

    /// Hold the same guard through loading, access and any manifest mutation so
    /// a concurrent clear cannot split the operation or be undone by a late fill.
    async fn lock_groups(
        &self,
    ) -> Result<MappedMutexGuard<'_, HashMap<String, Group>>, DomainError> {
        let cache = match MutexGuard::try_map(self.cache.lock().await, Option::as_mut) {
            Ok(groups) => return Ok(groups),
            Err(cache) => cache,
        };

        tracing::debug!("Initializing group cache");
        if !self.groups_dir.exists() {
            fs::create_dir_all(&self.groups_dir).await.map_err(|e| {
                tracing::error!("Failed to create groups directory: {}", e);
                DomainError::InternalError(format!("Failed to create groups directory: {}", e))
            })?;
        }

        if !self.group_chats_dir.exists() {
            fs::create_dir_all(&self.group_chats_dir)
                .await
                .map_err(|e| {
                    tracing::error!("Failed to create group chats directory: {}", e);
                    DomainError::InternalError(format!(
                        "Failed to create group chats directory: {}",
                        e
                    ))
                })?;
        }

        let group_files = list_files_with_extension(&self.groups_dir, "json").await?;
        let chat_files = list_files_with_extension(&self.group_chats_dir, "jsonl").await?;
        let mut groups = HashMap::with_capacity(group_files.len());
        for file_path in group_files {
            match self.load_group_with_metadata(&file_path, &chat_files).await {
                Ok(group) => {
                    groups.insert(group.id.clone(), group);
                }
                Err(e) => {
                    tracing::error!(
                        target: tt_contracts::observability::USER_VISIBLE_ERROR,
                        "Failed to load group from {:?}: {}",
                        file_path,
                        e
                    );
                }
            }
        }

        tracing::debug!("Group cache initialized with {} groups", groups.len());
        Ok(MutexGuard::map(cache, |cache| cache.insert(groups)))
    }

    /// Load a group from a file and add metadata
    async fn load_group_with_metadata(
        &self,
        file_path: &Path,
        chat_files: &[PathBuf],
    ) -> Result<Group, DomainError> {
        // Read the group file
        let mut group = read_group_manifest_compat(file_path).await?;

        // Get file stats for metadata
        let metadata = fs::metadata(file_path).await.map_err(|e| {
            tracing::error!("Failed to get metadata for {:?}: {}", file_path, e);
            DomainError::InternalError(format!("Failed to get file metadata: {}", e))
        })?;

        // Set creation time
        if let Ok(created) = metadata.created()
            && let Ok(timestamp) = created.duration_since(UNIX_EPOCH)
        {
            let timestamp_millis = timestamp.as_millis() as i64;
            group.date_added = Some(timestamp_millis);
            group.create_date = Some(self.format_timestamp(timestamp_millis));
        }

        // Calculate chat size and last chat date
        let mut chat_size: u64 = 0;
        let mut date_last_chat: i64 = 0;

        // 直接使用 group.chats，因为它是 Vec<String> 而不是 Option<Vec<String>>
        for chat_file in chat_files {
            let file_name = chat_file.file_stem().and_then(|s| s.to_str()).unwrap_or("");

            if group.chats.contains(&file_name.to_string())
                && let Ok(chat_metadata) = fs::metadata(chat_file).await
            {
                chat_size += chat_metadata.len();

                if let Ok(modified) = chat_metadata.modified()
                    && let Ok(timestamp) = modified.duration_since(UNIX_EPOCH)
                {
                    let timestamp_millis = timestamp.as_millis() as i64;
                    date_last_chat = date_last_chat.max(timestamp_millis);
                }
            }
        }

        group.chat_size = Some(chat_size);
        group.date_last_chat = Some(date_last_chat);

        Ok(group)
    }
}

async fn write_group_manifest(file_path: &Path, group: &Group) -> Result<Group, DomainError> {
    let mut manifest = group.clone();
    manifest.date_added = None;
    manifest.create_date = None;
    manifest.chat_size = None;
    manifest.date_last_chat = None;
    write_json_file(file_path, &manifest).await?;
    Ok(manifest)
}

async fn read_group_manifest_compat(file_path: &Path) -> Result<Group, DomainError> {
    let value: Value = read_json_file(file_path).await?;
    decode_group_manifest_compat(value, file_path)
}

fn decode_group_manifest_compat(mut value: Value, file_path: &Path) -> Result<Group, DomainError> {
    normalize_group_manifest_compat(&mut value, file_path)?;

    serde_json::from_value(value).map_err(|error| {
        tracing::error!(
            "Failed to decode group JSON from file {:?}: {}",
            file_path,
            error
        );
        DomainError::InvalidData(format!("Invalid group JSON: {}", error))
    })
}

fn normalize_group_manifest_compat(value: &mut Value, file_path: &Path) -> Result<(), DomainError> {
    let object = value.as_object_mut().ok_or_else(|| {
        DomainError::InvalidData(format!(
            "Group JSON root must be an object in '{}'",
            file_path.display()
        ))
    })?;

    normalize_group_id_field(object, file_path)?;
    normalize_activation_strategy_field(object, file_path)?;
    normalize_optional_timestamp_field(object, "date_added", file_path)?;
    normalize_optional_timestamp_field(object, "date_last_chat", file_path)?;

    Ok(())
}

/// Older SillyTavern versions saved `Date.now()` as a numeric group id.
fn normalize_group_id_field(
    object: &mut serde_json::Map<String, Value>,
    file_path: &Path,
) -> Result<(), DomainError> {
    let Some(value) = object.get("id").cloned() else {
        return Ok(());
    };

    match value {
        Value::String(_) => Ok(()),
        Value::Number(number) if number.is_i64() || number.is_u64() => {
            let normalized = number.to_string();
            warn_group_manifest_normalization(
                file_path,
                "id",
                &normalized,
                &format!("\"{normalized}\""),
            );
            object.insert("id".to_string(), Value::String(normalized));
            Ok(())
        }
        other => Err(invalid_group_manifest_field(
            file_path,
            "id",
            "a string or legacy integer",
            &other,
        )),
    }
}

fn normalize_activation_strategy_field(
    object: &mut serde_json::Map<String, Value>,
    file_path: &Path,
) -> Result<(), DomainError> {
    let Some(value) = object.get("activation_strategy").cloned() else {
        return Ok(());
    };

    match value {
        Value::Null => {
            warn_group_manifest_normalization(file_path, "activation_strategy", "null", "0");
            object.insert(
                "activation_strategy".to_string(),
                Value::Number(Number::from(0)),
            );
            Ok(())
        }
        Value::Bool(value) => {
            let normalized = if value { 1 } else { 0 };
            warn_group_manifest_normalization(
                file_path,
                "activation_strategy",
                if value { "true" } else { "false" },
                &normalized.to_string(),
            );
            object.insert(
                "activation_strategy".to_string(),
                Value::Number(Number::from(normalized)),
            );
            Ok(())
        }
        Value::Number(number) => {
            let value = number.as_i64().ok_or_else(|| {
                invalid_group_manifest_field(
                    file_path,
                    "activation_strategy",
                    "an i32 integer or legacy boolean",
                    &Value::Number(number.clone()),
                )
            })?;
            i32::try_from(value).map_err(|_| {
                DomainError::InvalidData(format!(
                    "Invalid group JSON in '{}': field 'activation_strategy' value {} is outside i32 range",
                    file_path.display(),
                    value
                ))
            })?;
            Ok(())
        }
        other => Err(invalid_group_manifest_field(
            file_path,
            "activation_strategy",
            "an i32 integer or legacy boolean",
            &other,
        )),
    }
}

fn normalize_optional_timestamp_field(
    object: &mut serde_json::Map<String, Value>,
    field: &'static str,
    file_path: &Path,
) -> Result<(), DomainError> {
    let Some(value) = object.get(field).cloned() else {
        return Ok(());
    };

    match value {
        Value::Null => Ok(()),
        Value::Number(number) if number.as_i64().is_some() => Ok(()),
        Value::Number(number) if number.as_u64().is_some() => {
            Err(DomainError::InvalidData(format!(
                "Invalid group JSON in '{}': field '{}' is outside i64 range",
                file_path.display(),
                field
            )))
        }
        Value::Number(number) => {
            let value = number.as_f64().ok_or_else(|| {
                invalid_group_manifest_field(
                    file_path,
                    field,
                    "an i64 timestamp, floating-point timestamp, or null",
                    &Value::Number(number.clone()),
                )
            })?;
            let normalized = truncate_timestamp_float(value, field, file_path)?;
            warn_group_manifest_normalization(
                file_path,
                field,
                &number.to_string(),
                &normalized.to_string(),
            );
            object.insert(field.to_string(), Value::Number(Number::from(normalized)));
            Ok(())
        }
        other => Err(invalid_group_manifest_field(
            file_path,
            field,
            "an i64 timestamp, floating-point timestamp, or null",
            &other,
        )),
    }
}

fn truncate_timestamp_float(value: f64, field: &str, file_path: &Path) -> Result<i64, DomainError> {
    let truncated = value.trunc();
    if !truncated.is_finite() || truncated < i64::MIN as f64 || truncated > i64::MAX as f64 {
        return Err(DomainError::InvalidData(format!(
            "Invalid group JSON in '{}': field '{}' value {} is outside i64 range",
            file_path.display(),
            field,
            value
        )));
    }

    Ok(truncated as i64)
}

fn warn_group_manifest_normalization(
    file_path: &Path,
    field: &str,
    original: &str,
    normalized: &str,
) {
    tracing::warn!(
        "Normalizing legacy group JSON field '{}' in {:?}: {} -> {}",
        field,
        file_path,
        original,
        normalized
    );
}

fn invalid_group_manifest_field(
    file_path: &Path,
    field: &str,
    expected: &str,
    actual: &Value,
) -> DomainError {
    DomainError::InvalidData(format!(
        "Invalid group JSON in '{}': field '{}' expected {}, got {}",
        file_path.display(),
        field,
        expected,
        json_value_type_name(actual)
    ))
}

fn json_value_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(number) if number.is_i64() || number.is_u64() => "integer",
        Value::Number(_) => "floating-point number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

#[async_trait]
impl GroupRepository for FileGroupRepository {
    async fn get_all_groups(&self) -> Result<Vec<Group>, DomainError> {
        Ok(self.lock_groups().await?.values().cloned().collect())
    }

    async fn get_group(&self, id: &str) -> Result<Option<Group>, DomainError> {
        Ok(self.lock_groups().await?.get(id).cloned())
    }

    async fn create_group(&self, group: &Group) -> Result<Group, DomainError> {
        let mut cache = self.lock_groups().await?;
        let file_path = self.get_group_file_path(&group.id);
        let mut group_with_metadata = write_group_manifest(&file_path, group).await?;
        let now = SystemTime::now();
        if let Ok(timestamp) = now.duration_since(UNIX_EPOCH) {
            let timestamp_millis = timestamp.as_millis() as i64;
            group_with_metadata.date_added = Some(timestamp_millis);
            group_with_metadata.create_date = Some(self.format_timestamp(timestamp_millis));
            group_with_metadata.chat_size = Some(0);
            group_with_metadata.date_last_chat = Some(timestamp_millis);
        }

        cache.insert(group.id.clone(), group_with_metadata.clone());

        Ok(group_with_metadata)
    }

    async fn update_group(&self, group: &Group) -> Result<Group, DomainError> {
        let mut cache = self.lock_groups().await?;

        let file_path = self.get_group_file_path(&group.id);

        // Check if the group exists
        if !file_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Group not found: {}",
                group.id
            )));
        }

        let mut updated_group = write_group_manifest(&file_path, group).await?;
        let metadata = cache.get(&group.id).unwrap_or(group);
        updated_group.date_added = metadata.date_added;
        updated_group.create_date = metadata.create_date.clone();
        updated_group.chat_size = metadata.chat_size;
        updated_group.date_last_chat = metadata.date_last_chat;

        cache.insert(group.id.clone(), updated_group.clone());

        Ok(updated_group)
    }

    async fn delete_group(&self, id: &str) -> Result<(), DomainError> {
        let mut cache = self.lock_groups().await?;

        let file_path = self.get_group_file_path(id);

        // Check if the group exists
        if !file_path.exists() {
            return Err(DomainError::NotFound(format!("Group not found: {}", id)));
        }

        // Delete the group file
        fs::remove_file(&file_path).await.map_err(|e| {
            tracing::error!("Failed to delete group file {:?}: {}", file_path, e);
            DomainError::InternalError(format!("Failed to delete group file: {}", e))
        })?;

        // The manifest is gone even if deleting an associated chat fails.
        if let Some(group) = cache.remove(id) {
            for chat_id in group.chats {
                let chat_file_path = self.group_chats_dir.join(format!("{}.jsonl", chat_id));
                if chat_file_path.exists() {
                    fs::remove_file(&chat_file_path).await.map_err(|e| {
                        tracing::error!(
                            "Failed to delete group chat file {:?}: {}",
                            chat_file_path,
                            e
                        );
                        DomainError::InternalError(format!(
                            "Failed to delete group chat file: {}",
                            e
                        ))
                    })?;
                }
            }
        }

        Ok(())
    }

    async fn get_group_chat_paths(&self) -> Result<Vec<String>, DomainError> {
        let chat_files = list_files_with_extension(&self.group_chats_dir, "jsonl").await?;

        let paths: Vec<String> = chat_files
            .iter()
            .filter_map(|path| {
                path.file_stem()
                    .and_then(|stem| stem.to_str())
                    .map(|s| s.to_string())
            })
            .collect();

        Ok(paths)
    }

    async fn clear_cache(&self) -> Result<(), DomainError> {
        *self.cache.lock().await = None;

        tracing::debug!("Group cache cleared");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base_group_manifest() -> Value {
        json!({
            "id": "legacy-group",
            "name": "Legacy Group",
            "members": [],
            "disabled_members": [],
            "chat_id": "legacy-chat",
            "chats": ["legacy-chat"]
        })
    }

    fn decode_test_group(value: Value) -> Result<Group, DomainError> {
        decode_group_manifest_compat(value, Path::new("legacy-group.json"))
    }

    #[test]
    fn group_manifest_compat_accepts_legacy_activation_strategy_bool() {
        let mut false_manifest = base_group_manifest();
        false_manifest["activation_strategy"] = json!(false);
        let group = decode_test_group(false_manifest).expect("decode false activation strategy");
        assert_eq!(group.activation_strategy, 0);

        let mut true_manifest = base_group_manifest();
        true_manifest["activation_strategy"] = json!(true);
        let group = decode_test_group(true_manifest).expect("decode true activation strategy");
        assert_eq!(group.activation_strategy, 1);
    }

    #[test]
    fn group_manifest_compat_truncates_legacy_float_timestamps() {
        let mut manifest = base_group_manifest();
        manifest["date_added"] = json!(1_752_578_685_443.402_8_f64);
        manifest["date_last_chat"] = json!(1_752_578_685_999.987_5_f64);

        let group = decode_test_group(manifest).expect("decode legacy float timestamps");

        assert_eq!(group.date_added, Some(1_752_578_685_443));
        assert_eq!(group.date_last_chat, Some(1_752_578_685_999));
    }

    #[test]
    fn group_manifest_compat_preserves_unknown_fields() {
        let mut manifest = base_group_manifest();
        manifest["vendor_extra"] = json!({ "kept": true });

        let group = decode_test_group(manifest).expect("decode group with unknown field");

        assert_eq!(
            group.additional.get("vendor_extra"),
            Some(&json!({ "kept": true }))
        );
    }

    #[test]
    fn group_manifest_compat_rejects_unrelated_dirty_field() {
        let mut manifest = base_group_manifest();
        manifest["auto_mode_delay"] = json!(false);

        let error = decode_test_group(manifest).expect_err("dirty unrelated field must fail");

        assert!(error.to_string().contains("expected i32"));
    }

    #[test]
    fn group_manifest_compat_rejects_string_activation_strategy() {
        let mut manifest = base_group_manifest();
        manifest["activation_strategy"] = json!("0");

        let error = decode_test_group(manifest).expect_err("string activation strategy must fail");

        assert!(error.to_string().contains("activation_strategy"));
    }

    #[test]
    fn group_repository_clear_during_cold_read_invalidates_the_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let groups_dir = temp.path().join("groups");
        let path = groups_dir.join("legacy-group.json");
        std::fs::create_dir(&groups_dir).unwrap();
        std::fs::write(&path, base_group_manifest().to_string()).unwrap();
        let repository = FileGroupRepository::new(groups_dir, temp.path().join("group chats"));

        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(2)
            .build()
            .unwrap();
        runtime.block_on(async {
            // Occupy both blocking workers until the cold read and clear have started.
            // One doubles as a deadline so an inverted lock order fails instead of hanging.
            let (done, deadline) = std::sync::mpsc::channel::<()>();
            let timeout = tokio::task::spawn_blocking(move || {
                deadline.recv_timeout(std::time::Duration::from_secs(5))
            });
            let (resume, gate) = tokio::sync::oneshot::channel();
            let paused = tokio::task::spawn_blocking(move || gate.blocking_recv().unwrap());

            let race = async {
                let (groups, cleared, ()) = tokio::join!(
                    biased;
                    repository.get_all_groups(),
                    repository.clear_cache(),
                    async { resume.send(()).unwrap() },
                );
                cleared.unwrap();
                assert_eq!(groups.unwrap()[0].id, "legacy-group");

                fs::remove_file(path).await.unwrap();
                assert!(
                    repository
                        .get_group("legacy-group")
                        .await
                        .unwrap()
                        .is_none()
                );
            };
            tokio::select! {
                () = race => done.send(()).unwrap(),
                _ = timeout => panic!("group read and cache clear deadlocked"),
            }
            paused.await.unwrap();
        });
    }

    #[tokio::test]
    async fn group_repository_does_not_restore_deleted_group_on_chat_cleanup_error() {
        let temp = tempfile::tempdir().unwrap();
        let groups_dir = temp.path().join("groups");
        let chats_dir = temp.path().join("group chats");
        let repository = FileGroupRepository::new(groups_dir.clone(), chats_dir.clone());
        assert!(repository.get_all_groups().await.unwrap().is_empty());

        let group = decode_test_group(base_group_manifest()).unwrap();
        let mut saved = repository.create_group(&group).await.unwrap();
        saved.chats = vec!["new-chat".into()];
        repository.update_group(&saved).await.unwrap();
        // A directory cannot be deleted as a chat file.
        fs::create_dir(chats_dir.join("new-chat.jsonl"))
            .await
            .unwrap();
        assert!(matches!(
            repository.delete_group(&group.id).await,
            Err(DomainError::InternalError(_))
        ));
        assert!(!groups_dir.join("legacy-group.json").exists());
        assert!(repository.get_group(&group.id).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn group_repository_loads_and_rewrites_legacy_group_manifest() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let groups_dir = temp.path().join("groups");
        let group_chats_dir = temp.path().join("group chats");
        // `update_group` derives the file name from the id, so the file must be named after it.
        let group_path = groups_dir.join("1701046282175.json");

        tokio::fs::create_dir_all(&groups_dir)
            .await
            .expect("create groups dir");
        tokio::fs::create_dir_all(&group_chats_dir)
            .await
            .expect("create group chats dir");

        let mut manifest = base_group_manifest();
        manifest["id"] = json!(1_701_046_282_175_u64);
        manifest["activation_strategy"] = json!(false);
        manifest["date_added"] = json!(1_752_578_685_443.402_8_f64);
        manifest["date_last_chat"] = json!(1_752_578_685_999.987_5_f64);
        manifest["vendor_extra"] = json!("kept");
        tokio::fs::write(
            &group_path,
            serde_json::to_string_pretty(&manifest).expect("serialize manifest"),
        )
        .await
        .expect("write manifest");

        let repository = FileGroupRepository::new(groups_dir, group_chats_dir);
        let groups = repository.get_all_groups().await.expect("load groups");
        assert_eq!(groups.len(), 1);

        let mut group = groups.into_iter().next().expect("loaded group");
        assert_eq!(group.id, "1701046282175");
        assert_eq!(group.activation_strategy, 0);
        assert_eq!(group.additional.get("vendor_extra"), Some(&json!("kept")));

        group.name = "Renamed Group".to_string();
        repository
            .update_group(&group)
            .await
            .expect("rewrite group manifest");

        let persisted_raw = tokio::fs::read_to_string(&group_path)
            .await
            .expect("read persisted manifest");
        let persisted: Value =
            serde_json::from_str(&persisted_raw).expect("parse persisted manifest");

        assert_eq!(persisted["id"], json!("1701046282175"));
        assert_eq!(persisted["activation_strategy"], json!(0));
        assert_eq!(persisted["vendor_extra"], json!("kept"));
        assert!(persisted.get("date_added").is_none());
        assert!(persisted.get("date_last_chat").is_none());
    }
}
