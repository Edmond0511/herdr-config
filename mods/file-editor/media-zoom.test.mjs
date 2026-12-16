import test from "node:test";
import assert from "node:assert/strict";
import { events, view } from "../../../../docs/tests/mod-view.mjs";
import * as mediaZoom from "./media-zoom.mjs";
import * as edit from "./edit.js";
import { formatShortcut } from "./shortcut.js";

const { dimensions, layout, zoomAt, stepScale, doubleClick, labels } = mediaZoom;
const diagram = { width: 4800, height: 1200, displayWidth: 2400, displayHeight: 600 };
const page = { width: 1391, height: 1800, page: 1, pages: 3 };
const split = { width: 360, height: 600 };
const appZoom = 2;
const windowSize = (width, height) => ({ width: width * appZoom, height: height * appZoom });
const actual = { mode: "custom", scale: 1, panX: 0, panY: 0 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} should be ${b}`);

test("a narrow split fits the available diagram pixels and the rendered PDF page", () => {
  const picture = dimensions("image", diagram);
  const fit = layout(picture, split);
  near(fit.fit, 0.14);
  near(fit.width, 336);
  near(fit.height, 84);
  assert.equal(fit.maxScale, 4);
  const thin = layout(picture, { width: 96, height: 600 });
  near(thin.minScale, 0.03);
  near(stepScale(thin, -1), thin.fit);
  const pdf = layout(dimensions("pdf", page), split);
  near(pdf.scale, 336 / 1391);
  assert.equal(pdf.canPan, false);
  assert.equal(pdf.maxScale, 4);
  assert.equal(labels(pdf).tip, "24% of rendered page (1391 × 1800 px) · click to fit");
  assert.equal(labels(layout(dimensions("pdf", page), split, { ...actual, scale: 2 })).tip,
    "200% of rendered page (1391 × 1800 px) · click to fit · magnified beyond rendered pixels");
  for (const width of [100000, 4000000]) {
    const size = dimensions("svg", { width, height: 20 });
    const ultraWide = layout(size, split);
    assert.equal(labels(ultraWide).pct, "<1%");
    assert.equal(labels(layout(size, split, { ...actual, scale: 0.0099 })).pct, "<1%");
    assert.equal(labels(layout(size, split, { ...actual, scale: 0.01 })).pct, "1%");
    near(ultraWide.minScale, ultraWide.fit);
    assert.deepEqual(zoomAt(ultraWide, ultraWide.fit / 2), { mode: "fit" });
    near(zoomAt(ultraWide, ultraWide.fit * 1.1).scale, ultraWide.fit * 1.1);
  }
});

test("small rasters and sized SVGs open at their own size, and an unsized SVG fits the pane", () => {
  const icon = dimensions("image", { width: 48, height: 48 });
  const fit = layout(icon, split);
  assert.equal(fit.width, 48);
  assert.equal(fit.height, 48);
  assert.equal(fit.maxScale, 8);
  assert.equal(labels(fit).actualOn, false);
  assert.equal(labels(fit).tip, "100% of image (48 × 48 px) · click to fit");
  assert.equal(labels(layout(icon, split, { ...actual, scale: 2 })).tip,
    "200% of image (48 × 48 px) · click to fit · magnified beyond image pixels");
  const vector = dimensions("svg", { width: 48, height: 48, viewBox: true });
  assert.equal(layout(vector, split).scale, 1);
  assert.equal(layout(vector, split).maxScale, 4);
  assert.equal(labels(layout(vector, split)).tip, "100% of SVG (48 × 48 viewBox) · click to fit");
  assert.equal(labels(layout({ ...vector, viewBox: false }, split)).tip, "100% of SVG (48 × 48 px) · click to fit");
  assert.equal(labels(layout(vector, split, { ...actual, scale: 1.25 })).tip,
    "125% of SVG (48 × 48 viewBox) · click to fit · magnified beyond rendered SVG pixels");
  const unsized = dimensions("svg", { width: 200 });
  assert.equal(unsized.width, 300);
  assert.equal(unsized.height, 150);
  const relative = layout(unsized, split);
  near(relative.fit, 336 / 300);
  assert.equal(relative.maxScale, 8);
  assert.equal(labels(relative).actual, null);
  assert.equal(labels(relative).tip, "100% of fit (SVG has no declared dimensions) · click to fit");
  near(stepScale(relative, 1), relative.fit * 1.25);
  assert.equal(labels(layout(unsized, split, doubleClick(relative))).pct, "200%");
  for (const kind of ["image", "pdf"]) assert.equal(labels(layout(dimensions(kind, {}), split)).actual, null);
});

test("1:1 and the tooltips identify the downsampled pixels on both sides of the toolbar breakpoints", () => {
  const at = (kind, media, width, state = actual) => labels(layout(dimensions(kind, media), { ...split, width }, state));
  const full = at("image", diagram, 380);
  assert.equal(full.tip, "100% of preview (2400 × 600 px, downsampled from 4800 × 1200 px) · click to fit");
  assert.equal(full.actualTip, "100% of preview (2400 × 600 px, downsampled from 4800 × 1200 px)");
  assert.equal(full.actualOn, true);
  assert.equal(full.resolution, "Preview 2400 × 600");
  assert.equal(at("image", diagram, 379).resolution, null);
  assert.equal(at("image", diagram, 310).actual, "1:1 preview");
  assert.equal(at("image", diagram, 309).actual, "1:1");
  assert.equal(at("image", diagram, 380, { ...actual, scale: 1.5 }).tip,
    "150% of preview (2400 × 600 px, downsampled from 4800 × 1200 px) · click to fit · magnified beyond preview pixels");
  assert.equal(at("pdf", page, 440).actual, "1:1 preview");
  assert.equal(at("pdf", page, 439).actual, "1:1");
  assert.equal(at("pdf", page, 519).resolution, null);
  assert.equal(at("pdf", page, 520).resolution, "Rendered 1391 × 1800");
  assert.equal(at("pdf", page, 520).actualTip, "100% of rendered page (1391 × 1800 px)");
});

test("zoom keeps the same point under the pointer and clamps pan at both edges", () => {
  const size = dimensions("pdf", page), point = { x: 145, y: 440 };
  const before = layout(size, split, { ...actual, panX: 42, panY: -58 });
  const after = layout(size, split, zoomAt(before, 1.5, point));
  near((point.x - before.left) / before.scale, (point.x - after.left) / after.scale);
  near((point.y - before.top) / before.scale, (point.y - after.top) / after.scale);
  const edge = layout(size, split, { ...actual, panX: -1e5, panY: 1e5 });
  near(edge.left + edge.width, split.width);
  near(edge.top, 0);
  const other = layout(size, split, { ...actual, panX: 1e5, panY: -1e5 });
  near(other.left, 0);
  near(other.top + other.height, split.height);
  const small = layout(size, split, zoomAt(other, 0.01, point));
  assert.equal(small.canPan, false);
  assert.equal(small.panX, 0);
  assert.equal(small.panY, 0);
});

test("double click goes from fit to available pixels or an enlarged view, and back", () => {
  for (const [kind, media, target] of [["image", diagram, 1], ["pdf", page, 1], ["image", { width: 48, height: 48 }, 2],
    ["svg", { width: 48, height: 48 }, 2]]) {
    const size = dimensions(kind, media), fit = layout(size, split);
    const zoomed = doubleClick(fit, { x: 120, y: 360 });
    assert.equal(zoomed.scale, target);
    const back = layout(size, split, doubleClick(layout(size, split, zoomed)));
    assert.equal(back.scale, fit.scale);
    assert.equal(back.mode, "fit");
    assert.equal(back.panX, 0);
    assert.equal(back.panY, 0);
  }
});

test("steps skip stops within eight percent, stay bounded and extend beyond the ladder", () => {
  const size = dimensions("svg", { width: 20, height: 10 });
  const at = scale => layout(size, split, { ...actual, scale });
  assert.equal(stepScale(at(0.96), 1), 1.25);
  assert.equal(stepScale(at(1.04), -1), 0.75);
  assert.equal(stepScale(at(0.91), 1), 1);
  assert.equal(stepScale(at(1.09), -1), 1);
  assert.equal(stepScale(at(100), 1), at(100).maxScale);
  // For an unsized SVG the ladder is relative to fit. Here it fits at a quarter of the fallback size.
  const relative = ratio => layout(dimensions("svg", {}), { width: 99, height: 600 }, { ...actual, scale: ratio * 0.25 });
  near(stepScale(relative(9), 1), 11.25 * 0.25);
  near(stepScale(relative(20), -1), 16 * 0.25);
  const tiny = layout(dimensions("image", diagram), { width: 64, height: 600 }, { ...actual, scale: 0.04 });
  near(stepScale(tiny, -1), 0.032);
});

// Record the actual callbacks, labels and image geometry of one draw. No window or disk preview is opened.
function editorView(host = {}) {
  const nodes = new Map();
  function element() {
    const props = {}, children = [];
    const el = new Proxy({ props, items: children }, { get(target, method) {
      if (Object.hasOwn(target, method)) return target[method];
      return (...args) => {
        if (method === "id") nodes.set(args[0], el);
        else if (method === "child") children.push(args[0]);
        else if (method === "children") children.push(...args[0]);
        else if (method === "when") { if (args[0]) args[1](el); }
        else if (method === "on_mouse_down") props[`press-${args[0]}`] = args[1];
        else props[method] = args.at(-1) ?? true;
        return el;
      };
    } });
    return el;
  }
  const { cx, settle } = events();
  let stored;
  const state = { new: () => ({
    text: "", value() { return this.text; }, set_value(text) { this.text = text; },
    on() {}, focus() {}, set_selected_range() {}, release() {},
  }) };
  const editor = view(new URL("./main.js", import.meta.url), {
    mediaZoom, edit, div: element, h_flex: element, v_flex: element, image: element,
    Editor: { new: element }, Input: { new: element }, TextView: { markdown: element },
    InputState: state, ScrollHandle: state, fieldKeys: { watch() {} }, shared: () => null, panes: () => [],
    keys: () => [], app: () => null, theme: () => ({ selected: "selected" }), settings: () => ({ zoom: appZoom }),
    localStorage: { setItem: (_k, v) => { stored = JSON.parse(v); } },
    previews: { binary: kind => kind === "image" || kind === "pdf", discard() {} }, ...host,
  });
  let focuses = 0;
  Object.assign(editor, { docs: [], editor: "editor-copy", handle: { focus() { focuses++; } }, look() {}, head() {}, seen: {}, closing: null });
  editor.cur = editor.newSide();
  editor.sides = [editor.cur];
  function open(kind, media, side = editor.cur) {
    const n = editor.docs.length + 1, id = `file-${n}`;
    const d = { id, n, name: id, path: id, side, kind, media, page: media?.page, preview: kind === "svg" || kind === "html",
      text: "", state: null, head: null, diff: { marks: [] } };
    if (kind !== "image" && kind !== "pdf") d.state = { focus() {}, release() {} };
    side.mediaSize ??= { ...split };
    side.active = id;
    editor.docs.push(d);
    editor.labels = null;
    return d;
  }
  function draw() { nodes.clear(); editor.render(cx); }
  function fire(id, handler, e = {}) {
    let stopped = 0, draws = 0;
    nodes.get(id).props[handler](e, { ...cx, stop_propagation() { stopped++; }, notify() { draws++; } });
    return { stopped, draws };
  }
  return { editor, cx, settle, nodes, open, draw, fire, stored: () => stored, focuses: () => focuses };
}

const root = "file-editor";
const frame = "fe-media-frame-1";
const pointer = { local_position: { x: 240, y: 640 }, position: { x: 800, y: 900 } };
const press = count => ({ ...pointer, click_count: count });
const moved = (x, y) => ({ position: { x, y }, pressed_button: "left" });
const texts = node => typeof node === "string" ? [node] : node.items.flatMap(texts);

for (const [kind, media] of [["image", { width: 200, height: 100 }], ["svg", { width: 48, height: 48 }]]) {
  test(`selecting 1:1 for a small ${kind} at 100% Fit keeps its size when the frame narrows`, () => {
    const { open, draw, fire, nodes } = editorView();
    const d = open(kind, media);
    draw();
    assert.equal(nodes.get("fe-zoom-percent-1").items[0], "100%");
    assert.equal(nodes.get("fe-zoom-fit-1").props.bg, "selected");
    assert.equal(nodes.get("fe-zoom-actual-1").props.bg, undefined);

    fire("fe-zoom-actual-1", "on_click");
    draw();
    assert.deepEqual({ ...d.mediaView }, actual);
    assert.equal(nodes.get("fe-zoom-actual-1").props.bg, "selected");
    assert.equal(nodes.get("fe-zoom-fit-1").props.bg, undefined);

    fire(frame, "on_size_change", windowSize(media.width / 2, 600));
    draw();
    assert.equal(nodes.get("fe-zoom-percent-1").items[0], "100%");
    assert.equal(nodes.get(frame).items[0].props.w, media.width);
    fire(frame, "on_scroll_wheel", { delta: { x: 12, y: 0 } });
    assert.deepEqual({ ...d.mediaView }, { ...actual, panX: 6 });
  });
}

test("selecting 1:1 on a zoomed SVG keeps the same point at the center of the frame", () => {
  const { open, draw, fire } = editorView();
  const d = open("svg", { width: 1000, height: 800 });
  d.mediaView = { mode: "custom", scale: 2, panX: 40, panY: -60 };
  draw();
  fire("fe-zoom-actual-1", "on_click");
  assert.deepEqual({ ...d.mediaView }, { ...actual, panX: 20, panY: -30 });
});

test("zooming out at minimum Fit leaves the next double-click free to enlarge the image", () => {
  const { open, draw, fire, nodes } = editorView();
  const d = open("image", diagram);
  draw();
  fire(frame, "on_size_change", windowSize(96, 600));
  for (const [handler, event] of [
    ["on_pinch", { touch_phase: "moved", delta: -0.3 }],
    ["on_scroll_wheel", { modifiers: { platform: true }, delta_lines: { y: -1 } }],
    ["on_scroll_wheel", { modifiers: { control: true }, delta: { y: -40 } }],
  ]) {
    draw();
    assert.equal(nodes.get("fe-zoom-fit-1").props.bg, "selected");
    const before = d.mediaView;
    assert.deepEqual(fire(frame, handler, { ...pointer, ...event }), { stopped: 1, draws: 0 });
    assert.equal(d.mediaView, before);
    fire(frame, "press-left", press(2));
    assert.equal(d.mediaView.scale, 1);
    fire(frame, "press-left", press(2));
  }
});

test("pinch and modified wheels zoom about the same logical point, including consecutive events before a draw", () => {
  const { editor, open, draw, fire, nodes, cx } = editorView();
  const d = open("pdf", page);
  editor.command("zoom-actual", cx);
  draw();
  const initial = nodes.get(frame).items[0].props;
  const spot = { x: 120 - initial.left, y: 320 - initial.top };
  for (const [phase, delta] of [["ended", 1], ["cancelled", 1], ["moved", Infinity], ["moved", NaN], ["moved", 0]]) {
    assert.deepEqual(fire(frame, "on_pinch", { ...pointer, touch_phase: phase, delta }), { stopped: 0, draws: 0 });
  }
  const pinch = delta => fire(frame, "on_pinch", { ...pointer, touch_phase: "moved", delta });
  assert.deepEqual(pinch(2), { stopped: 1, draws: 1 });
  pinch(-0.3);
  near(d.mediaView.scale, Math.exp(0.2));
  assert.deepEqual(fire(frame, "on_scroll_wheel", { ...pointer, modifiers: { platform: true }, delta_lines: { y: 9 }, delta: { y: -400 } }),
    { stopped: 1, draws: 1 });
  near(d.mediaView.scale, Math.exp(0.68));
  fire(frame, "on_scroll_wheel", { ...pointer, modifiers: { control: true }, delta: { y: -40 } });
  near(d.mediaView.scale, Math.exp(0.60));
  draw();
  const box = nodes.get(frame).items[0].props;
  near((120 - box.left) / d.mediaView.scale, spot.x);
  near((320 - box.top) / d.mediaView.scale, spot.y);
  near(box.w, page.width * d.mediaView.scale);
  near(box.h, page.height * d.mediaView.scale);
});

for (const [action, scale, zoom] of [
  ["a pinch at maximum zoom", 4, ({ fire }) => {
    assert.deepEqual(fire(frame, "on_pinch", { ...pointer, touch_phase: "moved", delta: 0.3 }), { stopped: 1, draws: 0 });
  }],
  ["the + key at maximum zoom", 4, ({ fire }) => {
    assert.equal(fire(root, "on_key_down", { key: "+" }).stopped, 1);
  }],
  ["selecting 1:1 again", 1, ({ editor, cx }) => editor.command("zoom-actual", cx)],
]) {
  test(`${action} keeps the drag active until Escape restores its starting pan`, () => {
    const view = editorView();
    const { editor, cx, open, draw, fire } = view;
    const d = open("image", diagram);
    const start = { ...actual, scale, panX: 80 };
    d.mediaView = start;
    draw();
    fire(frame, "press-left", press(1));
    fire(root, "on_window_mouse_move", moved(840, 900));
    near(d.mediaView.panX, 100);
    const beforeZoom = d.mediaView;
    zoom(view);
    assert.equal(d.mediaView, beforeZoom);
    fire(root, "on_window_mouse_move", moved(880, 900));
    near(d.mediaView.panX, 120);
    editor.command("escape", cx);
    assert.equal(editor.mediaDrag, null);
    assert.deepEqual({ ...d.mediaView }, start);
  });
}

test("a double-click takes focus, wheel and window drag pan a zoomed preview, and Fit recenters it", () => {
  const { open, draw, fire, nodes, focuses, editor, cx } = editorView();
  const d = open("image", diagram);
  draw();
  assert.equal(fire(frame, "on_scroll_wheel", { delta: { y: 40 } }).stopped, 0);
  fire(frame, "press-left", press(2));
  assert.equal(d.mediaView.scale, 1);
  assert.equal(focuses(), 1);
  draw();
  assert.ok(nodes.get(frame).props.cursor_grab);
  const start = d.mediaView.panX;
  fire(frame, "on_scroll_wheel", { delta: { x: 0, y: -40 }, modifiers: { shift: true } });
  near(d.mediaView.panX, start - 20);
  fire(frame, "press-left", press(1));
  draw();
  assert.ok(nodes.get(frame).props.cursor_grabbing);
  fire(root, "on_window_mouse_move", moved(880, 890));
  near(d.mediaView.panX, start + 20);
  near(d.mediaView.panY, 0);
  fire(root, "on_window_mouse_up");
  assert.equal(editor.mediaDrag, null);
  fire(frame, "on_size_change", { width: 720, height: 800 });
  const beforeDrag = { ...d.mediaView };
  fire(frame, "press-left", press(1));
  fire(root, "on_window_mouse_move", moved(780, 930));
  near(d.mediaView.panX, beforeDrag.panX - 10);
  near(d.mediaView.panY, beforeDrag.panY + 15);
  assert.deepEqual(fire(frame, "on_scroll_wheel", { delta: { x: 40, y: -20 } }), { stopped: 1, draws: 0 });
  near(d.mediaView.panX, beforeDrag.panX - 10);
  near(d.mediaView.panY, beforeDrag.panY + 15);
  fire(root, "on_window_mouse_move", moved(790, 940));
  near(d.mediaView.panX, beforeDrag.panX - 5);
  near(d.mediaView.panY, beforeDrag.panY + 20);
  editor.command("escape", cx);
  assert.equal(editor.mediaDrag, null);
  assert.deepEqual({ ...d.mediaView }, beforeDrag);
  fire(frame, "press-left", press(1));
  fire(root, "on_window_mouse_move", { pressed_button: null });
  assert.equal(editor.mediaDrag, null);
  fire(frame, "on_scroll_wheel", { delta: { x: 1e5, y: 0 } });
  assert.deepEqual(fire(frame, "on_scroll_wheel", { delta: { x: 20, y: 0 } }), { stopped: 1, draws: 0 });
  fire(frame, "press-left", press(2));
  draw();
  assert.equal(nodes.get("fe-zoom-percent-1").items[0], "14%");
  assert.equal(nodes.get("fe-zoom-fit-1").props.bg, "selected");
  assert.equal(nodes.get("fe-zoom-actual-1").props.bg, undefined);
  near(nodes.get(frame).items[0].props.left, 12);
});

test("the root handles plain preview keys, leaving modified shortcuts, fields, text and loading previews alone", () => {
  const { open, draw, fire, nodes, editor } = editorView();
  const d = open("svg", { width: 600, height: 400 });
  draw();
  const key = (key, modifiers = {}, key_char) => fire(root, "on_key_down", { key, modifiers, key_char }).stopped;
  for (const k of ["+", "=", "-", "0"]) assert.equal(key(k), 1);
  assert.equal(d.mediaView.mode, "fit");
  assert.equal(key("=", { shift: true }, "+"), 1);
  assert.equal(d.mediaView.scale, 0.67);
  assert.equal(key("-"), 1);
  assert.equal(d.mediaView.scale, 0.5);
  for (const modifier of ["platform", "control", "alt", "function"]) {
    for (const k of ["+", "=", "-", "0"]) assert.equal(key(k, { [modifier]: true }), 0);
  }
  assert.equal(key("0", { shift: true }, ")"), 0);
  assert.equal(key("-", { shift: true }, "_"), 0);
  assert.equal(key("0", { shift: true }), 0);
  assert.equal(key("-", { shift: true }), 0);
  assert.equal(key("=", { shift: true }), 1);
  // Some layouts need Shift to type a digit. When available, the typed character wins.
  assert.equal(key("à", { shift: true }, "0"), 1);
  assert.equal(d.mediaView.mode, "fit");
  for (const [obj, prop] of [[d.side.find, "open"], [d.side.find, "focused"], [d, "csvEdit"], [editor, "closing"], [d, "mediaError"]]) {
    obj[prop] = true;
    assert.equal(key("="), 0);
    obj[prop] = null;
  }
  d.preview = false;
  draw();
  assert.ok(nodes.has("fe-text-1"));
  assert.equal(key("="), 0);
  const loading = open("image", null);
  draw();
  assert.equal(key("-"), 0);
  loading.mediaError = "unreadable";
  draw();
  assert.ok(nodes.has("fe-retry-2"));
  assert.equal(key("0"), 0);
});

for (const [kind, media] of [["image", diagram], ["pdf", page]]) {
  test(`a focused ${kind} takes plain zoom keys while its side remembers Find in a text tab`, () => {
    const { open, draw, fire, nodes, focuses } = editorView({ formatShortcut });
    const preview = open(kind, media);
    const text = open("text", null);
    text.text = "a needle in a haystack";
    text.state.selected_range = () => ({ start: 2, end: 8 });
    draw();
    fire("fe-find-1", "on_click");
    draw();
    assert.ok(texts(nodes.get("fe-find-bar-1")).includes("1 of 1"));

    fire("fe-tab-1", "on_click");
    draw();
    assert.ok(nodes.has(frame));
    assert.equal(nodes.has("fe-find-bar-1"), false);
    assert.equal(focuses(), 1);
    const key = (key, modifiers) => fire(root, "on_key_down", { key, modifiers }).stopped;
    for (const modifier of ["control", "platform"]) {
      for (const k of ["+", "=", "-", "0"]) assert.equal(key(k, { [modifier]: true }), 0);
    }
    let scale = layout(dimensions(kind, media), split).fit;
    for (const k of ["+", "=", "-"]) {
      assert.equal(key(k), 1);
      assert.ok(k === "-" ? preview.mediaView.scale < scale : preview.mediaView.scale > scale);
      scale = preview.mediaView.scale;
    }
    assert.equal(key("0"), 1);
    assert.equal(preview.mediaView.mode, "fit");

    fire("fe-tab-2", "on_click");
    draw();
    assert.equal(text.side.query.value(), "needle");
    assert.ok(texts(nodes.get("fe-find-bar-1")).includes("1 of 1"));
    assert.equal(key("="), 0);
  });
}

test("PDF page navigation keeps the old view until the next page arrives, then opens its top at the same zoom", async () => {
  let started, finish;
  const reading = new Promise(resolve => { started = resolve; });
  const host = { binary: kind => kind === "pdf", stamp: async () => ({ key: "revision", size: 2048 }), fileSize: () => "2 KiB",
    readMedia: (_path, _on, _kind, _info, _old, num) => {
      assert.equal(num, 2);
      started();
      return new Promise(resolve => { finish = resolve; });
    } };
  const { editor, cx, settle, draw, nodes, open, fire } = editorView({ previews: host });
  const d = open("pdf", page);
  draw();
  fire(frame, "on_size_change", windowSize(360, 600));
  assert.ok(texts(nodes.get("fe-zoom-bar-1")).includes("1 / 3"));
  assert.ok(texts(nodes.get("fe-status-1")).includes("3 pages"));
  assert.ok(texts(nodes.get("fe-status-1")).includes("Preview 1391 × 1800 px"));
  assert.equal(nodes.get("fe-stat-1-1").props.tooltip, "Rendered PDF page (1800 px on its long edge)");
  fire("fe-zoom-actual-1", "on_click");
  fire(frame, "on_scroll_wheel", { delta: { x: 100, y: -500 } });
  const before = { ...d.mediaView };
  fire("fe-next-page-1", "on_click");
  await reading;
  draw();
  assert.deepEqual({ ...d.mediaView }, before);
  assert.equal(d.media.page, 1);
  finish({ ...page, page: 2, width: 1000, height: 1800 });
  await settle();
  draw();
  assert.equal(d.media.page, 2);
  assert.equal(d.mediaView.scale, 1);
  assert.equal(d.mediaView.panX, 50);
  assert.equal(d.mediaView.panY, 600);
  assert.equal(d.mediaView.alignTop, undefined);
  near(nodes.get(frame).items[0].props.top, 0);
  fire(frame, "on_size_change", { width: 1040, height: 800 });
  draw();
  near(nodes.get(frame).items[0].props.top, -100);
  assert.ok(texts(nodes.get("fe-zoom-bar-1")).includes("Page 2 of 3"));
  assert.ok(texts(nodes.get("fe-zoom-bar-1")).includes("Rendered 1000 × 1800"));
  assert.ok(texts(nodes.get("fe-zoom-actual-1")).includes("1:1 preview"));
  editor.command("zoom-out", cx);
  assert.equal(d.mediaView.scale, 0.75);
  fire("fe-zoom-percent-1", "on_click");
  assert.equal(d.mediaView.mode, "fit");
});

test("a foreground PDF without a frame measurement waits to commit its top edge", async () => {
  const previews = { binary: kind => kind === "pdf", stamp: async () => ({ key: "revision", size: 2048 }),
    fileSize: () => "2 KiB", readMedia: async () => ({ ...page, page: 2 }) };
  const { open, draw, fire, nodes, settle } = editorView({ previews });
  const d = open("pdf", page);
  d.side.mediaSize = null;
  draw();
  fire("fe-zoom-actual-1", "on_click");
  fire("fe-next-page-1", "on_click");
  await settle();
  draw();
  assert.equal(d.mediaView.alignTop, true);
  fire(frame, "on_size_change", windowSize(360, 300));
  assert.deepEqual({ ...d.mediaView }, { ...actual, panY: 750 });
  draw();
  near(nodes.get(frame).items[0].props.top, 0);
});

test("a PDF page finishing after tab selection aligns to the returning frame's first measurement", async () => {
  let started, finish;
  const reading = new Promise(resolve => { started = resolve; });
  const previews = { binary: kind => kind === "pdf", stamp: async () => ({ key: "revision", size: 2048 }),
    fileSize: () => "2 KiB", readMedia: () => {
      started();
      return new Promise(resolve => { finish = resolve; });
    } };
  const { open, draw, fire, nodes, settle } = editorView({ previews });
  const d = open("pdf", page);
  open("text", null);
  draw();
  fire("fe-tab-1", "on_click");
  draw();
  fire(frame, "on_size_change", windowSize(360, 600));
  fire("fe-zoom-actual-1", "on_click");
  fire(frame, "on_scroll_wheel", { delta: { x: -400, y: -500 } });
  fire("fe-next-page-1", "on_click");
  await reading;
  fire("fe-tab-2", "on_click");
  draw();
  assert.equal(nodes.has(frame), false);
  fire(root, "on_size_change", windowSize(240, 300));
  fire("fe-tab-1", "on_click");
  draw();
  assert.equal(d.media.page, 1);

  finish({ ...page, width: 400, page: 2 });
  await settle();
  draw();
  assert.equal(d.media.page, 2);
  fire(frame, "on_size_change", windowSize(240, 300));
  draw();
  const box = nodes.get(frame).items[0].props;
  near(box.top, 0);
  near(box.left + box.w, 240);
  assert.deepEqual({ ...d.mediaView }, { ...actual, panX: -80, panY: 750 });
});

for (const [reveal, height] of [["select", 300], ["close neighbor", 300], ["select", 600]]) {
  test(`a background PDF page aligns to its measured ${height} px frame on return (${reveal})`, async () => {
    const nextPage = { ...page, page: 2, width: 400 };
    const previews = { binary: kind => kind === "pdf", stamp: async () => ({ key: "revision", size: 2048 }),
      fileSize: () => "2 KiB", discard() {}, readMedia: async () => nextPage };
    const { editor, cx, open, draw, fire, nodes, settle } = editorView({ previews });
    const d = open("pdf", page);
    draw();
    fire("fe-zoom-actual-1", "on_click");
    fire(frame, "on_scroll_wheel", { delta: { x: -400, y: -500 } });
    assert.equal(d.mediaView.panX, -200);
    fire("fe-next-page-1", "on_click");
    open("text", null);
    draw();
    assert.equal(nodes.has(frame), false);
    fire(root, "on_size_change", windowSize(360, height));
    await settle();
    assert.equal(d.media.page, 2);
    assert.equal(d.mediaView.alignTop, true);
    // A tab switch checks the file again. That read may finish before the frame reports its size.
    delete editor.look;
    if (reveal === "select") editor.show(d, cx);
    else editor.command("close", cx);
    draw();
    await settle();
    assert.equal(d.mediaView.alignTop, true);
    assert.deepEqual(fire(frame, "on_size_change", windowSize(360, height)), { stopped: 0, draws: 1 });
    assert.deepEqual({ ...d.mediaView }, { ...actual, panX: -20, panY: (page.height - height) / 2 });
    draw();
    near(nodes.get(frame).items[0].props.top, 0);
    assert.deepEqual(fire(frame, "on_size_change", windowSize(360, height)), { stopped: 0, draws: 0 });
  });
}

test("a custom 5% zoom returns after the wider frame clamps the drawing to 10% and reloads the page", async () => {
  const widePage = { ...page, width: 2400, height: 600 };
  const previews = { binary: kind => kind === "pdf", stamp: async () => ({ key: "revision", size: 2048 }),
    fileSize: () => "2 KiB", readMedia: async () => ({ ...widePage }) };
  const { editor, cx, open, draw, fire, nodes, settle } = editorView({ previews });
  const d = open("pdf", widePage);
  draw();
  fire(frame, "on_size_change", windowSize(96, 600));
  // Two small pinches take Fit (3%) to 4%, then 5%.
  for (const factor of [4 / 3, 5 / 4]) fire(frame, "on_pinch", { touch_phase: "moved", delta: Math.log(factor) });
  draw();
  assert.equal(nodes.get("fe-zoom-percent-1").items[0], "5%");
  fire(frame, "on_size_change", windowSize(360, 600));
  editor.command("refresh-preview", cx);
  await settle();
  assert.notEqual(d.media, widePage);
  draw();
  assert.equal(nodes.get("fe-zoom-percent-1").items[0], "10%");
  near(nodes.get(frame).items[0].props.w, 240);
  fire(frame, "on_size_change", windowSize(96, 600));
  draw();
  assert.equal(nodes.get("fe-zoom-percent-1").items[0], "5%");
  near(nodes.get(frame).items[0].props.w, 120);
});

test("pan stays within a resized side, follows its file across tabs and is released on close", () => {
  const { editor, cx, open, draw, fire, nodes, stored } = editorView();
  const d = open("image", diagram);
  draw();
  fire("fe-zoom-actual-1", "on_click");
  fire(frame, "on_scroll_wheel", { delta: { x: 1e5, y: 0 } });
  assert.equal(d.mediaView.panX, 1020);
  assert.deepEqual(fire(frame, "on_size_change", { width: 720.6, height: 1200.8 }), { stopped: 0, draws: 0 });
  fire(frame, "on_size_change", windowSize(2600, 600));
  draw();
  near(nodes.get(frame).items[0].props.left, 100);
  fire(frame, "on_size_change", windowSize(360, 600));
  draw();
  assert.equal(d.mediaView.panX, 1020);
  near(nodes.get(frame).items[0].props.left, 0);
  assert.ok(texts(nodes.get("fe-status-1")).includes("4800 × 1200 px"));
  assert.ok(texts(nodes.get("fe-status-1")).includes("Preview 2400 × 600 px"));
  assert.match(nodes.get("fe-stat-1-1").props.tooltip, /2400 px/);
  fire(frame, "press-left", press(1));
  const second = open("image", { width: 48, height: 48 });
  draw();
  assert.equal(editor.mediaDrag, null);
  assert.equal(nodes.get("fe-zoom-fit-2").props.bg, "selected");
  editor.show(d, cx);
  draw();
  assert.equal(nodes.get("fe-zoom-actual-1").props.bg, "selected");
  assert.equal(d.mediaView.panX, 1020);
  assert.equal(stored().open.some(file => "mediaView" in file), false);
  fire(frame, "press-left", press(1));
  editor.command("close", cx);
  assert.equal(editor.mediaDrag, null);
  assert.equal(editor.doc(), second);
});

test("panning, dragging a tab and resizing the split each take the next window moves", () => {
  const { editor, cx, open, draw, fire } = editorView();
  const d = open("image", diagram);
  const other = editor.addSide("right");
  open("image", { width: 100, height: 100 }, other);
  editor.cur = other;
  draw();
  fire("fe-zoom-actual-1", "on_click");
  assert.equal(editor.cur, d.side);
  fire(frame, "press-left", press(1));
  fire("fe-tab-1", "press-left", press(1));
  assert.equal(editor.drag.doc, d);
  assert.equal(editor.mediaDrag, null);
  fire(frame, "press-left", press(1));
  assert.equal(editor.drag, null);
  fire("fe-split-grip", "press-left", press(1));
  assert.equal(editor.mediaDrag, null);
  fire(root, "on_window_mouse_move", { pressed_button: "left", local_position: { x: 400, y: 10 }, bounds: { width: 1000, height: 800 } });
  assert.equal(editor.split.ratio, 0.4);
  assert.equal(d.mediaView.panX, 0);
  fire(frame, "press-left", press(1));
  fire(root, "on_window_mouse_move", moved(880, 900));
  assert.equal(editor.sizing, false);
  assert.equal(d.mediaView.panX, 40);
  editor.command("other-side", cx);
  draw();
  assert.equal(editor.mediaDrag, null);
  fire(frame, "press-left", press(1));
  editor.command("split-right", cx);
  assert.equal(d.side, other);
  assert.equal(editor.mediaDrag, null);
  assert.equal(d.mediaView.panX, 40);
});

test("an unsized SVG keeps its source links and steps relative to fit; HTML keeps its scrolling snapshot", () => {
  const { editor, cx, open, draw, fire, nodes } = editorView();
  const d = open("svg", {});
  d.sourceLinks = ["https://example.org"];
  draw();
  assert.ok(nodes.has("fe-source-links-1"));
  assert.equal(nodes.has("fe-zoom-actual-1"), false);
  editor.command("zoom-actual", cx);
  fire("fe-zoom-in-1", "on_click");
  draw();
  assert.equal(nodes.get("fe-zoom-percent-1").items[0], "125%");
  const html = open("html", { width: 1080, height: 720 });
  draw();
  assert.ok(nodes.has("fe-refresh-2"));
  assert.equal(nodes.has("fe-zoom-bar-2"), false);
  const snapshot = nodes.get("fe-media-frame-2");
  assert.ok(snapshot.props.overflow_y_scrollbar);
  assert.equal(snapshot.props.on_pinch, undefined);
  assert.equal(snapshot.props.on_scroll_wheel, undefined);
  assert.equal(snapshot.items[0].props.w, 334);
  assert.equal(fire(root, "on_key_down", { key: "=" }).stopped, 0);
  editor.command("zoom-in", cx);
  assert.equal(html.mediaView, undefined);
});

function pagedPreview() {
  const tiles = new Map();
  for (let n = 1; n <= 3; n++) {
    for (const key of [n, -n]) tiles.set(key, { asset: "page" + key, width: 900, height: 1800 });
  }
  return { ...page, ...tiles.get(1), cache: tiles };
}

test("continuous wheel movement shows both pages and keeps the gap steady in either direction", () => {
  const { open, draw, fire, nodes } = editorView();
  const d = open("pdf", pagedPreview());
  draw();
  const wheel = dy => { fire(frame, "on_scroll_wheel", { delta: { y: dy * appZoom } }); draw(); };
  wheel(50);
  assert.equal(d.flowY, 0);
  wheel(-290);
  assert.equal(d.page, 1);
  const items = nodes.get(frame).items;
  near(items[0].props.top, -278);
  near(items[1].props.top, 312);
  wheel(-10);
  assert.equal(d.page, 2);
  near(nodes.get(frame).items[0].props.top, 302);
  assert.equal(nodes.get("fe-thumb-1-2").props.bg, "selected");
  wheel(10);
  assert.equal(d.page, 1);
  near(nodes.get(frame).items[0].props.top, -278);
  wheel(-2000);
  assert.equal(d.page, 3);
  near(d.flowY, 0);
  fire("fe-thumbs-1", "on_click");
  draw();
  assert.equal(nodes.has("fe-rail-1"), false);
  fire(frame, "on_scroll_wheel", { delta: { y: 80 }, modifiers: { control: true } });
  assert.equal(d.page, 3);
  assert.equal(d.mediaView.mode, "custom");
});

test("scrolling waits at a missing neighbour, then crosses to a different sized page", () => {
  const media = pagedPreview();
  const d = { media, page: 1, mediaView: { ...actual } };
  media.cache.delete(2);
  mediaZoom.scrollPages(d, split, 0, -1800);
  assert.equal(d.page, 1);
  near(d.flowY, -907);
  media.cache.set(2, { asset: "landscape", width: 1800, height: 900 });
  mediaZoom.scrollPages(d, split, 0, -15);
  assert.equal(d.page, 2);
  near(d.flowY, 442);
  assert.equal(media.width, 1800);
  mediaZoom.scrollPages(d, split, 0, 15);
  mediaZoom.scrollPages(d, split, 0, 1);
  assert.equal(d.page, 1);
  near(d.flowY, -906);
});

test("a thumbnail requests the selected page and loading stays bounded in a long PDF", async () => {
  const calls = [];
  const previews = { binary: () => true, fileSize: () => "1 KiB", stamp: async () => ({ key: "a", size: 1024 }),
    pageImage: async (media, n, thumb) => {
      const key = thumb ? -n : n;
      calls.push(key);
      media.cache.set(key, { asset: "page" + key, width: 900, height: 1800 });
    },
    readMedia: async (_path, _on, _kind, _info, media, n) => ({ ...media, ...media.cache.get(n), page: n }) };
  const { open, draw, fire, settle } = editorView({ previews });
  const d = open("pdf", { ...pagedPreview(), pages: 5000 });
  draw();
  await settle();
  assert.deepEqual(calls, [-4, -5]);
  fire("fe-thumb-1-3", "on_click");
  await settle();
  assert.equal(d.page, 3);
  draw();
  await settle();
  assert.ok(calls.includes(4));
  assert.ok(calls.length < 10);
});

test("zoom and drag start at the displayed page position after scrolling between pages", () => {
  const { open, draw, fire, nodes, editor, cx } = editorView();
  const d = open("pdf", pagedPreview());
  const top = () => nodes.get(frame).items[0].props.top;
  const scroll = y => fire(frame, "on_scroll_wheel", { delta: { y: y * appZoom } });
  draw();
  scroll(-200);
  draw();
  near(top(), -188);
  const anchor = { local_position: { x: 360, y: 200 } };
  const pageY = (100 - top()) / 0.32;
  fire(frame, "on_pinch", { ...anchor, delta: 0.15 });
  draw();
  near((100 - top()) / d.mediaView.scale, pageY);
  editor.command("zoom-fit", cx);
  draw();
  near(top(), 12);
  scroll(-200);
  fire("fe-zoom-actual-1", "on_click");
  draw();
  near(d.mediaView.panY, -625);
  scroll(-100);
  draw();
  const before = top();
  fire(frame, "press-left", press(1));
  fire(root, "on_window_mouse_move", moved(820, 920));
  draw();
  near(top(), before + 10);
  editor.command("escape", cx);
  draw();
  near(top(), before);
  editor.command("zoom-fit", cx);
  scroll(-200);
  fire(frame, "press-left", { ...press(2), ...anchor });
  draw();
  near((100 - top()) / d.mediaView.scale, pageY);
});

test("repeated wheel input waits for the same page, respects the limit and cancels on reversal", () => {
  const media = pagedPreview(), d = { media, page: 1, mediaView: { ...actual } };
  media.cache.delete(2);
  const wheel = dy => mediaZoom.scrollPages(d, split, 0, dy);
  wheel(-1000);
  assert.deepEqual(d.pendingScroll, { page: 2, dy: -93 });
  wheel(-10);
  assert.deepEqual(d.pendingScroll, { page: 2, dy: -103 });
  wheel(-550);
  assert.equal(d.pendingScroll.dy, -600);
  wheel(1);
  assert.equal(d.pendingScroll, null);
  near(d.flowY, -906);
});

test("the loader replays the accumulated wheel movement once", async () => {
  const previews = { binary: () => true, pageImage: async (media, n) => {
    media.cache.set(n, { asset: "loaded", width: 900, height: 1800 });
  } };
  const { open, draw, fire, settle } = editorView({ previews });
  const d = open("pdf", pagedPreview());
  d.mediaView = { ...actual };
  d.media.cache.delete(2);
  draw();
  for (const y of [-1000, -10]) fire(frame, "on_scroll_wheel", { delta: { y: y * appZoom } });
  await settle();
  assert.equal(d.page, 2);
  near(d.flowY, 804);
  assert.equal(d.pendingScroll, null);
});

test("resizing while a page loads retains and replays the pending scroll distance", async () => {
  const previews = { binary: () => true, pageImage: async (media, n) => {
    media.cache.set(n, { asset: "loaded", width: 900, height: 1800 });
  } };
  const { open, draw, fire, settle } = editorView({ previews });
  const d = open("pdf", pagedPreview());
  d.mediaView = { ...actual };
  d.media.cache.delete(2);
  draw();
  fire(frame, "on_scroll_wheel", { delta: { y: -1000 * appZoom } });
  fire(frame, "on_size_change", windowSize(360, 601));
  assert.deepEqual(d.pendingScroll, { page: 2, dy: -93 });
  await settle();
  assert.equal(d.page, 2);
  near(d.flowY, 814);
  assert.equal(d.pendingScroll, null);
});

test("an in-flight page redraws after a cached jump, but not after the file changes", async () => {
  for (const sameRevision of [true, false]) {
    let finish, started;
    const ready = new Promise(resolve => { started = resolve; });
    const job = new Promise(resolve => { finish = resolve; });
    const previews = { binary: () => true, pageImage: async (media, n) => {
      media.cache.set(n, job);
      started();
      await job;
      media.cache.set(n, { asset: "loaded", width: 900, height: 1800 });
    } };
    const { editor, cx, settle, open } = editorView({ previews });
    const d = open("pdf", pagedPreview());
    d.media.cache.delete(2);
    let redraws = 0;
    cx.notify = () => { redraws++; };
    editor.requestPages(d, [2], cx);
    await ready;
    const current = sameRevision ? d.media : pagedPreview();
    d.page = 3;
    d.media = { ...current, ...current.cache.get(3), page: 3, loading: false };
    editor.requestPages(d, [2, 3], cx);
    finish();
    await settle();
    assert.equal(redraws, sameRevision ? 1 : 0);
    assert.equal(d.media.cache.get(2).asset, sameRevision ? "loaded" : "page2");
    assert.equal(d.page, 3);
  }
});
