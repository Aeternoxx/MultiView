use anyhow::{bail, Context, Result};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub struct Config {
    pub obs_path: PathBuf,
    pub capture: Value,
    pub video: Video,
    pub audio: Audio,
    pub stream: Stream,
}

#[derive(Deserialize)]
pub struct Video {
    pub base_width: u32,
    pub base_height: u32,
    pub output_width: u32,
    pub output_height: u32,
    pub fps: u32,
    #[serde(default = "one")]
    pub fps_den: u32,
    pub adapter: u32,
    pub renderer: String,
    pub format: String,
    pub color_space: String,
    pub color_range: String,
    pub scale_filter: String,
    pub sdr_white_level: f32,
    pub hdr_nominal_peak_level: f32,
    pub framing: String,
}

#[derive(Deserialize)]
pub struct Audio {
    pub sample_rate: u32,
    pub channels: String,
    pub desktop: String,
    pub desktop_2: String,
    pub microphone: String,
    pub microphone_2: String,
    pub microphone_3: String,
    pub microphone_4: String,
    pub monitoring_device: String,
    pub disable_windows_ducking: bool,
    pub low_latency_buffering: bool,
    #[serde(default)]
    pub source_mix: BTreeMap<String, SourceMix>,
}

#[derive(Deserialize)]
pub struct SourceMix {
    pub volume: f32,
    pub muted: bool,
    pub sync_offset: i64,
    pub mixers: u32,
    #[serde(default)]
    pub filters: Vec<Value>,
}

#[derive(Deserialize)]
pub struct CompositionItem {
    pub name: String,
    pub capture: Value,
    pub transform: Value,
    pub mix: SourceMix,
}

#[derive(Deserialize)]
pub struct Stream {
    pub service: String,
    pub server: String,
    pub bearer_token: String,
    pub layers: u32,
    pub apply_service_settings: bool,
    pub video_encoder: String,
    pub video_settings: Value,
    pub audio_encoder: String,
    pub audio_settings: Value,
    #[serde(default = "one")]
    pub audio_track: u32,
    pub reconnect: bool,
    pub retry_delay_seconds: i32,
    pub max_retries: i32,
    pub delay_enabled: bool,
}

fn one() -> u32 {
    1
}

impl Config {
    pub fn load(path: &Path) -> Result<(Self, Value)> {
        let raw = read_json(path)?;
        let config: Self = serde_json::from_value(raw.clone())?;
        config.validate()?;
        Ok((config, raw))
    }

    pub fn validate(&self) -> Result<()> {
        let v = &self.video;
        if [v.base_width, v.base_height, v.output_width, v.output_height]
            .iter()
            .any(|n| *n == 0 || n % 2 != 0)
            || v.fps == 0
            || v.fps_den == 0
            || v.fps as f64 / v.fps_den as f64 > 240.0
        {
            bail!("Les dimensions doivent être positives et paires, et FPS entre 1 et 240.");
        }
        if v.renderer != "Direct3D 11"
            || v.format != "NV12"
            || !matches!(v.color_space.as_str(), "Rec.601" | "Rec.709" | "sRGB")
            || !matches!(v.color_range.as_str(), "limited" | "full")
            || !matches!(
                v.scale_filter.as_str(),
                "bilinear" | "bicubic" | "lanczos" | "area" | "point"
            )
            || !matches!(v.framing.as_str(), "fill" | "fit")
        {
            bail!("Configuration vidéo non prise en charge.");
        }
        if self.capture_mode() == "composition" {
            self.composition_items()?;
        } else if !valid_capture(&self.capture) {
            bail!("Mode ou cible de capture non pris en charge.");
        }
        let a = &self.audio;
        if a.channels != "stereo" || !matches!(a.sample_rate, 44100 | 48000) {
            bail!("L'audio doit être stéréo à 44,1 ou 48 kHz.");
        }
        let s = &self.stream;
        if s.service != "WHIP"
            || s.layers != 1
            || s.delay_enabled
            || !(s.server.starts_with("https://") || s.server.starts_with("http://"))
            || s.retry_delay_seconds < 1
            || s.max_retries < 0
            || !(1..=6).contains(&s.audio_track)
        {
            bail!("Configuration WHIP invalide (une couche, sans retard, URL HTTP(S)).");
        }
        Ok(())
    }

