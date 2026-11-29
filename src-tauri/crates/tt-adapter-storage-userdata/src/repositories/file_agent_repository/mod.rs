mod event_journal;
mod fs_tree;
mod invocation_store;
mod lifecycle_store;
mod paths;
mod persistent_store;
mod run_prune_store;
mod run_record;
mod run_store;
mod session_store;
mod workspace_fs;
mod workspace_store;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Weak;

use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::fs::{read_dir, read_to_string};
use tokio::sync::{Mutex, RwLock};

use tt_adapter_storage_core::file_system::{read_json_file, write_json_file};
use tt_domain::errors::DomainError;

pub struct FileAgentRepository {
    pub(super) root: PathBuf,
    // One append lock stays simpler than per-run lock lifecycle; split only if
    // concurrent runs become measurable after removing journal scans from the hot path.
    pub(super) event_sequences: Mutex<HashMap<String, u64>>,
    pub(super) persist_lock: Mutex<()>,
    pub(super) workspace_locks: Mutex<HashMap<String, Weak<RwLock<()>>>>,
}

impl FileAgentRepository {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            event_sequences: Mutex::new(HashMap::new()),
            persist_lock: Mutex::new(()),
            workspace_locks: Mutex::new(HashMap::new()),
        }
    }

    async fn write_json_atomic<T: Serialize + ?Sized>(
        path: &Path,
        value: &T,
    ) -> Result<(), DomainError> {
        write_json_file(path, value).await
    }

    async fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T, DomainError> {
        read_json_file(path).await
    }

    async fn try_read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, DomainError> {
        let contents = match read_to_string(path).await {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => {
                return Err(DomainError::InternalError(format!(
                    "Failed to read file {}: {}",
                    path.display(),
                    error
                )));
            }
        };

        serde_json::from_str(&contents).map(Some).map_err(|error| {
            DomainError::InvalidData(format!("Invalid JSON in {}: {}", path.display(), error))
        })
    }

    async fn read_json_records<T: DeserializeOwned>(
        directory: &Path,
    ) -> Result<Vec<T>, DomainError> {
        let list_error =
            |error| DomainError::file_io("list records", directory.display().to_string(), error);
        let mut entries = match read_dir(directory).await {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(list_error(error)),
        };
        let mut records = Vec::new();
        while let Some(entry) = entries.next_entry().await.map_err(list_error)? {
            let path = entry.path();
            // A save stages its file beside the records under another extension.
            if path
                .extension()
                .is_some_and(|extension| extension == "json")
            {
                records.push(Self::read_json(&path).await?);
            }
        }
        Ok(records)
    }
}
