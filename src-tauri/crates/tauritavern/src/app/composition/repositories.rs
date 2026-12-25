use std::path::Path;
use std::sync::Arc;

use crate::app::startup_profile::initial_tauritavern_settings;
use crate::infrastructure::apis::github_update_repository::GitHubUpdateRepository;
use crate::infrastructure::assets::read_resource_document;
use crate::infrastructure::builtin_skills::materialize_builtin_skills;
use crate::infrastructure::logging::llm_api_logs::{
    LoggingChatCompletionRepository, LoggingTextCompletionRepository,
};
use crate::infrastructure::repositories::file_content_repository::FileContentRepository;
use crate::infrastructure::repositories::file_preset_repository::FilePresetRepository;
use tt_adapter_extension::FileExtensionRepository;
use tt_adapter_media::{
    FileAvatarRepository, FileBackgroundRepository, FileImageMetadataRepository,
    MediaAvatarImageProcessor,
};
use tt_adapter_provider_http::{
    HttpChatCompletionRepository, HttpCorsProxyRepository, HttpEmbeddingRepository,
    HttpHordeRepository, HttpProviderMetadataRepository, HttpSearxngSearchRepository,
    HttpStableDiffusionRepository, HttpTextCompletionRepository, HttpTranslateRepository,
    HttpTtsRepository,
};
use tt_adapter_storage_core::{
    DataDirectory, FileAssetRepository, FileChatRepository, FileExtensionStoreRepository,
    FileGrantRepository, FileGroupRepository, FileLlmConnectionRepository, FileMcpServerRepository,
    FilePromptCacheRepository, FileQuickReplyRepository, FileSecretRepository,
    FileSettingsRepository, FileThemeRepository, FileUserRepository,
    chat_directory_identity::new_shared_chat_alias_store_for_user_dir,
};
use tt_adapter_storage_userdata::FileAgentProfileRepository;
use tt_adapter_storage_userdata::FileAgentRepository;
use tt_adapter_storage_userdata::FileCharacterRepository;
use tt_adapter_storage_userdata::FileWorldInfoRepository;
use tt_adapter_storage_userdata::{
    FileSkillRepository, FileSpriteRepository, migrate_agent_prompt_snapshots,
};
use tt_adapter_tokenization::MiktikTokenizerRepository;
use tt_adapter_vector::{CandleLocalEmbeddingRepository, RedbVectorRepository};
use tt_domain::errors::DomainError;
use tt_domain::models::settings::ChatBackupSettings;
use tt_ports::repositories::agent_invocation_repository::AgentInvocationRepository;
use tt_ports::repositories::agent_profile_repository::AgentProfileRepository;
use tt_ports::repositories::agent_profile_storage_health_repository::AgentProfileStorageHealthRepository;
use tt_ports::repositories::agent_run_repository::AgentRunRepository;
use tt_ports::repositories::agent_session_repository::AgentSessionRepository;
use tt_ports::repositories::agent_workspace_lifecycle_repository::AgentWorkspaceLifecycleRepository;
use tt_ports::repositories::asset_repository::AssetRepository;
use tt_ports::repositories::avatar_repository::AvatarRepository;
use tt_ports::repositories::background_repository::BackgroundRepository;
use tt_ports::repositories::character_repository::CharacterRepository;
use tt_ports::repositories::chat_commit_repository::ChatCommitRepository;
use tt_ports::repositories::chat_completion_repository::ChatCompletionRepository;
use tt_ports::repositories::chat_repository::ChatRepository;
use tt_ports::repositories::content_repository::ContentRepository;
use tt_ports::repositories::cors_proxy_repository::CorsProxyRepository;
use tt_ports::repositories::extension_repository::ExtensionRepository;
use tt_ports::repositories::extension_store_repository::ExtensionStoreRepository;
use tt_ports::repositories::grant_repository::GrantRepository;
use tt_ports::repositories::group_chat_repository::GroupChatRepository;
use tt_ports::repositories::group_repository::GroupRepository;
use tt_ports::repositories::horde_repository::HordeRepository;
use tt_ports::repositories::image_metadata_repository::ImageMetadataRepository;
use tt_ports::repositories::llm_connection_repository::LlmConnectionRepository;
use tt_ports::repositories::mcp_server_repository::McpServerRepository;
use tt_ports::repositories::preset_repository::PresetRepository;
use tt_ports::repositories::prompt_cache_repository::PromptCacheRepository;
use tt_ports::repositories::provider_metadata_repository::ProviderMetadataRepository;
use tt_ports::repositories::quick_reply_repository::QuickReplyRepository;
use tt_ports::repositories::searxng_search_repository::SearxngSearchRepository;
use tt_ports::repositories::secret_repository::SecretRepository;
use tt_ports::repositories::settings_repository::SettingsRepository;
use tt_ports::repositories::skill_repository::SkillRepository;
use tt_ports::repositories::sprite_repository::SpriteRepository;
use tt_ports::repositories::stable_diffusion_repository::StableDiffusionRepository;
use tt_ports::repositories::text_completion_repository::TextCompletionRepository;
use tt_ports::repositories::theme_repository::ThemeRepository;
use tt_ports::repositories::tokenizer_repository::TokenizerRepository;
use tt_ports::repositories::translate_repository::TranslateRepository;
use tt_ports::repositories::tts_repository::TtsRepository;
use tt_ports::repositories::update_repository::UpdateRepository;
use tt_ports::repositories::user_repository::UserRepository;
use tt_ports::repositories::vector_repository::{
    LocalEmbeddingRepository, RemoteEmbeddingRepository, VectorRepository,
};
use tt_ports::repositories::workspace_repository::WorkspaceRepository;
use tt_ports::repositories::world_info_repository::WorldInfoRepository;
use tt_ports::settings::ChatBackupRuntime;

