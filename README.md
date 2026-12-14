# herdr-config

My [Herdr](https://herdr.dev) setup: layouts, keys, settings, themes, route tags and the mods I added or wrote.
Mods Herdr ships itself are not here; a fresh install provides them.

## Use on a new machine

Install and open Herdr once so it creates `~/.config/herdr-app`, then:

```sh
cd ~/.config/herdr-app
git init
git remote add origin https://github.com/Edmond0511/herdr-config.git
git fetch origin
git checkout -f -B main origin/main
```

Herdr hot-reloads mods. Pick the `my-main` layout in Settings if it is not already active.

Update later with `git pull`.

## Third-party mods

Some mods come from other authors and keep their own LICENSE files (for example `agent-chat`, `my-chat`, `excalidraw`, `file-icons`).
