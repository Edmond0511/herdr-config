// An image from the chat (one the person sent, or a screenshot the agent viewed), opened from its right-click menu or a click: Open larger (a dialog fitted to the window, with zoom),
// Copy image and Save image. Copy and size use sips and osascript, so they work on macOS only.
import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, props, appHome, exec, openOverlay, closeOverlay, notify, pickFolder } from "herdr";
import { icon } from "../ui/primitives.js";
import { designPx, zoomProbe } from "../measure.js";
import { modFile } from "../platform.js";

const STEP = 1.25, MIN = 0.1, MAX = 6, FIT_MAX = 3;
const ZOOM_DIR = "cache/agent-chat/zoom";
const ITEM_H = 30;
const SIZE = 'mkdir -p "$(dirname "$2")" && cp -- "$1" "$2" && sips -g pixelWidth -g pixelHeight "$2" | awk \'/pixelWidth/{w=$2} /pixelHeight/{h=$2} END{print w, h}\'';

export const isImageMenu = p => Boolean(p?.imageMenu);
export const isImageViewer = p => Boolean(p?.imageView);

/** img: { file (absolute path to the best copy), name }. */
export function openImageMenu(img) {
  openOverlay({ mod: "my-chat", kind: "popup", at: "pointer", width: 180, height: ITEM_H * 3 + 12, props: { imageMenu: img } });
}

export function openImageViewer(img) {
  openOverlay({ mod: "my-chat", kind: "dialog", width: 0.92, height: 0.9, props: { imageView: img } });
}

export async function copyImage(file) {
  const r = await exec("sh", [modFile("copy-picture.sh"), file]).catch(e => ({ code: -1, stderr: String(e) }));
  notify(r.code === 0 ? { title: "Image copied", level: "success", timeout: 2000 } : { title: "Couldn't copy the image", body: (r.stderr || "").trim(), level: "error" });
}

export async function saveImage(img) {
  const dir = await pickFolder({ prompt: "Save image to" });
  if (!dir) return;
  const dest = dir.replace(/\/$/, "") + "/" + img.name;
  const r = await exec("cp", ["-n", "--", img.file, dest]).catch(e => ({ code: -1, stderr: String(e) }));
  notify(r.code === 0 ? { title: "Image saved", body: dest, level: "success", timeout: 3000 } : { title: "Couldn't save the image", body: (r.stderr || "").trim(), level: "error" });
}

export class ImageMenu {
  constructor() { this.img = props().imageMenu; }

  render() {
    const t = theme(), img = this.img, overlay = props().overlay;
    const item = (id, glyph, label, run) => h_flex().id(id).h(ITEM_H).px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .text_size(12.5).text_color(t.foreground).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { closeOverlay(overlay); cx.spawn(async () => run()); })
      .child(icon(glyph, 14, t.muted)).child(label);
    return v_flex().size_full().p(6).bg(t.popover)
      .child(item("img-open", "image", "Open larger", () => openImageViewer(img)))
      .child(item("img-copy", "copy", "Copy image", () => copyImage(img.file)))
      .child(item("img-save", "download", "Save image…", () => saveImage(img)));
  }
}

/** The dialog: the image fitted to the window, − / percent / + zoom (the percent fits it), copy, save and close. */
export class ImageViewer {
  constructor(cx) {
    this.img = props().imageView;
    this.rel = null; this.w = 0; this.h = 0;
    this.scale = null; this.box = null; this.zoom = 1;
    this.handle = cx.focus_handle();
    this.handle.focus();
    // image() only draws files under the app's folder, so a copy goes there first.
    cx.spawn(async cx => {
      const ext = (this.img.file.match(/\.[A-Za-z0-9]+$/) || [".png"])[0];
      const rel = ZOOM_DIR + "/" + Date.now() + ext;
      const r = await exec("sh", ["-c", SIZE, "sh", this.img.file, appHome() + "/" + rel]).catch(() => null);
      const [w, h] = (r?.stdout || "").trim().split(/\s+/).map(Number);
      this.rel = rel; this.w = w || 800; this.h = h || 600;
      cx.notify();
    });
  }

  fit() {
    if (!this.box || !this.w) return 1;
    return Math.min(FIT_MAX, (this.box.width - 32) / this.w, (this.box.height - 32) / this.h);
  }

  setScale(s, cx) { this.scale = Math.min(MAX, Math.max(MIN, s)); cx.notify(); }

  render() {
    const t = theme();
    const scale = this.scale ?? this.fit();
    const button = (id, child, onClick, tip) => div().id(id).h(26).min_w(26).px(6).flex().items_center().justify_center()
      .rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => onClick(cx)).child(child);
    const w = Math.round(this.w * scale), h = Math.round(this.h * scale);
    return v_flex().id("herdr-chat-image").size_full().min_w(0).min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        if (e.key === "+" || e.key === "=") this.setScale(scale * STEP, cx);
        else if (e.key === "-") this.setScale(scale / STEP, cx);
        else if (e.key === "0") { this.scale = null; cx.notify(); }
      })
      .child(zoomProbe((zoom, cx) => { if (Math.abs(zoom - this.zoom) > 0.001) { this.zoom = zoom; cx.notify(); } }))
      .child(h_flex().h(42).flex_none().px(12).gap(4).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted).child(this.img.name))
        .child(button("copy-image", icon("copy", 14, t.muted), cx => cx.spawn(async () => copyImage(this.img.file)), "Copy image"))
        .child(button("save-image", icon("download", 14, t.muted), cx => cx.spawn(async () => saveImage(this.img)), "Save image…"))
        .child(div().w(8))
        .child(button("zoom-out", "−", cx => this.setScale(scale / STEP, cx), "Zoom out (-)"))
        .child(button("zoom-fit", Math.round(scale * 100) + "%", cx => { this.scale = null; cx.notify(); }, "Fit (0)"))
        .child(button("zoom-in", "+", cx => this.setScale(scale * STEP, cx), "Zoom in (+)"))
        .child(div().w(8))
        .child(button("close", icon("close", 14, t.muted), () => closeOverlay(props().overlay), "Close (Esc)")))
      .child(div().id("herdr-chat-image-body").flex_1().w_full().min_w(0).min_h(0).overflow_scrollbar()
        .on_size_change((size, cx) => {
          const box = { width: designPx(size.width, this.zoom), height: designPx(size.height, this.zoom) };
          if (!this.box || Math.abs(box.width - this.box.width) > 4 || Math.abs(box.height - this.box.height) > 4) { this.box = box; cx.notify(); }
        })
        // Centered while it fits the box; scrolls from the top left once zoomed past it.
        .child(h_flex().p(16).flex_none().justify_center().items_center()
          .min_w(this.box?.width ?? 0).min_h(this.box?.height ?? 0)
          .child(this.rel ? image(this.rel).w(w).h(h).flex_none() : div().text_size(12).text_color(t.muted).child("Loading…"))));
  }
}