use super::HostEnvironment;

pub(in crate::app::composition) struct AppRepositories {
    pub(in crate::app::composition) character_repository: Arc<dyn CharacterRepository>,
    pub(in crate::app::composition) chat_repository: Arc<dyn ChatRepository>,
    pub(in crate::app::composition) group_chat_repository: Arc<dyn GroupChatRepository>,
    pub(in crate::app::composition) chat_commit_repository: Arc<dyn ChatCommitRepository>,
    pub(in crate::app::composition) chat_backup_runtime: Arc<dyn ChatBackupRuntime>,
    pub(in crate::app::composition) user_repository: Arc<dyn UserRepository>,
    pub(in crate::app::composition) settings_repository: Arc<dyn SettingsRepository>,
    pub(in crate::app::composition) prompt_cache_repository: Arc<dyn PromptCacheRepository>,
    pub(in crate::app::composition) secret_repository: Arc<dyn SecretRepository>,
    pub(in crate::app::composition) skill_repository: Arc<dyn SkillRepository>,
    pub(in crate::app::composition) sprite_repository: Arc<dyn SpriteRepository>,
    pub(in crate::app::composition) content_repository: Arc<dyn ContentRepository>,
    pub(in crate::app::composition) asset_repository: Arc<dyn AssetRepository>,
    pub(in crate::app::composition) extension_repository: Arc<dyn ExtensionRepository>,
    pub(in crate::app::composition) extension_store_repository: Arc<dyn ExtensionStoreRepository>,
    pub(in crate::app::composition) avatar_repository: Arc<dyn AvatarRepository>,
    pub(in crate::app::composition) group_repository: Arc<dyn GroupRepository>,
    pub(in crate::app::composition) background_repository: Arc<dyn BackgroundRepository>,
    pub(in crate::app::composition) image_metadata_repository: Arc<dyn ImageMetadataRepository>,
    pub(in crate::app::composition) theme_repository: Arc<dyn ThemeRepository>,
    pub(in crate::app::composition) preset_repository: Arc<dyn PresetRepository>,
    pub(in crate::app::composition) quick_reply_repository: Arc<dyn QuickReplyRepository>,
    pub(in crate::app::composition) agent_profile_repository: Arc<dyn AgentProfileRepository>,
    pub(in crate::app::composition) agent_profile_storage_health_repository:
        Arc<dyn AgentProfileStorageHealthRepository>,
    pub(in crate::app::composition) agent_run_repository: Arc<dyn AgentRunRepository>,
    pub(in crate::app::composition) agent_session_repository: Arc<dyn AgentSessionRepository>,
    pub(in crate::app::composition) agent_invocation_repository: Arc<dyn AgentInvocationRepository>,
    pub(in crate::app::composition) agent_workspace_lifecycle_repository:
        Arc<dyn AgentWorkspaceLifecycleRepository>,
    pub(in crate::app::composition) llm_connection_repository: Arc<dyn LlmConnectionRepository>,
    pub(in crate::app::composition) user_endpoint_grant_repository: Arc<dyn GrantRepository>,
    pub(in crate::app::composition) import_source_grant_repository: Arc<dyn GrantRepository>,
    pub(in crate::app::composition) mcp_server_repository: Arc<dyn McpServerRepository>,
    pub(in crate::app::composition) workspace_repository: Arc<dyn WorkspaceRepository>,
    pub(in crate::app::composition) chat_completion_repository: Arc<dyn ChatCompletionRepository>,
    pub(in crate::app::composition) text_completion_repository: Arc<dyn TextCompletionRepository>,
    pub(in crate::app::composition) horde_repository: Arc<dyn HordeRepository>,
    pub(in crate::app::composition) provider_metadata_repository:
        Arc<dyn ProviderMetadataRepository>,
    pub(in crate::app::composition) searxng_search_repository: Arc<dyn SearxngSearchRepository>,
    pub(in crate::app::composition) cors_proxy_repository: Arc<dyn CorsProxyRepository>,
    pub(in crate::app::composition) tokenizer_repository: Arc<dyn TokenizerRepository>,
    pub(in crate::app::composition) stable_diffusion_repository: Arc<dyn StableDiffusionRepository>,
    pub(in crate::app::composition) translate_repository: Arc<dyn TranslateRepository>,
    pub(in crate::app::composition) tts_repository: Arc<dyn TtsRepository>,
    pub(in crate::app::composition) world_info_repository: Arc<dyn WorldInfoRepository>,
    pub(in crate::app::composition) update_repository: Arc<dyn UpdateRepository>,
    pub(in crate::app::composition) vector_repository: Arc<dyn VectorRepository>,
    pub(in crate::app::composition) remote_embedding_repository: Arc<dyn RemoteEmbeddingRepository>,
    pub(in crate::app::composition) local_embedding_repository: Arc<dyn LocalEmbeddingRepository>,
}

