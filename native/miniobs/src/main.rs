mod audio;
mod obs;

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use miniobs::{
    config::{lock_config, read_json, save_capture_setting, write_json, Config},
    import_obs,
};
use obs::{find_window, CaptureWindow, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    sync::mpsc,
    time::Duration,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
};

const PREFIX: &str = "MINIOBS_JSON ";

#[derive(Deserialize)]
struct Request {
    id: u64,
    command: String,
    window: Option<String>,
    profile: Option<String>,
    collection: Option<String>,
    scene: Option<String>,
    enabled: Option<bool>,
    mode: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    configured: bool,
    phase: &'static str,
    windows: Vec<CaptureWindow>,
    selected: Option<String>,
    capture_mode: Option<&'static str>,
    capture_override: bool,
    error: Option<String>,
    warning: Option<String>,
    obs_version: Option<String>,
    profile: Option<String>,
    collection: Option<String>,
    scene: Option<String>,
    scene_name: Option<String>,
    profiles: Vec<import_obs::Choice>,
    collections: Vec<import_obs::CollectionChoice>,
    active_profile: Option<String>,
    active_collection: Option<String>,
}

struct Session {
    path: PathBuf,
    obs_config: PathBuf,
    obs_install: PathBuf,
    config: Option<Config>,
    raw: Value,
    engine: Option<Engine>,
    ducking: Option<audio::Ducking>,
    preview_requested: bool,
    state: Snapshot,
}

impl Session {
    fn new(path: PathBuf, obs_config: PathBuf, obs_install: PathBuf) -> Self {
        let mut session = Self {
            path,
            obs_config,
            obs_install,
            config: None,
            raw: json!({}),
            engine: None,
            ducking: None,
            preview_requested: false,
            state: Snapshot {
                configured: false,
                phase: "unconfigured",
                windows: Vec::new(),
                selected: None,
                capture_mode: None,
                capture_override: false,
                error: None,
                warning: None,
                obs_version: None,
                profile: None,
                collection: None,
                scene: None,
                scene_name: None,
                profiles: Vec::new(),
                collections: Vec::new(),
                active_profile: None,
                active_collection: None,
            },
        };
        if session.path.is_file() {
            if let Err(error) = session.load() {
                session.state.phase = "error";
                session.state.error = Some(session.redact(&format!("{error:#}")));
            }
        }
        session
    }

    fn load(&mut self) -> Result<()> {
        let _lock = lock_config(&self.path)?;
        let mut raw = read_json(&self.path)?;
        if !raw.is_object() {
            bail!("Configuration MiniOBS invalide.");
        }
        raw["obs_path"] = json!(self.obs_install);
        // Existing configurations saved the effective mode and window directly.
        // Recover the imported settings when possible while preserving manual edits.
        let migrated = raw.get("capture_override").is_none();
        if migrated {
            if let Ok(original) = self.recover_imported_capture(&raw) {
                raw["capture_override"] = json!(
                    raw["capture"]["capture_mode"] != original["capture_mode"]
                        || raw["capture"]["window"] != original["window"]
                );
                raw["_import"]["capture"] = original;
            } else {
                raw["capture_override"] = json!(true);
            }
        }
        let config: Config = serde_json::from_value(raw.clone())?;
        config.validate()?;
        if migrated {
            write_json(&self.path, &raw)?;
        }
        self.state.profile = raw["_import"]["profile"].as_str().map(str::to_owned);
        self.state.collection = raw["_import"]["collection"].as_str().map(|name| {
            if name.ends_with(".json") {
                name.to_owned()
            } else {
                format!("{name}.json")
            }
        });
        self.state.scene = raw["_import"]["scene"].as_str().map(str::to_owned);
        self.state.scene_name = raw["_import"]["sceneName"].as_str().map(str::to_owned);
        self.state.warning = raw["_import"]["warnings"].as_array().and_then(|warnings| {
            let text = warnings
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("\n");
            (!text.is_empty()).then_some(text)
        });
        self.state.configured = true;
        self.state.capture_mode = Some(config.capture_mode());
        self.state.capture_override = raw["capture_override"] == true;
        self.state.phase = "ready";
        self.config = Some(config);
        self.raw = raw;
        Ok(())
    }

