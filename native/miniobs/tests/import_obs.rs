use miniobs::{
    config::{read_json, save_capture_setting, Config},
    import_obs,
};
use serde_json::json;
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("miniobs-import-{}-{nonce}", std::process::id()));
        fs::create_dir_all(path.join("basic/profiles/Test")).unwrap();
        fs::create_dir_all(path.join("basic/scenes")).unwrap();
        fs::write(
            path.join("global.ini"),
            "[Basic]\nProfileDir=Test\nSceneCollectionFile=Game\n[Video]\nRenderer=Direct3D 11\n",
        )
        .unwrap();
        fs::write(path.join("basic/profiles/Test/basic.ini"), "[Video]\nBaseCX=1920\nBaseCY=1080\nOutputCX=1280\nOutputCY=720\n[Output]\nMode=Simple\n[SimpleOutput]\nStreamEncoder=x264\n").unwrap();
        fs::write(
            path.join("basic/profiles/Test/service.json"),
            serde_json::to_string(&json!({
                "type": "whip_custom",
                "settings": {"server": "http://127.0.0.1:8889/test/whip", "bearer_token": ""}
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(path.join("basic/scenes/Game.json"), serde_json::to_string(&json!({
            "current_program_scene": "Game",
            "sources": [
                {"id": "scene", "name": "Game", "settings": {"items": [{"name": "Capture", "visible": true, "bounds_type": 2}]}},
                {"id": "game_capture", "name": "Capture", "settings": {"capture_mode": "window", "window": "Game:Class:game.exe"}}
            ]
        })).unwrap()).unwrap();
        Self(path)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        assert!(self.0.starts_with(std::env::temp_dir()));
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn imports_a_clean_config_from_a_custom_obs_folder() {
    let fixture = Fixture::new();
    let imported = import_obs::import(
        &fixture.0,
        json!({
            "obs_path": "C:/Custom/OBS",
            "video": {"framing": "fill"}
        }),
    )
    .unwrap();
    let config: Config = serde_json::from_value(imported.config).unwrap();
    config.validate().unwrap();
    assert_eq!(config.obs_path, PathBuf::from("C:/Custom/OBS"));
    assert_eq!(config.window(), "Game:Class:game.exe");
    assert_eq!(config.capture_mode(), "window");
    assert_eq!(config.video.output_width, 1280);
    assert_eq!(imported.profile, "Test");
    assert_eq!(imported.collection, "Game.json");
}

#[test]
fn imports_the_default_fullscreen_capture_without_a_window() {
    let fixture = Fixture::new();
    let scene_path = fixture.0.join("basic/scenes/Game.json");
    let mut scene = read_json(&scene_path).unwrap();
    scene["sources"][1]["settings"] = json!({"capture_audio": true});
    fs::write(&scene_path, serde_json::to_vec(&scene).unwrap()).unwrap();

    let imported = import_obs::import(
        &fixture.0,
        json!({"obs_path": "C:/Custom/OBS", "video": {"framing": "fill"}}),
    )
    .unwrap();
    let config: Config = serde_json::from_value(imported.config).unwrap();
    config.validate().unwrap();
    assert_eq!(config.capture_mode(), "any_fullscreen");
    assert_eq!(config.window(), "");
    assert_eq!(config.capture["capture_audio"], true);
}

#[test]
fn saves_the_capture_mode_without_losing_the_selected_window() {
    let fixture = Fixture::new();
    let mut raw = import_obs::import(
        &fixture.0,
        json!({"obs_path": "C:/Custom/OBS", "video": {"framing": "fill"}}),
    )
    .unwrap()
    .config;
    let path = fixture.0.join("config.json");
    fs::write(&path, serde_json::to_vec(&raw).unwrap()).unwrap();

    for mode in ["any_fullscreen", "window"] {
        save_capture_setting(&path, &mut raw, "capture_mode", mode).unwrap();
        let (config, persisted) = Config::load(&path).unwrap();
        assert_eq!(config.capture_mode(), mode);
        assert_eq!(config.window(), "Game:Class:game.exe");
        assert_eq!(raw, persisted);
    }
}

#[test]
fn lists_and_imports_non_active_profiles_and_collections() {
    let fixture = Fixture::new();
    let second = fixture.0.join("basic/profiles/Second");
    fs::create_dir(&second).unwrap();
    let original = fixture.0.join("basic/profiles/Test");
    let ini = fs::read_to_string(original.join("basic.ini")).unwrap();
    fs::write(
        second.join("basic.ini"),
        format!(
            "[General]\nName=Second profile\n{}",
            ini.replace("OutputCX=1280", "OutputCX=960")
        ),
    )
    .unwrap();
    fs::copy(original.join("service.json"), second.join("service.json")).unwrap();
    let mut scene: serde_json::Value =
        serde_json::from_slice(&fs::read(fixture.0.join("basic/scenes/Game.json")).unwrap())
            .unwrap();
    scene["name"] = json!("Second collection");
    scene["sources"][1]["settings"]["window"] = json!("Other:Class:other.exe");
    fs::write(
        fixture.0.join("basic/scenes/Other.json"),
        serde_json::to_vec(&scene).unwrap(),
    )
    .unwrap();
    let choices = import_obs::choices(&fixture.0).unwrap();
    assert_eq!(choices.active_profile, "Test");
    assert_eq!(choices.active_collection, "Game.json");
    assert!(choices
        .profiles
        .iter()
        .any(|item| item.id == "Second" && item.label == "Second profile"));
    assert!(choices
        .collections
        .iter()
        .any(|item| item.id == "Other.json" && item.label == "Second collection"));
    let imported = import_obs::import_selected(
        &fixture.0,
        json!({"obs_path":"C:/Custom/OBS","video":{"framing":"fill"}}),
        Some("Second"),
        Some("Other.json"),
    )
    .unwrap();
    let config: Config = serde_json::from_value(imported.config).unwrap();
    assert_eq!(config.video.output_width, 960);
    assert_eq!(config.window(), "Other:Class:other.exe");
}

#[test]
fn rejects_an_incompatible_service() {
    let fixture = Fixture::new();
    fs::write(
        fixture.0.join("basic/profiles/Test/service.json"),
        "{\"type\":\"rtmp_custom\"}",
    )
    .unwrap();
    let result = import_obs::import(
        &fixture.0,
        json!({"obs_path":"C:/Custom/OBS","video":{"framing":"fill"}}),
    );
    assert!(result.is_err());
}
