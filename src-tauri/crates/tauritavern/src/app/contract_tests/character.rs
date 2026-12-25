use super::*;

#[tokio::test]
async fn character_service_returns_raw_json_and_v2_data_metadata_from_real_png() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    let mut card = character_card("Alice", json!({ "custom": "kept" }));
    card["creator"] = json!("stale root creator");
    card["creator_notes"] = json!("stale root notes");
    card["character_version"] = json!("stale root version");
    card["data"]["creator"] = json!("data creator");
    card["data"]["creator_notes"] = json!("data notes");
    card["data"]["character_version"] = json!("data version");

    fs::write(
        root.join("default-user/characters/Alice.png"),
        character_png(&card),
    )
    .await
    .expect("write character png");

    let dto = service.get_character("Alice").await.expect("get character");
    let raw_json: Value =
        serde_json::from_str(&dto.json_data.expect("raw json data")).expect("parse raw json");
    assert_eq!(raw_json.pointer("/unknownTop/kept"), Some(&json!(true)));
    assert_eq!(dto.creator, "data creator");
    assert_eq!(dto.creator_notes, "data notes");
    assert_eq!(dto.character_version, "data version");

    let listed = service
        .get_all_characters(true)
        .await
        .expect("list characters");
    assert_eq!(listed[0].creator, "data creator");
}

#[tokio::test]
async fn character_service_create_keeps_character_when_lorebook_materialization_fails() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    let worlds_dir = root.join("default-user/worlds");
    fs::create_dir_all(&worlds_dir)
        .await
        .expect("create worlds dir");
    fs::write(worlds_dir.join("Broken Lore.json"), b"not json")
        .await
        .expect("write broken world info");
    let mut dto = create_character("Alice", json!({ "world": "Broken Lore" }));
    dto.primary_lorebook = Some("Broken Lore".to_string());

    service
        .create_character(dto)
        .await
        .expect("create character without optional embedded lorebook");

    let stored = read_stored_card(root, "Alice").await;
    assert_eq!(
        stored.pointer("/data/extensions/world"),
        Some(&json!("Broken Lore"))
    );
}

#[tokio::test]
async fn character_service_raw_card_update_preserves_embedded_lorebook_without_resolving_binding() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    service
        .create_character(create_character("Alice", json!({})))
        .await
        .expect("create character");

    let mut card = character_card("Alice", json!({ "world": "Missing Lore" }));
    card["data"]["character_book"] = json!({
        "name": "Embedded Lore",
        "entries": [{
            "uid": 1,
            "key": ["old"],
            "content": "embedded lore",
            "extensions": {}
        }]
    });
    service
        .update_character_card_data(
            "Alice",
            UpdateCharacterCardDataDto {
                card_json: serde_json::to_string(&card).expect("serialize card"),
                avatar_path: None,
                crop: None,
                materialize_primary_lorebook: false,
            },
        )
        .await
        .expect("update raw card data");

    let stored_card = read_stored_card(root, "Alice").await;
    assert_eq!(
        stored_card.pointer("/data/character_book/name"),
        Some(&json!("Embedded Lore"))
    );
    assert_eq!(
        stored_card.pointer("/data/character_book/entries/0/content"),
        Some(&json!("embedded lore"))
    );
}

#[tokio::test]
async fn character_form_update_refreshes_available_lorebook_without_blocking_raw_updates() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, world_repository) = character_service_with_world_repository(root).await;
    world_repository
        .save_world_info("Local Lore", &world_info("current lore"))
        .await
        .expect("save world info");
    service
        .create_character(create_character("Alice", json!({})))
        .await
        .expect("create character");

    let mut card = character_card("Alice", json!({ "world": "Local Lore" }));
    card["data"]["character_book"] = character_book("Local Lore", "stale lore");
    service
        .update_character_card_data(
            "Alice",
            UpdateCharacterCardDataDto {
                card_json: serde_json::to_string(&card).expect("serialize card"),
                avatar_path: None,
                crop: None,
                materialize_primary_lorebook: true,
            },
        )
        .await
        .expect("update form card data");

    assert_eq!(
        read_stored_card(root, "Alice")
            .await
            .pointer("/data/character_book/entries/0/content"),
        Some(&json!("current lore"))
    );
}

