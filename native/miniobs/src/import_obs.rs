use crate::config::{read_json, Config};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

struct Ini(HashMap<(String, String), String>);

impl Ini {
    fn read(path: &Path) -> Result<Self> {
        let content = fs::read_to_string(path)
            .with_context(|| format!("Impossible de lire {}", path.display()))?;
        let mut values = HashMap::new();
        let mut section = String::new();
        for line in content.trim_start_matches('\u{feff}').lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
                continue;
            }
            if let Some(name) = line
                .strip_prefix('[')
                .and_then(|line| line.strip_suffix(']'))
            {
                section = name.to_ascii_lowercase();
            } else if let Some((key, value)) = line.split_once('=') {
                // OBS config files escape literal backslashes, including Windows paths.
                values.insert(
                    (section.clone(), key.trim().to_ascii_lowercase()),
                    value.trim().replace("\\\\", "\\"),
                );
            }
        }
        Ok(Self(values))
    }

    fn get(&self, section: &str, key: &str) -> Option<&str> {
        self.0
            .get(&(section.to_ascii_lowercase(), key.to_ascii_lowercase()))
            .map(String::as_str)
    }

    fn text<'a>(&'a self, section: &str, key: &str, default: &'a str) -> &'a str {
        self.get(section, key).unwrap_or(default)
    }

    fn num(&self, section: &str, key: &str, default: u32) -> Result<u32> {
        self.get(section, key)
            .map(|s| {
                s.parse()
                    .with_context(|| format!("Valeur incorrecte : [{section}] {key}"))
            })
            .unwrap_or(Ok(default))
    }

    fn required_num(&self, section: &str, key: &str) -> Result<u32> {
        let value = self
            .get(section, key)
            .with_context(|| format!("Paramètre OBS manquant : [{section}] {key}"))?;
        value
            .parse()
            .with_context(|| format!("Valeur incorrecte : [{section}] {key}"))
    }

    fn flag(&self, section: &str, key: &str, default: bool) -> Result<bool> {
        match self.get(section, key) {
            Some("true" | "1") => Ok(true),
            Some("false" | "0") => Ok(false),
            None => Ok(default),
            _ => bail!("Booléen OBS invalide : [{section}] {key}"),
        }
    }
}

pub struct Import {
    pub config: Value,
    pub profile: String,
    pub collection: String,
    pub scene: String,
    pub scene_name: String,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, serde::Serialize, PartialEq, Eq)]
pub struct Choice {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollectionChoice {
    pub id: String,
    pub label: String,
    pub scenes: Vec<Choice>,
    pub active_scene: Option<String>,
}

pub struct Choices {
    pub profiles: Vec<Choice>,
    pub collections: Vec<CollectionChoice>,
    pub active_profile: String,
    pub active_collection: String,
}

fn scene_id(source: &Value) -> Option<&str> {
    if source["id"] != "scene" {
        return None;
    }
    source["uuid"]
        .as_str()
        .filter(|value| !value.is_empty())
        .or_else(|| source["name"].as_str().filter(|value| !value.is_empty()))
}

fn scene_choices(collection: &Value) -> (Vec<Choice>, Option<String>) {
    let mut scenes: Vec<Choice> = collection["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|source| {
            Some(Choice {
                id: scene_id(source)?.to_owned(),
                label: source["name"].as_str()?.to_owned(),
            })
        })
        .collect();
    if let Some(order) = collection["scene_order"].as_array() {
        scenes.sort_by_key(|scene| {
            order
                .iter()
                .position(|entry| entry["uuid"] == scene.id || entry["name"] == scene.label)
                .unwrap_or(usize::MAX)
        });
    }
    let active = [
        ("current_program_scene_uuid", "current_program_scene"),
        ("current_scene_uuid", "current_scene"),
    ]
    .into_iter()
    .find_map(|(uuid, name)| {
        scenes
            .iter()
            .find(|scene| collection[uuid] == scene.id)
            .or_else(|| scenes.iter().find(|scene| collection[name] == scene.label))
    })
    .or_else(|| scenes.first())
    .map(|scene| scene.id.clone());
    (scenes, active)
}

