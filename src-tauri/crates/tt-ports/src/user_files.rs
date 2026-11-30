use std::path::Path;

use async_trait::async_trait;
use tt_domain::errors::DomainError;

/// Paths are relative to the user's upload directory.
#[async_trait]
pub trait UserFileStore: Send + Sync {
    async fn write_file(&self, relative_path: &Path, bytes: Vec<u8>) -> Result<(), DomainError>;

    /// `NotFound` when the path is not a regular file.
    async fn delete_file(&self, relative_path: &Path) -> Result<(), DomainError>;

    /// Return `Err` if the lookup cannot establish whether a regular file exists.
    async fn is_file(&self, relative_path: &Path) -> Result<bool, DomainError>;
}
