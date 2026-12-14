# herdr-config

My [Herdr](https://herdr.dev) setup: layouts, keys, settings, themes, route tags and the mods I added or wrote.
Mods Herdr ships itself are not here; a fresh install provides them.

## Add it in Herdr

Paste this to an agent in Herdr:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/Edmond0511/herdr-config
```

It copies the `my-main` and `orca` layouts and their mods, merges `keys.json`, and switches to the layout. [RECIPE.md](RECIPE.md) describes what it builds.

## Keep a machine in sync instead

To make `~/.config/herdr-app` itself track this repo (then `git pull` updates it):

```sh
cd ~/.config/herdr-app
git init
git remote add origin https://github.com/Edmond0511/herdr-config.git
git fetch origin
git checkout -f -B main origin/main
```

## Third-party mods

Some mods come from other authors and keep their own LICENSE files (for example `agent-chat`, `my-chat`, `excalidraw`, `file-icons`).
