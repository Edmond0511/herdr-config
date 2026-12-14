# My Main

A dark-on-chrome Herdr window with a left sidebar of projects and agents, a tab strip on top, and a work area whose one pane can flip between a chat view and the real terminal. A Git panel and a diff tab slide in on the right. It is a clone of Herdr's `main` layout with the sidebar, chat and Git mods swapped for custom ones.

## What you see

Left to right:

- **Sidebar, 268px wide**, background `chrome`, not resizable by drag (min 44, max 480; it folds to a rail). Top to bottom:
  - Top row, 46px, a window-drag area. It holds a "Search or run" field (28px high, Herdr icon, shortcut hint at 210px width or more) and a sidebar toggle button. With macOS traffic lights shown (`[12, 16]`) the search field moves under them and only the toggle stays in the row.
  - Two lists split evenly (weight 1 each, min 90px each), divided by a 1px line that turns accent on hover: **Projects** (spaces as a tree, a "+" button for a new space, a recent-session history under it) and the **agents** list for the active space.
  - Footer, 32px: a machine picker ("This computer" or a machine name, 28px high) on the left, a settings button on the right. A 5px accent dot sits on the settings button when an app update is ready.
- **Work column**:
  - Tab strip, 46px, a window-drag area, from the shipped `sheet-tabs` mod.
  - Work body: an 8px margin on the right and 8px at the bottom, none on the left (the left margin is hidden). Inside is the **sheet**, a rounded panel (corner radius 11) on the `background` color with a 1px `border` divider.
  - The sheet holds a **chat-view** stack (chat panel or terminal panel) and, to its right, a **panel** column that starts hidden. The panel is 368px wide (min 280, max 900), padded `[1, 0]`, and holds a stack of the shipped `files` and `changes` mods, both with `bare: true`; `files` is active.
- **Changes panel**, far right, outside the sheet row, 368px wide, starts hidden. It is the custom `better-changes` mod.
- Window: `titlebar: "none"`, traffic lights at `[12, 16]`, terminal padding `[6, 18]`, themes `paper` (light) and `graphite` (dark).

The terminal pane has a 42px header on top (always shown) containing the chat/terminal toggle. Pane border is 1px in `background` color, focus ring 1px `accent`, unfocused veil 0.15, pane gap 1, `lone: true`.

## How it behaves

Agent status in the sidebar agents list (grouped in this order: Needs you, Done, Working, Idle; the rank is blocked 4, done 3, working 2, idle 1):

- **blocked**: an 18px high pill, radius 5, text "Needs you" (just "!" when the sidebar is narrow), text 10.5px semibold in the theme's blocked color on a 15% tint of it. The list heading also shows "N needs you" in that color.
- **working**: a 12px spinner icon (`mods/workspace-chrome/spinner.svg`), 900ms per turn, in a fixed vivid color.
- **done** and **idle**: both show a 13px green check circle (`circle-check.svg`). Idle rows that are not focused use muted text.
- A helper (sub-agent) row that is blocked forces its parent group open. An `error` helper shows as blocked.

Clicks and keys:

- Click an agent row: focuses its pane. Double click or the rename path runs `pane.rename`. Pinning an agent sets the terminal label `herdr.pinned=1`: hover a session row and click its pin, or press `cmd-shift-.` for the focused agent. Pinned sessions move from their project card into a "Pinned" card at the top of Projects, from every space. Their desktop notifications start with 📌 and play the banner sound, and the Dock badge counts pinned agents that are blocked or done.
- Click the search field: opens the command palette (`app.palette`). Click a space: selects it. The "+" button runs `space.new`. Machine picker opens a 220x320 popup with "Add machine" and "Manage machines".
- Session history under Projects: click a past session to open its folder in a new space running `claude --resume <id>`. The history icon opens the `pond-history` dialog (880px wide, 80% high), also in the palette as "Session history".
- Chat/terminal toggle in the pane header flips the `chat-view` stack between `chat-panel` and `terminal-panel` (`layout.select`). The choice is remembered per session. Default view comes from the shared value `herdr-chat.default-view` (`chat` or `terminal`).
- Desktop notifications fire when an agent turns blocked or done while the window is inactive or the agent is not focused, and are cleared when it is handled. Sub-agents are skipped. Clicking a notification focuses the agent.
- Better Changes shows a Changes tab and a Commit (history) tab, tree or flat file view, inline or split diff, status refresh every 10s. Clicking a file opens a diff tab in the centre. A commit row can open its GitHub commit page in the browser.

