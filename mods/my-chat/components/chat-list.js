import { div, svg } from "gpui-kit";
import { v_flex, h_flex, VirtualListScrollHandle, v_virtual_list, InputState, Input } from "gpui-base";
import { ICONS } from "../common.js";
import { COLUMN } from "../ui/primitives.js";
import { designPx, designHeight } from "../measure.js";

const FADE = 32;
const TAIL = FADE;
const MEASURE_AT_ONCE = 12;
const SETTLE_AT_ONCE = 16;
const RESIZE_SETTLE = 200;   // ms the width must be still before rows are measured again

/**
 * A fade as tall as FADE from clear to the page's `color`, towards the bottom edge (`down`) or the top one: a step per
 * pixel, so it reads as smooth over the backdrop (herdr's `bg` takes flat colors only, no gradient).
 */
function fade(color, down) {
  const STEPS = FADE;
  return v_flex().absolute().left(0).right(0).h(FADE).when(down, el => el.bottom(0)).when(!down, el => el.top(0))
    .children(Array.from({ length: STEPS }, (_, i) => div().w_full().flex_1().bg(color).opacity(down ? (i + 1) / STEPS : (STEPS - i) / STEPS)));
}
const TURN_GAP = 32;
/** Room kept right of a narrow column for the navigator: its 34 px plus a gap (main.js decides when). */
// One row that throws must not blank every visible row with it: show its error in its place instead.
function safeRow(row, m, t) {
  try { return row(m); }
  catch (e) {
    console.log(`chat row ${m?.kind ?? "?"} ${m?.key ?? ""} failed: ${e?.stack || e}`);
    return div().w_full().p(8).rounded(6).border_1().border_color(t.blocked).text_size(12).text_color(t.blocked)
      .whitespace_normal().child(`This ${m?.kind ?? "row"} could not be drawn: ${e?.message || e}`);
  }
}

export const NAV_LANE = 40;

/** One of the person's own messages (a bubble). */
const mine = m => m?.kind === "message" && m.role === "user";

/** What a row says, for searching: a message's text, a command group's commands and files. */
function rowText(m) {
  if (m.text) return m.text;
  if (m.kind === "web") return "";                       // its group's row matches already
  if (m.calls) return m.calls.map(c => `${c.d ?? ""} ${c.k === "think" || c.k === "say" ? c.o ?? "" : ""}`).join("\n");
  if (m.call) return `${m.call.d ?? ""}\n${m.call.o ?? ""}`;
  return "";
}
export const gapBefore = m => m.turnGap ? TURN_GAP : m.kind === "agents-part" && !m.first ? 0 : m.kind === "copy" || m.kind === "diagram-tools" || m.kind === "files" || m.kind === "web" ? 4 : m.kind === "step" ? 0 : 10;

export class ChatList {
  /** The conversation's scrolling list: row heights, measuring, and staying at the newest message. */
  constructor() {
    this.scroll = VirtualListScrollHandle.new();
    this.following = true; this.visibleStart = 0; this.visibleEnd = 0; this.rowCount = 0; this.above = false;
    this.needsScroll = true; this.scrollAskedAt = Date.now(); this.lastAsk = Date.now(); this.laidOut = 0;
    this.pendingCount = -1; this.settling = true; this.isEmpty = true; this.settleAt = 0;
    this.heights = {}; this.changedAt = {}; this.lastHeight = {}; this.measuredAt = "";
    this.listH = 0; this.sig = ""; this.settledSig = "";
    this.searching = false; this.query = ""; this.hit = -1; this.hits = []; this.rows = [];
  }

  /**
   * The pending message (main.js withPending) became the logged one, under another key: that row's first size is the
   * pending row's measured height, for a few seconds, rather than a 40 px guess that jumps once it's measured.
   */
  inheritHeight(key) {
    const h = key ? this.heights[key] : null;
    if (h) this.inherited = { h, at: Date.now() };
  }

  /** Scrolls row `i` into view and stops following the newest message. */
  /** How far above row `i`'s bottom edge the pointer is, in design px, or null before the pointer has moved. */
  pointerFromBottom(i) {
    if (this.pointerY == null || !this.sizes?.[i]) return null;
    let bottom = 0;
    for (let k = 0; k <= i; k++) bottom += this.sizes[k];
    return bottom - (this.pointerY + (this.scroll.offset()?.y ?? 0));
  }

