use std::collections::HashSet;
use std::path::Path;

use tt_contracts::client_asset_paths::validate_path_segment;
use tt_domain::errors::DomainError;

use super::{is_image_filename, sprite_name_of};
use crate::zipkit::{self, MediaArchive};

pub(super) fn extract_sprite_pack(
    archive_path: &Path,
    destination: &Path,
) -> Result<Vec<String>, DomainError> {
    let mut archive = MediaArchive::open(archive_path)?;
    let sprites = select_sprites(&mut archive)?;
    let files: Vec<_> = sprites
        .iter()
        .map(|(index, name)| (*index, destination.join(name)))
        .collect();
    archive.extract(&files)?;
    Ok(sprites.into_iter().map(|(_, name)| name).collect())
}

fn select_sprites(archive: &mut MediaArchive) -> Result<Vec<(usize, String)>, DomainError> {
    let mut sprites = Vec::new();
    let mut names = HashSet::new();
    for index in 0..archive.len() {
        let entry = archive.entry(index)?;
        let (entry_path, display_name) = zipkit::enclosed_zip_entry_path_with_name(&entry)?;
        if entry.is_symlink() {
            return Err(DomainError::InvalidData(format!(
                "Sprite pack entry cannot be a symlink: {display_name}"
            )));
        }
        if contains_parent_segment(&display_name) || has_absolute_prefix(&display_name) {
            return Err(DomainError::InvalidData(format!(
                "Invalid sprite pack entry path: {display_name}"
            )));
        }
        if entry.is_dir() || is_ignored_path(&entry_path) {
            continue;
        }

        let Some(file_name) = entry_path.file_name().and_then(|name| name.to_str()) else {
            return Err(DomainError::InvalidData(
                "Sprite pack contains a non-UTF-8 filename".to_string(),
            ));
        };
        if !is_image_filename(file_name) {
            continue;
        }
        if !validate_path_segment(file_name) {
            return Err(DomainError::InvalidData(format!(
                "Sprite pack contains an invalid image filename: {display_name}"
            )));
        }

        let name = sprite_name_of(file_name);
        if !validate_path_segment(name) {
            return Err(DomainError::InvalidData(format!(
                "Sprite pack contains an invalid image filename: {display_name}"
            )));
        }
        if !names.insert(name.to_lowercase()) {
            return Err(DomainError::InvalidData(format!(
                "Sprite pack contains duplicate sprite name: {name}"
            )));
        }
        sprites.push((index, file_name.to_string()));
    }
    Ok(sprites)
}

fn contains_parent_segment(path: &str) -> bool {
    path.split(['/', '\\']).any(|segment| segment == "..")
}

fn has_absolute_prefix(path: &str) -> bool {
    path.starts_with('/') || path.starts_with('\\') || path.as_bytes().get(1) == Some(&b':')
}

fn is_ignored_path(path: &Path) -> bool {
    path.components()
        .any(|component| component.as_os_str() == "__MACOSX")
        || path
            .file_name()
            .is_some_and(|name| name == ".DS_Store" || name.to_string_lossy().starts_with("._"))
}
