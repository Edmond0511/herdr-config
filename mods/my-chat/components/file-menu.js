import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, checking } from "herdr";
import { fileToken, parseFiles, matchFiles, withFile, fileRef, LIST_SCRIPT } from "../model/files.js";
import { icon, mono } from "../ui/primitives.js";

const ROWS = 8;
const FRESH_MS = 30000;

export class FileMenu {
  /**
   * The `@` list of the agent's folder above the reply box, as the agent's own terminal offers it. `host` is the
   * composer: its `input` and `keepDraft`. The folder is listed in the background and filtered in memory, so typing
   * never waits.
   */
  constructor(host) {
    this.host = host;
    this.lists = new Map();
    this.index = 0;
    this.memo = null;
  }

  /** Keeps the shown agent's folder listed: on switching to it, when it changes folder, and every so often while open. */
  warm(t, cx) {
    if (!t?.harness.files || !t.cwd || checking()) return;
    const key = `${t.machine ?? ""}:${t.cwd}`, have = this.lists.get(key);
    if (have && (have.loading || !this.view(t) || Date.now() - have.at < FRESH_MS)) return;
    const entry = { items: have?.items ?? [], at: have?.at ?? 0, loading: true };
    this.lists.set(key, entry);
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", LIST_SCRIPT], { cwd: t.cwd, on: t.machine ?? undefined, timeout: 15000 }).catch(() => null);
      if (r?.code === 0) entry.items = parseFiles(r.stdout);
      entry.at = Date.now(); entry.loading = false;
      cx.notify();
    });
  }

  /** What the menu shows now: the token being typed and its matches, or null when it's closed. */
  view(t) {
    const style = t?.harness.files;
    if (!style || !t.cwd) return null;
    const text = this.host.input.value();
    if (text === this.dismissed) return null;
    const token = fileToken(text);
    if (!token) return null;
    const list = this.lists.get(`${t.machine ?? ""}:${t.cwd}`)?.items ?? [];
    if (this.memo?.list !== list || this.memo.query !== token.query) this.memo = { list, query: token.query, items: matchFiles(list, token.query) };
    const items = this.memo.items;
    if (!items.length) return null;
    if (token.query !== this.lastQuery) { this.lastQuery = token.query; this.index = 0; }
    this.index = Math.min(this.index, items.length - 1);
    return { token, items, style };
  }

  /** ↑ or ↓ while it's open moves the selection, wrapping; false when it's closed. */
  move(t, dir, cx) {
    const v = this.view(t);
    if (!v) return false;
    this.index = (this.index + dir + v.items.length) % v.items.length;
    cx.notify();
    return true;
  }

  /** Puts the path in the box; false when the menu is closed. */
  accept(t, cx, index = this.index) {
    const v = this.view(t);
    if (!v) return false;
    const text = withFile(this.host.input.value(), v.token, v.style, v.items[index]);
    this.host.input.set_value(text);
    this.host.input.set_selected_range({ start: text.length, end: text.length });
    this.host.input.focus();
    this.host.keepDraft(cx);
    cx.notify();
    return true;
  }

  /** Esc closes it until the text changes; false when it's closed. */
  dismiss(t, cx) {
    if (!this.view(t)) return false;
    this.dismissed = this.host.input.value();
    cx.notify();
    return true;
  }

  /** The menu, floating above the reply box so the conversation doesn't move; null when it's closed. */
  render(t, active) {
    const v = this.view(active);
    if (!v) return null;
    const first = Math.max(0, Math.min(this.index - Math.floor(ROWS / 2), v.items.length - ROWS));
    return v_flex().id("file-menu").absolute().bottom_full().left(0).right(0).mb(6).p(4).rounded(14).border_1().border_color(t.border).bg(t.surface)
      .children(v.items.slice(first, first + ROWS).map((e, i) => {
        const at = first + i, chosen = at === this.index;
        const slash = e.path.slice(0, -1).lastIndexOf("/");
        const name = e.path.slice(slash + 1), parent = slash >= 0 ? e.path.slice(0, slash + 1) : "";
        return h_flex().id(`file-${at}`).w_full().h(32).px(10).gap(10).items_center().rounded(9).cursor_pointer().border_1().border_color(chosen ? t.accent : "#00000000")
          .when(chosen, el => el.bg(t.raised)).hover(st => st.bg(t.raised))
          .on_click((_e, cx) => { cx.stop_propagation(); this.accept(active, cx, at); })
          .child(div().flex_none().child(icon(e.dir ? "folder" : "file", 13, chosen ? t.accent : t.muted)))
          .child(div().flex_none().text_size(13).font_family(mono()).text_color(chosen ? t.accent : t.foreground).child(name))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_family(mono()).text_color(t.dim).child(parent));
      }))
      .child(div().w_full().px(10).pt(4).pb(2).text_size(11).text_color(t.dim)
        .child(`${v.items.length}${v.items.length >= 50 ? "+" : ""} match${v.items.length === 1 ? "" : "es"} · ↑↓ to choose · Enter or Tab to insert ${fileRef(v.style, "path")} · Esc to close`));
  }
}
