use miniobs::{config::Config, import_obs};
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
    assert_eq!(config.video.output_width, 1280);
    assert_eq!(imported.profile, "Test");
    assert_eq!(imported.collection, "Game");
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
