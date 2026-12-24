import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, HoverCard } from "gpui-base";
import { COLUMN, icon, mono, disclosure, bubble, clock, voiceColor } from "./primitives.js";
import { tokens } from "../model/runs-with.js";
import { SENT_DIR, previewFile } from "../images.js";
import { KINDS, STEP, summary, stepText, webUrl } from "../model/transcript.js";
import { diagramFor } from "../diagrams.js";
import { gitEvents } from "../model/git.js";
import { routeTags, routeStatus } from "./agents-card.js";
import { receiptView } from "./receipt.js";
import { errorPhase, describeError } from "../model/api-error.js";
import { thumbFor } from "../thumbs.js";
import { splitSent } from "../model/pastes.js";
import { voiceSpans } from "../model/voice.js";

/** Tooltip text wrapped to about `n` characters a line (a tooltip can't be given a width). */
function wrapTip(s, n = 64) {
  return String(s ?? "").split("\n").map(line => {
    if (line.length <= n) return line;
    const out = [];
    let cur = "";
    for (const w of line.split(" ")) {
      if (cur && (cur + " " + w).length > n) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
    }
    if (cur) out.push(cur);
    return out.join("\n");
  }).join("\n");
}

/**
 * A code block in a box titled with its language; with `copied` set (true once copied), a copy icon sits at the top
 * right.
 */
function codeBox(id, lang, source, t, copied) {
  const lines = source.replace(/\n$/, "").split("\n");
  return v_flex().id(id).w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden()
    .child(h_flex().h(30).px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().text_size(11.5).text_color(t.muted).child(lang || "text"))
      .when(copied === true, el => el.child(div().text_size(11.5).text_color(t.muted).child("Copied")))
      .when(copied !== undefined, el => el.child(icon(copied ? "check" : "copy", 14, t.muted))))
    .child(v_flex().px(12).py(8).font_family(mono()).text_size(12.5).text_color(t.foreground)
      .children(lines.map((l, k) => div().id(`${id}-l${k}`).w_full().min_h(18).child(l.replace(/\t/g, "    ") || " "))));
}

/** A fenced code block of a reply as a row of its own: clicking it copies the code (see onItemClick in main.js). */
function codeRow(m, { t, copied }) {
  return codeBox(`code-${m.key}`, m.lang, m.text, t, copied === m.key);
}

/**
 * A small icon button under the conversation (a diagram's, bordered; a message's copy, bare and smaller): the icon a
 * check once it's done.
 */
function toolButton(t, id, glyph, done, busy, tip, bordered = true, size = 28) {
  return div().id(id).w(size === 28 ? TOOL_BUTTON : size).h(size).flex_none().flex().items_center().justify_center().rounded(size === 28 ? 8 : 6)
    .when(bordered, el => el.border_1().border_color(t.border)).hover(s => s.bg(t.raised)).tooltip(wrapTip(busy ? "Copying…" : done ? "Copied" : tip))
    .child(icon(done ? "check" : glyph, size === 28 ? 14 : 13, done || busy ? t.foreground : t.muted));
}

/**
 * The copy button under an agent's response, at the left, or under one of the person's messages, at the right
 * (`prompt`): clicking the row copies it (see onItemClick in main.js). Always shown: a list row can't react to hovering
 * the message above it (no per-row hover in the list yet), so a hover-only bar would only show over its own strip. A
 * response's turn numbers (m.stats) follow its button, each with its icon: time, output tokens, tokens per second. A
 * caption of its message (24 px, right under it: see gapBefore in chat-list.js), not a row of its own.
 *
 * At a response's left end, after its copy button, "Send to Notes": clicking it saves the response as a note in its
 * space's notes folder (main.js's sendToNotes; the list reports the row, so the button is found by its x). The person's
 * own messages don't get one. The button hugs its icon and label (the chips' 6 px, as the copy button's own padding):
 * its width is fixed rather than measured, since a size observer inside a list row breaks the list's layout. Once
 * pressed it reads "Sent" and narrows to fit that (NOTES_SENT).
 */
export const NOTES_BUTTON = 112, NOTES_SENT = 58, NOTES_GAP = 8;

function copyRow(m, { t, copied, notesSent }) {
  const done = copied === m.key, saved = notesSent === m.key, s = m.stats;
  const stat = (glyph, text, tip) => h_flex().id(`st-${glyph}-${m.key}`).gap(5).items_center().tooltip(wrapTip(tip))
    .child(icon(glyph, 12, t.dim)).child(div().text_size(11.5).text_color(t.dim).child(text));
  const send = h_flex().id(`notes-${m.key}`).w(saved ? NOTES_SENT : NOTES_BUTTON).h(24).flex_none().gap(5).items_center().justify_center().rounded(6)
    .cursor_pointer().hover(el => el.bg(t.hover))
    .tooltip(wrapTip(saved ? "Saved in the branch's note in your vault" : "Save this message to the branch's note in your vault"))
    .child(icon(saved ? "check" : "notes", 12, saved ? t.foreground : t.muted))
    .child(div().truncate().text_size(11.5).text_color(saved ? t.foreground : t.muted).child(saved ? "Sent" : "Send to Notes"));
  const copy = toolButton(t, `copy-${m.key}`, "copy", done, false, m.prompt ? "Copy your message" : "Copy the response", false, 24);
  if (m.prompt) return h_flex().id(`copy-row-${m.key}`).w_full().h(24).gap(8).items_center().justify_end()
    .when(Boolean(m.at), el => el.child(div().id(`at-${m.key}`).text_size(11.5).text_color(t.dim).tooltip(wrapTip(new Date(m.at * 1000).toLocaleString())).child(sentAt(m.at))))
    .child(copy);
  // NOTES_GAP between the copy button and the chip, and the chip and the turn numbers (which keep 12 among themselves).
  return h_flex().id(`copy-row-${m.key}`).w_full().h(24).gap(NOTES_GAP).items_center().justify_start()
    .child(copy)
    .child(send)
    .when(Boolean(s), el => el.child(h_flex().gap(12).items_center()
      .child(div().text_size(11.5).text_color(t.dim).child("•"))
      .when(s?.secs != null, e => e.child(stat("clock", duration(s.secs), "How long the turn took")))
      .when(Boolean(s?.out), e => e.child(stat("coins", `${tokens(s?.out ?? 0)} tokens`, "Tokens the agent wrote this turn (thinking included)")))
      .when(s?.tps != null, e => e.child(stat("circle-gauge", `${Math.round(s.tps)}tk/s`, "Tokens per second while the agent was writing (tool time left out)")))));
}

