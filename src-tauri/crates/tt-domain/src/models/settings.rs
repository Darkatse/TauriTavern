pub mod repair;
pub mod revision;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::errors::DomainError;
use crate::models::request_proxy::{BypassRule, RequestProxy};
use crate::models::update::UpdateChannel;

fn default_perf_profile() -> String {
    "auto".to_string()
}

fn default_panel_runtime_profile() -> String {
    "off".to_string()
}

fn default_embedded_runtime_profile() -> String {
    "auto".to_string()
}

fn default_llm_api_keep() -> u32 {
    5
}

fn default_avatar_persona_original_images_enabled() -> bool {
    false
}

fn default_codemirror_editor_enabled() -> bool {
    true
}

fn default_model_settings() -> ModelSettings {
    ModelSettings::default()
}

pub const MIN_LLM_API_KEEP: u32 = 1;
pub const DEFAULT_AGENT_RETENTION_KEEP_RECENT_TERMINAL_RUNS: u32 = 100;
pub const DEFAULT_AGENT_RETENTION_KEEP_FULL_RECENT_RUNS: u32 = 20;
pub const MAX_AGENT_RETENTION_KEEP_RUNS: u32 = 10_000;
pub const DEFAULT_CHAT_BACKUP_MAX_FILES_PER_PREFIX: i64 = 20;
pub const DEFAULT_CHAT_BACKUP_MAX_TOTAL_FILES: i64 = 500;
pub const DEFAULT_CHAT_BACKUP_MAX_TOTAL_BYTES: i64 = 1024 * 1024 * 1024;

fn default_agent_retention_keep_recent_terminal_runs() -> u32 {
    DEFAULT_AGENT_RETENTION_KEEP_RECENT_TERMINAL_RUNS
}

