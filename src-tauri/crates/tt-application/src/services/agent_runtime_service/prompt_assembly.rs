use serde_json::json;
use tokio::sync::oneshot;
use tt_ports::workspace_fs::WorkspaceWriteGuard;
use uuid::Uuid;

use super::prompt_snapshot::{AgentPromptRequest, admit_prompt_snapshot};
use super::session::session_user_message;
use super::session_context::{holds_context, session_context, session_history_groups};
use super::{
    AgentCancelReceiver, AgentRuntimeService, HostPromptAssemblyResult, PendingHostPromptAssembly,
};
use crate::dto::agent_dto::{
    AgentPreparePromptAssemblyDto, AgentPromptAssemblyBrokerRequestDto,
    AgentPromptAssemblyScopeDto, AgentReadPromptAssemblyRequestDto, AgentResolvePromptAssemblyDto,
    AgentSessionMacroMessagesDto,
};
use crate::errors::ApplicationError;
use crate::services::prompt_assembly_service::{
    FROZEN_RUN_INPUT_SNAPSHOT_KIND, FROZEN_RUN_INPUT_SNAPSHOT_SCHEMA_VERSION,
};
use tt_domain::models::agent::{
    AgentInvocation, AgentModelRole, AgentRunEventLevel, WorkspacePath,
};

impl AgentRuntimeService {
    pub async fn prepare_session_run(
        &self,
        dto: crate::dto::agent_dto::AgentPrepareSessionRunDto,
    ) -> Result<crate::dto::agent_dto::AgentPrepareSessionRunResultDto, ApplicationError> {
        use tt_domain::models::agent::AgentInvocationExitPolicy;

        self.session_repository
            .load_session(&dto.session_id)
            .await?;
        let user_message = session_user_message(&dto.input)?;
        let profile = self
            .profile_service
            .resolve_session_profile(dto.profile, self.tool_catalog())
            .await?;
        let roles = [AgentModelRole::User, AgentModelRole::Assistant];
        // Read before the history, so a message saved in between is refused at the start of the Run.
        let expected_history_seq = self
            .session_repository
            .session_last_seq(&dto.session_id)
            .await?;
        let history = self
            .read_session_tail(&dto.session_id, dto.input.before_seq(), |entries| {
                holds_context(entries)
                    && roles
                        .iter()
                        .all(|role| entries.iter().any(|entry| entry.message.role == *role))
            })
            .await?;
        let newest_first = || {
            user_message
                .iter()
                .chain(history.iter().rev().map(|entry| &entry.message))
        };
        let latest = |role| newest_first().find(|message| message.role == role).cloned();
        let macro_messages = AgentSessionMacroMessagesDto {
            message_count: history.last().map_or(0, |entry| entry.seq)
                + u64::from(user_message.is_some()),
            last_message: newest_first().next().cloned(),
            last_user_message: latest(AgentModelRole::User),
            last_assistant_message: latest(AgentModelRole::Assistant),
        };
        let mut groups = session_history_groups(&session_context(&history)?)?;
        if let Some(message) = user_message {
            groups.push(vec![message]);
        }
        let tools = self
            .prepare_invocation_tools(
                &profile,
                tt_domain::models::tool::AgentToolScope::Session,
                AgentInvocationExitPolicy::ReplyAllowed,
                "session_prepare",
                false,
            )
            .await?;
        let request = self
            .prompt_assembly_service
            .build_prompt_assembly_request(
                AgentPreparePromptAssemblyDto {
                    profile_id: None,
                    generation_type: "normal".into(),
                    frozen_run_input_snapshot: json!({
                        "schemaVersion": FROZEN_RUN_INPUT_SNAPSHOT_SCHEMA_VERSION,
                        "kind": FROZEN_RUN_INPUT_SNAPSHOT_KIND,
                        "contextKind": "session",
                        "generationType": "normal",
                        "promptInputs": {
                            "messages": [],
                            "sessionHistory": groups,
                            "messageExamples": [],
                            "worldInfoExamples": { "before": [], "after": [] },
                            "extensionPrompts": {},
                        },
                        "worldInfoActivation": {},
                        "macroContext": {},
                    }),
                    json_schema: None,
                },
                profile,
                &tools.model_tools,
                AgentInvocationExitPolicy::ReplyAllowed,
                Default::default(),
            )
            .await?;
        Ok(crate::dto::agent_dto::AgentPrepareSessionRunResultDto {
            expected_history_seq,
            macro_messages,
            request,
        })
    }

