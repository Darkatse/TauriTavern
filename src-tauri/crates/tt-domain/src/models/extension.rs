use serde::{Deserialize, Serialize};
use url::Url;

use crate::errors::DomainError;

/// Extension type enum
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ExtensionType {
    /// Built-in extension
    System,
    /// User-installed extension (local)
    Local,
    /// Global extension (available to all users)
    Global,
}

/// An extension discovered in the application or user directories.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Extension {
    /// Name of the extension (folder name)
    pub name: String,
    /// Type of the extension
    pub extension_type: ExtensionType,
}

/// Extension version information
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionVersion {
    /// Current branch name
    pub current_branch_name: String,
    /// Current commit hash
    pub current_commit_hash: String,
    /// Whether the extension is up to date
    pub is_up_to_date: bool,
    /// Remote URL of the extension repository
    pub remote_url: String,
}

/// A remote branch available to an installed extension.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionBranch {
    /// Remote branch name without the `refs/heads/` prefix.
    pub name: String,
    /// Short commit hash for display.
    pub commit: String,
    /// Whether the extension currently selects this branch.
    pub current: bool,
    /// Optional display label. Remote advertisement does not provide one.
    pub label: String,
}

/// Extension installation result
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionInstallResult {
    /// Version of the extension
    pub version: String,
    /// Author of the extension
    pub author: String,
    /// Display name of the extension
    pub display_name: String,
    /// Path to the extension
    pub extension_path: String,
    /// Installed extension folder name
    pub folder_name: String,
}

/// Extension update result
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionUpdateResult {
    /// Short commit hash
    pub short_commit_hash: String,
    /// Path to the extension
    pub extension_path: String,
    /// Whether the extension is up to date
    pub is_up_to_date: bool,
    /// Remote URL of the extension repository
    pub remote_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitRemote {
    url: Url,
    repo_name: String,
}

impl GitRemote {
    pub fn parse(value: &str) -> Result<Self, DomainError> {
        let url = Url::parse(value.trim()).map_err(|error| {
            DomainError::InvalidData(format!("Invalid Git remote URL: {error}"))
        })?;

        if !matches!(url.scheme(), "http" | "https") {
            return Err(DomainError::InvalidData(
                "Only HTTP and HTTPS Git remotes are supported".to_string(),
            ));
        }
        if url.host_str().is_none() {
            return Err(DomainError::InvalidData(
                "Git remote URL is missing a host".to_string(),
            ));
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(DomainError::InvalidData(
                "Authenticated Git remote URLs are not supported".to_string(),
            ));
        }
        if url.query().is_some() || url.fragment().is_some() {
            return Err(DomainError::InvalidData(
                "Git remote URL must not contain a query or fragment".to_string(),
            ));
        }

        let repo_segment = url
            .path_segments()
            .and_then(|mut segments| segments.rfind(|segment| !segment.is_empty()))
            .ok_or_else(|| {
                DomainError::InvalidData(
                    "Git remote URL must include a repository path".to_string(),
                )
            })?;
        let repo_name = repo_segment.strip_suffix(".git").unwrap_or(repo_segment);
        if repo_name.is_empty() {
            return Err(DomainError::InvalidData(
                "Git remote URL is missing a repository name".to_string(),
            ));
        }

        let repo_name = repo_name.to_string();
        Ok(Self { url, repo_name })
    }

    pub fn url(&self) -> &Url {
        &self.url
    }

    pub fn repo_name(&self) -> &str {
        &self.repo_name
    }
}

#[cfg(test)]
mod tests {
    use super::GitRemote;

    #[test]
    fn parses_anonymous_http_remote_without_provider_restrictions() {
        let remote =
            GitRemote::parse("https://git.example.test:8443/group/repo.git").expect("parse remote");
        assert_eq!(
            remote.url().as_str(),
            "https://git.example.test:8443/group/repo.git"
        );
        assert_eq!(remote.repo_name(), "repo");
    }

    #[test]
    fn rejects_remote_identity_modifiers() {
        for url in [
            "ssh://example.test/repo.git",
            "https://user@example.test/repo.git",
            "https://example.test/repo.git?ref=main",
            "https://example.test/repo.git#main",
        ] {
            assert!(GitRemote::parse(url).is_err(), "{url} must be rejected");
        }
    }
}
