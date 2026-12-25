use std::sync::Arc;

use chrono::Utc;
use serde_json::{Value, json};
use tokio::sync::watch;
use uuid::Uuid;

use super::prompt_snapshot::admit_prompt_snapshot;
use super::session_context::SessionInvocation;
use super::{ActiveRunHandle, AgentRuntimeService};
use crate::dto::agent_dto::{
    AgentDeleteSessionDto, AgentForkSessionDto, AgentListSessionsResultDto, AgentReadSessionDto,
    AgentReadSessionResultDto, AgentRenameSessionDto, AgentSaveProfileDto,
    AgentSessionProfileResultDto, AgentSessionResultDto, AgentSessionRunHandleDto,
    AgentSessionRunInput, AgentStartSessionRunDto,
};
use crate::errors::ApplicationError;
use crate::services::agent_workspace_lifecycle_service::AgentRunActivity;
use crate::services::prompt_assembly_service::{attach_frozen_run_input_snapshot, sha256_value};
use tt_domain::models::agent::session::{
    AgentSession, AgentSessionMessage, AgentSessionMessageOrigin, NewAgentSessionMessage,
    fork_title,
};
use tt_domain::models::agent::{
    AgentModelContentPart, AgentModelMessage, AgentModelRole, AgentRun, AgentRunEventLevel,
    AgentRunStatus, AgentRunTarget,
};
use tt_ports::repositories::agent_session_repository::{
    AgentSessionForkSource, AgentSessionMessageReadQuery,
};

impl AgentRuntimeService {
    pub async fn load_session_profile(
        &self,
    ) -> Result<AgentSessionProfileResultDto, ApplicationError> {
        Ok(AgentSessionProfileResultDto {
            profile: self.profile_service.load_session_profile().await?,
        })
    }

    pub async fn save_session_profile(
        &self,
        dto: AgentSaveProfileDto,
    ) -> Result<(), ApplicationError> {
        let previous = self.profile_service.load_session_profile().await?;
        self.validate_new_extension_tools(&dto.profile, previous.as_ref())?;
        self.profile_service
            .save_session_profile(dto.profile, self.tool_registry.catalog())
            .await
    }

    pub async fn create_session(&self) -> Result<AgentSessionResultDto, ApplicationError> {
        let _admission = self.run_lifecycle_lock.lock().await;
        let session = AgentSession {
            id: format!("session_{}", Uuid::new_v4().simple()),
            created_at: Utc::now(),
            title: None,
            last_used_at: None,
            forked_from: None,
        };
        self.session_repository
            .create_session(&session, None)
            .await?;
        Ok(AgentSessionResultDto { session })
    }

    pub async fn fork_session(
        &self,
        dto: AgentForkSessionDto,
    ) -> Result<AgentSessionResultDto, ApplicationError> {
        let _admission = self.run_lifecycle_lock.lock().await;
        let source = self
            .session_repository
            .load_session(&dto.session_id)
            .await?;
        let sessions = self.session_repository.list_sessions().await?;
        let titles = sessions
            .iter()
            .filter_map(|session| session.title.as_deref())
            .collect();
        let session = AgentSession {
            id: format!("session_{}", Uuid::new_v4().simple()),
            created_at: Utc::now(),
            title: source.title.map(|title| fork_title(&title, &titles)),
            last_used_at: None,
            forked_from: Some(source.forked_from.unwrap_or(source.id)),
        };
        self.session_repository
            .create_session(
                &session,
                Some(&AgentSessionForkSource {
                    session_id: dto.session_id,
                    before_seq: dto.before_seq,
                }),
            )
            .await?;
        Ok(AgentSessionResultDto { session })
    }

    pub async fn list_sessions(&self) -> Result<AgentListSessionsResultDto, ApplicationError> {
        // Creation and deletion hold this same lock, keeping partial directories out of lists.
        let _admission = self.run_lifecycle_lock.lock().await;
        let sessions = self.session_repository.list_sessions().await?;
        let active = self.active_run_ids().await?;
        let mut active_runs = Vec::with_capacity(active.len());
        for run_id in active {
            let run = self.run_repository.load_run(&run_id).await?;
            let Some(session_id) = run.target.session_id() else {
                continue;
            };
            active_runs.push(AgentSessionRunHandleDto {
                session_id: session_id.to_owned(),
                run_id,
                status: run.status,
                created_at: run.created_at,
            });
        }
        Ok(AgentListSessionsResultDto {
            sessions,
            active_runs,
        })
    }

    pub async fn rename_session(
        &self,
        dto: AgentRenameSessionDto,
    ) -> Result<AgentSessionResultDto, ApplicationError> {
        let title = dto.title.trim();
        if title.is_empty() || title.chars().count() > 120 {
            return Err(ApplicationError::ValidationError(
                "agent.session_title_invalid: title must contain between 1 and 120 characters"
                    .into(),
            ));
        }
        let session = self
            .session_repository
            .rename_session(&dto.session_id, title)
            .await?;
        Ok(AgentSessionResultDto { session })
    }

