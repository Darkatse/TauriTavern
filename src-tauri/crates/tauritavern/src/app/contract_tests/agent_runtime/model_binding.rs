use super::*;
use tt_domain::models::llm_connection::LlmConnectionDefinition;
use tt_ports::repositories::llm_connection_repository::LlmConnectionRepository;
use tt_ports::repositories::settings_repository::SettingsRepository;

fn connection_service(
    root: &std::path::Path,
) -> (Arc<FileSettingsRepository>, LlmConnectionService) {
    let settings = Arc::new(FileSettingsRepository::new(
        root.join("default-user"),
        JsonDocument::default(),
        Default::default(),
        Arc::default(),
        4 * 1024 * 1024,
    ));
    let service = LlmConnectionService::new(
        Arc::new(FileLlmConnectionRepository::new(
            root.join("llm-connections"),
        )),
        settings.clone(),
    );
    (settings, service)
}

fn payload_with_stale_proxy() -> serde_json::Map<String, serde_json::Value> {
    json!({
        "reverse_proxy": "https://stale.example", "proxy_password": "stale", "messages": []
    })
    .as_object()
    .unwrap()
    .clone()
}

#[tokio::test]
async fn agent_model_binding_follows_the_named_proxy_preset() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let (settings, service) = connection_service(temp.path());
    let connection: LlmConnectionDefinition = serde_json::from_value(json!({
        "schemaVersion": 1,
        "kind": "tauritavern.llmConnection",
        "id": "proxy-target",
        "displayName": "Proxy model",
        "provider": {"chatCompletionSource": "makersuite"},
        "auth": {},
        "routing": {"reverseProxy": {"preset": "Team proxy"}}
    }))
    .unwrap();
    service.save_connection(connection).await.unwrap();

    for (url, password) in [
        ("https://proxy.example/v1beta", "first-password"),
        ("https://new-proxy.example/v1beta", "updated-password"),
    ] {
        settings
            .save_user_settings(user_settings(json!({
                "proxies": [
                    {"name": "Unrelated proxy", "url": "https://other.example", "password": "other"},
                    {"name": "Team proxy", "url": url, "password": password}
                ],
                "selected_proxy": {"name": "Unrelated proxy"}
            })))
            .await
            .unwrap();
        let mut payload = payload_with_stale_proxy();
        service
            .apply_connection_to_payload("proxy-target", "[v]gemini-custom", &mut payload)
            .await
            .unwrap();
        assert_eq!(payload["reverse_proxy"], url);
        assert_eq!(payload["proxy_password"], password);
        assert_eq!(payload["model"], "[v]gemini-custom");
        assert!(!payload.contains_key("secret_id"));
    }

    settings
        .save_user_settings(user_settings(json!({
            "proxies": [{"name": "Team proxy", "url": "", "password": "unused"}]
        })))
        .await
        .unwrap();
    let mut payload = payload_with_stale_proxy();
    service
        .apply_connection_to_payload("proxy-target", "[v]gemini-custom", &mut payload)
        .await
        .unwrap();
    assert!(!payload.contains_key("reverse_proxy"));
    assert!(!payload.contains_key("proxy_password"));

    settings
        .save_user_settings(user_settings(json!({"proxies": []})))
        .await
        .unwrap();
    for error in [
        service
            .resolve_model_binding("proxy-target", "[v]gemini-custom")
            .await
            .unwrap_err(),
        service
            .apply_connection_to_payload(
                "proxy-target",
                "[v]gemini-custom",
                &mut serde_json::Map::new(),
            )
            .await
            .unwrap_err(),
    ] {
        assert!(
            error
                .to_string()
                .contains("llm_connection.proxy_preset_missing")
        );
    }
}

#[tokio::test]
async fn agent_model_binding_custom_connections_need_no_key_and_take_no_proxy() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let (_settings, service) = connection_service(temp.path());
    let mut custom: LlmConnectionDefinition = serde_json::from_value(json!({
        "schemaVersion": 1,
        "kind": "tauritavern.llmConnection",
        "id": "keyless-custom",
        "displayName": "Local server",
        "provider": {"chatCompletionSource": "custom"},
        "endpoint": {"baseUrl": "http://127.0.0.1:5001/v1"},
        "auth": {},
        "routing": {"reverseProxy": {"preset": "NONE"}}
    }))
    .unwrap();
    let error = service.save_connection(custom.clone()).await.unwrap_err();
    assert!(
        error
            .to_string()
            .contains("llm_connection.reverse_proxy_unsupported")
    );

    custom.routing.reverse_proxy = None;
    service.save_connection(custom).await.unwrap();
    let mut payload = serde_json::Map::new();
    service
        .apply_connection_to_payload("keyless-custom", "local-model", &mut payload)
        .await
        .unwrap();
    assert_eq!(payload["custom_url"], "http://127.0.0.1:5001/v1");
    assert!(!payload.contains_key("secret_id"));
}

