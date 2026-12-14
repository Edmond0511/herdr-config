import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { ICONS } from "../common.js";
import { icon, mono } from "./primitives.js";
import { modelName, tagColor } from "../model/route.js";
import { roleOf, routedType } from "../model/runs.js";
import { describeError, errorLine } from "../model/api-error.js";

const REPORT_CAP = 4000;

const tok = n => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n || 0)));
const dur = s => (s == null || !Number.isFinite(s) ? "" : s < 60 ? `${Math.max(1, Math.round(s))}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);
const tint = (c, a) => (typeof c === "string" && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0") : c);
const firstLine = s => String(s ?? "").split("\n").map(l => l.replace(/[*`#>]/g, "").trim()).find(Boolean) ?? "";
const launched = o => /async agent launched/i.test(o ?? "");

/**
 * A subagent's report or words as Markdown (headings, lists, code spans), capped at REPORT_CAP. Not selectable: a click
 * anywhere on the card's part opens or closes it (Copy report copies the text).
 */
function markdown(id, text, size, color) {
  const capped = text.length > REPORT_CAP ? `${text.slice(0, REPORT_CAP)}…` : text;
  return TextView.markdown(id, capped).raw_html(false).text_size(size).text_color(color);
}

// A subagent's states: waiting (not started), running, stopping (asked to stop), and once it has ended: done (back with a
// report), stopped (someone stopped it first) or failed (refused or errored).
const ENDED = new Set(["done", "stopped", "failed"]);
const ended = it => ENDED.has(it.state);
const STEPS_SHOWN = 12;

/**
 * One subagent as the card shows it: its state, what it's called, its model and whether Agent Router ran it, what it's
 * doing or what it cost, and its report (its hand-back, else its last words, else a sync call's result).
 */
function itemOf(call, runs, reports, stops, working) {
  const info = runs.forCall(call);
  const type = info?.type || call.t || "";
  const report = (info && reports[info.id]) || info?.text || (call.o && !launched(call.o) ? call.o : "") || "";
  const note = info ? runs.note(info.id) : null;
  let state;
  // An API error it ended on (Claude Code gave up on a request) fails it, though Claude Code marks it finished.
  const error = info?.error && !reports[info.id] ? info.error : null;
  if (info) {
    if (error) state = "failed";
    else if (info.finished || reports[info.id] || note === "completed") state = "done";
    else if (info.stopped || note === "killed") state = "stopped";
    else if (note === "failed") state = "failed";
    else if (stops[info.id] || runs.stopping.has(info.id)) state = "stopping";
    else state = "running";
  }
  else if (/<tool_use_error>|^\s*Error:/i.test(call.o ?? "")) state = "failed";
  else if (call.o && !launched(call.o)) state = "done";
  else state = call.o || working ? "running" : "waiting";
  const live = state === "running" || state === "stopping";
  const secs = info?.start ? (live ? Date.now() / 1000 : info.end) - info.start : null;
  const tools = info ? `${info.tools} tool${info.tools === 1 ? "" : "s"}` : "";
  const stat = !info ? (state === "failed" ? "refused" : state === "running" ? "starting" : "")
    : state === "done" ? `${tok(info.in + info.read + info.write)} in · ${tok(info.out)} out · ${dur(secs)}`
      : state === "stopped" ? `stopped · ${tools} · ${dur(secs)}`
        : state === "stopping" ? "stopping…"
          : state === "failed" ? (error ? `${describeError(error).title} · ${tools}` : `failed · ${tools}`) : tools;
  // Routed only if it ran as an Agent Router role: a refused agent-router:* call never ran at all.
  // Only a background subagent can be stopped: the lead is blocked on a foreground one until it returns.
  const stoppable = Boolean(info) && state === "running" && launched(call.o);
  return { call, info, type, role: roleOf(type), state, stoppable, routed: Boolean(info) && routedType(info.type), report, error, stat, secs, label: call.d || info?.desc || type };
}

function stateIcon(t, state) {
  if (state === "running") return svg(`${ICONS}/spinner.svg`).size(13).mx(0.5).flex_none().text_color(t.working).opacity(0.75).spin(1400);
  if (state === "stopping") return svg(`${ICONS}/spinner.svg`).size(14).flex_none().text_color(t.muted).spin(900);
  if (state === "done") return icon("circle-check", 14, t.ansi2 ?? t.accent);
  if (state === "stopped") return div().size(14).flex_none().flex().items_center().justify_center().child(icon("stop-filled", 13, t.muted));
  if (state === "failed") return icon("x", 13, t.blocked);
  return div().size(13).flex_none().rounded(7).border_1().border_dashed().border_color(t.input);
}

function modelChip(t, it, id) {
  return div().id(id).h(18).px(6).flex_none().flex().items_center().rounded(5).border_1()
    .border_color(it.routed ? tint(t.accent, 0.5) : t.border).font_family(mono()).text_size(10.5)
    .text_color(it.routed ? t.accent : t.muted)
    .tooltip(it.routed ? `Agent Router ran it as ${it.type} on ${it.info.model}` : `Claude Code ran it itself (${it.type}) on ${it.info.model}`)
    .child(modelName(it.info.model));
}

/**
 * A small text button in a subagent's row or detail. It draws only: a virtual list row can't hold handlers, so the
 * card's part (below) says where its buttons are and main.js hit-tests the click's x against that.
 */
function smallButton(t, id, label, iconName, color, tip, w) {
  return h_flex().id(id).w(w).h(20).px(6).gap(4).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
    .text_size(11).text_color(color).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip)
    .when(Boolean(iconName), el => el.child(icon(iconName, 11, color)))
    .when(Boolean(label), el => el.child(label));
}

