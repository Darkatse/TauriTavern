use chrono::{SecondsFormat, Utc};
use serde::de::IgnoredAny;
use serde_json::value::RawValue;
use serde_json::{Value, json};
use std::borrow::Cow;
use std::path::Path;
use std::string::FromUtf8Error;

use tokio::fs;

use crate::png_card_metadata::{read_character_data_from_png, write_character_data_to_png};
use tt_adapter_storage_core::file_system::{replace_file, unique_temp_path};
use tt_contracts::client_asset_paths::validate_path_segment;
use tt_domain::errors::DomainError;
use tt_domain::json_document::JsonDocument;
use tt_domain::models::character::Character;
use tt_domain::models::chat::{
    humanized_date as humanized_chat_date,
    normalize_chat_file_stem as normalize_domain_chat_file_stem, truncate_chat_file_stem_prefix,
};
use tt_domain::models::filename::sanitize_filename;
use tt_ports::repositories::character_repository::StoredCharacter;

use super::FileCharacterRepository;
use crate::zipkit::{MediaArchive, run_blocking};

struct ImportedCharacterCard {
    character: Character,
    card: JsonDocument,
}

enum CardCarrier {
    Png(Vec<u8>),
    Json,
    Charx(MediaArchive),
}

#[derive(Clone, Copy)]
pub(super) enum CharacterImportMode<'a> {
    New {
        preserve_file_name: Option<&'a str>,
    },
    Replace {
        file_stem: &'a str,
        primary_lorebook: &'a str,
    },
}

impl FileCharacterRepository {
    fn parse_hex_escape(digits: &[u8]) -> Option<u16> {
        if digits.len() != 4 {
            return None;
        }

        let mut value = 0u16;
        for digit in digits {
            let nibble = match digit {
                b'0'..=b'9' => digit - b'0',
                b'a'..=b'f' => digit - b'a' + 10,
                b'A'..=b'F' => digit - b'A' + 10,
                _ => return None,
            };
            value = (value << 4) | nibble as u16;
        }

        Some(value)
    }

    fn normalize_json_surrogate_escapes(json_data: &str) -> Cow<'_, str> {
        let bytes = json_data.as_bytes();
        let mut output: Option<String> = None;
        let mut copy_start = 0usize;
        let mut index = 0usize;

        while index < bytes.len() {
            if index + 6 <= bytes.len()
                && bytes[index] == b'\\'
                && bytes[index + 1] == b'u'
                && Self::is_unescaped_backslash(bytes, index)
                && let Some(code) = Self::parse_hex_escape(&bytes[index + 2..index + 6])
            {
                let is_high_surrogate = (0xD800..=0xDBFF).contains(&code);
                let is_low_surrogate = (0xDC00..=0xDFFF).contains(&code);

                if is_high_surrogate {
                    let has_valid_low_pair = if index + 12 <= bytes.len()
                        && bytes[index + 6] == b'\\'
                        && bytes[index + 7] == b'u'
                    {
                        match Self::parse_hex_escape(&bytes[index + 8..index + 12]) {
                            Some(next) => (0xDC00..=0xDFFF).contains(&next),
                            None => false,
                        }
                    } else {
                        false
                    };

                    if has_valid_low_pair {
                        index += 12;
                        continue;
                    }

                    let out = output.get_or_insert_with(|| String::with_capacity(json_data.len()));
                    out.push_str(&json_data[copy_start..index]);
                    out.push_str("\\uFFFD");
                    index += 6;
                    copy_start = index;
                    continue;
                }

                if is_low_surrogate {
                    let out = output.get_or_insert_with(|| String::with_capacity(json_data.len()));
                    out.push_str(&json_data[copy_start..index]);
                    out.push_str("\\uFFFD");
                    index += 6;
                    copy_start = index;
                    continue;
                }
            }

            index += 1;
        }

