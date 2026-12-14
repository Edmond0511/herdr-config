// Scratch palette picker. Edits go to settings.json "colors" at once so the real window recolors;
// Keep commits them, Discard or closing the window writes the colors from before back.
import { View, div, image, Background, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, props, closeOverlay, appHome, readTextFile, writeTextFile, exec, layouts, checking } from "herdr";

const GROUPS = [
  ["Surfaces", ["canvas", "chrome", "surface", "background", "popover", "raised", "hover", "selected"]],
  ["Lines", ["border", "input"]],
  ["Text", ["foreground", "muted", "dim"]],
  ["Accent", ["accent", "accent_foreground", "solid", "solid_foreground", "selection"]],
  ["Status", ["working", "blocked", "done", "idle", "unknown"]],
  ["Terminal", ["cursor", ...Array.from({ length: 16 }, (_, i) => "ansi" + i)]],
];

const PRESETS = [
  "#61afef", "#c678dd", "#e06c75", "#d19a66", "#e5c07b", "#98c379", "#56b6c2", "#ec4899",
  "#0b0d10", "#1b1f26", "#2d333d", "#4b5361", "#9aa1ad", "#e6e8ec", "#f2eadc", "#f7f7f5",
];
const RECENT_MAX = 8;
const WHEEL = 200;

const HEX = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i;
const norm = (s) => { const m = HEX.exec(s.trim()); return m ? "#" + (m[1] + (m[2] ?? "")).toLowerCase() : null; };