#[tokio::test]
async fn character_service_export_sanitizes_private_fields_and_materializes_current_lorebook() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, world_repository) = character_service_with_world_repository(root).await;
    world_repository
        .save_world_info("Lore", &world_info("current lore"))
        .await
        .expect("save current world info");
    let mut card = character_card(
        "Alice",
        json!({
            "world": "Lore",
            "custom": "kept",
            "fav": true,
            "tauritavern": {
                "agentProfiles": {
                    "version": 1,
                    "items": [{
                        "profile": {
                            "id": "embedded-writer",
                            "model": {
                                "mode": "connectionRef",
                                "connectionRef": "secret-connection",
                                "modelId": "secret-model"
                            }
                        }
                    }]
                }
            }
        }),
    );
    card["chat"] = json!("private-chat");
    card["fav"] = json!(true);
    card["data"]["character_book"] = character_book("Lore", "stale embedded lore");
    fs::write(
        root.join("default-user/characters/Alice.png"),
        character_png(&card),
    )
    .await
    .expect("write stale character card");

    let exported = service
        .export_character_content(ExportCharacterContentDto {
            name: "Alice".to_string(),
            format: "png".to_string(),
        })
        .await
        .expect("export png");
    let exported_card = read_card_json(&exported.data);
    assert_eq!(
        exported_card.pointer("/unknownTop/kept"),
        Some(&json!(true))
    );
    assert_eq!(
        exported_card.pointer("/data/extensions/custom"),
        Some(&json!("kept"))
    );
    assert_eq!(exported_card.get("fav"), Some(&json!(false)));
    assert!(exported_card.get("chat").is_none());
    assert_eq!(
        exported_card.pointer("/data/extensions/fav"),
        Some(&json!(false))
    );
    assert_eq!(
        exported_card.pointer("/data/character_book/entries/0/content"),
        Some(&json!("current lore"))
    );
    assert_eq!(
        exported_card.pointer("/data/extensions/tauritavern/agentProfiles/items/0/profile/model"),
        Some(&json!({ "mode": "requiresConfiguration" }))
    );

    let exported_json = service
        .export_character_content(ExportCharacterContentDto {
            name: "Alice".to_string(),
            format: "json".to_string(),
        })
        .await
        .expect("export json");
    let exported_file: Value =
        serde_json::from_slice(&exported_json.data).expect("parse exported json");
    assert_eq!(
        exported_file.pointer("/data/character_book/entries/0/content"),
        Some(&json!("current lore"))
    );

    let source_card = read_stored_card(root, "Alice").await;
    assert_eq!(
        source_card.pointer("/data/character_book/entries/0/content"),
        Some(&json!("stale embedded lore"))
    );
}

#[tokio::test]
async fn character_service_export_keeps_stored_card_when_optional_enrichment_is_invalid() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    let mut card = character_card("Alice", json!({ "world": "Missing Lore" }));
    card["data"]["character_book"] = character_book("Stored Lore", "stored lore");
    card["data"]["extensions"]["tauritavern"] = json!({
        "agentProfiles": { "version": 2, "items": [] },
        "kept": true
    });
    fs::write(
        root.join("default-user/characters/Alice.png"),
        character_png(&card),
    )
    .await
    .expect("write character card");

    let exported = service
        .export_character_content(ExportCharacterContentDto {
            name: "Alice".to_string(),
            format: "json".to_string(),
        })
        .await
        .expect("export without optional enrichment");
    let exported_card: Value = serde_json::from_slice(&exported.data).expect("parse exported card");

    assert_eq!(
        exported_card.pointer("/data/character_book/entries/0/content"),
        Some(&json!("stored lore"))
    );
    assert!(
        exported_card
            .pointer("/data/extensions/tauritavern/agentProfiles")
            .is_none()
    );
    assert_eq!(
        exported_card.pointer("/data/extensions/tauritavern/kept"),
        Some(&json!(true))
    );
}