  show(i, cx, strategy = "top") {
    this.following = false; this.needsScroll = false;
    this.scroll.scroll_to_item(i, strategy);
    cx.notify();
  }

  /** To the previous (dir -1) or next (+1) of the person's own messages, from the top of what's on screen. */
  jumpMine(dir, cx) {
    const at = this.visibleStart, rows = this.rows;
    let i = at + dir;
    // The top row is usually cut off: "previous" from a bubble partly shown should still go to the one above it.
    while (i >= 0 && i < rows.length && !mine(rows[i])) i += dir;
    if (i >= 0 && i < rows.length) this.show(i, cx);
    else if (dir > 0) { this.follow(); cx.notify(); }
  }

  /** Opens the search bar (Cmd-F, or the magnifier), with what was searched last selected. */
  openSearch(cx) {
    this.searchInput ??= InputState.new({ placeholder: "Search this chat" });
    if (!this.searchWired) {
      this.searchWired = true;
      this.searchInput.on("change", (_e, cx) => { this.query = this.searchInput.value(); this.findHits(); this.hit = -1; this.step(-1, cx); });
      this.searchInput.on("submit", (_e, cx) => this.step(-1, cx));
    }
    this.searching = true;
    this.searchInput.focus();
    cx.notify();
  }

  closeSearch(cx) {
    this.searching = false; this.hits = []; this.hit = -1;
    this.searchInput?.blur();
    cx.notify();
  }

  findHits() {
    const q = this.query.trim().toLowerCase();
    this.hits = q ? this.rows.map((m, i) => (rowText(m).toLowerCase().includes(q) ? i : -1)).filter(i => i >= 0) : [];
  }

  /** The next match up (-1, newest first, as Enter does) or down (+1, Shift-Enter). */
  step(dir, cx) {
    if (!this.hits.length) { cx.notify(); return; }
    this.hit = this.hit < 0 ? this.hits.length - 1 : (this.hit + dir + this.hits.length) % this.hits.length;
    this.show(this.hits[this.hit], cx, "center");
  }