fn active_value<'a>(user: &'a Ini, global: &'a Ini, key: &str) -> Result<&'a str> {
    user.get("Basic", key)
        .or_else(|| global.get("Basic", key))
        .filter(|value| !value.is_empty())
        .with_context(|| format!("OBS ne désigne pas de valeur active pour {key}"))
}

fn find_active_file(root: &Path, global: &Ini, location: &str, relative: &Path) -> Result<PathBuf> {
    let folder = if location == "Profiles" {
        "profiles"
    } else {
        "scenes"
    };
    let mut candidates = Vec::new();
    if let Some(base) = global.get("Locations", location).filter(|s| !s.is_empty()) {
        let base = PathBuf::from(base);
        candidates.extend([
            base.join("obs-studio/basic").join(folder).join(relative),
            base.join("basic").join(folder).join(relative),
            base.join(folder).join(relative),
            base.join(relative),
        ]);
    }
    candidates.push(root.join("basic").join(folder).join(relative));
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .with_context(|| format!("Fichier OBS actif introuvable : {}", relative.display()))
}

fn choice_directories(root: &Path, global: &Ini, location: &str, folder: &str) -> Vec<PathBuf> {
    let mut directories = Vec::new();
    if let Some(base) = global.get("Locations", location).filter(|s| !s.is_empty()) {
        let base = PathBuf::from(base);
        directories.extend([
            base.join("obs-studio/basic").join(folder),
            base.join("basic").join(folder),
            base.join(folder),
            base,
        ]);
    }
    directories.push(root.join("basic").join(folder));
    directories
}

pub fn choices(root: &Path) -> Result<Choices> {
    let global = Ini::read(&root.join("global.ini"))?;
    let user = if root.join("user.ini").is_file() {
        Ini::read(&root.join("user.ini"))?
    } else {
        Ini(HashMap::new())
    };
    let active_profile = active_value(&user, &global, "ProfileDir")?.to_owned();
    let active_collection = active_value(&user, &global, "SceneCollectionFile")?.to_owned();
    let active_collection = if active_collection.ends_with(".json") {
        active_collection
    } else {
        format!("{active_collection}.json")
    };
    let mut profiles = std::collections::BTreeMap::new();
    let mut collections = std::collections::BTreeMap::new();
    for dir in choice_directories(root, &global, "Profiles", "profiles") {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            if let Ok(ini) = Ini::read(&entry.path().join("basic.ini")) {
                let label = ini.text("General", "Name", &id).to_owned();
                profiles.entry(id).or_insert(label);
            }
        }
    }
    for dir in choice_directories(root, &global, "SceneCollections", "scenes") {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            if !id.ends_with(".json") {
                continue;
            }
            if let Ok(scene) = read_json(&entry.path()) {
                if scene["sources"].is_array() {
                    let label = scene["name"]
                        .as_str()
                        .unwrap_or(id.trim_end_matches(".json"))
                        .to_owned();
                    let (scenes, active_scene) = scene_choices(&scene);
                    collections.entry(id.clone()).or_insert(CollectionChoice {
                        id,
                        label,
                        scenes,
                        active_scene,
                    });
                }
            }
        }
    }
    Ok(Choices {
        profiles: profiles
            .into_iter()
            .map(|(id, label)| Choice { id, label })
            .collect(),
        collections: collections.into_values().collect(),
        active_profile,
        active_collection,
    })
}

fn captures_in_scene<'a>(
    collection: &'a Value,
    scene: &'a Value,
) -> Result<Vec<(&'a Value, &'a Value)>> {
    let sources: Vec<&Value> = ["sources", "groups"]
        .into_iter()
        .filter_map(|key| collection[key].as_array())
        .flatten()
        .collect();
    let mut captures = Vec::new();
    walk_scene(scene, &sources, &mut Vec::new(), &mut captures);
    if captures.is_empty() {
        bail!(
            "La scène sélectionnée doit contenir au moins une capture de jeu, de fenêtre ou d’écran visible."
        );
    }
    Ok(captures)
}