/**
 * The files a turn changed, under its response's copy row: how many, the lines added and removed, then each file as a
 * chip (its full path and counts in the tooltip). Clicking the row opens the Git panel on the changes (main.js).
 */
function filesRow(m, { t }) {
  const add = m.files.reduce((n, f) => n + f.add, 0), del = m.files.reduce((n, f) => n + f.del, 0);
  const shown = m.files.slice(0, 4);
  return h_flex().id(`files-row-${m.key}`).w_full().h(22).gap(8).items_center().cursor_pointer().overflow_hidden()
    .tooltip(wrapTip("Show what this turn changed (with Revert this turn)"))
    .child(icon("files", 12, t.dim))
    .child(div().flex_none().text_size(11.5).text_color(t.muted).child(`${m.files.length} file${m.files.length === 1 ? "" : "s"} changed`))
    .child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`+${add}`))
    .child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`−${del}`))
    .child(div().flex_none().text_size(11.5).text_color(t.dim).child("•"))
    .children(shown.map((f, i) => div().id(`file-${m.key}-${i}`).flex_none().px(6).h(18).flex().items_center().rounded(5)
      .bg(t.raised).text_size(11).text_color(t.muted).hover(s => s.text_color(t.foreground))
      .tooltip(wrapTip(`${f.path}\n+${f.add} −${f.del}`)).child(f.name)))
    .when(m.files.length > shown.length, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`+${m.files.length - shown.length} more`)));
}

/** When a message was sent: "2:14 PM" today, "Yesterday 2:14 PM", else "Nov 24, 2:14 PM". */
function sentAt(secs) {
  const d = new Date(secs * 1000), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400000);
  const time = clock(d.getTime());
  if (days === 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ""}, ${time}`;
}

/** "8s", "42s", "3m 05s", "1h 02m". */
export function duration(secs) {
  const n = Math.round(secs);
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, "0")}s`;
  return `${Math.floor(n / 3600)}h ${String(Math.floor(n % 3600 / 60)).padStart(2, "0")}m`;
}

/** Markdown with each fenced code block in a titled box of its own, and each table drawn as a clean grid.
 * The Notes preview (mods/notes/main.js, noteMarkdown) draws the same blocks: change both together. */
function markdown(id, source, t, repo = "") {
  const lines = source.split("\n");
  const blocks = [];
  let buf = [];
  const flush = () => {
    const text = buf.join("\n").trim();
    buf = [];
    if (text) blocks.push(TextView.markdown(`${id}-t${blocks.length}${repo ? "-gh" : ""}`, repo ? linkGit(text, repo) : text).raw_html(false).selectable(true));
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const lang = line.slice(3).trim();
      const code = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      blocks.push(codeBox(`${id}-c${blocks.length}`, lang, code.join("\n"), t));
    } else if (isRule(line) && !(buf.length && buf[buf.length - 1].trim())) {
      // A thematic break as a hairline in the theme's border colour, not the
      // renderer's bright full-weight rule. "---" right under text stays a heading.
      flush();
      blocks.push(div().w_full().py(4).child(div().w_full().h(1).bg(t.border)));
    } else if (isTableStart(lines, i)) {
      flush();
      const rows = [lines[i], lines[i + 1]];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(lines[i]);
      i--;
      blocks.push(tableBox(`${id}-b${blocks.length}`, rows, t));
    } else {
      buf.push(line);
    }
  }
  flush();
  if (blocks.length === 1) return blocks[0];
  return v_flex().w_full().gap(12).children(blocks);
}

/**
 * Commit hashes and pull request numbers in a reply as links to GitHub: `6d4b4c0` (in backticks or bare, with digits and
 * letters both), #136, and owner/repo#12 for another repo. Code spans of anything else, links and URLs stay as they are.
 */
