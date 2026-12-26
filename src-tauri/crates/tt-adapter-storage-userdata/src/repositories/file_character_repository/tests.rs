use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use serde_json::{Value, json};
use tokio::fs;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use crate::png_card_metadata::{
    is_png_bytes, read_character_data_from_png, read_text_chunks_from_png,
    write_character_data_to_png,
};
use tt_adapter_storage_core::{
    FileChatRepository,
    chat_directory_identity::new_shared_chat_alias_store_for_user_dir,
    png_metadata::{replace_text_chunks, write_text_chunk},
};
use tt_domain::errors::DomainError;
use tt_ports::avatar_images::{AvatarImageProcessor, ImageCrop};
use tt_ports::repositories::character_repository::{
    CHARACTER_CREATE_WARNING_AVATAR_IMPORT_FAILED, CharacterRepository,
};

use super::FileCharacterRepository;

fn write_card(image: &[u8], card_json: &str) -> Result<Vec<u8>, DomainError> {
    let mut png = Vec::new();
    write_character_data_to_png(Cursor::new(image), card_json, &mut png)?;
    Ok(png)
}

fn read_card(png: &[u8]) -> Result<String, DomainError> {
    read_character_data_from_png(Cursor::new(png))
}

fn build_minimal_png() -> Vec<u8> {
    let image = DynamicImage::ImageRgba8(RgbaImage::new(1, 1));
    let mut output = Vec::new();
    let mut cursor = Cursor::new(&mut output);
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .expect("should build png image");
    output
}

fn build_distinct_png() -> Vec<u8> {
    let mut image = RgbaImage::new(2, 2);
    image.put_pixel(0, 0, Rgba([255, 0, 0, 255]));
    image.put_pixel(1, 0, Rgba([0, 255, 0, 255]));
    image.put_pixel(0, 1, Rgba([0, 0, 255, 255]));
    image.put_pixel(1, 1, Rgba([255, 255, 0, 255]));

    let image = DynamicImage::ImageRgba8(image);
    let mut output = Vec::new();
    let mut cursor = Cursor::new(&mut output);
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .expect("should build png image");
    output
}

/// Keeps PNG bytes and rejects anything else.
struct PngAvatarImages;

#[async_trait]
impl AvatarImageProcessor for PngAvatarImages {
    async fn process(
        &self,
        image: Vec<u8>,
        crop: Option<ImageCrop>,
    ) -> Result<Vec<u8>, DomainError> {
        assert!(crop.is_none(), "character repository tests do not crop");
        if is_png_bytes(&image) {
            Ok(image)
        } else {
            Err(DomainError::InvalidData("Not a PNG avatar".into()))
        }
    }
}

async fn repository_for_root(root: &Path) -> FileCharacterRepository {
    let characters_dir = root.join("characters");
    let chats_dir = root.join("chats");
    let default_avatar = root.join("default.png");

    fs::create_dir_all(&characters_dir)
        .await
        .expect("create characters dir");
    fs::create_dir_all(&chats_dir)
        .await
        .expect("create chats dir");
    fs::write(&default_avatar, build_minimal_png())
        .await
        .expect("write default avatar");

    let chat_aliases = new_shared_chat_alias_store_for_user_dir(root);
    let chat_repository = Arc::new(FileChatRepository::with_chat_aliases(
        characters_dir.clone(),
        chats_dir.clone(),
        root.join("group chats"),
        root.join("backups"),
        chat_aliases.clone(),
    ));

    FileCharacterRepository::with_chat_repository(
        characters_dir,
        chats_dir,
        root.join("user/images"),
        default_avatar,
        Arc::new(PngAvatarImages),
        chat_aliases,
        chat_repository,
    )
}

fn character_card(name: &str, first_mes: &str) -> Value {
    json!({
        "spec": "chara_card_v2",
        "spec_version": "2.0",
        "name": name,
        "first_mes": first_mes,
        "data": { "name": name, "first_mes": first_mes },
    })
}

async fn create_character(repository: &FileCharacterRepository, name: &str) {
    repository
        .create_with_avatar(name, character_card(name, "hello").to_string(), None, None)
        .await
        .expect("create character");
}

fn shallow_index_path(root: &Path) -> PathBuf {
    root.join("user")
        .join("cache")
        .join("character_shallow_index_v1.json")
}

#[tokio::test]
async fn find_by_name_preserves_nonstandard_create_date() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "name": "Invalid Date Character",
        "description": "desc",
        "personality": "persona",
        "first_mes": "hello",
        "create_date": "not-a-date",
    });

    let source_png = write_card(
        &build_minimal_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");

    let character_path = temp.path().join("characters").join("InvalidDate.png");
    fs::write(&character_path, source_png)
        .await
        .expect("write character png");

    let loaded = repository
        .find_by_name("InvalidDate")
        .await
        .expect("load character")
        .character;

    assert_eq!(loaded.create_date, "not-a-date");

    let updated_png = fs::read(&character_path)
        .await
        .expect("read updated character png");
    let updated_json = read_card(&updated_png).expect("extract updated card json");
    let updated_value: serde_json::Value =
        serde_json::from_str(&updated_json).expect("parse updated card json");

    assert_eq!(
        updated_value
            .get("create_date")
            .and_then(|value| value.as_str()),
        Some("not-a-date")
    );
}

#[tokio::test]
async fn create_with_avatar_allocates_unique_file_stems() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let created_first = repository
        .create_with_avatar(
            "Duplicate",
            character_card("Duplicate", "First greeting").to_string(),
            None,
            None,
        )
        .await
        .expect("create first character");

    let created_second = repository
        .create_with_avatar(
            "Duplicate",
            character_card("Duplicate", "Second greeting").to_string(),
            None,
            None,
        )
        .await
        .expect("create second character");

    assert_eq!(created_first.character_id, "Duplicate");
    assert_eq!(created_second.character_id, "Duplicate1");

    let loaded_first = repository
        .find_by_name("Duplicate")
        .await
        .expect("load first character")
        .character;
    let loaded_second = repository
        .find_by_name("Duplicate1")
        .await
        .expect("load second character")
        .character;

    assert_eq!(loaded_first.first_mes, "First greeting");
    assert_eq!(loaded_second.first_mes, "Second greeting");
}

