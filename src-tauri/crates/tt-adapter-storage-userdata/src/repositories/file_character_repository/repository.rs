use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;
use serde_json::Value;
use tokio::fs;

use crate::blocking::run_blocking;
use crate::png_card_metadata::{
    CardImage, is_png_bytes, png_file_holds_card, read_character_data_from_png_file,
};
use tt_adapter_storage_core::file_system::write_file_blocking;
use tt_contracts::client_asset_paths::validate_path_segment;
use tt_domain::errors::DomainError;
use tt_domain::json_document::JsonDocument;
use tt_domain::models::character::Character;
use tt_ports::avatar_images::ImageCrop;
use tt_ports::repositories::character_repository::{
    CHARACTER_CREATE_WARNING_AVATAR_IMPORT_FAILED, CharacterChat, CharacterCreateResult,
    CharacterCreateWarning, CharacterRepository, StoredCharacter,
};

use super::{FileCharacterRepository, importer::CharacterImportMode};

fn avatar_import_warning(message: impl Into<String>) -> CharacterCreateWarning {
    CharacterCreateWarning {
        code: CHARACTER_CREATE_WARNING_AVATAR_IMPORT_FAILED.to_string(),
        message: message.into(),
    }
}

impl FileCharacterRepository {
    pub(super) async fn store_card(
        &self,
        file_stem: &str,
        image: CardImage,
        card_json: Arc<String>,
    ) -> Result<Character, DomainError> {
        let character = Self::decode_character(&card_json)?;
        let path = self.get_character_path(file_stem);
        run_blocking(move || {
            write_file_blocking(&path, |output| image.write_card(&card_json, output))
        })
        .await?;
        self.clear_shallow_index_cache().await;
        Ok(character)
    }

    async fn read_create_avatar(
        &self,
        avatar_path: Option<&Path>,
        crop: Option<ImageCrop>,
    ) -> (Option<Vec<u8>>, Vec<CharacterCreateWarning>) {
        let Some(path) = avatar_path else {
            return (None, Vec::new());
        };

        let file_data = match fs::read(path).await {
            Ok(file_data) => file_data,
            Err(error) => {
                tracing::warn!(
                    "Failed to read avatar file for character create {}: {}. Using default avatar.",
                    path.display(),
                    error
                );
                let warning = avatar_import_warning(
                    "Uploaded avatar could not be read; default avatar was used.",
                );
                return (None, vec![warning]);
            }
        };

        let raw_png_candidate = is_png_bytes(&file_data).then(|| file_data.clone());

        match self.avatar_images.process(file_data, crop).await {
            Ok(image_data) => (Some(image_data), Vec::new()),
            Err(error) if raw_png_candidate.is_none() => {
                tracing::warn!(
                    "Failed to process avatar file for character create {}: {}. Using default avatar.",
                    path.display(),
                    error
                );
                let warning = avatar_import_warning(
                    "Uploaded avatar could not be processed; default avatar was used.",
                );
                (None, vec![warning])
            }
            Err(error) => {
                tracing::warn!(
                    "Failed to process avatar file for character create {}: {}. Trying raw PNG bytes before default avatar fallback.",
                    path.display(),
                    error
                );
                let warning = avatar_import_warning(
                    "Uploaded avatar could not be processed; original PNG bytes were used.",
                );
                (raw_png_candidate, vec![warning])
            }
        }
    }

    fn next_duplicate_file_stem(&self, source_file_stem: &str) -> Result<String, DomainError> {
        let source_file_stem = Self::normalize_character_file_stem(source_file_stem)?;
        let (base, mut suffix) = if let Some((base, suffix)) = source_file_stem.rsplit_once('_') {
            if !base.is_empty() {
                match suffix.parse::<usize>() {
                    Ok(value) => (base.to_string(), value + 1),
                    Err(_) => (source_file_stem.clone(), 1),
                }
            } else {
                (source_file_stem.clone(), 1)
            }
        } else {
            (source_file_stem.clone(), 1)
        };

        loop {
            let candidate = format!("{}_{}", base, suffix);
            if !self.get_character_path(&candidate).exists() {
                return Ok(candidate);
            }
            suffix += 1;
        }
    }
}

#[async_trait]
impl CharacterRepository for FileCharacterRepository {
    async fn find_by_name(&self, name: &str) -> Result<StoredCharacter, DomainError> {
        let card_json = self.read_character_card_json(name).await?;
        let character = Self::decode_character(&card_json)?;
        let character = self
            .with_file_facts(character, &self.get_character_path(name))
            .await?;
        Ok(StoredCharacter {
            character,
            card_json,
        })
    }

    async fn find_all(&self) -> Result<Vec<Character>, DomainError> {
        self.load_shallow_character_index().await
    }

    async fn list_avatar_filenames(&self) -> Result<Vec<String>, DomainError> {
        self.list_avatar_filenames().await
    }

