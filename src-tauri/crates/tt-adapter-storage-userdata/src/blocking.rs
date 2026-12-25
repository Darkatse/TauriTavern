use tt_domain::errors::DomainError;

pub(crate) async fn run_blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, DomainError> + Send + 'static,
) -> Result<T, DomainError> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| DomainError::InternalError(format!("File task failed: {error}")))?
}
