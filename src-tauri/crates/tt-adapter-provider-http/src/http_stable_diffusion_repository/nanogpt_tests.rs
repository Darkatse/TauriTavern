use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::TcpListener;

fn request(path: &str, body: Value) -> SdRouteRequest {
    SdRouteRequest {
        path: format!("nanogpt/{path}"),
        body,
        credentials: SdRouteCredentials::NanoGpt {
            api_key: "mock-key".to_string(),
        },
    }
}

async fn mock_response(
    status: u16,
    body: &str,
) -> (String, tokio::task::JoinHandle<(String, Value)>) {
    mock_response_with_headers(status, body, "").await
}

async fn mock_response_with_headers(
    status: u16,
    body: &str,
    headers: &str,
) -> (String, tokio::task::JoinHandle<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/api", listener.local_addr().unwrap());
    let body = body.to_string();
    let headers = headers.to_string();
    let server = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let mut socket = BufReader::new(socket);
        let mut head = String::new();
        let mut length = 0;
        loop {
            let mut line = String::new();
            assert_ne!(socket.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse::<usize>().unwrap();
            }
            head.push_str(&line);
        }
        let mut payload = vec![0; length];
        socket.read_exact(&mut payload).await.unwrap();
        socket
            .get_mut()
            .write_all(
                format!(
                    "HTTP/1.1 {status} Mock\r\n{headers}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let payload = if payload.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&payload).unwrap()
        };
        (head, payload)
    });
    (base, server)
}

#[tokio::test]
async fn nanogpt_does_not_forward_saved_keys_to_redirect_targets() {
    let (target_url, target) = mock_response(200, r#"{"data":[{"b64_json":"aW1hZ2U="}]}"#).await;
    let (base, server) =
        mock_response_with_headers(307, "", &format!("Location: {target_url}\r\n")).await;
    let pool = HttpClientPool::new("test");
    let (_cancel, cancel) = watch::channel(false);
    let result = nanogpt_request(&pool, &request("generate", json!({})), cancel, &base).await;
    target.abort();
    let _ = target.await;
    server.await.unwrap();
    let response = result.unwrap();
    assert_eq!(response.status, 500);
    assert_eq!(response.body, "NanoGPT returned an error (HTTP 307).");
}

#[tokio::test]
async fn nanogpt_catalog_maps_image_models_and_uses_the_saved_key() {
    let (base, server) = mock_response(
        200,
        r#"{"models":{"text":{"chat":{}},"image":{"flux":{"model":"flux","name":"Flux"}}}}"#,
    )
    .await;
    let pool = HttpClientPool::new("test");
    let (_cancel, cancel) = watch::channel(false);
    let response = nanogpt_request(&pool, &request("models", json!({})), cancel, &base)
        .await
        .unwrap();
    let (head, _) = server.await.unwrap();
    assert!(head.starts_with("GET /api/models HTTP/1.1"));
    assert!(
        head.to_ascii_lowercase()
            .contains("x-api-key: mock-key\r\n")
    );
    assert_eq!(response.status, 200);
    assert_eq!(response.body, json!([{ "value": "flux", "text": "Flux" }]));
}

#[tokio::test]
async fn nanogpt_generation_preserves_the_sillytavern_payload_and_returns_base64() {
    let (base, server) = mock_response(200, r#"{"data":[{"b64_json":"aW1hZ2U="}]}"#).await;
    let payload = json!({
        "model": "flux", "prompt": "a landscape", "negative_prompt": "blur",
        "num_steps": 20, "scale": 7.5, "width": 1024, "height": 768,
        "resolution": "1024x768", "showExplicitContent": true, "nImages": 1,
    });
    let pool = HttpClientPool::new("test");
    let (_cancel, cancel) = watch::channel(false);
    let response = nanogpt_request(&pool, &request("generate", payload.clone()), cancel, &base)
        .await
        .unwrap();
    let (head, received) = server.await.unwrap();
    assert!(head.starts_with("POST /api/generate-image HTTP/1.1"));
    assert!(
        head.to_ascii_lowercase()
            .contains("x-api-key: mock-key\r\n")
    );
    assert!(
        head.to_ascii_lowercase()
            .contains("content-type: application/json\r\n")
    );
    assert_eq!(received, payload);
    assert_eq!(response.status, 200);
    assert_eq!(response.body, json!({ "image": "aW1hZ2U=" }));
}

#[tokio::test]
async fn nanogpt_rejects_provider_errors_and_missing_image_data() {
    for (path, status, body) in [
        (
            "generate",
            401,
            r#"{"error":"mock-key and private prompt"}"#,
        ),
        ("generate", 200, r#"{"data":[]}"#),
        (
            "generate",
            200,
            r#"{"data":[{"url":"https://example.test/image"}]}"#,
        ),
        ("models", 200, r#"{"models":{"text":{}}}"#),
        ("models", 200, r#"{"models":{"image":{"broken":{}}}}"#),
    ] {
        let (base, server) = mock_response(status, body).await;
        let pool = HttpClientPool::new("test");
        let (_cancel, cancel) = watch::channel(false);
        let response = nanogpt_request(&pool, &request(path, json!({})), cancel, &base)
            .await
            .unwrap();
        server.await.unwrap();
        assert_eq!(response.status, 500);
        assert!(!response.body.to_string().contains("mock-key"));
        assert!(!response.body.to_string().contains("private prompt"));
    }
}

#[tokio::test]
async fn nanogpt_cancels_while_waiting_for_headers_or_body() {
    for send_headers in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api", listener.local_addr().unwrap());
        let (ready, waiting) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0; 4096];
            assert_ne!(socket.read(&mut buffer).await.unwrap(), 0);
            if send_headers {
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{")
                    .await
                    .unwrap();
            }
            ready.send(()).unwrap();
            // Hold the response open until cancellation drops the client's connection.
            loop {
                match socket.read(&mut buffer).await {
                    Ok(0) => break,
                    Ok(_) => continue,
                    Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => break,
                    Err(error) => panic!("read cancelled connection: {error}"),
                }
            }
        });
        let (cancel, receiver) = watch::channel(false);
        let operation = tokio::spawn(async move {
            let pool = HttpClientPool::new("test");
            nanogpt_request(&pool, &request("generate", json!({})), receiver, &base).await
        });
        waiting.await.unwrap();
        cancel.send(true).unwrap();
        let error = operation.await.unwrap().unwrap_err();
        assert_eq!(
            error.to_string(),
            DomainError::generation_cancelled_by_user().to_string()
        );
        tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .unwrap()
            .unwrap();
    }
}

#[tokio::test]
async fn nanogpt_missing_keys_and_prior_cancellation_do_not_contact_the_provider() {
    let pool = HttpClientPool::new("test");
    let mut request = request("generate", json!({}));
    let (_cancel, receiver) = watch::channel(true);
    let error = nanogpt_request(&pool, &request, receiver, "http://127.0.0.1:9/api")
        .await
        .unwrap_err();
    assert_eq!(
        error.to_string(),
        DomainError::generation_cancelled_by_user().to_string()
    );
    request.credentials = SdRouteCredentials::None;
    let (_cancel, receiver) = watch::channel(false);
    let response = nanogpt_request(&pool, &request, receiver, "http://127.0.0.1:9/api")
        .await
        .unwrap();
    assert_eq!(response.status, 400);
}
