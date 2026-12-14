import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, focused, hc, home, nextCommand, notify, props, readTextFile, run, theme } from "herdr";

// The prefix table follows ~/.tmux.conf (read each time the hint opens): its prefix, bind, unbind and base-index.
// The key that opens this hint lives in keys.json, so a new prefix there needs keys.json changed too.
const REPEAT_MS = 500;
const CONFIGS = ["/.tmux.conf", "/.config/tmux/tmux.conf"];
// Cells to px for resize-pane: Herdr resizes by pixels, tmux by cells.
const CELL = { left: 9, right: 9, up: 18, down: 18 };

// tmux's own defaults that Herdr can do, plus h/j/k/l focus; the config's bind and unbind apply on top.
const DEFAULTS = [
  "bind C-b send-prefix",
  "bind c new-window", "bind % split-window -h", "bind '\"' split-window -v", "bind x kill-pane", "bind & kill-window",
  "bind n next-window", "bind p previous-window", "bind z resize-pane -Z", "bind d detach-client",
  "bind Left select-pane -L", "bind Right select-pane -R", "bind Up select-pane -U", "bind Down select-pane -D",
  "bind -r h select-pane -L", "bind -r j select-pane -D", "bind -r k select-pane -U", "bind -r l select-pane -R",
  ...Array.from({ length: 10 }, (_, i) => "bind " + i + " select-window -t :=" + i),
];

const DIRS = { L: "left", R: "right", U: "up", D: "down" };
const ARROWS = { up: "Up", down: "Down", left: "Left", right: "Right" };

/** A line's words, quotes removed, up to an unquoted # or the first \; (only a binding's first command runs here). */
function words(line) {
  const out = [];
  for (const m of line.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"|(\S+)/g)) {
    if (m[3] === "\\;" || m[3]?.endsWith("\\;")) { if (m[3] !== "\\;") out.push(m[3].slice(0, -2)); break; }
    if (m[3]?.startsWith("#")) break;
    out.push(m[1] ?? (m[2] != null ? m[2].replace(/\\(.)/g, "$1") : m[3]));
  }
  return out;
}

/** tmux key names as one spelling the key handler also makes: "C-space", "Up", "%". */
const keyName = (k) => {
  const m = /^((?:[CMS]-)*)(.+)$/.exec(k);
  const base = m[2].length === 1 ? m[2] : m[2].toLowerCase() === "space" ? "space" : ARROWS[m[2].toLowerCase()] ?? m[2];
  return m[1] + (m[1] && base.length === 1 ? base.toLowerCase() : base);
};
/** "C-Space" as hc keys spells it: "ctrl+space". */
const hcKey = (k) => k.replace(/C-/g, "ctrl+").replace(/M-/g, "alt+").replace(/S-/g, "shift+").toLowerCase();
const shown = (k) => k.replace(/^C-/, "Ctrl+").replace(/^M-/, "Alt+").replace(/^Ctrl\+space$/, "Ctrl+Space").replace(/^Ctrl\+(.)$/, (_a, c) => "Ctrl+" + c.toUpperCase());