fn walk_scene<'a>(
    scene: &'a Value,
    sources: &[&'a Value],
    parents: &mut Vec<&'a Value>,
    captures: &mut Vec<(&'a Value, &'a Value)>,
) {
    if parents.iter().any(|parent| std::ptr::eq(*parent, scene)) {
        return;
    }
    parents.push(scene);
    if let Some(items) = scene["settings"]["items"].as_array() {
        for item in items {
            if item["visible"] == false || item["group_item_backup"] == true {
                continue;
            }
            let source = sources.iter().copied().find(|source| {
                item["source_uuid"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map_or_else(
                        || source["name"] == item["name"],
                        |uuid| source["uuid"] == uuid,
                    )
            });
            if let Some(source) = source {
                if source["enabled"] == false {
                    continue;
                }
                match source["id"].as_str() {
                    Some("game_capture" | "window_capture" | "monitor_capture") => {
                        captures.push((source, item))
                    }
                    Some("scene" | "group") => walk_scene(source, sources, parents, captures),
                    _ => {}
                }
            }
        }
    }
    parents.pop();
}

fn source_mix(source: &Value) -> Value {
    json!({
        "volume": source["volume"].as_f64().unwrap_or(1.0),
        "muted": source["muted"].as_bool().unwrap_or(false) || source["enabled"] == false,
        "sync_offset": source["sync"].as_i64().unwrap_or(0),
        "mixers": source["mixers"].as_u64().unwrap_or(255)
    })
}

fn imported_filters(source: &Value) -> Vec<Value> {
    source["filters"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|filter| json!({
            "id": filter["versioned_id"].as_str().filter(|id| !id.is_empty())
                .or_else(|| filter["id"].as_str()).unwrap_or(""),
            "name": filter["name"].as_str().unwrap_or("Filtre OBS"),
            "settings": if filter["settings"].is_object() { filter["settings"].clone() } else { json!({}) },
            "enabled": filter["enabled"] != false
        }))
        .collect()
}

fn import_capture_filters(source: &Value, capture: &mut Value) {
    let filters = imported_filters(source);
    if !filters.is_empty() {
        capture["_miniobs_filters"] = json!(filters);
    }
}

fn capture_settings(source: &Value) -> Result<Value> {
    if source["id"] != "game_capture" {
        let mut capture = source["settings"].clone();
        if !capture.is_object() {
            bail!("Paramètres de capture OBS absents");
        }
        let (mode, key) = if source["id"] == "monitor_capture" {
            ("display", "monitor_id")
        } else {
            ("application_window", "window")
        };
        capture["capture_mode"] = json!(mode);
        if capture[key].is_null() {
            capture[key] = json!("");
        }
        import_capture_filters(source, &mut capture);
        return Ok(capture);
    }
    // OBS stores only settings differing from the game-capture module defaults.
    let mut capture = json!({
        "capture_mode": "any_fullscreen",
        "window": "",
        "priority": 2,
        "capture_audio": false,
        "sli_compatibility": false,
        "allow_transparency": false,
        "premultiplied_alpha": false,
        "limit_framerate": false,
        "capture_cursor": true,
        "anti_cheat_hook": true,
        "capture_overlays": false,
        "hook_rate": 1
    });
    let settings = source["settings"]
        .as_object()
        .context("Paramètres de capture OBS absents")?;
    capture.as_object_mut().unwrap().extend(settings.clone());
    if !matches!(
        capture["capture_mode"].as_str(),
        Some("window" | "any_fullscreen")
    ) {
        bail!("La capture de jeu active doit utiliser le mode plein écran ou fenêtre spécifique.");
    }
    import_capture_filters(source, &mut capture);
    Ok(capture)
}

fn composition_settings(scene: &Value, captures: &[(&Value, &Value)]) -> Result<Value> {
    // A group or nested scene has its own coordinate system. Its items
    // cannot be flattened without applying the parent transform.
    let direct = scene["settings"]["items"]
        .as_array()
        .context("Scène OBS invalide")?;
    if captures.iter().any(|(_, item)| {
        !direct
            .iter()
            .any(|root_item| std::ptr::eq(root_item, *item))
    }) {
        bail!("Les compositions avec captures dans des groupes ou des scènes imbriquées ne sont pas encore prises en charge.");
    }
    let mut items = Vec::with_capacity(captures.len());
    for (source, item) in captures {
        items.push(json!({
            "name": source["name"].as_str().unwrap_or("Capture"),
            "capture": capture_settings(source)?,
            "mix": source_mix(source),
            "transform": {
                "pos": item["pos"], "scale": item["scale"], "rot": item["rot"],
                "align": item["align"], "bounds": item["bounds"],
                "bounds_type": item["bounds_type"], "bounds_align": item["bounds_align"],
                "bounds_crop": item["bounds_crop"], "crop_left": item["crop_left"],
                "crop_top": item["crop_top"], "crop_right": item["crop_right"],
                "crop_bottom": item["crop_bottom"], "scale_filter": item["scale_filter"],
                "blend_method": item["blend_method"], "blend_type": item["blend_type"]
            }
        }));
    }
    Ok(json!({"capture_mode":"composition","items":items}))
}

fn import_capture(config: &mut Value, collection: &Value, scene: &Value) -> Result<()> {
    let captures = captures_in_scene(collection, scene)?;
    if captures.len() > 1 {
        config["capture"] = composition_settings(scene, &captures)?;
        return Ok(());
    }
    let (source, item) = captures[0];
    config["capture"] = capture_settings(source)?;
    config["audio"]["source_mix"]["capture"] = source_mix(source);
    let framing = match item["bounds_type"].as_i64() {
        Some(2) => Some("fit"),
        Some(3) => Some("fill"),
        _ => {
            let dimensions = |axis: &str| -> Option<f64> {
                Some(item["scale_ref"][axis].as_f64()? * item["scale"][axis].as_f64()?.abs())
            };
            // Older scene items lack scale_ref; retain MiniOBS's framing in that case.
            let width: Option<f64> = dimensions("x");
            let height: Option<f64> = dimensions("y");
            let canvas_w = config["video"]["base_width"].as_f64().unwrap_or(0.0);
            let canvas_h = config["video"]["base_height"].as_f64().unwrap_or(0.0);
            match (width, height) {
                (Some(w), Some(h)) if w + 1.0 >= canvas_w && h + 1.0 >= canvas_h => Some("fill"),
                (Some(w), Some(h)) if w <= canvas_w + 1.0 && h <= canvas_h + 1.0 => Some("fit"),
                _ => None,
            }
        }
    };
    if let Some(framing) = framing {
        config["video"]["framing"] = json!(framing);
    }
    Ok(())
}

fn import_video(config: &mut Value, ini: &Ini, global: &Ini) -> Result<()> {
    let video = &mut config["video"];
    for (key, obs_key) in [
        ("base_width", "BaseCX"),
        ("base_height", "BaseCY"),
        ("output_width", "OutputCX"),
        ("output_height", "OutputCY"),
    ] {
        video[key] = json!(ini.required_num("Video", obs_key)?);
    }
    let (fps, den) = match ini.num("Video", "FPSType", 0)? {
        0 => match ini.text("Video", "FPSCommon", "30") {
            "23.976" | "23.98" => (24000, 1001),
            "29.97" => (30000, 1001),
            "59.94" => (60000, 1001),
            "119.88" => (120000, 1001),
            value => (value.parse().context("FPS commun OBS invalide")?, 1),
        },
        1 => (ini.required_num("Video", "FPSInt")?, 1),
        2 => (
            ini.required_num("Video", "FPSNum")?,
            ini.required_num("Video", "FPSDen")?,
        ),
        other => bail!("Mode FPS OBS non pris en charge : {other}"),
    };
    video["fps"] = json!(fps);
    video["fps_den"] = json!(den);
    video["adapter"] = json!(ini.num("Video", "AdapterIdx", 0)?);
    video["renderer"] = json!(global.text("Video", "Renderer", "Direct3D 11"));
    video["format"] = json!(ini.text("Video", "ColorFormat", "NV12"));
    video["color_space"] = json!(match ini.text("Video", "ColorSpace", "709") {
        "601" => "Rec.601",
        "709" => "Rec.709",
        "sRGB" => "sRGB",
        value => bail!("Espace colorimétrique OBS non pris en charge : {value}"),
    });
    video["color_range"] = json!(match ini.text("Video", "ColorRange", "Partial") {
        "Partial" => "limited",
        "Full" => "full",
        value => bail!("Gamme de couleurs OBS non prise en charge : {value}"),
    });
    video["scale_filter"] = json!(ini
        .text("Video", "ScaleType", "bicubic")
        .to_ascii_lowercase());
    video["sdr_white_level"] = json!(ini.num("Video", "SdrWhiteLevel", 300)?);
    video["hdr_nominal_peak_level"] = json!(ini.num("Video", "HdrNominalPeakLevel", 1000)?);
    Ok(())
}

fn import_audio(config: &mut Value, ini: &Ini, global: &Ini, collection: &Value) -> Result<()> {
    let audio = &mut config["audio"];
    audio["sample_rate"] = json!(ini.num("Audio", "SampleRate", 48000)?);
    audio["channels"] = json!(ini
        .text("Audio", "ChannelSetup", "Stereo")
        .to_ascii_lowercase());
    audio["monitoring_device"] = json!(ini.text("Audio", "MonitoringDeviceId", "default"));
    audio["disable_windows_ducking"] = json!(global.flag("Audio", "DisableAudioDucking", true)?);
    audio["low_latency_buffering"] = json!(ini.flag("Audio", "LowLatencyAudioBuffering", false)?);
    if let Some(rate) = ini.get("Audio", "MeterDecayRate") {
        audio["meter_decay"] = json!(match rate.parse::<f64>()? {
            n if n >= 20.0 => "fast",
            n if n >= 10.0 => "medium",
            _ => "slow",
        });
    }
    audio["peak_meter"] = json!(if ini.num("Audio", "PeakMeterType", 0)? == 0 {
        "sample_peak"
    } else {
        "true_peak"
    });
    let mut push_to_mute = false;
    let mut push_to_talk = false;
    audio["source_mix"] = json!({});
    for (key, entry) in [
        ("desktop", "DesktopAudioDevice1"),
        ("desktop_2", "DesktopAudioDevice2"),
        ("microphone", "AuxAudioDevice1"),
        ("microphone_2", "AuxAudioDevice2"),
        ("microphone_3", "AuxAudioDevice3"),
        ("microphone_4", "AuxAudioDevice4"),
    ] {
        let source = &collection[entry];
        let device = if source.is_null() || source["enabled"] == false {
            "disabled"
        } else {
            source["settings"]["device_id"]
                .as_str()
                .unwrap_or("default")
        };
        audio[key] = json!(device);
        if !source.is_null() {
            audio["source_mix"][key] = source_mix(source);
            audio["source_mix"][key]["filters"] = json!(imported_filters(source));
            push_to_mute |= source["push-to-mute"] == true;
            push_to_talk |= source["push-to-talk"] == true;
        }
    }
    audio["push_to_mute"] = json!(push_to_mute);
    audio["push_to_talk"] = json!(push_to_talk);
    Ok(())
}

fn simple_encoder(id: &str) -> Result<&'static str> {
    Ok(match id {
        "nvenc" => "obs_nvenc_h264_tex",
        "nvenc_hevc" => "obs_nvenc_hevc_tex",
        "nvenc_av1" => "obs_nvenc_av1_tex",
        "x264" | "x264_lowcpu" => "obs_x264",
        _ => bail!("Encodeur OBS non pris en charge par MiniOBS : {id}"),
    })
}