const ago = s => (s == null ? "" : `+${dur(Math.max(0, s))}`);

// Where a part's buttons sit, in design px: the card's border and side padding, a stage's indent, a detail's indent and
// padding. Button widths are fixed so a click's x says which one it was.
const CARD_PAD = 15, STAGE_INDENT = 26, DETAIL_INDENT = 22 + 10, STOP_W = 58, COPY_W = 92, LINE_STOP_W = 24, BUTTON_GAP = 6;

/** A subagent opened up: what it was asked, its steps, and what it's saying or reported (its buttons are a part below). */
function itemDetail(t, it, id) {
  const info = it.info, live = it.state === "running" || it.state === "stopping";
  const section = (title, extra) => h_flex().w_full().gap(6).items_center()
    .child(div().flex_none().text_size(10.5).font_medium().text_color(t.dim).child(title.toUpperCase()))
    .when(Boolean(extra), el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(extra)));
  const steps = info?.steps ?? [], shown = steps.slice(-STEPS_SHOWN), earlier = (info?.tools ?? steps.length) - shown.length;
  const stepRow = (s, i) => {
    const last = i === shown.length - 1, pending = !s.done && live && last;
    const mark = pending ? svg(`${ICONS}/spinner.svg`).size(10).flex_none().text_color(t.working).spin(900)
      : s.err ? icon("x", 10, t.blocked) : s.done ? icon("check", 10, t.dim) : div().size(10).flex_none();
    return h_flex().w_full().h(18).gap(8).items_center().font_family(mono()).text_size(11)
      .child(mark)
      .child(div().w(56).flex_none().truncate().text_color(s.err ? t.blocked : t.muted).child(String(s.n ?? "")))
      .child(div().flex_1().min_w(0).truncate().text_color(pending ? t.foreground : t.muted).child(String(s.a ?? "")))
      .child(div().flex_none().text_color(t.dim).child(info?.start && s.at ? ago(s.at - info.start) : ""));
  };
  const words = detailWords(it);
  const wordsTitle = it.state === "done" ? "Report" : live ? "Latest" : "Last words";
  return v_flex().w_full().p(10).pb(4).gap(8).rounded_t(8).bg(t.surface)
    .when(Boolean(info?.prompt), el => el.child(v_flex().w_full().gap(3).child(section("Asked"))
      .child(div().w_full().max_h(84).overflow_hidden().whitespace_normal().text_size(12).text_color(t.muted)
        .child(info.prompt.length > 600 ? `${info.prompt.slice(0, 600)}…` : info.prompt))))
    .child(v_flex().w_full().gap(1).child(section("Steps", info ? `${info.tools}` : ""))
      .when(earlier > 0, el => el.child(div().pl(18).text_size(11).text_color(t.dim).child(`${earlier} earlier`)))
      .children(shown.map(stepRow))
      .when(!shown.length, el => el.child(div().text_size(11.5).text_color(t.dim).child(info ? "No tool calls yet" : "Not started yet"))))
    .when(Boolean(it.error), el => el.child(errorBox(t, it.error)))
    .when(it.state === "stopped", el => el.child(h_flex().w_full().gap(6).items_center().text_size(12).text_color(t.muted)
      .child(icon("stop-filled", 11, t.muted)).child("Stopped before it reported back")))
    .when(Boolean(words), el => el.child(v_flex().w_full().gap(3).child(section(wordsTitle))
      .child(div().w_full().child(markdown(`${id}-words`, words, 12.5, it.state === "done" ? t.foreground : t.muted)))));
}

