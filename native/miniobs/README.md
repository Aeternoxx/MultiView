# MiniOBS worker

The Windows worker integrates the MiniOBS Rust capture and import engine into MultiView. It uses the user's OBS Studio 33 x64 installation and receives commands over standard input. The MultiView main process consumes the `MINIOBS_JSON` protocol messages.

```powershell
cargo build --manifest-path native/miniobs/Cargo.toml --release --locked
cargo test --manifest-path native/miniobs/Cargo.toml --locked
```

In MultiView, open Broadcast, configure the two OBS folders, select and import the OBS profile and scene collection, and choose a game window. Enable the optional local preview to check the capture before explicitly starting the broadcast. The WHEP preview can monitor the stream from the server. Persistent configuration and module state live in MultiView's user-data directory.

The OBS Studio project is distributed under GPLv2 or later. See [the OBS license](https://github.com/obsproject/obs-studio/blob/master/COPYING).
