use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::services::hashing::hex_lower;
use tt_ports::repositories::prompt_cache_repository::PromptDigestSnapshot;

const PROMPT_CACHE_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClaudeDigestLocation {
    Tool {
        index: usize,
    },
    System {
        index: usize,
    },
    Message {
        message_index: usize,
        block_index: usize,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OpenAiCompatibleDigestLocation {
    Tool {
        index: usize,
    },
    Message {
        message_index: usize,
        part_index: usize,
    },
}

pub(super) fn apply_claude_prompt_caching(
    payload: &mut Value,
    previous: Option<&PromptDigestSnapshot>,
    ttl: &str,
) -> PromptDigestSnapshot {
    apply_claude_prompt_caching_with_options(
        payload,
        previous,
        ttl,
        ClaudePromptCachingMode::AutomaticPlusExplicit,
    )
}

pub(super) fn apply_claude_explicit_prompt_caching(
    payload: &mut Value,
    previous: Option<&PromptDigestSnapshot>,
    ttl: &str,
) -> PromptDigestSnapshot {
    apply_claude_prompt_caching_with_options(
        payload,
        previous,
        ttl,
        ClaudePromptCachingMode::ExplicitOnly,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClaudePromptCachingMode {
    AutomaticPlusExplicit,
    ExplicitOnly,
}

fn apply_claude_prompt_caching_with_options(
    payload: &mut Value,
    previous: Option<&PromptDigestSnapshot>,
    ttl: &str,
    mode: ClaudePromptCachingMode,
) -> PromptDigestSnapshot {
    let (locations, digests) = collect_claude_digests(payload);
    let last_message_location = last_claude_message_location(&locations);
    let snapshot = PromptDigestSnapshot {
        version: PROMPT_CACHE_VERSION,
        digests,
    };

    if snapshot.digests.is_empty() {
        return snapshot;
    }

    let Some(object) = payload.as_object_mut() else {
        return snapshot;
    };

    let automatic_root = mode == ClaudePromptCachingMode::AutomaticPlusExplicit;
    if automatic_root {
        object.insert("cache_control".to_string(), cache_control(ttl));
    }

    let max_explicit_breakpoints = if automatic_root { 3 } else { 4 };
    let mut explicit_breakpoints = Vec::<ClaudeDigestLocation>::new();

    if mode == ClaudePromptCachingMode::ExplicitOnly
        && let Some(location) = last_claude_tool_location(&locations)
    {
        insert_unique_claude_breakpoint(
            payload,
            &mut explicit_breakpoints,
            location,
            ttl,
            max_explicit_breakpoints,
        );
    }

    let system_location = find_claude_system_break_location(payload);
    if let Some(location) = system_location {
        insert_unique_claude_breakpoint(
            payload,
            &mut explicit_breakpoints,
            location,
            ttl,
            max_explicit_breakpoints,
        );
    }

    let pre_history_location = find_claude_pre_history_break_location(payload);
    if let Some(location) = pre_history_location
        && Some(location) != last_message_location
    {
        insert_unique_claude_breakpoint(
            payload,
            &mut explicit_breakpoints,
            location,
            ttl,
            max_explicit_breakpoints,
        );
    }

    let previous = previous.filter(|snapshot| snapshot.version == PROMPT_CACHE_VERSION);
    if let Some(previous) = previous {
        let lcp_len = common_prefix_len(&previous.digests, &snapshot.digests);
        if lcp_len > 0 {
            let candidate = locations.get(lcp_len - 1).copied();
            if let Some(candidate) = candidate {
                let is_auto_last = automatic_root && Some(candidate) == last_message_location;

                if !is_auto_last && matches!(candidate, ClaudeDigestLocation::Message { .. }) {
                    insert_unique_claude_breakpoint(
                        payload,
                        &mut explicit_breakpoints,
                        candidate,
                        ttl,
                        max_explicit_breakpoints,
                    );
                }
            }
        }
    }

    if mode == ClaudePromptCachingMode::ExplicitOnly
        && let Some(location) = last_message_location
    {
        insert_unique_claude_breakpoint(
            payload,
            &mut explicit_breakpoints,
            location,
            ttl,
            max_explicit_breakpoints,
        );
    }

    // When messages were cut off the front of the history, the prompt stops matching the previous one
    // where the history starts, so the marker on the last common block has nothing to mark. A slot left
    // free goes on the last block that still continues the previous history. Text injected at a depth
    // moves with every new message, so the next request stops matching shortly after this block and
    // reads up to it instead of missing a second time.
    if let Some(previous) = previous
        && let Some(index) = last_block_continuing_previous(&previous.digests, &snapshot.digests)
        && let Some(location) = locations.get(index).copied()
        && matches!(location, ClaudeDigestLocation::Message { .. })
        && !(automatic_root && Some(location) == last_message_location)
    {
        insert_unique_claude_breakpoint(
            payload,
            &mut explicit_breakpoints,
            location,
            ttl,
            max_explicit_breakpoints,
        );
    }

    snapshot
}

/// Index in `current` of the last block of the longest run that matches `previous` in order,
/// starting at the first block where the two differ and picking `previous` up after blocks it had
/// there, such as chat messages cut off the front of the history.
fn last_block_continuing_previous(previous: &[String], current: &[String]) -> Option<usize> {
    let start = common_prefix_len(previous, current);
    let first_changed = current.get(start)?;
    let run = (start + 1..previous.len())
        .filter(|&resumed| &previous[resumed] == first_changed)
        .map(|resumed| common_prefix_len(&previous[resumed..], &current[start..]))
        .max()?;
    Some(start + run - 1)
}

fn insert_unique_claude_breakpoint(
    payload: &mut Value,
    inserted: &mut Vec<ClaudeDigestLocation>,
    location: ClaudeDigestLocation,
    ttl: &str,
    max_breakpoints: usize,
) {
    if inserted.contains(&location) || inserted.len() >= max_breakpoints {
        return;
    }

    insert_cache_control_claude(payload, location, ttl);
    inserted.push(location);
}

pub(super) fn apply_openai_compatible_claude_prompt_caching(
    payload: &mut Value,
    previous: Option<&PromptDigestSnapshot>,
    ttl: &str,
) -> PromptDigestSnapshot {
    let (locations, snapshot) = collect_openai_compatible_digests(payload);
    if snapshot.digests.is_empty() {
        return snapshot;
    }

    let Some(object) = payload.as_object_mut() else {
        return snapshot;
    };

    object.insert("cache_control".to_string(), cache_control(ttl));

    let Some(messages) = object.get_mut("messages").and_then(Value::as_array_mut) else {
        return snapshot;
    };

    let system_location = find_openai_compatible_system_break_location(messages);
    let last_location = last_openai_compatible_message_location(messages);
    if let Some(location) = system_location
        && Some(location) != last_location
    {
        insert_cache_control_openai_compatible(messages, location, ttl);
    }

    let pre_history_location =
        find_openai_compatible_pre_history_break_location(messages, system_location);
    if let Some(location) = pre_history_location
        && Some(location) != last_location
    {
        insert_cache_control_openai_compatible(messages, location, ttl);
    }

    let previous = previous.filter(|snapshot| snapshot.version == PROMPT_CACHE_VERSION);
    let mut last_common_block_marked = false;
    if let Some(previous) = previous {
        let lcp_len = common_prefix_len(&previous.digests, &snapshot.digests);
        if lcp_len > 0 {
            let candidate = locations.get(lcp_len - 1).copied();
            if let Some(candidate) = candidate {
                let is_duplicate = Some(candidate) == system_location
                    || Some(candidate) == pre_history_location
                    || Some(candidate) == last_location;

                if !is_duplicate
                    && matches!(candidate, OpenAiCompatibleDigestLocation::Message { .. })
                {
                    insert_cache_control_openai_compatible(messages, candidate, ttl);
                    last_common_block_marked = true;
                }
            }
        }
    }

    // As for Claude above: when the last common block was not marked, its slot goes on the last block
    // that still continues the previous history, so the next request does not miss a second time.
    if !last_common_block_marked
        && let Some(previous) = previous
        && let Some(index) = last_block_continuing_previous(&previous.digests, &snapshot.digests)
        && let Some(location) = locations.get(index).copied()
        && matches!(location, OpenAiCompatibleDigestLocation::Message { .. })
        && Some(location) != system_location
        && Some(location) != pre_history_location
        && Some(location) != last_location
    {
        insert_cache_control_openai_compatible(messages, location, ttl);
    }

    snapshot
}

fn collect_claude_digests(payload: &Value) -> (Vec<ClaudeDigestLocation>, Vec<String>) {
    let mut locations = Vec::new();
    let mut digests = Vec::new();

    let Some(object) = payload.as_object() else {
        return (locations, digests);
    };

    if let Some(tools) = object.get("tools").and_then(Value::as_array) {
        for (index, tool) in tools.iter().enumerate() {
            if !tool.is_object() {
                continue;
            }

            locations.push(ClaudeDigestLocation::Tool { index });
            digests.push(digest_value(&json!({
                "segment": "tools",
                "tool": strip_cache_control(tool),
            })));
        }
    }

    if let Some(system) = object.get("system").and_then(Value::as_array) {
        for (index, block) in system.iter().enumerate() {
            if !is_cache_control_eligible_block(block) {
                continue;
            }

            locations.push(ClaudeDigestLocation::System { index });
            digests.push(digest_value(&json!({
                "segment": "system",
                "block": strip_cache_control(block),
            })));
        }
    }

    if let Some(messages) = object.get("messages").and_then(Value::as_array) {
        for (message_index, message) in messages.iter().enumerate() {
            let Some(message_object) = message.as_object() else {
                continue;
            };

            let role = message_object
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or_default();

            let Some(content) = message_object.get("content").and_then(Value::as_array) else {
                continue;
            };

            for (block_index, block) in content.iter().enumerate() {
                if !is_cache_control_eligible_block(block) {
                    continue;
                }

                locations.push(ClaudeDigestLocation::Message {
                    message_index,
                    block_index,
                });
                digests.push(digest_value(&json!({
                    "segment": "messages",
                    "role": role,
                    "block": strip_cache_control(block),
                })));
            }
        }
    }

    (locations, digests)
}

fn collect_openai_compatible_digests(
    payload: &mut Value,
) -> (Vec<OpenAiCompatibleDigestLocation>, PromptDigestSnapshot) {
    let mut locations = Vec::new();
    let mut digests = Vec::new();

    let Some(object) = payload.as_object_mut() else {
        return (
            locations,
            PromptDigestSnapshot {
                version: PROMPT_CACHE_VERSION,
                digests,
            },
        );
    };

    if let Some(tools) = object.get("tools").and_then(Value::as_array) {
        for (index, tool) in tools.iter().enumerate() {
            if !tool.is_object() {
                continue;
            }

            locations.push(OpenAiCompatibleDigestLocation::Tool { index });
            digests.push(digest_value(&json!({
                "segment": "tools",
                "tool": strip_cache_control(tool),
            })));
        }
    }

    let Some(messages) = object.get_mut("messages").and_then(Value::as_array_mut) else {
        return (
            locations,
            PromptDigestSnapshot {
                version: PROMPT_CACHE_VERSION,
                digests,
            },
        );
    };

    for (message_index, message) in messages.iter_mut().enumerate() {
        let Some(message_object) = message.as_object_mut() else {
            continue;
        };

        ensure_openai_compatible_message_content_parts(message_object);

        let role = message_object
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();

        let Some(content) = message_object.get("content").and_then(Value::as_array) else {
            continue;
        };

        for (part_index, part) in content.iter().enumerate() {
            if !is_cache_control_eligible_block(part) {
                continue;
            }

            locations.push(OpenAiCompatibleDigestLocation::Message {
                message_index,
                part_index,
            });
            digests.push(digest_value(&json!({
                "segment": "messages",
                "role": role,
                "block": strip_cache_control(part),
            })));
        }
    }

    (
        locations,
        PromptDigestSnapshot {
            version: PROMPT_CACHE_VERSION,
            digests,
        },
    )
}

fn find_claude_system_break_location(payload: &Value) -> Option<ClaudeDigestLocation> {
    let system = payload
        .as_object()?
        .get("system")
        .and_then(Value::as_array)?;

    for (index, block) in system.iter().enumerate().rev() {
        if is_cache_control_eligible_block(block) {
            return Some(ClaudeDigestLocation::System { index });
        }
    }

    None
}

fn last_claude_tool_location(locations: &[ClaudeDigestLocation]) -> Option<ClaudeDigestLocation> {
    locations
        .iter()
        .rev()
        .copied()
        .find(|location| matches!(location, ClaudeDigestLocation::Tool { .. }))
}

fn find_claude_pre_history_break_location(payload: &Value) -> Option<ClaudeDigestLocation> {
    let messages = payload
        .as_object()?
        .get("messages")
        .and_then(Value::as_array)?;

    let first_message = messages.first()?.as_object()?;
    let content = first_message.get("content").and_then(Value::as_array)?;

    for (index, block) in content.iter().enumerate().rev() {
        if is_cache_control_eligible_block(block) {
            return Some(ClaudeDigestLocation::Message {
                message_index: 0,
                block_index: index,
            });
        }
    }

    None
}

fn last_claude_message_location(
    locations: &[ClaudeDigestLocation],
) -> Option<ClaudeDigestLocation> {
    locations.iter().rev().find_map(|location| {
        matches!(location, ClaudeDigestLocation::Message { .. }).then_some(*location)
    })
}

fn find_openai_compatible_system_break_location(
    messages: &[Value],
) -> Option<OpenAiCompatibleDigestLocation> {
    let mut last_system_message: Option<usize> = None;

    for (index, message) in messages.iter().enumerate() {
        let Some(message_object) = message.as_object() else {
            continue;
        };

        let role = message_object
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();

        if role == "system" {
            last_system_message = Some(index);
            continue;
        }

        break;
    }

    let message_index = last_system_message?;
    let message_object = messages.get(message_index).and_then(Value::as_object)?;
    let content = message_object.get("content").and_then(Value::as_array)?;

    for (part_index, part) in content.iter().enumerate().rev() {
        if is_cache_control_eligible_block(part) {
            return Some(OpenAiCompatibleDigestLocation::Message {
                message_index,
                part_index,
            });
        }
    }

    None
}

fn find_openai_compatible_pre_history_break_location(
    messages: &[Value],
    system_location: Option<OpenAiCompatibleDigestLocation>,
) -> Option<OpenAiCompatibleDigestLocation> {
    let system_message_index = system_location.and_then(|location| match location {
        OpenAiCompatibleDigestLocation::Message { message_index, .. } => Some(message_index),
        _ => None,
    });

    let start_index = system_message_index.map(|index| index + 1).unwrap_or(0);
    for (message_index, message) in messages.iter().enumerate().skip(start_index) {
        let Some(message_object) = message.as_object() else {
            continue;
        };

        let role = message_object
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();

        if role == "system" {
            continue;
        }

        let content = message_object.get("content").and_then(Value::as_array)?;
        for (part_index, part) in content.iter().enumerate().rev() {
            if is_cache_control_eligible_block(part) {
                return Some(OpenAiCompatibleDigestLocation::Message {
                    message_index,
                    part_index,
                });
            }
        }

        break;
    }

    None
}

fn last_openai_compatible_message_location(
    messages: &[Value],
) -> Option<OpenAiCompatibleDigestLocation> {
    for (message_index, message) in messages.iter().enumerate().rev() {
        let Some(message_object) = message.as_object() else {
            continue;
        };

        let Some(content) = message_object.get("content").and_then(Value::as_array) else {
            continue;
        };

        for (part_index, part) in content.iter().enumerate().rev() {
            if is_cache_control_eligible_block(part) {
                return Some(OpenAiCompatibleDigestLocation::Message {
                    message_index,
                    part_index,
                });
            }
        }
    }

    None
}

fn insert_cache_control_claude(payload: &mut Value, location: ClaudeDigestLocation, ttl: &str) {
    match location {
        ClaudeDigestLocation::Tool { index } => {
            let Some(tool) = payload
                .as_object_mut()
                .and_then(|object| object.get_mut("tools"))
                .and_then(Value::as_array_mut)
                .and_then(|tools| tools.get_mut(index))
            else {
                return;
            };

            insert_cache_control_on_block(tool, ttl);
        }
        ClaudeDigestLocation::System { index } => {
            let Some(block) = payload
                .as_object_mut()
                .and_then(|object| object.get_mut("system"))
                .and_then(Value::as_array_mut)
                .and_then(|blocks| blocks.get_mut(index))
            else {
                return;
            };

            insert_cache_control_on_block(block, ttl);
        }
        ClaudeDigestLocation::Message {
            message_index,
            block_index,
        } => {
            let Some(message) = payload
                .as_object_mut()
                .and_then(|object| object.get_mut("messages"))
                .and_then(Value::as_array_mut)
                .and_then(|messages| messages.get_mut(message_index))
                .and_then(Value::as_object_mut)
            else {
                return;
            };

            let Some(block) = message
                .get_mut("content")
                .and_then(Value::as_array_mut)
                .and_then(|blocks| blocks.get_mut(block_index))
            else {
                return;
            };

            insert_cache_control_on_block(block, ttl);
        }
    }
}

fn insert_cache_control_openai_compatible(
    messages: &mut [Value],
    location: OpenAiCompatibleDigestLocation,
    ttl: &str,
) {
    let OpenAiCompatibleDigestLocation::Message {
        message_index,
        part_index,
    } = location
    else {
        return;
    };

    let Some(message_object) = messages
        .get_mut(message_index)
        .and_then(Value::as_object_mut)
    else {
        return;
    };

    let Some(block) = message_object
        .get_mut("content")
        .and_then(Value::as_array_mut)
        .and_then(|blocks| blocks.get_mut(part_index))
    else {
        return;
    };

    insert_cache_control_on_block(block, ttl);
}

fn insert_cache_control_on_block(block: &mut Value, ttl: &str) {
    let Some(object) = block.as_object_mut() else {
        return;
    };

    if object.contains_key("cache_control") {
        return;
    }

    object.insert("cache_control".to_string(), cache_control(ttl));
}

fn ensure_openai_compatible_message_content_parts(message: &mut Map<String, Value>) {
    let Some(content) = message.get_mut("content") else {
        return;
    };

    if let Value::String(text) = content {
        let text = std::mem::take(text);
        *content = Value::Array(vec![json!({
            "type": "text",
            "text": text,
        })]);
    }
}

fn common_prefix_len(previous: &[String], current: &[String]) -> usize {
    let max_len = previous.len().min(current.len());

    for index in 0..max_len {
        if previous[index] != current[index] {
            return index;
        }
    }

    max_len
}

pub(super) fn contains_cache_control(value: &Value) -> bool {
    match value {
        Value::Object(object) => {
            object.contains_key("cache_control") || object.values().any(contains_cache_control)
        }
        Value::Array(array) => array.iter().any(contains_cache_control),
        _ => false,
    }
}

fn is_cache_control_eligible_block(block: &Value) -> bool {
    let Some(object) = block.as_object() else {
        return false;
    };

    let block_type = object
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();

    if block_type.contains("thinking") {
        return false;
    }

    if block_type == "text" {
        let text = object
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if text.is_empty() {
            return false;
        }
    }

    true
}

fn strip_cache_control(value: &Value) -> Value {
    let Value::Object(object) = value else {
        return value.clone();
    };

    let mut cloned = object.clone();
    cloned.remove("cache_control");
    Value::Object(cloned)
}

fn digest_value(value: &Value) -> String {
    let bytes = serde_json::to_vec(value).unwrap_or_default();
    let digest = Sha256::digest(&bytes);
    hex_lower(&digest)
}

fn cache_control(ttl: &str) -> Value {
    json!({
        "type": "ephemeral",
        "ttl": ttl,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{
        PromptDigestSnapshot, apply_claude_explicit_prompt_caching, apply_claude_prompt_caching,
        apply_openai_compatible_claude_prompt_caching,
    };

    fn has_cache_control(value: &Value) -> bool {
        value
            .as_object()
            .is_some_and(|object| object.contains_key("cache_control"))
    }

    #[test]
    fn claude_prompt_caching_inserts_expected_breakpoints() {
        let mut payload = json!({
            "model": "claude-3-5-sonnet-latest",
            "system": [
                { "type": "text", "text": "sys1" },
                { "type": "text", "text": "sys2" }
            ],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "prehistory" }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "a1" }] },
                { "role": "user", "content": [{ "type": "text", "text": "u1" }] }
            ]
        });

        let _snapshot = apply_claude_prompt_caching(&mut payload, None, "5m");

        let root = payload.as_object().expect("payload must be object");
        assert!(
            root.get("cache_control")
                .and_then(Value::as_object)
                .is_some_and(|cache_control| {
                    cache_control.get("type").and_then(Value::as_str) == Some("ephemeral")
                        && cache_control.get("ttl").and_then(Value::as_str) == Some("5m")
                })
        );

        let system = root
            .get("system")
            .and_then(Value::as_array)
            .expect("system must be array");
        assert!(has_cache_control(
            system.last().expect("system must not be empty")
        ));

        let messages = root
            .get("messages")
            .and_then(Value::as_array)
            .expect("messages must be array");

        let pre_history_block = messages
            .first()
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.last())
            .expect("prehistory block must exist");
        assert!(has_cache_control(pre_history_block));

        let last_block = messages
            .last()
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.last())
            .expect("last message block must exist");
        assert!(!has_cache_control(last_block));
    }

    #[test]
    fn claude_prompt_caching_marks_last_common_block_when_suffix_changes() {
        let mut payload1 = json!({
            "model": "claude-3-5-sonnet-latest",
            "system": [{ "type": "text", "text": "sys" }],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "prehistory" }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "a1" }] },
                { "role": "user", "content": [{ "type": "text", "text": "u1" }] }
            ]
        });
        let snapshot = apply_claude_prompt_caching(&mut payload1, None, "5m");

        let mut payload2 = json!({
            "model": "claude-3-5-sonnet-latest",
            "system": [{ "type": "text", "text": "sys" }],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "prehistory" }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "a1" }] },
                { "role": "user", "content": [{ "type": "text", "text": "u1 changed" }] }
            ]
        });

        let _snapshot2 = apply_claude_prompt_caching(&mut payload2, Some(&snapshot), "5m");

        let messages = payload2
            .as_object()
            .and_then(|root| root.get("messages"))
            .and_then(Value::as_array)
            .expect("messages must be array");

        let last_common_block = messages
            .get(1)
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.last())
            .expect("assistant block must exist");
        assert!(has_cache_control(last_common_block));

        let last_block = messages
            .last()
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.last())
            .expect("last message block must exist");
        assert!(!has_cache_control(last_block));
    }

    #[test]
    fn claude_explicit_prompt_caching_marks_tool_definitions() {
        let mut payload = json!({
            "model": "claude-sonnet-4-5@20250929",
            "tools": [
                {
                    "name": "lookup",
                    "description": "lookup",
                    "input_schema": { "type": "object" }
                }
            ],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "u1" }] }
            ]
        });

        let _snapshot = apply_claude_explicit_prompt_caching(&mut payload, None, "5m");

        let tool = payload
            .pointer("/tools/0")
            .expect("tool definition must exist");
        assert!(has_cache_control(tool));
    }

    #[test]
    fn claude_explicit_prompt_caching_marks_lcp_and_final_blocks() {
        let mut payload1 = json!({
            "model": "claude-sonnet-4-5@20250929",
            "system": [{ "type": "text", "text": "sys" }],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "prehistory" }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "a1" }] },
                { "role": "user", "content": [{ "type": "text", "text": "u1" }] }
            ]
        });
        let snapshot = apply_claude_explicit_prompt_caching(&mut payload1, None, "5m");

        let mut payload2 = json!({
            "model": "claude-sonnet-4-5@20250929",
            "system": [{ "type": "text", "text": "sys" }],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "prehistory" }] },
                { "role": "assistant", "content": [{ "type": "text", "text": "a1" }] },
                { "role": "user", "content": [{ "type": "text", "text": "u1 changed" }] }
            ]
        });

        let _snapshot2 = apply_claude_explicit_prompt_caching(&mut payload2, Some(&snapshot), "5m");

        let messages = payload2
            .as_object()
            .and_then(|root| root.get("messages"))
            .and_then(Value::as_array)
            .expect("messages must be array");

        let last_common_block = messages
            .get(1)
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.last())
            .expect("assistant block must exist");
        assert!(has_cache_control(last_common_block));

        let last_block = messages
            .last()
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.last())
            .expect("last message block must exist");
        assert!(has_cache_control(last_block));
    }

    #[test]
    fn openai_compatible_prompt_caching_inserts_expected_breakpoints() {
        let mut payload = json!({
            "model": "anthropic/claude-3.5-sonnet",
            "messages": [
                { "role": "system", "content": "sys" },
                { "role": "user", "content": "prehistory" },
                { "role": "assistant", "content": "a1" },
                { "role": "user", "content": "u1" }
            ]
        });

        let _snapshot = apply_openai_compatible_claude_prompt_caching(&mut payload, None, "5m");

        let root = payload.as_object().expect("payload must be object");
        assert!(
            root.get("cache_control")
                .and_then(Value::as_object)
                .is_some_and(|cache_control| {
                    cache_control.get("type").and_then(Value::as_str) == Some("ephemeral")
                        && cache_control.get("ttl").and_then(Value::as_str) == Some("5m")
                })
        );

        let messages = root
            .get("messages")
            .and_then(Value::as_array)
            .expect("messages must be array");

        for index in [0_usize, 1_usize] {
            let block = messages
                .get(index)
                .and_then(Value::as_object)
                .and_then(|message| message.get("content"))
                .and_then(Value::as_array)
                .and_then(|parts| parts.last())
                .expect("cached block must exist");
            assert!(has_cache_control(block));
        }

        let last_block = messages
            .last()
            .and_then(Value::as_object)
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .and_then(|parts| parts.last())
            .expect("last message block must exist");
        assert!(!has_cache_control(last_block));
    }

    type ApplyClaudeCaching =
        fn(&mut Value, Option<&PromptDigestSnapshot>, &str) -> PromptDigestSnapshot;
    type BuildChat = fn(usize, usize, usize) -> Value;

    /// The same chat as `chat_with_note`, as TauriTavern sends it to OpenRouter and Electron Hub:
    /// plain messages, with the system prompt and the note as system messages of their own.
    fn openai_compatible_chat_with_note(first: usize, end: usize, note_depth: usize) -> Value {
        let mut messages: Vec<Value> = (first..end)
            .map(|number| {
                let role = if number % 2 == 0 { "user" } else { "assistant" };
                json!({ "role": role, "content": format!("message {number}") })
            })
            .collect();
        messages.insert(
            messages.len() - note_depth,
            json!({ "role": "system", "content": "note" }),
        );
        messages.insert(0, json!({ "role": "system", "content": "sys" }));

        json!({ "model": "anthropic/claude-haiku-5.5", "messages": messages })
    }

    /// A Claude request with chat messages `first..end` (the user wrote the even ones) and a note
    /// injected `note_depth` messages before the end. Like the payload builder, it sends the note as
    /// user text and merges it into the neighbouring user message.
    fn chat_with_note(first: usize, end: usize, note_depth: usize) -> Value {
        let mut entries: Vec<(&str, String)> = (first..end)
            .map(|number| {
                let role = if number % 2 == 0 { "user" } else { "assistant" };
                (role, format!("message {number}"))
            })
            .collect();
        entries.insert(entries.len() - note_depth, ("user", "note".to_string()));

        let mut messages: Vec<Value> = Vec::new();
        for (role, text) in entries {
            let block = json!({ "type": "text", "text": text });
            match messages.last_mut() {
                Some(last) if last["role"] == role => last["content"]
                    .as_array_mut()
                    .expect("content must be array")
                    .push(block),
                _ => messages.push(json!({ "role": role, "content": [block] })),
            }
        }

        json!({
            "model": "claude-haiku-5-5",
            "system": [{ "type": "text", "text": "sys" }],
            "messages": messages,
        })
    }

    fn marked_message_texts(payload: &Value) -> Vec<String> {
        payload["messages"]
            .as_array()
            .expect("messages must be array")
            .iter()
            .flat_map(|message| {
                message["content"]
                    .as_array()
                    .expect("content must be array")
            })
            .filter(|block| has_cache_control(block))
            .map(|block| block["text"].as_str().unwrap_or_default().to_string())
            .collect()
    }

    fn count_cache_control(value: &Value) -> usize {
        match value {
            Value::Object(object) => {
                usize::from(object.contains_key("cache_control"))
                    + object.values().map(count_cache_control).sum::<usize>()
            }
            Value::Array(array) => array.iter().map(count_cache_control).sum(),
            _ => 0,
        }
    }

    #[test]
    fn claude_prompt_caching_marks_where_a_trimmed_history_continues_the_previous_one() {
        let modes: [ApplyClaudeCaching; 2] = [
            apply_claude_prompt_caching,
            apply_claude_explicit_prompt_caching,
        ];
        for apply in modes {
            let mut previous = chat_with_note(0, 40, 4);
            let snapshot = apply(&mut previous, None, "5m");
            // Ten messages were cut off the front and two were added, so the note moved down by two.
            let mut current = chat_with_note(10, 42, 4);
            apply(&mut current, Some(&snapshot), "5m");

            // Message 35 came right before the note last time, so the next request reads up to it.
            assert!(marked_message_texts(&current).contains(&"message 35".to_string()));
        }

        let mut previous = chat_with_note(0, 40, 4);
        let snapshot = apply_claude_explicit_prompt_caching(&mut previous, None, "5m");
        let mut current = chat_with_note(10, 42, 4);
        apply_claude_explicit_prompt_caching(&mut current, Some(&snapshot), "5m");
        assert!(marked_message_texts(&current).contains(&"message 41".to_string()));
    }

    #[test]
    fn openai_compatible_prompt_caching_marks_where_a_trimmed_history_continues_the_previous_one() {
        let mut previous = openai_compatible_chat_with_note(0, 40, 4);
        let snapshot = apply_openai_compatible_claude_prompt_caching(&mut previous, None, "5m");
        let mut current = openai_compatible_chat_with_note(10, 42, 4);
        apply_openai_compatible_claude_prompt_caching(&mut current, Some(&snapshot), "5m");

        assert!(marked_message_texts(&current).contains(&"message 35".to_string()));
    }

    #[test]
    fn claude_prompt_caching_never_sends_more_than_four_markers() {
        // A trimmed chat with a note: replies, and twice ten messages cut off the front.
        let windows = [(0, 40), (0, 42), (10, 44), (10, 46), (20, 48)];
        let modes: [(ApplyClaudeCaching, BuildChat, bool); 4] = [
            (apply_claude_prompt_caching, chat_with_note, false),
            (apply_claude_explicit_prompt_caching, chat_with_note, false),
            (apply_claude_explicit_prompt_caching, chat_with_note, true),
            (
                apply_openai_compatible_claude_prompt_caching,
                openai_compatible_chat_with_note,
                false,
            ),
        ];
        for (apply, build_chat, with_tool) in modes {
            let mut snapshot = None;
            for (first, end) in windows {
                let mut payload = build_chat(first, end, 4);
                if with_tool {
                    payload["tools"] =
                        json!([{ "name": "lookup", "input_schema": { "type": "object" } }]);
                }
                let next = apply(&mut payload, snapshot.as_ref(), "5m");
                assert!(
                    count_cache_control(&payload) <= 4,
                    "messages {first}..{end}: {payload}"
                );
                snapshot = Some(next);
            }
        }
    }
}