    pub fn window(&self) -> &str {
        self.capture["window"].as_str().unwrap_or("")
    }

    pub fn capture_mode(&self) -> &'static str {
        match self.capture["capture_mode"].as_str() {
            Some("any_fullscreen") => "any_fullscreen",
            Some("application_fullscreen") => "application_fullscreen",
            Some("application_window") => "application_window",
            Some("display") => "display",
            Some("composition") => "composition",
            _ => "window",
        }
    }

    pub fn source_id(&self) -> &'static str {
        source_id(self.capture_mode())
    }

    pub fn selection_key(&self) -> Option<&'static str> {
        selection_key(self.capture_mode())
    }

    pub fn target(&self) -> &str {
        self.selection_key()
            .and_then(|key| self.capture[key].as_str())
            .unwrap_or("")
    }

    pub fn composition_items(&self) -> Result<Vec<CompositionItem>> {
        let items: Vec<CompositionItem> = serde_json::from_value(self.capture["items"].clone())
            .context("Composition OBS invalide")?;
        if items.len() < 2
            || items
                .iter()
                .any(|item| !valid_capture(&item.capture) || !item.transform.is_object())
        {
            bail!("Composition OBS invalide.");
        }
        Ok(items)
    }
}

fn valid_capture(capture: &Value) -> bool {
    let mode = capture["capture_mode"].as_str().unwrap_or("");
    valid_capture_mode(mode) && selection_key(mode).is_none_or(|key| capture[key].is_string())
}

pub fn selection_key(mode: &str) -> Option<&'static str> {
    match mode {
        "window" | "application_window" => Some("window"),
        "display" => Some("monitor_id"),
        _ => None,
    }
}
pub fn valid_capture_mode(mode: &str) -> bool {
    matches!(
        mode,
        "window" | "any_fullscreen" | "application_window" | "application_fullscreen" | "display"
    )
}

pub fn source_id(mode: &str) -> &'static str {
    match mode {
        "application_window" | "application_fullscreen" => "window_capture",
        "display" => "monitor_capture",
        _ => "game_capture",
    }
}

pub fn change_capture_mode(capture: &mut Value, mode: &str) {
    if capture["capture_mode"] == "composition" {
        *capture = capture["items"][0]["capture"].clone();
    }
    let previous = capture["capture_mode"].as_str().unwrap_or("window");
    if source_id(previous) != source_id(mode) {
        let settings = capture.as_object_mut().unwrap();
        settings.remove("method");
        settings.remove("priority");
        if source_id(mode) == "game_capture" {
            settings.insert("priority".to_owned(), Value::from(2));
        }
    }
    capture["capture_mode"] = Value::String(mode.to_owned());
    for key in ["window", "monitor_id"] {
        if !capture[key].is_string() {
            capture[key] = Value::String(String::new());
        }
    }
}

pub fn lock_config(path: &Path) -> Result<File> {
    let lock_path = path.with_extension("json.lock");
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .with_context(|| format!("Impossible d'ouvrir {}", lock_path.display()))?;
    file.lock()
        .context("Impossible de verrouiller la configuration")?;
    Ok(file)
}

pub fn read_json(path: &Path) -> Result<Value> {
    let content = fs::read_to_string(path)
        .with_context(|| format!("Impossible de lire {}", path.display()))?;
    serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .with_context(|| format!("JSON invalide dans {}", path.display()))
}

pub fn write_json(path: &Path, value: &Value) -> Result<()> {
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serde_json::to_string_pretty(value)? + "\n")?;
    fs::rename(&temp, path).with_context(|| format!("Impossible de remplacer {}", path.display()))
}

pub fn save_capture_setting(path: &Path, raw: &mut Value, key: &str, value: &str) -> Result<()> {
    let _lock = lock_config(path)?;
    let mut latest = read_json(path)?;
    latest["capture"][key] = Value::String(value.to_owned());
    write_json(path, &latest)?;
    *raw = latest;
    Ok(())
}
