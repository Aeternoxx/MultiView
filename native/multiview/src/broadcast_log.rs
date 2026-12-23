use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};
use windows_sys::Win32::{Foundation::SYSTEMTIME, System::SystemInformation::GetLocalTime};

const MAX_BYTES: u64 = 5 * 1024 * 1024;
pub type Shared = Arc<Mutex<BroadcastLog>>;

pub struct BroadcastLog {
    path: PathBuf,
    config: PathBuf,
    modified: Option<SystemTime>,
    secrets: Vec<String>,
    error: Option<String>,
}

impl BroadcastLog {
    pub fn new(path: PathBuf, config: PathBuf) -> Self {
        Self {
            path,
            config,
            modified: None,
            secrets: Vec::new(),
            error: None,
        }
    }

    pub fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }

    fn refresh_secrets(&mut self) {
        let modified = fs::metadata(&self.config).and_then(|m| m.modified()).ok();
        if modified.is_some() && self.modified == modified {
            return;
        }
        if let Ok(bytes) = fs::read(&self.config)
            && let Ok(config) = serde_json::from_slice::<Value>(&bytes)
        {
            self.modified = modified;
            // Retain previous credentials during a configuration change, in
            // case OBS still emits diagnostics for the previous session.
            for key in ["server", "bearer_token"] {
                if let Some(secret) = config["stream"][key].as_str()
                    && !secret.is_empty()
                    && !self.secrets.iter().any(|known| known == secret)
                {
                    self.secrets.push(secret.to_owned());
                }
            }
        }
    }

    pub fn write(&mut self, source: &str, message: &str) {
        self.refresh_secrets();
        let message = redact(message, &self.secrets);
        let result = append(
            &self.path,
            MAX_BYTES,
            &format!("{} [{source}] {message}\n", timestamp()),
        );
        self.error = result.err().map(|error| error.to_string());
    }
}

fn timestamp() -> String {
    let mut time = SYSTEMTIME::default();
    unsafe { GetLocalTime(&mut time) };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}",
        time.wYear,
        time.wMonth,
        time.wDay,
        time.wHour,
        time.wMinute,
        time.wSecond,
        time.wMilliseconds
    )
}

fn append(path: &Path, max_bytes: u64, message: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let len = match fs::metadata(path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error),
    };
    if len > 0 && len.saturating_add(message.len() as u64) > max_bytes {
        fs::rename(path, path.with_extension("log.1"))?;
    }
    // Close after each line so a crash leaves completed lines available and
    // the file can be read by the user's text editor while broadcasting.
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(message.as_bytes())
}

fn redact(message: &str, secrets: &[String]) -> String {
    let mut result = message.to_owned();
    let lower = result.to_ascii_lowercase();
    if ["authorization:", "bearer ", "bearer_token", "bearer token"]
        .iter()
        .any(|key| lower.contains(key))
    {
        return "[en-tête ou identifiant d’authentification masqué]".into();
    }
    // Native WHIP diagnostics can contain resource URLs returned by the
    // remote service, including query parameters and session identifiers.
    let mut offset = 0;
    while let Some(start) = result[offset..].to_ascii_lowercase().find("http") {
        let start = offset + start;
        let rest = &result[start..];
        if !rest.to_ascii_lowercase().starts_with("http://")
            && !rest.to_ascii_lowercase().starts_with("https://")
        {
            offset = start + 4;
            continue;
        }
        let end = rest
            .find(char::is_whitespace)
            .map_or(result.len(), |end| start + end);
        result.replace_range(start..end, "[URL]");
        offset = start + 5;
    }
    for secret in secrets {
        result = result.replace(secret, "[WHIP]");
    }
    result
}

#[test]
fn log_masks_credentials_and_rotates() {
    let secrets = vec!["secret-token".to_owned()];
    assert_eq!(redact("Error secret-token", &secrets), "Error [WHIP]");
    assert_eq!(
        redact(
            "WHIP resource https://example.com/whip?token=private ok",
            &secrets
        ),
        "WHIP resource [URL] ok"
    );
    assert!(!redact("Authorization: Bearer private", &secrets).contains("private"));
    let dir = std::env::temp_dir().join(format!("multiview-log-test-{}", std::process::id()));
    let path = dir.join("miniobs.log");
    append(&path, 12, "first\n").unwrap();
    append(&path, 12, "second\n").unwrap();
    append(&path, 12, "third!!\n").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "third!!\n");
    assert_eq!(
        fs::read_to_string(path.with_extension("log.1")).unwrap(),
        "second\n"
    );
    let config = dir.join("config.json");
    fs::write(
        &config,
        r#"{"stream":{"server":"https://test.local/whip","bearer_token":"fixture-secret"}}"#,
    )
    .unwrap();
    let mut log = BroadcastLog::new(path.clone(), config.clone());
    log.write(
        "OBS",
        "Connection failed: fixture-secret https://test.local/whip/session",
    );
    let contents = fs::read_to_string(&path).unwrap();
    assert!(contents.contains("[OBS] Connection failed: [WHIP] [URL]"));
    assert!(!contents.contains("fixture-secret"));
    assert!(log.error().is_none());
    fs::remove_file(config).unwrap();
    fs::remove_file(path).unwrap();
    fs::remove_file(dir.join("miniobs.log.1")).unwrap();
    fs::remove_dir(dir).unwrap();
}
