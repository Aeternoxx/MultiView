use crate::language::tr;
use crate::library::Library;
use eframe::egui;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    process::{Child, Command, Stdio},
};

const OPTIONS: &[(&str, &str)] = &[
    ("k", "h264"),
    ("bm", "cbr"),
    ("q", "6000"),
    ("fm", "vfr"),
    ("f", "60"),
    ("cr", "limited"),
    ("pixfmt", "yuv420"),
    ("tune", "performance"),
    ("encoder", "gpu"),
    ("fallback-cpu-encoding", "no"),
    ("cursor", "yes"),
    ("low-power", "no"),
    ("write-first-frame-ts", "no"),
    ("exclude-metadata", "no"),
    ("restore-portal-session", "no"),
    ("keyint", "2"),
    ("a", "default_output"),
    ("ac", "opus"),
    ("ab", "128"),
    ("s", ""),
    ("ffmpeg-opts", ""),
    ("ffmpeg-video-opts", ""),
    ("ffmpeg-audio-opts", ""),
];
#[derive(Clone, Serialize, Deserialize)]
pub struct Profile {
    pub url: String,
    source: String,
    auth: String,
    options: BTreeMap<String, String>,
}
impl Default for Profile {
    fn default() -> Self {
        Self {
            url: String::new(),
            source: if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                "portal"
            } else {
                "screen"
            }
            .into(),
            auth: String::new(),
            options: OPTIONS
                .iter()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect(),
        }
    }
}
impl Profile {
    fn args(&self, redact: bool) -> Vec<String> {
        let mut args = vec!["-w".into(), self.source.clone()];
        for (key, _) in OPTIONS {
            if let Some(value) = self.options.get(*key).filter(|v| !v.is_empty()) {
                args.push(format!("-{key}"));
                args.push(if redact && key.starts_with("ffmpeg") {
                    "***".into()
                } else {
                    value.clone()
                });
            }
        }
        args.extend([
            "-c".into(),
            "whip".into(),
            "-o".into(),
            if redact {
                "***".into()
            } else {
                self.url.clone()
            },
        ]);
        args
    }
}
#[derive(Default)]
pub struct Recorder {
    process: Option<Child>,
    name: String,
    status: String,
    sources: Vec<(String, String)>,
    devices: Vec<(String, String)>,
}
fn choices(flag: &str) -> Vec<(String, String)> {
    Command::new("gpu-screen-recorder")
        .arg(flag)
        .output()
        .ok()
        .map(|result| {
            String::from_utf8_lossy(&result.stdout)
                .lines()
                .map(|line| {
                    let (id, label) = line.split_once('|').unwrap_or((line, line));
                    (id.into(), label.into())
                })
                .collect()
        })
        .unwrap_or_default()
}
impl Recorder {
    fn stop(&mut self) {
        if let Some(mut child) = self.process.take() {
            let _ = Command::new("kill")
                .args(["-INT", &child.id().to_string()])
                .status();
            for _ in 0..30 {
                if child.try_wait().ok().flatten().is_some() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub fn control(&mut self, ui: &mut egui::Ui, lib: &Library) {
        if let Some(child) = &mut self.process
            && let Ok(Some(exit)) = child.try_wait()
        {
            self.status = format!("GSR · {exit}");
            self.process = None;
        }
        if self.process.is_some() {
            if ui
                .add(crate::theme::on_air(true))
                .on_hover_text("Stop")
                .clicked()
            {
                self.stop()
            }
        } else if ui
            .add(crate::theme::on_air(false))
            .on_hover_text(tr("Diffuser", "Broadcast"))
            .clicked()
        {
            let profile = &lib.gsr;
            if !matches!(url::Url::parse(&profile.url),Ok(url) if matches!(url.scheme(),"http"|"https"))
            {
                self.status = "URL WHIP invalide".into();
                return;
            }
            match Command::new("gpu-screen-recorder")
                .args(profile.args(false))
                .env("GSR_AUTH", &profile.auth)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(child) => {
                    self.process = Some(child);
                    self.status.clear()
                }
                Err(e) => self.status = e.to_string(),
            }
        }
    }
    pub fn ui(&mut self, ui: &mut egui::Ui, lib: &mut Library) {
        ui.heading("GPU Screen Recorder");
        if !self.status.is_empty() {
            ui.label(&self.status);
        }
        ui.horizontal_wrapped(|ui| {
            ui.text_edit_singleline(&mut self.name);
            if ui
                .button(tr("Enregistrer le profil", "Save profile"))
                .clicked()
                && !self.name.trim().is_empty()
            {
                lib.profiles.insert(self.name.clone(), lib.gsr.clone());
            }
            if ui.button(tr("Supprimer", "Remove")).clicked() {
                lib.profiles.remove(&self.name);
            }
            for (name, p) in &lib.profiles {
                if ui.button(name).clicked() {
                    lib.gsr = p.clone();
                    self.name = name.clone()
                }
            }
        });
        let p = &mut lib.gsr;
        ui.label("WHIP");
        ui.text_edit_singleline(&mut p.url);
        ui.label("Token");
        ui.add(egui::TextEdit::singleline(&mut p.auth).password(true));
        if ui
            .button(tr("Actualiser les sources", "Refresh sources"))
            .clicked()
        {
            self.sources = choices("--list-capture-options");
            self.devices = choices("--list-audio-devices");
        }
        for (name, list, target) in [
            ("Source", &self.sources, &mut p.source),
            (
                "Audio",
                &self.devices,
                p.options.entry("a".into()).or_default(),
            ),
        ] {
            egui::ComboBox::from_label(name)
                .selected_text(target.as_str())
                .show_ui(ui, |ui| {
                    for (id, label) in list {
                        ui.selectable_value(target, id.clone(), label);
                    }
                });
            ui.text_edit_singleline(target);
        }
        ui.collapsing(tr("Options GSR", "GSR options"), |ui| {
            for (key, value) in &mut p.options {
                if key != "a" {
                    ui.horizontal(|ui| {
                        ui.label(format!("-{key}"));
                        ui.add(
                            egui::TextEdit::singleline(value).password(key.starts_with("ffmpeg")),
                        );
                    });
                }
            }
        });
        ui.monospace(format!("gpu-screen-recorder {}", p.args(true).join(" ")));
        if ui.button(tr("Enregistrer", "Save")).clicked() {
            self.status = lib.save().err().map(|e| e.to_string()).unwrap_or_default()
        }
    }
}
impl Drop for Recorder {
    fn drop(&mut self) {
        self.stop()
    }
}
