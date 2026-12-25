use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use tt_domain::models::agent::profile::{
    AgentContextPolicy, AgentPresetRef, AgentProfileDefinition, AgentProfileSummary,
    AgentReasoningEffort,
};
use tt_domain::models::agent::{
    AgentChatRef, AgentDelegationContinuation, AgentInvocationExitPolicy, AgentInvocationKind,
    AgentInvocationStatus, AgentRunEvent, AgentRunPresentation, AgentRunSkillScopeRefs,
    AgentRunStatus, AgentTaskStatus,
};
use tt_domain::models::mcp::McpToolPermission;
use tt_domain::models::tool::ToolId;
use tt_ports::repositories::agent_profile_storage_health_repository::{
    AgentProfileStorageIssue, AgentProfileStorageRepairAction,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPrepareSessionRunDto {
    pub session_id: String,
    pub input: AgentSessionRunInput,
    pub profile: AgentProfileDefinition,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AgentSessionRunInput {
    Message {
        text: String,
        #[serde(default)]
        before_seq: Option<u64>,
    },
    Compaction,
}

impl AgentSessionRunInput {
    pub fn before_seq(&self) -> Option<u64> {
        match self {
            Self::Message { before_seq, .. } => *before_seq,
            Self::Compaction => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPrepareSessionRunResultDto {
    pub expected_history_seq: u64,
    pub macro_messages: AgentSessionMacroMessagesDto,
    pub request: AgentPromptAssemblyBrokerRequestDto,
}

/// What the Session macros read from the whole history, the new user message included.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionMacroMessagesDto {
    pub message_count: u64,
    pub last_message: Option<tt_domain::models::agent::AgentModelMessage>,
    pub last_user_message: Option<tt_domain::models::agent::AgentModelMessage>,
    pub last_assistant_message: Option<tt_domain::models::agent::AgentModelMessage>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStartSessionRunDto {
    pub session_id: String,
    pub input: AgentSessionRunInput,
    pub profile: AgentProfileDefinition,
    pub expected_history_seq: u64,
    pub prompt_snapshot: Value,
    pub prompt_assembly_request: AgentPromptAssemblyBrokerRequestDto,
    pub generation_intent: serde_json::Map<String, Value>,
    #[serde(default)]
    pub stream: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionRunHandleDto {
    pub session_id: String,
    pub run_id: String,
    pub status: AgentRunStatus,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum AgentCancelRunResultDto {
    Chat(AgentRunHandleDto),
    Session(AgentSessionRunHandleDto),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionProfileResultDto {
    pub profile: Option<AgentProfileDefinition>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionResultDto {
    pub session: tt_domain::models::agent::session::AgentSession,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListSessionsResultDto {
    pub sessions: Vec<tt_domain::models::agent::session::AgentSession>,
    pub active_runs: Vec<AgentSessionRunHandleDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentForkSessionDto {
    pub session_id: String,
    #[serde(default)]
    pub before_seq: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRenameSessionDto {
    pub session_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDeleteSessionDto {
    pub session_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadSessionDto {
    pub session_id: String,
    pub before_seq: Option<u64>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadSessionResultDto {
    pub session: tt_domain::models::agent::session::AgentSession,
    pub messages: Vec<tt_domain::models::agent::session::AgentSessionMessage>,
    pub last_seq: u64,
    pub next_before_seq: Option<u64>,
    pub active_run: Option<AgentSessionRunHandleDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStartRunDto {
    pub chat_ref: AgentChatRef,
    #[serde(default, alias = "stableId")]
    pub stable_chat_id: String,
    #[serde(default = "default_generation_type")]
    pub generation_type: String,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub persist_base_state_id: Option<String>,
    #[serde(default)]
    pub prompt_snapshot: Option<Value>,
    #[serde(default)]
    pub frozen_run_input_snapshot: Option<Value>,
    #[serde(default)]
    pub generation_intent: Option<Value>,
    #[serde(default)]
    pub skill_scope_refs: AgentSkillScopeRefsDto,
    #[serde(default)]
    pub options: AgentStartRunOptionsDto,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentSkillScopeRefsDto {
    #[serde(default)]
    pub character_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileIdDto {
    pub profile_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResolveSystemPromptDto {
    #[serde(default)]
    pub profile_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResolveSystemPromptResultDto {
    pub agent_system_prompt: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPreparePromptAssemblyDto {
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default = "default_generation_type")]
    pub generation_type: String,
    pub frozen_run_input_snapshot: Value,
    #[serde(default)]
    pub json_schema: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBuildCurrentModelConnectionSnapshotDto {
    pub settings: Value,
    pub model: String,
    #[serde(default)]
    pub secret_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBuildCurrentModelConnectionSnapshotResultDto {
    pub current_model_connection: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentApplyCurrentModelConnectionSnapshotDto {
    pub settings: Value,
    pub current_model_connection: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentApplyCurrentModelConnectionSnapshotResultDto {
    pub settings: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPreparePromptAssemblyResultDto {
    pub mode: AgentPromptAssemblyModeDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<AgentPromptAssemblyBrokerRequestDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assembly: Option<AgentPromptAssemblyRequestMetadataDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentPromptAssemblyModeDto {
    CurrentPromptSnapshot,
    FrontendPromptAssembly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptAssemblyBrokerRequestDto {
    pub schema_version: u32,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assembly_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<AgentPromptAssemblyScopeDto>,
    pub profile_id: String,
    pub generation_type: String,
    pub frozen_run_input_snapshot: Value,
    pub settings: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    pub preset_ref: AgentPresetRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<AgentReasoningEffort>,
    pub agent_context_policy: AgentContextPolicy,
    pub agent_system_prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_task_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_agent_prompt_components: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub json_schema: Option<Value>,
    pub fingerprint: AgentPromptAssemblyFingerprintDto,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptAssemblyFingerprintDto {
    pub preset_sha256: String,
    pub frozen_run_input_snapshot_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_task_prompt_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptAssemblyScopeDto {
    pub run_id: String,
    pub invocation_id: String,
    pub invocation_kind: AgentInvocationKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_invocation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub exit_policy: AgentInvocationExitPolicy,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptAssemblyRequestMetadataDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assembly_id: Option<String>,
    pub schema_version: u32,
    pub engine: String,
    pub profile_id: String,
    pub preset_ref: AgentPresetRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<AgentPromptAssemblyScopeDto>,
    pub fingerprint: AgentPromptAssemblyFingerprintDto,
}

impl AgentPromptAssemblyBrokerRequestDto {
    pub fn metadata(&self) -> AgentPromptAssemblyRequestMetadataDto {
        AgentPromptAssemblyRequestMetadataDto {
            assembly_id: self.assembly_id.clone(),
            schema_version: self.schema_version,
            engine: "frontend-prompt-assembly-broker".into(),
            profile_id: self.profile_id.clone(),
            preset_ref: self.preset_ref.clone(),
            scope: self.scope.clone(),
            fingerprint: self.fingerprint.clone(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadPromptAssemblyRequestDto {
    pub run_id: String,
    pub assembly_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSaveProfileDto {
    #[serde(
        deserialize_with = "tt_domain::models::agent::profile::deserialize_profile_definition"
    )]
    pub profile: AgentProfileDefinition,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRetargetPresetRefsDto {
    pub from: AgentPresetRef,
    pub to: AgentPresetRef,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRetargetPresetRefsResultDto {
    pub updated: usize,
    pub profile_ids: Vec<String>,
    pub session_profile_updated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListProfilesResultDto {
    pub profiles: Vec<AgentProfileSummary>,
    #[serde(default)]
    pub issues: Vec<AgentProfileStorageIssue>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRepairProfileFileDto {
    pub profile_id: String,
    pub action: AgentProfileStorageRepairAction,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListToolsDto {
    pub context: Option<tt_domain::models::tool::AgentToolScope>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListToolsResultDto {
    pub tools: Vec<AgentToolCatalogItemDto>,
    #[serde(default)]
    pub diagnostics: Vec<AgentToolCatalogDiagnosticDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolCatalogItemDto {
    pub id: ToolId,
    pub native_name: String,
    pub title: String,
    pub description: String,
    pub input_schema: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Value>,
    pub annotations: Value,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registration_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<McpToolPermission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contexts: Option<Vec<tt_domain::models::tool::AgentToolScope>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolCatalogDiagnosticDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_id: Option<ToolId>,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLoadProfileResultDto {
    pub profile: Option<AgentProfileDefinition>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentStartRunOptionsDto {
    /// The Host API supplies the final chat presentation before checkpointing.
    #[serde(default)]
    pub host_presentation: bool,
    /// Explicit user choice; never inferred from an unavailable inherited version.
    #[serde(default)]
    pub start_with_empty_persist: bool,
    #[serde(default)]
    pub stream: Option<bool>,
    #[serde(default)]
    pub presentation: Option<AgentRunPresentation>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunHandleDto {
    pub run_id: String,
    pub workspace_id: String,
    pub stable_chat_id: String,
    pub generation_type: String,
    pub status: AgentRunStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_seq: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadRunCheckpointDto {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadRunCheckpointResultDto {
    pub run: AgentRunHandleDto,
    pub terminal_seq: u64,
    pub presentation: Option<Value>,
    pub next_step: String,
    pub blocked_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResumeRunDto {
    pub run_id: String,
    pub expected_terminal_seq: u64,
    pub chat_ref: AgentChatRef,
    pub stable_chat_id: String,
    #[serde(default)]
    pub host_presentation: bool,
    #[serde(default)]
    pub revision: Option<AgentOutputRevisionDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOutputRevisionDto {
    pub guidance: String,
    pub previous_output: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFinishRunPresentationDto {
    pub run_id: String,
    pub terminal_seq: u64,
    pub presentation: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOpenRunLiveProjectionDto {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "toolId", rename_all_fields = "camelCase")]
pub enum AgentRunLiveToolCallDto {
    #[serde(rename = "builtin:workspace.write_file")]
    WriteFile {
        invocation_id: String,
        invocation_exit_policy: AgentInvocationExitPolicy,
        tool_call_index: usize,
        path: String,
        content: String,
        content_words: usize,
    },
    #[serde(rename = "builtin:workspace.apply_patch")]
    ApplyPatch {
        invocation_id: String,
        invocation_exit_policy: AgentInvocationExitPolicy,
        tool_call_index: usize,
        path: String,
        old_string: String,
        old_string_words: usize,
        new_string: String,
        new_string_words: usize,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunLiveResponseDto {
    pub round: usize,
    pub attempt: usize,
    pub invocation_id: String,
    pub invocation_exit_policy: AgentInvocationExitPolicy,
    pub text: String,
    pub reasoning: String,
    pub tool_ids: Vec<ToolId>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AgentRunLiveFieldDto {
    Path,
    Content,
    OldString,
    NewString,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AgentRunLiveUpdateDto {
    ResponseReplace {
        response: AgentRunLiveResponseDto,
    },
    ResponseAppend {
        invocation_id: String,
        text: String,
        reasoning: String,
        /// Newly observed tool IDs, appended independently of text.
        tool_ids: Vec<ToolId>,
    },
    ResponseRemove {
        invocation_id: String,
    },
    Snapshot {
        calls: Vec<AgentRunLiveToolCallDto>,
        responses: Vec<AgentRunLiveResponseDto>,
    },
    Append {
        invocation_id: String,
        tool_call_index: usize,
        field: AgentRunLiveFieldDto,
        text: String,
        word_delta: usize,
    },
    Replace {
        call: AgentRunLiveToolCallDto,
    },
    Remove {
        invocation_id: String,
        tool_call_index: usize,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubmitGuidanceDto {
    pub run_id: String,
    pub text: String,
    #[serde(default)]
    pub client_guidance_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSubmitGuidanceResultDto {
    pub run_id: String,
    pub guidance_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_guidance_id: Option<String>,
    pub status: String,
    pub preview: String,
    pub chars: usize,
    pub words: usize,
    pub pending_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListRunsDto {
    #[serde(default)]
    pub chat_ref: Option<AgentChatRef>,
    #[serde(default, alias = "stableId")]
    pub stable_chat_id: Option<String>,
    #[serde(default)]
    pub statuses: Vec<AgentRunStatus>,
    #[serde(default)]
    pub before: Option<AgentListRunsCursorDto>,
    #[serde(default = "default_run_list_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListRunsCursorDto {
    pub created_at: DateTime<Utc>,
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunSummaryDto {
    pub run_id: String,
    pub workspace_id: String,
    pub stable_chat_id: String,
    pub chat_ref: AgentChatRef,
    pub generation_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "AgentRunSkillScopeRefs::is_empty")]
    pub skill_scope_refs: AgentRunSkillScopeRefs,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persist_base_state_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_message_count: Option<usize>,
    pub presentation: AgentRunPresentation,
    pub status: AgentRunStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub commit_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub committed_message: Option<AgentRunCommittedMessageDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunCommittedMessageDto {
    pub commit_id: String,
    pub message_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_index: Option<usize>,
    pub committed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentListRunsResultDto {
    pub runs: Vec<AgentRunSummaryDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<AgentListRunsCursorDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPlanRunPruneDto {
    #[serde(default)]
    pub retention: Option<AgentRunPruneRetentionDto>,
    #[serde(default = "default_run_prune_detail_limit")]
    pub detail_limit: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentApplyRunPruneDto {
    #[serde(default)]
    pub retention: Option<AgentRunPruneRetentionDto>,
    #[serde(default = "default_run_prune_detail_limit")]
    pub detail_limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunPruneRetentionDto {
    pub keep_recent_terminal_runs: u32,
    pub keep_full_recent_runs: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunPrunePlanDto {
    pub retention: AgentRunPruneRetentionDto,
    pub detail_limit: usize,
    pub terminal_run_count: usize,
    pub non_terminal_run_count: usize,
    pub blocked_run_count: usize,
    pub full_retained_run_count: usize,
    pub core_retained_run_count: usize,
    pub slim_candidate_count: usize,
    pub delete_candidate_count: usize,
    pub total_slim_file_count: usize,
    pub total_slim_byte_count: u64,
    pub total_delete_file_count: usize,
    pub total_delete_byte_count: u64,
    pub total_candidate_file_count: usize,
    pub total_candidate_byte_count: u64,
    pub candidate_details_truncated: bool,
    pub candidates: Vec<AgentRunPruneCandidateDto>,
    pub blocked_details_truncated: bool,
    pub blocked_runs: Vec<AgentRunPruneBlockedRunDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunPruneCandidateDto {
    pub run_id: String,
    pub workspace_id: String,
    pub stable_chat_id: String,
    pub chat_ref: AgentChatRef,
    pub status: AgentRunStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub action: AgentRunPruneActionDto,
    pub reason: AgentRunPruneReasonDto,
    pub file_count: usize,
    pub byte_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunPruneBlockedRunDto {
    pub run_id: String,
    pub workspace_id: String,
    pub stable_chat_id: String,
    pub chat_ref: AgentChatRef,
    pub status: AgentRunStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub action: AgentRunPruneActionDto,
    pub reason: AgentRunPruneReasonDto,
    pub block_reason: AgentRunPruneBlockReasonDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunPruneFailedRunDto {
    pub run_id: String,
    pub workspace_id: String,
    pub stable_chat_id: String,
    pub chat_ref: AgentChatRef,
    pub status: AgentRunStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub action: AgentRunPruneActionDto,
    pub reason: AgentRunPruneReasonDto,
    pub file_count: usize,
    pub byte_count: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunPruneApplyResultDto {
    pub retention: AgentRunPruneRetentionDto,
    pub detail_limit: usize,
    pub slimmed_run_count: usize,
    pub deleted_run_count: usize,
    pub failed_run_count: usize,
    pub removed_file_count: usize,
    pub removed_byte_count: u64,
    pub failed_details_truncated: bool,
    pub failed_runs: Vec<AgentRunPruneFailedRunDto>,
    pub after_plan: AgentRunPrunePlanDto,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentRunPruneActionDto {
    SlimHeavyArtifacts,
    DeleteRun,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentRunPruneReasonDto {
    OutsideFullRetentionWindow,
    OutsideHistoryRetentionWindow,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentRunPruneBlockReasonDto {
    ActiveRun,
    MissingTerminalEvent,
    InvalidJournal,
    InvalidStorage,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentActiveRunDto {
    pub run_id: String,
    pub after_seq: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCancelRunDto {
    pub run_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadEventsDto {
    pub run_id: String,
    #[serde(default)]
    pub after_seq: Option<u64>,
    #[serde(default)]
    pub before_seq: Option<u64>,
    #[serde(default = "default_event_limit")]
    pub limit: usize,
    #[serde(default)]
    pub invocation_id: Option<String>,
    #[serde(default)]
    pub include_timeline_projection: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadEventsResultDto {
    pub events: Vec<AgentRunEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_projection: Option<AgentRunTimelineProjectionDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunTimelineProjectionDto {
    pub foreground_invocation_ids: Vec<String>,
    pub invocations: Vec<AgentRunTimelineInvocationDto>,
    pub delegation_edges: Vec<AgentRunTimelineDelegationEdgeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunTimelineInvocationDto {
    pub invocation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_invocation_id: Option<String>,
    pub profile_id: String,
    pub kind: AgentInvocationKind,
    pub status: AgentInvocationStatus,
    pub exit_policy: AgentInvocationExitPolicy,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunTimelineDelegationEdgeDto {
    pub task_id: String,
    pub source_invocation_id: String,
    pub target_invocation_id: String,
    pub target_profile_id: String,
    pub workspace_key: String,
    pub continuation: AgentDelegationContinuation,
    pub status: AgentTaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadWorkspaceFileDto {
    #[serde(flatten)]
    pub owner: AgentWorkspaceOwner,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentWorkspaceOwner {
    RunId(String),
    SessionId(String),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadTaskDetailDto {
    pub run_id: String,
    pub task_id: String,
    #[serde(default)]
    pub include_result: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskBriefDto {
    pub objective: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(flatten)]
    pub details: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskResultDto {
    pub summary: String,
    pub summary_ref: Option<String>,
    pub output: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskDetailDto {
    pub run_id: String,
    pub task_id: String,
    pub parent_invocation_id: String,
    pub child_invocation_id: String,
    pub target_profile_id: String,
    pub workspace_key: String,
    pub continuation: AgentDelegationContinuation,
    pub status: AgentTaskStatus,
    pub task: AgentTaskBriefDto,
    pub result_ref: Option<String>,
    pub result: Option<AgentTaskResultDto>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReadModelTurnDto {
    pub run_id: String,
    #[serde(default)]
    pub invocation_id: Option<String>,
    pub round: usize,
    #[serde(default = "default_model_turn_text_limit")]
    pub max_chars: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkspaceFileDto {
    pub path: String,
    pub text: String,
    pub chars: usize,
    pub words: usize,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelTurnDisplayDto {
    pub run_id: String,
    pub round: usize,
    pub model_response_path: String,
    pub provider: AgentModelTurnProviderDto,
    pub assistant: AgentModelTurnTextDto,
    pub narration: Option<AgentModelTurnNarrationDto>,
    pub reasoning: Vec<AgentModelTurnReasoningDto>,
    pub tool_calls: Vec<AgentModelTurnToolCallDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelTurnProviderDto {
    pub source: Option<String>,
    pub format: Option<String>,
    pub model: Option<String>,
    pub response_id: Option<String>,
    pub usage: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelTurnTextDto {
    pub text: String,
    pub total_chars: usize,
    pub total_words: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelTurnReasoningDto {
    pub source: String,
    pub text: String,
    pub total_chars: usize,
    pub total_words: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelTurnNarrationDto {
    pub source: String,
    pub text: String,
    pub total_chars: usize,
    pub total_words: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelTurnToolCallDto {
    pub call_id: String,
    pub tool_id: ToolId,
    pub name: String,
    pub model_alias: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResolveChatCommitDto {
    pub run_id: String,
    pub commit_id: String,
    pub message_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResolvePersistentStateMetadataUpdateDto {
    pub run_id: String,
    pub update_id: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResolvePromptAssemblyDto {
    pub run_id: String,
    pub assembly_id: String,
    #[serde(default)]
    pub prompt_snapshot: Option<Value>,
    #[serde(default)]
    pub frozen_run_input_snapshot: Option<Value>,
    #[serde(default)]
    pub generation_intent: Option<Value>,
    #[serde(default)]
    pub assembly: Option<Value>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPruneChatPersistentStatesDto {
    pub chat_ref: AgentChatRef,
    #[serde(default, alias = "stableId")]
    pub stable_chat_id: String,
    pub candidate_state_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCopyChatPersistentStatesDto {
    pub source_chat_ref: AgentChatRef,
    pub source_stable_chat_id: String,
    pub target_chat_ref: AgentChatRef,
    pub target_stable_chat_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPruneChatPersistentStatesResultDto {
    pub workspace_id: String,
    pub removed_state_ids: Vec<String>,
}

fn default_generation_type() -> String {
    "normal".to_string()
}

fn default_event_limit() -> usize {
    100
}

fn default_run_list_limit() -> usize {
    50
}

fn default_run_prune_detail_limit() -> usize {
    200
}

fn default_model_turn_text_limit() -> usize {
    40_000
}