pub(in crate::app::composition) async fn settings_repository(
    environment: &HostEnvironment,
    data_directory: &DataDirectory,
) -> Result<Arc<FileSettingsRepository>, DomainError> {
    let bundled_resources = environment.bundled_resources.clone();
    let default_user_settings = tokio::task::spawn_blocking(move || {
        read_resource_document(bundled_resources.as_ref(), "default/content/settings.json")
    })
    .await
    .map_err(|error| {
        DomainError::InternalError(format!("Default user settings load task failed: {error}"))
    })??;
    Ok(Arc::new(FileSettingsRepository::new(
        data_directory.settings().to_path_buf(),
        default_user_settings,
        initial_tauritavern_settings(),
        environment.page_generation.clone(),
        crate::platform::ipc::COMMIT_FRAME_BYTES,
    )))
}

/// Brings the user data to the current formats; whatever reads it runs this first.
pub(in crate::app::composition) async fn prepare_user_data(
    settings_repository: &FileSettingsRepository,
    data_directory: &DataDirectory,
) -> Result<(), DomainError> {
    settings_repository.cleanup_orphaned_commit_staging().await;
    settings_repository.migrate_legacy_snapshots().await;
    // Materialize settings sections before background sync can scan the data directory.
    settings_repository.load_user_settings().await?;
    let user_root = data_directory.default_user().to_path_buf();
    let agent_workspaces = data_directory.agent_workspaces().to_path_buf();
    tokio::task::spawn_blocking(move || {
        tt_adapter_media::persona_cards::migrate_personas(&user_root, &user_root)?;
        // Old snapshots still read, so a failure waits for the next start.
        if let Err(error) = migrate_agent_prompt_snapshots(&agent_workspaces) {
            tracing::warn!(%error, "Agent prompt snapshots were not migrated");
        }
        Ok(())
    })
    .await
    .map_err(|error| DomainError::InternalError(error.to_string()))?
}

pub(in crate::app::composition) fn avatar_repository(
    data_directory: &DataDirectory,
) -> Arc<FileAvatarRepository> {
    Arc::new(FileAvatarRepository::new(
        data_directory.default_user().join("User Avatars"),
    ))
}

