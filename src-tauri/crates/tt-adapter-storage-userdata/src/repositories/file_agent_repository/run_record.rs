use std::path::Path;

use serde_json::Value;

use super::FileAgentRepository;
use tt_contracts::agent_run_record::canonicalize_agent_run_record;
use tt_domain::errors::DomainError;
use tt_domain::models::agent::AgentRun;

impl FileAgentRepository {
    pub(super) async fn read_run_record(&self, path: &Path) -> Result<AgentRun, DomainError> {
        parse_run_record(path, self.records.read(path).await?)
    }
}

pub(super) fn parse_run_record(path: &Path, mut record: Value) -> Result<AgentRun, DomainError> {
    canonicalize_agent_run_record(&mut record).map_err(|error| {
        DomainError::InvalidData(format!(
            "Invalid agent run record in {}: {error}",
            path.display()
        ))
    })?;
    serde_json::from_value(record).map_err(|error| {
        DomainError::InvalidData(format!(
            "Invalid agent run record in {}: {}",
            path.display(),
            error
        ))
    })
}