    pub async fn delete_session(&self, dto: AgentDeleteSessionDto) -> Result<(), ApplicationError> {
        let _admission = self.run_lifecycle_lock.lock().await;
        if self
            .active_runs
            .read()
            .await
            .values()
            .any(|handle| handle.target.session_id() == Some(dto.session_id.as_str()))
        {
            return Err(ApplicationError::ValidationError(
                "agent.session_busy: stop this Session's active run before deleting it".into(),
            ));
        }
        self.session_repository
            .delete_session(&dto.session_id)
            .await?;
        Ok(())
    }

    pub async fn read_session(
        &self,
        dto: AgentReadSessionDto,
    ) -> Result<AgentReadSessionResultDto, ApplicationError> {
        let limit = dto.limit.unwrap_or(50);
        if !(1..=200).contains(&limit) {
            return Err(ApplicationError::ValidationError(
                "agent.session_page_limit_invalid: limit must be between 1 and 200".into(),
            ));
        }
        let session = self
            .session_repository
            .load_session(&dto.session_id)
            .await?;
        let mut messages = self
            .session_repository
            .read_session_messages(
                &session.id,
                AgentSessionMessageReadQuery {
                    before_seq: dto.before_seq,
                    limit: limit + 1,
                },
            )
            .await?;
        let next_before_seq = if messages.len() > limit {
            messages.remove(0);
            messages.first().map(|message| message.seq)
        } else {
            None
        };
        let last_seq = self
            .session_repository
            .session_last_seq(&session.id)
            .await?;
        let active_id = self
            .active_runs
            .read()
            .await
            .iter()
            .find(|(_, handle)| handle.target.session_id() == Some(session.id.as_str()))
            .map(|(run_id, _)| run_id.clone());
        let active_run = if let Some(run_id) = active_id {
            let run = self.run_repository.load_run(&run_id).await?;
            Some(AgentSessionRunHandleDto {
                session_id: session.id.clone(),
                run_id,
                status: run.status,
                created_at: run.created_at,
            })
        } else {
            None
        };
        Ok(AgentReadSessionResultDto {
            session,
            messages,
            last_seq,
            next_before_seq,
            active_run,
        })
    }

    pub async fn start_session_run(
        self: &Arc<Self>,
        dto: AgentStartSessionRunDto,
    ) -> Result<AgentSessionRunHandleDto, ApplicationError> {
        let user_message = session_user_message(&dto.input)?;
        let profile = self
            .profile_service
            .resolve_session_profile(dto.profile, self.tool_registry.catalog())
            .await?;
        let effective_skills = self.resolve_session_skills(&profile).await?;
        let mut prompt_snapshot = dto.prompt_snapshot;
        let request = admit_prompt_snapshot(&mut prompt_snapshot, &profile.context)?;
        let mut assembly_request = dto.prompt_assembly_request;
        let prompt_snapshot = attach_frozen_run_input_snapshot(
            prompt_snapshot,
            Some(std::mem::take(
                &mut assembly_request.frozen_run_input_snapshot,
            )),
        )?;
        assembly_request.frozen_run_input_snapshot =
            prompt_snapshot["frozenRunInputSnapshot"].clone();
        assembly_request
            .fingerprint
            .frozen_run_input_snapshot_sha256 =
            sha256_value(&assembly_request.frozen_run_input_snapshot)?;
        let assembly_metadata = assembly_request.metadata();
        let session_invocation = SessionInvocation::new(
            assembly_request,
            &prompt_snapshot,
            matches!(dto.input, AgentSessionRunInput::Compaction),
        )?;
        let _admission = self.run_lifecycle_lock.lock().await;
        self.session_repository
            .load_session(&dto.session_id)
            .await?;
        if self
            .active_runs
            .read()
            .await
            .values()
            .any(|handle| handle.target.session_id() == Some(dto.session_id.as_str()))
        {
            return Err(ApplicationError::ValidationError(
                "agent.session_busy: this Session is already running".into(),
            ));
        }
        if self
            .session_repository
            .session_last_seq(&dto.session_id)
            .await?
            != dto.expected_history_seq
        {
            return Err(ApplicationError::ValidationError("agent.session_history_changed: prepare the prompt again using the current Session history".into()));
        }
        let now = Utc::now();
        let run = AgentRun {
            id: format!("run_{}", Uuid::new_v4().simple()),
            workspace_id: dto.session_id.clone(),
            target: AgentRunTarget::Session {
                session_id: dto.session_id.clone(),
            },
            profile_id: Some(profile.id.as_str().to_string()),
            status: AgentRunStatus::Created,
            created_at: now,
            updated_at: now,
        };
        self.run_repository.create_run(&run).await?;
        self.event(
            &run.id,
            AgentRunEventLevel::Info,
            "run_created",
            json!({
                "workspaceId": run.workspace_id,
                "target": run.target,
            }),
        )
        .await?;
        if let Some(message) = user_message {
            self.record_session_message(
                &dto.session_id,
                dto.input.before_seq(),
                NewAgentSessionMessage {
                    run_id: run.id.clone(),
                    message,
                    origin: None,
                    compaction: None,
                },
            )
            .await?;
        }
        let mut intent = dto.generation_intent;
        intent.insert("promptAssembly".into(), json!(assembly_metadata));
        self.event(
            &run.id,
            AgentRunEventLevel::Info,
            "generation_intent_recorded",
            Value::Object(intent),
        )
        .await?;
        let (cancel_sender, cancel_receiver) = watch::channel(false);
        let handle = Arc::new(ActiveRunHandle::new(
            self,
            &run,
            self.workspace_repository.open_filesystem(&run.id).await?,
            cancel_sender,
            dto.stream,
            false,
        ));
        self.active_runs
            .write()
            .await
            .insert(run.id.clone(), handle);
        let service = self.clone();
        let run_id = run.id.clone();
        tokio::spawn(async move {
            service
                .execute_agent_loop_run(
                    super::RootInvocationInput {
                        run_id,
                        prompt_snapshot,
                        request,
                        resolved_profile: profile,
                        effective_skills,
                        session: Some(session_invocation),
                    },
                    cancel_receiver,
                )
                .await;
        });
        Ok(AgentSessionRunHandleDto {
            session_id: dto.session_id,
            run_id: run.id,
            status: run.status,
            created_at: run.created_at,
        })
    }

