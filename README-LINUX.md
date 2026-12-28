# MultiView : Linux version

This README documents the **Linux** build of MultiView: what is
specific to it, how streaming works through GPU Screen Recorder, and how the
packages are produced. The shared feature list lives in the main
[README](README.md).

![MultiView on Linux : the library with configured streams](screenshots/multiview-linux-bibli.png)

![MultiView on Linux : the Broadcast card driving GPU Screen Recorder](screenshots/multiview-linux-diffusion.png)

## Packages

The `linux` CI job produces two artifacts per release:

- **AppImage** : `multiview-<version>.AppImage`, run it directly (no install).
- **.deb (amd64)** : for Debian/Ubuntu and derivatives.

Locally on Linux, `npm run build:linux` writes both to `dist/`. The release job
validates the AppImage's embedded blockmap and the Linux update manifest, then
publishes alongside Windows after both builds succeed.

## Streaming via GSR (GPU Screen Recorder)

Install [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder)
with WHIP support and make its `gpu-screen-recorder` executable available on
`PATH`. Wayland window capture also requires PipeWire and a compatible desktop
portal. The **Broadcast** tab uses GSR to publish over **WHIP**.

- **Capture** : `-w portal` goes through xdg-desktop-portal, the only Wayland
  capture path; the portal dialog is where the window or app is picked at each
  broadcast. Choosing a monitor in the Source list instead captures that
  monitor with no dialog at all.
- **Session** : the portal session can be restored (`-restore-portal-session`,
  switch in _Advanced_) to silence the dialog. If restoring the portal fails,
  MultiView retries once with restoration disabled.
- **Publish** : WHIP endpoint plus optional publish key (`GSR_AUTH`); a server
  rejection (401…) is shown in the card with sensitive details redacted.
- **Options** : codec (H264/HEVC/AV1/VP8/VP9, HDR and 10-bit variants), fps,
  resolution, bitrate and rate control (CBR/VBR/QP), frame mode, keyframe
  interval, tune, encoder and CPU fallback, color range, pixel format, audio
  input/codec/bitrate, cursor, low power, metadata and FFmpeg options. All are
  persisted in the GSR configuration folder, and the card previews the GSR
  command with secrets masked. Pending edits are saved when you start streaming.
- **Status** : the broadcast phase (stopped, connecting, live…) shows in the
  top bar next to the global start/stop controls. For a live confirmation,
  MultiView checks the corresponding `/whep` endpoint after GSR starts. If
  that endpoint is unavailable or already had a stream, the status remains
  connecting with an explanatory message. The remote preview uses WHEP.

## Pinned windows on KDE Plasma (KWin)

On KDE Plasma, Electron's always-on-top is ignored by KWin under Wayland, so
MultiView ships a small **KWin script** that keeps pinned floating stream
windows above the others : the same state as the window menu's "Keep above"
(Alt+F3). It works in both directions: the app's pin button drives KWin, and
ticking "Keep above" in the KDE menu updates the app's pin.

- The script is installed and enabled at every launch, copied to
  `~/.local/share/kwin/scripts/multiview-pin/` and activated in `kwinrc`; a
  live copy is loaded over DBus from `~/.local/share/multiview/kwin-pin.js`.
- Options → **Pinned windows (KDE)** offers a "Re-register KWin plugin" button
  if anything ever goes missing.
- **Requires KDE Plasma with KWin** (the script uses the KWin scripting API).
  Minimum: **Plasma 5.27 / KWin 5.27**; tested on Plasma 6. On other desktops
  (GNOME, X11 window managers) the section is inert and pinning falls back to
  Electron's always-on-top.

## Floating grid miniatures

The Library offers two launch modes for the selected streams: **Launch as
miniatures** (one floating window per stream) and **Launch as grid miniatures**
(one floating grid window holding all of them). Launching into a grid again
adds the new streams to the already-open grid instead of replacing it. The grid
window can be **split back** into one window per stream from its toolbar, keeps
its tiles on the current arrangement when refitting, and trims its size to the
tiles so no empty band or scrollbar is left.

## Other Linux adaptations

- **HEVC** : Chromium disables VA-API on NVIDIA GPUs by default; the app
  re-enables it (`VaapiOnNvidiaGPUs`) so H265-only streams decode through
  `nvidia_drv_video.so`.
- **Availability probe** : Linux uses a WHEP video-only offer and checks the
  active video line, then closes the resource. This allows HEVC-only streams
  to be detected even when local decoding is unavailable.
- **Click-through** : Electron focus tracking is shared by all desktops. KDE
  Plasma (Wayland) additionally uses one event-driven KWin script to track
  minimization and to keep pinned windows above others.
- **Updater** : AppImage and Debian packages support the Linux update manifest.
- **Launch flag** : `--view=broadcast|live` opens the app straight on a tab
  (used for the screenshots above).

## Theater fullscreen

The Live tab has a **Fullscreen** button that puts the app in a black,
borderless theater mode showing only the launched streams (no top bar, no
bottom bar), refitting the tiles to the screen. An **Exit fullscreen** button
appears on mouse movement and fades out after 2 s of stillness; leaving the
mode restores the previous tile sizes.