const detailWords = it => (it.state === "done" ? it.report : it.info?.text || (it.error ? errorLine(it.error) : "")) || "";

/** The API error a subagent ended on: what failed, Claude Code's words, and whether trying again may help. */
function errorBox(t, error) {
  const d = describeError(error);
  return v_flex().w_full().gap(3).px(10).py(8).rounded(6).border_1().border_color(tint(t.blocked, 0.35)).bg(tint(t.blocked, 0.08))
    .child(h_flex().gap(6).items_center().child(icon("x", 11, t.blocked))
      .child(div().text_size(12).font_medium().text_color(t.blocked).child(d.title)))
    .when(Boolean(d.detail), el => el.child(div().w_full().whitespace_normal().text_size(12).text_color(t.muted).child(d.detail)))
    .child(div().text_size(11).text_color(t.dim).child(d.retry ? "Claude Code stopped retrying. Usually temporary: ask the lead to run it again."
      : "Trying again won't help until this is fixed."));
}

/** The detail's foot: its numbers, then Stop (while it runs) and Copy, at fixed spots from the detail's left. */
function detailActions(t, it, id, act) {
  const info = it.info, words = detailWords(it);
  const facts = info ? [modelName(info.model), `${tok(info.in + info.read + info.write)} in · ${tok(info.out)} out`, dur(it.secs), info.id].filter(Boolean).join(" · ") : "";
  const canStop = it.stoppable && Boolean(act?.stop), canCopy = Boolean(words) && Boolean(act?.copy);
  return h_flex().w_full().px(10).pt(4).pb(10).gap(BUTTON_GAP).items_center().rounded_b(8).bg(t.surface)
    .when(canStop, el => el.child(smallButton(t, `${id}-dstop`, "Stop", "stop-filled", t.blocked, "Ask the lead to stop this subagent (TaskStop)", STOP_W)))
    .when(canCopy, el => el.child(smallButton(t, `${id}-copy`, it.state === "done" ? "Copy report" : "Copy", "copy", t.muted, "Copy to the clipboard", COPY_W)))
    .child(div().flex_1().min_w(0).truncate().font_family(mono()).text_size(10.5).text_color(t.dim).child(facts));
}

/** One subagent's line (its spinner says it's working), and under it its report when back. */
function itemRow(t, it, key, i, opened, badge, expanded, act, flashing) {
  const id = `${key}-a${i}`;
  return v_flex().w_full().gap(4).py(3)
    .child(h_flex().id(`${id}-line`).relative().w_full().h(24).gap(8).px(4).ml(-4).items_center().rounded(6).cursor_pointer()
      .hover(s => s.bg(t.hover))
      // Jumped to from the pinned index: an accent wash pulsing twice (agent-index.js clears it after 1.2 s).
      .when(Boolean(flashing), el => el.child(div().absolute().top(0).bottom(0).left(0).right(0).rounded(6).bg(t.accent)
        .loop("opacity", { from: 0, to: 0.22, period: 600 })))
      .tooltip(expanded ? "Hide details" : "Show what it's doing")
      .child(stateIcon(t, it.state))
      .child(div().h(18).px(6).flex_none().flex().items_center().rounded(5).bg(tint(t.accent, 0.12))
        .font_family(mono()).text_size(10.5).text_color(t.accent).child(String(badge ?? "")))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(it.state === "stopped" ? t.muted : t.foreground).child(String(it.label ?? "")))
      .when(Boolean(it.info?.model), el => el.child(modelChip(t, it, `${id}-model`)))
      .child(div().flex_none().text_size(11.5).text_color(t.muted).child(it.stat))
      .when(lineStop(it, act), el => el.child(smallButton(t, `${id}-stop`, "", "stop-filled", t.muted, "Stop this subagent", LINE_STOP_W)))
      .child(icon(expanded ? "chevron-down" : "chevron-right", 11, t.dim)))
    .when(!expanded && it.state === "stopped", el => el.child(div().w_full().pl(22).truncate().font_family(mono()).text_size(11).text_color(t.dim)
      .child(it.info?.last ? `stopped at ${it.info.last}` : "stopped before it started")))
    .when(!expanded && it.state === "failed", el => el.child(div().w_full().pl(22).truncate().text_size(12.5).text_color(t.blocked)
      .child(`→ ${it.error ? errorLine(it.error) : firstLine(String(it.call.o || it.info?.text || "failed").replace(/<\/?tool_use_error>/g, ""))}`)))
    .when(!expanded && it.state === "done" && Boolean(it.report), el => el.child(opened
      ? div().w_full().pl(22).child(markdown(`${id}-report`, it.report, 12.5, t.foreground))
      : div().w_full().pl(22).truncate().text_size(12.5).text_color(t.muted).child(`→ ${firstLine(it.report)}`)));
}