#[tokio::test]
async fn write_character_card_json_rewrites_only_what_differs_from_the_canonical_file() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Dirty Chunks").await;

    let character_path = temp.path().join("characters").join("Dirty Chunks.png");
    let clean_png = fs::read(&character_path)
        .await
        .expect("read clean character png");
    let selected_json = read_card(&clean_png).expect("extract selected character data");
    let stale_json = r#"{"spec":"chara_card_v2","spec_version":"2.0","name":"Dirty Chunks","description":"stale"}"#;
    let stale_text = BASE64.encode(stale_json);
    let mut dirty_png = Vec::new();
    replace_text_chunks(Cursor::new(clean_png), &[], &mut dirty_png, |output| {
        write_text_chunk(output, "chara", stale_text.len(), |output| {
            output.write_all(stale_text.as_bytes())
        })
    })
    .expect("append stale chara chunk");
    fs::write(&character_path, dirty_png)
        .await
        .expect("write dirty metadata chunks");

    repository
        .write_character_card_json("Dirty Chunks", selected_json.clone(), None, None)
        .await
        .expect("canonicalize dirty metadata");

    let rewritten_png = fs::read(&character_path)
        .await
        .expect("read rewritten character png");
    let character_chunks_count = read_text_chunks_from_png(&rewritten_png)
        .expect("read text metadata")
        .iter()
        .filter(|chunk| {
            chunk.keyword.eq_ignore_ascii_case("chara")
                || chunk.keyword.eq_ignore_ascii_case("ccv3")
        })
        .count();

    assert_eq!(character_chunks_count, 2);

    let modified = || std::fs::metadata(&character_path).and_then(|file| file.modified());
    let rewritten_at = modified().expect("read modification time");
    repository
        .write_character_card_json("Dirty Chunks", selected_json, None, None)
        .await
        .expect("save the same card again");
    assert_eq!(modified().expect("read modification time"), rewritten_at);
}

#[tokio::test]
async fn write_character_card_json_replaces_avatar_even_when_metadata_is_unchanged() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Avatar Edit").await;

    let avatar_path = temp.path().join("replacement-avatar.png");
    fs::write(&avatar_path, build_distinct_png())
        .await
        .expect("write replacement avatar");
    let card_json = character_card("Avatar Edit", "hello").to_string();

    repository
        .write_character_card_json("Avatar Edit", card_json, Some(&avatar_path), None)
        .await
        .expect("replace avatar");

    let character_path = temp.path().join("characters").join("Avatar Edit.png");
    let stored_png = fs::read(&character_path)
        .await
        .expect("read updated character png");
    let stored_image = image::load_from_memory(&stored_png).expect("decode stored avatar");

    assert_eq!(stored_image.width(), 2);
    assert_eq!(stored_image.height(), 2);
}

#[tokio::test]
async fn listing_after_writes_shows_the_stored_cards() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    for name in ["Deleted", "Edited", "Kept", "Old Name"] {
        create_character(&repository, name).await;
    }
    repository.find_all().await.expect("build the list index");

    let mut edited = character_card("Edited", "hello");
    edited["data"]["creator"] = json!("New Creator");
    repository
        .write_character_card_json("Edited", edited.to_string(), None, None)
        .await
        .expect("edit character");
    repository
        .rename("Old Name", "New Name")
        .await
        .expect("rename character");
    repository
        .delete("Deleted", false)
        .await
        .expect("delete character");

    let listed: Vec<_> = repository
        .find_all()
        .await
        .expect("list characters")
        .into_iter()
        .map(|character| (character.avatar, character.name, character.creator))
        .collect();
    let entry = |name: &str, creator: &str| (format!("{name}.png"), name.into(), creator.into());
    assert_eq!(
        listed,
        [
            entry("Edited", "New Creator"),
            entry("Kept", ""),
            entry("New Name", "")
        ]
    );
}

#[tokio::test]
async fn create_with_avatar_sanitizes_file_stem_like_sillytavern() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let created = repository
        .create_with_avatar(
            "Unsafe/Name",
            character_card("Unsafe/Name", "Hi").to_string(),
            None,
            None,
        )
        .await
        .expect("create character");

    assert_eq!(created.character_id, "UnsafeName");
}

#[tokio::test]
async fn create_with_avatar_invalid_avatar_bytes_falls_back_to_default_avatar() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let invalid_avatar_path = temp.path().join("invalid-upload.bin");
    fs::write(&invalid_avatar_path, b"not an image")
        .await
        .expect("write invalid avatar");

    let result = repository
        .create_with_avatar(
            "Invalid Avatar",
            character_card("Invalid Avatar", "hello").to_string(),
            Some(&invalid_avatar_path),
            None,
        )
        .await
        .expect("create character with invalid avatar fallback");
    assert_eq!(result.warnings.len(), 1);
    assert_eq!(
        result.warnings[0].code,
        CHARACTER_CREATE_WARNING_AVATAR_IMPORT_FAILED
    );

    let stored_path = temp.path().join("characters/Invalid Avatar.png");
    let stored_bytes = fs::read(&stored_path)
        .await
        .expect("read stored character png");
    let stored_image = image::load_from_memory(&stored_bytes).expect("decode fallback avatar");
    assert_eq!(stored_image.width(), 1);
    assert_eq!(stored_image.height(), 1);

    let stored_json = read_card(&stored_bytes).expect("extract stored character data");
    let stored_value: serde_json::Value =
        serde_json::from_str(&stored_json).expect("parse stored character data");
    assert_eq!(
        stored_value.get("name").and_then(|value| value.as_str()),
        Some("Invalid Avatar")
    );
}