Keys (from `keys.json`, global section): `cmd-b` toggles the sidebar, `cmd-shift-g` toggles `changes-panel`, `cmd-alt-m` / `cmd-alt-p` / `cmd-alt-k` open chat model, permissions and context, `cmd-n` opens `new-worktree`, `cmd-p` the picker, `cmd-shift-l` switches layout.

## Built from

Node tree (ids kept; sizes in px unless noted):

```
row (root options: pane_gaps, sidebar_button, space_marks, helpers)
  column
    row id=root, background chrome, cloned_from main 0.1.21
      column id=sidebar 268 (min 44, max 480, resizable false)
        block sidebar-top    mod my-side {part:"top"}     46, window_drag
        column sidebar-lists (divider 1px border, hover/active accent)
          block spaces       mod my-side {part:"spaces"}  weight 1, min 90
          block agents       mod my-side {part:"agents"}  weight 1, min 90
        block sidebar-footer mod my-side {part:"foot"}    32
      column id=work
        block tabs           mod sheet-tabs               46, window_drag
        row work-body
          row sheet-left-margin 8, hidden
          row sheet (radius 11 on chrome, divider 1px border)
            stack chat-view
              block chat-panel      mod my-chat, radius 10
              block terminal-panel  tab:active, pane header = my-chat 42px, always
            column panel 368, min 280, max 900, hidden, padding [1,0]
              stack panel-body, active files
                block files    mod files   {bare:true}
                block changes  mod changes {bare:true}
          row sheet-right-margin 8
        row work-bottom 8
    block mod desktop-notifications, size 0
  block changes-panel, hidden, mod better-changes, 368
```

Layout options (choice settings, defaults in the file): `pane_gaps` off/4/8/12 (each non-off value sets sheet gap and rounded 11px bordered panes), `sidebar_button` rail or hide, `space_marks` color or letter, `helpers` show or folded.

Mods:

- **Shipped by Herdr** (listed in `installed.json`, not described here): `sheet-tabs`, `files`, `changes`.
- **my-side**: clone of shipped `sheet-side` 0.1.21, `place: none`. One mod, four roles chosen by `props.part`: `top`, `spaces`, `agents`, `foot`. Files: main.js, sidebar.js, spaces.js, agents.js, menus.js, projects.js, history.js, icons/. Calls `run` (`pane.focus`, `pane.rename`, `terminal.pin`, `terminal.peek`, `space.new`, `space.select`, `app.palette`, `app.settings`, `mod.open`), `hc label`, `hc get --json`, `openOverlay`. Uses icons from `mods/workspace-chrome` (shipped).
- **my-chat**: from github.com/SimonBystromTableCheck/herdr-mods, item `agent-chat`, renamed `my-chat` (version 1.8.1, LICENSE kept). `place: none`. Roles: the `chat-panel` block, and the pane header (`header.js`). Palette entries `my-chat.model`, `my-chat.permissions`, `my-chat.context`. A native chat runs a Python bridge (`bridge/bridge.py` around `claude -p` stream-json, `bridge/codex_bridge.py` around `codex app-server`) on a unix socket under a short private folder; `bridge/client.py` sends one request. `readers/` (Python) read the other harnesses (claude code, codex, pi, opencode). Calls `hc label`, `hc` run, `layout.select`.
- **desktop-notifications**: draws nothing, docked in a 0px block, polls `agents()` every 2000ms. Sends through `terminal-notifier` (macOS, a Herdr-icon copy at `~/Applications/Herdr Notifier.app` is preferred when present), else `osascript`, else `notify-send` on Linux.
- **better-changes**: version 2.7.0, `place: none`, popup overlay 1x1 frameless. Roles by props: sidebar (default), diff tab, `pane-header`, and a panel-key mode. Files: main.js, panel.js, settings.js, syntax.js, file-icons.js, git/, views/. Settings under `settings` in its `mod.json`: `refresh.status` 10s; limits 1000 files, 1500 diff lines, 4000 line length, 50 commits per page; default view tree, diff inline.
- **pond-history**: from the same herdr-mods repo (item `pond-history`, version 1.0.0). A dialog, 880px wide, 0.8 high. `index.py` (Python 3) lists past Claude sessions; `my-side/history.js` also runs it with argument 300, the dialog with 500. It keeps `.cache.json` next to itself (not part of a fresh build). Opens a session with `run("space.new" | "tab.new", { folder, argv: ["claude","--resume",id] })`.

