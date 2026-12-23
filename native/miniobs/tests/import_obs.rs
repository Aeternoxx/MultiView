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
        None,
    )
    .unwrap();
    let config: Config = serde_json::from_value(imported.config).unwrap();
    assert_eq!(config.video.output_width, 960);
    assert_eq!(config.window(), "Other:Class:other.exe");
}

#[test]
fn lists_scenes_in_obs_order_and_imports_the_selected_or_active_scene() {
    let fixture = Fixture::new();
    let path = fixture.0.join("basic/scenes/Game.json");
    let mut collection = read_json(&path).unwrap();
    collection["sources"][0]["uuid"] = json!("scene-game");
    collection["sources"].as_array_mut().unwrap().extend([
        json!({"id":"scene","name":"Second","uuid":"scene-second","settings":{"items":[{"name":"Other capture","visible":true}]}}),
        json!({"id":"game_capture","name":"Other capture","settings":{"capture_mode":"window","window":"Second:Class:second.exe"}}),
        json!({"id":"scene","name":"Unsupported","uuid":"scene-unsupported","settings":{"items":[]}}),
        json!({"id":"group","name":"Group","uuid":"group-id","settings":{"items":[]}}),
    ]);
    collection["scene_order"] = json!([{"name":"Second"},{"name":"Game"},{"name":"Unsupported"}]);
    collection["current_program_scene"] = json!("Second");
    fs::write(&path, serde_json::to_vec(&collection).unwrap()).unwrap();

    let choices = import_obs::choices(&fixture.0).unwrap();
    let collection = &choices.collections[0];
    let ids: Vec<_> = collection
        .scenes
        .iter()
        .map(|scene| scene.id.as_str())
        .collect();
    assert_eq!(ids, ["scene-second", "scene-game", "scene-unsupported"]);
    assert_eq!(collection.active_scene.as_deref(), Some("scene-second"));

    let seed = json!({"obs_path":"C:/Custom/OBS","video":{"framing":"fill"}});
    let active = import_obs::import(&fixture.0, seed.clone()).unwrap();
    assert_eq!(active.scene, "scene-second");
    assert_eq!(active.scene_name, "Second");
    let active_config: Config = serde_json::from_value(active.config).unwrap();
    assert_eq!(active_config.window(), "Second:Class:second.exe");

    let selected = import_obs::import_selected(
        &fixture.0,
        seed.clone(),
        Some("Test"),
        Some("Game.json"),
        Some("scene-game"),
    )
    .unwrap();
    assert_eq!(selected.scene, "scene-game");
    let selected_config: Config = serde_json::from_value(selected.config).unwrap();
    assert_eq!(selected_config.window(), "Game:Class:game.exe");
    let restored =
        import_obs::capture_from_scene(&fixture.0, "Game.json", Some("scene-game")).unwrap();
    assert_eq!(restored["capture_mode"], "window");
    assert_eq!(restored["window"], "Game:Class:game.exe");
    for invalid_id in ["scene-unsupported", "missing"] {
        assert!(import_obs::import_selected(
            &fixture.0,
            seed.clone(),
            None,
            None,
            Some(invalid_id)
        )
        .is_err());
    }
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

#[test]
fn imports_display_and_application_window_capture() {
    let fixture = Fixture::new();
    let scene_path = fixture.0.join("basic/scenes/Game.json");
    let mut scene = read_json(&scene_path).unwrap();
    for (id, settings, mode, key, target) in [
        (
            "monitor_capture",
            json!({"monitor_id": "DISPLAY-1", "capture_cursor": false}),
            "display",
            "monitor_id",
            "DISPLAY-1",
        ),
        (
            "window_capture",
            json!({"window": "Browser:Chrome_WidgetWin_1:chrome.exe", "method": 2, "capture_audio": true}),
            "application_window",
            "window",
            "Browser:Chrome_WidgetWin_1:chrome.exe",
        ),
    ] {
        scene["sources"][1]["id"] = json!(id);
        scene["sources"][1]["settings"] = settings.clone();
        fs::write(&scene_path, serde_json::to_vec(&scene).unwrap()).unwrap();
        let imported = import_obs::import(
            &fixture.0,
            json!({"obs_path": "C:/Custom/OBS", "video": {"framing": "fill"}}),
        )
        .unwrap();
        let config: Config = serde_json::from_value(imported.config).unwrap();
        config.validate().unwrap();
        assert_eq!(config.capture_mode(), mode);
        assert_eq!(config.source_id(), id);
        assert_eq!(config.selection_key(), Some(key));
        assert_eq!(config.target(), target);
        for (key, value) in settings.as_object().unwrap() {
            assert_eq!(&config.capture[key], value);
        }
    }
}

#[test]
fn switches_capture_modes_without_losing_manual_targets() {
    let fixture = Fixture::new();
    let mut raw = import_obs::import(
        &fixture.0,
        json!({"obs_path": "C:/Custom/OBS", "video": {"framing": "fill"}}),
    )
    .unwrap()
    .config;
    for (mode, source, key) in [
        ("display", "monitor_capture", Some("monitor_id")),
        ("application_window", "window_capture", Some("window")),
        ("application_fullscreen", "window_capture", None),
        ("any_fullscreen", "game_capture", None),
        ("window", "game_capture", Some("window")),
    ] {
        miniobs::config::change_capture_mode(&mut raw["capture"], mode);
        let config: Config = serde_json::from_value(raw.clone()).unwrap();
        config.validate().unwrap();
        assert_eq!(config.capture_mode(), mode);
        assert_eq!(config.source_id(), source);
        assert_eq!(config.selection_key(), key);
        if key == Some("window") {
            assert_eq!(config.target(), "Game:Class:game.exe");
        }
        if mode == "display" {
            raw["capture"]["monitor_id"] = json!("DISPLAY-1");
        }
        assert_eq!(raw["capture"]["monitor_id"], "DISPLAY-1");
    }
}

#[test]
fn restores_game_capture_defaults_when_switching_from_application_capture() {
    let mut capture = json!({
        "capture_mode": "application_window",
        "window": "Game:Class:game.exe",
        "priority": 1,
        "method": 2
    });
    for mode in ["window", "any_fullscreen"] {
        miniobs::config::change_capture_mode(&mut capture, mode);
        assert_eq!(capture["capture_mode"], mode);
        assert_eq!(capture["window"], "Game:Class:game.exe");
        assert_eq!(capture["priority"], 2);
        assert!(capture.get("method").is_none());
    }
}

#[test]
fn live_scene_preserves_session_and_uses_labels() {
    let fixture = Fixture::new();
    let mut current = import_obs::import(
        &fixture.0,
        json!({"obs_path":"C:/Custom/OBS","video":{"framing":"fill"}}),
    )
    .unwrap()
    .config;
    current["_import"] = json!({"profile":"Test","collection":"Game.json","scene":"Game"});
    current["capture_override"] = json!(true);
    let mut other = read_json(&fixture.0.join("basic/scenes/Game.json")).unwrap();
    other["sources"][0]["uuid"] = json!("uuid-3");
    other["sources"][0]["name"] = json!("Scène 3");
    other["sources"][1]["settings"]["window"] = json!("Other:Class:other.exe");
    other["sources"][1]["muted"] = json!(true);
    other["AuxAudioDevice1"] = json!({"settings":{"device_id":"other-mic"}});
    fs::write(
        fixture.0.join("basic/scenes/Other.json"),
        serde_json::to_vec(&other).unwrap(),
    )
    .unwrap();
    // A changed WHIP profile on disk must not affect the current output.
    fs::write(fixture.0.join("basic/profiles/Test/service.json"), "{}").unwrap();
    let switch =
        |profile, id| import_obs::live_scene(&fixture.0, &current, profile, "Other.json", id);
    assert!(switch("Other", "uuid-3").is_err());
    assert!(switch("Test", "missing").is_err());
    let next = switch("Test", "uuid-3").unwrap();
    assert_eq!(next["stream"], current["stream"]);
    assert_eq!(next["audio"]["microphone"], current["audio"]["microphone"]);
    assert_eq!(next["audio"]["source_mix"]["capture"]["muted"], true);
    assert_eq!(next["capture"]["window"], "Other:Class:other.exe");
    assert_eq!(next["capture_override"], false);
    assert_eq!(next["_import"]["sceneName"], "Scène 3");
    assert_eq!(next["_import"]["scene"], "uuid-3");
    assert_eq!(next["_import"]["collection"], "Other.json");
}

#[test]
fn imports_composed_game_and_display_capture_with_original_transforms() {
    let fixture = Fixture::new();
    let path = fixture.0.join("basic/scenes/Game.json");
    let mut scene = read_json(&path).unwrap();
    scene["sources"][0]["settings"]["items"] = json!([
        {"name":"Capture","visible":true,"pos":{"x":-536,"y":-228},"scale":{"x":1,"y":1}},
        {"name":"Display","visible":true,"pos":{"x":0,"y":0},"scale":{"x":0.435,"y":0.435},"crop_left":8}
    ]);
    scene["sources"].as_array_mut().unwrap().push(json!({
        "id":"monitor_capture","name":"Display","settings":{"monitor_id":"fixture-monitor"},
        "muted":true,
        "filters":[{"id":"color_filter","versioned_id":"color_filter_v2","enabled":true,
        "name":"Correction des couleurs","settings":{"opacity":0.8315}},
        {"id":"crop_filter","enabled":false,"name":"Crop","settings":{"left":42}}]
    }));
    scene["DesktopAudioDevice1"] = json!({
        "id":"wasapi_output_capture","settings":{"device_id":"default"},
        "filters":[{"id":"gain_filter","enabled":true,"name":"Gain","settings":{"db":-6.0}}]
    });
    fs::write(&path, serde_json::to_vec(&scene).unwrap()).unwrap();

    let imported = import_obs::import(
        &fixture.0,
        json!({"obs_path":"C:/Custom/OBS","video":{"framing":"fill"}}),
    )
    .unwrap();
    let config: Config = serde_json::from_value(imported.config.clone()).unwrap();
    config.validate().unwrap();
    assert_eq!(config.capture_mode(), "composition");
    let items = config.composition_items().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].capture["capture_mode"], "window");
    assert_eq!(items[0].transform["pos"]["x"], -536);
    assert_eq!(items[1].capture["capture_mode"], "display");
    assert_eq!(items[1].capture["monitor_id"], "fixture-monitor");
    assert_eq!(items[1].transform["scale"]["x"], 0.435);
    assert_eq!(items[1].transform["crop_left"], 8);
    assert!(items[1].mix.muted);
    assert_eq!(
        items[1].capture["_miniobs_filters"][0]["id"],
        "color_filter_v2"
    );
    assert_eq!(
        items[1].capture["_miniobs_filters"][0]["settings"]["opacity"],
        0.8315
    );
    assert_eq!(items[1].capture["_miniobs_filters"][1]["id"], "crop_filter");
    assert_eq!(items[1].capture["_miniobs_filters"][1]["enabled"], false);
    assert_eq!(
        items[1].capture["_miniobs_filters"][1]["settings"]["left"],
        42
    );
    assert_eq!(
        config.audio.source_mix["desktop"].filters[0]["id"],
        "gain_filter"
    );
    assert_eq!(
        config.audio.source_mix["desktop"].filters[0]["settings"]["db"],
        -6.0
    );
    assert_eq!(
        import_obs::capture_from_scene(&fixture.0, "Game.json", Some("Game")).unwrap(),
        imported.config["capture"]
    );
}