const lineStop = (it, act) => it.stoppable && Boolean(act?.stop);

/**
 * The routed turn's stages, each with the subagents it got: a subagent goes to the first stage with its role and room
 * left, then (a fallback type, say general-purpose for a reviewer) to the first stage still missing one.
 */
function assign(brief, items) {
  const groups = brief.stages.map(stage => ({ stage, items: [] }));
  const room = g => g.stage.roles.reduce((n, r) => n + (r.role === "scout" && g.stage.questions.length ? Math.max(r.n, g.stage.questions.length) : r.n), 0);
  const rest = [];
  for (const it of items) {
    const g = groups.find(g => g.stage.roles.some(r => r.role === it.role) && g.items.length < room(g)) ?? groups.find(g => g.stage.roles.some(r => r.role === it.role));
    (g ? g.items : rest).push(it);
  }
  const loose = [];
  for (const it of rest) {
    const g = groups.find(g => g.stage.roles.length && g.items.length < room(g));
    (g ? g.items : loose).push(it);
  }
  return { groups, loose };
}

/** A stage's state: its subagents', or for the lead's own stage, the turn's (running once the stages before are back). */
function stageState(groups, i, working) {
  const g = groups[i];
  if (g.items.length) return !g.items.every(ended) ? "running" : g.items.some(x => x.state === "done") ? "done" : g.items.some(x => x.state === "stopped") ? "stopped" : "failed";
  if (!working) return g.stage.roles.length ? "skipped" : "done";
  if (g.stage.roles.length) return "waiting";
  const before = groups.slice(0, i).every(x => x.items.every(ended) && (x.items.length || !x.stage.roles.length));
  return before ? "running" : "waiting";
}

/**
 * The agents card: a turn's subagents, live. A routed turn (its brief, model/runs.js) shows its stages with who runs
 * each and the subagents under them; others list their subagents. Once all are back, a receipt: what they spent per
 * model and whether Agent Router ran them.
 *
 * The card is drawn as a run of list rows ("agents-part"), not one: a virtual list's row can't register click handlers
 * (Herdr 0.1.18), only the list's `on_item_click(key)`, so each clickable piece (a subagent's line, its detail's
 * buttons) needs its own key. Each part draws its slice of the card's border; `click` says what a click on it does,
 * given its x across the card in design px and the card's width: { toggleCard } | { toggleItem } | { stop } | { copy }.
 */