    pub(super) async fn append_session_history(
        &self,
        run_id: &str,
        invocation_id: &str,
        round: usize,
        message: &AgentModelMessage,
    ) -> Result<(), ApplicationError> {
        let active = self.active_run_handle(run_id).await?;
        let Some(session_id) = active.target.session_id() else {
            return Ok(());
        };
        self.record_session_message(
            session_id,
            None,
            NewAgentSessionMessage {
                run_id: run_id.to_owned(),
                message: message.clone(),
                origin: Some(AgentSessionMessageOrigin {
                    invocation_id: invocation_id.to_string(),
                    round,
                }),
                compaction: None,
            },
        )
        .await?;
        Ok(())
    }

    pub(super) async fn record_session_message(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        entry: NewAgentSessionMessage,
    ) -> Result<AgentSessionMessage, ApplicationError> {
        let entry = self
            .session_repository
            .append_session_message(session_id, before_seq, entry)
            .await?;
        self.event(
            &entry.run_id,
            AgentRunEventLevel::Info,
            "session_message_appended",
            json!({
                "sessionId": session_id,
                "seq": entry.seq,
            }),
        )
        .await?;
        Ok(entry)
    }

    /// Reads the history back until `enough` holds for the messages read, or the history begins.
    pub(super) async fn read_session_tail(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        enough: impl Fn(&[AgentSessionMessage]) -> bool,
    ) -> Result<Vec<AgentSessionMessage>, ApplicationError> {
        let mut entries: Vec<AgentSessionMessage> = Vec::new();
        let mut limit = 64;
        loop {
            let mut page = self
                .session_repository
                .read_session_messages(
                    session_id,
                    AgentSessionMessageReadQuery {
                        before_seq: entries.first().map(|entry| entry.seq).or(before_seq),
                        limit,
                    },
                )
                .await?;
            page.append(&mut entries);
            entries = page;
            if entries.first().is_none_or(|entry| entry.seq == 1) || enough(&entries) {
                return Ok(entries);
            }
            limit *= 2;
        }
    }

    pub(super) async fn resolve_session_skills(
        &self,
        profile: &tt_domain::models::agent::profile::ResolvedAgentProfile,
    ) -> Result<Vec<tt_domain::models::skill::SkillIndexEntry>, ApplicationError> {
        if profile.skills.visible.is_empty() {
            return Ok(Vec::new());
        }
        self.skill_service
            .resolve_effective_skills(
                &[
                    tt_domain::models::skill::SkillScope::Builtin,
                    tt_domain::models::skill::SkillScope::Profile {
                        profile_id: profile.id.as_str().to_string(),
                    },
                ],
                &profile.skills,
            )
            .await
    }
}

pub(super) fn session_user_message(
    input: &AgentSessionRunInput,
) -> Result<Option<AgentModelMessage>, ApplicationError> {
    match input {
        AgentSessionRunInput::Message { text, .. } if text.trim().is_empty() => {
            Err(ApplicationError::ValidationError(
                "agent.session_text_required: text cannot be empty".into(),
            ))
        }
        AgentSessionRunInput::Message { text, .. } => Ok(Some(AgentModelMessage {
            role: AgentModelRole::User,
            parts: vec![AgentModelContentPart::Text { text: text.clone() }],
            provider_metadata: Value::Null,
        })),
        AgentSessionRunInput::Compaction => Ok(None),
    }
}
