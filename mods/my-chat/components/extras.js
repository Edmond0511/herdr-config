import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, terminals, shared, checking } from "herdr";
import { icon } from "../ui/primitives.js";

/**
 * Three small helpers around the reply box:
 *
 * - The plan strip: the agent's own to-do list (TodoWrite, or TaskCreate/TaskUpdate), as "3/7 · what it's doing now"
 *   over the status line; click to see the whole list. Hidden when there's no list or everything is done.
 * - Context actions: past 80% of the context window, "Compact" (sends /compact) and "Hand off" (a new tab in the same
 *   space with the same agent, told to read this session's log and carry on) beside the gauge.
 * - Saved prompts: a Prompts menu in the session line with the prompts saved for this folder (localStorage), the ones
 *   sent two or more times in this folder's recent Claude Code sessions, and "Save the draft as a prompt". Picking one
 *   puts it in the reply box.
 *
 * Runs `python3` once per folder every 10 minutes to count repeated prompts in ~/.claude/projects/<folder>/*.jsonl.
 */

const SCAN_EVERY = 10 * 60 * 1000;
const STATE_ICON = { completed: "circle-check", in_progress: "spinner-tight", pending: "square" };

const SCAN = String.raw`
import json, os, sys, glob, collections, re
d = os.path.expanduser("~/.claude/projects/" + re.sub(r"[^A-Za-z0-9]", "-", sys.argv[1]))
files = sorted(glob.glob(os.path.join(d, "*.jsonl")), key=os.path.getmtime, reverse=True)[:20]
count = collections.Counter()
for f in files:
    try:
        with open(f, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if '"type":"user"' not in line: continue
                try: e = json.loads(line)
                except Exception: continue
                c = (e.get("message") or {}).get("content")
                if not isinstance(c, str): continue
                if "[Image" in c or "<pasted" in c or "@/" in c or "/files/t" in c: continue
                t = c.strip()
                if 6 <= len(t) <= 400 and not t.startswith(("<", "/", "[", "!")) and "\n\n" not in t: count[t] += 1
    except Exception: pass
print(json.dumps([[t, n] for t, n in count.most_common(10) if n >= 2]))
`;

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

export class ChatExtras {
  constructor(host) {
    this.host = host;
    this.planOpen = false;
    this.frequent = new Map();   // cwd -> { at, list: [[text, n]] }
    this.removing = false;
  }

  // ---- Plan strip ------------------------------------------------------------------------------------------------

  /** The agent's latest to-do list from the session's calls: TodoWrite replaces it, TaskCreate/TaskUpdate edit it. */
  plan() {
    let list = [];
    for (const e of this.host.reader.session.raw ?? []) {
      const c = e.kind === "call" ? e.call : null;
      if (c?.k !== "todo") continue;
      if (c.todos) list = c.todos.map((x, i) => ({ ...x, id: String(i + 1) }));
      else if (c.task) list.push({ t: c.task.t, a: c.task.a, s: "pending", id: String(list.length + 1) });
      else if (c.update) {
        const it = list.find(x => x.id === c.update.id);
        if (it) { if (c.update.s) it.s = c.update.s; if (c.update.t) it.t = c.update.t; }
        if (c.update.s === "deleted") list = list.filter(x => x !== it);
      }
    }
    return list;
  }