/** A tmux command as [label, herdr command, args], or null when Herdr has no such thing. */
function translate(argv, cfg) {
  const [cmd, ...rest] = argv, flag = (f) => rest.includes(f);
  const target = () => rest[rest.indexOf("-t") + 1] ?? "";
  switch (cmd) {
    case "new-window": case "neww": return ["New tab", "tab.new", {}];
    case "split-window": case "splitw": return flag("-h") ? ["Split right", "pane.split", { direction: "right" }] : ["Split down", "pane.split", { direction: "down" }];
    case "kill-pane": case "killp": return ["Close pane", "pane.close", {}];
    case "kill-window": case "killw": return ["Close tab", "tab.close", {}];
    case "next-window": case "next": return ["Next tab", "tab.next", {}];
    case "previous-window": case "prev": return ["Previous tab", "tab.prev", {}];
    case "detach-client": case "detach": return ["Minimize window", "window.minimize", {}];
    case "source-file": case "source": return ["Reload tmux config", "reload", {}];
    case "send-prefix": return ["Send prefix", "send-prefix", { second: flag("-2") }];
    case "select-window": case "selectw": {
      const n = Number(/(\d+)$/.exec(target())?.[1]);
      if (!Number.isFinite(n)) return null;
      // Windows count from base-index; Herdr's tabs from 1. With base 1, 0 is the tenth tab.
      const index = cfg.base ? (n === 0 ? 10 : n - cfg.base + 1) : n + 1;
      return index >= 1 ? ["Tab " + index, "tab.select", { index }] : null;
    }
    case "select-pane": case "selectp": {
      const d = rest.map((r) => DIRS[r.slice(1)]).find(Boolean);
      return d ? ["Focus " + d, "pane.go", { direction: d }] : null;
    }
    case "resize-pane": case "resizep": {
      if (flag("-Z")) return ["Zoom pane", "pane.zoom", {}];
      const d = rest.map((r) => DIRS[r.slice(1)]).find(Boolean);
      const n = Number(rest.find((r) => /^\d+$/.test(r)) ?? 1);
      return d ? ["Resize " + d + " " + n, "pane.resize", { direction: d, px: n * CELL[d] }] : null;
    }
  }
  return null;
}

/** The prefix table from tmux lines: { prefix, prefix2, base, table: Map(key, {label, command, args, repeat}) }. */
function parse(lines) {
  const cfg = { prefix: "C-b", prefix2: null, base: 0, table: new Map() };
  const binds = [];
  for (const line of lines) {
    const w = words(line.trim());
    if (!w.length) continue;
    if (/^set(-option)?$/.test(w[0]) || w[0] === "setw" || w[0] === "set-window-option") {
      const [name, value] = w.slice(1).filter((x) => !x.startsWith("-"));
      if (name === "prefix") cfg.prefix = keyName(value);
      if (name === "prefix2") cfg.prefix2 = value === "None" ? null : keyName(value);
      if (name === "base-index") cfg.base = Number(value) || 0;
    } else if (w[0] === "bind" || w[0] === "bind-key" || w[0] === "unbind" || w[0] === "unbind-key") binds.push(w);
  }
  for (const w of binds) {
    let i = 1, repeat = false, table = "prefix", all = false;
    for (; i < w.length && w[i].startsWith("-") && w[i].length > 1; i++) {
      if (w[i] === "-r") repeat = true;
      else if (w[i] === "-n") table = "root";
      else if (w[i] === "-a") all = true;
      else if (w[i] === "-T") table = w[++i];
    }
    if (table !== "prefix") continue;
    if (w[0].startsWith("unbind")) { if (all) cfg.table.clear(); else if (w[i]) cfg.table.delete(keyName(w[i])); continue; }
    const key = w[i] && keyName(w[i]), found = key && translate(w.slice(i + 1), cfg);
    if (!key) continue;
    if (found) cfg.table.set(key, { label: found[0], command: found[1], args: found[2], repeat });
    else cfg.table.delete(key);
  }
  return cfg;
}

/** The key as the table spells it, or null. */
function pressed(e) {
  const m = e.modifiers;
  const base = ARROWS[e.key] ?? (e.key === "space" ? "space" : e.key);
  if (m.control || m.alt) return (m.control ? "C-" : "") + (m.alt ? "M-" : "") + base.toLowerCase();
  if (ARROWS[e.key] || e.key === "space") return base;
  return e.key_char ?? (m.shift && e.key.length === 1 ? e.key.toUpperCase() : e.key);
}

function forwardKey(e, key) {
  if (["enter", "tab", "backspace", "left", "right", "up", "down", "space"].includes(e.key)) return e.key;
  if (/^[A-Z]$/.test(key)) return "shift+" + key.toLowerCase();
  if (key.length === 1 && "abcdefghijklmnopqrstuvwxyz0123456789`\\[],=-.';/".includes(key)) return key === "\\" ? "backslash" : key;
  return null;
}

