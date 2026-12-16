import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, theme } from "herdr";

// The drop highlight a drag opens over the panes (frameless window overlay).
export default class DropHint extends View {
  render() {
    const t = theme();
    const { label, pill } = props() ?? {};
    const tint = a => /^#[0-9a-f]{6}$/i.test(t.accent) ? t.accent + a : t.accent;
    if (pill) return h_flex().size_full().px(10).items_center().justify_center().rounded(8).bg(t.popover)
      .border(1).border_color(t.accent).text_size(12).text_color(t.foreground).child(label ?? "");
    return div().size_full().relative().rounded(8).border(2).border_color(tint("80")).bg(tint("33"))
      .child(div().absolute().left(10).bottom(8).px(6).py(2).rounded(5).bg(tint("55"))
        .text_size(11.5).font_medium().text_color(t.foreground).child(label ?? ""));
  }
}
