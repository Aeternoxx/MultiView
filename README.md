# MultiView

**MultiView shows your friends' OBS streams in floating windows over your game.** Connect to the streams they share through a WHEP-compatible server such as MediaMTX, detach each into its own window, and watch everyone's point of view while you play. A Windows app built with Electron, React and TypeScript.

> **Note:** Some games running in exclusive fullscreen appear above floating windows — a Windows limitation no application can work around. Borderless fullscreen is recommended; some anti-cheat protected games (Valorant/Vanguard for instance) block third-party overlays by design.

## ✨ Features

- **Multiple streams** — watch several friends' views at once, in the Live grid or launched directly as floating windows.
- **Floating windows** — detach any stream above your game, pin it on top, resize it, fullscreen it, return it to the app later.
- **Game-safe overlay** — pinned windows turn click-through as soon as another application (a game) owns the focus, so mouse and keyboard stay with the game.
- **Audio and statistics** — adjust, mute or solo each stream; watch bitrate, FPS, resolution, jitter and dropped frames.
- **Automatic recovery** — dropped streams retry for up to 5 minutes (network drop, OBS restart), then go back to the stopped state.
- **Library** — add, rename, remove and drag-reorder streams; select all, refresh availability, import and export.
- **Broadcast your game** — import your OBS Studio configuration, select a capture window and publish via WHIP from the Broadcast tab. On Linux, broadcasting runs through GPU Screen Recorder instead (see below).
- **Built-in updates** — new releases download in the background and install only when you say so.
- **Linux support** — AppImage and `.deb` packages, GSR-based streaming, HEVC decoding over VA-API and a KWin-aware click-through overlay.

