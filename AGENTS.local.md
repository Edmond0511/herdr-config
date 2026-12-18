# This setup

This folder is a git checkout of https://github.com/Edmond0511/herdr-config
(branch `main`). The repo is the source of truth for `settings.json`,
`keys.json`, `themes/`, `layouts/` and the mods added to `mods/`. Every machine
should match it exactly. `.gitignore` lists what stays local: layout state,
`shared.json`, backups and the mods Herdr ships.

- **Changing the setup:** edit the files here, check them (no `*.error` files,
  `herdr-app check mods/<name>` passes for a changed mod), then commit and push
  so the other machines get it. Never commit secrets.
- **Updating this machine:** `git pull`.
- **Machine differences:** make the change work on every machine instead of
  editing one machine's copy. For example, `mods/my-side/updates.js` checks
  both `claude-code` and `claude-code@latest`, because machines install
  Claude Code under either Homebrew cask.
- **Layout state:** hiding or resizing a block from the app is saved in
  `layouts/.state/`, which is not synced. To change a layout on every machine,
  edit `layouts/<name>.json`.
- **Third-party mods not in this repo:** `notes`, `pond-profiles` and
  `pond-routing`. `my-chat` offers to install them when needed.