#[tokio::test]
async fn duplicate_copies_png_bytes_and_uses_upstream_suffix() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "name": "Display Name",
        "description": "desc",
        "personality": "persona",
        "first_mes": "hello",
        "x_custom_root": { "keep": true },
        "data": {
            "name": "Display Name",
            "description": "desc",
            "personality": "persona",
            "first_mes": "hello",
            "extensions": {
                "world": "Shared Lore"
            }
        }
    });
    let source_png = write_card(
        &build_distinct_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");

    let source_path = temp.path().join("characters").join("Alice_1.png");
    let occupied_path = temp.path().join("characters").join("Alice_2.png");
    fs::write(&source_path, &source_png)
        .await
        .expect("write source character png");
    fs::write(
        &occupied_path,
        write_card(
            &build_minimal_png(),
            &serde_json::to_string(&json!({ "name": "Occupied", "first_mes": "hi" }))
                .expect("serialize occupied card"),
        )
        .expect("embed occupied card"),
    )
    .await
    .expect("write occupied duplicate target");

    let duplicated = repository
        .duplicate("Alice_1")
        .await
        .expect("duplicate character");

    assert_eq!(duplicated, "Alice_3");

    let duplicated_path = temp.path().join("characters").join("Alice_3.png");
    let duplicated_bytes = fs::read(&duplicated_path)
        .await
        .expect("read duplicated character png");
    assert_eq!(duplicated_bytes, source_png);

    let duplicated_json = read_card(&duplicated_bytes).expect("extract duplicated card json");
    let duplicated_value: serde_json::Value =
        serde_json::from_str(&duplicated_json).expect("parse duplicated card json");
    assert_eq!(
        duplicated_value["x_custom_root"]["keep"].as_bool(),
        Some(true)
    );
}

#[tokio::test]
async fn import_png_does_not_eagerly_create_chat_file() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let mut card = character_card("Test Character", "Hello from import");
    card["chat"] = json!("Imported Chat");

    let source_png =
        write_card(&build_minimal_png(), &card.to_string()).expect("embed card in png");
    let import_path = temp.path().join("upload.png");
    fs::write(&import_path, source_png)
        .await
        .expect("write import png");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import png character")
        .character;

    let character_id = imported.avatar.trim_end_matches(".png").to_string();
    let chat_path = temp
        .path()
        .join("chats")
        .join(character_id)
        .join(format!("{}.jsonl", imported.chat));

    assert!(
        !chat_path.exists(),
        "character import should not eagerly create chat files"
    );
    assert_eq!(imported.avatar, "Test Character.png");
}

#[tokio::test]
async fn import_json_uses_exact_preserved_file_name() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let import_path = temp.path().join("upload.json");
    fs::write(
        &import_path,
        character_card("Another Character", "Hi").to_string(),
    )
    .await
    .expect("write import json");

    let imported = repository
        .import_character(&import_path, Some("Preserved.png".to_string()))
        .await
        .expect("import json character")
        .character;

    assert_eq!(imported.avatar, "Preserved.png");
    assert!(
        temp.path()
            .join("characters")
            .join("Preserved.png")
            .exists()
    );
    assert!(
        !temp
            .path()
            .join("characters")
            .join("Preserved.png.png")
            .exists()
    );
}

#[tokio::test]
async fn failed_replace_keeps_existing_character() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    repository
        .create_with_avatar(
            "Preserved",
            character_card("Preserved", "old first message").to_string(),
            None,
            None,
        )
        .await
        .expect("create character");

    let import_path = temp.path().join("invalid.png");
    fs::write(&import_path, b"not a character card")
        .await
        .expect("write invalid card");

    repository
        .replace_character(&import_path, "Preserved", "")
        .await
        .expect_err("invalid replacement must fail");

    let reloaded = repository
        .find_by_name("Preserved")
        .await
        .expect("reload existing character")
        .character;
    assert_eq!(reloaded.first_mes, "old first message");
}

#[tokio::test]
async fn import_png_preserves_unknown_card_fields() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "spec": "chara_card_v3",
        "spec_version": "3.0",
        "name": "Unknown Import",
        "description": "desc",
        "personality": "persona",
        "scenario": "scenario",
        "first_mes": "hello",
        "mes_example": "",
        "creatorcomment": "legacy creator notes",
        "chat": "source-chat",
        "fav": true,
        "x_custom_root": { "nested": true },
        "x_list": [1, 2, 3],
        "x_string": "keep me",
        "unknown_root_array": [{ "id": 1 }],
        "data": {
            "name": "Unknown Import",
            "description": "desc",
            "personality": "persona",
            "scenario": "scenario",
            "first_mes": "hello",
            "mes_example": "",
            "creator_notes": "canonical notes",
            "system_prompt": "",
            "post_history_instructions": "",
            "tags": [],
            "creator": "tester",
            "character_version": "1.0",
            "alternate_greetings": [],
            "extensions": {
                "talkativeness": 0.5,
                "fav": true,
                "world": "",
                "depth_prompt": {
                    "prompt": "",
                    "depth": 4,
                    "role": "system"
                },
                "tavern_helper": {
                    "scripts": [
                        { "id": "script-1" }
                    ]
                }
            },
            "x_data_custom": { "answer": 42 }
        }
    });

    let source_png = write_card(
        &build_minimal_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");
    let import_path = temp.path().join("unknown-import.png");
    fs::write(&import_path, source_png)
        .await
        .expect("write import png");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import png character")
        .character;

    let stored_name = imported.avatar.trim_end_matches(".png");
    let stored_json = repository
        .read_character_card_json(stored_name)
        .await
        .expect("read stored character");
    let stored_value: serde_json::Value =
        serde_json::from_str(&stored_json).expect("parse stored character");

    assert_eq!(
        stored_value.get("x_custom_root"),
        Some(&json!({ "nested": true }))
    );
    assert_eq!(stored_value.get("x_list"), Some(&json!([1, 2, 3])));
    assert_eq!(stored_value.get("x_string"), Some(&json!("keep me")));
    assert_eq!(
        stored_value.get("unknown_root_array"),
        Some(&json!([{ "id": 1 }]))
    );
    assert_eq!(
        stored_value.get("creatorcomment"),
        Some(&json!("legacy creator notes"))
    );
    assert_eq!(
        stored_value.pointer("/data/x_data_custom"),
        Some(&json!({ "answer": 42 }))
    );
    assert_eq!(
        stored_value.pointer("/data/extensions/tavern_helper/scripts/0/id"),
        Some(&json!("script-1"))
    );
    assert_eq!(stored_value.get("fav"), Some(&json!(false)));
    assert_eq!(
        stored_value.pointer("/data/extensions/fav"),
        Some(&json!(false))
    );
    assert_ne!(stored_value.get("chat"), Some(&json!("source-chat")));
}