#[tokio::test]
async fn character_service_update_avatar_preserves_embedded_lorebook() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    let mut card = character_card("Alice", json!({ "world": "" }));
    card["data"]["character_book"] = character_book("Embedded Lore", "embedded avatar lore");
    fs::write(
        root.join("default-user/characters/Alice.png"),
        character_png(&card),
    )
    .await
    .expect("write stale character card");
    let replacement_avatar = root.join("replacement.png");
    fs::write(&replacement_avatar, minimal_png())
        .await
        .expect("write replacement avatar");

    service
        .update_avatar(UpdateAvatarDto {
            name: "Alice".to_string(),
            avatar_path: replacement_avatar.to_string_lossy().to_string(),
            crop: None,
        })
        .await
        .expect("update avatar");

    let stored_card = read_stored_card(root, "Alice").await;
    assert_eq!(
        stored_card.pointer("/data/character_book/entries/0/content"),
        Some(&json!("embedded avatar lore"))
    );
}

#[tokio::test]
async fn character_service_replacement_adopts_the_new_lorebook_and_keeps_local_edits() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, worlds) = character_service_with_world_repository(root).await;
    let local = world_info("local edits");
    worlds
        .save_world_info("Lore v1", &local)
        .await
        .expect("save local lorebook");
    fs::write(
        root.join("default-user/characters/Alice.png"),
        character_png(&character_card("Alice", json!({ "world": "Lore v1" }))),
    )
    .await
    .expect("write existing character");
    service
        .get_character("Alice")
        .await
        .expect("cache old character");
    let mut incoming = character_card("Updated Alice", json!({ "world": "Lore v2" }));
    incoming["data"]["character_book"] = character_book("Lore v2", "new version");
    let source = root.join("incoming.png");
    fs::write(&source, character_png(&incoming))
        .await
        .expect("write incoming card");

    let imported = service
        .replace_character(ReplaceCharacterDto {
            name: "Alice".into(),
            file_path: source.to_string_lossy().into(),
        })
        .await
        .expect("replace character");
    assert_eq!(imported.character_id, "Alice");
    let CharacterLorebookAdoptionDto::Decision {
        world,
        target,
        can_update,
        token,
    } = imported.lorebook
    else {
        panic!("replacing different local content requires a decision");
    };
    assert_eq!(world, "Lore v1");
    assert_eq!(target, "Lore v2");
    assert!(!can_update);
    let stored = service.get_character("Alice").await.expect("get character");
    assert_eq!(stored.name, "Updated Alice");
    assert_eq!(
        read_stored_card(root, "Alice")
            .await
            .pointer("/data/extensions/world"),
        Some(&json!("Lore v1"))
    );
    assert!(
        worlds
            .get_world_info("Lore v2")
            .await
            .expect("read proposed lorebook")
            .is_none()
    );

    let result = service
        .resolve_lorebook_adoption(ResolveCharacterLorebookAdoptionDto {
            name: "Alice".into(),
            choice: CharacterLorebookAdoptionChoice::Adopt,
            token,
        })
        .await
        .expect("adopt incoming lorebook");
    assert!(
        matches!(result, CharacterLorebookAdoptionDto::Linked { world, created: true, .. } if world == "Lore v2")
    );
    assert_eq!(
        read_stored_card(root, "Alice")
            .await
            .pointer("/data/extensions/world"),
        Some(&json!("Lore v2"))
    );
    assert_eq!(
        worlds
            .get_world_info("Lore v1")
            .await
            .expect("read local lorebook"),
        Some(local)
    );
    assert_eq!(
        worlds
            .get_world_info("Lore v2")
            .await
            .expect("read adopted lorebook")
            .expect("adopted lorebook exists")
            .pointer("/entries/0/content"),
        Some(&json!("new version"))
    );
}