fn default_agent_retention_keep_full_recent_runs() -> u32 {
    DEFAULT_AGENT_RETENTION_KEEP_FULL_RECENT_RUNS
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
pub enum PromptCacheTtl {
    #[serde(rename = "off")]
    #[default]
    Off,
    #[serde(rename = "5m")]
    FiveMinutes,
    #[serde(rename = "1h")]
    OneHour,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaudeModelSettings {
    #[serde(default)]
    pub prompt_cache_ttl: PromptCacheTtl,
}

impl Default for ClaudeModelSettings {
    fn default() -> Self {
        Self {
            prompt_cache_ttl: PromptCacheTtl::Off,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ModelSettings {
    #[serde(default)]
    pub claude: ClaudeModelSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DynamicThemeSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub day_theme: String,
    #[serde(default)]
    pub night_theme: String,
    #[serde(default)]
    pub wallpaper_enabled: bool,
    #[serde(default)]
    pub day_wallpaper: String,
    #[serde(default)]
    pub night_wallpaper: String,
}

fn default_close_to_tray_on_close() -> bool {
    true
}

fn default_generation_notifications_enabled() -> bool {
    true
}

fn default_update_popup_enabled() -> bool {
    true
}

fn default_request_proxy_bypass() -> Vec<String> {
    vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
        "10.0.0.0/8".to_string(),
        "172.16.0.0/12".to_string(),
        "192.168.0.0/16".to_string(),
        "169.254.0.0/16".to_string(),
        ".local".to_string(),
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RequestProxySettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_request_proxy_bypass")]
    pub bypass: Vec<String>,
}

impl Default for RequestProxySettings {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            bypass: default_request_proxy_bypass(),
        }
    }
}

impl RequestProxySettings {
    pub fn proxy(&self) -> Result<Option<RequestProxy>, DomainError> {
        if !self.enabled {
            return Ok(None);
        }
        Ok(Some(RequestProxy {
            server: self.server()?,
            bypass: self
                .bypass_entries()
                .map(str::parse)
                .collect::<Result<_, _>>()?,
        }))
    }

    pub fn take_invalid_bypass(&mut self) -> Vec<String> {
        let (valid, invalid) = self
            .bypass_entries()
            .map(str::to_owned)
            .partition(|entry| entry.parse::<BypassRule>().is_ok());
        self.bypass = valid;
        invalid
    }

    fn bypass_entries(&self) -> impl Iterator<Item = &str> {
        self.bypass
            .iter()
            .flat_map(|line| line.split(','))
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
    }

    /// A URL without a scheme, including `host:port`, names an HTTP proxy.
    fn server(&self) -> Result<Url, DomainError> {
        let url = self.url.trim();
        if url.is_empty() {
            return Err(DomainError::InvalidData(
                "Request proxy URL is required".to_string(),
            ));
        }

        let proxy_url = Url::parse(url)
            .ok()
            .filter(Url::has_host)
            .map_or_else(|| Url::parse(&format!("http://{url}")), Ok)
            .map_err(|error| {
                DomainError::InvalidData(format!("Invalid request proxy URL: {error}"))
            })?;
        if !matches!(
            proxy_url.scheme(),
            "http" | "https" | "socks4" | "socks4a" | "socks5" | "socks5h"
        ) {
            return Err(DomainError::InvalidData(
                "Request proxy URL must use http, https, socks4, socks4a, socks5, or socks5h"
                    .to_string(),
            ));
        }
        if !matches!(proxy_url.path(), "" | "/")
            || proxy_url.query().is_some()
            || proxy_url.fragment().is_some()
        {
            return Err(DomainError::InvalidData(
                "Request proxy URL must not include a path, query, or fragment".to_string(),
            ));
        }
        Ok(proxy_url)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevLoggingSettings {
    #[serde(default)]
    pub frontend_console_capture: bool,
    #[serde(default = "default_llm_api_keep")]
    pub llm_api_keep: u32,
}

impl Default for DevLoggingSettings {
    fn default() -> Self {
        Self {
            frontend_console_capture: false,
            llm_api_keep: default_llm_api_keep(),
        }
    }
}

impl DevLoggingSettings {
    pub fn effective_llm_api_keep(&self) -> u32 {
        self.llm_api_keep.max(MIN_LLM_API_KEEP)
    }

    pub fn is_valid_llm_api_keep(value: u32) -> bool {
        value >= MIN_LLM_API_KEEP
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AgentSettings {
    #[serde(default)]
    pub retention: AgentRunRetentionSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentRunRetentionSettings {
    #[serde(default)]
    pub auto_prune_enabled: bool,
    #[serde(default = "default_agent_retention_keep_recent_terminal_runs")]
    pub keep_recent_terminal_runs: u32,
    #[serde(default = "default_agent_retention_keep_full_recent_runs")]
    pub keep_full_recent_runs: u32,
}

impl Default for AgentRunRetentionSettings {
    fn default() -> Self {
        Self {
            auto_prune_enabled: false,
            keep_recent_terminal_runs: DEFAULT_AGENT_RETENTION_KEEP_RECENT_TERMINAL_RUNS,
            keep_full_recent_runs: DEFAULT_AGENT_RETENTION_KEEP_FULL_RECENT_RUNS,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentRunRetentionSettingsValidationError {
    KeepRecentTerminalRunsOutOfRange,
    KeepFullRecentRunsOutOfRange,
}

impl AgentRunRetentionSettingsValidationError {
    pub fn message(self) -> String {
        match self {
            Self::KeepRecentTerminalRunsOutOfRange => format!(
                "agent.retention_keep_recent_terminal_runs_invalid: keep_recent_terminal_runs must be between 0 and {MAX_AGENT_RETENTION_KEEP_RUNS}"
            ),
            Self::KeepFullRecentRunsOutOfRange => {
                "agent.retention_keep_full_recent_runs_invalid: keep_full_recent_runs must be between 0 and keep_recent_terminal_runs"
                    .to_string()
            }
        }
    }
}

impl AgentRunRetentionSettings {
    pub fn validate(&self) -> Result<(), AgentRunRetentionSettingsValidationError> {
        if !Self::is_valid_keep_runs(self.keep_recent_terminal_runs) {
            return Err(AgentRunRetentionSettingsValidationError::KeepRecentTerminalRunsOutOfRange);
        }

        if !Self::is_valid_full_retention(
            self.keep_full_recent_runs,
            self.keep_recent_terminal_runs,
        ) {
            return Err(AgentRunRetentionSettingsValidationError::KeepFullRecentRunsOutOfRange);
        }

        Ok(())
    }

    pub fn is_valid_keep_runs(value: u32) -> bool {
        value <= MAX_AGENT_RETENTION_KEEP_RUNS
    }

    pub fn is_valid_full_retention(
        keep_full_recent_runs: u32,
        keep_recent_terminal_runs: u32,
    ) -> bool {
        keep_full_recent_runs <= keep_recent_terminal_runs
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatBackupSettings {
    #[serde(default = "default_chat_backup_automatic_enabled")]
    pub automatic_enabled: bool,
    #[serde(default)]
    pub zstd_compression_enabled: bool,
    #[serde(default = "default_chat_backup_max_files_per_prefix")]
    pub max_files_per_prefix: i64,
    #[serde(default = "default_chat_backup_max_total_files")]
    pub max_total_files: i64,
    #[serde(default = "default_chat_backup_max_total_bytes")]
    pub max_total_bytes: i64,
}

impl Default for ChatBackupSettings {
    fn default() -> Self {
        Self {
            automatic_enabled: default_chat_backup_automatic_enabled(),
            zstd_compression_enabled: false,
            max_files_per_prefix: default_chat_backup_max_files_per_prefix(),
            max_total_files: default_chat_backup_max_total_files(),
            max_total_bytes: default_chat_backup_max_total_bytes(),
        }
    }
}

impl ChatBackupSettings {
    pub fn validate(&self) -> Result<(), ChatBackupSettingsValidationError> {
        for (field, value) in [
            ("max_files_per_prefix", self.max_files_per_prefix),
            ("max_total_files", self.max_total_files),
            ("max_total_bytes", self.max_total_bytes),
        ] {
            if value < -1 {
                return Err(ChatBackupSettingsValidationError { field });
            }
        }

        Ok(())
    }

    pub fn history_disabled(&self) -> bool {
        self.max_files_per_prefix == 0 || self.max_total_files == 0 || self.max_total_bytes == 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatBackupSettingsValidationError {
    field: &'static str,
}

impl ChatBackupSettingsValidationError {
    pub fn message(self) -> String {
        format!(
            "chat_backups.{}_invalid: {} must be -1, 0, or a positive integer",
            self.field, self.field
        )
    }
}

fn default_chat_backup_automatic_enabled() -> bool {
    true
}

fn default_chat_backup_max_files_per_prefix() -> i64 {
    DEFAULT_CHAT_BACKUP_MAX_FILES_PER_PREFIX
}

fn default_chat_backup_max_total_files() -> i64 {
    DEFAULT_CHAT_BACKUP_MAX_TOTAL_FILES
}

fn default_chat_backup_max_total_bytes() -> i64 {
    DEFAULT_CHAT_BACKUP_MAX_TOTAL_BYTES
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TauriTavernSettings {
    #[serde(default)]
    pub updates: AppUpdateSettings,
    #[serde(default = "default_perf_profile")]
    pub perf_profile: String,
    #[serde(default = "default_panel_runtime_profile")]
    pub panel_runtime_profile: String,
    #[serde(default = "default_embedded_runtime_profile")]
    pub embedded_runtime_profile: String,
    #[serde(default)]
    pub chat_virtualization_enabled: bool,
    #[serde(default)]
    pub cold_swipes_enabled: bool,
    #[serde(default = "default_codemirror_editor_enabled")]
    pub codemirror_editor_enabled: bool,
    #[serde(default)]
    pub chat_backups: ChatBackupSettings,
    #[serde(default = "default_close_to_tray_on_close")]
    pub close_to_tray_on_close: bool,
    #[serde(default = "default_generation_notifications_enabled")]
    pub generation_notifications_enabled: bool,
    #[serde(default)]
    pub request_proxy: RequestProxySettings,
    #[serde(default)]
    pub allow_keys_exposure: bool,
    /// When enabled, `/thumbnail?type=avatar|persona` serves original images instead of
    /// cached/generated thumbnails. Background thumbnails are intentionally unaffected.
    #[serde(default = "default_avatar_persona_original_images_enabled")]
    pub avatar_persona_original_images_enabled: bool,
    #[serde(default)]
    pub dev: DevLoggingSettings,
    #[serde(default)]
    pub dynamic_theme: DynamicThemeSettings,
    #[serde(default = "default_model_settings")]
    pub models: ModelSettings,
    #[serde(default)]
    pub agent: AgentSettings,
    /// iOS-only distribution policy (profile + capability overrides).
    ///
    /// NOTE: This field is intentionally stored as raw JSON to ensure:
    /// - desktop builds can load settings exported from iOS even if the policy schema changes
    /// - iOS builds can validate the schema strictly at runtime (fail-fast) without forcing
    ///   non-iOS platforms to parse/apply it.
    #[serde(default)]
    pub ios_policy: Option<Value>,
}

impl Default for TauriTavernSettings {
    fn default() -> Self {
        Self {
            updates: AppUpdateSettings::default(),
            perf_profile: default_perf_profile(),
            panel_runtime_profile: default_panel_runtime_profile(),
            embedded_runtime_profile: default_embedded_runtime_profile(),
            chat_virtualization_enabled: false,
            cold_swipes_enabled: false,
            codemirror_editor_enabled: default_codemirror_editor_enabled(),
            chat_backups: ChatBackupSettings::default(),
            close_to_tray_on_close: default_close_to_tray_on_close(),
            generation_notifications_enabled: default_generation_notifications_enabled(),
            request_proxy: RequestProxySettings::default(),
            allow_keys_exposure: false,
            avatar_persona_original_images_enabled: default_avatar_persona_original_images_enabled(
            ),
            dev: DevLoggingSettings::default(),
            dynamic_theme: DynamicThemeSettings::default(),
            models: default_model_settings(),
            agent: AgentSettings::default(),
            ios_policy: None,
        }
    }
}

impl TauriTavernSettings {
    /// Deserializes settings while keeping backward compatibility with older
    /// `tauritavern-settings.json` schemas.
    pub fn from_json_value_with_compat(mut value: Value) -> Result<Self, serde_json::Error> {
        if let Value::Object(map) = &mut value {
            // Migration: `avatar_persona_thumbnails_enabled` (legacy, default true) ->
            // `avatar_persona_original_images_enabled` (current, default false).
            //
            // The meaning is inverted: originals_enabled = !thumbnails_enabled.
            if !map.contains_key("avatar_persona_original_images_enabled") {
                let legacy_value = map.get("avatar_persona_thumbnails_enabled").cloned();
                if let Some(legacy_value) = legacy_value {
                    let thumbnails_enabled: bool = serde_json::from_value(legacy_value)?;
                    map.insert(
                        "avatar_persona_original_images_enabled".to_string(),
                        Value::Bool(!thumbnails_enabled),
                    );
                }
            }
        }

        serde_json::from_value(value)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<UpdateChannel>,
    #[serde(default = "default_update_popup_enabled")]
    pub popup_enabled: bool,
    /// Always written: older builds cannot load settings without it.
    #[serde(default)]
    pub startup_popup: StartupUpdatePopupSettings,
}

impl Default for AppUpdateSettings {
    fn default() -> Self {
        Self {
            channel: None,
            popup_enabled: default_update_popup_enabled(),
            startup_popup: StartupUpdatePopupSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StartupUpdatePopupSettings {
    pub dismissed_release_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingsSnapshot {
    pub date: i64,
    pub name: String,
    pub size: u64,
}

#[cfg(test)]
mod tests {
    use super::{
        AgentRunRetentionSettings, DEFAULT_AGENT_RETENTION_KEEP_FULL_RECENT_RUNS,
        DEFAULT_AGENT_RETENTION_KEEP_RECENT_TERMINAL_RUNS,
        DEFAULT_CHAT_BACKUP_MAX_FILES_PER_PREFIX, DEFAULT_CHAT_BACKUP_MAX_TOTAL_BYTES,
        MAX_AGENT_RETENTION_KEEP_RUNS, TauriTavernSettings,
    };

    #[test]
    fn avatar_persona_original_images_enabled_migrates_legacy_thumbnail_setting() {
        let settings = TauriTavernSettings::from_json_value_with_compat(
            serde_json::json!({"avatar_persona_thumbnails_enabled":false}),
        )
        .expect("parse settings");

        assert!(settings.avatar_persona_original_images_enabled);
    }

    #[test]
    fn new_settings_default_when_loading_older_settings() {
        let settings = TauriTavernSettings::from_json_value_with_compat(
            serde_json::json!({"updates":{"startup_popup":{"dismissed_release_token":null}}}),
        )
        .expect("parse settings");

        assert!(settings.updates.popup_enabled);
        assert!(settings.codemirror_editor_enabled);
        assert!(!settings.agent.retention.auto_prune_enabled);
        assert_eq!(
            settings.agent.retention.keep_recent_terminal_runs,
            DEFAULT_AGENT_RETENTION_KEEP_RECENT_TERMINAL_RUNS
        );
        assert_eq!(
            settings.agent.retention.keep_full_recent_runs,
            DEFAULT_AGENT_RETENTION_KEEP_FULL_RECENT_RUNS
        );
    }

    #[test]
    fn chat_backup_settings_default_missing_nested_fields() {
        let settings = TauriTavernSettings::from_json_value_with_compat(serde_json::json!({
            "chat_backups":{"max_total_files":12}
        }))
        .expect("parse settings");

        assert!(settings.chat_backups.automatic_enabled);
        assert!(!settings.chat_backups.zstd_compression_enabled);
        assert_eq!(
            settings.chat_backups.max_files_per_prefix,
            DEFAULT_CHAT_BACKUP_MAX_FILES_PER_PREFIX
        );
        assert_eq!(settings.chat_backups.max_total_files, 12);
        assert_eq!(
            settings.chat_backups.max_total_bytes,
            DEFAULT_CHAT_BACKUP_MAX_TOTAL_BYTES
        );
    }

    #[test]
    fn chat_backup_settings_accept_documented_sentinels_and_reject_lower_values() {
        let mut settings = TauriTavernSettings::default().chat_backups;

        settings.max_files_per_prefix = -1;
        settings.max_total_files = 0;
        settings.max_total_bytes = 1;
        settings
            .validate()
            .expect("accept -1, 0, and positive limits");
        assert!(settings.history_disabled());

        settings.max_total_files = -2;
        let error = settings.validate().expect_err("reject values below -1");
        assert!(error.message().contains("max_total_files"));
    }

    #[test]
    fn agent_retention_validation_caps_run_counts_and_requires_full_subset() {
        assert!(AgentRunRetentionSettings::is_valid_keep_runs(0));
        assert!(AgentRunRetentionSettings::is_valid_keep_runs(
            MAX_AGENT_RETENTION_KEEP_RUNS
        ));
        assert!(!AgentRunRetentionSettings::is_valid_keep_runs(
            MAX_AGENT_RETENTION_KEEP_RUNS + 1
        ));

        assert!(AgentRunRetentionSettings::is_valid_full_retention(20, 100));
        assert!(AgentRunRetentionSettings::is_valid_full_retention(0, 0));
        assert!(!AgentRunRetentionSettings::is_valid_full_retention(21, 20));
    }
}