#[tokio::test]
async fn import_png_preserves_open_card_field_types() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    let card_payload = json!({
        "spec": "chara_card_v2",
        "spec_version": "2.0",
        "data": {
            "name": "AICharED",
            "description": 7,
            "personality": null,
            "scenario": false,
            "first_mes": { "text": "hello" },
            "mes_example": ["example"],
            "creator_notes": 9,
            "system_prompt": ["system"],
            "post_history_instructions": { "kept": true },
            "creator": true,
            "character_version": 1,
            "alternate_greetings": "hello again",
            "group_only_greetings": null,
            "extensions": {
                "talkativeness": "not-a-number",
                "world": 42,
                "depth_prompt": {
                    "prompt": "",
                    "depth": "",
                    "role": "system"
                }
            }
        }
    });
    let source_png = write_card(
        &build_minimal_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");
    let import_path = temp.path().join("aichared.png");
    fs::write(&import_path, source_png)
        .await
        .expect("write import png");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import open character card")
        .character;
    let stored_json = repository
        .read_character_card_json(imported.avatar.trim_end_matches(".png"))
        .await
        .expect("read stored card");
    let stored: Value = serde_json::from_str(&stored_json).expect("parse stored card");

    for pointer in [
        "/data/description",
        "/data/personality",
        "/data/scenario",
        "/data/first_mes",
        "/data/mes_example",
        "/data/creator_notes",
        "/data/system_prompt",
        "/data/post_history_instructions",
        "/data/creator",
        "/data/character_version",
        "/data/alternate_greetings",
        "/data/group_only_greetings",
        "/data/extensions/talkativeness",
        "/data/extensions/world",
        "/data/extensions/depth_prompt/depth",
    ] {
        assert_eq!(
            stored.pointer(pointer),
            card_payload.pointer(pointer),
            "{pointer}"
        );
    }
}

#[tokio::test]
async fn import_json_preserves_unknown_card_fields() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "spec": "chara_card_v3",
        "spec_version": "3.0",
        "name": "Unknown Json Import",
        "description": "desc",
        "first_mes": "hello",
        "x_custom_root": true,
        "data": {
            "name": "Unknown Json Import",
            "description": "desc",
            "first_mes": "hello",
            "extensions": {
                "talkativeness": 0.5,
                "fav": false,
                "tavern_helper": {
                    "enabled": true
                }
            },
            "x_data_custom": "data-value"
        }
    });

    let import_path = temp.path().join("unknown-import.json");
    fs::write(
        &import_path,
        serde_json::to_vec(&card_payload).expect("serialize card"),
    )
    .await
    .expect("write import json");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import json character")
        .character;

    let stored_name = imported.avatar.trim_end_matches(".png");
    let stored_json = repository
        .read_character_card_json(stored_name)
        .await
        .expect("read stored character");
    let stored_value: serde_json::Value =
        serde_json::from_str(&stored_json).expect("parse stored character");

    assert_eq!(stored_value.get("x_custom_root"), Some(&json!(true)));
    assert_eq!(
        stored_value.pointer("/data/x_data_custom"),
        Some(&json!("data-value"))
    );
    assert_eq!(
        stored_value.pointer("/data/extensions/tavern_helper/enabled"),
        Some(&json!(true))
    );
}

#[tokio::test]
async fn import_legacy_json_persists_a_v2_fallback_without_dropping_unknown_fields() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    let import_path = temp.path().join("legacy.json");
    fs::write(
        &import_path,
        serde_json::to_vec(&json!({
            "name": "Legacy",
            "description": "desc",
            "personality": "persona",
            "scenario": "scenario",
            "first_mes": "hello",
            "mes_example": "",
            "alternate_greetings": "",
            "custom": { "kept": true }
        }))
        .expect("serialize legacy card"),
    )
    .await
    .expect("write legacy card");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import legacy card")
        .character;
    let stored_png = fs::read(temp.path().join("characters").join(&imported.avatar))
        .await
        .expect("read imported card");
    let v2_chunk = read_text_chunks_from_png(&stored_png)
        .expect("read imported card metadata")
        .into_iter()
        .find(|chunk| chunk.keyword.eq_ignore_ascii_case("chara"))
        .expect("find V2 metadata");
    let stored: Value = serde_json::from_slice(
        &BASE64
            .decode(v2_chunk.text)
            .expect("decode V2 card metadata"),
    )
    .expect("parse V2 card metadata");

    assert_eq!(stored.get("spec"), Some(&json!("chara_card_v2")));
    assert_eq!(stored.get("spec_version"), Some(&json!("2.0")));
    assert_eq!(stored.pointer("/data/name"), Some(&json!("Legacy")));
    assert_eq!(
        stored.pointer("/data/alternate_greetings"),
        Some(&json!([]))
    );
    assert_eq!(stored.pointer("/custom/kept"), Some(&json!(true)));
}

#[tokio::test]
async fn import_v3_uses_data_fields_when_top_level_is_stale() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "spec": "chara_card_v3",
        "spec_version": "3.0",
        "name": "Stale Root Name",
        "description": "stale root desc",
        "personality": "stale root persona",
        "scenario": "stale root scenario",
        "first_mes": "stale root hello",
        "mes_example": "stale root example",
        "tags": ["root-tag"],
        "alternate_greetings": ["stale root greeting"],
        "talkativeness": 0.1,
        "data": {
            "name": "Canonical Import",
            "description": "canonical desc",
            "personality": "canonical persona",
            "scenario": "canonical scenario",
            "first_mes": "canonical hello",
            "mes_example": "canonical example",
            "tags": ["data-tag"],
            "alternate_greetings": [],
            "extensions": {
                "talkativeness": 0.8,
                "fav": false
            }
        }
    });

    let import_path = temp.path().join("stale-root.json");
    fs::write(
        &import_path,
        serde_json::to_vec(&card_payload).expect("serialize card"),
    )
    .await
    .expect("write import json");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import stale root character")
        .character;

    assert_eq!(imported.name, "Canonical Import");
    assert_eq!(imported.description, "canonical desc");
    assert_eq!(imported.personality, "canonical persona");
    assert_eq!(imported.scenario, "canonical scenario");
    assert_eq!(imported.first_mes, "canonical hello");
    assert_eq!(imported.mes_example, "canonical example");
    assert_eq!(imported.tags, vec!["data-tag".to_string()]);
    assert!(imported.data.alternate_greetings.is_empty());
    assert_eq!(imported.talkativeness, 0.8);

    let stored_json = repository
        .read_character_card_json("Canonical Import")
        .await
        .expect("read stored character");
    let stored_value: serde_json::Value =
        serde_json::from_str(&stored_json).expect("parse stored character");

    assert_eq!(stored_value.get("name"), Some(&json!("Canonical Import")));
    assert_eq!(
        stored_value.get("description"),
        Some(&json!("canonical desc"))
    );
    assert_eq!(
        stored_value.pointer("/data/description"),
        Some(&json!("canonical desc"))
    );
    assert_eq!(stored_value.get("tags"), Some(&json!(["data-tag"])));
    assert_eq!(
        stored_value.pointer("/data/extensions/talkativeness"),
        Some(&json!(0.8))
    );
}

