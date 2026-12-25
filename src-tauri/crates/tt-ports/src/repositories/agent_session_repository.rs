use async_trait::async_trait;

use tt_domain::errors::DomainError;
use tt_domain::models::agent::profile::AgentProfileDefinition;
use tt_domain::models::agent::session::{
    AgentSession, AgentSessionMessage, NewAgentSessionMessage,
};

/// The latest `limit` messages before `before_seq`, or before the end of the history.
#[derive(Debug, Clone)]
pub struct AgentSessionMessageReadQuery {
    pub before_seq: Option<u64>,
    /// Positive result limit. Public API bounds are applied by the application.
    pub limit: usize,
}

#[derive(Debug, Clone)]
pub struct AgentSessionForkSource {
    pub session_id: String,
    pub before_seq: Option<u64>,
}

#[async_trait]
pub trait AgentSessionRepository: Send + Sync {
    async fn load_session_profile(&self) -> Result<Option<AgentProfileDefinition>, DomainError>;

    async fn save_session_profile(
        &self,
        profile: &AgentProfileDefinition,
    ) -> Result<(), DomainError>;

    async fn create_session(
        &self,
        session: &AgentSession,
        source: Option<&AgentSessionForkSource>,
    ) -> Result<(), DomainError>;

    async fn load_session(&self, session_id: &str) -> Result<AgentSession, DomainError>;

    async fn list_sessions(&self) -> Result<Vec<AgentSession>, DomainError>;

    async fn rename_session(
        &self,
        session_id: &str,
        title: &str,
    ) -> Result<AgentSession, DomainError>;

    async fn delete_session(&self, session_id: &str) -> Result<(), DomainError>;

    /// With `before_seq`, the entry takes the place of the messages from there on; their Runs and results are deleted.
    async fn append_session_message(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        entry: NewAgentSessionMessage,
    ) -> Result<AgentSessionMessage, DomainError>;

    async fn read_session_messages(
        &self,
        session_id: &str,
        query: AgentSessionMessageReadQuery,
    ) -> Result<Vec<AgentSessionMessage>, DomainError>;

    async fn session_last_seq(&self, session_id: &str) -> Result<u64, DomainError>;
}