const SHA = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}$/;
export function linkGit(text, repo) {
  const gh = `https://github.com/${repo}`;
  return text.split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/[^\s)>]+>?)/).map((part, i) => {
    if (i % 2 === 1) {
      const code = part.match(/^`([0-9a-f]{7,40})`$/);
      return code && SHA.test(code[1]) ? `[${part}](${gh}/commit/${code[1]})` : part;
    }
    return part
      .replace(/(^|[\s(])([\w.-]+\/[\w.-]+)#(\d{1,6})\b/g, (_m, pre, other, n) => `${pre}[${other}#${n}](https://github.com/${other}/pull/${n})`)
      .replace(/(^|[\s(,])#(\d{1,6})\b(?![\w-])/g, (_m, pre, n) => `${pre}[#${n}](${gh}/pull/${n})`)
      .replace(/(^|[\s(,])([0-9a-f]{7,40})\b(?![\w/-])/g, (m, pre, sha) => (SHA.test(sha) ? `${pre}[${sha}](${gh}/commit/${sha})` : m));
  }).join("");
}

// "---", "***", "_ _ _": a markdown thematic break.
const isRule = (line) => /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);

// A table's cells on one line, without the outer pipes.
const tableCells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((s) => s.trim());
// "| --- | :-- |" under a header row.
const isTableSep = (line) => line.includes("-") && tableCells(line).every((c) => /^:?-+:?$/.test(c));
const isTableStart = (lines, i) => lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]);

/** A short signature of a cell's text: the cell's TextView is keyed by its id, so a changed cell needs a new id. */
function cellKey(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return `${text.length}-${h}`;
}

/**
 * A Markdown table as a grid of its own: a muted header row on the raised color, then one row per line with a hairline
 * between them, all in a rounded box. A column's share of the width follows its longest cell, and its alignment
 * markers (`:--`, `:-:`, `--:`) carry into its cells.
 */
function tableBox(id, lines, t) {
  const head = tableCells(lines[0]);
  const align = tableCells(lines[1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left"));
  const body = lines.slice(2).map(tableCells).filter((cells) => cells.some(Boolean));
  const cols = Math.max(head.length, ...body.map((cells) => cells.length));
  const weight = (c) => {
    let w = 3;
    for (const cells of [head, ...body]) w = Math.max(w, Math.min(40, String(cells[c] ?? "").length));
    return w;
  };
  const weights = Array.from({ length: cols }, (_, c) => weight(c));
  const cell = (text, key, c, header) => {
    const a = align[c] ?? "left";
    return div()
      .id(`${id}-${key}`)
      .flex_basis(0)
      .flex_grow(weights[c])
      .flex_shrink(1)
      .min_w(36)
      .px(10)
      .py(7)
      .when(a === "right", (el) => el.text_right())
      .when(a === "center", (el) => el.text_center())
      .child(
        TextView.markdown(`${id}-${key}-${cellKey(text)}`, text || " ").raw_html(false)
          .selectable(true)
          .text_size(header ? 11.5 : 12.5)
          .text_color(header ? t.muted : t.foreground),
      );
  };
  const row = (cells, r, last) =>
    h_flex()
      .id(`${id}-r${r}`)
      .w_full()
      .items_stretch()
      .when(r % 2 === 1, (el) => el.bg(t.background))
      .when(!last, (el) => el.border_b(1).border_color(t.border))
      .children(Array.from({ length: cols }, (_, c) => cell(cells[c] ?? "", `${r}-${c}`, c, false)));
  return v_flex()
    .id(id)
    .w_full()
    .rounded(10)
    .border_1()
    .border_color(t.border)
    .bg(t.surface)
    .overflow_hidden()
    // The header's top corners follow the box's radius: a raised band squared off at the top shows outside it.
    .child(h_flex().id(`${id}-head`).w_full().items_stretch().rounded_t(10).bg(t.raised).border_b(1).border_color(t.border).children(Array.from({ length: cols }, (_, c) => cell(head[c] ?? "", `h-${c}`, c, true))))
    .children(body.map((cells, r) => row(cells, r, r === body.length - 1)));
}

/** A git/GitHub action's colour and icon, by gitEvents' `type`. */
const GIT_LOOK = {
  branch:  { color: t => t.ansi6, glyph: "branch" },
  commit:  { color: t => t.ansi3, glyph: "git-commit" },
  push:    { color: t => t.ansi2, glyph: "cloud-upload" },
  pr:      { color: t => t.ansi4, glyph: "git-pull-request" },
  merged:  { color: t => t.ansi5, glyph: "git-merge" },
  tag:     { color: t => t.ansi3, glyph: "tag" },
  deleted: { color: t => t.ansi1, glyph: "x" },
  failed:  { color: t => t.ansi1, glyph: "x" },
  muted:   { color: t => t.muted, glyph: "check" },
};

/**
 * Git actions as a wrapping strip of chips, each tinted by kind: cyan branches, yellow commits, green pushes, blue pull
 * requests, magenta merges, red failures. Hovering one shows its full message, repo or link.
 */
function gitChips(t, id, events) {
  return h_flex().w_full().flex_wrap().gap(6).children(events.map((e, i) => {
    const look = GIT_LOOK[e.type] ?? GIT_LOOK.muted, col = look.color(t) || t.muted;
    return h_flex().id(`${id}-g${i}`).h(22).px(8).gap(5).items_center().min_w(0).max_w(520).rounded(6)
      .bg(alpha(col, 0.12)).border_1().border_color(alpha(col, 0.35))
      .when(Boolean(e.tip), el => el.tooltip(wrapTip(e.tip)))
      .child(icon(look.glyph, 12, col))
      .child(div().flex_none().text_size(12).font_semibold().text_color(col).child(e.verb))
      .when(Boolean(e.detail), el => el.child(div().min_w(0).truncate().font_family(mono()).text_size(11.5)
        .text_color(e.type === "muted" ? t.muted : t.foreground).child(e.detail)));
  }));
}

/** A group's title line, then its git actions as chips (shown open or closed); opened, its steps follow as rows of their own (stepRows). */
/** The images a group viewed whose thumbnails are made, each with its own path. */
function viewedImages(calls, machine) {
  const seen = new Set(), shown = [];
  for (const c of calls) {
    if (c.k !== "image" || !c.p || seen.has(c.p)) continue;
    seen.add(c.p);
    const th = thumbFor(c.p, machine);
    if (th?.state === "ready") shown.push({ ...th, path: c.p, name: c.d || c.p.split(/[\\/]/).pop() });
  }
  return shown;
}

// Small card at the image's own shape: 40 px tall, 28–96 wide.
const THUMB_H = 40, THUMB_GAP = 6, THUMBS_LEFT = 22, THUMBS_PB = 4;
const thumbW = s => Math.round(Math.max(28, Math.min(96, THUMB_H * (s.w && s.h ? s.w / s.h : 1.5))));

/**
 * The viewed image under a press in a tools row, or null: `x` from the column's left, `fromBottom` up from the row's
 * bottom, `col` the column's width. Mirrors viewedThumbs and toolsRow, since rows can't hold click handlers.
 */
export function thumbAt(m, machine, x, fromBottom, col) {
  if (m?.kind !== "tools" || m.calls.flatMap(gitEvents).length) return null;
  const shown = viewedImages(m.calls, machine).slice(0, 8);
  const lines = [[]];
  let used = 0;
  for (const s of shown) {
    const w = thumbW(s);
    if (lines.at(-1).length && used + THUMB_GAP + w > col - THUMBS_LEFT) { lines.push([]); used = 0; }
    const at = lines.at(-1).length ? used + THUMB_GAP : 0;
    lines.at(-1).push({ s, at, w }); used = at + w;
  }
  const height = lines.length * THUMB_H + (lines.length - 1) * THUMB_GAP;
  const y = height - (fromBottom - THUMBS_PB), line = Math.floor(y / (THUMB_H + THUMB_GAP));
  if (!shown.length || y < 0 || y - line * (THUMB_H + THUMB_GAP) > THUMB_H || line >= lines.length) return null;
  const hit = lines[line].find(p => x - THUMBS_LEFT >= p.at && x - THUMBS_LEFT <= p.at + p.w);
  return hit ? { file: hit.s.path, name: hit.s.path.split(/[\\/]/).pop() } : null;
}

/** The images a group viewed, as thumbnails (the ones made so far; at most eight, then "+N"). */
function viewedThumbs(t, id, calls, machine) {
  const shown = viewedImages(calls, machine);
  if (!shown.length) return null;
  const extra = shown.length - 8;
  return h_flex().w_full().flex_wrap().gap(THUMB_GAP)
    .children(shown.slice(0, 8).map((s, i) => {
      // Hovered, the image up to 480×360 in a card; clicked, the image viewer (main.js).
      const tw = thumbW(s);
      const scale = Math.min(1, 480 / (s.w || 480), 360 / (s.h || 320));
      const pw = Math.max(120, Math.round((s.w || 480) * scale)), ph = Math.max(80, Math.round((s.h || 320) * scale));
      const thumb = div().id(`${id}-${i}`).w(tw).h(THUMB_H).flex_none().rounded(6).overflow_hidden()
        .border_1().border_color(t.border).bg(t.raised).cursor_pointer().child(image(s.rel).size_full());
      const big = v_flex().gap(6).p(6)
        .child(div().w(pw).h(ph).rounded(6).overflow_hidden().bg(t.raised).child(image(s.rel).size_full()))
        .child(div().max_w(pw).truncate().px(2).text_size(11.5).text_color(t.muted).child(s.name));
      return HoverCard.new(`${id}-hc-${i}`).open_delay(150).close_delay(100).anchor("top_left").trigger(thumb).content(big);
    }))
    .when(extra > 0, el => el.child(h_flex().px(8).h(40).flex_none().items_center().justify_center().rounded(6)
      .bg(t.raised).text_size(12).text_color(t.muted).child(`+${extra}`)));
}

function toolsRow(m, { t, open, machine }) {
  const kinds = [...new Set(m.calls.map(c => c.k).filter(k => k !== "think" && k !== "say"))];
  const glyph = !kinds.length ? "brain" : kinds.length === 1 ? (KINDS[kinds[0]] ?? KINDS.other).icon : "layers";
  const git = m.calls.flatMap(gitEvents);
  // items_start: a v_flex centres its children across its width, which would put the group's title in the middle.
  const thumbs = viewedThumbs(t, `thumb-${m.key}`, m.calls, machine);
  return v_flex().w_full().items_start().child(disclosure(t, glyph, summary(m.calls), Boolean(open[m.key])))
    .when(Boolean(thumbs), el => el.child(div().w_full().pl(THUMBS_LEFT).pb(THUMBS_PB).child(thumbs)))
    .when(git.length > 0, el => el.child(div().w_full().pl(22).pb(4).child(gitChips(t, `git-${m.key}`, git))));
}

const DIFF_CAP = 200; // lines of an edit a card draws before saying how many are left
const hex2 = n => (n < 16 ? "0" : "") + n.toString(16);
/** A theme color at `a` of its alpha (a color that has one already keeps it, scaled). */
const alpha = (color, a) => (typeof color === "string" && /^#[0-9a-fA-F]{6}/.test(color)
  ? color.slice(0, 7) + hex2(Math.round(Math.max(0, Math.min(1, a)) * 255))
  : color);

const splitLines = s => {
  const v = String(s ?? "").replace(/\r/g, "").replace(/\n$/, "");
  return v === "" ? [] : v.split("\n");
};

/**
 * An edit's text as a diff: each hunk's old lines removed and its new ones added, with their common head and tail (up to
 * three lines each) as context. `added` and `removed` count what changed, for the card's header.
 */
function editDiff(c) {
  const hunks = Array.isArray(c.diff) ? c.diff : typeof c.new === "string" ? [{ a: "", b: c.new }] : [];
  const lines = [];
  for (const h of hunks) {
    const a = splitLines(h?.a), b = splitLines(h?.b);
    if (a.join("\n") === b.join("\n")) continue;
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    for (const text of a.slice(Math.max(0, head - 3), head)) lines.push({ k: "ctx", text });
    for (const text of a.slice(head, a.length - tail)) lines.push({ k: "del", text });
    for (const text of b.slice(head, b.length - tail)) lines.push({ k: "add", text });
    for (const text of a.slice(a.length - tail, a.length - tail + Math.min(tail, 3))) lines.push({ k: "ctx", text });
  }
  return {
    lines,
    added: lines.reduce((n, l) => n + (l.k === "add" ? 1 : 0), 0),
    removed: lines.reduce((n, l) => n + (l.k === "del" ? 1 : 0), 0),
  };
}

/** An edit's diff: a ± column, additions and removals tinted, context dim, in the card's monospace body. */
function diffBody(t, key, diff) {
  const shown = diff.lines.slice(0, DIFF_CAP), hidden = diff.lines.length - shown.length;
  return v_flex().w_full().py(4).children(shown.map((l, i) => {
    const add = l.k === "add", del = l.k === "del";
    return h_flex().id(`${key}-d${i}`).w_full().min_h(18).font_family(mono()).text_size(12)
      .when(add || del, el => el.bg(alpha(add ? t.ansi2 : t.ansi1, 0.1)))
      .child(div().flex_none().w(20).pl(10).text_color(add ? t.ansi2 : del ? t.ansi1 : t.dim).child(add ? "+" : del ? "−" : " "))
      .child(div().flex_1().min_w(0).pr(10).text_color(del ? t.muted : t.foreground).child(l.text || " "));
  }))
    .when(hidden > 0, el => el.child(div().px(10).py(2).text_size(11).text_color(t.dim).child(`… ${hidden} more lines`)));
}

/**
 * One step of an opened group: a thought in markdown, or a tool call as a card of its own (its icon, what it did, and
 * what it changed: an edit's diff with +/− counts, a command's output, a read's text), as herdr-chat's tool cards.
 */
function stepRow(m, { t, open: opened, width }) {
  const i = m.key, c = m.call, open = Boolean(opened[i]), shown = stepText(c, open);
  // The chat's column, as main.js computes it: a card takes its width from here, so it can't be sized by its content
  // (a v_flex centres a child whose width is not set, and a diff card's header is narrow).
  const col = Math.min(COLUMN, Math.max(280, Math.floor((width ?? COLUMN)) - 50));
  const diff = c.k === "edit" ? editDiff(c) : null, hasDiff = Boolean(diff?.lines.length);
  const toggle = open || shown.more || hasDiff;
  const prose = c.k === "think" || c.k === "say";
  const body = prose
    ? (shown.text ? div().w_full().pb(4).child(TextView.markdown(`think-${i}`, shown.text).raw_html(false).selectable(true).text_size(13).text_color(c.k === "say" ? t.foreground : t.muted)) : null)
    : hasDiff ? (open ? diffBody(t, i, diff) : null)
    : shown.text ? v_flex().w_full().px(10).py(7).font_family(mono()).text_size(12).text_color(t.muted)
      .children(shown.text.split("\n").map((l, k) => div().id(`o-${i}-${k}`).w_full().min_h(18).child(l || " ")))
    : null;
  const head = h_flex().h(30).px(10).gap(8).items_center().min_w(0)
    .child(icon(c.k === "think" ? "brain" : c.k === "say" ? "message" : (KINDS[c.k] ?? KINDS.other).icon, 13, t.muted))
    .child(div().flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child(STEP[c.k] ?? c.k))
    .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_family(mono()).text_color(t.muted)
      .tooltip(wrapTip(c.p || c.d || "")).child(c.d || ""))
    .when(hasDiff, el => el.child(h_flex().flex_none().gap(6).font_family(mono()).text_size(11.5)
      .child(div().text_color(t.ansi2).child(`+${diff.added}`))
      .child(div().text_color(t.ansi1).child(`−${diff.removed}`))))
    .when(toggle, el => el.child(h_flex().flex_none().gap(4).items_center().text_size(12).text_color(t.dim)
      .child(open ? (hasDiff ? "Hide diff" : "Show less") : hasDiff ? "Show diff" : shown.hidden ? `${shown.hidden} more lines` : "Show all")
      .child(icon(open ? "chevron-down" : "chevron-right", 12, t.dim))));
  // A v_flex centres its children across its width (as an h_flex does down it): without items_stretch the card and its
  // body shrink to their content, wrapping every diff line.
  const git = gitEvents(c);
  const box = prose ? v_flex().w_full().items_stretch().child(head).when(Boolean(body), el => el.child(body))
    : v_flex().w(col - 22).items_stretch().rounded(8).border_1().border_color(t.border).bg(t.surface).overflow_hidden().child(head)
      .when(git.length > 0, el => el.child(div().w_full().px(10).pb(8).child(gitChips(t, `git-${i}`, git))))
      .when(Boolean(body), el => el.child(div().w_full().border_t_1().border_color(t.border).child(body)));
  return v_flex().w(col).items_stretch().ml(6).pl(16).border_l(1).border_color(t.border).pb(m.last ? 6 : 4).child(box);
}

/** The chat's column in design px for the view's `width` (as main.js's `inner`: its border, 24 px each side, the navigator's lane). */
export function columnWidth(width, gutter = 0) { return Math.min(COLUMN, Math.max(280, Math.floor(width ?? COLUMN) - 50 - gutter)); }

/** A web chip's text: a page's site (and the start of its path), or a search's query in quotes. */
function webLabel(c) {
  const url = webUrl(c);
  if (!url) return `\u201c${c.d}\u201d`;
  const m = url.match(/^https?:\/\/(?:www\.)?([^/?#]+)([^?#]*)/i);
  const path = (m?.[2] ?? "").replace(/\/+$/, "");
  return `${m?.[1] ?? url}${path.length > 24 ? path.slice(0, 23) + "\u2026" : path}`;
}
const WEB_X = 22, WEB_GAP = 6, WEB_MORE = 44;
const webChipW = c => Math.round(Math.max(76, Math.min(240, webLabel(c).length * 6.4 + 34)));

/**
 * Where a group's web chips sit across its row (x from the column's left edge): as many as fit on one line, then a
 * "+N" chip. The row draws from this and main.js finds the chip a click landed on from it.
 */
export function webLayout(calls, col) {
  const out = [];
  let x = WEB_X;
  for (let i = 0; i < calls.length; i++) {
    const w = webChipW(calls[i]), room = col - (i < calls.length - 1 ? WEB_MORE + WEB_GAP : 0);
    if (x + w > room && out.length) break;
    out.push({ call: calls[i], x, w: Math.min(w, col - x) });
    x += w + WEB_GAP;
  }
  return { chips: out, more: calls.length - out.length, moreX: x };
}

/** A group's pages and searches as chips: a page opens in the browser, a search (or "+N") opens the group's steps. */
function webRow(m, { t, width, gutter }) {
  const { chips, more, moreX } = webLayout(m.calls, columnWidth(width, gutter));
  return div().w_full().h(24).relative()
    .children(chips.map((p, i) => {
      const url = webUrl(p.call);
      return h_flex().id(`web-${m.key}-${i}`).absolute().top(0).left(p.x).w(p.w).h(22).px(7).gap(5).items_center().rounded(6)
        .cursor_pointer().bg(t.raised).border_1().border_color(t.border).hover(s => s.border_color(t.input ?? t.muted))
        .tooltip(wrapTip(url ? `${url}\nClick to open it` : `Searched the web for \u201c${p.call.d}\u201d\nClick to see the results`))
        .child(icon(url ? "globe" : "search", 11, t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(webLabel(p.call)));
    }))
    .when(more > 0, el => el.child(div().absolute().top(0).left(moreX).w(WEB_MORE).h(22).flex().items_center().justify_center()
      .rounded(6).bg(t.raised).text_size(11.5).text_color(t.dim).child(`+${more}`)));
}

/** The web chip at `x` (design px from the column's left edge) of a web row, or "more" for its "+N", or null. */
export function webChipAt(m, x, col) {
  const { chips, more, moreX } = webLayout(m.calls, col);
  const hit = chips.find(p => x >= p.x && x <= p.x + p.w);
  if (hit) return hit.call;
  return more > 0 && x >= moreX && x <= moreX + WEB_MORE ? "more" : null;
}

/** An image in the person's message: its preview in sent/, else a chip with its name (a document is always the chip). */
function sentImage(t, id, path, sent, machine) {
  const name = path.split(/[\\/]/).pop(), preview = previewFile(sent, path, machine);
  if (preview) return div().id(id).size(120).flex_none().cursor_pointer().rounded(12).overflow_hidden().border_1().border_color(t.border).bg(t.raised)
    .tooltip(wrapTip(name)).child(image(`${SENT_DIR}/${preview}`).size_full());
  return h_flex().id(id).h(32).px(10).gap(6).flex_none().items_center().rounded(8).bg(t.raised).text_size(12.5).text_color(t.muted)
    .child(icon(/\.(png|jpe?g|gif|webp)$/i.test(path) ? "image" : "file-text", 14, t.muted)).child(name || "Pasted image");
}



/** A sent message with folded pastes: its own words as Markdown, each paste a chip (and its text, once unfolded). */
function pastedBody(t, m, parts, unfolded) {
  const SHOWN = 80;
  return v_flex().gap(8).children(parts.map((p, i) => {
    if (p.text != null) {
      const text = p.text.trim();
      return text ? markdown(`body-${m.key}-${i}`, text, t) : null;
    }
    const lines = p.paste.split("\n"), more = lines.length - SHOWN;
    const chip = h_flex().h(28).px(10).gap(7).items_center().rounded(8).border_1().border_color(t.border).bg(t.surface)
      .child(icon("file-text", 13, t.accent))
      .child(div().flex_none().text_size(12.5).text_color(t.foreground).child("Pasted text"))
      .child(div().flex_none().font_family(mono()).text_size(11).text_color(t.dim).child(`${p.lines} line${p.lines === 1 ? "" : "s"}`))
      .child(icon(unfolded ? "chevron-down" : "chevron-right", 11, t.dim));
    if (!unfolded) return h_flex().child(chip);
    const fence = "~~~~~";
    return v_flex().gap(6).child(h_flex().child(chip))
      .child(markdown(`paste-${m.key}-${i}`, `${fence}\n${lines.slice(0, SHOWN).join("\n")}\n${fence}`, t))
      .when(more > 0, el => el.child(div().text_size(11.5).text_color(t.dim).child(`… ${more} more line${more === 1 ? "" : "s"}`)));
  }).filter(Boolean));
}

/** A partly dictated message: its markdown with the dictated spans underlaid in the voice colour. */
function voiceBody(t, m, voice) {
  const source = m.text.replace(/\r\n?/g, "\n");
  return voice.spans.reduce((v, s) => v.highlight_range(s.start, s.end, voiceColor(t, 0.2)),
    TextView.markdown(`body-${m.key}-voice`, source).raw_html(false).selectable(true));
}

/** The line under a sent bubble that was dictated, wholly or in part. */
function voiceNote(t, whole) {
  return h_flex().w_full().justify_end().pr(6).gap(4).items_center().text_size(11).text_color(t.dim)
    .child(icon("mic", 11, voiceColor(t)))
    .child(whole ? "Dictated" : "Partly dictated");
}

/** A message: the person's in a bubble (its images above it), the agent's as plain markdown across the column. */
const kTokens = n => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/**
 * Where Claude Code compacted the conversation: a quiet divider ("Conversation compacted · 271k → 15k tokens · auto ·
 * took 1m 10s"). The messages above stay in the chat; the agent now works from the summary, which a click opens below
 * (main.js onItemClick: clicks can't be registered inside a list row).
 */
function compactRow(m, { t, open }) {
  const opened = Boolean(open?.[m.key]) && Boolean(m.summary);
  const bits = [
    m.pre && m.post ? `${kTokens(m.pre)} → ${kTokens(m.post)} tokens` : null,
    m.trigger === "auto" ? "auto" : m.trigger === "manual" ? "/compact" : null,
    m.ms ? `took ${duration(m.ms / 1000)}` : null,
  ].filter(Boolean);
  const rule = () => div().flex_1().h(1).bg(t.border);
  const pill = h_flex().id(`compact-${m.key}`).flex_none().max_w(560).h(26).px(12).gap(7).items_center().rounded(13)
    .border_1().border_color(t.border).bg(t.surface).hover(s => s.bg(t.hover))
    .tooltip(`Claude Code summarised the earlier conversation to free up context. The messages above stay here; the agent now works from the summary.${m.summary ? " Click to read it." : ""}`)
    .child(icon("circle-gauge", 13, t.muted))
    .child(div().flex_none().text_size(12).font_medium().text_color(t.muted).child("Conversation compacted"))
    .when(bits.length > 0, el => el.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(bits.join(" · "))))
    .when(Boolean(m.summary), el => el.child(icon(opened ? "chevron-down" : "chevron-right", 12, t.dim)));
  return v_flex().w_full().py(10).gap(8)
    .child(h_flex().w_full().gap(10).items_center().child(rule()).child(pill).child(rule()))
    .when(opened, el => el.child(v_flex().w_full().px(14).py(10).rounded(10).border_1().border_color(t.border).bg(t.surface)
      .text_size(12.5).text_color(t.muted)
      .child(div().pb(6).text_size(11).font_medium().text_color(t.dim).child("SUMMARY THE AGENT CONTINUES FROM"))
      .child(markdown(`compact-body-${m.key}`, m.summary, t))));
}

/** Where the chat moved to another provider: the messages above are the earlier agent's, kept in view. */
function switchRow(m, { t }) {
  const mark = (id, color) => id === "claude-code" ? icon("claude", 13, "#D97757") : id === "codex" ? icon("openai", 13, color) : null;
  const rule = () => div().flex_1().h(1).bg(t.border);
  const pill = h_flex().flex_none().h(26).px(10).gap(6).items_center()
    .tooltip(`This chat moved from ${m.from} to ${m.to}. ${m.to} has the conversation above as context.`)
    .when(Boolean(mark(m.fromId, t.dim)), el => el.child(mark(m.fromId, t.dim)))
    .child(div().text_size(12.5).text_color(t.dim).child(m.from))
    .child(div().text_size(12).text_color(t.dim).child("→"))
    .when(Boolean(mark(m.toId, t.foreground)), el => el.child(mark(m.toId, t.foreground)))
    .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(m.to));
  return h_flex().w_full().py(12).gap(10).items_center().child(rule()).child(pill).child(rule());
}

function messageRow(m, { t, width, sent, machine, sendQueued, repo, tags, routes, sentPastes, sentVoice, open }) {
  if (m.role === "user") {
    const room = Math.min(620, Math.round(Math.min(COLUMN, (width ?? COLUMN) - 48) * 0.85));
    // A routed brief (model/runs.js) shows as its tags over the task; the route itself is the agents card's.
    // Long pastes sent from the box are folded to a chip, as they were in the box; a click on the bubble unfolds them.
    const parts = m.text ? splitSent(m.text, sentPastes) : null;
    // Dictated in the box (model/voice.js): partly dictated text is underlaid where it was dictated, and the bubble says so.
    const voice = m.text ? voiceSpans(m.text, sentVoice) : null;
    const whole = voice && voice.share >= 0.9;
    const body = !m.text ? null : parts ? pastedBody(t, m, parts, Boolean(open?.[m.key]))
      : voice && !whole && !/^(```|~~~)/m.test(m.text) ? voiceBody(t, m, voice) : markdown(`body-${m.key}`, m.text, t);
    // With a route id, a strip under it says what the route telemetry saved: the lead, the subagents, the verdict.
    const strip = m.route?.id && m.phase !== "queued" ? routeStatus(t, m.route, routes?.get(m.route.id)) : null;
    const routed = m.route ? bubble(t, room, v_flex().child(routeTags(t, m.route, tags)).when(Boolean(body), el => el.child(body))) : null;
    const said = routed ? (strip ? v_flex().w_full().gap(4).child(routed).child(h_flex().w_full().justify_end().child(strip)) : routed)
      : body ? bubble(t, room, body) : null;
    const text = said && voice ? v_flex().w_full().gap(3).child(said).child(voiceNote(t, whole)) : said;
    // Queued in the agent, not yet delivered: dimmed, with a caption, until the log has it as a message. Where the
    // agent has a chord for it (Claude Code: ctrl+x ctrl+s), "Send now" presses it.
    if (m.phase === "queued") return v_flex().w_full().gap(2)
      .child(h_flex().w_full().justify_end().opacity(0.6).child(text))
      .child(h_flex().w_full().justify_end().gap(6).items_center().text_size(11).text_color(t.dim)
        .child(div().opacity(0.6).child("Queued · sends when the agent gets to it"))
        .when(Boolean(sendQueued), el => el.child(h_flex().id(`send-now-${m.key}`).gap(5).items_center().px(6).h(20).rounded(5)
          .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Send queued messages now (⌃X ⌃S)")
          .child("Send now").child(div().text_color(t.dim).child("⌃X ⌃S")))));
    // Just sent and not logged yet: the attachments' own previews, the same size as the sent ones that replace them.
    const local = !m.images?.length && m.localImages?.length ? m.localImages : null;
    if (!m.images?.length && !local) return text;
    return v_flex().w_full().gap(8)
      .child(h_flex().w_full().justify_end().flex_wrap().gap(8).children(local
        ? local.map((rel, i) => div().id(`img-${m.key}-${i}`).size(120).flex_none().cursor_pointer().rounded(12).overflow_hidden().border_1().border_color(t.border).bg(t.raised).child(image(rel).size_full()))
        : m.images.map((p, i) => sentImage(t, `img-${m.key}-${i}`, p, sent, machine))))
      .when(Boolean(text), el => el.child(text));
  }
  const failed = errorPhase(m.phase);
  if (failed) return errorRow(m, failed, t);
  if (m.receipt) return receiptView(t, m.receipt, { key: m.key, text: m.text, tags, status: routes?.get(m.receipt.id) ?? null, width, md: (id, text) => markdown(id, text, t, repo) });
  const body = div().w_full().text_size(15).text_color(t.foreground).child(markdown(`body-${m.key}`, m.text, t, repo));
  // Read off the screen while a question waits (Claude Code logs the reply once it's answered): said under it.
  if (m.phase === "screen") return v_flex().w_full().gap(6)
    .when(Boolean(m.partial), el => el.child(div().text_size(11.5).text_color(t.dim).child("… the start is above the terminal's screen")))
    .child(body)
    .child(div().text_size(11.5).text_color(t.dim).child("From the terminal · the full reply arrives once you answer"));
  return body;
}

/**
 * An API error Claude Code gave up on (model/api-error.js): a tinted card with what failed, its words, and what to do,
 * rather than the agent's prose. Claude Code already retried; sending again (or "continue") tries once more.
 */
function errorRow(m, e, t) {
  const d = describeError({ ...e, text: m.text });
  const tint = a => (/^#[0-9a-f]{6}/i.test(t.blocked) ? t.blocked.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0") : t.blocked);
  return v_flex().w_full().max_w(COLUMN).gap(4).px(12).py(10).rounded(8).border_1().border_color(tint(0.4)).bg(tint(0.08))
    .child(h_flex().gap(8).items_center()
      .child(icon("x", 13, t.blocked))
      .child(div().text_size(13.5).font_medium().text_color(t.blocked).child(d.title))
      .child(div().flex_1())
      .child(div().flex_none().font_family(mono()).text_size(11).text_color(t.dim).child(e.kind === "unknown" ? "API error" : e.kind.replace(/_/g, " "))))
    .when(Boolean(d.detail), el => el.child(div().w_full().whitespace_normal().text_size(13).text_color(t.muted).child(d.detail)))
    .child(div().text_size(11.5).text_color(t.dim).child(d.retry ? "Claude Code stopped retrying. Send again or say “continue” to retry."
      : "Fix this before sending again."));
}

/**
 * A ```mermaid block from a reply, as its own row: the picture alone, in the reply's column; a click opens it larger
 * (openDiagram).
 */
function diagramRow(m, { t, width }) {
  const d = diagramFor(m.text, t);
  if (d.state === "queued") return div().w_full().h(24).flex().items_center().text_size(12.5).text_color(t.dim).child("Drawing diagram…");
  if (d.state === "failed") return v_flex().w_full().gap(6)
    .child(markdown(`diagram-src-${m.key}`, "```mermaid\n" + m.text + "\n```", t))
    .child(div().text_size(12).text_color(t.dim).child(`Couldn't draw this diagram: ${d.error}`));
  const room = Math.min(COLUMN, Math.max(280, Math.floor(width) - 50));
  const w = Math.min(d.width, room), h = Math.round(d.height * w / d.width);
  return div().id(`diagram-${m.key}`).w_full().cursor_pointer().tooltip(wrapTip("Click to open it larger")).child(image(d.rel).w(w).h(h));
}

export const TOOL_BUTTON = 30, TOOL_GAP = 6;


function diagramToolsRow(m, { t, copied }) {
  const button = (which, glyph, tip) => toolButton(t, `dt-${which}-${m.key}`, glyph, copied === `${m.key}:${which}`, copied === `${m.key}:${which}:busy`, tip);
  return h_flex().w_full().h(32).gap(TOOL_GAP).items_center().justify_start()
    .child(button("image", "image", "Copy the diagram as a picture"))
    .child(button("code", "copy", "Copy the diagram's mermaid code"));
}

/**
 * One conversation row, drawn from the row alone and `ctx` ({ t, open, width, sent, machine }), with the gap that
 * starts a turn.
 */
export function row(m, ctx) {
  const body = m.kind === "tools" ? toolsRow(m, ctx)
    : m.kind === "agents-part" ? m.draw()
    : m.kind === "step" ? stepRow(m, ctx)
    : m.kind === "note" ? div().w_full().text_size(12.5).text_color(ctx.t.dim).child(m.text)
    : m.kind === "diagram" ? diagramRow(m, ctx)
    : m.kind === "diagram-tools" ? diagramToolsRow(m, ctx)
    : m.kind === "code" ? codeRow(m, ctx)
    : m.kind === "copy" ? copyRow(m, ctx)
    : m.kind === "files" ? filesRow(m, ctx)
    : m.kind === "web" ? webRow(m, ctx)
    : m.kind === "compact" ? compactRow(m, ctx)
    : m.kind === "switch" ? switchRow(m, ctx)
    : messageRow(m, ctx);
  return body;
}