pub(in crate::app::composition) fn extension_repository(
    environment: &HostEnvironment,
    data_directory: &DataDirectory,
) -> Arc<FileExtensionRepository> {
    Arc::new(FileExtensionRepository::new(
        data_directory.default_user().join("extensions"),
        data_directory.global_extensions().to_path_buf(),
        data_directory.extension_sources().to_path_buf(),
        environment.http_client_pool.clone(),
    ))
}

pub(super) async fn build(
    environment: &HostEnvironment,
    app_root: &Path,
    data_directory: &DataDirectory,
    chat_backup_settings: ChatBackupSettings,
) -> Result<AppRepositories, DomainError> {
    let http_client_pool = environment.http_client_pool.clone();
    let page_generation = environment.page_generation.clone();
    let data_root = data_directory.root().to_path_buf();
    let default_user_dir = data_directory.default_user().to_path_buf();
    let chat_aliases = new_shared_chat_alias_store_for_user_dir(data_directory.default_user());

    let file_chat_repository = Arc::new(FileChatRepository::with_chat_aliases_and_backup_settings(
        data_directory.characters().to_path_buf(),
        data_directory.chats().to_path_buf(),
        data_directory.group_chats().to_path_buf(),
        data_directory.backups().to_path_buf(),
        chat_aliases.clone(),
        chat_backup_settings,
        page_generation.clone(),
        crate::platform::ipc::COMMIT_FRAME_BYTES,
    ));
    file_chat_repository
        .cleanup_orphaned_chat_commit_staging()
        .await;
    let is_ios =
        crate::platform::identity::HOST_IDENTITY.platform == tt_contracts::host::HostPlatform::Ios;
    let character_repository = Arc::new(FileCharacterRepository::with_chat_repository(
        data_directory.characters().to_path_buf(),
        data_directory.chats().to_path_buf(),
        default_user_dir.join("user").join("images"),
        data_directory.default_avatar().to_path_buf(),
        Arc::new(MediaAvatarImageProcessor),
        chat_aliases,
        file_chat_repository.clone(),
    ));
    let chat_repository: Arc<dyn ChatRepository> = file_chat_repository.clone();
    let chat_commit_repository: Arc<dyn ChatCommitRepository> = file_chat_repository.clone();
    let chat_backup_runtime: Arc<dyn ChatBackupRuntime> = file_chat_repository.clone();
    let group_chat_repository: Arc<dyn GroupChatRepository> = file_chat_repository;

    let user_repository: Arc<dyn UserRepository> = Arc::new(FileUserRepository::new(
        data_directory.user_data().to_path_buf(),
    ));

    let avatar_repository: Arc<dyn AvatarRepository> = avatar_repository(data_directory);

    let settings_repository = settings_repository(environment, data_directory).await?;
    prepare_user_data(&settings_repository, data_directory).await?;

    let prompt_cache_repository: Arc<dyn PromptCacheRepository> = Arc::new(
        FilePromptCacheRepository::new(data_root.join("_tauritavern").join("prompt-cache")),
    );

    let secret_repository: Arc<dyn SecretRepository> = Arc::new(FileSecretRepository::new(
        default_user_dir.join("secrets.json"),
    ));
    let skill_repository: Arc<dyn SkillRepository> = Arc::new(FileSkillRepository::new(
        data_root.join("_tauritavern").join("skills"),
        materialize_builtin_skills(environment.bundled_resources.as_ref(), &data_root).await?,
    ));
    let sprite_repository: Arc<dyn SpriteRepository> = Arc::new(FileSpriteRepository::new(
        data_directory.characters().to_path_buf(),
    ));

    let content_repository: Arc<dyn ContentRepository> = Arc::new(FileContentRepository::new(
        environment.bundled_resources.clone(),
        data_root.clone(),
        default_user_dir.clone(),
    ));

    let asset_repository: Arc<dyn AssetRepository> = Arc::new(FileAssetRepository::new(
        default_user_dir.clone(),
        default_user_dir.join("assets"),
        default_user_dir.join("characters"),
    ));

    let extension_repository: Arc<dyn ExtensionRepository> =
        extension_repository(environment, data_directory);

    let extension_store_repository = Arc::new(FileExtensionStoreRepository::new(
        data_root.join("_tauritavern").join("extension-store"),
        data_root.join(".staging").join("extension-store"),
        page_generation.clone(),
        crate::platform::ipc::COMMIT_FRAME_BYTES,
    ));
    extension_store_repository
        .cleanup_orphaned_commit_staging()
        .await;

    let group_repository: Arc<dyn GroupRepository> = Arc::new(FileGroupRepository::new(
        data_directory.groups().to_path_buf(),
        data_directory.group_chats().to_path_buf(),
    ));

    let background_repository: Arc<dyn BackgroundRepository> = Arc::new(
        FileBackgroundRepository::new(data_directory.default_user().join("backgrounds")),
    );
    let image_metadata_repository: Arc<dyn ImageMetadataRepository> =
        Arc::new(FileImageMetadataRepository::new(
            default_user_dir.clone(),
            data_directory.default_user().join("backgrounds"),
        ));

    let theme_repository: Arc<dyn ThemeRepository> =
        Arc::new(FileThemeRepository::new(default_user_dir.join("themes")));

    let preset_repository: Arc<dyn PresetRepository> = Arc::new(FilePresetRepository::new(
        environment.bundled_resources.clone(),
        default_user_dir.clone(),
        content_repository.clone(),
    ));
    let quick_reply_repository: Arc<dyn QuickReplyRepository> = Arc::new(
        FileQuickReplyRepository::new(data_directory.default_user().join("QuickReplies")),
    );

    let agent_profile_file_repository = Arc::new(FileAgentProfileRepository::new(
        data_root.join("_tauritavern").join("agent-profiles"),
    ));
    let agent_profile_repository: Arc<dyn AgentProfileRepository> =
        agent_profile_file_repository.clone();
    let agent_profile_storage_health_repository: Arc<dyn AgentProfileStorageHealthRepository> =
        agent_profile_file_repository;

    let llm_connection_repository: Arc<dyn LlmConnectionRepository> = Arc::new(
        FileLlmConnectionRepository::new(data_root.join("_tauritavern").join("llm-connections")),
    );
    let user_endpoint_grant_repository: Arc<dyn GrantRepository> = Arc::new(
        FileGrantRepository::new(app_root.join("security").join("user-endpoint-grants.json")),
    );
    let import_source_grant_repository: Arc<dyn GrantRepository> = Arc::new(
        FileGrantRepository::new(app_root.join("security").join("import-source-grants.json")),
    );
    let mcp_server_repository: Arc<dyn McpServerRepository> = Arc::new(
        FileMcpServerRepository::new(data_root.join("_tauritavern").join("mcp")),
    );

    let file_agent_repository = Arc::new(FileAgentRepository::new(
        data_directory.agent_workspaces().to_path_buf(),
    ));
    let agent_run_repository: Arc<dyn AgentRunRepository> = file_agent_repository.clone();
    let agent_session_repository: Arc<dyn AgentSessionRepository> = file_agent_repository.clone();
    let agent_invocation_repository: Arc<dyn AgentInvocationRepository> =
        file_agent_repository.clone();
    let workspace_repository: Arc<dyn WorkspaceRepository> = file_agent_repository.clone();
    let agent_workspace_lifecycle_repository: Arc<dyn AgentWorkspaceLifecycleRepository> =
        file_agent_repository;

    let chat_completion_repository: Arc<dyn ChatCompletionRepository> =
        Arc::new(LoggingChatCompletionRepository::new(
            Arc::new(HttpChatCompletionRepository::new(http_client_pool.clone())),
            environment.llm_api_log_store.clone(),
        ));
    let text_completion_repository: Arc<dyn TextCompletionRepository> =
        Arc::new(LoggingTextCompletionRepository::new(
            Arc::new(HttpTextCompletionRepository::new(http_client_pool.clone())),
            environment.llm_api_log_store.clone(),
        ));
    let horde_repository: Arc<dyn HordeRepository> = Arc::new(HttpHordeRepository::new(
        http_client_pool.clone(),
        crate::product::HORDE_CLIENT_AGENT,
    ));
    let provider_metadata_repository: Arc<dyn ProviderMetadataRepository> = Arc::new(
        HttpProviderMetadataRepository::new(http_client_pool.clone()),
    );
    let searxng_search_repository: Arc<dyn SearxngSearchRepository> =
        Arc::new(HttpSearxngSearchRepository::new(http_client_pool.clone()));
    let cors_proxy_repository: Arc<dyn CorsProxyRepository> =
        Arc::new(HttpCorsProxyRepository::new(http_client_pool.clone()));

    let tokenizer_cache_dir = data_root.join("_cache").join("tokenizers");
    let tokenizer = MiktikTokenizerRepository::new(tokenizer_cache_dir, http_client_pool.clone());
    // Keep the chat and an auxiliary model warm without pinning every preset's engine.
    let tokenizer_repository = Arc::new(if is_ios {
        tokenizer.with_model_cache_limit(2)
    } else {
        tokenizer
    });

    let stable_diffusion_repository: Arc<dyn StableDiffusionRepository> =
        Arc::new(HttpStableDiffusionRepository::new(
            http_client_pool.clone(),
            default_user_dir.join("user").join("workflows"),
        ));

    let translate_repository: Arc<dyn TranslateRepository> =
        Arc::new(HttpTranslateRepository::new(http_client_pool.clone()));
    let tts_repository: Arc<dyn TtsRepository> =
        Arc::new(HttpTtsRepository::new(http_client_pool.clone()));

    let world_info_repository = Arc::new(FileWorldInfoRepository::new(
        data_directory.default_user().join("worlds"),
        page_generation,
        crate::platform::ipc::COMMIT_FRAME_BYTES,
    ));
    world_info_repository
        .cleanup_orphaned_commit_staging()
        .await;

    let update_repository: Arc<dyn UpdateRepository> =
        Arc::new(GitHubUpdateRepository::new(http_client_pool.clone()));

    let vector_root = default_user_dir.join("vectors");
    let vector_repository: Arc<dyn VectorRepository> = Arc::new(RedbVectorRepository::new(
        vector_root.join("tauritavern-v1.redb"),
    ));
    let remote_embedding_repository: Arc<dyn RemoteEmbeddingRepository> =
        Arc::new(HttpEmbeddingRepository::new(http_client_pool.clone()));
    let local_embedding_repository = Arc::new(CandleLocalEmbeddingRepository::new(
        data_root.join("_cache").join("embedding-models"),
        http_client_pool,
        environment.local_model_download_events.clone(),
        is_ios.then_some(std::num::NonZeroU32::MIN),
    ));

    #[cfg(target_os = "ios")]
    {
        use crate::platform::ios_memory::{self, MemoryEvent};

        let runtime = tokio::runtime::Handle::current();
        let tokenizers = Arc::downgrade(&tokenizer_repository);
        let characters = Arc::downgrade(&character_repository);
        let embeddings = Arc::downgrade(&local_embedding_repository);
        ios_memory::observe(move |event| {
            let tokenizers = tokenizers.upgrade();
            let characters = characters.upgrade();
            if let Some(embeddings) = embeddings.upgrade() {
                // A busy model must not delay reclamation of unrelated caches.
                runtime.spawn(embeddings.release_idle_model());
            }
            runtime.spawn_blocking(move || {
                if let Some(tokenizers) = tokenizers {
                    // Switching apps is common. Keep the last engine warm unless iOS warns.
                    tokenizers.trim_model_cache(match event {
                        MemoryEvent::Background => 1,
                        MemoryEvent::Warning => 0,
                    });
                }
                if let Some(characters) = characters {
                    characters.release_memory_cache();
                }
            });
        });
    }

    Ok(AppRepositories {
        character_repository,
        chat_repository,
        group_chat_repository,
        chat_commit_repository,
        chat_backup_runtime,
        user_repository,
        settings_repository,
        prompt_cache_repository,
        secret_repository,
        skill_repository,
        sprite_repository,
        content_repository,
        asset_repository,
        extension_repository,
        extension_store_repository,
        avatar_repository,
        group_repository,
        background_repository,
        image_metadata_repository,
        theme_repository,
        preset_repository,
        quick_reply_repository,
        agent_profile_repository,
        agent_profile_storage_health_repository,
        agent_run_repository,
        agent_session_repository,
        agent_invocation_repository,
        agent_workspace_lifecycle_repository,
        llm_connection_repository,
        user_endpoint_grant_repository,
        import_source_grant_repository,
        mcp_server_repository,
        workspace_repository,
        chat_completion_repository,
        text_completion_repository,
        horde_repository,
        provider_metadata_repository,
        searxng_search_repository,
        cors_proxy_repository,
        tokenizer_repository,
        stable_diffusion_repository,
        translate_repository,
        tts_repository,
        world_info_repository,
        update_repository,
        vector_repository,
        remote_embedding_repository,
        local_embedding_repository,
    })
}
