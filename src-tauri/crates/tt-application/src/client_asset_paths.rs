pub(crate) use tt_contracts::client_asset_paths::*;

use std::path::PathBuf;

use tt_domain::errors::DomainError;

/// The returned path is relative to the directory for `kind`.
pub(crate) fn user_data_reference(
    raw: &str,
    kind: UserDataAssetKind,
) -> Result<PathBuf, DomainError> {
    let mut value = raw.trim().to_string();
    if value.is_empty() {
        return Err(DomainError::InvalidData("No path specified".to_string()));
    }

    if let Ok(parsed_url) = url::Url::parse(&value) {
        value = parsed_url.path().to_string();
    }

    let normalized = value.replace('\\', "/");
    let normalized = if normalized.starts_with('/') {
        normalized
    } else {
        format!("/{}", normalized)
    };

    let parsed = parse_user_data_asset_request_path(normalized.as_str())
        .map_err(|_| DomainError::InvalidData("Invalid path".to_string()))?
        .ok_or_else(|| DomainError::InvalidData("Invalid path".to_string()))?;

    if parsed.kind != kind {
        return Err(DomainError::InvalidData("Invalid path".to_string()));
    }

    Ok(parsed.relative_path)
}
