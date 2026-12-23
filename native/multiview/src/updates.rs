use crate::language::tr;
use crate::library::directory;
use anyhow::{Result, ensure};
use eframe::egui;
use semver::Version;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::mpsc,
    time::{Duration, Instant},
};

const API: &str = "https://api.github.com/repos/Aeternoxx/MultiView/releases?per_page=30";
const RELEASES: &str = "https://github.com/Aeternoxx/MultiView/releases/download/";
struct Release {
    version: Version,
    name: String,
    url: String,
    digest: String,
}
fn select(data: &Value, stable: bool) -> Option<Release> {
    data.as_array()?
        .iter()
        .filter_map(|r| {
            let tag = r["tag_name"].as_str()?;
            let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()?;
            if version.major < 2 || !version.build.is_empty() || r["draft"] != false {
                return None;
            }
            let beta = !version.pre.is_empty();
            if beta
                && (stable
                    || version
                        .pre
                        .as_str()
                        .strip_prefix("beta.")?
                        .parse::<u32>()
                        .is_err())
            {
                return None;
            }
            if r["prerelease"] != beta {
                return None;
            }
            let name = if cfg!(windows) {
                format!("MultiView-{version}-setup.exe")
            } else {
                format!("multiview_{version}_amd64.deb")
            };
            let asset = r["assets"].as_array()?.iter().find(|a| a["name"] == name)?;
            let digest = asset["digest"]
                .as_str()?
                .strip_prefix("sha256:")?
                .to_owned();
            let url = format!("{RELEASES}{tag}/{name}");
            Some(Release {
                version,
                name,
                url,
                digest,
            })
        })
        .max_by(|a, b| a.version.cmp(&b.version))
}
fn curl() -> Command {
    let mut cmd = Command::new("curl");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args([
        "-q",
        "--proto",
        "=https",
        "-fsSL",
        "--max-time",
        "180",
        "-A",
        "MultiView-Native",
    ]);
    cmd
}
fn check(stable: bool) -> Result<Option<PathBuf>> {
    let data = curl().arg(API).output()?;
    ensure!(data.status.success(), "GitHub indisponible");
    let Some(release) = select(&serde_json::from_slice(&data.stdout)?, stable) else {
        return Ok(None);
    };
    let current = Version::parse(env!("CARGO_PKG_VERSION"))?;
    if release.version <= current && !(stable && !current.pre.is_empty()) {
        return Ok(None);
    }
    let dest = directory().join(release.name);
    let temp = dest.with_extension("part");
    ensure!(
        curl()
            .arg("-o")
            .arg(&temp)
            .arg(release.url)
            .status()?
            .success(),
        "Téléchargement échoué"
    );
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(&temp)?, &mut hash)?;
    if format!("{:x}", hash.finalize()) != release.digest {
        fs::remove_file(temp)?;
        anyhow::bail!("Somme SHA-256 incorrecte")
    }
    fs::rename(temp, &dest)?;
    Ok(Some(dest))
}

#[derive(Default)]
pub struct Updates {
    last: Option<Instant>,
    pending: Option<mpsc::Receiver<Result<Option<PathBuf>>>>,
    ready: Option<PathBuf>,
    status: String,
}
impl Updates {
    pub fn tick(&mut self, stable: bool) {
        if let Some(rx) = &self.pending
            && let Ok(result) = rx.try_recv()
        {
            self.pending = None;
            self.ready = None;
            self.status = match result {
                Ok(Some(file)) => {
                    self.ready = Some(file);
                    tr("Téléchargement vérifié", "Download verified").into()
                }
                Ok(None) => tr("À jour", "Up to date").into(),
                Err(e) => e.to_string(),
            };
        }
        if self.pending.is_some()
            || self
                .last
                .is_some_and(|t| t.elapsed() < Duration::from_secs(21600))
        {
            return;
        }
        self.last = Some(Instant::now());
        self.status = tr("Vérification…", "Checking…").into();
        let (tx, rx) = mpsc::channel();
        self.pending = Some(rx);
        std::thread::spawn(move || {
            let _ = tx.send(check(stable));
        });
    }
    pub fn settings(&mut self, ui: &mut egui::Ui, stable: &mut bool) -> bool {
        let old = *stable;
        ui.add_enabled_ui(self.pending.is_none(), |ui| {
            ui.horizontal(|ui| {
                ui.selectable_value(stable, true, "Stable");
                ui.selectable_value(stable, false, tr("Bêta", "Beta"));
                if ui.button(tr("Vérifier", "Check")).clicked() || old != *stable {
                    self.last = None;
                    self.ready = None
                }
                ui.label(&self.status);
            });
        });
        *stable != old
    }
    pub fn action(&mut self, ui: &mut egui::Ui) {
        if let Some(file) = &self.ready
            && ui
                .button(format!(
                    "{} {}",
                    tr("Installer", "Install"),
                    file.file_name().unwrap().to_string_lossy()
                ))
                .clicked()
        {
            #[cfg(windows)]
            let launch = Command::new(file).spawn();
            #[cfg(not(windows))]
            let launch = Command::new("xdg-open").arg(file).spawn();
            match launch {
                Ok(_) => ui.ctx().send_viewport_cmd(egui::ViewportCommand::Close),
                Err(e) => self.status = e.to_string(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn channels_require_native_assets() {
        let releases=serde_json::Value::Array(["1.6.2","2.0.0","2.0.1-beta.1"].into_iter().map(|version|{
            let name=if cfg!(windows){format!("MultiView-{version}-setup.exe")}else{format!("multiview_{version}_amd64.deb")};
            serde_json::json!({"tag_name":version,"draft":false,"prerelease":version.contains("beta"),"assets":[{"name":name,"digest":"sha256:test"}]})
        }).collect());
        assert_eq!(
            super::select(&releases, true).unwrap().version.to_string(),
            "2.0.0"
        );
        assert_eq!(
            super::select(&releases, false).unwrap().version.to_string(),
            "2.0.1-beta.1"
        );
    }
}
