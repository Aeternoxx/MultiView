# MultiView (Linux)

**MultiView shows your friends' streams in floating windows over your game.** Connect to the streams they share through a WHEP-compatible server such as MediaMTX, detach each into its own window, and watch everyone's point of view while you play. A Linux app built with Electron, React and TypeScript, streaming through GPU Screen Recorder.

## ✨ Features

- **Multiple streams** — watch several friends' views at once, in the Live grid or launched directly as floating windows.
- **Floating windows** — detach any stream above your game, pin it on top, resize it, fullscreen it, return it to the app later.
- **Game-safe overlay** — pinned windows turn click-through as soon as another application (a game) owns the focus, so mouse and keyboard stay with the game; a KWin scripting watcher reports the real minimized state of the main window.
- **Audio and statistics** — adjust, mute or solo each stream; watch bitrate, FPS, resolution, jitter and dropped frames.
- **Automatic recovery** — dropped streams retry for up to 5 minutes (network drop, encoder restart), then go back to the stopped state.
- **Library** — add, rename, remove and drag-reorder streams; select all, refresh availability, import and export.
- **Broadcast your game** — publish via WHIP from the Broadcast tab, driven by GPU Screen Recorder in portal mode (see below).
- **Built-in updates** — new releases download in the background and install only when you say so.

![MultiView on Linux — the Live grid with a stream playing](screenshots/multiview-linux-live.png)

![MultiView on Linux — two streams playing side by side in the Live grid](screenshots/multiview-linux-live-duo.png)

![MultiView on Linux — the library with configured streams](screenshots/multiview-linux-bibli.png)

![MultiView on Linux — the Broadcast card driving GPU Screen Recorder](screenshots/multiview-linux-diffusion.png)

## 📥 Download