export function agentsParts(m, { t, open, working, runs, tags, agentActions, flash }) {
  const items = m.calls.map(c => itemOf(c, runs, m.reports ?? {}, m.stops ?? {}, working));
  const opened = Boolean(open[m.key]), b = m.brief;
  const act = agentActions ?? null;
  const done = items.length > 0 && items.every(ended);
  const running = items.filter(i => i.state === "running" || i.state === "stopping").length;
  const stoppedN = items.filter(i => i.state === "stopped").length, backN = items.filter(i => i.state === "done").length;
  const erroredN = items.filter(i => i.state === "failed" && i.error).length;
  const tally = [backN && `${backN} back`, stoppedN && `${stoppedN} stopped`, erroredN && `${erroredN} failed`].filter(Boolean).join(" · ");
  const starts = items.map(i => i.info?.start).filter(Boolean), ends = items.map(i => i.info?.end).filter(Boolean);
  const span = starts.length && ends.length ? dur(Math.max(...ends) - Math.min(...starts)) : "";
  const routedN = items.filter(i => i.routed).length, failed = items.filter(i => i.state === "failed" && !i.info).length;  // refused: never ran
  const ran = items.length - failed;
  const router = failed === items.length ? "refused"
    : routedN === ran ? "through Agent Router" : routedN ? `${routedN} of ${ran} through Agent Router` : "not routed by Agent Router";
  const leadModel = b && !b.here ? /on (claude-[\w.-]+)/.exec(b.lead)?.[1] : null;
  const sub = b
    ? `${b.here ? "lead: this chat" : `lead: ${modelName(leadModel) || "new tab"}`} · ${items.length} subagent${items.length === 1 ? "" : "s"} · ${router}`
    : router;
  const parts = [];
  const toggleCard = { toggleCard: true };

  // What the pinned index (components/agent-index.js) shows of this card and its subagents.
  const head = { label: b ? "Route" : `${items.length} subagent${items.length === 1 ? "" : "s"}`, start: starts.length ? Math.min(...starts) : null,
    tags: b ? b.stages.filter(s => s.roles.length).map(s => ({ id: s.id, color: tagColor(t, tags?.[s.id]) })) : [] };
  parts.push({ id: "head", head, click: () => toggleCard, el: () => h_flex().w_full().h(34).gap(8).items_center()
    .child(icon(b ? "route" : "layers", 14, b ? t.accent : t.muted))
    .child(div().flex_none().text_size(13.5).font_medium().text_color(t.foreground).child(b ? "Route" : `${items.length} subagent${items.length === 1 ? "" : "s"}`))
    .child(div().min_w(0).truncate().text_size(12).text_color(routedN ? t.muted : t.working).child(sub))
    .child(div().flex_1())
    .child(div().flex_none().font_family(mono()).text_size(11.5).text_color(t.dim).child(done ? (stoppedN || erroredN ? tally : `done · ${span}`) : running ? `${running} running${stoppedN ? ` · ${stoppedN} stopped` : ""}` : ""))
    .child(icon(opened ? "chevron-down" : "chevron-right", 13, t.dim)) });

  // One subagent: its line, and while opened its detail and the detail's buttons, each a part of its own.
  const pushItem = (it, badge, indent) => {
    const i = items.indexOf(it), rowKey = it.call.id || `${m.key}-a${i}`, expanded = Boolean(runs.expanded?.has(rowKey));
    const pad = el => indent ? div().w_full().pl(indent).child(el) : el;
    const flashing = flash === `${m.key}~a${i}`;
    parts.push({ id: `a${i}`, agent: { role: it.role, badge: String(badge ?? it.role), state: it.state, label: it.label, secs: it.secs },
      el: () => pad(itemRow(t, it, m.key, i, opened, badge, expanded, act, flashing)),
      // The line's Stop button sits left of the chevron (11) at the line's right end.
      click: (x, w) => {
        const right = w - CARD_PAD - 11 - 8;
        if (lineStop(it, act) && !expanded && x >= right - LINE_STOP_W && x <= right) return { stop: it.info };
        return { toggleItem: rowKey };
      } });
    if (!expanded) return;
    parts.push({ id: `a${i}-d`, el: () => pad(div().w_full().pl(22).mt(2).child(itemDetail(t, it, `${m.key}-a${i}`))), click: () => ({ toggleItem: rowKey }) });
    const canStop = it.stoppable && Boolean(act?.stop), words = detailWords(it), canCopy = Boolean(words) && Boolean(act?.copy);
    parts.push({ id: `a${i}-x`, el: () => pad(div().w_full().pl(22).mb(4).child(detailActions(t, it, `${m.key}-a${i}`, act))),
      click: x => {
        let at = x - CARD_PAD - indent - DETAIL_INDENT;
        if (canStop) { if (at >= 0 && at <= STOP_W) return { stop: it.info }; at -= STOP_W + BUTTON_GAP; }
        if (canCopy && at >= 0 && at <= COPY_W) return { copy: words };
        return null;
      } });
  };

  if (b) {
    const { groups, loose } = assign(b, items);
    groups.forEach((g, gi) => {
      const st = stageState(groups, gi, working), c = tagColor(t, tags?.[g.stage.id]);
      const back = g.items.filter(x => x.state === "done").length, stopped = g.items.filter(x => x.state === "stopped").length;
      const failedHere = g.items.filter(x => x.state === "failed").length;
      const status = g.items.length
        ? (g.items.every(ended) ? [back && `${back} back`, stopped && `${stopped} stopped`, failedHere && `${failedHere} failed`].filter(Boolean).join(" · ")
          : `${back} of ${g.items.length} back${stopped ? ` · ${stopped} stopped` : ""}`)
        : st === "running" ? "working" : st === "done" ? "done" : st === "skipped" ? "not run" : "waiting";
      parts.push({ id: `s${gi}`, click: () => toggleCard, el: () => v_flex().w_full().pt(5).border_t_1().border_color(tint(t.border, 0.6))
        .child(h_flex().w_full().h(24).gap(10).items_center()
          .child(stateIcon(t, st === "skipped" ? "waiting" : st))
          .child(h_flex().w(96).flex_none().gap(6).items_center().child(div().size(7).rounded(4).bg(c))
            .child(div().font_family(mono()).text_size(12).text_color(c).child(`#${g.stage.id}`)))
          .child(div().min_w(0).truncate().text_size(13).text_color(t.foreground).child(String(g.stage.who ?? "")))
          .child(div().flex_1())
          .child(div().flex_none().text_size(11.5).text_color(st === "running" ? t.working : t.muted).child(status))) });
      let q = 0;
      for (const it of g.items) pushItem(it, it.role === "scout" && g.stage.questions.length ? `scout ${++q}` : it.role, STAGE_INDENT);
    });
    if (loose.length) {
      parts.push({ id: "loose", click: () => toggleCard, el: () => div().w_full().h(4).border_t_1().border_color(tint(t.border, 0.6)) });
      for (const it of loose) pushItem(it, it.role, 0);
    }
  } else {
    for (const it of items) pushItem(it, it.role, 0);
  }

  const byModel = {};
  for (const it of items) {
    if (!it.info) continue;
    const k = modelName(it.info.model) || "unknown", r = byModel[k] ??= { in: 0, out: 0, n: 0 };
    r.in += it.info.in + it.info.read + it.info.write; r.out += it.info.out; r.n++;
  }
  if (done && Object.keys(byModel).length) parts.push({ id: "receipt", click: () => toggleCard, el: () => v_flex().w_full().gap(7).mt(2).pt(8).pb(6).border_t_1().border_color(t.border)
    .child(h_flex().w_full().gap(8).items_center()
      .child(erroredN ? icon("x", 12, t.blocked) : stoppedN && !backN ? icon("stop-filled", 12, t.muted) : icon("circle-check", 13, t.ansi2 ?? t.accent))
      .child(div().flex_none().text_size(12.5).text_color(erroredN ? t.blocked : t.foreground).child(stoppedN || erroredN
        ? (backN || (stoppedN && erroredN) ? `${tally}${span ? ` in ${span}` : ""}`
          : erroredN ? `Subagents failed with an API error${span ? ` after ${span}` : ""}` : `Subagents stopped${span ? ` after ${span}` : ""}`)
        : `Subagents back${span ? ` in ${span}` : ""}`))
      .child(div().flex_1())
      .child(div().min_w(0).truncate().text_size(11.5).text_color(routedN ? t.muted : t.working)
        .child(routedN === items.length ? `Agent Router routed all ${items.length}` : routedN ? `Agent Router routed ${routedN} of ${items.length}` : "Not routed: Claude Code ran them itself")))
    .child(h_flex().w_full().flex_wrap().gap(8).children(Object.entries(byModel).map(([k, r]) =>
      v_flex().px(10).py(6).gap(2).rounded(8).border_1().border_color(t.border).bg(t.surface)
        .child(div().text_size(11.5).text_color(t.muted).child(`${k} · ${r.n} subagent${r.n === 1 ? "" : "s"}`))
        .child(div().font_family(mono()).text_size(12.5).text_color(t.foreground).child(`${tok(r.in)} in · ${tok(r.out)} out`))))) });

  // Each part draws its slice of the card's frame: sides always, the top and its corners on the first, the bottom on the last.
  const edge = running ? tint(t.working, 0.45) : t.border;
  return parts.map((p, i) => {
    const first = i === 0, last = i === parts.length - 1;
    return {
      kind: "agents-part", key: `${m.key}~${p.id}`, card: m, first, last, turnGap: first && m.turnGap, click: p.click, head: p.head, agent: p.agent,
      draw: () => div().w_full().px(14).border_l_1().border_r_1().border_color(edge).cursor_pointer()
        .when(first, el => el.pt(2).border_t_1().rounded_t(12))
        .when(last, el => el.pb(2).border_b_1().rounded_b(12))
        .child(p.el()),
    };
  });
}

