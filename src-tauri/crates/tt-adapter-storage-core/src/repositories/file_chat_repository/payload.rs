use std::path::Path;

use serde_json::Value;
use tokio::fs;

use crate::chat_jsonl::{read_payload, validate_metadata_integrity, write_payload};
use tt_domain::errors::DomainError;
use tt_domain::models::chat::{Chat, strip_jsonl_extension};

use super::FileChatRepository;
use super::integrity::verify_integrity_match;

impl FileChatRepository {
    pub(super) fn parse_chat_from_payload(
        &self,
        fallback_character_name: &str,
        file_name: &str,
        objects: Vec<Value>,
    ) -> Result<Chat, DomainError> {
        let mut records = objects.into_iter();
        let Some(mut metadata) = records.next() else {
            return Ok(Chat {
                user_name: "User".into(),
                character_name: fallback_character_name.into(),
                file_name: Some(strip_jsonl_extension(file_name).to_owned()),
                ..Default::default()
            });
        };

        let user_name = metadata
            .get("user_name")
            .and_then(Value::as_str)
            .unwrap_or("User")
            .to_string();
        let character_name = metadata
            .get("character_name")
            .and_then(Value::as_str)
            .unwrap_or(fallback_character_name)
            .to_string();
        let create_date = metadata
            .get("create_date")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let mut chat = Chat {
            user_name,
            character_name,
            create_date,
            messages: Vec::with_capacity(records.len()),
            file_name: Some(strip_jsonl_extension(file_name).to_string()),
            ..Default::default()
        };

        if let Some(chat_metadata) = metadata.get_mut("chat_metadata") {
            chat.chat_metadata = serde_json::from_value(chat_metadata.take()).map_err(|error| {
                DomainError::InvalidData(format!(
                    "Failed to parse chat metadata for {}: {}",
                    file_name, error
                ))
            })?;
        }

        for (index, obj) in records.enumerate() {
            let message = serde_json::from_value(obj).map_err(|error| {
                DomainError::InvalidData(format!(
                    "Failed to parse chat message at line {} for {}: {}",
                    index + 2,
                    file_name,
                    error
                ))
            })?;
            chat.add_message(message);
        }

        Ok(chat)
    }

    pub(super) fn build_payload_from_chat(chat: &Chat) -> Result<Vec<Value>, DomainError> {
        let mut objects = Vec::with_capacity(chat.messages.len() + 1);
        objects.push(serde_json::json!({
            "user_name": chat.user_name,
            "character_name": chat.character_name,
            "create_date": chat.create_date,
            "chat_metadata": chat.chat_metadata,
        }));

        for message in &chat.messages {
            objects.push(serde_json::to_value(message).map_err(|error| {
                DomainError::InternalError(format!("Failed to serialize chat message: {}", error))
            })?);
        }

        Ok(objects)
    }

    pub(super) async fn read_chat_integrity_if_exists(
        &self,
        path: &Path,
    ) -> Result<Option<String>, DomainError> {
        match self.read_chat_integrity_from_path(path).await {
            Err(DomainError::NotFound(_)) => Ok(None),
            result => result,
        }
    }

    /// Read a chat from a file
    pub(super) async fn read_chat_file(
        &self,
        character_name: &str,
        file_name: &str,
    ) -> Result<Chat, DomainError> {
        tracing::debug!("Reading chat file: {}/{}", character_name, file_name);

        let file_name = Self::normalize_jsonl_file_name(file_name)?;

        let path = self
            .resolve_character_chat_path(character_name, &file_name)
            .await?;
        let objects = {
            // On Windows replacing an open file can briefly hide its name.
            #[cfg(windows)]
            let _snapshot = self.acquire_payload_snapshot_lock(&path).await;
            read_payload(&path).await?
        };
        self.parse_chat_from_payload(character_name, &file_name, objects)
    }

    /// Write a chat to a file
    pub(super) async fn write_chat_file(
        &self,
        chat: &Chat,
        force: bool,
    ) -> Result<(), DomainError> {
        let file_name = chat
            .file_name
            .as_ref()
            .ok_or_else(|| DomainError::InvalidData("Chat file name is not set".to_string()))?;

        tracing::debug!("Writing chat file: {}/{}", chat.character_name, file_name);

        let path = self
            .resolve_character_chat_path(&chat.character_name, file_name)
            .await?;

        // Ensure the character directory exists
        let character_dir = self
            .resolve_character_chat_dir(&chat.character_name)
            .await?;
        if !character_dir.exists() {
            fs::create_dir_all(&character_dir).await.map_err(|e| {
                tracing::error!("Failed to create character directory: {}", e);
                DomainError::InternalError(format!("Failed to create character directory: {}", e))
            })?;
        }

        let objects = Self::build_payload_from_chat(chat)?;

        let incoming_integrity = validate_metadata_integrity(&objects[0]["chat_metadata"])?;
        {
            let _write_guard = self.acquire_payload_mutation_lock(&path).await;
            if !force {
                let existing_integrity = self.read_chat_integrity_if_exists(&path).await?;
                verify_integrity_match(existing_integrity.as_deref(), incoming_integrity)?;
            }
            write_payload(&path, &objects).await?;
        }

        Ok(())
    }
}
