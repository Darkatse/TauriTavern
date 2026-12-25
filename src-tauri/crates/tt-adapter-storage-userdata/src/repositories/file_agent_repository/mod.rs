mod event_journal;
mod fs_tree;
mod invocation_store;
mod lifecycle_store;
mod paths;
mod persistent_store;
mod prompt_snapshot_migration;
mod records;
mod run_prune_store;
mod run_record;
mod run_store;
mod session_store;
mod workspace_fs;
mod workspace_store;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Weak;

use tokio::sync::{Mutex, RwLock};

pub use prompt_snapshot_migration::migrate_agent_prompt_snapshots;
use records::Records;

pub struct FileAgentRepository {
    pub(super) root: PathBuf,
    // One append lock stays simpler than per-run lock lifecycle; split only if
    // concurrent runs become measurable after removing journal scans from the hot path.
    pub(super) event_sequences: Mutex<HashMap<String, u64>>,
    pub(super) persist_lock: Mutex<()>,
    pub(super) workspace_locks: Mutex<HashMap<String, Weak<RwLock<()>>>>,
    records: Records,
}

impl FileAgentRepository {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            event_sequences: Mutex::new(HashMap::new()),
            persist_lock: Mutex::new(()),
            workspace_locks: Mutex::new(HashMap::new()),
            records: Records::default(),
        }
    }
}