Art: no custom images for this layout. `preview` points at the shipped sheet-tabs preview.

## Watch out

Network: none of the added mods open a connection themselves. `my-chat` starts `claude` and `codex`, which reach their own services. `better-changes` opens a GitHub commit URL in the browser (`cx.open_url`) when you click it.

Programs run (`exec`, `hc`, `python3`):

- `my-side`: `hc` (`label`, `get`), `python3 mods/pond-history/index.py`, `git rev-parse`, `test -d`.
- `my-chat`: `python3 -I` for the bridge and client, `sh` plus `nc -U` for the socket, `hc`, `claude`, `codex`, `ps`, `powershell.exe` on Windows, `sh` helper scripts for image copy and prepare. `images.js` also builds an `hc exec --on <machine> python3 -c` command to read a remote image.
- `desktop-notifications`: `perl` (as a 10s timeout wrapper), `terminal-notifier`, `osascript`, `notify-send`, `sh`, `test`.
- `better-changes`: `git` (status, diff, log, commit, amend).
- `pond-history`: `python3`, `test -d`.

Reads outside own folder:

- `pond-history/index.py` reads `~/.claude/projects/*/*.jsonl`.
- `my-side/history.js` reads `~/.claude/sessions/<pid>.json`.
- `my-chat` reads `~/.claude/...`, `~/.cvm/active-profile` and the other harnesses' session folders, and writes its state under its own app-home state folder and the sent-images folder.
- `better-changes` reads `mods/<name>/mod.json` of other mods and the file-icons pack `icons.json`, and every repository you open.

Gotchas:

- `my-chat/gateway.js` calls `mods/pond-profiles/ctl.py`, which is not in this repo. Model lists for gateway profiles stay empty without it. Everything else works.
- Python 3 must be on PATH for the history list and the chat bridge. `terminal-notifier` is optional on macOS (falls back to `osascript`).
- The `changes-panel` block id and the `my-chat` / `better-changes` mod names must match what `keys.json` references, or `layout.toggle:changes-panel` and `my-chat.model` do nothing.
- The `terminal-panel` header height is 42, and the tab strip and sidebar top row are 46. Changing one without the others misaligns the tab labels (sidebar top uses `pt(11)` to line up).
- `preview` in the layout points at a shipped mod's preview file, so a build needs a `preview.png` of its own.
- `pane_gaps` 4, 8 and 12 each override the sheet and pane radius and gap; picking Off keeps the default pane (gap 1).
- `keys.json` is the person's key set, not a fixed part of the layout. It merges per Herdr's step 4: add its sections and keys, and ask before replacing a key already in use. This setup adds `cmd-shift-g`, `cmd-alt-m`, `cmd-alt-p`, `cmd-alt-k`, `cmd-shift-e` (excalidraw), `cmd-g` (`open-vscode`) and `cmd-shift-n` (`new-project`) on top of the usual bindings.
- `settings.json` is personal preference (zoom 0.9, font size 13, weight 500, sounds on, per-layout options such as `pane_gaps: "12"` and `space_marks: "letter"` for `my-main`). Copying it is optional.

## Done when

- `herdr-app check` passes for `my-side`, `my-chat`, `desktop-notifications`, `better-changes` and `pond-history`.
- `layout.switch` to `my-main` shows a 268px sidebar with Projects and agents lists, a 46px tab strip and a rounded work sheet.
- `cmd-shift-g` shows and hides the 368px changes panel; `cmd-b` folds the sidebar to a rail.
- The pane header's toggle flips between the chat view and the terminal and the choice survives a tab switch.
- An agent that needs input shows a "Needs you" pill and raises a desktop notification while the window is in the background; a working agent shows the spinner.
- Opening the session history lists past Claude sessions, and picking one starts `claude --resume` in a new space.
- In a Git repo, the Changes panel lists changed files and a click opens a diff tab.

# Orca