#[tokio::test]
async fn character_service_rejects_stale_lorebook_adoption() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, worlds) = character_service_with_world_repository(root).await;
    worlds
        .save_world_info("Lore", &world_info("local version one"))
        .await
        .expect("save local lorebook");
    let mut card = character_card("Alice", json!({ "world": "Lore" }));
    card["data"]["character_book"] = character_book("Lore", "embedded update");
    fs::write(
        root.join("default-user/characters/Alice.png"),
        character_png(&card),
    )
    .await
    .expect("write character card");
    let CharacterLorebookAdoptionDto::Decision { token, .. } = service
        .adopt_character_lorebook("Alice")
        .await
        .expect("prepare menu adoption")
    else {
        panic!("menu adoption must ask before changing local content");
    };
    let newer = world_info("local version two");
    worlds
        .save_world_info("Lore", &newer)
        .await
        .expect("edit lorebook while decision is pending");
    let error = service
        .resolve_lorebook_adoption(ResolveCharacterLorebookAdoptionDto {
            name: "Alice".into(),
            choice: CharacterLorebookAdoptionChoice::Update,
            token,
        })
        .await
        .expect_err("reject the stale decision");
    assert!(matches!(error, ApplicationError::Conflict(_)));
    assert_eq!(
        worlds
            .get_world_info("Lore")
            .await
            .expect("read newer local lorebook"),
        Some(newer)
    );
}

#[tokio::test]
async fn character_service_import_auto_links_embedded_lorebook_without_dropping_unknown_fields() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, world_repository) = character_service_with_world_repository(root).await;
    let agent_assets = json!({ "skills": { "version": 1, "items": [] } });
    let mut card = character_card(
        "Alice",
        json!({ "custom": "kept", "tauritavern": agent_assets }),
    );
    card["data"]["character_book"] = json!({
        "name": "Embedded Lore",
        "entries": [{
            "id": 1,
            "keys": ["alpha"],
            "content": "embedded lore",
            "enabled": true,
            "extensions": {}
        }],
        "extensions": {}
    });
    let import_path = root.join("import.png");
    fs::write(&import_path, character_png(&card))
        .await
        .expect("write import png");

    let imported = service
        .import_character(ImportCharacterDto {
            file_path: import_path.to_string_lossy().to_string(),
            preserve_file_name: None,
        })
        .await
        .expect("import character");

    assert_eq!(imported.agent_assets, Some(agent_assets));
    let stored_card = read_stored_card(root, &imported.character_id).await;
    assert_eq!(
        stored_card.pointer("/data/extensions/world"),
        Some(&json!("Embedded Lore"))
    );
    assert_eq!(stored_card.pointer("/unknownTop/kept"), Some(&json!(true)));
    assert_eq!(
        stored_card.pointer("/data/extensions/custom"),
        Some(&json!("kept"))
    );
    let world = world_repository
        .get_world_info("Embedded Lore")
        .await
        .expect("read world info")
        .expect("world info imported");
    assert_eq!(
        world.pointer("/entries/1/content"),
        Some(&json!("embedded lore"))
    );

    let mut named_card = character_card("Named Import", json!({ "world": "Embedded Lore" }));
    named_card["data"]["character_book"] = character_book("Embedded Lore", "updated embedded lore");
    let named_import_path = root.join("named-import.png");
    fs::write(&named_import_path, character_png(&named_card))
        .await
        .expect("write named import png");

    let named_import = service
        .import_character(ImportCharacterDto {
            file_path: named_import_path.to_string_lossy().to_string(),
            preserve_file_name: Some("Named.png".to_string()),
        })
        .await
        .expect("import new character with a prescribed file name");
    assert_eq!(named_import.character_id, "Named");
    let named_stored_card = read_stored_card(root, "Named").await;
    assert_eq!(
        named_stored_card.pointer("/data/extensions/world"),
        Some(&json!("Embedded Lore (1)"))
    );
    assert!(
        world_repository
            .get_world_info("Embedded Lore (1)")
            .await
            .expect("read named import world info")
            .is_some()
    );
}