#[tokio::test]
async fn import_json_preserves_top_level_alternate_greetings_array() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "name": "Legacy Greeting Character",
        "description": "desc",
        "personality": "persona",
        "first_mes": "Hello",
        "alternate_greetings": [
            "Hi there",
            "",
            "  Howdy\n"
        ],
    });

    let import_path = temp.path().join("legacy-alt-array.json");
    fs::write(
        &import_path,
        serde_json::to_vec(&card_payload).expect("serialize card"),
    )
    .await
    .expect("write import json");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import json character")
        .character;

    assert_eq!(
        imported.data.alternate_greetings,
        vec![
            "Hi there".to_string(),
            String::new(),
            "  Howdy\n".to_string()
        ]
    );
}

#[tokio::test]
async fn import_json_with_only_alternate_greetings_keeps_payload_for_first_open() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "name": "Alternate Only Character",
        "description": "desc",
        "personality": "persona",
        "first_mes": "",
        "alternate_greetings": ["Only Alt"],
    });

    let import_path = temp.path().join("alternate-only.json");
    fs::write(
        &import_path,
        serde_json::to_vec(&card_payload).expect("serialize card"),
    )
    .await
    .expect("write import json");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import json character")
        .character;

    let character_id = imported.avatar.trim_end_matches(".png").to_string();
    let chat_path = temp
        .path()
        .join("chats")
        .join(character_id)
        .join(format!("{}.jsonl", imported.chat));

    assert_eq!(imported.first_mes, "");
    assert_eq!(
        imported.data.alternate_greetings,
        vec!["Only Alt".to_string()]
    );
    assert!(
        !chat_path.exists(),
        "character import should keep first-message selection for chat open flow"
    );
}

#[tokio::test]
async fn import_json_with_lone_surrogate_escape_sequence_succeeds() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = r#"{
        "name": "Surrogate Character",
        "description": "desc",
        "personality": "persona",
        "first_mes": "Hello \uD83D"
    }"#;

    let import_path = temp.path().join("surrogate.json");
    fs::write(&import_path, card_payload.as_bytes())
        .await
        .expect("write import json");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import json character")
        .character;

    assert_eq!(imported.first_mes, "Hello \u{FFFD}");
    assert_eq!(imported.data.first_mes, "Hello \u{FFFD}");
}

#[tokio::test]
async fn v2_data_metadata_is_canonical_for_full_and_shallow_reads() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "spec": "chara_card_v2",
        "spec_version": "2.0",
        "name": "Metadata Target",
        "description": "root desc",
        "personality": "root persona",
        "scenario": "root scenario",
        "first_mes": "root hello",
        "mes_example": "root example",
        "creator": "root creator",
        "creator_notes": "root notes",
        "character_version": "1.0-root",
        "tags": ["root-tag"],
        "talkativeness": 0.1,
        "fav": true,
        "data": {
            "name": "Metadata Target",
            "description": "data desc",
            "personality": "data persona",
            "scenario": "data scenario",
            "first_mes": "data hello",
            "mes_example": "data example",
            "creator_notes": "data notes",
            "system_prompt": "",
            "post_history_instructions": "",
            "tags": ["data-tag"],
            "creator": "data creator",
            "character_version": "1.1-data",
            "alternate_greetings": [],
            "extensions": {
                "talkativeness": 0.8,
                "fav": false,
                "world": "",
                "depth_prompt": {
                    "prompt": "",
                    "depth": 4,
                    "role": "system"
                }
            }
        }
    });

    let source_png = write_card(
        &build_minimal_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");
    fs::write(
        temp.path().join("characters").join("MetadataTarget.png"),
        source_png,
    )
    .await
    .expect("write character png");

    let full = repository
        .find_by_name("MetadataTarget")
        .await
        .expect("load full character")
        .character;
    assert_eq!(full.description, "data desc");
    assert_eq!(full.personality, "data persona");
    assert_eq!(full.scenario, "data scenario");
    assert_eq!(full.first_mes, "data hello");
    assert_eq!(full.mes_example, "data example");
    assert_eq!(full.tags, vec!["data-tag".to_string()]);
    assert_eq!(full.talkativeness, 0.8);
    assert!(!full.fav);
    assert_eq!(full.creator, "data creator");
    assert_eq!(full.creator_notes, "data notes");
    assert_eq!(full.character_version, "1.1-data");

    let shallow = repository
        .find_all()
        .await
        .expect("load shallow character list");
    assert_eq!(shallow.len(), 1);
    assert_eq!(shallow[0].creator, "data creator");
    assert_eq!(shallow[0].data.creator, "data creator");
    assert_eq!(shallow[0].creator_notes, "data notes");
    assert_eq!(shallow[0].data.creator_notes, "data notes");
    assert_eq!(shallow[0].character_version, "1.1-data");
    assert_eq!(shallow[0].data.character_version, "1.1-data");
    assert_eq!(shallow[0].tags, vec!["data-tag".to_string()]);
    assert_eq!(shallow[0].talkativeness, 0.8);
    assert!(!shallow[0].fav);
}

#[tokio::test]
async fn memory_pressure_releases_idle_snapshots_and_preserves_the_persistent_index() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    create_character(&repository, "Alice").await;
    let first = repository.find_all().await.expect("build index");
    let path = shallow_index_path(temp.path());
    let bytes = fs::read(&path).await.expect("read index");

    let busy = repository.shallow_index_cache.lock().await;
    let snapshot = Arc::downgrade(busy.as_ref().expect("cached index"));
    repository.release_memory_cache();
    drop(busy);
    let reader = snapshot.upgrade().expect("busy cache stays available");
    repository.release_memory_cache();
    drop(reader);
    assert!(snapshot.upgrade().is_none());
    assert_eq!(fs::read(&path).await.expect("preserve index"), bytes);

    let reloaded = repository.find_all().await.expect("reload index");
    assert_eq!(json!(first), json!(reloaded));
    assert_eq!(fs::read(&path).await.expect("reuse index"), bytes);
}

