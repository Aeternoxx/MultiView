# MultiView — Linux version

This README documents the **Linux** build of MultiView (branch `linux`): what is
specific to it, how streaming works through GPU Screen Recorder, and how the
packages are produced. The shared feature list lives in the main
[README](README.md).

![MultiView on Linux — the library with configured streams](screenshots/multiview-linux-bibli.png)

![MultiView on Linux — the Broadcast card driving GPU Screen Recorder](screenshots/multiview-linux-diffusion.png)

## Packages

The `linux` CI job produces two artifacts per release:

- **AppImage** — `multiview-<version>.AppImage`, run it directly (no install).
- **.deb (amd64)** — for Debian/Ubuntu and derivatives.

Locally: `npm run build:linux` writes both to `dist/`.

## Streaming via GSR (GPU Screen Recorder)

On Linux the **Broadcast** tab does not drive OBS: it drives
[GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder) in
**portal mode** and publishes over **WHIP**.

- **Capture** — `-w portal` goes through xdg-desktop-portal, the only Wayland
  capture path; the portal dialog is where the window or app is picked at each
  broadcast. Choosing a monitor in the Source list instead captures that
  monitor with no dialog at all.
- **Session** — the portal session can be restored (`-restore-portal-session`,
  switch in *Advanced*) to silence the dialog; with a stale token the app drops
  it and asks once more.
- **Publish** — WHIP endpoint plus optional publish key (`-auth`); a server
  rejection (401…) is shown verbatim in the card.
- **Options** — codec (H264/HEVC/AV1/VP8/VP9, HDR and 10-bit variants), fps,
  resolution, bitrate and rate control (CBR/VBR/QP), frame mode, keyframe
  interval, tune, encoder and CPU fallback, color range, pixel format, audio
  input/codec/bitrate, cursor, low power, metadata and FFmpeg options. All are
  persisted, and the card previews the exact GSR command line; pending field
  edits are saved when you press Diffuser.
- **Status** — the broadcast phase (stopped, connecting, live…) shows in the
  top bar next to the add-stream and settings buttons, and GSR stderr errors
  are appended to the card's error message.

## Other Linux adaptations

- **HEVC** — Chromium disables VA-API on NVIDIA GPUs by default; the app
  re-enables it (`VaapiOnNvidiaGPUs`) so H265-only streams decode through
  `nvidia_drv_video.so`.
- **Availability probe** — one WHEP video-only offer, online on 2xx with an
  active video m-line (same semantics as the Tauri build), so H265-only streams
  are no longer reported absent.
- **Click-through** — a KWin scripting watcher reports the real minimized
  state of the main window, replacing the Windows focus hook.
- **Updater** — enabled on Linux as on Windows.
- **Launch flag** — `--view=broadcast|live` opens the app straight on a tab
  (used for the screenshots above).