**[Download the latest release](https://github.com/Aeternoxx/Multiview/releases/latest)** — the release carries an **AppImage** (`multiview-<version>.AppImage`, run it directly) and a **`.deb`** (amd64). Later versions then arrive on their own: downloaded in the background, installed on one click on the update pill.

A [product page](https://aeternoxx.github.io/Multiview/) presents the same content in a browsable form; it reads the newest release from GitHub, so it stays current on its own.

## 🐧 Streaming via GSR (GPU Screen Recorder)

The **Broadcast** tab drives [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder) in **portal mode** and publishes over **WHIP**.

- **Capture** — `-w portal` goes through xdg-desktop-portal, the only Wayland capture path; the portal dialog is where the window or app is picked at each broadcast. Choosing a monitor in the Source list instead captures that monitor with no dialog at all.
- **Session** — the portal session can be restored (`-restore-portal-session`, switch in *Advanced*) to silence the dialog; with a stale token the app drops it and asks once more.
- **Publish** — WHIP endpoint plus optional publish key (`-auth`); a server rejection (401…) is shown verbatim in the card. The command-line preview masks the key.
- **Options** — codec (H264/HEVC/AV1/VP8/VP9, HDR and 10-bit variants), fps, resolution, bitrate and rate control (CBR/VBR/QP), frame mode, keyframe interval, tune, encoder and CPU fallback, color range, pixel format, audio input/codec/bitrate, cursor, low power, metadata and FFmpeg options. All are persisted, and the card previews the exact GSR command line; pending field edits are saved when you press Diffuser.
- **Recording profiles** — named (URL + options) snapshots you can reload or delete from the card.

### Other Linux adaptations

- **HEVC** — Chromium disables VA-API on NVIDIA GPUs by default; the app re-enables it (`VaapiOnNvidiaGPUs`) so H265-only streams decode through `nvidia_drv_video.so`.
- **Availability probe** — one WHEP video-only offer, online on 2xx with an active video m-line, so H265-only streams are no longer reported absent.

## 🚀 Getting started

1. Your friends share their streams through a WHEP-compatible server, such as MediaMTX.
2. Add each stream by its WHEP URL — `https://example.com/stream/whep`, the exact shape depends on the server — and start playback.
3. Detach the streams into floating windows, pin them, and play.

### Broadcast your own stream

Install [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder), open the **Broadcast** tab, set your WHIP endpoint (and publish key if the server needs one), pick your options and press **Diffuser**. The portal dialog is where the window or app is captured; switching to Live keeps the broadcast running.

### Low latency tips

MultiView already asks for the smallest possible playout buffer and only raises it when the measured jitter stays high; the current buffer delay shows in the **Statistics** panel. The rest comes mostly from the encoder:

- **GSR:** CBR with a bitrate suited to your upstream, `tune=performance`, keyframe interval `1-2 s`.
- **Audio:** Opus, 20 ms frames.
- **Network:** skip the TURN relay when the server is on the same network.

## 🛠️ Development

Requirements: Linux (Wayland or X11), [Node.js (LTS)](https://nodejs.org/) and npm. Broadcasting requires [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder) installed locally.

```bash
git clone https://github.com/Aeternoxx/Multiview.git
cd Multiview
npm install
npm run dev
```

| Command                | Description                           |
| ---------------------- | ------------------------------------- |
| `npm run dev`          | Start the app with hot reload         |
| `npm run build`        | Type-check and build the app          |
| `npm run typecheck`    | Type-check main, preload and renderer |
| `npm run lint`         | Run ESLint                            |
| `npm run format:check` | Check formatting with Prettier        |
| `npm run build:linux`  | Build the AppImage and the `.deb`     |

### Releasing

1. Run `npm version <version> --no-git-tag-version` to update both version files, then write the notes as `docs/release-notes/v<version>.md`.
2. Commit as `Release v<version>: <summary>`, then push and tag:

   ```bash
   git push origin linux
   git tag v<version>
   git push origin v<version>
   ```

The tag runs the Release workflow, which publishes the AppImage, the `.deb` and the channel manifest (`latest-linux.yml` or `beta-linux.yml`). A stable version such as `v1.6.0` is published as the latest release; a numbered beta such as `v1.6.0-beta.1` is published as a GitHub pre-release. The workflow retains the three most recent releases of each channel.

Installed copies check for updates at startup and every six hours. Stable is the default channel. Testers can opt into beta under Settings → Updates and switch back to stable there. A ready update always requires a click to install.

The [product page](https://aeternoxx.github.io/Multiview/) needs no action here: it reads version, installer and download link from the GitHub API. Only push the `gh-pages` branch when the page itself changes — it is an orphan branch, unrelated to `linux`.

## 🔒 Privacy

Stream sources and the STUN/TURN settings you fill in stay in local storage on your machine, and TURN credentials are only ever sent to your own TURN server. Stream URLs may embed access tokens: strip them from logs, screenshots and bug reports.

## 🤝 Contributing & ☕ Support

Bug reports and suggestions are welcome — include your MultiView and desktop versions, reproduction steps and useful logs, with private URLs stripped. If MultiView pleases you, **[support it on Ko-fi](https://ko-fi.com/aeternoxx)**.

## 📄 License

MultiView is released under the [MIT License](LICENSE): use, copy, modify, merge, publish, distribute and even sell copies freely, as long as the copyright notice and the license text travel with every copy you redistribute.

Copyright © 2026 Aeternoxx.

---

# MultiView (Français)

**MultiView affiche les flux de tes amis dans des fenêtres flottantes par-dessus ton jeu.** Connecte-toi aux flux qu'ils diffusent via un serveur compatible WHEP, comme MediaMTX, détache chacun dans sa fenêtre et regarde tous les points de vue pendant que tu joues. Une application Linux développée avec Electron, React et TypeScript, qui diffuse via GPU Screen Recorder.

## ✨ Fonctionnalités

- **Flux multiples** — regarde les vues de plusieurs amis à la fois, dans la grille Live ou lancées directement en fenêtres flottantes.
- **Fenêtres flottantes** — détache n'importe quel flux par-dessus ton jeu, épingle-le au premier plan, redimensionne-le, passe en plein écran, ou le remets dans l'application.
- **Overlay compatible jeu** — les fenêtres épinglées deviennent transparentes aux clics dès qu'une autre application (un jeu) a le focus : la souris et le clavier restent au jeu ; un watcher KWin scripte l'état réel de la fenêtre principale.
- **Audio et statistiques** — règle, coupe ou mets en solo chaque flux ; débit, images/s, résolution, gigue et images perdues en direct.
- **Reconnexion automatique** — un flux coupé se reconnecte pendant jusqu'à 5 minutes (coupure réseau, redémarrage d'encodeur), puis repasse à l'état arrêté.
- **Bibliothèque** — ajoute, renomme, supprime et réordonne tes flux par glisser-déposer ; tout cocher, actualiser la disponibilité, importer et exporter.
- **Diffusion de ton jeu** — diffuse via WHIP depuis l'onglet Diffusion, piloté par GPU Screen Recorder en mode portal (voir ci-dessous).
- **Mises à jour intégrées** — les nouvelles versions se téléchargent en arrière-plan et ne s'installent que sur ton feu vert.

## 📥 Téléchargement

**[Télécharger la dernière version](https://github.com/Aeternoxx/Multiview/releases/latest)** — la release carry une **AppImage** (`multiview-<version>.AppImage`, à lancer directement) et un **`.deb`** (amd64). Les versions suivantes arrivent ensuite toutes seules : téléchargées en arrière-plan, installées en un clic sur la pastille de mise à jour.

## 🐧 Diffusion via GSR (GPU Screen Recorder)

L'onglet **Diffusion** pilote [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder) en **mode portal** et publie en **WHIP**.

- **Capture** — `-w portal` passe par xdg-desktop-portal, le seul chemin de capture Wayland ; c'est dans le dialogue portal qu'on choisit la fenêtre ou l'application à chaque diffusion. Choisir un moniteur dans la liste Source capture ce moniteur sans dialogue.
- **Session** — la session portal peut être restaurée (`-restore-portal-session`, interrupteur dans *Avancé*) pour taire le dialogue ; avec un jeton périmé l'app le jette et redemande une fois.
- **Publication** — endpoint WHIP plus clé de publication facultative (`-auth`) ; un refus serveur (401…) est affiché verbatim dans la carte. L'aperçu de la ligne de commande masque la clé.
- **Options** — codec (H264/HEVC/AV1/VP8/VP9, variantes HDR et 10 bits), fps, résolution, débit et contrôle de débit (CBR/VBR/QP), mode d'images, intervalle d'images clés, tune, encodeur et repli CPU, plage de couleurs, format de pixels, entrée/codec/débit audio, curseur, basse consommation, métadonnées et options FFmpeg. Tout est persisté, et la carte prévisualise la ligne de commande GSR exacte ; les modifications en cours sont sauvées quand tu presses Diffuser.
- **Profils d'enregistrement** — instantanés nommés (URL + options) rechargeables ou supprimables depuis la carte.

### Autres adaptations Linux

- **HEVC** — Chromium désactive VA-API sur les GPU NVIDIA par défaut ; l'app le réactive (`VaapiOnNvidiaGPUs`) pour que les flux H265 seuls décodent via `nvidia_drv_video.so`.
- **Sonde de disponibilité** — une seule offre WHEP vidéo, en ligne sur 2xx avec un m-line vidéo active, donc les flux H265 seuls ne sont plus signalés absents.

## 🚀 Prise en main

1. Tes amis diffusent leurs flux via un serveur compatible WHEP, comme MediaMTX.
2. Ajoute chaque flux avec son URL WHEP — `https://example.com/stream/whep`, la forme exacte dépend du serveur — et lance la lecture.
3. Détache les flux en fenêtres flottantes, épingle-les, et joue.

### Diffuser ton propre flux

Installe [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder), ouvre l'onglet **Diffusion**, règle ton endpoint WHIP (et la clé de publication si le serveur en demande une), choisis tes options et presse **Diffuser**. Le dialogue portal est où la fenêtre ou l'application est capturée ; passer dans Live garde la diffusion en cours.

### Conseils faible latence

MultiView demande déjà le plus petit tampon de lecture possible et ne l'augmente que si la gigue mesurée reste élevée ; la latence du tampon s'affiche dans le panneau **Statistiques**. Le reste vient surtout de l'encodeur :

- **GSR :** CBR avec un débit adapté à ton montant, `tune=performance`, images clés toutes les `1-2 s`.
- **Audio :** Opus, trames de 20 ms.
- **Réseau :** évite le relais TURN quand le serveur est sur le même réseau.

## 🛠️ Développement

Prérequis : Linux (Wayland ou X11), [Node.js (LTS)](https://nodejs.org/) et npm. La diffusion nécessite [GPU Screen Recorder](https://github.com/germanovg/gpu-screen-recorder) installé localement.

```bash
git clone https://github.com/Aeternoxx/Multiview.git
cd Multiview
npm install
npm run dev
```

| Commande               | Description                                          |
| ---------------------- | ---------------------------------------------------- |
| `npm run dev`          | Lance l'application avec rechargement à chaud        |
| `npm run build`        | Vérifie les types et compile l'application           |
| `npm run typecheck`    | Vérifie les types du main, du preload et du renderer |
| `npm run lint`         | Lance ESLint                                         |
| `npm run format:check` | Vérifie le formatage avec Prettier                   |
| `npm run build:linux`  | Génère l'AppImage et le `.deb`                       |

### Publier une version

1. Lance `npm version <version> --no-git-tag-version` pour mettre à jour les deux fichiers de version, puis écris les notes dans `docs/release-notes/v<version>.md`.
2. Committe en `Release v<version> : <résumé>`, puis pousse et tague :

   ```bash
   git push origin linux
   git tag v<version>
   git push origin v<version>
   ```

Le tag déclenche le workflow Release, qui publie l'AppImage, le `.deb` et le manifeste de canal (`latest-linux.yml` ou `beta-linux.yml`). Une version stable comme `v1.6.0` est publiée comme dernière release ; une bêta numérotée comme `v1.6.0-beta.1` comme préversion GitHub. Le workflow conserve les trois dernières releases de chaque canal.

Les copies installées vérifient les mises à jour au démarrage puis toutes les six heures. Le canal stable est sélectionné par défaut. Les testeurs peuvent activer le canal bêta dans Paramètres → Mises à jour et revenir au stable. L'installation nécessite toujours un clic.

## 🔒 Confidentialité

Les sources de flux et les réglages STUN/TURN restent dans le stockage local de ta machine, et les identifiants TURN ne sont transmis qu'à ton propre serveur TURN. Les URL de flux peuvent contenir des jetons d'accès : retire-les des journaux, captures et rapports de bug.

## 🤝 Contributions & ☕ Soutien

Les signalements de bugs et suggestions sont les bienvenus — indique tes versions de MultiView et de ton bureau, les étapes de reproduction et les journaux utiles, sans URL privée. Si MultiView te plaît, **[soutiens-le sur Ko-fi](https://ko-fi.com/aeternoxx)**.

## 📄 Licence

MultiView est publié sous [licence MIT](LICENSE) : utilise, copie, modifie, fusionne, publie, distribue et même vends des copies librement, à condition que l'avis de copyright et le texte de la licence accompagnent toute copie redistribuée.

Copyright © 2026 Aeternoxx.