#[tokio::test]
async fn character_service_import_keeps_unrecognized_embedded_lorebook_data() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    let mut card = character_card("Alice", json!({}));
    card["data"]["character_book"] = json!({ "entries": "not a supported entry set" });
    let import_path = root.join("import.png");
    fs::write(&import_path, character_png(&card))
        .await
        .expect("write import png");

    let imported = service
        .import_character(ImportCharacterDto {
            file_path: import_path.to_string_lossy().to_string(),
            preserve_file_name: None,
        })
        .await
        .expect("import card with opaque optional lorebook data");

    assert!(matches!(
        imported.lorebook,
        CharacterLorebookAdoptionDto::Failed
    ));
    let stored = read_stored_card(root, &imported.character_id).await;
    assert_eq!(
        stored.pointer("/data/character_book/entries"),
        Some(&json!("not a supported entry set"))
    );
    service
        .adopt_character_lorebook(&imported.character_id)
        .await
        .expect_err("standalone adoption reports the invalid lorebook as an error");
}

#[tokio::test]
async fn character_service_updates_the_linked_copy_without_overwriting_the_base_book() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, worlds) = character_service_with_world_repository(root).await;
    let unrelated = world_info("another character's book");
    let local = world_info("local edits in the copy");
    worlds
        .save_world_info("Lore", &unrelated)
        .await
        .expect("save unrelated lorebook");
    let mut incoming = character_card("Updated", json!({ "world": "Lore" }));
    incoming["data"]["character_book"] = character_book("Lore", "incoming content");
    let source = root.join("incoming.png");
    fs::write(&source, character_png(&incoming))
        .await
        .expect("write incoming card");
    worlds
        .save_world_info("Lore (1)", &local)
        .await
        .expect("save current copy");
    fs::write(
        root.join("default-user/characters/Update.png"),
        character_png(&character_card("Update", json!({ "world": "Lore (1)" }))),
    )
    .await
    .expect("write character to update");
    let imported = service
        .replace_character(ReplaceCharacterDto {
            name: "Update".into(),
            file_path: source.to_string_lossy().into(),
        })
        .await
        .expect("replace character to update");
    let CharacterLorebookAdoptionDto::Decision {
        world,
        target,
        can_update,
        token,
    } = imported.lorebook
    else {
        panic!("copy update requires a decision");
    };
    assert_eq!(world, "Lore (1)");
    assert_eq!(target, "Lore (2)");
    assert!(can_update);
    service
        .resolve_lorebook_adoption(ResolveCharacterLorebookAdoptionDto {
            name: "Update".into(),
            choice: CharacterLorebookAdoptionChoice::Update,
            token,
        })
        .await
        .expect("update current copy");
    assert_eq!(
        read_stored_card(root, "Update")
            .await
            .pointer("/data/extensions/world"),
        Some(&json!("Lore (1)"))
    );
    assert_eq!(
        worlds
            .get_world_info("Lore (1)")
            .await
            .expect("read updated copy")
            .expect("updated copy exists")
            .pointer("/entries/0/content"),
        Some(&json!("incoming content"))
    );

    assert_eq!(
        worlds
            .get_world_info("Lore")
            .await
            .expect("read unrelated lorebook"),
        Some(unrelated)
    );
}