    fn recover_imported_capture(&self, raw: &Value) -> Result<Value> {
        let collection = raw["_import"]["collection"]
            .as_str()
            .context("Réimportez la configuration OBS pour retrouver la capture d'origine.")?;
        let imported = import_obs::capture_from_scene(
            &self.obs_config,
            collection,
            raw["_import"]["scene"].as_str(),
        )?;
        // The former capture controls could only change these two settings.
        let mut original = raw["capture"].clone();
        if !original.is_object() {
            bail!("Configuration de capture MiniOBS invalide.");
        }
        if matches!(
            imported["capture_mode"].as_str(),
            Some("window" | "any_fullscreen")
        ) {
            original["capture_mode"] = imported["capture_mode"].clone();
            original["window"] = imported["window"].clone();
        } else {
            original = imported;
        }
        Ok(original)
    }

    fn set_capture_override(&mut self, enabled: bool) -> Result<()> {
        if self.active() {
            bail!("Arrêtez la diffusion avant de modifier la surcharge de capture.");
        }
        if self.config.is_none() {
            bail!("Importez la configuration OBS.");
        }
        if self.state.capture_override == enabled {
            return Ok(());
        }
        {
            let _lock = lock_config(&self.path)?;
            let mut raw = read_json(&self.path)?;
            raw["obs_path"] = json!(self.obs_install);
            if !enabled {
                let original = if raw["_import"]["capture"].is_object() {
                    raw["_import"]["capture"].clone()
                } else {
                    self.recover_imported_capture(&raw)?
                };
                raw["capture"] = original.clone();
                raw["_import"]["capture"] = original;
            } else if raw["capture"]["capture_mode"] == "composition" {
                let first = raw["capture"]["items"][0].clone();
                raw["audio"]["source_mix"]["capture"] = first["mix"].clone();
                raw["capture"] = first["capture"].clone();
            }
            raw["capture_override"] = json!(enabled);
            let config: Config = serde_json::from_value(raw.clone())?;
            config.validate()?;
            write_json(&self.path, &raw)?;
            self.state.capture_override = enabled;
            self.state.capture_mode = Some(config.capture_mode());
            self.state.selected = None;
            self.config = Some(config);
            self.raw = raw;
        }
        if self.preview_requested {
            if let Some(engine) = self.engine.as_mut() {
                engine.clear();
            }
        }
        self.refresh()
    }

    fn redact(&self, message: &str) -> String {
        let mut result = message.to_owned();
        if let Some(config) = &self.config {
            for value in [&config.stream.server, &config.stream.bearer_token] {
                if !value.is_empty() {
                    result = result.replace(value, "[WHIP]");
                }
            }
        }
        result
    }

    fn active(&self) -> bool {
        matches!(
            self.state.phase,
            "connecting" | "waiting-capture" | "live" | "reconnecting" | "stopping"
        )
    }

    fn ensure_engine(&mut self) -> Result<()> {
        if self.engine.is_none() {
            let config = self
                .config
                .as_ref()
                .context("Importez la configuration OBS.")?;
            let state_path = self.path.with_file_name("state");
            let engine = Engine::new(config, &state_path)?;
            self.state.obs_version = Some(engine.version());
            self.engine = Some(engine);
        }
        Ok(())
    }

    fn refresh_choices(&mut self) -> Result<()> {
        let choices = import_obs::choices(&self.obs_config)?;
        self.state.profiles = choices.profiles;
        self.state.collections = choices.collections;
        self.state.active_profile = Some(choices.active_profile);
        self.state.active_collection = Some(choices.active_collection);
        Ok(())
    }

