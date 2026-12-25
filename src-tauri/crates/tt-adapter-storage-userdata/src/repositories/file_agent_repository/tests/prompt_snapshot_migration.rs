use std::fs;
use std::path::Path;

use serde_json::{Value, json};

use super::super::migrate_agent_prompt_snapshots;

#[test]
fn past_snapshots_lose_only_their_messages_and_are_migrated_once() {
    let temp = tempfile::tempdir().expect("create temp dir");
    let root = temp.path();
    let write = |relative: &str, text: &str| {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    let messages = json!([{ "role": "user", "content": "hello" }]);
    let kept = json!({
        "generationParameters": { "model": "m" },
        "frozenRunInputSnapshot": { "promptInputs": { "messages": messages } }
    });
    let mut stored = kept.clone();
    stored["messages"] = messages.clone();
    let session = "sessions/s/runs/r/input/prompt_snapshot.json";
    let child = "chats/c/runs/r/input/invocations/i/prompt_snapshot.json";
    let legacy = "chats/c/runs/r/input/prompt_snapshot.json";
    let damaged = "chats/c/runs/damaged/input/prompt_snapshot.json";
    write(session, &stored.to_string());
    write(child, &stored.to_string());
    write(
        legacy,
        &json!({ "chatCompletionPayload": { "model": "m", "messages": messages } }).to_string(),
    );
    write(damaged, "{");

    migrate_agent_prompt_snapshots(root).unwrap();
    assert_eq!(read(root, session), kept);
    assert_eq!(read(root, child), kept);
    assert_eq!(
        read(root, legacy),
        json!({ "chatCompletionPayload": { "model": "m" } })
    );
    assert_eq!(fs::read_to_string(root.join(damaged)).unwrap(), "{");

    write(session, &stored.to_string());
    migrate_agent_prompt_snapshots(root).unwrap();
    assert_eq!(read(root, session), stored);
}

fn read(root: &Path, relative: &str) -> Value {
    serde_json::from_slice(&fs::read(root.join(relative)).unwrap()).unwrap()
}
