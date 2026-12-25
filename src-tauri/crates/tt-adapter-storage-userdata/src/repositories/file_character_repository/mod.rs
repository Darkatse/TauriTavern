mod card_files;
mod helpers;
mod importer;
mod repository;
mod shallow_index;

#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::Mutex;
use tt_ports::avatar_images::AvatarImageProcessor;

use self::shallow_index::CharacterShallowIndexCache;
use tt_adapter_storage_core::{FileChatRepository, chat_directory_identity::SharedChatAliasStore};

/// File-based character repository implementation.
pub struct FileCharacterRepository {
    characters_dir: PathBuf,
    chats_dir: PathBuf,
    user_images_dir: PathBuf,
    default_avatar_path: PathBuf,
    avatar_images: Arc<dyn AvatarImageProcessor>,
    shallow_index_path: PathBuf,
    shallow_index_cache: Mutex<Option<Arc<CharacterShallowIndexCache>>>,
    chat_aliases: SharedChatAliasStore,
    chat_repository: Arc<FileChatRepository>,
}

impl FileCharacterRepository {
    pub fn with_chat_repository(
        characters_dir: PathBuf,
        chats_dir: PathBuf,
        user_images_dir: PathBuf,
        default_avatar_path: PathBuf,
        avatar_images: Arc<dyn AvatarImageProcessor>,
        chat_aliases: SharedChatAliasStore,
        chat_repository: Arc<FileChatRepository>,
    ) -> Self {
        let shallow_index_path = character_shallow_index_path_for_characters_dir(&characters_dir);
        Self {
            characters_dir,
            chats_dir,
            user_images_dir,
            default_avatar_path,
            avatar_images,
            shallow_index_path,
            shallow_index_cache: Mutex::new(None),
            chat_aliases,
            chat_repository,
        }
    }

    /// Release the idle projection without waiting for readers or invalidating the on-disk index.
    pub fn release_memory_cache(&self) {
        if let Ok(mut cache) = self.shallow_index_cache.try_lock() {
            *cache = None;
        }
    }
}

fn character_shallow_index_path_for_characters_dir(characters_dir: &Path) -> PathBuf {
    characters_dir
        .parent()
        .map(|default_user_dir| {
            default_user_dir
                .join("user")
                .join("cache")
                .join("character_shallow_index_v1.json")
        })
        .unwrap_or_else(|| characters_dir.join("character_shallow_index_v1.json"))
}