    fn resolve_target(
        &self,
        config: &Config,
        saved: Option<&str>,
        allow_default: bool,
    ) -> Result<(Vec<CaptureWindow>, Option<String>)> {
        let windows = if let Some(key) = config.selection_key() {
            self.engine
                .as_ref()
                .context("Moteur OBS indisponible.")?
                .targets(config.source_id(), key)?
        } else {
            Vec::new()
        };
        let saved = saved.unwrap_or(config.target());
        let selected = if config.capture_mode() == "display" {
            if saved.is_empty() && allow_default && windows.len() == 1 {
                windows.first()
            } else {
                windows
                    .iter()
                    .find(|target| target.value.eq_ignore_ascii_case(saved))
            }
        } else {
            let priority = config.capture["priority"].as_i64().unwrap_or(
                if config.source_id() == "game_capture" {
                    2
                } else {
                    0
                },
            );
            find_window(&windows, saved, priority)
        }
        .map(|target| target.value.clone());

        Ok((windows, selected))
    }

    fn refresh(&mut self) -> Result<()> {
        let choices = self.refresh_choices();
        if self.config.is_none() {
            return choices;
        }
        if let Err(error) = choices {
            self.state.warning = Some(format!("{error:#}"));
        }
        if self.active() {
            return Ok(());
        }
        self.ensure_engine()?;
        let config = self.config.as_ref().unwrap();
        let (windows, selected) = self.resolve_target(
            config,
            self.state.selected.as_deref(),
            self.state.capture_override,
        )?;
        if selected != self.state.selected && self.preview_requested {
            self.engine.as_mut().unwrap().clear();
        }
        self.state.selected = selected;
        self.state.windows = windows;
        self.state.phase = "ready";
        self.state.error = None;
        self.sync_preview()?;
        Ok(())
    }

    fn select(&mut self, value: &str) -> Result<()> {
        if self.active() {
            bail!("Arrêtez la diffusion avant de changer de capture.");
        }
        if !self.state.capture_override {
            bail!("Activez la surcharge de capture avant de modifier la fenêtre.");
        }
        let key = self
            .config
            .as_ref()
            .and_then(Config::selection_key)
            .context("Sélectionnez un mode de capture manuel.")?;
        self.refresh()?;
        if !self.state.windows.iter().any(|w| w.value == value) {
            bail!("La cible sélectionnée n’est plus disponible.");
        }
        save_capture_setting(&self.path, &mut self.raw, key, value)?;
        self.config.as_mut().unwrap().capture[key] = json!(value);
        self.state.selected = Some(value.to_owned());
        self.state.error = None;
        if self.preview_requested {
            self.engine.as_mut().unwrap().clear();
            self.sync_preview()?;
        }
        Ok(())
    }

    fn set_mode(&mut self, mode: &str) -> Result<()> {
        if self.active() {
            bail!("Arrêtez la diffusion avant de changer de mode de capture.");
        }
        if !self.state.capture_override {
            bail!("Activez la surcharge de capture avant de modifier le mode.");
        }
        if !miniobs::config::valid_capture_mode(mode) {
            bail!("Mode de capture non pris en charge.");
        }
        let config = self
            .config
            .as_mut()
            .context("Importez la configuration OBS.")?;
        if config.capture_mode() == mode {
            return self.refresh();
        }
        {
            let _lock = lock_config(&self.path)?;
            let mut raw = read_json(&self.path)?;
            miniobs::config::change_capture_mode(&mut raw["capture"], mode);
            let updated: Config = serde_json::from_value(raw.clone())?;
            updated.validate()?;
            write_json(&self.path, &raw)?;
            self.raw = raw;
            *config = updated;
        }
        self.state.capture_mode = Some(config.capture_mode());
        self.state.selected = None;
        if self.preview_requested {
            if let Some(engine) = self.engine.as_mut() {
                engine.clear();
            }
        }
        self.refresh()
    }

