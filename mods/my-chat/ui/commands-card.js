// The commands card: a turn's slow and background shell commands (tests, builds, watchers) pulled out of its "Ran …"
// group, each with its state, how long it has run, how it ended and, opened, the command and its last output lines.
// Drawn as agents-part rows (ui/agents-card.js) so main.js's part clicks, row gaps and frame work the same, and its
// `head`/`agent` facts put it in the pinned timeline beside the subagents.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { ICONS } from "../common.js";
import { icon, mono } from "./primitives.js";
import { commandLabel, commandShort } from "../model/commands.js";

const OUT_LINES = 12;
const dur = s => (s == null || !Number.isFinite(s) ? "" : s < 60 ? `${Math.max(1, Math.round(s))}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);
const tint = (c, a) => (typeof c === "string" && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0") : c);

/**
 * The rows with each tools group's notable commands (CommandRuns.notable) moved into a commands card right after it (after
 * its web chips); a group left with nothing goes.
 */
export function withCommandCards(rows, runs, working) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i];
    if (m.kind !== "tools") { out.push(m); continue; }
    const picked = m.calls.filter(c => c.k === "shell" && c.id && runs.get(c.id) && runs.notable(runs.get(c.id), working));
    if (!picked.length) { out.push(m); continue; }
    const rest = m.calls.filter(c => !picked.includes(c));
    if (rest.length) out.push({ ...m, calls: rest });
    if (rows[i + 1]?.kind === "web") out.push(rows[++i]);
    out.push({ kind: "commands", calls: picked });
  }
  return out;
}

/** The ids of the commands that go in cards now: what decides whether the rows must be worked out again. */
export function notableKey(runs, working) {
  let key = "";
  for (const [id, c] of runs.byTool) if (runs.notable(c, working)) key += id.slice(-6);
  return key;
}

function stateIcon(t, state) {
  if (state === "running") return svg(`${ICONS}/spinner.svg`).size(13).mx(0.5).flex_none().text_color(t.working).opacity(0.75).spin(1400);
  if (state === "done") return icon("circle-check", 14, t.ansi2 ?? t.accent);
  if (state === "stopped") return div().size(14).flex_none().flex().items_center().justify_center().child(icon("stop-filled", 13, t.muted));
  return icon("x", 13, t.blocked);
}

function chip(t, text, color) {
  return div().h(17).px(5).flex_none().flex().items_center().rounded(4).border_1().border_color(tint(color, 0.45))
    .font_family(mono()).text_size(10).text_color(color).child(text);
}

/** One command's line: state, name, background/watch chip, time and exit code. */
function itemRow(t, c, s, expanded) {
  const end = s.state === "failed" && s.exit != null ? `exit ${s.exit}` : s.state === "stopped" ? "stopped" : s.state === "done" && s.exit != null && (c.bg || c.mon) ? `exit ${s.exit}` : "";
  return h_flex().w_full().h(30).gap(9).items_center()
    .child(stateIcon(t, s.state))
    .child(div().min_w(0).truncate().text_size(13).text_color(s.live ? t.foreground : t.muted).child(commandLabel(c)))
    .when(c.bg, el => el.child(chip(t, "background", t.muted)))
    .when(c.mon, el => el.child(chip(t, "watch", t.muted)))
    .child(div().flex_1())
    .when(Boolean(end), el => el.child(div().flex_none().font_family(mono()).text_size(11).text_color(s.state === "failed" ? t.blocked : t.dim).child(end)))
    .child(div().flex_none().font_family(mono()).text_size(11.5).text_color(s.live ? t.working : t.dim).child(dur(s.secs)))
    .child(icon(expanded ? "chevron-down" : "chevron-right", 12, t.dim));
}

/** A command opened up: the command itself and its last output lines (live for a background one). */
function itemDetail(t, c, s, runs, call) {
  const tail = runs.tail(c) || (!c.bg && !c.mon ? String(call.o ?? "").trim() : "");
  const lines = tail.split("\n").slice(-OUT_LINES);
  const waiting = s.live && !c.bg ? "Claude Code shows a foreground command's output when it finishes." : s.live && !tail ? "No output yet." : "";
  return v_flex().w_full().gap(6).pl(22).pb(8)
    .child(div().w_full().px(8).py(5).rounded(6).bg(t.raised).font_family(mono()).text_size(11).text_color(t.muted)
      .child(`$ ${String(c.cmd ?? "").split("\n").slice(0, 4).join("\n")}`))
    .when(Boolean(tail), el => el.child(v_flex().w_full().px(8).py(5).rounded(6).border_1().border_color(t.border).font_family(mono()).text_size(11)
      .children(lines.map(l => div().w_full().truncate().text_color(/error|fail|✗|×/i.test(l) ? t.blocked : t.muted).child(l || " ")))))
    .when(Boolean(waiting), el => el.child(div().text_size(11.5).text_color(t.dim).child(waiting)));
}

/** The card as agents-part rows: its head, then a line per command and, opened, its detail. */
export function commandsParts(m, { t, open, working, runs, expanded }) {
  const items = m.calls.map(call => ({ call, c: runs.get(call.id) })).filter(x => x.c).map(x => ({ ...x, s: runs.state(x.c, working) }));
  const collapsed = Boolean(open[m.key]);
  const runningN = items.filter(x => x.s.live).length, failedN = items.filter(x => x.s.state === "failed").length;
  const bgN = items.filter(x => x.c.bg || x.c.mon).length;
  const starts = items.map(x => x.c.at).filter(Boolean), ends = items.map(x => (x.c.at ?? 0) + (x.s.secs ?? 0)).filter(Boolean);
  const span = starts.length ? dur(Math.max(...ends) - Math.min(...starts)) : "";
  const title = `${items.length} command${items.length === 1 ? "" : "s"}`;
  const sub = [bgN && `${bgN} in the background`, failedN && `${failedN} failed`].filter(Boolean).join(" · ");
  // What the timeline (components/agent-index.js) shows of it: a node, and a pill per command. Folded, the pills hang
  // off the head row, the only one left to scroll to.
  const facts = items.map(x => ({ id: x.call.id, role: x.c.bg || x.c.mon ? "bg" : "cmd", badge: commandShort(x.c), state: x.s.state,
    label: `${commandLabel(x.c)}${x.c.bg ? " (background)" : x.c.mon ? " (watch)" : ""}\n$ ${String(x.c.cmd ?? "").split("\n")[0].slice(0, 120)}`, secs: x.s.secs }));
  const head = { label: title, kind: "commands", start: starts.length ? Math.min(...starts) : null, tags: [] };
  const parts = [{ id: "head", head, agents: collapsed ? facts : null, click: () => ({ toggleCard: true }), el: () => h_flex().w_full().h(34).gap(8).items_center()
    .child(icon("terminal", 14, runningN ? t.working : t.muted))
    .child(div().flex_none().text_size(13.5).font_medium().text_color(t.foreground).child(title))
    .child(div().min_w(0).truncate().text_size(12).text_color(failedN ? t.blocked : t.muted).child(sub))
    .child(div().flex_1())
    .child(div().flex_none().font_family(mono()).text_size(11.5).text_color(runningN ? t.working : t.dim).child(runningN ? `${runningN} running` : `done · ${span}`))
    .child(icon(collapsed ? "chevron-right" : "chevron-down", 13, t.dim)) }];
  if (!collapsed) for (const x of items) {
    const key = `cmd:${x.call.id}`, opened = expanded.has(key);
    parts.push({ id: `c-${x.call.id}`, agent: facts[items.indexOf(x)], click: () => ({ toggleItem: key }), el: () => itemRow(t, x.c, x.s, opened) });
    if (opened) {
      // Its height follows its output's line count, so that (not every read) is what makes the list measure it again.
      const tail = runs.tail(x.c) || (!x.c.bg && !x.c.mon ? String(x.call.o ?? "").trim() : "");
      const sig = `${tail ? Math.min(OUT_LINES, tail.split("\n").length) : 0}:${x.s.live ? 1 : 0}`;
      parts.push({ id: `c-${x.call.id}-d`, sig, click: () => ({ toggleItem: key }), el: () => itemDetail(t, x.c, x.s, runs, x.call) });
    }
  }
  const edge = runningN ? tint(t.working, 0.45) : t.border;
  return parts.map((p, i) => {
    const first = i === 0, last = i === parts.length - 1;
    return {
      kind: "agents-part", key: `${m.key}~${p.id}`, card: m, first, last, turnGap: first && m.turnGap, click: p.click, head: p.head, agent: p.agent, agents: p.agents, sig: `${p.sig ?? ""}:${collapsed ? "c" : ""}`,
      draw: () => div().w_full().px(14).border_l_1().border_r_1().border_color(edge).cursor_pointer()
        .when(first, el => el.pt(2).border_t_1().rounded_t(12))
        .when(last, el => el.pb(2).border_b_1().rounded_b(12))
        .child(p.el()),
    };
  });
}
