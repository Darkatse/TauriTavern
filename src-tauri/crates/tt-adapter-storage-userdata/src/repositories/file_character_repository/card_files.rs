use std::collections::BTreeMap;
use std::path::PathBuf;

use serde_json::Value;
use tokio::fs;

use tt_contracts::observability::USER_VISIBLE_ERROR;
use tt_domain::errors::DomainError;
use tt_domain::json_document::JsonDocument;
use tt_domain::models::filename::{sanitize_filename, truncate_utf8_bytes};
use tt_ports::repositories::character_repository::StoredCharacter;
use tt_ports::repositories::sprite_repository::SpriteSet;

use super::FileCharacterRepository;
use crate::blocking::run_blocking;
use crate::png_card_metadata::{CardImage, read_character_data_from_png_file};
use crate::repositories::file_sprite_repository::{
    delete_files, is_image_extension, sprite_name_of,
};
use crate::zipkit::MediaArchive;

const EMBEDDED_URI_PREFIXES: [&str; 2] = ["embeded://", "embedded://"];
const GALLERY_VIDEO_EXTENSIONS: [&str; 9] = [
    "mp4", "avi", "mov", "wmv", "flv", "webm", "3gp", "mkv", "mpg",
];
const MAX_NAME_BYTES: usize = 200;

/// Derived from the card alone, so replacing or deleting it finds the same files.
#[derive(Default)]
pub(super) struct CardFiles {
    folder_key: String,
    folders: [CardFolder; 3],
}

#[derive(Default)]
struct CardFolder {
    directory: PathBuf,
    holds_sprites: bool,
    files: BTreeMap<String, CardFile>,
}

struct CardFile {
    entry: String,
    file_name: String,
}

struct CardAsset {
    index: usize,
    kind: String,
    name: String,
    extension: String,
    entry: String,
}

fn embedded_assets(card: &JsonDocument) -> impl Iterator<Item = CardAsset> {
    let assets: Vec<Value> = card
        .get(&["data", "assets"])
        .ok()
        .flatten()
        .unwrap_or_default();
    assets.into_iter().enumerate().filter_map(|(index, asset)| {
        let field = |key| {
            asset
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
        };
        let entry = EMBEDDED_URI_PREFIXES
            .iter()
            .find_map(|prefix| field("uri").strip_prefix(prefix))?;
        Some(CardAsset {
            index,
            kind: field("type").to_lowercase(),
            name: field("name").to_string(),
            extension: field("ext").to_lowercase(),
            entry: entry.to_string(),
        })
    })
}

fn icon_entry(card: &JsonDocument) -> Option<String> {
    embedded_assets(card)
        .filter(|asset| asset.kind == "icon")
        .min_by_key(|icon| !icon.name.eq_ignore_ascii_case("main"))
        .map(|icon| icon.entry)
}

fn is_media_extension(extension: &str) -> bool {
    is_image_extension(extension) || GALLERY_VIDEO_EXTENSIONS.contains(&extension)
}

