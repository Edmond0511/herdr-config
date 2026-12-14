import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, props, settings, openOverlay, closeOverlay, hc, run } from "herdr";
import { icon } from "../ui/primitives.js";

/**
 * A turn's changes in a dialog of their own (the "N files changed" row under a reply opens it): each file with its
 * edits as removed and added lines, from the edit calls the session recorded (so a Write shows the whole new file).
 * "Revert this turn" asks the agent to undo exactly these edits; "Git panel" opens the Changes view.
 */

const MAX_LINES = 400;
const hex2 = n => (n < 16 ? "0" : "") + n.toString(16);
const alpha = (c, a) => (typeof c === "string" && /^#[0-9a-fA-F]{6}/.test(c) ? c.slice(0, 7) + hex2(Math.round(a * 255)) : c);

export function isDiffViewer(p) { return Boolean(p?.turnDiff); }

export function openDiff(row, address) {
  openOverlay({ mod: "agent-chat", kind: "dialog", width: 0.8, height: 0.85,
    props: { turnDiff: { files: row.files, prompt: row.prompt ?? "", address: address ?? null } } });
}

/** A hunk as lines: what both sides share at the start and end stays as context, the middle is removed then added. */
function hunkLines(h) {
  const a = h.a ? String(h.a).split("\n") : [], b = h.b ? String(h.b).split("\n") : [];
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let post = 0;
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post++;
  const ctx = (l) => ({ k: " ", l });
  const head = a.slice(Math.max(0, pre - 2), pre).map(ctx);
  const tail = a.slice(a.length - post, a.length - post + 2).map(ctx);
  return [...head, ...a.slice(pre, a.length - post).map(l => ({ k: "-", l })), ...b.slice(pre, b.length - post).map(l => ({ k: "+", l })), ...tail];
}

export class DiffViewer {
  constructor(cx) {
    this.data = props().turnDiff;
    this.open = new Set(this.data.files.length <= 3 ? this.data.files.map(f => f.path) : [this.data.files[0]?.path]);
    this.note = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  revert(cx) {
    const d = this.data;
    if (!d.address) { this.note = "No agent to ask"; cx.notify(); return; }
    const list = d.files.map(f => `- ${f.path}`).join("\n");
    const text = `Revert the changes you made in the turn that started with my message "${d.prompt.replace(/\s+/g, " ").slice(0, 160)}". `
      + `Undo only that turn's edits to these files, leaving every other change (mine or later turns') in place:\n${list}\n`
      + "Don't commit. Then tell me what you reverted and anything you couldn't.";
    this.note = "Asking the agent…"; cx.notify();
    cx.spawn(async cx => {
      const r = await hc(["send", d.address, text]).catch(e => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) { run("agent.focus", { terminal: d.address }); closeOverlay(props().overlay); return; }
      this.note = (r.stderr || "Couldn't send").trim(); cx.notify();
    });
  }

  button(t, id, glyph, label, on, danger = false) {
    const col = danger ? t.ansi1 : t.muted;
    return h_flex().id(id).h(28).px(10).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .border_1().border_color(danger ? col : t.border).text_color(col).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => on(cx)).child(icon(glyph, 12, col)).child(div().text_size(12.5).child(label));
  }

  file(t, f, mono) {
    const open = this.open.has(f.path);
    const lines = open ? f.hunks.flatMap((h, i) => [...(i ? [{ k: "~" }] : []), ...hunkLines(h)]) : [];
    const shown = lines.slice(0, MAX_LINES);
    return v_flex().w_full().flex_none().rounded(8).border_1().border_color(t.border).overflow_hidden()
      .child(h_flex().id(`df-${f.path}`).h(32).px(10).gap(8).items_center().cursor_pointer().bg(t.raised).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { open ? this.open.delete(f.path) : this.open.add(f.path); cx.notify(); })
        .child(icon(open ? "chevron-down" : "chevron-right", 11, t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(f.path))
        .child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`+${f.add}`))
        .child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`−${f.del}`)))
      .when(open, el => el.child(v_flex().w_full().py(4).font_family(mono).text_size(12)
        .children(shown.map(x => x.k === "~"
          ? div().h(10).w_full().border_t(1).border_color(t.border)
          : h_flex().w_full().px(10).items_start()
            .when(x.k === "-", r => r.bg(alpha(t.ansi1, 0.13)))
            .when(x.k === "+", r => r.bg(alpha(t.ansi2, 0.13)))
            .child(div().w(14).flex_none().text_color(x.k === "-" ? t.ansi1 : x.k === "+" ? t.ansi2 : t.dim).child(x.k))
            .child(div().flex_1().min_w(0).whitespace_normal().text_color(x.k === " " ? t.dim : t.foreground).child(x.l || " "))))
        .when(lines.length > shown.length, e => e.child(div().px(10).py(4).text_size(11).text_color(t.dim).child(`… ${lines.length - shown.length} more lines`)))
        .when(Boolean(f.more), e => e.child(div().px(10).py(4).text_size(11).text_color(t.dim).child(`… ${f.more} more edits not recorded here`)))));
  }

  render(_cx) {
    const t = theme(), d = this.data, mono = settings().font_family ?? "JetBrains Mono";
    const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
    return v_flex().id("diff-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).track_focus(this.handle)
      .child(h_flex().h(52).flex_none().px(16).gap(10).items_center().border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(8).items_center()
            .child(div().font_semibold().text_size(14).child(`${d.files.length} file${d.files.length === 1 ? "" : "s"} changed`))
            .child(div().text_size(12).text_color(t.ansi2).child(`+${add}`))
            .child(div().text_size(12).text_color(t.ansi1).child(`−${del}`)))
          .when(Boolean(d.prompt), el => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(`Turn: “${d.prompt.replace(/\s+/g, " ")}”`))))
        .when(Boolean(this.note), el => el.child(div().text_size(11.5).text_color(t.dim).child(this.note)))
        .child(this.button(t, "diff-git", "files", "Git panel", () => {
          run("layout.show", { id: "panel" }); run("layout.select", { stack: "panel-body", child: "git" }); closeOverlay(props().overlay);
        }))
        .child(this.button(t, "diff-revert", "restart", "Revert this turn", cx => this.revert(cx), true))
        .child(div().id("diff-close").size(28).flex_none().flex().items_center().justify_center().rounded(7).cursor_pointer()
          .hover(s => s.bg(t.hover)).on_click(() => closeOverlay(props().overlay)).child(icon("close", 12, t.muted))))
      .child(v_flex().id("diff-body").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10)
        .children(d.files.map(f => this.file(t, f, mono))));
  }
}
