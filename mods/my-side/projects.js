import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { machines, panes, run, spaces } from "herdr";
import { letterMark, markFill, place } from "./spaces.js";
import { mark, sessions, ROW_RADIUS } from "./agents.js";

// Card radius = row radius + card padding, so selected rows sit concentric in their card.
const CARD_PAD = 4, CARD_RADIUS = ROW_RADIUS + CARD_PAD;
const CARD = "#ffffff08", CARD_ACTIVE = "#ffffff0f", ROW_HOVER = "#ffffff0d";

/** Claude Code in a new terminal tab of space `w`, in its folder: the chat and the terminal views both work. */
function newSession(w) {
  const folder = place(w, panes()) || w.folder;
  run("tab.new", { space: w.id, ...(folder ? { folder } : {}), argv: ["claude"] });
}

// One flat list, Orca style: each space with its sessions under it, sub-agents nested below those.
export class ProjectTree {
  constructor(spaceList, agentList) {
    this.spaceList = spaceList;
    this.agentList = agentList;
    try { this.folded = new Set(JSON.parse(localStorage.getItem("spaces.folded") ?? "[]")); }
    catch { this.folded = new Set(); }
  }

  row(t, w, fill, sessions, count) {
    const folded = this.folded.has(w.id);
    const toggle = cx => {
      folded ? this.folded.delete(w.id) : this.folded.add(w.id);
      localStorage.setItem("spaces.folded", JSON.stringify([...this.folded]));
      cx.notify();
    };
    return h_flex().id(`space-${w.id}`).h(32).flex_none().px(8).gap(9).items_center().rounded(ROW_RADIUS).cursor_pointer()
      .hover(s => s.bg(ROW_HOVER))
      .tooltip(sessions ? "Double-click to show or hide sessions" : w.name)
      // One click selects; a double-click folds or opens its sessions.
      .on_click((e, cx) => {
        if (e.click_count !== 2) { run("space.select", { id: w.id }); return; }
        if (sessions) toggle(cx);
      })
      .on_hover((over, cx) => {
        if (over) this.hovered = w.id;
        else if (this.hovered === w.id) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", () => this.spaceList.menu(w))
      .child(letterMark(w.name, fill, 20, 11))
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(w.name))
      .when(sessions && folded, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(String(count))))
      .when(folded && Boolean(w.status), el => el.child(mark(t, w.status, true)))
      .when(this.hovered === w.id, el => el.child(div().id(`space-chat-${w.id}`).p(3).rounded(4)
        .flex_none().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip("New chat here")
        .on_click((_e, cx) => { cx.stop_propagation(); newSession(w); })
        .child(svg("mods/workspace-chrome/square-pen.svg").size(12))))
      .when(sessions && (folded || this.hovered === w.id), el => el.child(div().id(`space-fold-${w.id}`).p(3).rounded(4)
        .flex_none().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(folded ? "Show sessions" : "Hide sessions")
        .on_click((_e, cx) => { cx.stop_propagation(); toggle(cx); })
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12))));
  }

  pinnedCard(t) {
    const rows = this.agentList.rows(t, false, null);
    if (!rows.length) return [];
    return [v_flex().id("card-pinned").flex_none().mb(6).p(CARD_PAD).gap(1).rounded(CARD_RADIUS).bg(CARD)
      .child(h_flex().h(32).flex_none().px(8).gap(9).items_center()
        .child(h_flex().size(20).flex_none().items_center().justify_center().text_color(t.muted)
          .child(svg("mods/workspace-chrome/pin.svg").size(14)))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child("Pinned")))
      .children(rows)];
  }

  rows(t) {
    const sp = spaces();
    const colors = this.spaceList.colors(sp);
    const counts = new Map();
    for (const a of sessions()) if (!a.pinned) counts.set(a.space, (counts.get(a.space) ?? 0) + 1);
    return [...this.pinnedCard(t), ...this.spaceList.ordered(sp, machines()).flatMap(({ w }) => {
      const sessions = (counts.get(w.id) ?? 0) > 0;
      const open = sessions && !this.folded.has(w.id);
      // Each space is one rounded card; the shown space's card is a step brighter.
      return v_flex().id(`card-${w.id}`).flex_none().mb(6).p(CARD_PAD).gap(1).rounded(CARD_RADIUS)
        .bg(w.active ? CARD_ACTIVE : CARD)
        .child(this.row(t, w, markFill(t, colors[w.id]), sessions, counts.get(w.id) ?? 0))
        .children(open ? this.agentList.rows(t, false, w.id) : []);
    })];
  }
}
