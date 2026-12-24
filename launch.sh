#!/bin/sh
# Lance MultiView en mode dev (renderer Vite + Electron) depuis ce dossier.
cd "$(dirname "$0")" || exit 1
exec npm run dev