fn import_stream(
    config: &mut Value,
    ini: &Ini,
    profile: &Path,
    warnings: &mut Vec<String>,
) -> Result<()> {
    let service = read_json(&profile.join("service.json"))?;
    if service["type"] != "whip_custom" {
        bail!("Le service du profil OBS actif doit être WHIP.");
    }
    let stream = &mut config["stream"];
    stream["service"] = json!("WHIP");
    stream["server"] = json!(service["settings"]["server"]
        .as_str()
        .context("Serveur WHIP absent")?);
    stream["bearer_token"] = json!(service["settings"]["bearer_token"].as_str().unwrap_or(""));
    stream["layers"] = json!(ini.num("Stream1", "WHIPSimulcastTotalLayers", 1)?);

    let advanced = ini.text("Output", "Mode", "Simple") == "Advanced";
    if advanced {
        let video = ini.text("AdvOut", "Encoder", "obs_x264");
        if !matches!(
            video,
            "obs_x264"
                | "obs_nvenc_h264_tex"
                | "obs_nvenc_hevc_tex"
                | "obs_nvenc_av1_tex"
                | "jim_nvenc"
                | "jim_hevc_nvenc"
                | "jim_av1_nvenc"
                | "ffmpeg_nvenc"
                | "ffmpeg_hevc_nvenc"
        ) {
            bail!("Encodeur OBS avancé non pris en charge : {video}");
        }
        if ini.flag("AdvOut", "UseRescale", false)? {
            bail!("La mise à l'échelle propre à l'encodeur avancé n'est pas prise en charge.");
        }
        stream["video_encoder"] = json!(video);
        stream["audio_encoder"] = json!(ini.text("AdvOut", "AudioEncoder", "ffmpeg_opus"));
        stream["video_settings"] = read_json(&profile.join("streamEncoder.json"))?;
        let track = ini.num("AdvOut", "TrackIndex", 1)?;
        stream["audio_track"] = json!(track);
        stream["audio_settings"] =
            json!({"bitrate": ini.num("AdvOut", &format!("Track{track}Bitrate"), 160)?});
        stream["apply_service_settings"] =
            json!(ini.flag("AdvOut", "ApplyServiceSettings", true)?);
    } else {
        let encoder = simple_encoder(ini.text("SimpleOutput", "StreamEncoder", "x264"))?;
        let use_advanced = ini.flag("SimpleOutput", "UseAdvanced", false)?;
        let mut video =
            json!({"bitrate": ini.num("SimpleOutput", "VBitrate", 2500)?, "rate_control": "CBR"});
        if encoder == "obs_x264" {
            video["preset"] = json!(if use_advanced {
                ini.text("SimpleOutput", "Preset", "veryfast")
            } else {
                "veryfast"
            });
            video["x264opts"] = json!(if use_advanced {
                ini.text("SimpleOutput", "x264Settings", "")
            } else {
                ""
            });
        } else {
            video["preset2"] = json!(if use_advanced {
                ini.text("SimpleOutput", "NVENCPreset2", "p5")
            } else {
                "p5"
            });
            let custom = ini.text("SimpleOutput", "x264Settings", "");
            if use_advanced && !custom.is_empty() {
                video["opts"] = json!(custom);
            }
        }
        stream["video_encoder"] = json!(encoder);
        stream["video_settings"] = video;
        stream["audio_encoder"] = json!(
            match ini.text("SimpleOutput", "StreamAudioEncoder", "opus") {
                "opus" => "ffmpeg_opus",
                value => bail!("Encodeur audio WHIP non pris en charge : {value}"),
            }
        );
        stream["audio_track"] = json!(1);
        stream["audio_settings"] = json!({"bitrate": ini.num("SimpleOutput", "ABitrate", 160)?});
        stream["apply_service_settings"] =
            json!(!ini.flag("Stream1", "IgnoreRecommended", false)?);
    }
    if stream["audio_encoder"] != "ffmpeg_opus" {
        bail!("Le streaming WHIP de MiniOBS exige Opus.");
    }
    for (key, ini_key, default) in [
        ("reconnect", "Reconnect", true),
        ("delay_enabled", "DelayEnable", false),
        ("preserve_delay_on_reconnect", "DelayPreserve", true),
    ] {
        stream[key] = json!(ini.flag("Output", ini_key, default)?);
    }
    for (key, ini_key, default) in [
        ("retry_delay_seconds", "RetryDelay", 2),
        ("max_retries", "MaxRetries", 25),
        ("delay_seconds", "DelaySec", 20),
    ] {
        stream[key] = json!(ini.num("Output", ini_key, default)?);
    }
    stream["network"] = json!({
        "bind_ip": ini.text("Output", "BindIP", "default"),
        "dynamic_bitrate": ini.flag("Output", "DynamicBitrate", false)?,
        "ip_family": ini.text("Output", "IPFamily", "IPv4+IPv6"),
        "network_optimizations": ini.flag("Output", "NewSocketLoopEnable", false)?,
        "tcp_pacing": ini.flag("Output", "LowLatencyEnable", false)?
    });
    if ini.flag("Stream1", "EnableMultitrackVideo", false)? {
        warnings.push("Le streaming multitrack OBS n'est pas utilisé par MiniOBS.".into());
    }
    Ok(())
}

