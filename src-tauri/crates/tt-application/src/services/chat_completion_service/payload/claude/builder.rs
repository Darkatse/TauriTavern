use serde_json::{Map, Number, Value, json};

use crate::errors::ApplicationError;

use super::super::super::model_capabilities::{
    RequestedReasoningEffort, parse_known_reasoning_effort, unsupported_reasoning_effort,
};
use super::super::shared::insert_if_present;
use super::contract::{ClaudeModelContract, ClaudeThinkingMode};
use super::messages::{
    convert_messages, merge_consecutive_messages, move_assistant_images_to_next_user_message,
};
use super::params::{
    has_non_default_temperature, has_non_default_top_k, has_non_default_top_p, value_to_i64,
};
use super::tools::{map_openai_tools_to_claude, map_tool_choice_to_claude};

const CLAUDE_THINKING_MIN_TOKENS: i64 = 1024;
const CLAUDE_THINKING_NON_STREAM_CAP: i64 = 21_333;

pub(super) fn build_claude_payload(
    payload: &Map<String, Value>,
) -> Result<Map<String, Value>, ApplicationError> {
    build_claude_payload_inner(payload, true)
}

pub(super) fn build_claude_payload_passthrough(
    payload: &Map<String, Value>,
) -> Result<Map<String, Value>, ApplicationError> {
    build_claude_payload_inner(payload, false)
}

