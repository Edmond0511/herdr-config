import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { ICONS } from "../common.js";
import { icon, mono } from "../ui/primitives.js";

// The timeline's width, and the room it needs left of the column (its width plus a margin each side) before the chat
// falls back to the drawer.
const TIMELINE_W = 200, TIMELINE_ROOM = TIMELINE_W + 28;
const PEEK_W = 44, DRAWER_W = 200;
const FLASH_MS = 1200;
const ABBR = { scout: "SC", task: "TK", sonic: "SN", reviewer: "RV", security: "SE", plan: "PL", cmd: "$", bg: "BG" };

const tint = (c, a) => (typeof c === "string" && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0") : c);
const ago = start => {
  if (!start) return "";
  const s = Math.max(0, Date.now() / 1000 - start);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
};
const live = st => st === "running" || st === "stopping";

function roleColor(t, role) {
  return { scout: t.ansi4, reviewer: t.ansi7, security: t.blocked, sonic: t.ansi5, plan: t.ansi2, task: t.accent, cmd: t.ansi6, bg: t.ansi3 }[role] ?? t.muted;
}

function stateIcon(t, state, size = 13) {
  if (state === "running") return svg(`${ICONS}/spinner.svg`).size(size).flex_none().text_color(t.working).spin(900);
  if (state === "stopping") return svg(`${ICONS}/spinner.svg`).size(size).flex_none().text_color(t.muted).spin(900);
  if (state === "done") return icon("circle-check", size, t.ansi2 ?? t.accent);
  if (state === "stopped") return icon("stop-filled", size - 1, t.muted);
  if (state === "failed") return icon("x", size - 1, t.blocked);
  return div().size(size - 1).flex_none().rounded(7).border_1().border_dashed().border_color(t.input);
}

const secs = s => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);
const word = (it) => it.state === "running" ? `running${it.secs ? ` ${secs(it.secs)}` : ""}` : it.state;

/**
 * The chat's subagents, pinned beside the transcript so they never need scrolling to: a timeline in the left gutter
 * (one node per agents card, a tag per subagent with its role and state), or, when the gutter is too narrow for it, a
 * drawer at the bottom of the left edge that peeks only its status icons and slides out on hover. A click scrolls the transcript to
 * that subagent's line and flashes it.
 *
 * It sits over the list, not in it: a virtual list's rows can't hold click handlers. It reads the agents-part rows
 * agentsParts() made (their `head` and `agent` facts), so it needs no state of its own beyond what's folded and open.
 */
export class AgentIndex {
  constructor() {
    this.expanded = new Set();   // finished cards the person unfolded
    this.open = false; this.retract = false;
    this.flash = null;           // the row key flashing after a jump
  }

  /** The cards and their subagents, in transcript order, with each one's row index. */
  groups(rows) {
    const out = [], byCard = new Map();
    rows.forEach((r, i) => {
      if (r.kind !== "agents-part") return;
      let g = byCard.get(r.card.key);
      if (!g) { g = { key: r.card.key, head: null, headAt: i, items: [] }; byCard.set(r.card.key, g); out.push(g); }
      if (r.head) { g.head = r.head; g.headAt = i; }
      if (r.agent) g.items.push({ ...r.agent, at: i, key: r.key });
      // A folded commands card: its commands, all pointing at its head.
      for (const a of r.agents ?? []) g.items.push({ ...a, at: i, key: `${r.key}~${a.id}` });
    });
    return out.filter(g => g.items.length);
  }

  /** Scrolls to row `i` and flashes it (agents-card.js draws the flash for the key in `flash`). */
  go(list, rows, i, cx) {
    list.show(i, cx, "center");
    const key = rows[i]?.key, token = this.flash = { key, at: Date.now() };
    cx.timer.after(FLASH_MS, cx => { if (this.flash === token) { this.flash = null; cx.notify(); } });
  }

  /** The key of the row flashing now, for the card to draw. */
  flashKey() { return this.flash?.key ?? null; }