    pub async fn read_prompt_assembly_request(
        &self,
        dto: AgentReadPromptAssemblyRequestDto,
    ) -> Result<Option<AgentPromptAssemblyBrokerRequestDto>, ApplicationError> {
        let run_id = dto.run_id.trim();
        let assembly_id = dto.assembly_id.trim();
        if run_id.is_empty() || assembly_id.is_empty() {
            return Err(ApplicationError::ValidationError(
                "agent.prompt_assembly_request_read_invalid: runId and assemblyId are required"
                    .to_string(),
            ));
        }

        let assemblies = self.active_prompt_assemblies.read().await;
        let Some(pending) = assemblies.get(assembly_id) else {
            return Ok(None);
        };
        if pending.run_id != run_id {
            return Err(prompt_assembly_run_mismatch_error(assembly_id));
        }

        Ok(Some(pending.request.clone()))
    }

    pub async fn resolve_prompt_assembly(
        &self,
        dto: AgentResolvePromptAssemblyDto,
    ) -> Result<(), ApplicationError> {
        let run_id = dto.run_id.trim();
        let assembly_id = dto.assembly_id.trim();
        if run_id.is_empty() || assembly_id.is_empty() {
            return Err(ApplicationError::ValidationError(
                "agent.prompt_assembly_resolve_invalid: runId and assemblyId are required"
                    .to_string(),
            ));
        }

        {
            let assemblies = self.active_prompt_assemblies.read().await;
            let pending = assemblies
                .get(assembly_id)
                .ok_or_else(|| prompt_assembly_not_pending_error(assembly_id))?;
            if pending.run_id != run_id {
                return Err(prompt_assembly_run_mismatch_error(assembly_id));
            }
        }

        let result = match dto.error.map(|value| value.trim().to_string()) {
            Some(error) if !error.is_empty() => Err(error),
            _ => {
                let prompt_snapshot = dto.prompt_snapshot.ok_or_else(|| {
                    ApplicationError::ValidationError(
                        "agent.prompt_assembly_snapshot_required: promptSnapshot is required"
                            .to_string(),
                    )
                })?;
                Ok(HostPromptAssemblyResult {
                    prompt_snapshot,
                    frozen_run_input_snapshot: dto.frozen_run_input_snapshot,
                    generation_intent: dto.generation_intent,
                    assembly: dto.assembly,
                })
            }
        };

        let pending = {
            let mut assemblies = self.active_prompt_assemblies.write().await;
            let pending = assemblies
                .remove(assembly_id)
                .ok_or_else(|| prompt_assembly_not_pending_error(assembly_id))?;
            if pending.run_id != run_id {
                assemblies.insert(assembly_id.to_string(), pending);
                return Err(prompt_assembly_run_mismatch_error(assembly_id));
            }
            pending
        };

        pending.sender.send(result).map_err(|_| {
            ApplicationError::ValidationError(format!(
                "agent.prompt_assembly_resolve_failed: run `{run_id}` is no longer waiting for assembly `{assembly_id}`"
            ))
        })
    }