function toHsv(hex) {
  const n = parseInt(hex.slice(1, 7), 16), r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max ? d / max : 0, max];
}
function fromHsv(h, s, v, alpha = "") {
  const f = (k) => { const x = (k + h / 60) % 6; return v - v * s * Math.max(0, Math.min(x, 4 - x, 1)); };
  return "#" + [f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("") + alpha;
}
const clamp = (x) => Math.min(1, Math.max(0, x));

export default class ColorDecider extends View {
  init(_props, cx) {
    this.settingsPath = appHome() + "/settings.json";
    this.layoutPath = appHome() + "/layouts/my-main.json";
    this.overrides = {};
    this.saved = {};
    this.selected = "accent";
    this.hsv = [0, 0, 0];
    this.drag = null;
    this.recent = JSON.parse(localStorage.getItem("recent") ?? "[]");
    this.showSave = false;
    this.status = "";
    this.backedUp = false;
    this.queued = false;
    this.queue = Promise.resolve();
    this.hex = InputState.new({ placeholder: "#rrggbb" });
    this.hex.on("change", (_e, cx) => {
      const v = norm(this.hex.value());
      if (v && v !== this.current(this.selected)) { this.hsv = toHsv(v); this.set(this.selected, v, cx, false); this.remember(v); }
    });
    this.themeName = InputState.new({ placeholder: "theme name" });
    this.themeName.on("submit", (_e, cx) => this.saveTheme(cx));
    cx.spawn(async (cx) => {
      const raw = await readTextFile(this.settingsPath);
      this.saved = { ...(JSON.parse(raw ?? "{}").colors ?? {}) };
      this.overrides = { ...this.saved };
      this.select(this.selected);
      cx.notify();
    });
  }

  dirty() { return JSON.stringify(this.overrides) !== JSON.stringify(this.saved); }

  current(name) { return this.overrides[name] ?? theme()[name]; }

  select(name) {
    this.selected = name;
    const c = this.current(name) ?? "";
    this.hex.set_value(c);
    if (norm(c)) this.hsv = toHsv(c);
  }

  remember(c) {
    this.recent = [c, ...this.recent.filter((x) => x !== c)].slice(0, RECENT_MAX);
    localStorage.setItem("recent", JSON.stringify(this.recent));
  }

  // One write in flight plus at most one queued; the queued one reads the latest colors,
  // so a drag's many moves collapse into a few writes.
  persist(cx) {
    if (!this.queued) {
      this.queued = true;
      this.queue = this.queue.then(() => { this.queued = false; return this.writeColors({ ...this.overrides }); })
        .catch((e) => { this.status = "Write failed: " + e; });
    }
    cx.spawn(async (cx) => { await this.queue; cx.notify(); });
  }

  async writeColors(colors) {
    if (checking()) return;
    const raw = (await readTextFile(this.settingsPath)) ?? "{}";
    if (!this.backedUp) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await writeTextFile(this.settingsPath + ".bak-colors-" + stamp, raw, null);
      const lay = await readTextFile(this.layoutPath);
      if (lay != null) await writeTextFile(this.layoutPath + ".bak-colors-" + stamp, lay, null);
      this.backedUp = true;
    }
    const json = JSON.parse(raw);
    if (Object.keys(colors).length) json.colors = colors; else delete json.colors;
    await writeTextFile(this.settingsPath, JSON.stringify(json, null, 2) + "\n", raw);
  }

  async close() {
    await this.queue;
    if (this.dirty()) await this.writeColors(this.saved);
  }

  keep(cx) { this.saved = { ...this.overrides }; this.status = "Kept"; cx.notify(); }

  discard(cx) {
    this.overrides = { ...this.saved };
    this.persist(cx);
    cx.timer.after(400, (cx) => { this.select(this.selected); cx.notify(); });
    cx.notify();
  }

  set(name, value, cx, syncInput = true) {
    this.overrides[name] = value;
    if (syncInput) this.hex.set_value(value);
    this.status = "";
    this.persist(cx);
    cx.notify();
  }

  pick(c, cx) { this.hsv = toHsv(c); this.set(this.selected, c, cx); this.remember(c); }

  setHsv(h, s, v, cx) {
    this.hsv = [h, s, v];
    const alpha = (this.current(this.selected) ?? "").slice(7);
    this.set(this.selected, fromHsv(h, s, v, alpha), cx);
  }

  // Positions arrive in window px; dividing by the event's bounds keeps the math zoom-free.
  dragTo(e, cx) {
    const b = e.bounds, p = e.local_position;
    if (!b || !p) return;
    const [h, s, v] = this.hsv;
    if (this.drag === "wheel") {
      const dx = p.x / b.width - 0.5, dy = p.y / b.height - 0.5;
      this.setHsv((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, clamp(Math.hypot(dx, dy) * 2), v || 1, cx);
    } else if (this.drag === "value") {
      this.setHsv(h, s, clamp(p.x / b.width), cx);
    }
  }

  dragEnd(cx) {
    if (!this.drag) return;
    this.drag = null;
    const c = this.current(this.selected);
    if (norm(c ?? "")) this.remember(c);
    cx.notify();
  }

  unset(name, cx) {
    delete this.overrides[name];
    this.persist(cx);
    cx.timer.after(400, (cx) => { if (this.selected === name) this.select(name); cx.notify(); });
    cx.notify();
  }

  reset(cx) {
    this.overrides = {};
    this.persist(cx);
    cx.timer.after(400, (cx) => { this.select(this.selected); cx.notify(); });
    cx.notify();
  }

  copyJson(cx) {
    const json = JSON.stringify({ colors: this.overrides }, null, 2);
    cx.spawn(async (cx) => {
      await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", json]);
      this.status = "Copied " + Object.keys(this.overrides).length + " overrides";
      cx.notify();
    });
  }

  saveTheme(cx) {
    const name = this.themeName.value().trim();
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) { this.status = "Theme name: letters, digits, - and _"; cx.notify(); return; }
    if (layouts().includes(name)) { this.status = "A layout is named " + name + "; its theme would only show there"; cx.notify(); return; }
    const t = theme();
    const term = new Set(["background", "foreground", "selection", "cursor", ...Array.from({ length: 16 }, (_, i) => "ansi" + i)]);
    const out = {
      background: t.background.slice(0, 7), foreground: t.foreground.slice(0, 7), selection: t.selection.slice(0, 7),
      cursor: (t.cursor ?? t.foreground).slice(0, 7),
      ansi: Array.from({ length: 16 }, (_, i) => t["ansi" + i].slice(0, 7)),
      colors: Object.fromEntries(Object.entries(t).filter(([k]) => !term.has(k))),
    };
    const path = appHome() + "/themes/" + name + ".json";
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(path, JSON.stringify(out, null, 2) + "\n", null);
        this.status = "Saved themes/" + name + ".json";
        this.showSave = false;
      } catch (e) {
        this.status = "Not saved (exists?): " + e;
      }
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const dot = (c, size) => div().size(size).flex_none().rounded_full().border_1().border_color(t.input).bg(c);
    const link = (id, text, action) => stop(div().id(id).text_size(11).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).on_click(action).child(text));
    const label = (text) => div().text_size(10.5).font_semibold().text_color(t.dim).child(text);

    const sel = this.selected, cur = this.current(sel) ?? "#000000";
    const [h, s, v] = this.hsv;
    const rad = (h * Math.PI) / 180, r = (s * WHEEL) / 2;
    const thumb = (x, y) => div().absolute().left(x - 8).top(y - 8).size(16).rounded_full()
      .border_2().border_color("#ffffff").shadow_md().bg(cur.slice(0, 7));

    // A press inside starts a drag; moves and the release are followed window-wide.
    const draggable = (el, kind) => el
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.drag = kind; this.dragTo(e, cx); })
      .on_window_mouse_move((e, cx) => {
        if (this.drag !== kind) return;
        if (e.pressed_button !== "left") return this.dragEnd(cx);
        this.dragTo(e, cx);
      })
      .on_window_mouse_up("left", (_e, cx) => this.dragEnd(cx));

    const wheel = draggable(div().id("wheel").relative().size(WHEEL).flex_none().cursor_crosshair()
      .child(image("mods/color-decider/wheel.png").size(WHEEL))
      .child(div().absolute().left(0).top(0).size(WHEEL).rounded_full()
        .bg("#000000" + Math.round((1 - v) * 255).toString(16).padStart(2, "0")))
      .child(thumb(WHEEL / 2 + r * Math.cos(rad), WHEEL / 2 + r * Math.sin(rad))), "wheel");

    const track = PathBuilder.fill().add_polygon([[0, 0], ["100%", 0], ["100%", "100%"], [0, "100%"]], true).build();
    const value = draggable(div().id("value").relative().w(WHEEL).h(12).flex_none().cursor_pointer()
      .child(div().size_full().rounded_full().overflow_hidden().border_1().border_color(t.input)
        .child(window.paint_path(track, Background.linear_gradient(90, "#000000", fromHsv(h, s, 1))).size_full()))
      .child(thumb(v * WHEEL, 6)), "value");

    const swatches = (id, colors) => h_flex().gap(6).flex_wrap().children(colors.map((c) =>
      stop(div().id(id + c).cursor_pointer().on_click((_e, cx) => this.pick(c, cx))
        .child(dot(c, 18).when(c === cur, (el) => el.border_2().border_color(t.foreground))
          .hover((st) => st.border_color(t.foreground))))));

    const picker = v_flex().items_center().gap(14).px(16).pt(16).pb(14)
      .child(wheel)
      .child(value)
      .child(h_flex().w(WHEEL).gap(10).items_center()
        .child(dot(cur, 30))
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(12).font_semibold().child(sel))
          .child(stop(div().id("hex-wrap").child(Input.new(this.hex).h(24).px(6).rounded(5).border_1().border_color(t.input)
            .bg(t.background).text_size(11.5).text_color(t.foreground))))))
      .child(v_flex().w(WHEEL).gap(6)
        .when(this.recent.length > 0, (el) => el.child(label("Recent")).child(swatches("rc-", this.recent)))
        .child(label("Presets")).child(swatches("ps-", PRESETS)));

    const known = new Set(GROUPS.flatMap(([, n]) => n));
    const other = Object.keys(t).filter((k) => !known.has(k));
    const groups = [...GROUPS, ["Other", other]]
      .map(([g, names]) => [g, names.filter((n) => n in t || n in this.overrides)])
      .filter(([, names]) => names.length);

    const row = (name) => {
      const c = this.current(name), over = name in this.overrides;
      return stop(h_flex().id("r-" + name).h(24).px(14).gap(8).items_center().cursor_pointer()
        .when(name === sel, (el) => el.bg(t.selected)).hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => { this.select(name); cx.notify(); })
        .child(dot(c, 12))
        .child(div().flex_1().text_size(12).text_color(over ? t.foreground : t.muted).child(name))
        .child(div().text_size(10.5).text_color(t.dim).child(c ?? ""))
        .child(over
          ? stop(div().id("x-" + name).w(12).text_size(12).text_color(t.dim).hover((st) => st.text_color(t.foreground))
              .on_click((_e, cx) => { cx.stop_propagation(); this.unset(name, cx); }).child("×"))
          : div().w(12)));
    };

    const list = v_flex().id("list").flex_1().min_h(0).overflow_y_scrollbar().pb(8).border_t_1().border_color(t.border)
      .children(groups.map(([g, names]) =>
        v_flex().child(div().px(14).pt(10).pb(4).child(label(g))).children(names.map(row))));

    const button = (id, text, primary, action) => stop(h_flex().id(id).h(26).px(12).items_center().rounded(6).text_size(11.5)
      .cursor_pointer().on_click(action)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((st) => st.opacity(0.85)).child(text));

    const footer = v_flex().gap(8).px(14).py(10).border_t_1().border_color(t.border)
      .when(this.showSave, (el) => el.child(h_flex().gap(6).items_center()
        .child(stop(div().id("name-wrap").flex_1().child(Input.new(this.themeName).h(26).px(8).rounded(6).border_1()
          .border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground))))
        .child(button("save", "Save", true, (_e, cx) => this.saveTheme(cx)))))
      .child(h_flex().gap(12).items_center()
        .child(link("reset", "Clear all", (_e, cx) => this.reset(cx)))
        .child(link("copy", "Copy JSON", (_e, cx) => this.copyJson(cx)))
        .child(link("save-theme", "Save theme", (_e, cx) => { this.showSave = !this.showSave; cx.notify(); }))
        .child(div().flex_1())
        .child(button("discard", "Discard", false, (_e, cx) => this.discard(cx)))
        .child(button("keep", "Keep", true, (_e, cx) => this.keep(cx))))
      .when(Boolean(this.status), (el) => el.child(div().text_size(11).text_color(t.muted).child(this.status)));

    return v_flex().id("root").size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(34).px(14).items_center().gap(8)
        .child(div().text_size(12.5).font_semibold().child("Colors"))
        .when(this.dirty(), (el) => el.child(div().size(6).rounded_full().bg(t.accent)))
        .child(div().flex_1())
        .child(stop(div().id("close").px(4).text_size(14).text_color(t.dim).cursor_pointer().hover((st) => st.text_color(t.foreground))
          .on_click(() => closeOverlay(props().overlay)).child("×"))))
      .child(picker).child(list).child(footer);
  }
}