    async fn delete(&self, name: &str, delete_chats: bool) -> Result<(), DomainError> {
        let file_path = self.get_character_path(name);
        if !file_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                name
            )));
        }
        let chat_dir = if delete_chats {
            match self.resolve_chat_directory(name).await {
                Ok(path) => Some(path),
                Err(error) => {
                    tracing::error!(
                        target: tt_contracts::observability::USER_VISIBLE_ERROR,
                        "Deleting character '{}' without deleting its chats: {}",
                        name,
                        error
                    );
                    None
                }
            }
        } else {
            None
        };

        let card_files = self.stored_card_files(name).await;
        fs::remove_file(&file_path).await.map_err(|e| {
            tracing::error!("Failed to delete character file: {}", e);
            DomainError::InternalError(format!("Failed to delete character file: {}", e))
        })?;

        if let Some(chat_dir) = chat_dir
            && chat_dir.exists()
            && let Err(error) = fs::remove_dir_all(&chat_dir).await
        {
            tracing::error!(
                target: tt_contracts::observability::USER_VISIBLE_ERROR,
                "Deleted character '{}' but could not delete its chat directory: {}",
                name,
                error
            );
        }
        if delete_chats {
            self.chat_repository
                .invalidate_all_payload_signatures()
                .await;
            self.chat_repository.clear_chat_summary_index().await;
        }

        self.clear_shallow_index_cache().await;

        if let Err(error) = self.delete_card_files(card_files, name).await {
            tracing::error!(
                target: tt_contracts::observability::USER_VISIBLE_ERROR,
                "Deleted character '{}' but could not delete all files of its card: {}",
                name,
                error
            );
        }

        Ok(())
    }

    async fn write_character_card_json(
        &self,
        name: &str,
        card_json: String,
        avatar_path: Option<&Path>,
        crop: Option<ImageCrop>,
    ) -> Result<(), DomainError> {
        let file_path = self.get_character_path(name);

        if !file_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                name
            )));
        }

        let card_json = Arc::new(card_json);
        let image = if let Some(avatar_path) = avatar_path {
            let file_data = fs::read(avatar_path).await.map_err(|e| {
                tracing::error!("Failed to read avatar file: {}", e);
                DomainError::InternalError(format!("Failed to read avatar file: {}", e))
            })?;

            CardImage::Bytes(self.avatar_images.process(file_data, crop).await?)
        } else {
            let (path, card) = (file_path.clone(), card_json.clone());
            if run_blocking(move || png_file_holds_card(&path, &card)).await? {
                return Ok(());
            }
            CardImage::File(file_path)
        };

        self.store_card(name, image, card_json).await?;
        Ok(())
    }

    async fn rename(&self, old_name: &str, new_name: &str) -> Result<String, DomainError> {
        self.ensure_directory_exists().await?;

        let old_path = self.get_character_path(old_name);
        if !old_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                old_name
            )));
        }

        let new_name = new_name.trim();
        let target_file_stem = self.resolve_renamed_file_stem(new_name, old_name)?;
        let new_path = self.get_character_path(&target_file_stem);

        let card_json = read_character_data_from_png_file(&old_path).await?;
        let invalid_card = |error: serde_json::Error| {
            DomainError::InvalidData(format!("Failed to parse character data: {}", error))
        };
        let mut card = JsonDocument::parse(card_json.as_bytes()).map_err(invalid_card)?;
        let name = Value::from(new_name);
        card.set("name", &name);
        card.object_entry(&["data"])
            .map_err(invalid_card)?
            .set("name", &name);

        self.store_card(
            &target_file_stem,
            CardImage::File(old_path.clone()),
            Arc::new(card.to_string()),
        )
        .await?;

        let old_chat_dir = self.resolve_chat_directory(old_name).await?;
        let new_chat_dir = self.get_chat_directory(&target_file_stem);

        if old_chat_dir.exists() && old_chat_dir != new_chat_dir && !new_chat_dir.exists() {
            fs::rename(&old_chat_dir, &new_chat_dir)
                .await
                .map_err(|e| {
                    tracing::error!("Failed to rename chat directory: {}", e);
                    DomainError::InternalError(format!("Failed to rename chat directory: {}", e))
                })?;
            self.chat_repository
                .invalidate_all_payload_signatures()
                .await;
            self.chat_repository.clear_chat_summary_index().await;
        }

        if old_path != new_path {
            fs::remove_file(&old_path).await.map_err(|e| {
                tracing::error!("Failed to delete old character file: {}", e);
                DomainError::InternalError(format!("Failed to delete old character file: {}", e))
            })?;
        }

        Ok(target_file_stem)
    }

    async fn duplicate(&self, name: &str) -> Result<String, DomainError> {
        self.ensure_directory_exists().await?;

        let source_file_stem = Self::normalize_character_file_stem(name)?;
        let source_path = self.get_character_path(&source_file_stem);
        if !source_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                source_file_stem
            )));
        }

        let target_file_stem = self.next_duplicate_file_stem(&source_file_stem)?;
        let target_path = self.get_character_path(&target_file_stem);
        Self::decode_character(&read_character_data_from_png_file(&source_path).await?)?;

        fs::copy(&source_path, &target_path).await.map_err(|e| {
            tracing::error!("Failed to duplicate character file: {}", e);
            DomainError::InternalError(format!("Failed to duplicate character file: {}", e))
        })?;

        self.clear_shallow_index_cache().await;

        Ok(target_file_stem)
    }

    async fn import_character(
        &self,
        file_path: &Path,
        preserve_file_name: Option<String>,
    ) -> Result<StoredCharacter, DomainError> {
        self.ensure_directory_exists().await?;
        self.import_character_file(
            file_path,
            CharacterImportMode::New {
                preserve_file_name: preserve_file_name.as_deref(),
            },
        )
        .await
    }

    async fn replace_character(
        &self,
        file_path: &Path,
        name: &str,
        primary_lorebook: &str,
    ) -> Result<StoredCharacter, DomainError> {
        self.ensure_directory_exists().await?;
        if !validate_path_segment(name) {
            return Err(DomainError::InvalidData(
                "Character storage identity is invalid".to_string(),
            ));
        }
        if !self.get_character_path(name).exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                name
            )));
        }

        self.import_character_file(
            file_path,
            CharacterImportMode::Replace {
                file_stem: name,
                primary_lorebook,
            },
        )
        .await
    }

    async fn read_character_card_json(&self, name: &str) -> Result<String, DomainError> {
        let file_path = self.get_character_path(name);
        if !file_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                name
            )));
        }

        read_character_data_from_png_file(&file_path).await
    }

    async fn export_character_png_bytes(
        &self,
        name: &str,
        card_json: String,
    ) -> Result<Vec<u8>, DomainError> {
        let file_path = self.get_character_path(name);
        if !file_path.exists() {
            return Err(DomainError::NotFound(format!(
                "Character not found: {}",
                name
            )));
        }

        run_blocking(move || {
            let mut png = Vec::new();
            CardImage::File(file_path).write_card(&card_json, &mut png)?;
            Ok(png)
        })
        .await
    }

    async fn create_with_avatar(
        &self,
        file_name: &str,
        card_json: String,
        avatar_path: Option<&Path>,
        crop: Option<ImageCrop>,
    ) -> Result<CharacterCreateResult, DomainError> {
        self.ensure_directory_exists().await?;

        let file_stem =
            self.ensure_unique_file_stem(&Self::normalize_character_file_stem(file_name)?);
        let card_json = Arc::new(card_json);
        let (avatar, mut warnings) = self.read_create_avatar(avatar_path, crop).await;
        if let Some(avatar) = avatar {
            let image = CardImage::Bytes(avatar);
            match self.store_card(&file_stem, image, card_json.clone()).await {
                Ok(_) => {
                    return Ok(CharacterCreateResult {
                        character_id: file_stem,
                        warnings,
                    });
                }
                Err(DomainError::InvalidData(error)) => {
                    tracing::warn!(
                        "Failed to write character metadata to uploaded avatar: {}. Using default avatar.",
                        error
                    );
                    warnings.push(avatar_import_warning(
                        "Uploaded avatar could not store character data; default avatar was used.",
                    ));
                }
                Err(error) => return Err(error),
            }
        }

        let image = CardImage::Bytes(self.read_default_avatar().await?);
        self.store_card(&file_stem, image, card_json).await?;
        Ok(CharacterCreateResult {
            character_id: file_stem,
            warnings,
        })
    }

    async fn get_character_chats(
        &self,
        name: &str,
        simple: bool,
    ) -> Result<Vec<CharacterChat>, DomainError> {
        if simple {
            let chat_dir = self.resolve_chat_directory(name).await?;
            if !chat_dir.exists() {
                return Ok(Vec::new());
            }

            let mut entries = fs::read_dir(&chat_dir).await.map_err(|e| {
                tracing::error!("Failed to read chat directory: {}", e);
                DomainError::InternalError(format!("Failed to read chat directory: {}", e))
            })?;

            let mut chats = Vec::new();
            while let Some(entry) = entries.next_entry().await.map_err(|e| {
                tracing::error!("Failed to read directory entry: {}", e);
                DomainError::InternalError(format!("Failed to read directory entry: {}", e))
            })? {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                    continue;
                }

                let file_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                chats.push(CharacterChat {
                    file_name,
                    file_size: "".to_string(),
                    chat_items: 0,
                    last_message: "".to_string(),
                    last_message_date: 0,
                });
            }

            return Ok(chats);
        }

        let summaries = self
            .chat_repository
            .list_chat_summaries_with_full_text(name)
            .await?;

        Ok(summaries
            .into_iter()
            .map(|(summary, last_message)| CharacterChat {
                file_name: summary.file_name,
                file_size: format!("{:.2}kb", summary.file_size as f64 / 1024.0),
                chat_items: summary.message_count,
                last_message: last_message.unwrap_or_else(|| "[The chat is empty]".to_string()),
                last_message_date: summary.date,
            })
            .collect())
    }

    async fn clear_cache(&self) -> Result<(), DomainError> {
        self.clear_shallow_index_cache().await;
        Ok(())
    }
}