fn build_claude_payload_inner(
    payload: &Map<String, Value>,
    enforce_contract: bool,
) -> Result<Map<String, Value>, ApplicationError> {
    let model = payload
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            ApplicationError::ValidationError("Claude request is missing model".to_string())
        })?;
    let contract = enforce_contract.then(|| ClaudeModelContract::resolve(model));
    let reasoning_effort = if contract.is_some() {
        parse_claude_reasoning_effort(payload.get("reasoning_effort"))?
    } else {
        None
    };

    // A JSON schema rides on a forced tool call unless the model rejects forced tool choice.
    let native_json_output = contract.is_some_and(|contract| !contract.supports_forced_tool_choice);

    let use_system_prompt = payload
        .get("use_sysprompt")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let (mut messages, system_prompt) =
        convert_messages(payload.get("messages"), use_system_prompt)?;

    let assistant_prefill = payload
        .get("assistant_prefill")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(assistant_prefill) = assistant_prefill {
        messages.push(json!({
            "role": "assistant",
            "content": [
                {
                    "type": "text",
                    "text": assistant_prefill,
                }
            ]
        }));
    }

    move_assistant_images_to_next_user_message(&mut messages);
    merge_consecutive_messages(&mut messages);

    if messages.is_empty() {
        messages.push(json!({
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": "",
                }
            ]
        }));
    }

    let mut max_tokens = payload
        .get("max_tokens")
        .or_else(|| payload.get("max_completion_tokens"))
        .and_then(value_to_i64)
        .unwrap_or(CLAUDE_THINKING_MIN_TOKENS);
    max_tokens = max_tokens.max(1);
    let stream = payload
        .get("stream")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut request = Map::new();
    request.insert("model".to_string(), Value::String(model.to_string()));
    insert_if_present(&mut request, payload, "stream");
    // `speed: "fast"` is Anthropic's fast-mode beta; the HTTP adapter adds the
    // matching `anthropic-beta` value when it sees this field.
    insert_if_present(&mut request, payload, "speed");
    insert_claude_sampling_params(&mut request, payload, contract);

    if let Some(stop) = payload.get("stop").filter(|value| value.is_array()) {
        request.insert("stop_sequences".to_string(), stop.clone());
    }

    if use_system_prompt && !system_prompt.is_empty() {
        request.insert("system".to_string(), Value::Array(system_prompt));
    }

    let mut claude_tools = payload
        .get("tools")
        .map(|tools| map_openai_tools_to_claude(tools, stream))
        .unwrap_or_default();
    if claude_web_search_enabled(payload) {
        claude_tools.insert(
            0,
            json!({
                "type": "web_search_20250305",
                "name": "web_search",
            }),
        );
    }

    let mut output_config = Map::new();
    let mut forced_tool_choice: Option<Value> = None;
    if let Some(json_schema) = payload.get("json_schema").and_then(Value::as_object)
        && let Some(schema_value) = json_schema
            .get("value")
            .cloned()
            .filter(|value| !value.is_null())
    {
        if native_json_output {
            output_config.insert(
                "format".to_string(),
                json!({
                    "type": "json_schema",
                    "schema": schema_value,
                }),
            );
        } else {
            let schema_name = json_schema
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or("response")
                .to_string();

            let mut schema_tool = Map::new();
            schema_tool.insert("name".to_string(), Value::String(schema_name.clone()));
            schema_tool.insert(
                "description".to_string(),
                Value::String("Well-formed JSON object".to_string()),
            );
            schema_tool.insert("input_schema".to_string(), schema_value);
            claude_tools.push(Value::Object(schema_tool));

            forced_tool_choice = Some(json!({
                "type": "tool",
                "name": schema_name,
            }));
        }
    }

    if !claude_tools.is_empty() {
        request.insert("tools".to_string(), Value::Array(claude_tools));

        let tool_choice = match forced_tool_choice {
            Some(choice) => Some(choice),
            None => payload
                .get("tool_choice")
                .map(map_tool_choice_to_claude)
                .transpose()?,
        };
        if let Some(choice) = tool_choice {
            request.insert("tool_choice".to_string(), choice);
        }
    }

    if let Some(contract) = contract {
        match contract.thinking {
            ClaudeThinkingMode::Unsupported => {
                if reasoning_effort.is_some() {
                    return Err(ApplicationError::ValidationError(format!(
                        "Claude model `{model}` does not support reasoning_effort"
                    )));
                }
            }
            ClaudeThinkingMode::Manual => {
                if let Some(reasoning_effort) = reasoning_effort {
                    let budget_tokens =
                        calculate_claude_budget_tokens(reasoning_effort, max_tokens, stream);
                    if max_tokens <= CLAUDE_THINKING_MIN_TOKENS {
                        max_tokens += CLAUDE_THINKING_MIN_TOKENS;
                    }

                    request.insert(
                        "thinking".to_string(),
                        json!({
                            "type": "enabled",
                            "budget_tokens": budget_tokens,
                        }),
                    );
                    request.remove("temperature");
                    request.remove("top_p");
                    request.remove("top_k");
                    if contract.supports_output_effort {
                        output_config.insert(
                            "effort".to_string(),
                            json!(claude_output_effort(reasoning_effort, contract)),
                        );
                    }
                }
            }
            ClaudeThinkingMode::Adaptive => {
                if let Some(reasoning_effort) = reasoning_effort {
                    request.insert(
                        "thinking".to_string(),
                        build_claude_adaptive_thinking(payload),
                    );
                    if contract.supports_output_effort {
                        output_config.insert(
                            "effort".to_string(),
                            json!(claude_output_effort(reasoning_effort, contract)),
                        );
                    }
                } else if contract.thinking_defaults_on
                    && payload
                        .get("include_reasoning")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                {
                    request.insert(
                        "thinking".to_string(),
                        build_claude_adaptive_thinking(payload),
                    );
                }
            }
        }

        if contract.rejects_thinking_after_prompt_change && replays_thinking(&messages) {
            request
                .entry("thinking")
                .or_insert_with(|| build_claude_adaptive_thinking(payload))["block_binding"] =
                json!({ "prefix_mismatch_behavior": "drop_block" });
        }
    } else if let Some(reasoning_effort) = payload.get("reasoning_effort") {
        output_config.insert("effort".to_string(), reasoning_effort.clone());
    }

    if contract.is_some_and(|contract| {
        !contract.supports_assistant_prefill || request.contains_key("thinking")
    }) && let Some(last) = messages.last_mut()
        && last.get("role").and_then(Value::as_str) == Some("assistant")
        && last
            .get("content")
            .and_then(Value::as_array)
            .is_some_and(|blocks| {
                blocks
                    .iter()
                    .all(|block| block.get("type").and_then(Value::as_str) == Some("text"))
            })
    {
        last["role"] = json!("user");
        merge_consecutive_messages(&mut messages);
    }

    if !output_config.is_empty() {
        request.insert("output_config".to_string(), Value::Object(output_config));
    }
    request.insert("messages".to_string(), Value::Array(messages));
    request.insert(
        "max_tokens".to_string(),
        Value::Number(Number::from(max_tokens)),
    );

    Ok(request)
}

