# MultiView 2.0.0-beta.9

Sous Windows x64, utiliser l’installateur ou extraire toute l’archive portable et lancer `bin/multiview.exe`. Le profil MultiView-Beta est indépendant de la version Electron. Dans Paramètres, importer le JSON exporté depuis la bibliothèque 1.x. Les réglages locaux restent en clair et l’export contient les URL complètes.

## Lecture en jeu

La bibliothèque vérifie deux flux à la fois et attend une image décodée. Ces vérifications s’arrêtent quand la bibliothèque perd le focus et que le sélecteur de flux est fermé. Sélectionner les flux disponibles et les ouvrir dans la grille ou dans des fenêtres individuelles. Dans Live, le menu Flux modifie la sélection. Glisser les noms pour réordonner les vues et la barre inférieure pour régler leur hauteur. Échap quitte le plein écran. Les fenêtres épinglées laissent passer les clics quand MultiView perd le focus.

Le rendu Windows utilise Direct3D 11. Le lecteur accepte H.264, H.265, Opus et PCMU. Le mode de compatibilité utilise une copie en mémoire centrale. Le mode logiciel force le décodage libav. Relancer les flux après changement du décodeur, du rendu ou des réglages réseau. La limite 15, 30 ou 60 FPS agit sur la présentation des images et conserve le décodage des références. Dans Stats, la première cadence indique les images décodées et la seconde celles envoyées au rendu. Pour réduire le travail du GPU en jeu, commencer à 15 FPS et conserver le rendu direct. Les vues masquées conservent leur connexion et leur audio. Le tampon affiché correspond à la consigne du tampon réseau.

STUN et TURN acceptent les formes `stun://hôte:port` et `turn://hôte:port` avec identifiant et mot de passe séparés. Un serveur de chaque type est pris en charge.

## Diffusion

Sous Windows, installer OBS Studio 33 x64 avec un profil WHIP. Choisir les dossiers, le profil, la collection et la scène, importer puis vérifier. Le bouton Diffuser lance la transmission. Sous Linux, installer GPU Screen Recorder avec WHIP. Le retour WHEP utilise le même lecteur. Vérifier l’adresse déduite du serveur WHIP et ajouter le jeton de lecture si nécessaire.

Le bouton « Ouvrir les logs » de l’onglet Diffusion ouvre le journal Windows `%APPDATA%\MultiView-Beta\config\miniobs.log`. Il conserve les diagnostics OBS, les commandes, les erreurs et les changements d’état. Un journal précédent `miniobs.log.1` est conservé après rotation à 5 Mio. Les URL HTTP(S) et les identifiants WHIP connus sont masqués. L’infobulle ON AIR affiche le détail de l’erreur.

### Changement de scène en direct sous Windows

Activer « Importer automatiquement à chaque changement de sélection ». Pendant la diffusion, choisir une scène ou une collection. Le profil reste verrouillé. La nouvelle collection utilise sa scène active ou, à défaut, la première scène disponible. MiniOBS conserve la session WHIP, les encodeurs et les périphériques audio globaux. Le changement de scène rétablit la capture de cette scène et désactive une éventuelle surcharge manuelle. Une scène incompatible ou une cible introuvable laisse la scène précédente à l’antenne.

MiniOBS reprend les captures visibles de jeu, de fenêtre ou d’écran. Pour une composition de plusieurs captures directement dans la scène, il conserve leur ordre, positions, échelles, rognages et mixage audio. Les filtres des captures et des périphériques audio importés conservent leurs réglages, leur ordre et leur activation si leur module OBS est disponible dans MiniOBS. Si DXGI ne fournit aucune image après trois secondes, la capture d’écran bascule automatiquement vers Windows Graphics Capture. Les groupes et scènes imbriquées à plusieurs captures, les autres types de sources et les transitions restent limités. La nouvelle capture peut nécessiter un délai d’initialisation. Réimporter la scène pour récupérer ses filtres depuis OBS.

## Construction

Windows requiert Rust stable MSVC x64 et le SDK GStreamer 1.28.10 MSVC x64 avec les fichiers de développement.

```powershell
./native/multiview/build.ps1 -Sdk C:\chemin\vers\msvc_x86_64 -Portable
makensis /DVERSION=2.0.0-beta.9 native/multiview/installer.nsi
```

Sous Ubuntu 26.04, installer Cargo, pkg-config, les en-têtes GStreamer Base, OpenSSL, Wayland et xkbcommon. Compiler le plugin gst-plugin-webrtchttp 0.15.4 en mode release et définir WHEP_PLUGIN avec le chemin absolu de libgstwebrtchttp.so. Lancer `bash native/multiview/build-linux.sh`. Le paquet Debian utilise les plugins GStreamer système. L’AppImage facultative nécessite appimagetool et les mêmes dépendances système.

Les mises à jour recherchent toutes les six heures les versions GitHub 2.x et suivantes, selon le canal choisi. Elles nécessitent un fichier MultiView-VERSION-setup.exe ou multiview_VERSION_amd64.deb et son empreinte SHA-256 GitHub. Le bouton Installer lance le programme d’installation de la plateforme.

## Validation

Sous Windows, le script démarre MediaMTX et deux sources synthétiques locales H.265 10 bits et H.264 à 30 images/s. Le SDK doit inclure x264enc, x265enc et rtspclientsink. Le dossier MediaMTX doit contenir mediamtx.exe et son mediamtx.yml par défaut. Les ports locaux 18554, 18889 et 18189 doivent être libres.

```powershell
./native/multiview/test-windows.ps1 -Sdk C:\chemin\vers\msvc_x86_64 -MediaMtx C:\chemin\vers\mediamtx
```

Le test ouvre des fenêtres temporaires et vérifie la lecture simultanée, la disponibilité, la reprise après coupure et le passage entre grille, fenêtre détachée et grille flottante. Ajouter `-Software` pour forcer libav. La coupure volontaire peut provoquer une erreur ICE dans les journaux. Les compteurs de rendu concernent MultiView. Pour mesurer l’impact sur un jeu, comparer la même scène de jeu avec MultiView fermé, puis avec les mêmes flux à 15, 30 et 60 FPS.