  planStrip(t) {
    if (shared("workflow.plan-strip") === false) return null;
    const list = this.plan();
    if (!list.length || list.every(x => x.s === "completed")) return null;
    const done = list.filter(x => x.s === "completed").length;
    const now = list.find(x => x.s === "in_progress") ?? list.find(x => x.s !== "completed");
    const head = h_flex().id("plan-strip").w_full().h(24).px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .bg(t.raised).hover(s => s.bg(t.hover))
      .tooltip(wrapTip(this.planOpen ? "Hide the plan" : "Show the agent's whole plan"))
      .on_click((_e, cx) => { this.planOpen = !this.planOpen; cx.notify(); })
      .child(icon("layers", 12, t.accent))
      .child(div().flex_none().text_size(11.5).font_semibold().text_color(t.foreground).child(`${done}/${list.length}`))
      .child(div().w(54).h(4).flex_none().rounded_full().bg(t.border)
        .child(div().h_full().rounded_full().bg(t.accent).w(Math.max(2, Math.round(54 * done / list.length)))))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
        .child(now ? (now.s === "in_progress" && now.a ? now.a : now.t) : ""))
      .child(icon(this.planOpen ? "chevron-down" : "chevron-up", 11, t.dim));
    if (!this.planOpen) return head;
    return v_flex().w_full().gap(4)
      .child(v_flex().id("plan-list").w_full().max_h(220).overflow_y_scrollbar().p(8).gap(3).rounded(8)
        .border_1().border_color(t.border).bg(t.background)
        .children(list.map((x, i) => h_flex().id(`plan-${i}`).w_full().gap(8).items_start().text_size(12)
          .child(div().pt(2).flex_none().child(icon(STATE_ICON[x.s] ?? "square", 12, x.s === "completed" ? t.ansi2 : x.s === "in_progress" ? t.accent : t.dim)))
          .child(div().flex_1().min_w(0)
            .text_color(x.s === "completed" ? t.dim : x.s === "in_progress" ? t.foreground : t.muted)
            .when(x.s === "completed", el => el.line_through())
            .child(x.t)))))
      .child(head);
  }

  // ---- Context actions -------------------------------------------------------------------------------------------

  /** "Compact" and "Hand off" once the context is at least 80% full. */
  contextActions(t, active, share) {
    if (share == null || share < 80 || !active) return null;
    const col = share >= 95 ? t.ansi1 : t.ansi3;
    const btn = (id, glyph, label, tip, on) => h_flex().id(id).h(22).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
      .border_1().border_color(col).text_size(11.5).text_color(col).hover(s => s.bg(t.hover))
      .tooltip(wrapTip(tip)).on_click((_e, cx) => { cx.stop_propagation(); on(cx); })
      .child(icon(glyph, 11, col)).child(label);
    return h_flex().gap(4).flex_none().items_center()
      .child(btn("ctx-compact", "minus", "Compact", `Context is ${Math.round(share)}% full.\nSends /compact: the agent summarises the conversation so far and continues with room to spare.`,
        cx => this.host.composer.sendPreset("/compact", cx)))
      .child(btn("ctx-handoff", "share", "Hand off", `Context is ${Math.round(share)}% full.\nOpens a new tab in this space with a fresh ${active.app || "agent"}, told to read this session's log and carry on from where it stands.`,
        cx => this.handOff(active, cx)));
  }

  handOff(active, cx) {
    const path = this.host.reader.session.path;
    const term = terminals().find(x => x.address === active.address);
    const argv = Array.isArray(term?.argv) && term.argv.length ? term.argv : ["claude"];
    const task = `You're taking over from another agent whose context window filled up. Its full session log is ${path ? `\`${path}\`` : "in this project's Claude Code sessions (the newest one)"}.`
      + " Read the end of it (the last few hundred lines, then further back if you need to) to learn the task, what's been done,"
      + " what's left and any decisions made. Then tell me in a few lines where things stand and what you'll do next, and carry on.";
    run("tab.new", { space: active.space, folder: active.cwd || undefined, argv, task, name: "Hand-off" });
    cx.notify();
  }

  // ---- Saved prompts ---------------------------------------------------------------------------------------------

  storeKey(cwd) { return `prompts:${cwd}`; }
  saved(cwd) {
    try { return JSON.parse(localStorage.getItem(this.storeKey(cwd)) ?? "[]"); } catch { return []; }
  }
  save(cwd, list) { try { localStorage.setItem(this.storeKey(cwd), JSON.stringify(list.slice(0, 30))); } catch { /* no storage */ } }

  /** Counts repeated prompts in this folder's sessions, at most every SCAN_EVERY. */
  scan(cwd, cx) {
    if (!cwd || checking() || shared("workflow.prompt-suggestions") === false) return;
    const known = this.frequent.get(cwd);
    if (known && Date.now() - known.at < SCAN_EVERY) return;
    this.frequent.set(cwd, { at: Date.now(), list: known?.list ?? [] });
    cx.spawn(async cx => {
      const r = await exec("python3", ["-c", SCAN, cwd], { timeout: 20000 }).catch(() => null);
      let list = [];
      try { list = r?.code === 0 ? JSON.parse(r.stdout.trim() || "[]") : []; } catch { list = []; }
      this.frequent.set(cwd, { at: Date.now(), list });
      cx.notify();
    });
  }

  promptsButton(t, active) {
    const cwd = active?.cwd;
    if (!cwd) return null;
    const saved = this.saved(cwd), draft = this.host.composer.input.value().trim();
    const freq = shared("workflow.prompt-suggestions") === false ? [] : (this.frequent.get(cwd)?.list ?? []).filter(([text]) => !saved.includes(text));
    const short = s => s.replace(/\s+/g, " ");
    const items = this.removing
      ? [...saved.map((p, i) => ({ key: `rm-${i}`, text: short(p), note: "remove", act: "remove", value: p })),
        { key: "done", text: "Done removing", act: "done" }]
      : [...saved.map((p, i) => ({ key: `s-${i}`, text: short(p), act: "use", value: p })),
        ...freq.map(([p, n], i) => ({ key: `f-${i}`, text: short(p), note: `sent ×${n}`, act: "use", value: p })),
        ...(draft && !saved.includes(draft) ? [{ key: "save", text: "＋ Save the draft as a prompt", act: "save" }] : []),
        ...(saved.length ? [{ key: "manage", text: "Remove a saved prompt…", act: "manage" }] : []),
        ...(!saved.length && !freq.length && !draft ? [{ key: "empty", text: "Type a prompt, then save it here", act: "none" }] : [])];
    const trigger = h_flex().id("session-prompts").h(22).px(6).gap(5).flex_none().items_center().rounded(6).text_size(11.5)
      .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(wrapTip("Saved prompts for this folder"))
      .on_click((_e, cx) => { this.removing = false; this.scan(cwd, cx); this.host.toggleMenu("prompts", cx); })
      .child(icon("message", 12, t.dim)).child("Prompts");
    return this.host.menuButton(t, "prompts", this.host.menu === "prompts", trigger, items, (item, cx) => {
      if (item.act === "use") { this.host.composer.input.set_value(item.value); this.host.composer.input.focus(); }
      else if (item.act === "save") this.save(cwd, [draft, ...saved]);
      else if (item.act === "manage") { this.removing = true; this.host.menu = "prompts"; }
      else if (item.act === "remove") { this.save(cwd, saved.filter(p => p !== item.value)); this.host.menu = saved.length > 1 ? "prompts" : null; if (saved.length <= 1) this.removing = false; }
      else if (item.act === "done") this.removing = false;
      cx.notify();
    }, 340);
  }
}