    fn capture_window(&self) -> Option<&str> {
        match self.state.capture_mode {
            Some("any_fullscreen" | "application_fullscreen" | "composition") => Some(""),
            Some("window" | "application_window" | "display") => self.state.selected.as_deref(),
            _ => None,
        }
    }

    fn start(&mut self) -> Result<()> {
        if self.active() {
            return Ok(());
        }
        self.refresh()?;
        let selected = self
            .capture_window()
            .context("Choisissez une cible de capture disponible.")?
            .to_owned();
        let config = self
            .config
            .as_mut()
            .context("Importez la configuration OBS.")?;
        if self.state.capture_override {
            if let Some(key) = config.selection_key() {
                save_capture_setting(&self.path, &mut self.raw, key, &selected)?;
                config.capture[key] = json!(selected);
            }
        }
        self.state.warning = None;
        if config.audio.disable_windows_ducking {
            match audio::Ducking::disable() {
                Ok(guard) => self.ducking = Some(guard),
                Err(error) => self.state.warning = Some(format!("Atténuation Windows : {error}")),
            }
        }
        let engine = self.engine.as_mut().unwrap();
        if let Err(error) = engine
            .prepare(config, &selected, true)
            .and_then(|_| engine.start())
        {
            engine.clear();
            self.ducking = None;
            return Err(error);
        }
        self.state.phase = "connecting";
        self.state.error = None;
        if let Err(error) = self.sync_preview() {
            self.state.warning = Some(format!("Aperçu : {error:#}"));
        }
        Ok(())
    }

    fn stop(&mut self) {
        if self.active() {
            self.state.phase = "stopping";
            if let Some(engine) = &self.engine {
                engine.stop();
            }
        }
    }

    fn check(&mut self) -> Result<()> {
        if self.active() {
            bail!("Arrêtez la diffusion avant le diagnostic.");
        }
        self.refresh()?;
        let config = self
            .config
            .as_ref()
            .context("Importez la configuration OBS.")?;
        let engine = self.engine.as_mut().context("Moteur OBS indisponible.")?;
        let result = engine
            .prepare(config, "", false)
            .and_then(|_| engine.check_encoders());
        engine.clear();
        result
    }

    fn tick(&mut self) {
        if let Some(engine) = self.engine.as_mut() {
            engine.sync_fullscreen();
        }
        if !self.active() {
            return;
        }
        let Some(engine) = self.engine.as_mut() else {
            return;
        };
        if engine.stopped() {
            let stopping = self.state.phase == "stopping";
            let error = engine.error();
            engine.clear();
            self.ducking = None;
            self.state.phase = if stopping { "ready" } else { "error" };
            self.state.error = if stopping {
                None
            } else if error.is_empty() {
                Some("Diffusion interrompue.".into())
            } else {
                Some(self.redact(&error))
            };
            if let Err(error) = self.sync_preview() {
                self.state.warning = Some(format!("Aperçu : {error:#}"));
            }
        } else if self.state.phase != "stopping" {
            self.state.phase = if engine.reconnecting() {
                "reconnecting"
            } else if engine.bytes() == 0 {
                "connecting"
            } else if engine.captured() {
                "live"
            } else {
                "waiting-capture"
            };
        }
    }

    fn sync_preview(&mut self) -> Result<()> {
        if !self.preview_requested {
            return Ok(());
        }
        let Some(window) = self.capture_window().map(str::to_owned) else {
            return Ok(());
        };
        let active = self.active();
        if self.config.is_none() {
            return Ok(());
        }
        self.ensure_engine()?;
        self.engine
            .as_mut()
            .unwrap()
            .start_preview(self.config.as_ref().unwrap(), &window, active)
    }

    fn preview(&mut self, enabled: bool) -> Result<()> {
        self.preview_requested = enabled;
        if enabled {
            self.sync_preview()
        } else {
            let active = self.active();
            if let Some(engine) = self.engine.as_mut() {
                if active {
                    engine.stop_preview();
                } else {
                    engine.clear();
                }
            }
            Ok(())
        }
    }