#[tokio::test]
async fn character_service_keeps_an_equal_copy_when_an_earlier_name_is_vacant() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let (service, worlds) = character_service_with_world_repository(root).await;
    let mut incoming = character_card("Seed", json!({}));
    incoming["data"]["character_book"] = character_book("Lore", "incoming content");
    let source = root.join("incoming.png");
    fs::write(&source, character_png(&incoming))
        .await
        .expect("write incoming card");
    service
        .import_character(ImportCharacterDto {
            file_path: source.to_string_lossy().into(),
            preserve_file_name: None,
        })
        .await
        .expect("import embedded lorebook");
    let adopted = worlds
        .get_world_info("Lore")
        .await
        .expect("read imported lorebook")
        .expect("imported lorebook exists");
    worlds
        .save_world_info("Lore (1)", &adopted)
        .await
        .expect("save identical copy");
    worlds
        .delete_world_info("Lore")
        .await
        .expect("vacate the earlier name");
    fs::write(
        root.join("default-user/characters/Gap.png"),
        character_png(&character_card("Gap", json!({ "world": "Lore (1)" }))),
    )
    .await
    .expect("write character using the copy");

    let imported = service
        .replace_character(ReplaceCharacterDto {
            name: "Gap".into(),
            file_path: source.to_string_lossy().into(),
        })
        .await
        .expect("replace character with the same lorebook content");
    assert!(
        matches!(imported.lorebook, CharacterLorebookAdoptionDto::Linked { world, created: false, updated: false, .. } if world == "Lore (1)")
    );
    assert!(
        worlds
            .get_world_info("Lore")
            .await
            .expect("check the earlier name remains vacant")
            .is_none()
    );
}

#[tokio::test]
async fn character_service_replaces_an_unreadable_existing_card() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    fs::write(
        root.join("default-user/characters/Broken.png"),
        write_character_data_to_png(&minimal_png(), "{").expect("write invalid card metadata"),
    )
    .await
    .expect("write unreadable existing card");
    let replacement_path = root.join("replacement.png");
    fs::write(
        &replacement_path,
        character_png(&character_card(
            "Recovered",
            json!({ "world": "OtherBook" }),
        )),
    )
    .await
    .expect("write replacement card");

    let replaced = service
        .replace_character(ReplaceCharacterDto {
            file_path: replacement_path.to_string_lossy().to_string(),
            name: "Broken".to_string(),
        })
        .await
        .expect("replace unreadable card");

    assert_eq!(replaced.character_id, "Broken");
    let stored = read_stored_card(root, "Broken").await;
    assert_eq!(stored.pointer("/name"), Some(&json!("Recovered")));
    assert_eq!(stored.pointer("/data/extensions/world"), Some(&json!("")));
}

#[tokio::test]
async fn character_service_replace_rejects_non_segment_storage_identity() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;

    let error = service
        .replace_character(ReplaceCharacterDto {
            file_path: root.join("replacement.png").to_string_lossy().to_string(),
            name: "../outside".to_string(),
        })
        .await
        .expect_err("path-like replacement identity must fail before repository lookup");

    assert!(matches!(error, ApplicationError::ValidationError(_)));
}

#[tokio::test]
async fn character_service_single_merge_preserves_open_fields_and_uses_upstream_validation() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    service
        .create_character(create_character("Alice", json!({ "custom": "kept" })))
        .await
        .expect("create character");

    service
        .merge_character_card_data(
            "Alice",
            MergeCharacterCardDataDto {
                update_json: json!({
                    "description": "merged description",
                    "data": {
                        "description": "merged description",
                        "extensions": {
                            "newFlag": true
                        }
                    }
                })
                .to_string(),
            },
        )
        .await
        .expect("merge card data");
    let merged = read_stored_card(root, "Alice").await;
    assert_eq!(
        merged.pointer("/data/description"),
        Some(&json!("merged description"))
    );
    assert_eq!(merged.pointer("/unknownTop/kept"), Some(&json!(true)));
    assert_eq!(
        merged.pointer("/data/extensions/newFlag"),
        Some(&json!(true))
    );

    service
        .merge_character_card_data(
            "Alice",
            MergeCharacterCardDataDto {
                update_json: json!({
                    "data": {
                        "extensions": "not an object"
                    }
                })
                .to_string(),
            },
        )
        .await
        .expect("V3 accepts open extension field types");
    assert_eq!(
        read_stored_card(root, "Alice")
            .await
            .pointer("/data/extensions"),
        Some(&json!("not an object"))
    );

    let error = service
        .merge_character_card_data(
            "Alice",
            MergeCharacterCardDataDto {
                update_json: json!({
                    "description": "__@@UNSET@@__",
                    "data": "not an object"
                })
                .to_string(),
            },
        )
        .await
        .expect_err("V3 still requires an object data container");
    assert!(matches!(error, ApplicationError::ValidationError(_)));
}