fn import_reference(config: &mut Value, ini: &Ini, global: &Ini, user: &Ini) -> Result<()> {
    let advanced = ini.text("Output", "Mode", "Simple") == "Advanced";
    let section = if advanced { "AdvOut" } else { "SimpleOutput" };
    let recording = &mut config["recording"];
    recording["directory"] = json!(ini.text(
        section,
        if advanced { "RecFilePath" } else { "FilePath" },
        ""
    ));
    recording["quality"] = json!(match ini.text("SimpleOutput", "RecQuality", "Small") {
        "Small" => "high",
        "HQ" => "indistinguishable",
        "Lossless" => "lossless",
        "Stream" => "same_as_stream",
        value => value,
    });
    recording["format"] = json!(ini.text(section, "RecFormat2", "hybrid_mp4"));
    let encoder = ini.text(section, "RecEncoder", "nvenc");
    recording["video_encoder"] = json!(match encoder {
        "nvenc" => "NVENC H.264",
        "nvenc_hevc" => "NVENC HEVC",
        "nvenc_av1" => "NVENC AV1",
        value => value,
    });
    recording["audio_encoder"] = json!(match ini.text(section, "RecAudioEncoder", "aac") {
        "aac" | "ffmpeg_aac" => "AAC",
        "opus" | "ffmpeg_opus" => "Opus",
        value => value,
    });
    recording["audio_track"] = json!(ini.num(section, "RecTracks", 1)?);
    recording["filename_format"] =
        json!(ini.text("Output", "FilenameFormatting", "%CCYY-%MM-%DD %hh-%mm-%ss"));
    recording["overwrite"] = json!(ini.flag("Output", "OverwriteIfExists", false)?);
    recording["auto_remux_mp4"] = json!(ini.flag("Video", "AutoRemux", false)?);
    recording["replay_buffer"] = json!(ini.flag(section, "RecRB", false)?);
    recording["replay_duration_seconds"] = json!(ini.num(section, "RecRBTime", 20)?);
    recording["replay_memory_mb"] = json!(ini.num(section, "RecRBSize", 512)?);
    recording["replay_prefix"] = json!(ini.text(section, "RecRBPrefix", "Replay"));
    config["advanced"]["process_priority"] = json!(global
        .text("General", "ProcessPriority", "Normal")
        .to_ascii_lowercase());
    config["advanced"]["confirm_on_exit"] = json!(user.flag("General", "ConfirmOnExit", true)?);
    config["advanced"]["browser_hardware_acceleration"] =
        json!(global.flag("General", "BrowserHWAccel", true)?);
    config["advanced"]["hotkey_focus"] =
        json!(
            match user.text("General", "HotkeyFocusType", "NeverDisableHotkeys") {
                "NeverDisableHotkeys" => "never_disable",
                "DisableHotkeysInFocus" => "disable_in_focus",
                "DisableHotkeysOutOfFocus" => "disable_out_of_focus",
                value => value,
            }
        );
    Ok(())
}

