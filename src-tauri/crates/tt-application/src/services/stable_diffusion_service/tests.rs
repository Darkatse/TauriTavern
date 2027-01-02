use super::*;
use async_trait::async_trait;
use serde_json::json;
use tokio::sync::watch;
use tt_domain::errors::DomainError;
use tt_domain::models::secret::Secrets;
use tt_ports::repositories::stable_diffusion_repository::SdRouteResponse;

#[derive(Default)]
struct SecretReadGate {
    started: tokio::sync::Notify,
    resume: tokio::sync::Notify,
}

#[derive(Default)]
struct SavedSecrets {
    key: Option<String>,
    gate: Option<Arc<SecretReadGate>>,
}

#[async_trait]
impl SecretRepository for SavedSecrets {
    async fn read_secret(
        &self,
        key: &str,
        id: Option<&str>,
    ) -> Result<Option<String>, DomainError> {
        assert_eq!(key, SecretKeys::NANOGPT);
        assert_eq!(id, None);
        if let Some(gate) = &self.gate {
            gate.started.notify_one();
            gate.resume.notified().await;
        }
        Ok(self.key.clone())
    }

    async fn save(&self, _: &Secrets) -> Result<(), DomainError> {
        unimplemented!()
    }

    async fn load(&self) -> Result<Secrets, DomainError> {
        unimplemented!()
    }

    async fn clear_cache(&self) -> Result<(), DomainError> {
        unimplemented!()
    }

    async fn write_secret(&self, _: &str, _: &str, _: &str) -> Result<String, DomainError> {
        unimplemented!()
    }

    async fn delete_secret(&self, _: &str, _: Option<&str>) -> Result<(), DomainError> {
        unimplemented!()
    }

    async fn rotate_secret(&self, _: &str, _: &str) -> Result<(), DomainError> {
        unimplemented!()
    }

    async fn rename_secret(&self, _: &str, _: &str, _: &str) -> Result<(), DomainError> {
        unimplemented!()
    }
}

struct ImageProvider;

#[async_trait]
impl StableDiffusionRepository for ImageProvider {
    async fn handle(
        &self,
        request: SdRouteRequest,
        _: watch::Receiver<bool>,
    ) -> Result<SdRouteResponse, DomainError> {
        assert_eq!(
            request.credentials,
            SdRouteCredentials::NanoGpt {
                api_key: "saved-key".to_string()
            }
        );
        assert!(is_nanogpt_route(&request.path));
        Ok(SdRouteResponse {
            status: 200,
            kind: SdRouteResponseKind::Json,
            body: json!({}),
        })
    }
}

#[tokio::test]
async fn nanogpt_routes_use_the_active_saved_secret_and_ignore_user_endpoints() {
    let service = StableDiffusionService::new(
        Arc::new(ImageProvider),
        Arc::new(SavedSecrets {
            key: Some(" saved-key \n".to_string()),
            ..SavedSecrets::default()
        }),
    );
    for path in [" /NanoGPT/Models/ ", "/nanogpt/generate"] {
        let body = json!({ "url": "not a user endpoint", "api_key": "untrusted-body-key" });
        assert_eq!(service.resolve_user_endpoint(path, &body).unwrap(), None);
        let response = service
            .handle_request("test", path.to_string(), body)
            .await
            .unwrap();
        assert_eq!(response.status, 200);
    }
}

#[tokio::test]
async fn nanogpt_routes_require_a_nonempty_saved_secret_before_generation() {
    for key in [None, Some(" \n".to_string())] {
        let service = StableDiffusionService::new(
            Arc::new(ImageProvider),
            Arc::new(SavedSecrets {
                key,
                ..SavedSecrets::default()
            }),
        );
        for path in ["nanogpt/models", "nanogpt/generate"] {
            let response = service
                .handle_request("test", path.to_string(), json!({}))
                .await
                .unwrap();
            assert_eq!(response.status, 400);
            assert_eq!(response.body, "NanoGPT API key is required");
        }
    }
}

#[tokio::test]
async fn nanogpt_cancellation_during_secret_read_prevents_generation() {
    let gate = Arc::new(SecretReadGate::default());
    let service = Arc::new(StableDiffusionService::new(
        Arc::new(ImageProvider),
        Arc::new(SavedSecrets {
            key: Some("saved-key".to_string()),
            gate: Some(gate.clone()),
        }),
    ));
    let operation = {
        let service = service.clone();
        tokio::spawn(async move {
            service
                .handle_request("early-abort", "nanogpt/generate".to_string(), json!({}))
                .await
        })
    };
    gate.started.notified().await;
    let cancelled = service.cancel_request("early-abort");
    gate.resume.notify_one();
    assert!(
        cancelled,
        "request must be registered before reading its key"
    );
    let error = operation.await.unwrap().unwrap_err();
    assert_eq!(
        error.to_string(),
        ApplicationError::from(DomainError::generation_cancelled_by_user()).to_string()
    );
}
