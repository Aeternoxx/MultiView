use crate::broadcast_log::{BroadcastLog, Shared};
use crate::language::tr;
use crate::library::Library;
use crate::library::directory;
use anyhow::Result;
use base64::Engine;
use eframe::egui;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc,
};

pub struct Broadcast {
    process: Child,
    messages: mpsc::Receiver<Value>,
    preview_frame: std::sync::Arc<std::sync::Mutex<Option<Value>>>,
    state: Value,
    error: String,
    log: Shared,
    exited: bool,
    selection: [String; 3],
    preview: bool,
    image: Option<egui::TextureHandle>,
    capture: String,
    mode: String,
    override_capture: bool,
}

fn log_path() -> std::path::PathBuf {
    directory().join("miniobs.log")
}

pub fn open_log() -> Result<()> {
    Command::new("notepad.exe").arg(log_path()).spawn()?;
    Ok(())
}

fn log_protocol(log: &Shared, value: &Value) {
    let mut log = log.lock().unwrap();
    let state = &value["state"];
    if let Some(phase) = state["phase"].as_str() {
        log.write("MiniOBS", &format!("État : {phase}"));
    }
    if let Some(error) = value["error"].as_str().or_else(|| state["error"].as_str()) {
        log.write("MiniOBS", &format!("Erreur : {error}"));
    }
    if let Some(warning) = state["warning"].as_str() {
        log.write("MiniOBS", &format!("Avertissement : {warning}"));
    }
}

fn choose(items: &Value, candidates: &[&str]) -> String {
    let ids = || {
        items
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["id"].as_str())
    };
    for candidate in candidates {
        if ids().any(|id| id == *candidate) {
            return candidate.to_string();
        }
    }
    ids().next().unwrap_or_default().into()
}

fn choice_label<'a>(items: &'a Value, id: &'a str) -> &'a str {
    items
        .as_array()
        .into_iter()
        .flatten()
        .find(|item| item["id"] == id)
        .and_then(|item| item["label"].as_str())
        .filter(|name| !name.is_empty())
        .unwrap_or(id)
}

fn default_scene(collection: &Value) -> String {
    choose(
        &collection["scenes"],
        &[collection["activeScene"].as_str().unwrap_or_default()],
    )
}

#[test]
fn obs_selection_uses_valid_choices() {
    let collection = json!({"activeScene":"b","scenes":[{"id":"a"},{"id":"b"}]});
    assert_eq!(default_scene(&collection), "b");
    assert_eq!(choose(&collection["scenes"], &["missing"]), "a");
    assert_eq!(choose(&collection["scenes"], &["a", "b"]), "a");
    assert!(default_scene(&Value::Null).is_empty());
    let scenes = json!([{"id":"d34d89cb","label":"Scène 3"}]);
    assert_eq!(choice_label(&scenes, "d34d89cb"), "Scène 3");
    assert_eq!(choice_label(&scenes, "missing"), "missing");
}

