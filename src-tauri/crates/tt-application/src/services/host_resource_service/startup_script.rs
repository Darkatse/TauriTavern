use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use http::header::{CONTENT_LENGTH, CONTENT_TYPE};
use http::{HeaderValue, Method, Request, StatusCode};

use super::{HostResourceResponse, HostResourceService, response};
use crate::errors::ApplicationError;

/// One immutable source per main page. A settings save or a memory warning can
/// invalidate the settings aggregate, but must never invalidate a live getter.
#[derive(Default)]
pub(super) struct StartupScripts(Mutex<Page>);

#[derive(Default)]
struct Page {
    generation: u64,
    scripts: Option<HashMap<String, Arc<Vec<u8>>>>,
}

impl HostResourceService {
    pub fn clear_startup_scripts(&self) {
        let mut page = self.startup_scripts.0.lock().expect("startup scripts");
        page.generation = page.generation.wrapping_add(1);
        page.scripts = None;
    }

    pub(crate) fn startup_page(&self) -> u64 {
        self.startup_scripts
            .0
            .lock()
            .expect("startup scripts")
            .generation
    }

    pub(crate) fn publish_startup_scripts(
        &self,
        generation: u64,
        scripts: HashMap<String, Vec<u8>>,
    ) -> Result<(), ApplicationError> {
        let mut page = self.startup_scripts.0.lock().expect("startup scripts");
        if page.generation != generation || page.scripts.is_some() {
            return Err(ApplicationError::Conflict(
                "Startup settings page changed or already loaded".into(),
            ));
        }
        page.scripts = Some(
            scripts
                .into_iter()
                .map(|(key, bytes)| (key, Arc::new(bytes)))
                .collect(),
        );
        Ok(())
    }

    pub(crate) fn startup_script(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        self.startup_scripts.lookup(key)
    }
}

impl StartupScripts {
    fn lookup(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        let page = self.0.lock().expect("startup scripts");
        page.scripts.as_ref()?.get(key).cloned()
    }

    pub(super) fn serve(&self, request: &Request<Vec<u8>>) -> HostResourceResponse {
        // Keep capabilities out of URLs and logs. The IPC response issues the keys.
        let missing = || response::error(StatusCode::NOT_FOUND, "Unknown script resource");
        let Some(key) = request
            .headers()
            .get("x-tauritavern-script")
            .and_then(|v| v.to_str().ok())
        else {
            return missing();
        };
        let bytes = match *request.method() {
            Method::GET if key == "probe" => br#""tt-script-v1""#.to_vec(),
            Method::GET => {
                let Some(bytes) = self.lookup(key) else {
                    return missing();
                };
                bytes.as_ref().clone()
            }
            Method::DELETE => {
                // A replacement can release the source after all captured saves finish.
                let mut page = self.0.lock().expect("startup scripts");
                if let Some(scripts) = &mut page.scripts {
                    scripts.remove(key);
                }
                return response::no_content("GET, DELETE");
            }
            _ => return response::method_not_allowed("GET, DELETE"),
        };
        let length = bytes.len();
        let mut result = response::base_response(StatusCode::OK, bytes);
        result.headers_mut().insert(
            "x-tauritavern-script",
            request.headers()["x-tauritavern-script"].clone(),
        );
        result.headers_mut().insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
        result
            .headers_mut()
            .insert(CONTENT_LENGTH, HeaderValue::from(length));
        result.headers_mut().insert(
            "x-content-type-options",
            HeaderValue::from_static("nosniff"),
        );
        result
    }
}