/// ASCII names give the same file names as in SillyTavern.
fn asset_name(name: &str, separator: &str) -> String {
    let name = match name.rsplit_once('.') {
        Some((stem, extension)) if is_media_extension(&extension.to_lowercase()) => stem,
        _ => name,
    };
    let name = name
        .to_lowercase()
        .split(|ch: char| !ch.is_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(separator);
    sanitize_filename(truncate_utf8_bytes(&name, MAX_NAME_BYTES))
}

fn folder_key(character_name: &str) -> String {
    sanitize_filename(character_name).to_lowercase()
}

impl FileCharacterRepository {
    fn card_files(
        &self,
        card: &JsonDocument,
        character_name: &str,
    ) -> Result<CardFiles, DomainError> {
        let set = SpriteSet::parse(character_name)?;
        let sprites = self.characters_dir.join(set.relative_path());
        let gallery = self.user_images_dir.join(sanitize_filename(character_name));
        let mut backgrounds = CardFolder::new(sprites.join("backgrounds"), true);
        let mut sprites = CardFolder::new(sprites, true);
        let mut gallery = CardFolder::new(gallery, false);
        for asset in embedded_assets(card) {
            let entry_extension = asset.entry.rsplit_once('.').map_or("", |(_, ext)| ext);
            let Some(extension) = [asset.extension, entry_extension.to_lowercase()]
                .into_iter()
                .find(|extension| is_media_extension(extension))
            else {
                continue;
            };
            let is_image = is_image_extension(&extension);
            let (folder, label, separator) = match asset.kind.as_str() {
                "icon" | "user_icon" => continue,
                "emotion" | "expression" if is_image => (&mut sprites, "sprite", "-"),
                "background" if is_image => (&mut backgrounds, "background", "_"),
                _ => (&mut gallery, "misc", "_"),
            };
            let mut name = asset_name(&asset.name, separator);
            if name.is_empty() {
                name = format!("{label}-{}", asset.index);
            }
            folder.add(asset.entry, &name, separator, &extension);
        }
        Ok(CardFiles {
            folder_key: folder_key(character_name),
            folders: [backgrounds, sprites, gallery],
        })
    }

    pub(super) async fn stored_card_files(&self, file_stem: &str) -> CardFiles {
        let path = self.get_character_path(file_stem);
        if !path.exists() {
            return CardFiles::default();
        }
        let read = async {
            let json = read_character_data_from_png_file(&path).await?;
            let card = JsonDocument::parse(json.as_bytes())
                .map_err(|error| DomainError::InvalidData(error.to_string()))?;
            self.card_files(&card, &Self::decode_character(&json)?.name)
        };
        read.await.unwrap_or_else(|error| {
            tracing::warn!("Cannot tell which files belong to card '{file_stem}': {error}");
            CardFiles::default()
        })
    }

    /// Writes the card last, so a failed import keeps the stored one.
    pub(super) async fn import_packed_card(
        &self,
        mut archive: MediaArchive,
        file_stem: &str,
        character_name: &str,
        card: JsonDocument,
    ) -> Result<StoredCharacter, DomainError> {
        let mut files = self
            .card_files(&card, character_name)
            .unwrap_or_else(|error| {
                tracing::error!(
                    target: USER_VISIBLE_ERROR,
                    "The files of character '{}' cannot be stored: {}",
                    character_name,
                    error
                );
                CardFiles::default()
            });
        let mut previous = self.stored_card_files(file_stem).await;
        previous.forget_files_of(&files);

        let mut missing = files.forget_missing(&archive);
        let icon = icon_entry(&card);
        let icon_index = icon.as_deref().and_then(|entry| archive.index_of(entry));
        if icon_index.is_none() {
            missing.extend(icon);
        }
        let (icon, files) = run_blocking(move || {
            let icon = icon_index.map(|index| archive.read(index)).transpose()?;
            files.extract(&mut archive)?;
            Ok((icon, files))
        })
        .await?;
        files.delete_other_formats().await?;
        let image = self.packed_card_image(character_name, icon).await?;
        let stored = self
            .store_imported_card(file_stem, CardImage::Bytes(image), card)
            .await?;

        if !missing.is_empty() {
            tracing::warn!("Entries missing from the card archive: {missing:?}");
            tracing::error!(
                target: USER_VISIBLE_ERROR,
                "Character '{}' was imported, but {} of its files are missing from the archive.",
                character_name,
                missing.len()
            );
        }
        if let Err(error) = self.delete_card_files(previous, file_stem).await {
            tracing::error!(
                target: USER_VISIBLE_ERROR,
                "Character '{}' was replaced, but some files of the previous card could not be deleted: {}",
                character_name,
                error
            );
        }
        Ok(stored)
    }

    async fn packed_card_image(
        &self,
        character_name: &str,
        icon: Option<Vec<u8>>,
    ) -> Result<Vec<u8>, DomainError> {
        if let Some(icon) = icon {
            match self.avatar_images.process(icon, None).await {
                Ok(image) => return Ok(image),
                Err(error) => tracing::error!(
                    target: USER_VISIBLE_ERROR,
                    "The avatar of character '{}' cannot be used, so it was replaced by the default avatar: {}",
                    character_name,
                    error
                ),
            }
        }
        self.read_default_avatar().await
    }

    pub(super) async fn delete_card_files(
        &self,
        card_files: CardFiles,
        file_stem: &str,
    ) -> Result<(), DomainError> {
        if card_files.is_empty() {
            return Ok(());
        }
        let is_shared = self
            .load_shallow_character_index()
            .await?
            .iter()
            .any(|other| {
                other.file_name.as_deref() != Some(file_stem)
                    && folder_key(&other.name) == card_files.folder_key
            });
        if is_shared {
            return Ok(());
        }
        card_files.delete().await
    }
}

impl CardFiles {
    fn is_empty(&self) -> bool {
        self.folders.iter().all(|folder| folder.files.is_empty())
    }

    fn forget_files_of(&mut self, other: &Self) {
        if self.folder_key != other.folder_key {
            return;
        }
        for (folder, other) in self.folders.iter_mut().zip(&other.folders) {
            folder
                .files
                .retain(|identity, _| !other.files.contains_key(identity));
        }
    }

    fn forget_missing(&mut self, archive: &MediaArchive) -> Vec<String> {
        self.folders
            .iter_mut()
            .flat_map(|folder| {
                folder
                    .files
                    .extract_if(.., |_, file| archive.index_of(&file.entry).is_none())
            })
            .map(|(_, file)| file.entry)
            .collect()
    }

    fn extract(&self, archive: &mut MediaArchive) -> Result<(), DomainError> {
        let mut files = Vec::new();
        for folder in &self.folders {
            for file in folder.files.values() {
                if let Some(index) = archive.index_of(&file.entry) {
                    files.push((index, folder.directory.join(&file.file_name)));
                }
            }
        }
        archive.extract(&files)
    }

    async fn delete_other_formats(&self) -> Result<(), DomainError> {
        for folder in &self.folders {
            folder.delete_other_formats().await?;
        }
        Ok(())
    }

    async fn delete(&self) -> Result<(), DomainError> {
        let mut result = Ok(());
        for folder in &self.folders {
            result = result.and(folder.delete().await);
        }
        result
    }
}

impl CardFolder {
    fn new(directory: PathBuf, holds_sprites: bool) -> Self {
        Self {
            directory,
            holds_sprites,
            files: BTreeMap::new(),
        }
    }

    /// The gallery also holds the user's own pictures.
    fn identity<'a>(&self, file_name: &'a str) -> &'a str {
        if self.holds_sprites {
            sprite_name_of(file_name)
        } else {
            file_name
        }
    }

    fn add(&mut self, entry: String, name: &str, separator: &str, extension: &str) {
        let mut file_name = format!("{name}.{extension}");
        let mut number = 0;
        while self.files.contains_key(self.identity(&file_name)) {
            number += 1;
            file_name = format!("{name}{separator}{number}.{extension}");
        }
        let identity = self.identity(&file_name).to_string();
        self.files.insert(identity, CardFile { entry, file_name });
    }

    async fn delete_other_formats(&self) -> Result<(), DomainError> {
        delete_files(&self.directory, |file| {
            self.files
                .get(self.identity(file))
                .is_some_and(|new| new.file_name != file)
        })
        .await
    }

    async fn delete(&self) -> Result<(), DomainError> {
        let result = delete_files(&self.directory, |file| {
            self.files.contains_key(self.identity(file))
        })
        .await;
        let _ = fs::remove_dir(&self.directory).await;
        result
    }
}
