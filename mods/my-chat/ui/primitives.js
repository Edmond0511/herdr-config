import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { settings, run } from "herdr";
import { ICONS } from "../common.js";

export const COLUMN = 740;

export function icon(name, size, color) { return svg(`${ICONS}/${name}.svg`).size(size).flex_none().text_color(color); }
export function mono() { return settings().font_family || settings().font || "JetBrains Mono"; }

/** A program's icon, as herdr's program table says to draw it. */
export function programIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).size(size).flex_none();
}

/** A pane's split right, split down, zoom and close buttons, for a header shown while it's hovered. */
export function paneButtons(t, pane, zoomed, prefix) {
  const button = (id, glyph, command, args) => div().id(`${prefix}-${id}`).p(3).rounded(4).flex_none().cursor_pointer()
    .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => { cx.stop_propagation(); run(command, args); })
    .child(svg(`${ICONS}/${glyph}.svg`).size(14));
  return [
    button("split-right", "split-right", "pane.split", { direction: "right", pane }),
    button("split-down", "split-down", "pane.split", { direction: "down", pane }),
    button("zoom", zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }),
    button("close", "close", "pane.close", { pane }),
  ];
}

/** An agent's status in a header: a spinner while working, "Needs you" when blocked, a dot when done. */
export function statusBadge(t, status) {
  if (status === "working") return svg(`${ICONS}/spinner-tight.svg`).size(12).flex_none().text_color(t.working).spin(900);
  if (status === "blocked") return div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26")
    .text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you");
  if (status === "done") return div().size(7).flex_none().rounded(4).bg(t.done);
  return null;
}

/** The Chat | Terminal switch: the shown view highlighted, the other one switches when clicked. */
export function viewToggle(t, shown, prefix, toChat, toTerminal) {
  const segment = (id, label, selected, go) => div().id(`${prefix}-${id}`).px(10).h(24).flex().items_center().rounded(6)
    .text_size(12.5).text_color(selected ? t.foreground : t.muted).when(selected, el => el.bg(t.selected))
    .when(!selected, el => el.cursor_pointer().hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); go(); }))
    .child(label);
  return h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.surface).border_1().border_color(t.border)
    .child(segment("chat", "Chat", shown === "chat", toChat))
    .child(segment("terminal", "Terminal", shown === "terminal", toTerminal));
}

/** A time as the clock shows it (3:42 PM). */
export function clock(ms) {
  const d = new Date(ms), h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** A row that opens and closes: an icon, its title, and a chevron saying which way it's set. */
export function disclosure(t, glyph, title, open) {
  return h_flex().h(30).gap(8).items_center().text_size(13.5).text_color(open ? t.foreground : t.muted)
    .child(icon(glyph, 14, t.muted))
    .child(div().flex_shrink(1).min_w(0).truncate().child(title))
    .child(icon(open ? "chevron-down" : "chevron-right", 13, t.dim));
}

/** A message from the person: right-aligned, in a rounded bubble up to `width`. */
export function bubble(t, width, body) {
  return h_flex().w_full().justify_end()
    .child(div().max_w(width).px(16).py(11).rounded(18).bg(t.raised).text_size(15).text_color(t.foreground).child(body));
}

/** A small key-like button, as the question card uses for ←, ↑, Esc and the like. */
export function keyButton(t, id, label, onClick, accent = false) {
  return div().id(id).h(24).px(9).flex().items_center().rounded(6).cursor_pointer()
    .border_1().border_color(accent ? t.accent : t.border).bg(t.background).text_size(12).text_color(t.foreground)
    .hover(s => s.bg(t.hover)).on_click(onClick).child(label);
}

/** A multi-select row's box. */
export function checkbox(t, checked) {
  return div().flex_none().size(12).flex().items_center().justify_center().rounded(3).border_1()
    .border_color(checked ? t.accent : t.dim).bg(checked ? t.accent : t.background)
    .text_size(9).text_color(t.background).child(checked ? "✓" : "");
}

/** The colour dictated text is marked in (the theme's magenta), and the same with `alpha` (0..1) when it's a hex colour. */
export function voiceColor(t, alpha = 1) {
  const c = t.ansi5 || t.accent;
  return alpha < 1 && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) + Math.round(alpha * 255).toString(16).padStart(2, "0") : c;
}