export default class TmuxPrefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.repeat = false;
    this.generation = 0;
    this.all = false;
    this.cfg = parse(DEFAULTS);
    this.source = null;
    cx.spawn(async (cx) => { await this.load(); cx.notify(); });
    // keys.json's mod section sends the prefix again while this is open: pass it through.
    cx.spawn(async (cx) => {
      for (;;) {
        await nextCommand();
        this.send(hcKey(this.cfg.prefix), cx);
      }
    });
  }

  async load() {
    for (const f of CONFIGS) {
      const text = await readTextFile(home() + f).catch(() => null);
      if (text != null) { this.cfg = parse([...DEFAULTS, ...text.split("\n")]); this.source = "~" + f; return; }
    }
  }

  dismiss() {
    closeOverlay(props().overlay);
  }

  send(key, cx) {
    this.generation++;
    const terminal = focused()?.terminal;
    if (!terminal) return this.dismiss();
    // hc starts its subprocess at the call, before closing cancels this view's tasks.
    const pending = hc(["keys", terminal, key]);
    cx.spawn(async () => {
      const result = await pending;
      if (result.code !== 0) console.log("tmux-prefix: " + result.stderr);
    });
    this.dismiss();
  }

  key(e, cx) {
    cx.stop_propagation();
    if (e.key === "escape") return this.dismiss();
    const key = pressed(e), plain = !e.modifiers.control && !e.modifiers.alt && !e.modifiers.platform;
    if (plain && key === "?") {
      this.all = !this.all;
      this.repeat = false;
      this.generation++;
      cx.notify();
      return;
    }
    const b = this.cfg.table.get(key);
    if (!b) {
      const forwarded = this.repeat && plain && forwardKey(e, key);
      if (forwarded) return this.send(forwarded, cx);
      return this.dismiss();
    }
    if (b.command === "send-prefix") return this.send(hcKey(b.args.second && this.cfg.prefix2 ? this.cfg.prefix2 : this.cfg.prefix), cx);
    if (b.command === "reload") {
      cx.spawn(async () => { await this.load(); notify({ title: "tmux config reloaded", body: this.source ?? "No tmux config found", timeout: 2000 }); });
      return this.dismiss();
    }
    if (!b.repeat) this.dismiss();
    run(b.command, b.args);
    if (b.repeat) {
      this.repeat = true;
      const generation = ++this.generation;
      cx.timer.after(REPEAT_MS, () => {
        if (this.generation === generation) this.dismiss();
      });
      cx.notify();
    }
  }

  render() {
    const t = theme(), cfg = this.cfg;
    const rows = [...cfg.table].filter(([key]) => this.all || (!ARROWS[key.toLowerCase()] && !/^\d$/.test(key)));
    const sender = [...cfg.table].find(([, b]) => b.command === "send-prefix")?.[0];
    return v_flex().id("tmux-prefix").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .p(14).gap(8).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().justify_between().child(div().font_semibold().child(this.repeat ? "Repeat · " + REPEAT_MS + " ms" : shown(cfg.prefix) + " · waiting for a key"))
        .child(div().text_color(t.muted).child("Esc cancel" + (sender ? " · " + shown(sender) + " send prefix" : ""))))
      .child(v_flex().h(280).min_h(0).overflow_y_scrollbar().children(rows.map(([key, b]) =>
        h_flex().h(20).flex_none().items_center().gap(12).child(div().w(70).text_color(t.accent).child(shown(key)))
          .child(div().flex_1().child(b.label)).child(div().text_color(t.dim).child(b.repeat ? "repeat" : "")))))
      .child(div().text_color(t.muted).child((this.source ? "From " + this.source : "tmux defaults") + " · ? all bindings"));
  }
}
