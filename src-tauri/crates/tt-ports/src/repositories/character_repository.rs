use async_trait::async_trait;
use std::path::Path;

use crate::avatar_images::ImageCrop;
pub use tt_contracts::character::{
    CHARACTER_CREATE_WARNING_AVATAR_IMPORT_FAILED, CharacterChat, CharacterCreateResult,
    CharacterCreateWarning, StoredCharacter,
};
use tt_domain::errors::DomainError;
use tt_domain::models::character::Character;

/// Repository interface for character management
/// A write rejects a card that cannot be read back before it changes any file.
#[async_trait]
pub trait CharacterRepository: Send + Sync {
    /// Find a character by its file name (without extension)
    async fn find_by_name(&self, name: &str) -> Result<StoredCharacter, DomainError>;

    /// Shallow projections of all characters.
    async fn find_all(&self) -> Result<Vec<Character>, DomainError>;

    /// List stored character avatar filenames without reading card metadata.
    async fn list_avatar_filenames(&self) -> Result<Vec<String>, DomainError>;

    /// Delete a character by its file name (without extension)
    async fn delete(&self, name: &str, delete_chats: bool) -> Result<(), DomainError>;

    /// Persist raw character card JSON into the existing character file.
    async fn write_character_card_json(
        &self,
        name: &str,
        character_card_json: &str,
        avatar_path: Option<&Path>,
        crop: Option<ImageCrop>,
    ) -> Result<(), DomainError>;

    /// Returns the new file name (without extension).
    async fn rename(&self, old_name: &str, new_name: &str) -> Result<String, DomainError>;

    /// Returns the copy's file name (without extension).
    async fn duplicate(&self, name: &str) -> Result<String, DomainError>;

    /// Import a character from a file
    async fn import_character(
        &self,
        file_path: &Path,
        preserve_file_name: Option<String>,
    ) -> Result<StoredCharacter, DomainError>;

    /// Replace an existing character while optionally preserving its local primary lorebook.
    async fn replace_character(
        &self,
        file_path: &Path,
        name: &str,
        primary_lorebook: &str,
    ) -> Result<StoredCharacter, DomainError>;

    /// Read the raw character card JSON payload as stored (PNG metadata, preferring V3 when available).
    async fn read_character_card_json(&self, name: &str) -> Result<String, DomainError>;

    /// Export a character card as PNG bytes by writing supplied card JSON metadata.
    async fn export_character_png_bytes(
        &self,
        name: &str,
        character_card_json: &str,
    ) -> Result<Vec<u8>, DomainError>;

    /// The stored file name is `file_name` sanitized and made unique.
    async fn create_with_avatar(
        &self,
        file_name: &str,
        character_card_json: &str,
        avatar_path: Option<&Path>,
        crop: Option<ImageCrop>,
    ) -> Result<CharacterCreateResult, DomainError>;

    /// Get character chats
    async fn get_character_chats(
        &self,
        name: &str,
        simple: bool,
    ) -> Result<Vec<CharacterChat>, DomainError>;

    /// Clear the character cache
    async fn clear_cache(&self) -> Result<(), DomainError>;
}