#[tokio::test]
async fn missing_chat_identity_is_stable_and_incompatible_index_is_rebuilt() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "name": "Stable Missing",
        "first_mes": "hello",
    });
    let source_png = write_card(
        &build_minimal_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");
    fs::write(
        temp.path().join("characters").join("StableMissing.png"),
        source_png,
    )
    .await
    .expect("write character png");

    let shallow = repository
        .find_all()
        .await
        .expect("load shallow character list");
    let full = repository
        .find_by_name("StableMissing")
        .await
        .expect("load full character")
        .character;
    let reopened = repository_for_root(temp.path())
        .await
        .find_by_name("StableMissing")
        .await
        .expect("reload full character")
        .character;

    let index_path = shallow_index_path(temp.path());
    let mut stale_index: Value = serde_json::from_slice(
        &fs::read(&index_path)
            .await
            .expect("read persistent shallow index"),
    )
    .expect("parse persistent shallow index");
    stale_index["schema_version"] = json!(1);
    stale_index["entries"][0]["character"]["chat"] = json!("drifted chat");
    fs::write(
        &index_path,
        serde_json::to_vec(&stale_index).expect("serialize stale shallow index"),
    )
    .await
    .expect("write stale shallow index");
    let rebuilt = repository_for_root(temp.path())
        .await
        .find_all()
        .await
        .expect("rebuild stale shallow index");

    assert_eq!(shallow[0].chat, "Stable Missing - chat");
    assert_eq!(full.chat, shallow[0].chat);
    assert_eq!(reopened.chat, full.chat);
    assert_eq!(rebuilt[0].chat, full.chat);
}

#[tokio::test]
async fn legacy_cards_get_data_size_after_normalization() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let card_payload = json!({
        "name": "Legacy Size",
        "description": "desc",
        "personality": "persona",
        "first_mes": "hello",
        "tags": ["x", "😀"],
    });
    let source_png = write_card(
        &build_minimal_png(),
        &serde_json::to_string(&card_payload).expect("serialize card"),
    )
    .expect("embed card in png");
    fs::write(
        temp.path().join("characters").join("LegacySize.png"),
        source_png,
    )
    .await
    .expect("write character png");

    let full = repository
        .find_by_name("LegacySize")
        .await
        .expect("load full character")
        .character;
    assert!(full.data_size > 0);

    let shallow = repository
        .find_all()
        .await
        .expect("load shallow character list");
    assert_eq!(shallow.len(), 1);
    assert_eq!(shallow[0].data_size, full.data_size);
}

#[tokio::test]
async fn unreadable_chat_statistics_do_not_hide_the_character() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    create_character(&repository, "Stats Fallback").await;
    let chat_dir = temp.path().join("chats").join("Stats Fallback");
    fs::create_dir_all(&chat_dir)
        .await
        .expect("create chat directory");
    let mut damaged_chat = b"{}\n{\"mes\": invalid, ".to_vec();
    damaged_chat.resize(damaged_chat.len() + 128 * 1024, b' ');
    damaged_chat.push(0xff);
    fs::write(chat_dir.join("broken.jsonl"), damaged_chat)
        .await
        .expect("write invalid UTF-8 after an early JSON error");

    let reopened = repository_for_root(temp.path()).await;
    let shallow = reopened
        .find_all()
        .await
        .expect("list character despite unreadable chat statistics");
    assert_eq!(shallow.len(), 1);
    assert_eq!(shallow[0].avatar, "Stats Fallback.png");
    assert_eq!((shallow[0].chat_size, shallow[0].date_last_chat), (0, 0));

    let full = reopened
        .find_by_name("Stats Fallback")
        .await
        .expect("read character despite unreadable chat statistics")
        .character;
    assert_eq!((full.chat_size, full.date_last_chat), (0, 0));
}

#[tokio::test]
async fn unreadable_character_does_not_restore_the_entire_stale_shallow_index() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    for name in ["Alice", "Broken"] {
        create_character(&repository, name).await;
    }
    repository
        .find_all()
        .await
        .expect("build initial shallow index");

    fs::write(temp.path().join("characters/Broken.png"), b"not a png")
        .await
        .expect("corrupt one character");
    let added = json!({ "name": "Added", "first_mes": "hello" });
    fs::write(
        temp.path().join("characters/Added.png"),
        write_card(
            &build_minimal_png(),
            &serde_json::to_string(&added).expect("serialize added card"),
        )
        .expect("build added card"),
    )
    .await
    .expect("write added character");

    let avatars: Vec<_> = repository
        .find_all()
        .await
        .expect("rebuild partial shallow index")
        .into_iter()
        .map(|character| character.avatar)
        .collect();
    assert_eq!(avatars, vec!["Added.png", "Alice.png"]);
}

#[tokio::test]
async fn character_chat_listing_reads_legacy_alias_directory() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Alice#1").await;

    let legacy_chat_dir = temp.path().join("chats").join("Alice");
    fs::create_dir_all(&legacy_chat_dir)
        .await
        .expect("create legacy chat directory");
    let full_text = "完整正文".repeat(125);
    let message = json!({
        "mes": full_text,
        "send_date": "2026-01-01T00:00:00.000Z",
    });
    fs::write(
        legacy_chat_dir.join("session.jsonl"),
        format!("{{\"chat_metadata\":{{}}}}\n{message}\n"),
    )
    .await
    .expect("write legacy chat file");

    for _ in 0..2 {
        let chats = repository
            .get_character_chats("Alice#1", false)
            .await
            .expect("list legacy chats through cold and cached projections");
        assert_eq!(chats.len(), 1);
        assert_eq!(chats[0].file_name, "session.jsonl");
        assert_eq!(chats[0].last_message, full_text);
    }

    repository
        .clear_cache()
        .await
        .expect("clear character cache");
    let characters = repository
        .find_all()
        .await
        .expect("list shallow characters");
    let alice = characters
        .iter()
        .find(|character| character.avatar == "Alice#1.png")
        .expect("find exact character");
    assert!(alice.chat_size > 0);
    assert!(alice.date_last_chat > 0);
}

