use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use tokio::fs;

use tt_domain::errors::DomainError;
use tt_domain::models::user_directory::UserDirectory;
use tt_ports::user_files::UserFileStore;

#[derive(Debug, Clone)]
pub struct FilesystemUserFileStore {
    user_files_dir: PathBuf,
}

impl FilesystemUserFileStore {
    pub fn from_data_root(data_root: impl AsRef<Path>) -> Self {
        Self {
            user_files_dir: UserDirectory::default_user(data_root.as_ref()).files,
        }
    }

    fn resolve(&self, relative_path: &Path) -> PathBuf {
        self.user_files_dir.join(relative_path)
    }
}

#[async_trait]
impl UserFileStore for FilesystemUserFileStore {
    async fn write_file(&self, relative_path: &Path, bytes: Vec<u8>) -> Result<(), DomainError> {
        fs::create_dir_all(&self.user_files_dir)
            .await
            .map_err(|error| {
                DomainError::InternalError(format!("Failed to ensure files directory: {error}"))
            })?;

        fs::write(self.resolve(relative_path), bytes)
            .await
            .map_err(|error| DomainError::InternalError(format!("Failed to save file: {error}")))
    }

    async fn delete_file(&self, relative_path: &Path) -> Result<(), DomainError> {
        if !self.is_file(relative_path).await? {
            return Err(DomainError::NotFound("File not found".to_string()));
        }

        fs::remove_file(self.resolve(relative_path))
            .await
            .map_err(|error| DomainError::InternalError(format!("Failed to delete file: {error}")))
    }

    async fn is_file(&self, relative_path: &Path) -> Result<bool, DomainError> {
        match fs::metadata(self.resolve(relative_path)).await {
            Ok(metadata) => Ok(metadata.is_file()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
            Err(error) => Err(DomainError::InternalError(format!(
                "Failed to check file: {error}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn filesystem_store_writes_finds_and_deletes_files() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let store = FilesystemUserFileStore::from_data_root(temp.path());
        let relative = Path::new("notes.txt");

        assert!(!store.is_file(relative).await.expect("look up missing file"));
        store
            .write_file(relative, b"ok".to_vec())
            .await
            .expect("write file");
        assert!(store.is_file(relative).await.expect("look up written file"));

        store.delete_file(relative).await.expect("delete file");
        assert!(matches!(
            store.delete_file(relative).await,
            Err(DomainError::NotFound(_))
        ));
    }

    #[tokio::test]
    async fn a_lookup_that_fails_is_an_error_not_a_missing_file() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let store = FilesystemUserFileStore::from_data_root(temp.path());

        let path_with_nul = Path::new("notes\0.txt");

        assert!(matches!(
            store.is_file(path_with_nul).await,
            Err(DomainError::InternalError(_))
        ));
        assert!(matches!(
            store.delete_file(path_with_nul).await,
            Err(DomainError::InternalError(_))
        ));
    }
}