impl Broadcast {
    pub fn open(lib: &Library) -> Result<Self> {
        use std::os::windows::process::CommandExt;
        // Keep OBS's executable away from GStreamer's DLLs. Windows searches
        // the executable directory before the OBS DLL directory.
        let worker = std::env::current_exe()?
            .with_file_name("miniobs")
            .join("miniobs-worker.exe");
        std::fs::create_dir_all(directory())?;
        let log = std::sync::Arc::new(std::sync::Mutex::new(BroadcastLog::new(
            log_path(),
            directory().join("miniobs.json"),
        )));
        log.lock().unwrap().write(
            "MultiView",
            concat!("Démarrage MiniOBS · MultiView ", env!("CARGO_PKG_VERSION")),
        );
        let mut process = Command::new(worker)
            .creation_flags(0x08000000)
            .arg("--config")
            .arg(directory().join("miniobs.json"))
            .arg("--obs-config")
            .arg(if lib.obs_paths[0].as_os_str().is_empty() {
                directories::BaseDirs::new()
                    .unwrap()
                    .config_dir()
                    .join("obs-studio")
            } else {
                lib.obs_paths[0].clone()
            })
            .arg("--obs-install")
            .arg(if lib.obs_paths[1].as_os_str().is_empty() {
                std::path::PathBuf::from(r"C:\Program Files\obs-studio")
            } else {
                lib.obs_paths[1].clone()
            })
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .inspect_err(|error| {
                log.lock()
                    .unwrap()
                    .write("MultiView", &format!("Démarrage impossible : {error}"));
            })?;
        let stdout = process.stdout.take().unwrap();
        let stderr = process.stderr.take().unwrap();
        let (sender, messages) = mpsc::channel();
        let preview_frame = std::sync::Arc::new(std::sync::Mutex::new(None));
        let latest = preview_frame.clone();
        let stdout_log = log.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).split(b'\n') {
                let line = match line {
                    Ok(line) => line,
                    Err(error) => {
                        stdout_log
                            .lock()
                            .unwrap()
                            .write("stdout", &error.to_string());
                        break;
                    }
                };
                let line = String::from_utf8_lossy(&line);
                let line = line.trim_end();
                if let Some((native, data)) = line.split_once("MINIOBS_JSON ") {
                    if !native.is_empty() {
                        stdout_log.lock().unwrap().write("OBS", native);
                    }
                    if let Ok(value) = serde_json::from_str::<Value>(data) {
                        if value["type"] == "preview" {
                            *latest.lock().unwrap() = Some(value);
                        } else {
                            log_protocol(&stdout_log, &value);
                            let _ = sender.send(value);
                        }
                    } else {
                        stdout_log
                            .lock()
                            .unwrap()
                            .write("MiniOBS", "Message interne invalide");
                    }
                } else if !line.is_empty() {
                    stdout_log.lock().unwrap().write("OBS", line);
                }
            }
        });
        let stderr_log = log.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).split(b'\n') {
                match line {
                    Ok(line) => stderr_log
                        .lock()
                        .unwrap()
                        .write("stderr", String::from_utf8_lossy(&line).trim_end()),
                    Err(error) => {
                        stderr_log
                            .lock()
                            .unwrap()
                            .write("stderr", &error.to_string());
                        break;
                    }
                }
            }
        });
        let mut obs = Self {
            process,
            messages,
            preview_frame,
            state: Value::Null,
            error: String::new(),
            log,
            exited: false,
            selection: Default::default(),
            preview: false,
            image: None,
            capture: String::new(),
            mode: String::new(),
            override_capture: false,
        };
        obs.send("choices");
        Ok(obs)
    }
    fn send(&mut self, command: &str) {
        self.log
            .lock()
            .unwrap()
            .write("MultiView", &format!("Commande {command}"));
        let mut request = json!({"id":1,"command":command});
        match command {
            "override" => request["enabled"] = json!(self.override_capture),
            "mode" => request["mode"] = json!(self.mode),
            "select" => request["window"] = json!(self.capture),
            "preview" => request["enabled"] = json!(self.preview),
            _ => {}
        }
        if matches!(command, "import" | "switchScene") {
            for (key, value) in ["profile", "collection", "scene"]
                .into_iter()
                .zip(&self.selection)
            {
                if !value.is_empty() {
                    request[key] = json!(value)
                }
            }
        }
        if writeln!(self.process.stdin.as_mut().unwrap(), "{request}").is_err() {
            self.error = "MiniOBS indisponible".into();
            self.log.lock().unwrap().write("MultiView", &self.error);
        }
    }
    pub fn active(&self) -> bool {
        matches!(
            self.state["phase"].as_str(),
            Some("connecting" | "live" | "reconnecting" | "waiting-capture" | "stopping")
        )
    }
    pub fn tick(&mut self, ctx: &egui::Context, visible: bool) {
        if !visible && self.preview {
            self.preview = false;
            self.send("preview");
            self.image = None
        }
        let frame = self
            .preview_frame
            .lock()
            .unwrap()
            .take()
            .filter(|_| self.preview);
        for msg in self.messages.try_iter() {
            if msg["type"] == "fatal" {
                self.error = msg["error"].as_str().unwrap_or("Erreur MiniOBS").to_owned();
            }
            if msg["state"].is_object() {
                self.error.clear();
                self.state = msg["state"].clone();
                let on_air = self.active();
                if on_air {
                    // A rejected switch must keep showing the scene still on air.
                    self.selection = ["profile", "collection", "scene"]
                        .map(|key| self.state[key].as_str().unwrap_or_default().into());
                }
                self.capture = self.state["selected"].as_str().unwrap_or_default().into();
                self.mode = self.state["captureMode"]
                    .as_str()
                    .unwrap_or_default()
                    .into();
                self.override_capture = self.state["captureOverride"].as_bool().unwrap_or_default();
                if on_air {
                    continue;
                }
                for (i, (list, saved, active)) in [
                    ("profiles", "profile", "activeProfile"),
                    ("collections", "collection", "activeCollection"),
                ]
                .into_iter()
                .enumerate()
                {
                    self.selection[i] = choose(
                        &self.state[list],
                        &[
                            &self.selection[i],
                            self.state[saved].as_str().unwrap_or_default(),
                            self.state[active].as_str().unwrap_or_default(),
                        ],
                    );
                }
                if let Some(c) = self.state["collections"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|c| c["id"] == self.selection[1])
                {
                    let saved = if self.state["collection"] == self.selection[1] {
                        self.state["scene"].as_str().unwrap_or_default()
                    } else {
                        ""
                    };
                    self.selection[2] = choose(
                        &c["scenes"],
                        &[&self.selection[2], saved, &default_scene(c)],
                    );
                } else {
                    self.selection[2].clear();
                }
            }
        }
        if !self.exited
            && let Ok(Some(status)) = self.process.try_wait()
        {
            self.exited = true;
            if self.error.is_empty() {
                self.error = self.state["error"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("MiniOBS arrêté ({status})"));
            }
            self.log
                .lock()
                .unwrap()
                .write("MultiView", &format!("MiniOBS arrêté ({status})"));
            self.state = Value::Null;
        }
        if let Some(msg) = frame
            && let Some(encoded) = msg["image"].as_str()
            && let Ok(data) = base64::engine::general_purpose::STANDARD.decode(encoded)
            && let Ok(bitmap) = image::load_from_memory_with_format(&data, image::ImageFormat::Bmp)
        {
            let rgb = bitmap.to_rgb8();
            let frame =
                egui::ColorImage::from_rgb([rgb.width() as usize, rgb.height() as usize], &rgb);
            if let Some(t) = &mut self.image {
                t.set(frame, egui::TextureOptions::LINEAR)
            } else {
                self.image = Some(ctx.load_texture("OBS", frame, egui::TextureOptions::LINEAR))
            }
        }
    }
    pub fn control(&mut self, ui: &mut egui::Ui) {
        let active = self.active();
        let detail = self.state["error"]
            .as_str()
            .or_else(|| (!self.error.is_empty()).then_some(self.error.as_str()))
            .or_else(|| self.state["phase"].as_str())
            .unwrap_or("MiniOBS");
        if ui
            .add_enabled(
                active || self.state["configured"] == true,
                crate::theme::on_air(active),
            )
            .on_hover_text(detail)
            .on_disabled_hover_text(detail)
            .clicked()
        {
            self.send(if active { "stop" } else { "start" })
        }
    }
    pub fn ui(&mut self, ui: &mut egui::Ui, lib: &mut Library) {
        ui.heading(tr("Diffusion OBS Studio 33", "OBS Studio 33 broadcast"));
        if self.state["captureMode"] == "composition" {
            ui.label(tr(
                "Composition OBS · plusieurs captures",
                "OBS composition · multiple captures",
            ));
        }
        ui.label(
            self.state["phase"]
                .as_str()
                .unwrap_or(tr("Chargement…", "Loading…")),
        );
        let before = self.selection.clone();
        let active = self.active();
        let switching = active
            && lib.auto_import
            && self.state["phase"] != "stopping"
            && self.state["profile"] == self.selection[0]
            && !self.selection[0].is_empty();
        if switching && self.override_capture {
            ui.colored_label(
                crate::theme::AMBER,
                tr(
                    "Changer de scène rétablira la capture OBS de cette scène.",
                    "Switching scenes restores the scene’s OBS capture.",
                ),
            );
        }
        for (i, key) in ["profiles", "collections", "scenes"]
            .into_iter()
            .enumerate()
        {
            let list = if i == 2 {
                &self.state["collections"]
                    .as_array()
                    .and_then(|v| v.iter().find(|c| c["id"] == self.selection[1]))
                    .unwrap_or(&Value::Null)["scenes"]
            } else {
                &self.state[key]
            };
            ui.add_enabled_ui(!active || (i > 0 && switching), |ui| {
                egui::ComboBox::from_label(
                    [tr("Profil", "Profile"), "Collection", tr("Scène", "Scene")][i],
                )
                .selected_text(choice_label(list, &self.selection[i]))
                .show_ui(ui, |ui| {
                    for option in list.as_array().into_iter().flatten() {
                        if let Some(id) = option["id"].as_str() {
                            if ui
                                .selectable_value(
                                    &mut self.selection[i],
                                    id.to_owned(),
                                    option["label"].as_str().unwrap_or(id),
                                )
                                .changed()
                                && i == 1
                            {
                                self.selection[2] = default_scene(option);
                            }
                        }
                    }
                });
            });
        }
        if lib.auto_import
            && before != self.selection
            && self.selection.iter().all(|s| !s.is_empty())
        {
            if !active {
                self.send("import");
            } else if switching && before[0] == self.selection[0] {
                self.send("switchScene");
            }
        } else if active && before != self.selection {
            self.selection = before;
            self.error = tr("Aucune scène disponible.", "No scene available.").into();
        }
        ui.horizontal_wrapped(|ui| {
            for (label, cmd) in [
                (tr("Actualiser", "Refresh"), "choices"),
                (tr("Importer", "Import"), "import"),
                (tr("Vérifier", "Check"), "check"),
                (tr("Fenêtres", "Windows"), "refresh"),
            ] {
                if ui
                    .add_enabled(
                        !matches!(cmd, "import" | "check") || !active,
                        egui::Button::new(label),
                    )
                    .clicked()
                {
                    self.send(cmd)
                }
            }
        });
        ui.colored_label(
            crate::theme::RED,
            self.state["error"].as_str().unwrap_or(&self.error),
        );
        if ui.button(tr("Ouvrir les logs", "Open logs")).clicked() {
            if let Err(error) = open_log() {
                self.error = error.to_string();
            }
        }
        if let Some(error) = self.log.lock().unwrap().error() {
            ui.colored_label(
                crate::theme::RED,
                format!(
                    "{} · {error}",
                    tr("Journal indisponible", "Log unavailable")
                ),
            );
        }
        if let Some(warning) = self.state["warning"].as_str() {
            ui.label(warning);
        }
        if ui
            .checkbox(
                &mut lib.auto_import,
                tr(
                    "Importer automatiquement à chaque changement de sélection",
                    "Automatically import selection changes",
                ),
            )
            .changed()
        {
            if let Err(e) = lib.save() {
                self.error = e.to_string()
            }
        }
        ui.add_enabled_ui(!self.active(), |ui| {
            if ui
                .checkbox(
                    &mut self.override_capture,
                    tr("Remplacer la capture OBS", "Override OBS capture"),
                )
                .changed()
            {
                self.send("override")
            }
            if self.override_capture {
                let old = self.mode.clone();
                egui::ComboBox::from_label("Capture")
                    .selected_text(&self.mode)
                    .show_ui(ui, |ui| {
                        for (id, label) in [
                            ("window", tr("Fenêtre", "Window")),
                            ("application_window", "Application"),
                            ("application_fullscreen", tr("Jeu précis", "Specific game")),
                            (
                                "any_fullscreen",
                                tr("Tout jeu plein écran", "Any fullscreen game"),
                            ),
                            ("display", tr("Écran", "Display")),
                        ] {
                            ui.selectable_value(&mut self.mode, id.to_owned(), label);
                        }
                    });
                if self.mode != old {
                    self.send("mode")
                }
                let old = self.capture.clone();
                egui::ComboBox::from_label("Source")
                    .selected_text(&self.capture)
                    .show_ui(ui, |ui| {
                        for option in self.state["windows"].as_array().into_iter().flatten() {
                            if let Some(value) = option["value"].as_str() {
                                ui.selectable_value(
                                    &mut self.capture,
                                    value.to_owned(),
                                    option["label"].as_str().unwrap_or(value),
                                );
                            }
                        }
                    });
                if self.capture != old {
                    self.send("select")
                }
            }
        });
    }
    pub fn preview(&mut self, ui: &mut egui::Ui) {
        ui.heading(tr("Aperçu", "Preview"));
        if ui
            .checkbox(
                &mut self.preview,
                tr("Aperçu local OBS", "Local OBS preview"),
            )
            .changed()
        {
            self.send("preview");
            self.image = None
        }
        if let Some(image) = &self.image {
            ui.add(egui::Image::new(image).max_width(ui.available_width()));
        }
    }
}
impl Drop for Broadcast {
    fn drop(&mut self) {
        self.send("shutdown");
        self.process.stdin.take();
        for _ in 0..60 {
            if self.process.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}