#[tokio::test]
async fn rename_moves_legacy_alias_chat_directory_to_new_canonical_dir() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Alice#1").await;

    let legacy_chat_dir = temp.path().join("chats").join("Alice");
    fs::create_dir_all(&legacy_chat_dir)
        .await
        .expect("create legacy chat directory");
    fs::write(legacy_chat_dir.join("session.jsonl"), b"{}\n")
        .await
        .expect("write legacy chat file");

    let renamed = repository
        .rename("Alice#1", "Renamed:/Name")
        .await
        .expect("rename character");

    assert_eq!(renamed, "RenamedName");
    let stored = repository
        .find_by_name("RenamedName")
        .await
        .expect("load renamed character")
        .character;
    assert_eq!(stored.name, "Renamed:/Name");
    assert!(!temp.path().join("characters").join("Alice#1.png").exists());
    assert!(
        temp.path()
            .join("chats")
            .join("RenamedName")
            .join("session.jsonl")
            .exists()
    );
    assert!(!legacy_chat_dir.exists());
}

#[tokio::test]
async fn delete_with_chats_removes_legacy_alias_chat_directory() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Alice#1").await;

    let legacy_chat_dir = temp.path().join("chats").join("Alice");
    fs::create_dir_all(&legacy_chat_dir)
        .await
        .expect("create legacy chat directory");
    fs::write(legacy_chat_dir.join("session.jsonl"), b"{}\n")
        .await
        .expect("write legacy chat file");

    repository
        .delete("Alice#1", true)
        .await
        .expect("delete exact character and chats");

    assert!(!temp.path().join("characters").join("Alice#1.png").exists());
    assert!(!legacy_chat_dir.exists());
}

#[tokio::test]
async fn rename_uses_next_available_file_stem_when_target_exists() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Source").await;

    create_character(&repository, "Taken").await;

    let renamed = repository
        .rename("Source", "Taken")
        .await
        .expect("rename character with conflict");

    assert_eq!(renamed, "Taken1");
    assert!(temp.path().join("characters").join("Taken.png").exists());
    assert!(temp.path().join("characters").join("Taken1.png").exists());
    assert!(!temp.path().join("characters").join("Source.png").exists());
}

#[tokio::test]
async fn rename_preserves_avatar_pixel_data() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    let avatar_path = temp.path().join("custom.png");
    fs::write(&avatar_path, build_distinct_png())
        .await
        .expect("write custom avatar png");

    repository
        .create_with_avatar(
            "Original",
            character_card("Original", "hello").to_string(),
            Some(&avatar_path),
            None,
        )
        .await
        .expect("create character with avatar");

    let old_file_path = temp.path().join("characters/Original.png");
    let old_bytes = fs::read(&old_file_path)
        .await
        .expect("read old character file");

    repository
        .rename("Original", "Renamed")
        .await
        .expect("rename character");

    let new_file_path = temp.path().join("characters/Renamed.png");
    let new_bytes = fs::read(&new_file_path)
        .await
        .expect("read renamed character file");

    let old_image = image::load_from_memory(&old_bytes).expect("decode old avatar png");
    let new_image = image::load_from_memory(&new_bytes).expect("decode renamed avatar png");
    assert_eq!(old_image.to_rgba8(), new_image.to_rgba8());

    assert!(!old_file_path.exists());
}

#[tokio::test]
async fn write_character_card_json_rejects_invalid_avatar_bytes() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    create_character(&repository, "Strict Avatar Target").await;
    let card_json = repository
        .read_character_card_json("Strict Avatar Target")
        .await
        .expect("read character card JSON");

    let invalid_avatar_path = temp.path().join("invalid-replacement.bin");
    fs::write(&invalid_avatar_path, b"not an image")
        .await
        .expect("write invalid avatar");

    let result = repository
        .write_character_card_json(
            "Strict Avatar Target",
            card_json,
            Some(&invalid_avatar_path),
            None,
        )
        .await;

    assert!(result.is_err(), "invalid avatar replacement should fail");
}

#[tokio::test]
async fn extensions_rust_does_not_read_stay_in_the_text() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    create_character(&repository, "Alice").await;

    let card = r#"{"spec":"chara_card_v3","spec_version":"3.0","name":"Alice","data":{"name":"Alice","extensions":{"note":"\ud83d","world":"Lore"}}}"#;
    repository
        .write_character_card_json("Alice", card.to_string(), None, None)
        .await
        .expect("store the card");

    let stored = repository
        .find_by_name("Alice")
        .await
        .expect("read the card");
    assert_eq!(stored.card_json, card);
    assert_eq!(stored.character.data.extensions.world(), "Lore");
}

#[tokio::test]
async fn writes_reject_an_unreadable_card_before_changing_files() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;

    // A lone surrogate escape is valid JSON text that Rust cannot decode.
    let card = r#"{"name":"Alice","data":{"name":"Alice","creator":"\ud83d"}}"#;
    let stored_png = write_card(&build_minimal_png(), card).expect("embed card in png");
    let character_path = temp.path().join("characters").join("Alice.png");
    fs::write(&character_path, &stored_png)
        .await
        .expect("write character png");
    let chat_dir = temp.path().join("chats").join("Alice");
    fs::create_dir_all(&chat_dir)
        .await
        .expect("create chat directory");
    let avatar_path = temp.path().join("replacement-avatar.png");
    fs::write(&avatar_path, build_distinct_png())
        .await
        .expect("write replacement avatar");

    repository
        .rename("Alice", "Bob")
        .await
        .expect_err("rename must reject the card");
    repository
        .write_character_card_json("Alice", card.to_string(), Some(&avatar_path), None)
        .await
        .expect_err("avatar replacement must reject the card");

    assert_eq!(
        fs::read(&character_path).await.expect("read character png"),
        stored_png
    );
    assert!(!temp.path().join("characters").join("Bob.png").exists());
    assert!(chat_dir.exists());
}

type PackedAsset<'a> = (&'a str, &'a str, &'a str, &'a str, Option<&'a [u8]>);