fn parse_claude_reasoning_effort(
    value: Option<&Value>,
) -> Result<Option<RequestedReasoningEffort>, ApplicationError> {
    let Some(raw) = value.and_then(Value::as_str) else {
        return Ok(None);
    };

    match parse_known_reasoning_effort(raw, "Claude")? {
        RequestedReasoningEffort::Auto => Ok(None),
        RequestedReasoningEffort::None => Err(unsupported_reasoning_effort("Claude", raw)),
        effort => Ok(Some(effort)),
    }
}

fn calculate_claude_budget_tokens(
    effort: RequestedReasoningEffort,
    max_tokens: i64,
    stream: bool,
) -> i64 {
    let max_tokens = max_tokens.max(0);
    let mut budget_tokens = match effort {
        RequestedReasoningEffort::Minimal => CLAUDE_THINKING_MIN_TOKENS,
        RequestedReasoningEffort::Low => max_tokens.saturating_mul(10) / 100,
        RequestedReasoningEffort::Medium => max_tokens.saturating_mul(25) / 100,
        RequestedReasoningEffort::High => max_tokens.saturating_mul(50) / 100,
        RequestedReasoningEffort::Max | RequestedReasoningEffort::XHigh => {
            max_tokens.saturating_mul(95) / 100
        }
        RequestedReasoningEffort::Auto | RequestedReasoningEffort::None => {
            unreachable!("Claude reasoning parser excludes auto and none")
        }
    };

    budget_tokens = budget_tokens.max(CLAUDE_THINKING_MIN_TOKENS);
    if !stream {
        budget_tokens = budget_tokens.min(CLAUDE_THINKING_NON_STREAM_CAP);
    }

    budget_tokens
}

fn claude_output_effort(
    effort: RequestedReasoningEffort,
    contract: ClaudeModelContract,
) -> &'static str {
    match effort {
        RequestedReasoningEffort::Minimal | RequestedReasoningEffort::Low => "low",
        RequestedReasoningEffort::Medium => "medium",
        RequestedReasoningEffort::High => "high",
        RequestedReasoningEffort::XHigh if contract.supports_xhigh_output_effort => "xhigh",
        RequestedReasoningEffort::XHigh => "high",
        RequestedReasoningEffort::Max => "max",
        RequestedReasoningEffort::Auto | RequestedReasoningEffort::None => {
            unreachable!("Claude reasoning parser excludes auto and none")
        }
    }
}

fn insert_claude_sampling_params(
    request: &mut Map<String, Value>,
    payload: &Map<String, Value>,
    contract: Option<ClaudeModelContract>,
) {
    if contract.is_some_and(|contract| !contract.supports_sampling) {
        return;
    }

    let send_top_p = has_non_default_top_p(payload);
    if has_non_default_temperature(payload)
        && !(send_top_p
            && contract.is_some_and(|contract| contract.sampling_params_mutually_exclusive))
    {
        insert_if_present(request, payload, "temperature");
    }
    if send_top_p {
        insert_if_present(request, payload, "top_p");
    }
    if has_non_default_top_k(payload) {
        insert_if_present(request, payload, "top_k");
    }
}

fn build_claude_adaptive_thinking(payload: &Map<String, Value>) -> Value {
    let display = if payload
        .get("include_reasoning")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        "summarized"
    } else {
        "omitted"
    };

    json!({
        "type": "adaptive",
        "display": display,
    })
}

fn replays_thinking(messages: &[Value]) -> bool {
    messages
        .iter()
        .filter_map(|message| message["content"].as_array())
        .flatten()
        .any(|block| block["type"] == "thinking")
}

fn claude_web_search_enabled(payload: &Map<String, Value>) -> bool {
    if payload.get("enable_web_search").and_then(Value::as_bool) != Some(true) {
        return false;
    }

    match payload
        .get("chat_completion_source")
        .and_then(Value::as_str)
    {
        Some("claude") => true,
        Some("custom") => {
            payload.get("custom_api_format").and_then(Value::as_str) == Some("claude_messages")
        }
        _ => false,
    }
}
