use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, RwLock},
};

use tokio::sync::Mutex;
use url::Url;

use crate::{
    dto::mcp_dto::{
        ListMcpServersResultDto, McpHeaderValuesDto, McpServerDto, McpStorageIssueDto,
        UpdateMcpServerResultDto,
    },
    errors::ApplicationError,
};
use tt_domain::models::mcp::{
    McpEndpoint, McpProtocolVersionPreference, McpRegistrationId, McpServerRegistration,
    McpServerState, McpToolPermission,
};
use tt_domain::models::tool::{ToolDescriptionOverride, ToolId};
use tt_ports::{mcp::McpGateway, repositories::mcp_server_repository::McpServerRepository};

mod call;
mod catalog;
mod legacy;
mod model_tools;
mod permitted_call;
mod test_call;

#[cfg(test)]
mod tests;

use call::CallRegistry;
use catalog::CatalogSnapshot;

pub(super) const MAX_ARGUMENTS_JSON_BYTES: usize = 256 * 1024;

pub struct McpService {
    repository: Arc<dyn McpServerRepository>,
    gateway: Arc<dyn McpGateway>,
    mutation_lock: Mutex<()>,
    catalog_snapshots: RwLock<HashMap<McpRegistrationId, Arc<CatalogSnapshot>>>,
    calls: CallRegistry,
    allow_keys_exposure: bool,
}

impl McpService {
    pub fn new(
        repository: Arc<dyn McpServerRepository>,
        gateway: Arc<dyn McpGateway>,
        allow_keys_exposure: bool,
    ) -> Self {
        Self {
            repository,
            gateway,
            mutation_lock: Mutex::new(()),
            catalog_snapshots: RwLock::new(HashMap::new()),
            calls: CallRegistry::default(),
            allow_keys_exposure,
        }
    }

    pub async fn list_servers(&self) -> Result<ListMcpServersResultDto, ApplicationError> {
        let scan = self.repository.scan().await?;
        Ok(ListMcpServersResultDto {
            servers: scan
                .registrations
                .iter()
                .map(|registration| self.server_dto(registration))
                .collect(),
            storage_issues: scan
                .issues
                .into_iter()
                .map(|issue| McpStorageIssueDto {
                    file_name: issue.file_name,
                    message: issue.message,
                })
                .collect(),
        })
    }

    pub async fn create_server(
        &self,
        display_name: String,
        endpoint: String,
        headers: BTreeMap<String, String>,
        protocol_version: McpProtocolVersionPreference,
    ) -> Result<McpServerDto, ApplicationError> {
        let endpoint = McpEndpoint::parse(endpoint)?;
        let registration =
            McpServerRegistration::new_paused(display_name, endpoint, headers, protocol_version)?;
        let _guard = self.mutation_lock.lock().await;
        self.repository.save(&registration).await?;
        Ok(self.server_dto(&registration))
    }

    pub async fn update_server(
        &self,
        registration_id: &str,
        display_name: String,
        endpoint: String,
        headers: McpHeaderValuesDto,
        protocol_version: McpProtocolVersionPreference,
    ) -> Result<UpdateMcpServerResultDto, ApplicationError> {
        let id = McpRegistrationId::parse(registration_id)?;
        let endpoint = McpEndpoint::parse(endpoint)?;
        let _guard = self.mutation_lock.lock().await;
        let mut registration = self.require_registration(&id).await?;
        let connection_changed =
            registration.update(display_name, endpoint, headers, protocol_version)?;
        if connection_changed {
            self.repository.remove_catalog_snapshot(&id).await?;
            self.catalog_snapshots
                .write()
                .expect("MCP catalog snapshot lock poisoned")
                .remove(&id);
        }
        self.repository.save(&registration).await?;
        Ok(UpdateMcpServerResultDto {
            server: self.server_dto(&registration),
            connection_changed,
        })
    }

    pub async fn set_server_state(
        &self,
        registration_id: &str,
        state: McpServerState,
    ) -> Result<McpServerDto, ApplicationError> {
        let id = McpRegistrationId::parse(registration_id)?;
        let _guard = self.mutation_lock.lock().await;
        let mut registration = self.require_registration(&id).await?;
        registration.set_state(state);
        self.repository.save(&registration).await?;
        Ok(self.server_dto(&registration))
    }

    pub async fn set_tool_permission(
        &self,
        registration_id: &str,
        native_name: String,
        permission: McpToolPermission,
    ) -> Result<McpServerDto, ApplicationError> {
        let id = McpRegistrationId::parse(registration_id)?;
        let _guard = self.mutation_lock.lock().await;
        let mut registration = self.require_registration(&id).await?;
        registration.set_tool_permission(native_name, permission)?;
        self.repository.save(&registration).await?;
        Ok(self.server_dto(&registration))
    }

    pub async fn set_tool_description_override(
        &self,
        registration_id: &str,
        native_name: String,
        override_: Option<ToolDescriptionOverride>,
    ) -> Result<McpServerDto, ApplicationError> {
        let id = McpRegistrationId::parse(registration_id)?;
        let _guard = self.mutation_lock.lock().await;
        let mut registration = self.require_registration(&id).await?;
        registration.set_tool_description_override(native_name, override_)?;
        self.repository.save(&registration).await?;
        Ok(self.server_dto(&registration))
    }

    pub async fn remove_server(&self, registration_id: &str) -> Result<(), ApplicationError> {
        let id = McpRegistrationId::parse(registration_id)?;
        let _guard = self.mutation_lock.lock().await;
        self.require_registration(&id).await?;
        self.repository.remove(&id).await?;
        self.catalog_snapshots
            .write()
            .expect("MCP catalog snapshot lock poisoned")
            .remove(&id);
        Ok(())
    }

    /// Registration errors are reported by the operation, not this consent lookup.
    pub async fn resolve_user_endpoint(&self, registration_id: &str) -> Option<Url> {
        let id = McpRegistrationId::parse(registration_id).ok()?;
        self.registration_endpoint(&id).await
    }

    pub async fn resolve_tool_user_endpoint(&self, tool_id: &ToolId) -> Option<Url> {
        let id = McpRegistrationId::from_provider_id(tool_id.provider_id()).ok()?;
        self.registration_endpoint(&id).await
    }

    async fn registration_endpoint(&self, id: &McpRegistrationId) -> Option<Url> {
        let registration = self.repository.load(id).await.ok()??;
        (registration.state() == McpServerState::Active).then(|| registration.endpoint().url())
    }

    async fn require_registration(
        &self,
        id: &McpRegistrationId,
    ) -> Result<McpServerRegistration, ApplicationError> {
        self.repository
            .load(id)
            .await?
            .ok_or_else(|| ApplicationError::NotFound(format!("MCP registration not found: {id}")))
    }

    /// Header values leave the host under the rule that governs API keys.
    fn server_dto(&self, registration: &McpServerRegistration) -> McpServerDto {
        McpServerDto {
            id: registration.id().to_string(),
            display_name: registration.display_name().to_string(),
            endpoint: registration.endpoint().as_str().to_string(),
            headers: registration
                .request_headers()
                .iter()
                .map(|(name, value)| {
                    let value = self.allow_keys_exposure.then(|| value.to_string());
                    (name.to_string(), value)
                })
                .collect(),
            protocol_version: registration.protocol_version(),
            state: registration.state(),
            tool_permissions: registration.tool_permissions().clone(),
            tool_description_overrides: registration.tool_description_overrides().clone(),
        }
    }
}