  /**
   * Where it goes, given the column's left edge: "window" (the chat's bottom left corner, beside the reply box) when
   * there's room beside the box for it, else "list" (the list's bottom left, above the box, where the drawer can overlap
   * text but not the box).
   */
  placeAt(left) {
    return left >= TIMELINE_ROOM || left >= PEEK_W + 12 ? "window" : "list";
  }

  /** The timeline or the drawer, or null with no subagents in this chat. */
  render(t, { rows, list, left, height }) {
    const groups = this.groups(rows);
    if (!groups.length) return null;
    // The first subagent line on screen is the one "you are here" marks.
    const vis = groups.flatMap(g => g.items).find(it => it.at >= list.visibleStart && it.at < list.visibleEnd);
    const ctx = { t, rows, list, active: vis?.key, height: Math.max(120, (height || 600) - 24) };
    return left >= TIMELINE_ROOM ? this.timeline(groups, ctx) : this.drawer(groups, ctx);
  }

  folded(g) { return g.items.every(it => it.state === "done") && !this.expanded.has(g.key); }

  headLabel(t, g, size = 12) {
    const tags = g.head?.tags ?? [];
    if (!tags.length) return div().min_w(0).truncate().text_size(size).font_medium().text_color(t.muted).child(g.head?.label ?? "Subagents");
    return h_flex().min_w(0).gap(5).overflow_hidden()
      .child(div().flex_none().text_size(size).font_medium().text_color(t.muted).child("Route"))
      .children(tags.map(tg => div().flex_none().font_family(mono()).text_size(size - 1).text_color(tg.color).child(`#${tg.id}`)));
  }

