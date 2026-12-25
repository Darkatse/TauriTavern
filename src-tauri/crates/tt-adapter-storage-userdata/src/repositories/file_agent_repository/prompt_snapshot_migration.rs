use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use tt_adapter_storage_core::file_system::write_file_blocking;
use tt_domain::errors::DomainError;
use tt_domain::json_document::JsonDocument;

const SNAPSHOT: &str = "prompt_snapshot.json";
const MIGRATED: &str = "prompt-snapshots-migrated";

/// Past versions stored the prompt messages of every Run in its snapshot.
pub fn migrate_agent_prompt_snapshots(root: &Path) -> Result<(), DomainError> {
    let migrated = root.join(MIGRATED);
    if !root.exists() || migrated.exists() {
        return Ok(());
    }
    for owners in ["chats", "sessions"] {
        for owner in subdirectories(&root.join(owners))? {
            for run in subdirectories(&owner.join("runs"))? {
                let input = run.join("input");
                remove_messages(&input.join(SNAPSHOT))?;
                for invocation in subdirectories(&input.join("invocations"))? {
                    remove_messages(&invocation.join(SNAPSHOT))?;
                }
            }
        }
    }
    fs::write(&migrated, []).map_err(|error| io_error("write", &migrated, error))
}

fn remove_messages(path: &Path) -> Result<(), DomainError> {
    let stored = match fs::read(path) {
        Ok(stored) => stored,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(io_error("read", path, error)),
    };
    match without_messages(&stored) {
        Ok(snapshot) => write_file_blocking(path, |output| {
            output
                .write_all(&snapshot)
                .map_err(|error| io_error("write", path, error))
        }),
        // A Run that needs this snapshot reports the damage itself.
        Err(error) => {
            tracing::warn!(%error, "Kept unreadable prompt snapshot {}", path.display());
            Ok(())
        }
    }
}

fn without_messages(stored: &[u8]) -> serde_json::Result<Vec<u8>> {
    let mut snapshot = JsonDocument::parse(stored)?;
    snapshot.remove("messages");
    if let Some(payload) = snapshot.object_mut(&["chatCompletionPayload"])? {
        payload.remove("messages");
    }
    Ok(snapshot.to_vec())
}

fn subdirectories(directory: &Path) -> Result<Vec<PathBuf>, DomainError> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error("read", directory, error)),
    };
    let mut directories = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| io_error("read", directory, error))?;
        let file_type = entry
            .file_type()
            .map_err(|error| io_error("inspect", &entry.path(), error))?;
        if file_type.is_dir() {
            directories.push(entry.path());
        }
    }
    Ok(directories)
}

fn io_error(operation: &'static str, path: &Path, error: std::io::Error) -> DomainError {
    DomainError::file_io(operation, path.display().to_string(), error)
}
