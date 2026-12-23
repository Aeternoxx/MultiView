use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Stream {
    pub id: String,
    pub name: String,
    pub url: String,
    pub muted: bool,
    pub volume: u8,
}
impl Default for Stream {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            url: String::new(),
            muted: true,
            volume: 70,
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Library {
    #[cfg(target_os = "linux")]
    pub gsr: crate::gsr::Profile,
    #[cfg(target_os = "linux")]
    pub profiles: std::collections::BTreeMap<String, crate::gsr::Profile>,
    pub compatibility: bool,
    pub fps: u32,
    pub turn_user: String,
    pub turn_password: String,
    pub obs_paths: [PathBuf; 2],
    pub auto_import: bool,
    pub preview_url: String,
    pub stable: bool,
    pub english: bool,
    pub windows: std::collections::HashMap<String, [f32; 4]>,
    pub sizes: std::collections::HashMap<String, f32>,
    pub pins: std::collections::HashSet<String>,
    pub streams: Vec<Stream>,
    pub ice: [String; 2],
    pub software: bool,
}

pub fn directory() -> PathBuf {
    directories::ProjectDirs::from("", "", "MultiView-Beta")
        .unwrap()
        .config_dir()
        .into()
}
impl Library {
    pub fn servers(&self) -> [String; 2] {
        let mut result = self.ice.clone();
        for value in &mut result {
            if let Some((scheme, host)) = value.trim().split_once(':') {
                *value = format!("{scheme}://{}", host.trim_start_matches('/'));
            }
        }
        if !self.turn_user.is_empty()
            && let Ok(mut url) = url::Url::parse(&result[1])
        {
            let _ = url.set_username(&self.turn_user);
            let _ = url.set_password(Some(&self.turn_password));
            result[1] = url.into();
        }
        result
    }
    pub fn load() -> Result<Self> {
        let file = directory().join("library.json");
        if !file.try_exists()? {
            return Ok(Self::default());
        }
        Ok(serde_json::from_slice(&std::fs::read(file)?)?)
    }
    pub fn save(&self) -> Result<()> {
        std::fs::create_dir_all(directory())?;
        let temp = directory().join("library.tmp");
        std::fs::write(&temp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(temp, directory().join("library.json"))?;
        Ok(())
    }
    pub fn insert(&mut self, mut stream: Stream, edit: Option<usize>) -> Result<()> {
        stream.url = stream.url.trim().to_owned();
        let url = url::Url::parse(&stream.url)?;
        ensure!(
            matches!(url.scheme(), "http" | "https") && url.has_host(),
            "Adresse HTTP(S) requise"
        );
        ensure!(
            !self
                .streams
                .iter()
                .enumerate()
                .any(|(i, s)| Some(i) != edit && s.url == stream.url),
            "Adresse déjà enregistrée"
        );
        stream.name = stream.name.trim().to_owned();
        if stream.name.is_empty() {
            stream.name = url.host_str().unwrap().into()
        }
        if let Some(i) = edit {
            self.streams[i] = stream;
        } else {
            if stream.id.is_empty() || self.streams.iter().any(|s| s.id == stream.id) {
                stream.id = (1..)
                    .map(|i| format!("mv-{i}"))
                    .find(|id| self.streams.iter().all(|s| s.id != *id))
                    .unwrap();
            }
            self.streams.push(stream);
        }
        Ok(())
    }
    pub fn import(&mut self, path: &Path) -> Result<usize> {
        let json: serde_json::Value = serde_json::from_slice(&std::fs::read(path)?)?;
        let rows = json["streams"]
            .as_array()
            .or_else(|| json.as_array())
            .ok_or_else(|| anyhow::anyhow!("Bibliothèque invalide"))?;
        let previous = self.streams.len();
        for row in rows {
            let Some(url) = row["url"].as_str() else {
                continue;
            };
            let stream = Stream {
                id: row["id"].as_str().unwrap_or_default().into(),
                name: row["name"].as_str().unwrap_or_default().into(),
                url: url.into(),
                ..Default::default()
            };
            let _ = self.insert(stream, None);
        }
        self.save()?;
        Ok(self.streams.len() - previous)
    }
    pub fn export(&self, path: &Path) -> Result<()> {
        use serde_json::json;
        let streams: Vec<_> = self
            .streams
            .iter()
            .map(|s| json!({"id":s.id,"name":s.name,"url":s.url}))
            .collect();
        std::fs::write(
            path,
            serde_json::to_vec_pretty(&json!({"version":1,"streams":streams}))?,
        )?;
        Ok(())
    }
}
