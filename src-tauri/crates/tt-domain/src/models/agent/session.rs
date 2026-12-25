use std::collections::HashSet;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::{AgentModelContentPart, AgentModelMessage};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub last_used_at: Option<DateTime<Utc>>,
    /// The Session its fork family began with, also for a fork of a fork.
    #[serde(default)]
    pub forked_from: Option<String>,
}

impl AgentSession {
    pub fn record_user_message(&mut self, message: &AgentModelMessage, at: DateTime<Utc>) {
        self.last_used_at = Some(at);
        if self
            .title
            .as_ref()
            .is_none_or(|title| title.trim().is_empty())
        {
            let text = message
                .parts
                .iter()
                .filter_map(|part| match part {
                    AgentModelContentPart::Text { text } => Some(text.as_str()),
                    _ => None,
                })
                .flat_map(str::split_whitespace)
                .flat_map(|word| std::iter::once(' ').chain(word.chars()))
                .skip(1)
                .take(80)
                .collect::<String>();
            self.title = Some(text.trim_end().to_owned());
        }
    }
}

pub fn fork_title(source: &str, taken: &HashSet<&str>) -> String {
    let base = without_fork_suffix(source);
    std::iter::once(format!("{base} (fork)"))
        .chain((2..).map(|number| format!("{base} (fork {number})")))
        .find(|title| !taken.contains(title.as_str()))
        .expect("fork numbers are unbounded")
}

fn without_fork_suffix(title: &str) -> &str {
    let Some((base, number)) = title
        .strip_suffix(')')
        .and_then(|title| title.rsplit_once(" (fork"))
    else {
        return title;
    };
    let numbered = number
        .strip_prefix(' ')
        .is_some_and(|number| number.parse::<u32>().is_ok());
    if number.is_empty() || numbered {
        base
    } else {
        title
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionMessage {
    pub seq: u64,
    pub run_id: String,
    pub created_at: DateTime<Utc>,
    pub message: AgentModelMessage,
    /// Model output and compaction records carry their origin; the user's own messages have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<AgentSessionMessageOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compaction: Option<AgentSessionCompaction>,
    /// Copied from another Session, which keeps the Run.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub forked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionMessageOrigin {
    pub invocation_id: String,
    pub round: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionCompaction {
    /// The first entry kept as it was, the start of a whole group; none when no group fit.
    pub kept_from_seq: Option<u64>,
    pub tokens_before: usize,
    pub tokens_after: usize,
}

/// What is appended to a Session's history; the store assigns `seq` and `created_at`.
pub struct NewAgentSessionMessage {
    pub run_id: String,
    pub message: AgentModelMessage,
    pub origin: Option<AgentSessionMessageOrigin>,
    pub compaction: Option<AgentSessionCompaction>,
}
