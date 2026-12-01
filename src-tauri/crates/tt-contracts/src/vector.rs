use serde::Serialize;

/// Cache hits emit nothing; once progress is reported, the download must emit `Ended`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LocalModelDownloadEvent {
    Progress {
        model: String,
        received: u64,
        total: u64,
    },
    /// Not a success signal: errors go to the requesting caller.
    Ended { model: String },
}