fn charx(assets: &[PackedAsset<'_>]) -> Vec<u8> {
    let mut card = character_card("Alice", "packed");
    card["data"]["assets"] = assets
        .iter()
        .map(|(kind, name, ext, entry, _)| {
            json!({ "type": kind, "name": name, "ext": ext, "uri": format!("embeded://{entry}") })
        })
        .collect();

    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut add = |name: &str, bytes: &[u8]| {
        writer.start_file(name, options).expect("start entry");
        writer.write_all(bytes).expect("write entry");
    };
    for (_, _, _, entry, content) in assets {
        if let Some(content) = content {
            add(entry, content);
        }
    }
    add("card.json", card.to_string().as_bytes());
    writer.finish().expect("finish archive").into_inner()
}

fn stored_files(root: &Path) -> Vec<String> {
    fn walk(directory: &Path, root: &Path, files: &mut Vec<String>) {
        for entry in std::fs::read_dir(directory).into_iter().flatten() {
            let path = entry.expect("read entry").path();
            if path.is_dir() {
                walk(&path, root, files);
            } else {
                let path = path.strip_prefix(root).expect("path in root");
                files.push(path.to_str().expect("UTF-8 path").replace('\\', "/"));
            }
        }
    }
    let mut files = Vec::new();
    walk(&root.join("characters"), root, &mut files);
    walk(&root.join("user/images"), root, &mut files);
    files.sort();
    files
}

#[tokio::test]
async fn charx_import_stores_each_file_where_it_is_shown() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    let sprites = temp.path().join("characters/Alice");
    std::fs::create_dir_all(&sprites).expect("create sprite folder");
    std::fs::write(sprites.join("sad.gif"), b"old").expect("write old sprite");

    let avatar = build_distinct_png();
    let mut archive = b"\xff\xd8 a JPEG in front of the archive \xff\xd9".to_vec();
    archive.extend(charx(&[
        ("icon", "other", "png", "icon/other.png", Some(b"other")),
        ("icon", "main", "png", "icon/main.png", Some(&avatar)),
        ("emotion", "기쁨", "png", "emotion/기쁨.png", Some(b"joy")),
        (
            "emotion",
            "Happy Face.png",
            "png",
            "emotion/1.png",
            Some(b"1"),
        ),
        ("emotion", "happy face", "png", "emotion/2.png", Some(b"2")),
        (
            "emotion",
            "sad",
            "unknown",
            "emotion/sad.webp",
            Some(b"sad"),
        ),
        (
            "background",
            "Rainy Night",
            "jpg",
            "night.jpg",
            Some(b"night"),
        ),
        ("x-risu-asset", "雨夜", "webp", "雨夜.webp", Some(b"rain")),
        (
            "x-risu-asset",
            "../?",
            "png",
            "unnamed.png",
            Some(b"unnamed"),
        ),
        ("x-risu-asset", "clip", "mp4", "clip.mp4", Some(b"clip")),
        ("x-risu-asset", "theme", "mp3", "theme.mp3", Some(b"theme")),
        ("x-risu-asset", "missing", "png", "missing.png", None),
    ]));
    let import_path = temp.path().join("upload.charx");
    std::fs::write(&import_path, archive).expect("write archive");

    let imported = repository
        .import_character(&import_path, None)
        .await
        .expect("import archive")
        .character;

    assert_eq!(imported.first_mes, "packed");
    assert_eq!(
        stored_files(temp.path()),
        [
            "characters/Alice.png",
            "characters/Alice/backgrounds/rainy_night.jpg",
            "characters/Alice/happy-face-1.png",
            "characters/Alice/happy-face.png",
            "characters/Alice/sad.webp",
            "characters/Alice/기쁨.png",
            "user/images/Alice/clip.mp4",
            "user/images/Alice/misc-8.png",
            "user/images/Alice/雨夜.webp",
        ]
    );
    let stored = std::fs::read(temp.path().join("characters/Alice.png")).expect("read card");
    assert_eq!(
        image::load_from_memory(&stored).expect("decode card"),
        image::load_from_memory(&avatar).expect("decode avatar")
    );
}

#[tokio::test]
async fn card_files_are_replaced_and_deleted_with_their_card() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let repository = repository_for_root(temp.path()).await;
    let import_path = temp.path().join("upload.charx");

    std::fs::write(
        &import_path,
        charx(&[
            ("emotion", "joy", "png", "joy.png", Some(b"first joy")),
            ("emotion", "sad", "png", "sad.png", Some(b"sad")),
            ("background", "night", "png", "night.png", Some(b"night")),
            ("x-risu-asset", "old", "png", "old.png", Some(b"old")),
        ]),
    )
    .expect("write first archive");
    repository
        .import_character(&import_path, None)
        .await
        .expect("import first archive");
    let sprites = temp.path().join("characters/Alice");
    let gallery = temp.path().join("user/images/Alice");
    std::fs::write(gallery.join("new.jpg"), b"own").expect("write own picture");
    std::fs::rename(sprites.join("sad.png"), sprites.join("sad.gif")).expect("change format");
    let before = stored_files(temp.path());

    let second = charx(&[
        ("icon", "main", "avif", "main.avif", Some(b"no decoder")),
        ("emotion", "joy", "webp", "joy.webp", Some(b"second joy")),
        (
            "x-risu-asset",
            "new",
            "png",
            "new.png",
            Some(b"new picture"),
        ),
    ]);
    let mut damaged = second.clone();
    let content = second
        .windows(11)
        .position(|bytes| bytes == b"new picture")
        .expect("find entry content");
    damaged[content] ^= 1;
    std::fs::write(&import_path, damaged).expect("write damaged archive");
    repository
        .replace_character(&import_path, "Alice", "")
        .await
        .expect_err("a damaged archive must be rejected");
    assert_eq!(stored_files(temp.path()), before);

    std::fs::write(&import_path, second).expect("write second archive");
    repository
        .replace_character(&import_path, "Alice", "")
        .await
        .expect("replace from second archive");
    let replaced = [
        "characters/Alice.png",
        "characters/Alice/joy.webp",
        "user/images/Alice/new.jpg",
        "user/images/Alice/new.png",
    ];
    assert_eq!(stored_files(temp.path()), replaced);

    let copy = repository.duplicate("Alice").await.expect("duplicate");
    repository
        .delete(&copy, true)
        .await
        .expect("delete duplicate");
    assert_eq!(stored_files(temp.path()), replaced);

    std::fs::rename(sprites.join("joy.webp"), sprites.join("joy.png")).expect("change format");
    repository
        .delete("Alice", true)
        .await
        .expect("delete character");
    assert_eq!(stored_files(temp.path()), ["user/images/Alice/new.jpg"]);
    assert!(!sprites.exists());
}