fn selected_scene_source<'a>(
    collection: &'a Value,
    selected_scene: Option<&str>,
) -> Result<(&'a Value, Choice)> {
    let (scenes, active_scene) = scene_choices(collection);
    let selected_id = selected_scene
        .or(active_scene.as_deref())
        .context("Aucune scène OBS disponible dans cette collection.")?;
    let selected = scenes
        .into_iter()
        .find(|scene| scene.id == selected_id)
        .context("Scène OBS sélectionnée introuvable dans cette collection.")?;
    let source = collection["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|source| scene_id(source) == Some(selected_id))
        .context("Scène OBS sélectionnée introuvable.")?;
    Ok((source, selected))
}

fn collection_data(root: &Path, collection: &str) -> Result<Value> {
    let global = Ini::read(&root.join("global.ini"))?;
    let filename = if collection.ends_with(".json") {
        collection.to_owned()
    } else {
        format!("{collection}.json")
    };
    if !choices(root)?
        .collections
        .iter()
        .any(|choice| choice.id == filename)
    {
        bail!("Collection OBS indisponible.");
    }
    let data = read_json(&find_active_file(
        root,
        &global,
        "SceneCollections",
        Path::new(&filename),
    )?)?;
    Ok(data)
}

pub fn capture_from_scene(root: &Path, collection: &str, scene: Option<&str>) -> Result<Value> {
    let data = collection_data(root, collection)?;
    let (scene, _) = selected_scene_source(&data, scene)?;
    let captures = captures_in_scene(&data, scene)?;
    if captures.len() > 1 {
        composition_settings(scene, &captures)
    } else {
        capture_settings(captures[0].0)
    }
}

pub fn import(root: &Path, config: Value) -> Result<Import> {
    import_selected(root, config, None, None, None)
}

pub fn import_selected(
    root: &Path,
    mut config: Value,
    profile_id: Option<&str>,
    collection_id: Option<&str>,
    selected_scene: Option<&str>,
) -> Result<Import> {
    let global = Ini::read(&root.join("global.ini"))?;
    let user_path = root.join("user.ini");
    let user = if user_path.is_file() {
        Ini::read(&user_path)?
    } else {
        Ini(HashMap::new())
    };
    let available = choices(root)?;
    let profile = profile_id.unwrap_or(&available.active_profile).to_owned();
    let collection = collection_id
        .unwrap_or(&available.active_collection)
        .to_owned();
    if !available.profiles.iter().any(|choice| choice.id == profile)
        || !available
            .collections
            .iter()
            .any(|choice| choice.id == collection)
    {
        bail!("Profil ou collection OBS indisponible.");
    }
    let profile_file = find_active_file(
        root,
        &global,
        "Profiles",
        &Path::new(&profile).join("basic.ini"),
    )?;
    let scene_file = if collection.ends_with(".json") {
        collection.clone()
    } else {
        format!("{collection}.json")
    };
    let scene_file = find_active_file(root, &global, "SceneCollections", Path::new(&scene_file))?;
    let ini = Ini::read(&profile_file)?;
    let collection_data = read_json(&scene_file)?;
    let (scene, selected) = selected_scene_source(&collection_data, selected_scene)?;
    if !config.is_object() {
        return Err(anyhow!(
            "Le fichier de configuration MiniOBS doit être un objet JSON."
        ));
    }
    let mut warnings = Vec::new();
    import_video(&mut config, &ini, &global)?;
    import_audio(&mut config, &ini, &global, &collection_data)?;
    import_capture(&mut config, &collection_data, scene)?;
    import_stream(
        &mut config,
        &ini,
        profile_file.parent().context("Profil OBS introuvable")?,
        &mut warnings,
    )?;
    import_reference(&mut config, &ini, &global, &user)?;
    let validated: Config = serde_json::from_value(config.clone())?;
    validated
        .validate()
        .context("La configuration OBS active ne peut pas être utilisée par MiniOBS")?;
    Ok(Import {
        config,
        profile,
        collection,
        scene: selected.id.clone(),
        scene_name: selected.label.clone(),
        warnings,
    })
}

/// Change only the scene-dependent fields. Never re-read encoder, WHIP or
/// global audio settings from a profile that may have changed on disk.
pub fn live_scene(
    root: &Path,
    current: &Value,
    profile: &str,
    collection: &str,
    scene: &str,
) -> Result<Value> {
    if profile.is_empty() || current["_import"]["profile"].as_str() != Some(profile) {
        bail!("Impossible de changer de profil pendant la diffusion.");
    }
    let data = collection_data(root, collection)?;
    let (source, selected) = selected_scene_source(&data, Some(scene))?;
    let mut next = current.clone();
    import_capture(&mut next, &data, source)?;
    next["_import"]["capture"] = next["capture"].clone();
    next["_import"]["collection"] = json!(collection);
    next["_import"]["scene"] = json!(selected.id);
    next["_import"]["sceneName"] = json!(selected.label);
    next["capture_override"] = json!(false);
    Ok(next)
}