  timeline(groups, { t, rows, list, active, height }) {
    const node = (g, gi) => {
      const running = g.items.some(it => live(it.state));
      const head = h_flex().id(`agent-index-node-${gi}`).h(20).gap(8).pr(4).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.go(list, rows, g.headAt, cx))
        .child(div().size(9).ml(4).flex_none().rounded(5).bg(t.background).border_2().border_color(running ? t.working : t.input))
        .child(this.headLabel(t, g))
        .child(div().flex_1())
        .child(div().flex_none().font_family(mono()).text_size(10.5).text_color(t.dim).child(ago(g.head?.start)));
      const pill = (it, i) => {
        const c = roleColor(t, it.role), on = it.key === active;
        return h_flex().id(`agent-index-${gi}-${i}`).relative().h(24).pl(8).pr(7).gap(7).items_center().rounded(12).border_1().cursor_pointer()
          .when(it.state === "running", el => el.border_color(tint(t.working, 0.6)).bg(t.surface))
          .when(it.state === "failed", el => el.border_color(tint(t.blocked, 0.55)).bg(tint(t.blocked, 0.12)))
          .when(it.state === "waiting", el => el.border_dashed().border_color(t.input))
          .when(!["running", "failed", "waiting"].includes(it.state), el => el.border_color(tint(t.border, 0)))
          .hover(s => s.bg(t.hover))
          .tooltip(`${it.badge} · ${word(it)}\n${it.label}`)
          .on_click((_e, cx) => this.go(list, rows, it.at, cx))
          .when(on, el => el.child(div().absolute().left(-1).top(5).bottom(5).w(3).rounded(2).bg(t.accent)))
          .child(div().size(7).flex_none().rounded(4).bg(c))
          .child(div().flex_1().min_w(0).truncate().font_family(mono()).text_size(11)
            .text_color(it.state === "done" || it.state === "stopped" ? t.muted : t.foreground).child(it.badge))
          .child(stateIcon(t, it.state, 12));
      };
      const fold = this.folded(g);
      // Finished commands take one line, the head with a check: they're many, and only running or failed ones need more.
      if (fold && g.head?.kind === "commands") return v_flex().w_full().mb(8).child(head.child(stateIcon(t, "done", 11)));
      return v_flex().w_full().gap(4).mb(12)
        .child(head)
        .child(v_flex().ml(22).gap(4)
          .when(fold, el => el.child(h_flex().id(`agent-index-fold-${gi}`).h(24).px(8).gap(7).items_center().rounded(12).border_1()
            .border_color(t.border).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(g.head?.kind === "commands" ? "All done: show them" : "All back: show them")
            .on_click((_e, cx) => { this.expanded.add(g.key); cx.notify(); })
            .child(div().flex_1().font_family(mono()).text_size(11).text_color(t.ansi2 ?? t.accent).child(`${g.items.length} ${g.head?.kind === "commands" ? "done" : "back"}`))
            .child(stateIcon(t, "done", 12))))
          .when(!fold, el => el.children(g.items.map(pill))));
    };
    // Pinned to the list's bottom left, growing upward as cards are added.
    return div().absolute().left(12).bottom(14).w(TIMELINE_W)
      .child(div().absolute().left(8).top(6).bottom(18).w(1).bg(t.border))
      .child(v_flex().id("agent-index-timeline").w_full().max_h(height).overflow_y_scroll().children(groups.map(node)));
  }

  drawer(groups, { t, rows, list, active, height }) {
    const wide = this.open && !this.retract;
    const row = (g, it, i, gi) => {
      const c = roleColor(t, it.role), on = it.key === active;
      return h_flex().id(`agent-drawer-${gi}-${i}`).relative().w(DRAWER_W).h(40).flex_none().items_center().cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.retract = true; this.go(list, rows, it.at, cx); })
        .when(on, el => el.child(div().absolute().left(0).top(8).bottom(8).w(3).rounded_r(2).bg(t.accent)))
        .child(v_flex().w(PEEK_W - 1).flex_none().gap(3).items_center().justify_center()
          .child(stateIcon(t, it.state, 14))
          .child(div().font_family(mono()).text_size(9).font_semibold().text_color(c).child(ABBR[it.role] ?? it.role.slice(0, 2).toUpperCase())))
        .child(h_flex().flex_1().min_w(0).gap(6).px(8).items_center()
          .child(div().h(18).px(6).flex_none().flex().items_center().rounded(5).bg(tint(c, 0.12))
            .font_family(mono()).text_size(10.5).text_color(c).child(it.badge))
          .child(div().min_w(0).truncate().text_size(11.5)
            .text_color(it.state === "running" ? t.working : it.state === "failed" ? t.blocked : it.state === "done" ? t.ansi2 ?? t.accent : t.muted)
            .child(word(it))));
    };
    const card = (g, gi) => {
      const fold = this.folded(g);
      return v_flex().w(DRAWER_W)
        .when(gi > 0, el => el.child(div().w(DRAWER_W - 16).mx(8).my(4).h(1).bg(t.border)))
        .when(wide, el => el.child(h_flex().h(16).pl(PEEK_W + 8).gap(6).items_center().overflow_hidden()
          .child(this.headLabel(t, g, 10.5))
          .child(div().flex_none().font_family(mono()).text_size(10).text_color(t.dim).child(ago(g.head?.start)))))
        .when(fold, el => el.child(h_flex().id(`agent-drawer-fold-${gi}`).w(DRAWER_W).h(40).items_center().cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.expanded.add(g.key); cx.notify(); })
          .child(v_flex().w(PEEK_W - 1).flex_none().gap(3).items_center().justify_center()
            .child(stateIcon(t, "done", 14))
            .child(div().font_family(mono()).text_size(9).font_semibold().text_color(t.ansi2 ?? t.accent).child(`×${g.items.length}`)))
          .child(div().px(8).text_size(11.5).text_color(t.ansi2 ?? t.accent).child(`${g.items.length} ${g.head?.kind === "commands" ? "done" : "back"} · show`))))
        .when(!fold, el => el.children(g.items.map((it, i) => row(g, it, i, gi))));
    };
    return h_flex().absolute().left(0).bottom(14)
      .child(v_flex().id("agent-index-drawer").w(wide ? DRAWER_W : PEEK_W).transition("width", { duration: 180, easing: "ease-out" })
        .overflow_hidden().py(6).bg(t.surface).border_t_1().border_r_1().border_b_1().border_color(t.border).rounded_r(12).shadow_md()
        .on_hover((hovered, cx) => { this.open = hovered; if (!hovered) this.retract = false; cx.notify(); })
        .child(v_flex().id("agent-index-drawer-list").w(DRAWER_W).max_h(height - 12).overflow_y_scroll().children(groups.map(card))));
  }
}
