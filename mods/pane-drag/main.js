import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, settings, shared, theme } from "herdr";

// One transparent layer over the whole window for a drag: the drop highlight and a copy of the
// dragged session that follows the pointer. It redraws in place; reopening overlays per move flashed.
// Orca glides the drop highlight between halves instead of jumping.
const glide = { duration: 120, easing: "ease-out" };

export default class DragLayer extends View {
  init() {
    this.p = props()?.at ?? null;
  }

  render() {
    const t = theme();
    const z = Number(settings().zoom) || 1;
    const { drag, label, icon, tint: tinted } = props() ?? {};
    const target = shared("pane-drag.target");
    const hit = target?.drag === drag ? target : null;
    const accent = a => /^#[0-9a-f]{6}$/i.test(t.accent) ? t.accent + a : t.accent;
    return div().id("drag-layer").size_full().relative()
      .on_window_mouse_move((e, cx) => { this.p = e.position; cx.notify(); })
      .when(hit?.kind === "split", el => el.child(div().id("drop-hint").absolute().left(hit.x / z).top(hit.y / z).w(hit.w / z).h(hit.h / z)
        .transition("left", glide).transition("top", glide).transition("width", glide).transition("height", glide)
        .rounded(8).border(2).border_color(accent("80")).bg(accent("33"))
        .child(div().absolute().left(10).bottom(8).px(6).py(2).rounded(5).bg(accent("55"))
          .text_size(11.5).font_medium().text_color(t.foreground).child("New split"))))
      .when(Boolean(this.p), el => el.child(v_flex().absolute().left(this.p.x / z + 12).top(this.p.y / z + 10)
        .px(10).py(6).gap(2).rounded(7).bg(t.popover).border(1).border_color(t.accent).opacity(0.92)
        .child(h_flex().gap(6).items_center().text_size(12.5).text_color(t.foreground)
          .when(Boolean(icon), row => row.child(tinted ? svg(icon).size(14).text_color(t.foreground) : image(icon).size(14)))
          .child(div().max_w(220).truncate().child(label ?? "")))
        .when(hit?.kind === "detach", c => c.child(div().text_size(11).text_color(t.accent).child("Move to its own tab")))));
  }
}