    fn switch_scene(&mut self, request: &Request) -> Result<()> {
        if !self.active() || self.state.phase == "stopping" {
            bail!("Aucune diffusion disponible pour le changement de scène.");
        }
        let profile = request.profile.as_deref().context("Profil manquant.")?;
        let collection = request
            .collection
            .as_deref()
            .context("Collection manquante.")?;
        let scene = request.scene.as_deref().context("Scène manquante.")?;
        let value =
            import_obs::live_scene(&self.obs_config, &self.raw, profile, collection, scene)?;
        let config: Config = serde_json::from_value(value.clone())?;
        config.validate()?;
        let (windows, selected) = self.resolve_target(&config, None, false)?;
        let target = if config.selection_key().is_some() {
            selected
                .as_deref()
                .context("Cible de la nouvelle scène indisponible. Scène précédente conservée.")?
        } else {
            ""
        };
        let _lock = lock_config(&self.path)?;
        let path = &self.path;
        self.engine
            .as_mut()
            .context("Moteur OBS indisponible.")?
            .switch_scene(&config, target, || write_json(path, &value))?;
        self.state.collection = Some(collection.to_owned());
        self.state.scene = Some(scene.to_owned());
        self.state.scene_name = value["_import"]["sceneName"].as_str().map(str::to_owned);
        self.state.windows = windows;
        self.state.selected = selected;
        self.state.capture_mode = Some(config.capture_mode());
        self.state.capture_override = false;
        self.state.error = None;
        self.raw = value;
        self.config = Some(config);
        Ok(())
    }

    fn import(
        &mut self,
        profile: Option<&str>,
        collection: Option<&str>,
        scene: Option<&str>,
    ) -> Result<()> {
        let _lock = lock_config(&self.path)?;
        if self.active() {
            bail!("Import complet interdit pendant la diffusion.");
        }
        let old = if self.path.is_file() {
            Some(fs::read(&self.path)?)
        } else {
            None
        };
        let mut seed = if old.is_some() {
            read_json(&self.path)?
        } else {
            json!({"video": {"framing": "fill"}})
        };
        if !seed.is_object() {
            bail!("Configuration MiniOBS invalide.");
        }
        seed["obs_path"] = json!(self.obs_install);
        let preserve_override = self.config.is_some() && self.state.capture_override;
        let overridden_capture = seed["capture"].clone();
        let imported =
            import_obs::import_selected(&self.obs_config, seed, profile, collection, scene)?;
        let mut value = imported.config;
        let original_capture = value["capture"].clone();
        if preserve_override {
            let mode = overridden_capture["capture_mode"]
                .as_str()
                .unwrap_or("window");
            miniobs::config::change_capture_mode(&mut value["capture"], mode);
            for key in ["window", "monitor_id"] {
                if overridden_capture[key].is_string() {
                    value["capture"][key] = overridden_capture[key].clone();
                }
            }
        }
        value["capture_override"] = json!(preserve_override);
        value["_import"] = json!({
            "profile": imported.profile,
            "collection": imported.collection,
            "scene": imported.scene,
            "sceneName": imported.scene_name,
            "capture": original_capture,
            "warnings": imported.warnings
        });
        serde_json::from_value::<Config>(value.clone())?.validate()?;
        replace_config(&self.path, old.as_deref(), &value)?;
        drop(_lock);
        // Apply the saved configuration to this worker as well as future sessions.
        self.engine.take();
        self.state.selected = None;
        self.state.windows.clear();
        self.state.error = None;
        self.load()?;
        self.refresh_choices()?;
        if self.preview_requested {
            self.refresh()?;
        }
        Ok(())
    }
}

fn backup_path(path: &Path, index: usize) -> PathBuf {
    path.with_file_name(format!("config.{index}.json"))
}