  /** The search bar over the top of the list: the query, "3 of 7", up, down and close. */
  searchBar(t) {
    const btn = (id, glyph, tip, go) => div().id(id).size(24).flex().items_center().justify_center().rounded(6).cursor_pointer()
      .hover(s => s.bg(t.hover)).tooltip(tip).on_click((_e, cx) => go(cx)).child(svg(`${ICONS}/${glyph}.svg`).size(13).text_color(t.muted));
    const count = !this.query.trim() ? "" : this.hits.length ? `${this.hit + 1 || this.hits.length} of ${this.hits.length}` : "No matches";
    return h_flex().absolute().top(8).left(0).right(0).justify_center().px(24).child(
      h_flex().id("chat-search").w_full().max_w(420).h(36).pl(10).pr(4).gap(6).items_center().rounded(10)
        .bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md()
        .on_key_down((e, cx) => {
          if (e.key === "escape") { cx.stop_propagation(); this.closeSearch(cx); }
          else if (e.key === "enter" && e.modifiers.shift) { cx.stop_propagation(); this.step(1, cx); }
        })
        .child(svg(`${ICONS}/search.svg`).size(13).text_color(t.dim))
        .child(div().flex_1().min_w(0).text_size(13).child(Input.new(this.searchInput)))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(count))
        .child(btn("search-up", "chevron-up", "Earlier match (Enter)", cx => this.step(-1, cx)))
        .child(btn("search-down", "chevron-down", "Later match (Shift-Enter)", cx => this.step(1, cx)))
        .child(btn("search-close", "x", "Close (Esc)", cx => this.closeSearch(cx))));
  }

  /**
   * The buttons at the list's bottom right, out of the text's way: the previous and next of the person's own messages,
   * search, and back to the newest message (only while scrolled up).
   */
  navigator(t, canJump) {
    const btn = (id, glyph, tip, go) => div().id(id).size(28).flex().items_center().justify_center().rounded(14).cursor_pointer()
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_click((_e, cx) => go(cx)).child(svg(`${ICONS}/${glyph}.svg`).size(14));
    const anyMine = this.rows.some(mine), down = !this.following && !this.needsScroll && canJump;
    return h_flex().absolute().bottom(10).right(14).child(
      v_flex().p(3).gap(2).rounded(17).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md()
        .when(anyMine, el => el.child(btn("mine-prev", "chevron-up", "Your previous message (⌃⇧↑)", cx => this.jumpMine(-1, cx)))
          .child(btn("mine-next", "chevron-down", "Your next message (⌃⇧↓)", cx => this.jumpMine(1, cx))))
        .child(btn("chat-search-open", "search", "Search this chat (⌘F)", cx => this.openSearch(cx)))
        .when(down, el => el.child(div().id("jump-bottom").size(28).flex().items_center().justify_center().rounded(14).cursor_pointer()
          .bg(t.foreground).text_color(t.background).hover(s => s.opacity(0.85)).tooltip("Back to the newest message")
          .on_click((_e, cx) => { this.follow(); cx.notify(); })
          .child(svg(`${ICONS}/arrow-down.svg`).size(14)))));
  }

  /**
   * The person scrolled toward history: the chat stays where they put it while the agent goes on, as a terminal does,
   * until they scroll back to the end (tick) or press the arrow.
   */
  release(cx) {
    if (this.settling || (!this.following && !this.needsScroll)) return;
    this.following = false; this.needsScroll = false;
    cx?.notify();
  }

  /** How far the end of the conversation is below what's on screen, in px; null before the list is laid out. */
  gapBelow() {
    try {
      const o = this.scroll.offset(), v = this.scroll.viewport_size(), c = this.scroll.content_size();
      return c.height > 0 ? c.height - (o.y + v.height) : null;
    } catch { return null; }
  }

  /**
   * Moved up by something other than the wheel (the scrollbar, a key) while a scroll to the end was waiting: the
   * person's place wins. Only the person moves the list up; growing below or scrolling to the end never does. Returns
   * the gap below (gapBelow).
   */
  noticeMoved(cx) {
    const gap = this.gapBelow();
    let y = null;
    try { y = this.scroll.offset().y; } catch {}
    if (y != null && this.lastY != null && !this.settling && y < this.lastY - 2 && gap != null && gap > 40) this.release(cx);
    this.lastY = y;
    return gap;
  }

  /** Keeps the chat at its newest message. */
  follow(restart = false) {
    this.following = true;
    this.lastAsk = Date.now();
    if (!this.needsScroll || restart) { this.needsScroll = true; this.scrollAskedAt = Date.now(); }
  }

  /** Another conversation is shown: hidden until its newest messages are measured and in view. */
  reset() {
    // What was on screen stays up until the new conversation is ready, so a switch never shows an empty list.
    this.held = this.shown ?? null; this.switching = true;
    this.needsScroll = false; this.settling = true; this.pendingCount = -1; this.lastY = null;
    this.follow();
  }

  /** Back to Chat from elsewhere: to the newest message, hidden until it lands if anything changed. */
  revisit() {
    if (this.sig !== this.settledSig) this.settling = true;
    this.lastY = null;
    this.follow(true);
  }

  /**
   * The scrolling part of the view's timer: lands a pending scroll, then keeps `following` (at the newest message) and
   * `above` (messages out of sight above) true to what's on screen.
   */
  tick(cx) {
    const gap = this.noticeMoved(cx);
    if (this.following && this.needsScroll) {
      const drawn = this.laidOut >= this.lastAsk;
      // The timeout must not need `drawn`: a list that never reports a layout would stay hidden for good.
      if ((drawn && this.pendingCount === 0) || Date.now() - this.scrollAskedAt > 1500) {
        this.needsScroll = false;
        this.settledSig = this.sig;
        if (!this.isEmpty) this.settling = false;
        this.scroll.scroll_to_bottom();
      }
      cx.notify();
      return;
    }
    if (this.settling) { if (!this.isEmpty) this.follow(); return; }
    // Following starts again once the person is back at the end; it stops only when they scroll away (release), so
    // a row growing below, before the list has caught up, never drops it.
    const atBottom = this.isEmpty || this.rowCount === 0 || (gap != null ? gap <= 24 : this.visibleEnd >= this.rowCount);
    const following = this.following || atBottom;
    const above = !this.isEmpty && this.visibleStart > 0;
    if (following !== this.following || above !== this.above) { this.following = following; this.above = above; cx.notify(); }
  }

  /** The list's body and its off-screen measurer (null when nothing needs measuring). */
  render(cx, { rows, empty, t, inner, gutter = 0, zoom, heightKey, waitsFor, row, onItemClick, onItemSecondaryClick, canJump, beforeScroll, overlay }) {
    this.isEmpty = empty;
    if (rows !== this.rows) { this.rows = rows; if (this.searching) this.findHits(); }
    // Never leave the conversation hidden: settling normally ends in about a second, but a measure or a scroll that
    // never reports must not leave the body invisible for good.
    if (this.settling) {
      this.settleAt ||= Date.now();
      if (Date.now() - this.settleAt > 2500) {
        this.settling = false; this.needsScroll = false; this.settledSig = this.sig;
        this.scroll.scroll_to_bottom();
      }
    } else this.settleAt = 0;
    const measuredAt = `${inner}@${window.rem_size()}`;
    // A new width: every row is measured again, but not while it keeps changing (a side panel being dragged). Re-drawing
    // up to MEASURE_AT_ONCE + SETTLE_AT_ONCE rows off screen on every step, each landing as another full render, overran
    // the view's render limit ("This view could not be re-rendered"). Until the width is still for RESIZE_SETTLE, rows
    // keep their last heights (lastHeight is kept for that), then they're measured once.
    if (measuredAt !== this.measuredAt) {
      // Heights are kept per width: a hidden Chat view gets another width, and going back must not measure every row again.
      const cache = this.heightsAt ??= {};
      if (this.measuredAt) { delete cache[this.measuredAt]; cache[this.measuredAt] = { heights: this.heights, changedAt: this.changedAt }; }
      for (const k of Object.keys(cache).slice(0, -4)) delete cache[k];
      const known = cache[measuredAt];
      this.heights = known?.heights ?? {}; this.changedAt = known?.changedAt ?? {}; this.measuredAt = measuredAt;
      if (!known) this.resizedAt = Date.now();
      const token = this.resizeToken = (this.resizeToken ?? 0) + 1;
      try { cx.timer.after(RESIZE_SETTLE + 20, cx => { if (this.resizeToken === token) cx.notify(); }); } catch {}
    }
    const resizing = Date.now() - (this.resizedAt ?? 0) < RESIZE_SETTLE;
    const unmeasured = resizing ? [] : rows.filter(m => !(heightKey(m) in this.heights)).slice(-MEASURE_AT_ONCE);
    const now = Date.now();
    // Rows measured in the last 2 s are measured again, as their height can still change (an image loading, text
    // reflowing), but only those on or near the screen and at most SETTLE_AT_ONCE: after a resize or a switch every row
    // was just measured, and re-drawing them all off screen on every frame overran the view's time limit ("This view
    // could not be re-rendered"). A row further away gets measured again when it changes or the width does.
    const from = Math.max(0, this.visibleStart - 4), to = Math.min(rows.length, Math.max(this.visibleEnd, from + 1) + 4);
    const settling = [];
    for (let i = to - 1; !resizing && i >= from && settling.length < SETTLE_AT_ONCE; i--) {
      const k = heightKey(rows[i]);
      if (k in this.heights && now - (this.changedAt[k] ?? 0) < 2000) settling.push(rows[i]);
    }
    const pending = [...settling, ...unmeasured];
    let lastMine = -1;
    if (this.inherited && Date.now() - this.inherited.at < 5000) for (let i = rows.length - 1; i >= 0; i--) if (mine(rows[i])) { lastMine = i; break; }
    const sizes = rows.map((m, i) => (this.heights[heightKey(m)] ?? this.lastHeight[m.key] ?? (i === lastMine ? this.inherited.h : 40)) + gapBefore(m));
    this.sizes = sizes;
    let bottom = rows.length;
    for (let h = 0; bottom > 0 && h < (this.listH || 900) + 240; ) h += sizes[--bottom];
    const near = rows.slice(bottom);
    this.pendingCount = near.filter(m => !(heightKey(m) in this.heights)).length + near.filter(waitsFor).length;
    this.sig = `${rows.length}:${sizes.reduce((a, b) => a + b, 0)}`;
    beforeScroll?.();
    this.noticeMoved();
    if (this.needsScroll && this.following && this.pendingCount === 0 && rows.length) {
      this.scroll.scroll_to_bottom();
      this.needsScroll = false; this.settledSig = this.sig;
      if (this.settling) {
        const token = this.revealToken = (this.revealToken ?? 0) + 1;
        const reveal = (cx, tries) => cx.timer.after(20, cx => {
          if (this.revealToken !== token) return;
          if (this.visibleEnd < this.rowCount && tries < 10) { this.scroll.scroll_to_bottom(); cx.notify(); reveal(cx, tries + 1); return; }
          this.settling = false; cx.notify();
        });
        try { reveal(cx, 0); } catch { this.settling = false; }
      }
    }
    this.rowCount = rows.length + 1;
    this.shown = this.settling || !this.following ? null : { rows, sizes, row, t, gutter };
    // While it settles in place (not on a session switch, which holds the last screen), the newest rows cover the list.
    if (this.settling && !this.switching) this.held = { rows, sizes, row, t, gutter };
    if (!this.settling) { this.held = null; this.switching = false; }
    const list = v_flex().relative().flex_1().min_h(0).when(this.settling, el => el.opacity(0))
      .on_size_change(size => { this.listH = designPx(size.height, zoom); })
      .on_mouse_move(e => { this.pointerX = designPx(e.local_position.x, zoom); this.pointerY = designPx(e.local_position.y, zoom); })
      // A wheel or trackpad move toward history lets go of the end at once, before the next measure asks for it again.
      .on_scroll_wheel((e, cx) => { if ((e.delta?.y ?? 0) > 0.5) this.release(cx); })
      .child(v_virtual_list("herdr-chat-messages", rows.length + 1, [...sizes, TAIL], i => i < rows.length ? rows[i].key : "end-of-chat", range => {
        this.visibleStart = range.start; this.visibleEnd = range.end;
        this.laidOut = Date.now();
        const out = [];
        for (let i = range.start; i < range.end; i++)
          out.push(i < rows.length
            ? h_flex().w_full().justify_center().pl(24).pr(24 + gutter).pt(gapBefore(rows[i])).child(div().w_full().max_w(COLUMN).child(safeRow(row, rows[i], t)))
            : div().w_full().h(TAIL));
        return out;
      }).track_scroll(this.scroll).on_item_click(onItemClick).when(Boolean(onItemSecondaryClick), el => el.on_item_secondary_click(onItemSecondaryClick)).size_full())
      .when(this.above, el => el.child(fade(t.background, false)))
      .child(fade(t.background, true))
      .when(!empty && Boolean(overlay), el => { const o = overlay(); return o ? el.child(o) : el; })
      .when(!empty && (this.above || !this.following || this.searching), el => el.child(this.navigator(t, canJump)))
      .when(this.searching, el => el.child(this.searchBar(t)));
    const body = this.settling && this.held ? v_flex().relative().flex_1().min_h(0).child(list).child(this.heldView()) : list;
    const measure = pending.length === 0 ? null : v_flex().id("herdr-chat-measure").absolute().top(0).left(-20000).w(inner)
      .children(pending.map(m => {
        const k = heightKey(m);
        return div().id(`measure-${k}`).w(inner).flex_none()
          .on_size_change((size, cx) => {
            const height = designHeight(size, inner);
            if (Math.abs((this.heights[k] ?? -1) - height) > 0.5) {
              this.heights[k] = height; this.lastHeight[m.key] = height; this.changedAt[k] = Date.now();
              if (this.following) this.follow();
              cx.notify();
              cx.timer.after(2100, cx => cx.notify());
            }
          })
          .child(safeRow(row, m, t));
      }));
    return { body, measure };
  }

  /** The last screen of the conversation shown before a switch, bottom-aligned as it was, drawn over the hidden list. */
  heldView() {
    const { rows, sizes, row, t, gutter } = this.held;
    let from = rows.length;
    for (let h = 0; from > 0 && h < (this.listH || 900); ) h += sizes[--from];
    // Opaque: it covers the list below completely, whatever state that list is in.
    return v_flex().absolute().top(0).left(0).size_full().justify_end().overflow_hidden().pb(TAIL).bg(t.background)
      .children(rows.slice(from).map(m => h_flex().w_full().flex_none().justify_center().pl(24).pr(24 + gutter).pt(gapBefore(m))
        .child(div().w_full().max_w(COLUMN).child(safeRow(row, m, t)))));
  }
}