A second layout in the same setup (`layouts/orca.json`), built as a Conductor-style workbench. A nav and project list on the left, a tab row with action buttons above one large pane, a files/changes panel on the right and a 28px status bar along the bottom.

## What you see

- Root column on the `canvas` background. Top: a body row. Bottom: a **status row, 28px**, left to right: usage limits (weight 2, min 130, left aligned, shows remaining), commands (weight 1), resources (150px), live ports (64px), machine (120px).
- **Sidebar 268px** (`chrome`, min 44, max 480): brand 46px (`workspace-chrome`), nav 101px (`sidebar-nav`), spaces list (`better-sidebar`, weight 1, min 90), agents list (`better-sidebar` with `view: "agents"`, hidden at start, toggled by `cmd-shift-a`), footer 69px.
- **Work column**: a 42px tab row (my-tabs, then `t3-actions` 108px on `chrome`, then a 36px panel toggle), then the main pane (radius 10, gap 8, 1px border, 1px accent focus ring, 30px always-visible pane header from `my-pane`). The right **panel** is 368px (min 280, max 900), hidden at start, a stack of `files-open-with` and `better-changes`, `files` active.
- Two 0px blocks: `desktop-notifications` and `hibernate`.

## Built from

- **Shipped**: `workspace-chrome`.
- **sidebar-nav**: nav buttons that run `mod.open`.
- **better-sidebar**: spaces, agents, footer and the panel toggle (`view`: default, `agents`, `footer`, `panel-toggle` with `target: "panel"`).
- **my-tabs**: tab strip, minimize/maximize/close, sidebar toggle, panel toggles, opens `excalidraw`. Uses **excalidraw** (own `LICENSE` and `LICENSE-excalidraw.txt`). Windows button art: `win-min.svg`, `win-max.svg`, `win-restore.svg`, `win-close.svg`.
- **t3-actions**: adapted from t3-actions in JinJieBeWater/herdr-t3 (Apache-2.0); runs configured commands with `terminal.open { argv: ["sh","-c",cmd] }` and resizes panels with `layout.resize`.
- **my-pane**: pane header with split-right, split-down, zoom, unzoom, close icons (`pane.split`, `pane.zoom`, `pane.close`, `pane.focus`).
- **files-open-with**: Herdr's `files` modified for an "Open with" menu and a file viewer tab. Uses **file-icons** (Material Icon Theme license file kept).
- **better-changes**: the same mod as in My Main.
- **usage-limits**, **my-status**, **resources**, **live-ports**, **hibernate**, **desktop-notifications**.

## Watch out

- Network: none of these open connections themselves. `usage-limits` runs `helpers/claude-usage.sh` and `helpers/codex-limits.sh`, which call the `claude` and `codex` CLIs (they reach their own services); the helpers read no tokens.
- Programs run: `my-status` runs `gh pr view` and `open`; `resources` runs `sysctl` and `ps`; `live-ports` runs `lsof`, `ss`, `kill` and `git`; `hibernate` runs `hc` (`get`, `ls`, `run`, `send`, `keys`, `interrupt`), `pgrep`, `lsof`, `kill`, `ps`; `my-tabs` runs `git rev-parse`; `files-open-with` runs `open -a`, `open -R`, `sh`, `git`; `usage-limits` runs `hc get` and `sh` helpers.
- Reads outside own folder: `usage-limits` reads `~/.claude` (or `CLAUDE_CONFIG_DIR`) and `~/.codex/sessions` (or `CODEX_HOME`); `hibernate` reads `~/.claude/sessions/<pid>.json`; `files-open-with` and `file-icons` read project files; `live-ports` reads `/proc` on Linux.
- `my-status` needs the `gh` CLI signed in for the PR chip. `resources` and the Finder actions are macOS only.
- Orca-only keys live in `keys.json` under `layout:orca`: `cmd-shift-a` (`layout.toggle:agents`), `cmd-shift-b` (`better-sidebar.toggle-panel`), `cmd-alt-]` / `cmd-alt-[` (next and previous space), `cmd-]` / `cmd-[` (next and previous agent), `cmd-w` (`my-tabs.close-tab`), `cmd-shift-w` (`my-tabs.close-pane`).
- Switching layouts keeps the `my-main` layout files untouched; `cmd-shift-l` (`layout.switch`) goes back.
