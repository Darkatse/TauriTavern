use std::path::{Path, PathBuf};

use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::fs::read_dir;
use tokio::sync::RwLock;

use tt_adapter_storage_core::file_system::{persist_json_file, read_json_file, write_json_file};
use tt_domain::errors::DomainError;

/// The repository's JSON records.
///
/// On Windows, a rename that replaces a file someone holds open can leave its name missing
/// for milliseconds, so a save waits for readers and holds new ones back.
#[derive(Default)]
pub(super) struct Records {
    lock: RwLock<()>,
}

impl Records {
    pub(super) async fn read<T: DeserializeOwned>(&self, path: &Path) -> Result<T, DomainError> {
        let _reading = self.lock.read().await;
        read_json_file(path).await
    }

    pub(super) async fn try_read<T: DeserializeOwned>(
        &self,
        path: &Path,
    ) -> Result<Option<T>, DomainError> {
        match self.read(path).await {
            Ok(record) => Ok(Some(record)),
            Err(DomainError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub(super) async fn read_all<T: DeserializeOwned>(
        &self,
        directory: &Path,
    ) -> Result<Vec<(PathBuf, T)>, DomainError> {
        let mut records = Vec::new();
        for path in self.list(directory).await? {
            // A record deleted since it was listed is no longer one.
            if let Some(record) = self.try_read(&path).await? {
                records.push((path, record));
            }
        }
        Ok(records)
    }

    async fn list(&self, directory: &Path) -> Result<Vec<PathBuf>, DomainError> {
        let list_error =
            |error| DomainError::file_io("list records", directory.display().to_string(), error);
        let _reading = self.lock.read().await;
        let mut entries = match read_dir(directory).await {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(list_error(error)),
        };
        let mut paths = Vec::new();
        while let Some(entry) = entries.next_entry().await.map_err(list_error)? {
            let path = entry.path();
            // A save stages its file beside the records under another extension.
            if path.extension().is_none_or(|extension| extension != "json") {
                continue;
            }
            if !entry.file_type().await.map_err(list_error)?.is_file() {
                return Err(DomainError::InvalidData(format!(
                    "Record is not a file: {}",
                    path.display()
                )));
            }
            paths.push(path);
        }
        Ok(paths)
    }

    pub(super) async fn write<T: Serialize + ?Sized>(
        &self,
        path: &Path,
        record: &T,
    ) -> Result<(), DomainError> {
        let _saving = self.lock.write().await;
        write_json_file(path, record).await
    }

    pub(super) async fn persist<T: Serialize + ?Sized>(
        &self,
        path: &Path,
        record: &T,
    ) -> Result<(), DomainError> {
        let _saving = self.lock.write().await;
        persist_json_file(path, record).await
    }
}