const VERDICT = { hit: ["hit", "ansi2"], partial: ["partial", "working"], miss: ["miss", "blocked"], unplanned: ["unplanned subagents", "working"], "n/a": ["no subagents planned", "muted"] };

/**
 * Under a routed brief: what the route telemetry saved for it (model/route-telemetry.js), as one line. While it runs:
 * whether the lead loaded the route skill and how many subagents are back; once it's done: the verdict (hit, partial,
 * miss), each planned role's count against what went out and on which model, and whether Agent Router ran them. The
 * tooltip lists what kept it from a hit.
 */
export function routeStatus(t, route, s) {
  let state, color = t.muted, spin = false;
  if (!s || s.status === "sent") { state = "sent · waiting for the lead"; color = t.dim; }
  else if (s.status === "running") {
    spin = true; color = t.working;
    state = s.launched ? `${s.finished} of ${s.launched} back${s.stopped ? ` · ${s.stopped} stopped` : ""}` : s.skill ? "skill loaded · dispatching" : "lead reading the brief";
  } else if (s.status === "lost") { state = "never reached the chat"; color = t.blocked; }
  else if (s.status === "failed") { state = "failed"; color = t.blocked; }
  else if (s.status === "stalled") { state = "stopped early"; color = t.working; }
  else { const v = VERDICT[s.verdict] ?? [s.verdict, "muted"]; state = v[0]; color = t[v[1]] ?? t.muted; }
  const started = s && s.status !== "sent";
  const roles = s ? Object.entries(s.roles).map(([r, x]) => `${r} ${x.got}/${x.want}${x.models.length ? ` ${x.models.map(modelName).join(", ")}` : ""}`) : [];
  const via = s?.launched ? (s.routed === s.launched ? "Agent Router" : s.routed ? `Agent Router ${s.routed}/${s.launched}` : "native") : "";
  const tip = [`Route ${route.id}`, ...(s?.issues?.length ? s.issues.map(i => `· ${i}`) : started ? ["· nothing missed"] : []),
    "Saved in route-telemetry.sqlite"].join("\n");
  return h_flex().id(`route-status-${route.id}`).h(20).min_w(0).gap(6).items_center().text_size(11).font_family(mono())
    // No click handler here: this is drawn in a virtual list row, where handlers throw. main.js onItemClick opens it.
    .text_color(t.muted).tooltip(`${tip}\nClick the brief: the Routing window`)
    .child(spin ? svg(`${ICONS}/spinner.svg`).size(11).flex_none().text_color(t.working).spin(900) : icon("route", 11, color))
    .child(div().flex_none().text_color(color).child(state))
    .when(started, el => el.child(div().flex_none().text_color(s?.skill ? t.muted : t.working).child(s?.skill ? "· skill ✓" : "· no skill")))
    .when(roles.length > 0, el => el.child(div().min_w(0).truncate().child(`· ${roles.join(" · ")}`)))
    .when(Boolean(via), el => el.child(div().flex_none().text_color(via === "native" && s.routing === "on" ? t.working : t.muted).child(`· ${via}`)));
}

/** The person's routed brief, as its tags over the task it was for. */
export function routeTags(t, route, tags) {
  return h_flex().flex_wrap().gap(5).pb(6).children(route.stages.map(s => {
    const c = tagColor(t, tags?.[s.id]).slice(0, 7);
    return div().h(20).px(7).flex().items_center().rounded(6).border_1().border_color(`${c}59`).bg(`${c}1f`)
      .font_family(mono()).text_size(11).text_color(c).child(`#${s.id}`);
  }));
}