![MultiView — the Live grid: several friends' streams playing side by side](screenshots/multiview-live.png)

![MultiView — the library: saved streams, their availability and the launch controls](screenshots/multiview-bibli.png)

## 📥 Download

**[Download the latest release](https://github.com/Aeternoxx/MultiView/releases/latest)** — `MultiView-<version>-setup.exe` installs for your user only, with no administrator rights. Later versions then arrive on their own: downloaded in the background, installed on one click on the update pill. On Linux the same release carries an **AppImage** and a **`.deb`** (amd64), built by the `linux` CI job.

A [product page](https://aeternoxx.github.io/Multiview/) presents the same content in a browsable form; it reads the newest release from GitHub, so it stays current on its own.

## 🐧 Linux version

This branch adapts MultiView for Linux: the release carries an **AppImage** and a **`.deb`** (amd64), and the desktop-specific pieces are rewritten for Wayland/KWin. Details and screenshots: [README-LINUX.md](README-LINUX.md).

![MultiView on Linux — the library with five configured streams](screenshots/multiview-linux-bibli.png)

![MultiView on Linux — the Broadcast card driving GPU Screen Recorder](screenshots/multiview-linux-diffusion.png)

### Streaming via GSR (GPU Screen Recorder)

On Linux the **Broadcast** tab no longer drives OBS: it drives [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder) in **portal mode** and publishes over **WHIP**.

- **Capture** — `-w portal` goes through xdg-desktop-portal, the only Wayland capture path; the portal dialog is where the window or app is picked at each broadcast. Choosing a monitor in the Source list instead captures that monitor with no dialog at all.
- **Session** — the portal session can be restored (`-restore-portal-session`, switch in *Advanced*) to silence the dialog; with a stale token the app drops it and asks once more.
- **Publish** — WHIP endpoint plus optional publish key (`-auth`); a server rejection (401…) is shown verbatim in the card.
- **Options** — codec (H264/HEVC/AV1/VP8/VP9, HDR and 10-bit variants), fps, resolution, bitrate and rate control (CBR/VBR/QP), frame mode, keyframe interval, tune, encoder and CPU fallback, color range, pixel format, audio input/codec/bitrate, cursor, low power, metadata and FFmpeg options. All are persisted, and the card previews the exact GSR command line; pending field edits are saved when you press Diffuser.

### Other Linux adaptations

- **HEVC** — Chromium disables VA-API on NVIDIA GPUs by default; the app re-enables it (`VaapiOnNvidiaGPUs`) so H265-only streams decode through `nvidia_drv_video.so`.
- **Availability probe** — one WHEP video-only offer, online on 2xx with an active video m-line (same semantics as the Tauri build), so H265-only streams are no longer reported absent.
- **Click-through** — a KWin scripting watcher reports the real minimized state of the main window, replacing the Windows focus hook.
- **Updater** — enabled on Linux as on Windows.

## 🚀 Getting started

1. Your friends share their OBS streams through a WHEP-compatible server, such as MediaMTX.
2. Add each stream by its WHEP URL — `https://example.com/stream/whep`, the exact shape depends on the server — and start playback.
3. Detach the streams into floating windows, pin them, and play.

### Broadcast your own stream

On Windows x64, install OBS Studio 33 and configure a WHIP profile and scene collection with one visible Game Capture source targeting a specific window. Open the **Broadcast** tab in MultiView, confirm the two OBS folders, select the profile and scene collection, import the configuration and select your game. Enable the optional local preview to check the capture before broadcasting, or switch to WHEP to monitor the stream received from the server. Both previews are muted by default. Switching to Live keeps the broadcast running. The imported profile and its credentials are stored in the user's MultiView data folder.

### Low latency tips

MultiView already asks for the smallest possible playout buffer and only raises it when the measured jitter stays high; the current buffer delay shows in the **Statistics** panel. The rest comes mostly from the encoder:

- **OBS, x264:** `tune=zerolatency`, B-frames `0`, keyframe interval `1 s`, `scenecut=0`, CBR.
- **OBS, NVENC:** low-latency preset, look-ahead off, B-frames `0`.
- **Audio:** Opus 48 kHz, 20 ms frames, FEC on, DTX off.
- **Network:** skip the TURN relay when the server is on the same network.

## 🛠️ Development

Requirements: Windows, [Node.js (LTS)](https://nodejs.org/), npm and [Rust](https://rustup.rs/) to build the MiniOBS worker. Broadcasting requires OBS Studio 33 x64 installed locally.

```bash
git clone https://github.com/Aeternoxx/MultiView.git
cd MultiView
npm install
npm run dev
```

| Command                | Description                           |
| ---------------------- | ------------------------------------- |
| `npm run dev`          | Start the app with hot reload         |
| `npm run build`        | Type-check and build the app          |
| `npm test`             | Run the unit tests (Vitest)           |
| `npm run typecheck`    | Type-check main, preload and renderer |
| `npm run lint`         | Run ESLint                            |
| `npm run format:check` | Check formatting with Prettier        |
| `npm run build:win`    | Build the Windows installer           |

### Releasing

1. Run `npm version <version> --no-git-tag-version` to update both version files, then write the notes as `docs/release-notes/v<version>.md` (copy `TEMPLATE.md`).
2. Commit as `Release v<version>: <summary>`, then push and tag:

   ```bash
   git push origin main
   git tag v<version>
   git push origin v<version>
   ```

The tag runs the Release workflow. A stable version such as `v1.4.0` is published with `latest.yml`. A numbered beta such as `v1.4.0-beta.1` is published from the branch under test as a GitHub pre-release with `beta.yml`. Push that branch and its tag to publish the beta. The workflow retains the three most recent releases of each channel.

Installed Windows copies check for updates at startup and every six hours. Stable is the default channel. Testers can opt into beta under Settings → Updates and switch back to stable there, including a return to an earlier stable release when needed. A ready installer always requires a click to install.

The [product page](https://aeternoxx.github.io/Multiview/) needs no action here: it reads version, installer and download link from the GitHub API. Only push the `gh-pages` branch when the page itself changes — it is an orphan branch, unrelated to `main`.

## 🔒 Privacy

Stream sources and the STUN/TURN settings you fill in stay in local storage on your machine, and TURN credentials are only ever sent to your own TURN server. Stream URLs may embed access tokens: strip them from logs, screenshots and bug reports.

## 🤝 Contributing & ☕ Support

Bug reports and suggestions are welcome — include your MultiView and Windows versions, reproduction steps and useful logs, with private URLs stripped. If MultiView pleases you, **[support it on Ko-fi](https://ko-fi.com/aeternoxx)**.

## 📄 License

MultiView is released under the [MIT License](LICENSE): use, copy, modify, merge, publish, distribute and even sell copies freely, as long as the copyright notice and the license text travel with every copy you redistribute.

Copyright © 2026 Aeternoxx.

---

# MultiView (Français)

**MultiView affiche les flux OBS de tes amis dans des fenêtres flottantes par-dessus ton jeu.** Connecte-toi aux flux qu'ils diffusent via un serveur compatible WHEP, comme MediaMTX, détache chacun dans sa fenêtre et regarde tous les points de vue pendant que tu joues. Une application Windows développée avec Electron, React et TypeScript.

> **À noter :** Certains jeux en plein écran exclusif passent devant les fenêtres flottantes — une limite de Windows qu'aucune application ne peut contourner. Le plein écran sans bordure est recommandé ; certains jeux protégés par un anti-cheat (Valorant/Vanguard par exemple) bloquent aussi les overlays tiers par conception.

## ✨ Fonctionnalités

- **Flux multiples** — regarde les vues de plusieurs amis à la fois, dans la grille Live ou lancées directement en fenêtres flottantes.
- **Fenêtres flottantes** — détache n'importe quel flux par-dessus ton jeu, épingle-le au premier plan, redimensionne-le, passe en plein écran, ou le remets dans l'application.
- **Overlay compatible jeu** — les fenêtres épinglées deviennent transparentes aux clics dès qu'une autre application (un jeu) a le focus : la souris et le clavier restent au jeu.
- **Audio et statistiques** — règle, coupe ou mets en solo chaque flux ; débit, images/s, résolution, gigue et images perdues en direct.
- **Reconnexion automatique** — un flux coupé se reconnecte pendant jusqu'à 5 minutes (coupure réseau, redémarrage d'OBS), puis repasse à l'état arrêté.
- **Bibliothèque** — ajoute, renomme, supprime et réordonne tes flux par glisser-déposer ; tout cocher, actualiser la disponibilité, importer et exporter.
- **Diffusion de ton jeu** — importe ta configuration OBS Studio, sélectionne une fenêtre de capture et diffuse via WHIP dans l'onglet Diffusion.
- **Mises à jour intégrées** — les nouvelles versions se téléchargent en arrière-plan et ne s'installent que sur ton feu vert.

![MultiView — la grille Live : plusieurs flux d'amis en lecture côte à côte](screenshots/multiview-live.png)

![MultiView — la bibliothèque : flux enregistrés, disponibilité et boutons de lancement](screenshots/multiview-bibli.png)

## 📥 Téléchargement

**[Télécharger la dernière version](https://github.com/Aeternoxx/MultiView/releases/latest)** — `MultiView-<version>-setup.exe` s'installe pour ton utilisateur uniquement, sans droits administrateur. Les versions suivantes arrivent ensuite toutes seules : téléchargées en arrière-plan, installées en un clic sur la pastille de mise à jour.

Une [page produit](https://aeternoxx.github.io/Multiview/) reprend le même contenu sous une forme consultable ; elle lit la dernière version sur GitHub, donc elle reste à jour toute seule.

## 🚀 Prise en main

1. Tes amis diffusent leurs flux OBS via un serveur compatible WHEP, comme MediaMTX.
2. Ajoute chaque flux avec son URL WHEP — `https://example.com/stream/whep`, la forme exacte dépend du serveur — et lance la lecture.
3. Détache les flux en fenêtres flottantes, épingle-les, et joue.

### Diffuser ton propre flux

Sous Windows x64, installe OBS Studio 33 et configure un profil WHIP et une collection de scènes avec une source visible de capture de jeu ciblant une fenêtre spécifique. Ouvre l'onglet **Diffusion** de MultiView, vérifie les deux dossiers OBS, sélectionne le profil et la collection, importe la configuration et sélectionne ton jeu. Active l'aperçu local facultatif pour vérifier la capture avant de diffuser, ou passe au retour WHEP pour vérifier le flux reçu du serveur. Les deux aperçus sont muets par défaut. Tu peux ensuite passer dans Live tout en continuant de diffuser. Le profil importé et ses identifiants sont conservés dans le dossier utilisateur de MultiView.

### Conseils faible latence

MultiView demande déjà le plus petit tampon de lecture possible et ne l'augmente que si la gigue mesurée reste élevée ; la latence du tampon s'affiche dans le panneau **Statistiques**. Le reste vient surtout de l'encodeur :

- **OBS, x264 :** `tune=zerolatency`, B-frames `0`, images clés toutes les `1 s`, `scenecut=0`, CBR.
- **OBS, NVENC :** preset faible latence, look-ahead désactivé, B-frames `0`.
- **Audio :** Opus 48 kHz, trames de 20 ms, FEC activé, DTX désactivé.
- **Réseau :** évite le relais TURN quand le serveur est sur le même réseau.

## 🛠️ Développement

Prérequis : Windows, [Node.js (LTS)](https://nodejs.org/), npm et [Rust](https://rustup.rs/) pour compiler le moteur MiniOBS. La diffusion nécessite OBS Studio 33 x64 installé localement.

```bash
git clone https://github.com/Aeternoxx/MultiView.git
cd MultiView
npm install
npm run dev
```

| Commande               | Description                                          |
| ---------------------- | ---------------------------------------------------- |
| `npm run dev`          | Lance l'application avec rechargement à chaud        |
| `npm run build`        | Vérifie les types et compile l'application           |
| `npm test`             | Lance les tests unitaires (Vitest)                   |
| `npm run typecheck`    | Vérifie les types du main, du preload et du renderer |
| `npm run lint`         | Lance ESLint                                         |
| `npm run format:check` | Vérifie le formatage avec Prettier                   |
| `npm run build:win`    | Génère l'installeur Windows                          |

### Publier une version

1. Lance `npm version <version> --no-git-tag-version` pour mettre à jour les deux fichiers de version, puis écris les notes dans `docs/release-notes/v<version>.md` (copie `TEMPLATE.md`).
2. Committe en `Release v<version> : <résumé>`, puis pousse et tague :

   ```bash
   git push origin main
   git tag v<version>
   git push origin v<version>
   ```

Le tag déclenche le workflow Release. Une version stable comme `v1.4.0` est publiée avec `latest.yml`. Une bêta numérotée comme `v1.4.0-beta.1` est publiée depuis la branche en cours de test comme préversion GitHub avec `beta.yml`. Pousse cette branche et son tag pour publier la bêta. Le workflow conserve les trois dernières releases de chaque canal.

Les copies Windows installées vérifient les mises à jour au démarrage puis toutes les six heures. Le canal stable est sélectionné par défaut. Les testeurs peuvent activer le canal bêta dans Paramètres → Mises à jour et revenir au stable, y compris à une version stable antérieure si nécessaire. L'installation nécessite toujours un clic.

La [page produit](https://aeternoxx.github.io/Multiview/) n'a rien à faire ici : elle lit la version, l'installeur et le lien de téléchargement dans l'API GitHub. Ne pousse la branche `gh-pages` que quand la page elle-même change — c'est une branche isolée, sans lien avec `main`.

## 🔒 Confidentialité

Les sources de flux et les réglages STUN/TURN restent dans le stockage local de ta machine, et les identifiants TURN ne sont transmis qu'à ton propre serveur TURN. Les URL de flux peuvent contenir des jetons d'accès : retire-les des journaux, captures et rapports de bug.

## 🤝 Contributions & ☕ Soutien

Les signalements de bugs et suggestions sont les bienvenus — indique tes versions de MultiView et de Windows, les étapes de reproduction et les journaux utiles, sans URL privée. Si MultiView te plaît, **[soutiens-le sur Ko-fi](https://ko-fi.com/aeternoxx)**.

## 📄 Licence

MultiView est publié sous [licence MIT](LICENSE) : utilise, copie, modifie, fusionne, publie, distribue et même vends des copies librement, à condition que l'avis de copyright et le texte de la licence accompagnent toute copie redistribuée.

Copyright © 2026 Aeternoxx.
