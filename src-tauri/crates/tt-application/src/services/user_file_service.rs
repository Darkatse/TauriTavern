use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde::Serialize;

use crate::client_asset_paths::{USER_FILES_ROUTE_PREFIX, UserDataAssetKind, user_data_reference};
use crate::services::asset_service::validate_asset_file_name;
use tt_domain::errors::DomainError;
use tt_ports::user_files::UserFileStore;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct UserFileUploadResult {
    pub path: String,
}

#[derive(Clone)]
pub struct UserFileService {
    store: Arc<dyn UserFileStore>,
}

impl UserFileService {
    pub fn new(store: Arc<dyn UserFileStore>) -> Self {
        Self { store }
    }

    pub async fn upload_user_file(
        &self,
        name: &str,
        data_base64: &str,
    ) -> Result<UserFileUploadResult, DomainError> {
        let name = validate_asset_file_name(name)?;
        let bytes = BASE64_STANDARD
            .decode(data_base64.as_bytes())
            .map_err(|error| {
                DomainError::InvalidData(format!("No upload data specified: {error}"))
            })?;

        self.store.write_file(Path::new(&name), bytes).await?;

        Ok(UserFileUploadResult {
            path: format!("{USER_FILES_ROUTE_PREFIX}{name}"),
        })
    }

    pub async fn delete_user_file(&self, path_or_url: &str) -> Result<(), DomainError> {
        let relative = user_data_reference(path_or_url, UserDataAssetKind::UserFile)?;
        self.store.delete_file(&relative).await
    }

    /// Omit non-user-file URLs: the client removes attachments marked `false`.
    pub async fn verify_user_files(
        &self,
        urls: Vec<String>,
    ) -> Result<HashMap<String, bool>, DomainError> {
        let mut result = HashMap::with_capacity(urls.len());
        for url in urls {
            let Ok(relative) = user_data_reference(&url, UserDataAssetKind::UserFile) else {
                continue;
            };
            let exists = self.store.is_file(&relative).await?;
            result.insert(url, exists);
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Mutex;

    use async_trait::async_trait;

    use super::*;

    #[derive(Default)]
    struct FakeStore {
        files: Mutex<Vec<PathBuf>>,
    }

    #[async_trait]
    impl UserFileStore for FakeStore {
        async fn write_file(
            &self,
            relative_path: &Path,
            _bytes: Vec<u8>,
        ) -> Result<(), DomainError> {
            self.files
                .lock()
                .expect("files lock")
                .push(relative_path.to_path_buf());
            Ok(())
        }

        async fn delete_file(&self, relative_path: &Path) -> Result<(), DomainError> {
            self.files
                .lock()
                .expect("files lock")
                .retain(|file| file != relative_path);
            Ok(())
        }

        async fn is_file(&self, relative_path: &Path) -> Result<bool, DomainError> {
            Ok(self
                .files
                .lock()
                .expect("files lock")
                .iter()
                .any(|file| file == relative_path))
        }
    }

    #[tokio::test]
    async fn uploaded_files_are_addressed_by_their_client_path() {
        let service = UserFileService::new(Arc::new(FakeStore::default()));

        let uploaded = service
            .upload_user_file("notes.txt", "b2s=")
            .await
            .expect("upload");
        assert_eq!(uploaded.path, "/user/files/notes.txt");

        let references = [
            "https://example.test/user/files/notes.txt",
            "/user/files/missing.txt",
            "/user/images/notes.txt",
        ];
        let verified = service
            .verify_user_files(references.map(String::from).to_vec())
            .await
            .expect("verify");
        assert_eq!(
            verified,
            HashMap::from([
                (references[0].to_string(), true),
                (references[1].to_string(), false),
            ])
        );

        let error = service
            .delete_user_file(references[2])
            .await
            .expect_err("reject another kind's route");
        assert!(matches!(error, DomainError::InvalidData(message) if message == "Invalid path"));
        service
            .delete_user_file(&uploaded.path)
            .await
            .expect("delete");
        let verified = service
            .verify_user_files(vec![uploaded.path.clone()])
            .await
            .expect("verify after delete");
        assert_eq!(verified, HashMap::from([(uploaded.path, false)]));
    }
}