fn replace_config(path: &Path, old: Option<&[u8]>, value: &Value) -> Result<()> {
    let staging = path.with_extension("json.update.tmp");
    let backup = path.with_extension("json.backup.tmp");
    fs::write(&staging, serde_json::to_string_pretty(value)? + "\n")?;
    let result = (|| {
        if let Some(bytes) = old {
            fs::write(&backup, bytes)?;
            for index in (0..9).rev() {
                let source = backup_path(path, index);
                if source.is_file() {
                    fs::rename(&source, backup_path(path, index + 1))?;
                }
            }
            fs::rename(&backup, backup_path(path, 0))?;
        }
        fs::rename(&staging, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(staging);
        let _ = fs::remove_file(backup);
    }
    result
}

fn emit(value: Value) -> Result<()> {
    // OBS's own diagnostic output may share stdout. The prefix identifies
    // the protocol messages; native logs are deliberately ignored by Electron.
    let line = format!("{PREFIX}{}\n", serde_json::to_string(&value)?);
    let mut stdout = io::stdout().lock();
    stdout.write_all(line.as_bytes())?;
    stdout.flush()?;
    Ok(())
}

fn pump_messages() {
    // Keep the worker's native thread responsive to messages from OBS plugins.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

fn run() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let path = |name: &str| -> Result<PathBuf> {
        args.windows(2)
            .find(|pair| pair[0] == name)
            .map(|pair| PathBuf::from(&pair[1]))
            .with_context(|| format!("Argument requis : {name}"))
    };
    let mut session = Session::new(
        path("--config")?,
        path("--obs-config")?,
        path("--obs-install")?,
    );
    let (sender, receiver) = mpsc::channel::<Request>();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if let Ok(request) = serde_json::from_str::<Request>(&line) {
                if sender.send(request).is_err() {
                    break;
                }
            }
        }
        // EOF disconnects the channel and releases the engine.
    });
    let mut previous = session.state.clone();
    emit(json!({"type": "state", "state": previous}))?;
    loop {
        pump_messages();
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(request) => {
                let shutdown = request.command == "shutdown";
                let result = match request.command.as_str() {
                    "status" => Ok(()),
                    "refresh" => session.refresh(),
                    "choices" => session.refresh_choices(),
                    "select" => session.select(request.window.as_deref().unwrap_or("")),
                    "mode" => session.set_mode(request.mode.as_deref().unwrap_or("")),
                    "override" => session.set_capture_override(request.enabled.unwrap_or(false)),
                    "start" => session.start(),
                    "check" => session.check(),
                    "stop" => {
                        session.stop();
                        Ok(())
                    }
                    "switchScene" => session.switch_scene(&request),
                    "import" => session.import(
                        request.profile.as_deref(),
                        request.collection.as_deref(),
                        request.scene.as_deref(),
                    ),
                    "preview" => session.preview(request.enabled.unwrap_or(false)),
                    "shutdown" => {
                        session.engine.take();
                        session.ducking.take();
                        Ok(())
                    }
                    _ => Err(anyhow::anyhow!("Commande MiniOBS inconnue.")),
                };
                let error = result
                    .err()
                    .map(|error| session.redact(&format!("{error:#}")));
                if let Some(error) = &error {
                    if !session.active() {
                        session.state.phase = "error";
                    }
                    session.state.error = Some(error.clone());
                }
                emit(
                    json!({"type": "response", "id": request.id, "state": session.state, "error": error}),
                )?;
                if shutdown {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        session.tick();
        if let Some(frame) = session.engine.as_ref().and_then(Engine::preview_frame) {
            emit(json!({"type": "preview", "image": STANDARD.encode(frame)}))?;
        }
        if session.state != previous {
            previous = session.state.clone();
            emit(json!({"type": "state", "state": previous}))?;
        }
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        let _ = emit(json!({"type": "fatal", "error": format!("{error:#}")}));
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an explicitly selected local monitor and a synthetic config"]
    fn display_capture_fallback() -> Result<()> {
        let config_path = PathBuf::from(std::env::var("MV_TEST_CONFIG")?);
        let monitor = std::env::var("MV_TEST_MONITOR")?;
        let mut raw = read_json(&config_path)?;
        raw["stream"]["server"] = json!("http://127.0.0.1:18889/unused/whip");
        raw["stream"]["bearer_token"] = json!("");
        for key in [
            "desktop",
            "desktop_2",
            "microphone",
            "microphone_2",
            "microphone_3",
            "microphone_4",
        ] {
            raw["audio"][key] = json!("disabled");
        }
        raw["capture"] = json!({"capture_mode":"display","monitor_id":monitor,"capture_cursor":false,"method":1});
        let mut config: Config = serde_json::from_value(raw)?;
        config.validate()?;
        let mut engine = Engine::new(&config, &config_path.with_file_name("display-test-state"))?;
        for method in [1, 1, 2] {
            config.capture["method"] = json!(method);
            engine.prepare(&config, &monitor, true)?;
            // No call to Engine::start and no preview callback.
            let start = std::time::Instant::now();
            while !engine.captured() && start.elapsed() < Duration::from_secs(12) {
                pump_messages();
                engine.sync_fullscreen();
                std::thread::sleep(Duration::from_millis(100));
            }
            assert!(
                engine.captured(),
                "Aucune image de l’écran pour la méthode {method}"
            );
            engine.sync_fullscreen();
            println!(
                "Capture écran opérationnelle · méthode initiale {method} · {:?}",
                start.elapsed()
            );
            engine.clear();
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires local MediaMTX on port 18889 and OBS 33"]
    fn live_switch() -> Result<()> {
        let root = std::env::temp_dir().join(format!(
            "mv-scene-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        let profile = root.join("basic/profiles/Test");
        let scenes = root.join("basic/scenes");
        fs::create_dir_all(&profile)?;
        fs::create_dir_all(&scenes)?;
        fs::write(root.join("global.ini"),"[Basic]\nProfileDir=Test\nSceneCollectionFile=A\n[Video]\nRenderer=Direct3D 11\n[Audio]\nDisableAudioDucking=false\n")?;
        fs::write(profile.join("basic.ini"),"[Video]\nBaseCX=640\nBaseCY=360\nOutputCX=640\nOutputCY=360\n[Output]\nMode=Simple\n[SimpleOutput]\nStreamEncoder=x264\n")?;
        write_json(
            &profile.join("service.json"),
            &json!({"type":"whip_custom","settings":{"server":"http://127.0.0.1:18889/scene-test/whip","bearer_token":""}}),
        )?;
        for file in ["A.json", "B.json"] {
            let mut sources = vec![];
            for (name, color) in [("Red", 0xff0000ffu32), ("Green", 0xff00ff00u32)] {
                let target = format!("source-{name}");
                sources.push(json!({"id":"scene","name":name,"uuid":format!("uuid-{name}"),"settings":{"items":[{"name":target,"visible":true}]}}));
                sources.push(
                    json!({"id":"game_capture","name":target,"settings":{"test_color":color}}),
                );
            }
            sources.push(json!({"id":"game_capture","name":"source-Blend","settings":{"test_color":0xff00ff00u32},"filters":[
                {"id":"color_filter","versioned_id":"color_filter_v2","enabled":true,"name":"Opacity","settings":{"opacity":0.5}}
            ]}));
            sources.push(json!({"id":"scene","name":"Mixed","uuid":"uuid-Mixed","settings":{"items":[
                {"name":"source-Red","visible":true,"pos":{"x":0,"y":0},"scale":{"x":1,"y":1}},
                {"name":"source-Blend","visible":true,"pos":{"x":320,"y":0},"scale":{"x":0.5,"y":1}}
            ]}}));
            write_json(
                &scenes.join(file),
                &json!({"current_program_scene":"Red","sources":sources}),
            )?;
        }
        let mut session = Session::new(
            root.join("local.json"),
            root.clone(),
            PathBuf::from(r"C:\Program Files\obs-studio"),
        );
        session.import(Some("Test"), Some("A.json"), Some("uuid-Red"))?;
        assert_eq!(session.state.scene_name.as_deref(), Some("Red"));
        let cfg = session.config.as_ref().unwrap();
        assert_eq!(cfg.stream.server, "http://127.0.0.1:18889/scene-test/whip");
        assert!(!cfg.audio.disable_windows_ducking);
        assert!(session.raw["capture"]["test_color"].is_u64());
        session.start()?;
        session.preview(true)?;
        let wait = |s: &mut Session, channel: usize, previous: u64| -> Result<u64> {
            for _ in 0..150 {
                pump_messages();
                s.tick();
                let engine = s.engine.as_ref().unwrap();
                if engine.stopped() {
                    bail!("Stopped: {:?}", s.state.error);
                }
                if let Some(frame) = engine.preview_frame() {
                    let center = 54 + (frame.len() - 54) / 2 + 4 * 120;
                    if engine.bytes() > previous
                        && frame[center + channel] > 190
                        && frame[center + 3 - channel] < 70
                    {
                        println!(
                            "{} {:?} {} bytes {:?}",
                            s.state.phase,
                            s.state.scene_name,
                            engine.bytes(),
                            &frame[center..center + 3]
                        );
                        return Ok(engine.bytes());
                    }
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            bail!(
                "No matching frame: {:?} bytes {}",
                s.state,
                s.engine.as_ref().unwrap().bytes()
            )
        };
        let request = |profile: &str, file: &str, name: &str| {
            serde_json::from_value::<Request>(json!({"id":1,"command":"switchScene","profile":profile,"collection":file,"scene":format!("uuid-{name}")})).unwrap()
        };
        let bytes = wait(&mut session, 2, 0)?;
        let config = session.config.as_ref().unwrap();
        assert!(session
            .engine
            .as_mut()
            .unwrap()
            .switch_scene(config, "", || bail!("Simulated save failure"))
            .is_err());
        let bytes = wait(&mut session, 2, bytes)?;
        assert!(session
            .switch_scene(&request("Other", "A.json", "Green"))
            .is_err());
        assert!(session
            .switch_scene(&request("Test", "A.json", "Missing"))
            .is_err());
        assert_eq!(session.state.scene_name.as_deref(), Some("Red"));
        session.switch_scene(&request("Test", "A.json", "Green"))?;
        let bytes = wait(&mut session, 1, bytes)?;
        session.switch_scene(&request("Test", "A.json", "Mixed"))?;
        assert_eq!(session.state.capture_mode, Some("composition"));
        let mut mixed_bytes = None;
        for _ in 0..150 {
            pump_messages();
            session.tick();
            let engine = session.engine.as_ref().unwrap();
            assert!(!engine.stopped());
            if let Some(frame) = engine.preview_frame() {
                let width = u32::from_le_bytes(frame[18..22].try_into().unwrap()) as usize;
                let height =
                    i32::from_le_bytes(frame[22..26].try_into().unwrap()).unsigned_abs() as usize;
                let pixel = |x: usize| &frame[54 + (width * (height / 2) + x) * 4..][..3];
                let left = pixel(width / 4);
                let right = pixel(width * 3 / 4);
                if left[2] > 190
                    && left[1] < 70
                    && right[1] > 70
                    && right[2] > 70
                    && right[0] < 70
                    && engine.bytes() > bytes
                {
                    println!(
                        "Composition validée · gauche {left:?} droite {right:?} · {} octets",
                        engine.bytes()
                    );
                    mixed_bytes = Some(engine.bytes());
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(80));
        }
        let bytes =
            mixed_bytes.context("Les deux sources de la composition ne sont pas visibles")?;
        session.switch_scene(&request("Test", "B.json", "Red"))?;
        wait(&mut session, 2, bytes)?;
        assert_eq!(read_json(&session.path)?["_import"]["collection"], "B.json");
        session.stop();
        drop(session);
        fs::remove_dir_all(&root)?;
        Ok(())
    }
}