    pub(super) async fn request_host_prompt_assembly(
        &self,
        invocation: &AgentInvocation,
        task_id: Option<String>,
        mut request: AgentPromptAssemblyBrokerRequestDto,
        cancel: &mut AgentCancelReceiver,
    ) -> Result<AgentPromptRequest, ApplicationError> {
        let assembly_id = format!("prompt_assembly_{}", Uuid::new_v4().simple());
        let scope = AgentPromptAssemblyScopeDto {
            run_id: invocation.run_id.clone(),
            invocation_id: invocation.id.clone(),
            invocation_kind: invocation.kind,
            parent_invocation_id: invocation.parent_invocation_id.clone(),
            task_id,
            exit_policy: invocation.exit_policy,
        };
        request.assembly_id = Some(assembly_id.clone());
        request.scope = Some(scope.clone());
        let run_id = scope.run_id.as_str();
        let invocation_id = scope.invocation_id.as_str();
        let profile_id = request.profile_id.clone();
        let context_policy = request.agent_context_policy.clone();
        let request_metadata = request.metadata();
        let requested_event = json!({
            "assemblyId": assembly_id.as_str(),
            "invocationId": invocation_id,
            "profileId": profile_id.as_str(),
            "scope": &scope,
            "requestKind": request.kind.as_str(),
            "requestSchemaVersion": request.schema_version,
            "requestFingerprint": &request.fingerprint,
        });

        let (sender, receiver) = oneshot::channel();
        self.active_prompt_assemblies.write().await.insert(
            assembly_id.clone(),
            PendingHostPromptAssembly {
                run_id: run_id.to_string(),
                request,
                sender,
            },
        );

        if let Err(error) = self
            .event(
                run_id,
                AgentRunEventLevel::Info,
                "prompt_assembly_requested",
                requested_event,
            )
            .await
        {
            self.active_prompt_assemblies
                .write()
                .await
                .remove(&assembly_id);
            return Err(error);
        }

        let host_result = tokio::select! {
            result = receiver => {
                result.map_err(|_| ApplicationError::InternalError(format!(
                    "agent.prompt_assembly_channel_closed: host assembly `{assembly_id}` closed before resolution"
                )))?
            }
            changed = cancel.changed() => {
                let _ = changed;
                self.active_prompt_assemblies.write().await.remove(&assembly_id);
                self.ensure_not_cancelled(cancel)?;
                return Err(ApplicationError::Cancelled(
                    "Agent run cancelled while awaiting host prompt assembly".to_string(),
                ));
            }
        };

        match host_result {
            Ok(result) => {
                let mut prompt_snapshot = result.prompt_snapshot;
                let admitted = match admit_prompt_snapshot(&mut prompt_snapshot, &context_policy) {
                    Ok(request) => request,
                    Err(error) => {
                        self.event(
                            run_id,
                            AgentRunEventLevel::Error,
                            "prompt_assembly_failed",
                            json!({
                                "assemblyId": assembly_id.as_str(),
                                "invocationId": invocation_id,
                                "profileId": profile_id.as_str(),
                                "message": error.to_string(),
                            }),
                        )
                        .await?;
                        return Err(error);
                    }
                };
                let snapshot_path = WorkspacePath::parse(format!(
                    "input/invocations/{invocation_id}/prompt_snapshot.json"
                ))?;
                let assembly_path = WorkspacePath::parse(format!(
                    "input/invocations/{invocation_id}/prompt_assembly.json"
                ))?;
                self.workspace_files(run_id)
                    .await?
                    .write_text(
                        &snapshot_path,
                        &serde_json::to_string_pretty(&prompt_snapshot).map_err(|error| {
                            ApplicationError::InternalError(format!(
                                "agent.prompt_assembly_snapshot_serialize_failed: {error}"
                            ))
                        })?,
                        WorkspaceWriteGuard::Unchecked,
                    )
                    .await?;
                self.workspace_files(run_id)
                    .await?
                    .write_text(
                        &assembly_path,
                        &serde_json::to_string_pretty(&json!({
                            "assemblyId": assembly_id.as_str(),
                            "invocationId": invocation_id,
                            "profileId": profile_id.as_str(),
                            "scope": scope,
                            "requestMetadata": request_metadata,
                            "frozenRunInputSnapshot": result.frozen_run_input_snapshot,
                            "generationIntent": result.generation_intent,
                            "assembly": result.assembly,
                        }))
                        .map_err(|error| {
                            ApplicationError::InternalError(format!(
                                "agent.prompt_assembly_metadata_serialize_failed: {error}"
                            ))
                        })?,
                        WorkspaceWriteGuard::Unchecked,
                    )
                    .await?;
                self.event(
                    run_id,
                    AgentRunEventLevel::Info,
                    "prompt_assembly_completed",
                    json!({
                        "assemblyId": assembly_id.as_str(),
                        "invocationId": invocation_id,
                        "profileId": profile_id.as_str(),
                        "promptSnapshotPath": snapshot_path.as_str(),
                        "promptAssemblyPath": assembly_path.as_str(),
                    }),
                )
                .await?;
                Ok(admitted)
            }
            Err(message) => {
                self.event(
                    run_id,
                    AgentRunEventLevel::Error,
                    "prompt_assembly_failed",
                    json!({
                        "assemblyId": assembly_id.as_str(),
                        "invocationId": invocation_id,
                        "profileId": profile_id.as_str(),
                        "message": message,
                    }),
                )
                .await?;
                Err(ApplicationError::ValidationError(format!(
                    "agent.prompt_assembly_failed: {message}"
                )))
            }
        }
    }
}

fn prompt_assembly_not_pending_error(assembly_id: &str) -> ApplicationError {
    ApplicationError::ValidationError(format!(
        "agent.prompt_assembly_not_pending: assembly `{assembly_id}` is not awaiting host resolution"
    ))
}

fn prompt_assembly_run_mismatch_error(assembly_id: &str) -> ApplicationError {
    ApplicationError::ValidationError(format!(
        "agent.prompt_assembly_run_mismatch: assembly `{assembly_id}` belongs to another run"
    ))
}
