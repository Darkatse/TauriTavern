use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct UserDirectory {
    pub thumbnails_bg: PathBuf,
    pub thumbnails_avatar: PathBuf,
    pub thumbnails_persona: PathBuf,
    pub avatars: PathBuf,
    pub user_images: PathBuf,
    pub characters: PathBuf,
    pub backgrounds: PathBuf,
    pub extensions: PathBuf,
    pub assets: PathBuf,
    pub files: PathBuf,
}

impl UserDirectory {
    pub fn default_user(data_root: &Path) -> Self {
        let root = data_root.join("default-user");

        Self {
            thumbnails_bg: root.join("thumbnails/bg"),
            thumbnails_avatar: root.join("thumbnails/avatar"),
            thumbnails_persona: root.join("thumbnails/persona"),
            avatars: root.join("User Avatars"),
            user_images: root.join("user/images"),
            characters: root.join("characters"),
            backgrounds: root.join("backgrounds"),
            extensions: root.join("extensions"),
            assets: root.join("assets"),
            files: root.join("user/files"),
        }
    }
}