/// The request fields an Agent sends for a channel saved in Connection Manager.
async fn channel_payload(channel: serde_json::Value) -> Result<serde_json::Value, String> {
    let temp = tempfile::tempdir().expect("create temp dir");
    let (settings, service) = connection_service(temp.path());
    let mut saved = json!({
        "kind": "tauritavern.modelTarget", "schemaVersion": 1, "id": "Writer Target", "mode": "cc",
        "name": "Writer", "model": "default-model", "models": ["default-model", "vendor/other:free"]
    });
    saved
        .as_object_mut()
        .unwrap()
        .extend(channel.as_object().unwrap().clone());
    settings
        .save_user_settings(user_settings(json!({
            "proxies": [{"name": "Team proxy", "url": "https://proxy.example", "password": "secret"}],
            "extension_settings": {"connectionManager": {"modelTargets": [saved]}}
        })))
        .await
        .unwrap();
    let mut payload = serde_json::Map::new();
    service
        .apply_connection_to_payload(
            "model-target-writer-target",
            "vendor/other:free",
            &mut payload,
        )
        .await
        .map_err(|error| error.to_string())?;
    Ok(payload.into())
}

#[tokio::test]
async fn agent_model_binding_reads_the_channel_as_saved_in_connection_manager() {
    let cases = [
        (
            json!({
                "api": "custom_claude_messages", "api-url": "https://relay.example/v1", "proxy": "Deleted proxy",
                "secretRef": {"key": "api_key_custom", "id": "relay-key", "labelSnapshot": "Relay"},
                "adapterHints": {
                    "claudePromptCaching": "enabled", "promptPostProcessing": "merge",
                    "customIncludeHeaders": "X-Route: relay", "customIncludeBody": ""
                }
            }),
            json!({
                "chat_completion_source": "custom", "custom_api_format": "claude_messages",
                "custom_url": "https://relay.example/v1", "secret_id": "relay-key",
                "custom_claude_prompt_caching": true, "custom_prompt_post_processing": "merge",
                "custom_include_headers": "X-Route: relay"
            }),
        ),
        (
            json!({"api": "custom", "api-url": "http://127.0.0.1:5001/v1"}),
            json!({
                "chat_completion_source": "custom", "custom_api_format": "openai_compat",
                "custom_url": "http://127.0.0.1:5001/v1"
            }),
        ),
        (
            json!({
                "api": "google", "proxy": "Team proxy",
                "secretRef": {"key": "api_key_makersuite", "id": "google-key"}
            }),
            json!({
                "chat_completion_source": "makersuite", "secret_id": "google-key",
                "reverse_proxy": "https://proxy.example", "proxy_password": "secret"
            }),
        ),
        (
            json!({"api": "opencode", "api-url": "go", "custom-api-format": "claude_messages", "proxy": "None"}),
            json!({
                "chat_completion_source": "opencode", "opencode_endpoint": "go",
                "opencode_api_format": "claude_messages"
            }),
        ),
        (
            json!({
                "api": "vertexai", "api-url": "europe-west4",
                "secretRef": {"key": "vertexai_service_account_json", "id": "vertex-key"}
            }),
            json!({
                "chat_completion_source": "vertexai", "secret_id": "vertex-key",
                "vertexai_region": "europe-west4", "vertexai_auth_mode": "full"
            }),
        ),
    ];
    for (channel, mut expected) in cases {
        expected["model"] = json!("vendor/other:free");
        assert_eq!(
            channel_payload(channel.clone()).await.unwrap(),
            expected,
            "{channel}"
        );
    }

    let error = channel_payload(json!({"mode": "tc", "api": "koboldcpp"}))
        .await
        .unwrap_err();
    assert!(
        error.contains("llm_connection.channel_unsupported"),
        "{error}"
    );
}

#[tokio::test]
async fn agent_model_binding_of_a_deleted_channel_fails_despite_an_earlier_copy() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let (settings, service) = connection_service(temp.path());
    settings
        .save_user_settings(user_settings(json!({})))
        .await
        .unwrap();
    let copy: LlmConnectionDefinition = serde_json::from_value(json!({
        "schemaVersion": 1, "kind": "tauritavern.llmConnection", "id": "model-target-gone", "displayName": "Gone",
        "provider": {"chatCompletionSource": "custom"}, "endpoint": {"baseUrl": "https://gone.example/v1"}, "auth": {}
    }))
    .unwrap();
    FileLlmConnectionRepository::new(temp.path().join("llm-connections"))
        .save_connection(&copy)
        .await
        .unwrap();

    let error = service
        .resolve_model_binding("model-target-gone", "model")
        .await
        .unwrap_err();
    assert!(
        error.to_string().contains("llm_connection.not_found"),
        "{error}"
    );
    assert!(service.list_connections().await.unwrap().is_empty());

    let error = service
        .delete_connection("model-target-gone")
        .await
        .unwrap_err();
    assert!(
        error
            .to_string()
            .contains("llm_connection.channel_read_only"),
        "{error}"
    );
}
