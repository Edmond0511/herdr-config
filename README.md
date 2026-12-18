# herdr-config

My [Herdr](https://herdr.dev) setup: layouts, keys, settings, themes, route tags and the mods I added or wrote.
Mods Herdr ships itself are not here; a fresh install provides them.

## Set up a machine

Paste this to an agent in Herdr:

```
Read ~/.config/herdr-app/AGENTS.md, then make ~/.config/herdr-app a git checkout of https://github.com/Edmond0511/herdr-config, following the README's "Set up a machine" steps. Back up settings.json and keys.json first. Do not merge or ask per key: the repo wins.
```

The steps it runs:

```sh
cd ~/.config/herdr-app
cp settings.json settings.json.bak; cp keys.json keys.json.bak
git init
git remote add origin https://github.com/Edmond0511/herdr-config.git
git fetch origin
git checkout -f -B main origin/main
```

Then switch to the layout with `herdr-app do layout.switch --name my-main` (`cmd-shift-l` switches between layouts).

This copies everything exactly: settings, keys, themes, layouts and mods. Files Herdr owns or writes per machine stay local (see `.gitignore`): layout state, `shared.json` and the mods Herdr ships.

## Change the setup

Edit the files in `~/.config/herdr-app`, then commit and push. On another machine, `git pull` picks it up. [AGENTS.local.md](AGENTS.local.md) tells agents in Herdr the same. [RECIPE.md](RECIPE.md) describes what the layouts build.

## Third-party mods

Some mods come from other authors and keep their own LICENSE files (for example `agent-chat`, `my-chat`, `excalidraw`, `file-icons`).