fn stored_extensions(png: &[u8]) -> [String; 2] {
    let chunks = read_text_chunks_from_png(png).expect("read card chunks");
    ["chara", "ccv3"].map(|keyword| {
        let chunk = chunks
            .iter()
            .find(|chunk| chunk.keyword == keyword)
            .expect("card chunk");
        let card = BASE64.decode(&chunk.text).expect("decode card chunk");
        JsonDocument::parse(&card)
            .expect("parse card")
            .object_mut(&["data", "extensions"])
            .expect("open extensions")
            .expect("extensions object")
            .to_string()
    })
}

#[tokio::test]
async fn character_card_writes_keep_the_order_of_keys_rust_does_not_own() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let service = character_service(root).await;
    let stored = |name: &'static str| async move {
        let path = root.join(format!("default-user/characters/{name}.png"));
        stored_extensions(&fs::read(path).await.expect("read stored character png"))
    };
    let both = |extensions: &str| [extensions.to_string(), extensions.to_string()];

    let extensions = r#"{"zeta":1,"alpha":{"b":1,"a":2},"mid":[{"y":1,"x":2}]}"#;
    let card_json = format!(
        r#"{{"spec":"chara_card_v2","spec_version":"2.0","name":"Alice","description":"","personality":"","scenario":"","first_mes":"","mes_example":"","data":{{"name":"Alice","extensions":{extensions}}}}}"#
    );
    service
        .create_character(CreateCharacterDto {
            card_json,
            file_name: None,
            primary_lorebook: None,
        })
        .await
        .expect("create character");
    assert_eq!(stored("Alice").await, both(extensions));

    let read_card = service
        .get_character("Alice")
        .await
        .expect("get character")
        .json_data
        .expect("stored card json");
    service
        .update_character_card_data(
            "Alice",
            UpdateCharacterCardDataDto {
                card_json: read_card,
                avatar_path: None,
                crop: None,
                materialize_primary_lorebook: true,
            },
        )
        .await
        .expect("save edited card");
    assert_eq!(stored("Alice").await, both(extensions));

    service
        .merge_character_card_data(
            "Alice",
            MergeCharacterCardDataDto {
                update_json: r#"{"data":{"extensions":{"added":true,"alpha":{"c":3}}}}"#
                    .to_string(),
            },
        )
        .await
        .expect("merge attributes");
    let merged = r#"{"zeta":1,"alpha":{"b":1,"a":2,"c":3},"mid":[{"y":1,"x":2}],"added":true}"#;
    assert_eq!(stored("Alice").await, both(merged));

    service
        .rename_character(RenameCharacterDto {
            old_name: "Alice".to_string(),
            new_name: "Bob".to_string(),
        })
        .await
        .expect("rename character");
    assert_eq!(stored("Bob").await, both(merged));

    let exported = service
        .export_character_content(ExportCharacterContentDto {
            name: "Bob".to_string(),
            format: "png".to_string(),
        })
        .await
        .expect("export png")
        .data;
    let exported_extensions =
        r#"{"zeta":1,"alpha":{"b":1,"a":2,"c":3},"mid":[{"y":1,"x":2}],"added":true,"fav":false}"#;
    assert_eq!(stored_extensions(&exported), both(exported_extensions));

    let import_path = root.join("import.png");
    fs::write(&import_path, exported)
        .await
        .expect("write import png");
    service
        .import_character(ImportCharacterDto {
            file_path: import_path.to_string_lossy().to_string(),
            preserve_file_name: Some("Carol.png".to_string()),
        })
        .await
        .expect("import character");
    assert_eq!(stored("Carol").await, both(exported_extensions));
}