        if let Some(mut out) = output {
            out.push_str(&json_data[copy_start..]);
            Cow::Owned(out)
        } else {
            Cow::Borrowed(json_data)
        }
    }

    fn is_unescaped_backslash(bytes: &[u8], index: usize) -> bool {
        let mut preceding = 0usize;
        let mut cursor = index;

        while cursor > 0 {
            cursor -= 1;
            if bytes[cursor] != b'\\' {
                break;
            }
            preceding += 1;
        }

        preceding.is_multiple_of(2)
    }

    fn has_canonical_data_payload(raw_value: &Value) -> bool {
        matches!(
            raw_value.get("spec").and_then(Value::as_str),
            Some("chara_card_v2" | "chara_card_v3")
        ) && raw_value.get("data").is_some_and(Value::is_object)
    }

    pub(crate) fn sync_canonical_data_fields(character: &mut Character, raw_value: &Value) {
        if !Self::has_canonical_data_payload(raw_value) {
            return;
        }

        if raw_value
            .pointer("/data/name")
            .and_then(Value::as_str)
            .is_some_and(|name| !name.trim().is_empty())
        {
            character.name = character.data.name.clone();
        }
        if raw_value
            .pointer("/data/description")
            .is_some_and(Value::is_string)
        {
            character.description = character.data.description.clone();
        }
        if raw_value
            .pointer("/data/personality")
            .is_some_and(Value::is_string)
        {
            character.personality = character.data.personality.clone();
        }
        if raw_value
            .pointer("/data/scenario")
            .is_some_and(Value::is_string)
        {
            character.scenario = character.data.scenario.clone();
        }
        if raw_value
            .pointer("/data/first_mes")
            .is_some_and(Value::is_string)
        {
            character.first_mes = character.data.first_mes.clone();
        }
        if raw_value
            .pointer("/data/mes_example")
            .is_some_and(Value::is_string)
        {
            character.mes_example = character.data.mes_example.clone();
        }
        if raw_value
            .pointer("/data/tags")
            .is_some_and(|value| value.is_array() || value.is_string())
        {
            character.tags = character.data.tags.clone();
        }

        character.talkativeness = raw_value
            .pointer("/data/extensions/talkativeness")
            .map(|_| character.data.extensions.talkativeness())
            .unwrap_or(0.5);

        character.fav = raw_value
            .pointer("/data/extensions/fav")
            .map(|_| character.data.extensions.fav())
            .unwrap_or(false);

        if raw_value
            .pointer("/data/creator")
            .is_some_and(Value::is_string)
        {
            character.creator = character.data.creator.clone();
        }

        if raw_value
            .pointer("/data/creator_notes")
            .is_some_and(Value::is_string)
        {
            character.creator_notes = character.data.creator_notes.clone();
        }

        if raw_value
            .pointer("/data/character_version")
            .is_some_and(Value::is_string)
        {
            character.character_version = character.data.character_version.clone();
        }
    }

    fn parse_imported_character_json(
        &self,
        json_data: &str,
    ) -> Result<ImportedCharacterCard, DomainError> {
        let normalized_json = Self::normalize_json_surrogate_escapes(json_data);
        let invalid_json = |error: serde_json::Error| {
            DomainError::InvalidData(format!(
                "Failed to parse imported character JSON: {}",
                error
            ))
        };

        let raw_value: Value = serde_json::from_str(&normalized_json).map_err(invalid_json)?;
        let has_talkativeness = raw_value.get("talkativeness").is_some()
            || raw_value
                .pointer("/data/extensions/talkativeness")
                .is_some();

        let mut character = Character::from_card_value(&raw_value).ok_or_else(|| {
            DomainError::InvalidData("Imported character payload must be a JSON object".to_string())
        })?;

        Self::apply_legacy_aliases(&mut character, &raw_value);
        Self::sync_canonical_data_fields(&mut character, &raw_value);
        Self::normalize_imported_character(&mut character)?;
        if !has_talkativeness
            && character.talkativeness == 0.0
            && character.data.extensions.talkativeness() == 0.0
        {
            character.talkativeness = 0.5;
            character.data.extensions.set_talkativeness(0.5);
        }

        Ok(ImportedCharacterCard {
            character,
            card: JsonDocument::parse(normalized_json.as_bytes()).map_err(invalid_json)?,
        })
    }

    fn apply_legacy_aliases(character: &mut Character, raw_value: &Value) {
        if character.creator_notes.trim().is_empty()
            && let Some(value) = raw_value.get("creatorcomment").and_then(Value::as_str)
        {
            character.creator_notes = value.to_string();
        }

        if character.name.trim().is_empty()
            && let Some(value) = raw_value.get("char_name").and_then(Value::as_str)
        {
            character.name = value.to_string();
        }

        if character.description.trim().is_empty()
            && let Some(value) = raw_value.get("char_persona").and_then(Value::as_str)
        {
            character.description = value.to_string();
        }

        if character.first_mes.trim().is_empty()
            && let Some(value) = raw_value.get("char_greeting").and_then(Value::as_str)
        {
            character.first_mes = value.to_string();
        }

        if character.mes_example.trim().is_empty()
            && let Some(value) = raw_value.get("example_dialogue").and_then(Value::as_str)
        {
            character.mes_example = value.to_string();
        }

        if character.scenario.trim().is_empty()
            && let Some(value) = raw_value.get("world_scenario").and_then(Value::as_str)
        {
            character.scenario = value.to_string();
        }
    }

    fn sync_string_field(primary: &mut String, secondary: &mut String) {
        if primary.trim().is_empty() && !secondary.trim().is_empty() {
            *primary = secondary.clone();
        } else if secondary.trim().is_empty() && !primary.trim().is_empty() {
            *secondary = primary.clone();
        }
    }

    pub(crate) fn normalize_imported_character(
        character: &mut Character,
    ) -> Result<(), DomainError> {
        Self::sync_string_field(&mut character.name, &mut character.data.name);
        Self::sync_string_field(&mut character.description, &mut character.data.description);
        Self::sync_string_field(&mut character.personality, &mut character.data.personality);
        Self::sync_string_field(&mut character.scenario, &mut character.data.scenario);
        Self::sync_string_field(&mut character.first_mes, &mut character.data.first_mes);
        Self::sync_string_field(&mut character.mes_example, &mut character.data.mes_example);
        Self::sync_string_field(&mut character.creator, &mut character.data.creator);
        Self::sync_string_field(
            &mut character.creator_notes,
            &mut character.data.creator_notes,
        );
        Self::sync_string_field(
            &mut character.character_version,
            &mut character.data.character_version,
        );
        character.name = character.name.trim().to_string();
        if character.name.is_empty() {
            return Err(DomainError::InvalidData(
                "Character name is missing".to_string(),
            ));
        }
        character.data.name = character.name.clone();

        if character.tags.is_empty() && !character.data.tags.is_empty() {
            character.tags = character.data.tags.clone();
        } else if character.data.tags.is_empty() && !character.tags.is_empty() {
            character.data.tags = character.tags.clone();
        }

        let top_talkativeness = character.talkativeness;
        let data_talkativeness = character.data.extensions.talkativeness();
        if top_talkativeness == 0.0 && data_talkativeness != 0.0 {
            character.talkativeness = data_talkativeness;
        } else if character.data.extensions.get("talkativeness").is_none() {
            character
                .data
                .extensions
                .set_talkativeness(top_talkativeness);
        }

        let fav = character.fav || character.data.extensions.fav();
        character.fav = fav;
        if character.data.extensions.get("fav").is_none() {
            character.data.extensions.set_fav(fav);
        }

        if character.spec.trim().is_empty() {
            character.spec = "chara_card_v2".to_string();
        }
        if character.spec_version.trim().is_empty() {
            character.spec_version = "2.0".to_string();
        }

        character.chat = Self::normalize_chat_file_stem(&character.chat, &character.name);

        Ok(())
    }

    fn normalize_preserved_file_stem(raw_name: &str) -> Result<String, DomainError> {
        let Some(stem) = raw_name.strip_suffix(".png") else {
            return Err(DomainError::InvalidData(
                "Preserved file name is invalid".to_string(),
            ));
        };
        if stem.is_empty() || !validate_path_segment(raw_name) {
            return Err(DomainError::InvalidData(
                "Preserved file name is invalid".to_string(),
            ));
        }

        Ok(stem.to_string())
    }

    fn resolve_import_file_stem(
        &self,
        character: &Character,
        source_path: &Path,
        preserve_file_name: Option<&str>,
    ) -> Result<String, DomainError> {
        if let Some(name) = preserve_file_name {
            return Self::normalize_preserved_file_stem(name);
        }

        let mut base = sanitize_filename(&character.name);
        if base.is_empty() {
            base = source_path
                .file_stem()
                .and_then(|value| value.to_str())
                .map(sanitize_filename)
                .unwrap_or_default();
        }

        if base.is_empty() {
            return Err(DomainError::InvalidData(
                "Unable to determine character file name".to_string(),
            ));
        }

        Ok(self.ensure_unique_file_stem(&base))
    }

    pub(super) fn ensure_unique_file_stem(&self, base: &str) -> String {
        let mut candidate = base.to_string();
        let mut suffix = 1;

        while self.get_character_path(&candidate).exists() {
            candidate = format!("{}{}", base, suffix);
            suffix += 1;
        }

        candidate
    }

    fn chat_file_stem(name: &str, suffix: &str) -> String {
        let sanitized_name = sanitize_filename(name);
        let suffix = format!(" - {suffix}");
        let prefix = truncate_chat_file_stem_prefix(&sanitized_name, &suffix);
        let stem = format!("{prefix}{suffix}");
        let normalized = normalize_domain_chat_file_stem(&stem);

        normalized.unwrap_or_else(|| "chat".to_string())
    }

    fn fallback_chat_file_stem(name: &str) -> String {
        Self::chat_file_stem(name, "chat")
    }

    fn normalize_chat_file_stem(chat_name: &str, character_name: &str) -> String {
        if !chat_name.trim().is_empty()
            && let Some(normalized) = normalize_domain_chat_file_stem(chat_name)
        {
            return normalized;
        }

        Self::fallback_chat_file_stem(character_name)
    }

    fn prepare_imported_character_for_storage(character: &mut Character, file_stem: &str) {
        // Match SillyTavern import semantics: imported cards lose local-only state.
        let now = Utc::now();
        character.create_date = now.to_rfc3339_opts(SecondsFormat::Millis, true);
        character.file_name = Some(file_stem.to_string());
        character.avatar = format!("{}.png", file_stem);
        character.chat = Self::chat_file_stem(&character.name, &humanized_chat_date(now));
        character.fav = false;
    }

    fn prepare_imported_character(
        &self,
        character: &mut Character,
        source_path: &Path,
        mode: CharacterImportMode<'_>,
    ) -> Result<String, DomainError> {
        let file_stem = match mode {
            CharacterImportMode::New { preserve_file_name } => {
                self.resolve_import_file_stem(character, source_path, preserve_file_name)?
            }
            CharacterImportMode::Replace { file_stem, .. } => file_stem.to_string(),
        };

        Self::prepare_imported_character_for_storage(character, &file_stem);

        Ok(file_stem)
    }

    fn apply_spec_card_import_state(
        card: &mut JsonDocument,
        character: &Character,
        primary_lorebook: Option<&str>,
    ) -> serde_json::Result<()> {
        let name = Value::from(character.name.as_str());
        card.set("name", &name);
        card.set("chat", &Value::from(character.chat.as_str()));
        card.set("create_date", &Value::from(character.create_date.as_str()));
        card.set("fav", &Value::Bool(false));

        let Some(data) = card.object_mut(&["data"])? else {
            return Ok(());
        };
        data.set("name", &name);

        match data.object_mut(&["extensions"])? {
            Some(extensions) => {
                extensions.set("fav", &Value::Bool(false));
                if let Some(primary_lorebook) = primary_lorebook {
                    extensions.set("world", &Value::from(primary_lorebook));
                }
            }
            None => {
                if let Some(primary_lorebook) = primary_lorebook {
                    data.set(
                        "extensions",
                        &json!({ "fav": false, "world": primary_lorebook }),
                    );
                }
            }
        }

        for (field, path) in [
            ("description", &["data", "description"][..]),
            ("personality", &["data", "personality"]),
            ("scenario", &["data", "scenario"]),
            ("first_mes", &["data", "first_mes"]),
            ("mes_example", &["data", "mes_example"]),
            ("tags", &["data", "tags"]),
            ("talkativeness", &["data", "extensions", "talkativeness"]),
        ] {
            if let Some(text) = card.get::<Box<RawValue>>(path)? {
                card.set(field, text);
            }
        }

        Ok(())
    }

    /// The projection supplies the V2 fields of a V1 card, except the open `data.extensions` and `data.character_book`.
    fn convert_legacy_card(
        card: &mut JsonDocument,
        character: &Character,
        primary_lorebook: Option<&str>,
    ) -> serde_json::Result<()> {
        let mut projection = JsonDocument::from_serialize(&character.to_v2())?;
        let data = projection.object_entry(&["data"])?;
        data.remove("extensions");
        data.remove("character_book");
        card.merge(projection)?;

        let extensions = card.object_entry(&["data", "extensions"])?;
        extensions.set("talkativeness", &json!(character.talkativeness));
        extensions.set("fav", &Value::Bool(false));
        if let Some(primary_lorebook) = primary_lorebook {
            extensions.set("world", &Value::from(primary_lorebook));
        }

        Ok(())
    }

    fn prepare_imported_card(
        card: &mut JsonDocument,
        character: &Character,
        mode: CharacterImportMode<'_>,
    ) -> Result<(), DomainError> {
        let primary_lorebook = match mode {
            CharacterImportMode::Replace {
                primary_lorebook, ..
            } => Some(primary_lorebook),
            CharacterImportMode::New { .. } => None,
        };

        card.remove("json_data");
        card.get::<IgnoredAny>(&["spec"])
            .and_then(|spec| match spec {
                Some(_) => Self::apply_spec_card_import_state(card, character, primary_lorebook),
                None => Self::convert_legacy_card(card, character, primary_lorebook),
            })
            .map_err(|error| {
                DomainError::InvalidData(format!(
                    "Failed to prepare imported character card: {}",
                    error
                ))
            })
    }

    pub(super) async fn persist_character_card_json(
        &self,
        file_stem: &str,
        base_image_data: &[u8],
        card_json: String,
    ) -> Result<StoredCharacter, DomainError> {
        let character = Self::decode_character(&card_json)?;
        let image_data = write_character_data_to_png(base_image_data, &card_json)?;
        let target_path = self.get_character_path(file_stem);
        let temp_path = unique_temp_path(&target_path);

        fs::write(&temp_path, image_data).await.map_err(|e| {
            DomainError::InternalError(format!(
                "Failed to write imported character temp file {}: {}",
                temp_path.display(),
                e
            ))
        })?;
        replace_file(&temp_path, &target_path).await?;
        self.clear_shallow_index_cache().await;

        let character = self.with_file_facts(character, &target_path).await?;
        Ok(StoredCharacter {
            character,
            card_json,
        })
    }

    pub(super) async fn import_character_file(
        &self,
        file_path: &Path,
        mode: CharacterImportMode<'_>,
    ) -> Result<StoredCharacter, DomainError> {
        let (card_json, carrier) = Self::read_card_file(file_path).await?;
        let ImportedCharacterCard {
            mut character,
            mut card,
        } = self.parse_imported_character_json(&card_json)?;
        let file_stem = self.prepare_imported_character(&mut character, file_path, mode)?;
        Self::prepare_imported_card(&mut card, &character, mode)?;

        let image = match carrier {
            CardCarrier::Png(image) => image,
            CardCarrier::Json => self.read_default_avatar().await?,
            CardCarrier::Charx(archive) => {
                return self
                    .import_packed_card(archive, &file_stem, &character.name, &card)
                    .await;
            }
        };
        self.persist_character_card_json(&file_stem, &image, card.to_string())
            .await
    }

    async fn read_card_file(file_path: &Path) -> Result<(String, CardCarrier), DomainError> {
        let read_error =
            |error| DomainError::file_io("Read character", file_path.display().to_string(), error);
        let invalid_text = |error: FromUtf8Error| {
            DomainError::InvalidData(format!("Character card is not UTF-8 text: {error}"))
        };

        match file_path
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => {
                let image = fs::read(file_path).await.map_err(read_error)?;
                let card_json = read_character_data_from_png(&image)?;
                Ok((card_json, CardCarrier::Png(image)))
            }
            "json" => {
                let card_json = fs::read(file_path).await.map_err(read_error)?;
                let card_json = String::from_utf8(card_json).map_err(invalid_text)?;
                Ok((card_json, CardCarrier::Json))
            }
            "charx" => {
                let path = file_path.to_path_buf();
                let (card_json, archive) = run_blocking(move || {
                    let mut archive = MediaArchive::open(&path)?;
                    let index = archive.index_of("card.json").ok_or_else(|| {
                        DomainError::InvalidData("The archive has no card.json".to_string())
                    })?;
                    Ok((archive.read(index)?, archive))
                })
                .await?;
                let card_json = String::from_utf8(card_json).map_err(invalid_text)?;
                Ok((card_json, CardCarrier::Charx(archive)))
            }
            extension => Err(DomainError::InvalidData(format!(
                "Unsupported file format: {}",
                extension
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::FileCharacterRepository;

    #[test]
    fn preserved_avatar_filename_is_an_exact_identity() {
        assert_eq!(
            FileCharacterRepository::normalize_preserved_file_stem(" Alice#1.png")
                .expect("valid exact avatar filename"),
            " Alice#1"
        );
        assert_eq!(
            FileCharacterRepository::normalize_preserved_file_stem("Legacy\u{0080}.png")
                .expect("legacy C1 filename"),
            "Legacy\u{0080}"
        );
        for invalid in [
            "Alice.PNG",
            "Alice.png ",
            "folder/Alice.png",
            "Alice.png?cache=1",
            "Bad\u{007F}.png",
        ] {
            assert!(FileCharacterRepository::normalize_preserved_file_stem(invalid).is_err());
        }
    }

    #[test]
    fn normalize_imported_character_chat_uses_shared_chat_file_contract() {
        assert_eq!(
            FileCharacterRepository::normalize_chat_file_stem(" Story.jsonl", "Alice"),
            " Story"
        );
        assert_eq!(
            FileCharacterRepository::normalize_chat_file_stem("Story.JSONL", "Alice"),
            "Story.JSONL"
        );
        assert_eq!(
            FileCharacterRepository::normalize_chat_file_stem("Story.jsonl ", "Alice"),
            "Story.jsonl "
        );
    }

    #[test]
    fn normalize_json_surrogate_escapes_replaces_lone_high_surrogate() {
        let input = r#"{"first_mes":"Hello \uD83D"}"#;
        let normalized = FileCharacterRepository::normalize_json_surrogate_escapes(input);

        assert_eq!(normalized.as_ref(), r#"{"first_mes":"Hello \uFFFD"}"#);
    }

    #[test]
    fn normalize_json_surrogate_escapes_keeps_valid_surrogate_pair() {
        let input = r#"{"first_mes":"Hello \uD83D\uDE00"}"#;
        let normalized = FileCharacterRepository::normalize_json_surrogate_escapes(input);

        assert_eq!(normalized.as_ref(), input);
    }
}
