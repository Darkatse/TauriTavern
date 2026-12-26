use super::*;
use tt_adapter_media::FileAvatarRepository;
use tt_application::services::generation_runtime::GenerationRuntime;
use tt_application::services::settings_service::SettingsService;

fn settings_service(root: &Path) -> SettingsService {
    SettingsService::new(
        Arc::new(FileAvatarRepository::new(root.join("User Avatars"))),
        Arc::new(FileSettingsRepository::new(
            root.to_path_buf(),
            JsonDocument::default(),
            Default::default(),
            Arc::default(),
            4 * 1024 * 1024,
        )),
        Arc::new(HttpClientPool::new("TauriTavern contract tests")),
        Arc::new(FileChatRepository::new(
            root.join("characters"),
            root.join("chats"),
            root.join("group chats"),
            root.join("backups"),
        )),
        Arc::new(GenerationRuntime::new(None, true)),
    )
}

async fn commit(service: &SettingsService, settings: &str) {
    let commit = service.begin_commit(None).await.unwrap();
    service
        .append_commit(&commit.session_id, 0, settings.as_bytes())
        .await
        .unwrap();
    service
        .finish_commit(&commit.session_id, settings.len() as u64)
        .await
        .unwrap();
}

async fn read_settings(service: &SettingsService) -> String {
    let response = service.get_sillytavern_settings().await.unwrap();
    let response: Value = serde_json::from_slice(&response.bytes).unwrap();
    response["settings"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn committed_settings_read_back_as_the_text_that_was_committed() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let service = settings_service(temp.path());
    // Rust strings cannot hold the lone surrogate that JavaScript writes as this escape.
    let extension_settings = r#"{"zeta":1,"alpha":{"b":"\ud83d","a":2},"mid":[3]}"#;
    commit(
        &service,
        &format!(r#"{{"firstRun":false,"extension_settings":{extension_settings}}}"#),
    )
    .await;

    let settings = read_settings(&service).await;
    assert!(settings.contains(extension_settings), "{settings}");
}

#[tokio::test]
async fn startup_settings_reference_survives_cache_release_and_snapshot_restore() {
    use tauri::http::Request;
    use tt_adapter_media::FilesystemHostResourceStore;
    use tt_application::services::host_resource_service::{
        HostResourceDeliveryCapabilities, HostResourceService,
    };

    let temp = tempfile::tempdir().unwrap();
    let service = settings_service(temp.path());
    let resources = HostResourceService::new(
        false,
        Arc::new(FilesystemHostResourceStore::from_data_root(temp.path())),
    );
    let original = format!(r#""data:image/png;base64,{}\ud800""#, "QUJD".repeat(8_000));
    let stored = r#"{"extension_settings":{"tavern_helper":{"script":{"scripts":[{"type":"script","enabled":false,"content":ORIGINAL,"custom":{"kept":1}}]}}}}"#.replace("ORIGINAL", &original);
    commit(&service, &stored).await;
    let startup = service.get_startup_settings(&resources).await.unwrap();
    let data: Value = serde_json::from_slice(&startup).unwrap();
    assert!(!data["settings"].as_str().unwrap().contains("data:image"));
    let reference = &data["deferredScripts"][0];
    assert_eq!(reference["path"], serde_json::json!([0]));
    let public = read_settings(&service).await;
    assert!(public.contains(&original));
    service.create_snapshot().await.unwrap();
    let snapshot = service.get_snapshots().await.unwrap().pop().unwrap();
    commit(&service, r#"{"firstRun":false}"#).await;
    service.clear_sillytavern_settings_cache().await;
    let request = Request::builder()
        .uri("/_tt/settings/script")
        .header("X-TauriTavern-Script", reference["key"].as_str().unwrap())
        .body(Vec::new())
        .unwrap();
    let response = resources.serve(&request, HostResourceDeliveryCapabilities::new(true));
    assert_eq!(
        response.into_body().into_bytes().unwrap(),
        original.as_bytes()
    );
    service.restore_snapshot(&snapshot.name).await.unwrap();
    // Snapshots indent objects. Compare the raw string (including the unpaired
    // surrogate) separately from the structure around it.
    let restored = read_settings(&service).await;
    assert!(restored.contains(&original));
    let structure =
        |text: &str| serde_json::from_str::<Value>(&text.replace(&original, "null")).unwrap();
    assert_eq!(structure(&restored), structure(&public));
}

#[tokio::test]
async fn referenced_script_commit_writes_original_json_and_rejects_expired_or_unknown_sources() {
    use tt_adapter_media::FilesystemHostResourceStore;
    use tt_application::services::host_resource_service::HostResourceService;

    let temp = tempfile::tempdir().unwrap();
    let service = settings_service(temp.path());
    let resources = HostResourceService::new(
        false,
        Arc::new(FilesystemHostResourceStore::from_data_root(temp.path())),
    );
    let raw = format!(r#""{}世界\ud800""#, "QUJD".repeat(10_000));
    let original = r#"{"extension_settings":{"tavern_helper":{"script":{"scripts":[{"type":"script","enabled":false,"content":SOURCE}]}}}}"#.replace("SOURCE", &raw);
    commit(&service, &original).await;
    let snapshot = service.get_startup_settings(&resources).await.unwrap();
    let data: Value = serde_json::from_slice(&snapshot).unwrap();
    let source = &data["deferredScripts"][0];
    let key = source["key"].as_str().unwrap();
    let revision = serde_json::from_value(data["tauritavern_settings_revision"].clone()).unwrap();
    let session = service.begin_commit(Some(revision)).await.unwrap();
    let id = &session.session_id;
    let prefix = br#"{"extension_settings":{"tavern_helper":{"script":{"scripts":[{"name":"renamed","enabled":true,"type":"script","content":"#;
    let suffix = br#", "opaque":{"content":null}}]}}}}"#;
    let offset = service.append_commit(id, 0, prefix).await.unwrap();
    let end = service
        .append_startup_script(&resources, id, offset, key, 4096)
        .await
        .unwrap();
    assert_eq!(end - offset, source["byteLength"].as_u64().unwrap());
    let total = service.append_commit(id, end, suffix).await.unwrap();
    service.finish_commit(id, total).await.unwrap();
    let saved = read_settings(&service).await;
    assert!(saved.contains(&raw));
    assert!(saved.contains(r#""name":"renamed""#));
    assert!(saved.contains(r#""opaque":{"content":null}"#));

    let pending = service.begin_commit(None).await.unwrap();
    let id = &pending.session_id;
    let offset = service.append_commit(id, 0, prefix).await.unwrap();
    assert!(
        service
            .append_startup_script(&resources, id, offset, "unknown", 4096)
            .await
            .is_err()
    );
    resources.clear_startup_scripts();
    assert!(
        service
            .append_startup_script(&resources, id, offset, key, 4096)
            .await
            .is_err()
    );
    service.abort_commit(id).await.unwrap();
    assert_eq!(read_settings(&service).await, saved);
}

#[tokio::test]
async fn restoring_a_snapshot_that_cannot_be_split_changes_nothing() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let service = settings_service(temp.path());
    commit(&service, r#"{"marker":"old"}"#).await;
    // Splitting opens accountStorage, whose key Rust cannot decode.
    let snapshot = "settings_default-user_20260101-000000.json";
    let backups = temp.path().join("backups");
    std::fs::create_dir_all(&backups).unwrap();
    std::fs::write(
        backups.join(snapshot),
        br#"{"power_user":{"personas":{"review.png":"Alice"}},"accountStorage":{"\ud800":1}}"#,
    )
    .unwrap();

    assert!(service.restore_snapshot(snapshot).await.is_err());

    assert!(!temp.path().join("User Avatars/review.png").exists());
    let settings = read_settings(&service).await;
    assert!(settings.contains(r#""marker":"old""#), "{settings}");
}
