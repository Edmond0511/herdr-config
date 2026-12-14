import { readTextFile } from "herdr";
import { python, modFile } from "../platform.js";

const FAST_MS = 1200;      // while a subagent runs, or the agent works: its spinner and numbers move
const SLOW_MS = 15000;
const STOP_WAIT_MS = 60000;  // a stop the lead hasn't confirmed by then shows as running again     // otherwise: a finished card only needs the odd check
// The message the card's Stop button sends the lead (stopRequest): it asks for TaskStop on one subagent.
const STOP_REQUEST = /^Stop subagent "[^"\n]*" \(task_id ([0-9a-zA-Z_-]{6,})\)/;
const HANDBACK = /^\s*Another Claude session sent a message:\s*<agent-message from="([^"]+)">([\s\S]*?)<\/agent-message>/;

/** What a subagent type does, as the route's roles say it: Explore and Agent Router's scout are both "scout". */
export function roleOf(type) {
  const s = String(type ?? "").replace(/\s*\(.*\)\s*$/, "");
  if (/scout|^explore$/i.test(s)) return "scout";
  if (/security/i.test(s)) return "security";
  if (/reviewer/i.test(s)) return "reviewer";
  if (/sonic/i.test(s)) return "sonic";
  if (/task|general-purpose/i.test(s)) return "task";
  if (/^plan$/i.test(s)) return "plan";
  return s || "agent";
}

/** Whether Agent Router ran this subagent: it renames the type to its role's, agent-router:<role>. */
export const routedType = type => /^agent-router:/.test(String(type ?? ""));

/**
 * A routed brief (model/route.js brief()) read back from the message: the task as written, the lead line, and each
 * stage with its tag, who runs it (the roles and their counts) and its questions; null for any other message.
 */
export function parseBrief(text) {
  const s = String(text ?? "").replace(/\r/g, "");
  const at = s.search(/\n## Route\n/);
  if (at < 0) return null;
  const task = s.slice(0, at).replace(/^\s*\/route\s+/, "").trim();
  const stages = [];
  let lead = "", id = null, cur = null;
  for (const line of s.slice(at + "\n## Route\n".length).split("\n")) {
    if (/^## /.test(line) || /^Rules:/.test(line)) break;
    let m;
    if ((m = /^Route id: (r-[a-z0-9-]+)/.exec(line))) { id = m[1]; continue; }
    if ((m = /^Lead: (.*)$/.exec(line))) { lead = m[1]; continue; }
    if ((m = /^(\d+)\. #([\w-]+): (.*)$/.exec(line))) {
      const roles = m[3].split(/,|\+/).map(p => p.trim()).filter(p => p && p !== "you").map(p => {
        const n = /^(\d+) × /.exec(p);
        return { role: roleOf(p.replace(/^\d+ × /, "")), n: n ? Number(n[1]) : 1 };
      });
      cur = { n: Number(m[1]), id: m[2], who: m[3].replace(/\s*\([^)]*\)/g, ""), roles, questions: [] };
      stages.push(cur);
      continue;
    }
    if (cur && (m = /^\s+- (.*)$/.exec(line))) cur.questions.push(m[1].trim());
  }
  return stages.length ? { id, task, lead, here: /in this conversation/.test(lead), stages } : null;
}

/** What the card sends the lead to stop one subagent: Claude Code stops it with its TaskStop tool. */
export function stopRequest(info) {
  const desc = String(info.desc || info.type || "subagent").replace(/["\n\r]/g, "'").slice(0, 120);
  return `Stop subagent "${desc}" (task_id ${info.id}): call TaskStop with this task_id now. Only stop it: don't redo its work or start other agents. Then say in one line that it's stopped.`;
}

/** The subagent id a stop request (stopRequest) names, or null for any other message. */
export const stopRequested = text => STOP_REQUEST.exec(String(text ?? "").trim())?.[1] ?? null;

/** A subagent's hand-back message (Claude Code: "Another Claude session sent a message: …"): its id and report. */
export function handback(text) {
  const m = HANDBACK.exec(String(text ?? ""));
  if (!m) return null;
  let body = m[2];
  const follows = body.indexOf("The report follows:");
  if (follows >= 0) body = body.slice(follows + "The report follows:".length);
  const report = body.split("\n").filter(l => !/^\s*\[harness:/.test(l)).map(l => l.replace(/^ {2}/, "")).join("\n").trim();
  return { id: m[1], report };
}

/**
 * The rows with subagents drawn as cards (ui/agents-card.js): an Agent call leaves its "Ran …" group for an agents row in
 * its place, all of a routed turn's in one card under the brief's stages; a routed brief shows as its task with its tags
 * (`route`); and a subagent's hand-back message goes into its card (`reports`, by agent id) instead of a bubble.
 */
export function withAgentCards(rows) {
  const reports = {}, stops = {}, out = [];
  let brief = null, card = null;
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i];
    if (m.kind === "message" && m.role === "user") {
      // A stop request from the card shows in the card (stopping, then stopped), not as a bubble.
      const stop = stopRequested(m.text);
      if (stop) {
        stops[stop] = true;
        if (rows[i + 1]?.kind === "copy" && rows[i + 1].prompt) i++;
        continue;
      }
      const h = handback(m.text);
      if (h) {
        reports[h.id] = h.report;
        if (rows[i + 1]?.kind === "copy" && rows[i + 1].prompt) i++;
        continue;
      }
      const b = parseBrief(m.text);
      brief = b; card = null;
      out.push(b ? { ...m, text: b.task || m.text, route: b } : m);
      continue;
    }
    if (m.kind === "tools") {
      const agents = m.calls.filter(c => c.k === "agent" && c.id);
      if (agents.length) {
        const rest = m.calls.filter(c => !(c.k === "agent" && c.id));
        if (rest.length) {
          out.push({ ...m, calls: rest });
          // Its web chips stay right under the group's title, above the card.
          if (rows[i + 1]?.kind === "web") out.push(rows[++i]);
        }
        // A routed turn keeps one card, where its first subagent started; other turns get one per group.
        if (brief && card) card.calls.push(...agents);
        else { card = { kind: "agents", calls: [...agents], brief, reports, stops }; out.push(card); }
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

/**
 * The session's subagents as Claude Code keeps them (model/subagents.py): read again about every second while one
 * runs or the agent works, rarely otherwise, and only while the session has Agent calls. `version` changes with what's
 * read, for the card's height and the view's redraw.
 */
export class AgentRuns {
  constructor() {
    this.byTool = new Map(); this.byId = new Map();
    this.version = 0; this.at = 0; this.busy = false; this.path = ""; this.program = null;
    // The lead's task notifications by agent id (killed, failed, completed), read on from `offset`.
    this.notes = new Map(); this.offset = 0;
    // Stops asked for from this view (agent id → when), until the subagent reads as stopped; rows opened to their detail.
    this.stopping = new Map(); this.expanded = new Set();
  }

  /** A subagent's lead notification: "killed" once stopped, "failed", "completed". */
  note(id) { return this.notes.get(id) ?? null; }

  /** Opens or closes a subagent's detail in its card. */
  toggle(key) { if (!this.expanded.delete(key)) this.expanded.add(key); this.version++; }

  /** Marks a subagent as being stopped (the card shows it at once), or clears the mark when the request failed. */
  markStopping(id, on) { if (on) this.stopping.set(id, Date.now()); else this.stopping.delete(id); this.version++; }

  /** The subagent an Agent call started: by its tool_use id, else by the agent id its launch result names. */
  forCall(call) {
    return this.byTool.get(call.id) ?? this.byId.get(/agentId:\s*([0-9a-f]{8,})/.exec(call.o ?? "")?.[1]) ?? null;
  }

  tick(t, path, calls, working, cx) {
    if (!t || !path) return;
    if (path !== this.path) {
      this.path = path; this.byTool.clear(); this.byId.clear(); this.notes.clear(); this.offset = 0; this.stopping.clear(); this.at = 0; this.version++;
    }
    let ids = 0, unseen = false;
    for (const [id, c] of calls ?? []) if (c?.k === "agent") { ids++; if (!this.byTool.has(id)) unseen = true; }
    if (!ids) return;
    const live = unseen || working || this.stopping.size > 0 || [...this.byId.values()].some(a => !a.finished && !a.stopped && this.notes.get(a.id) !== "killed");
    if (this.busy || Date.now() - this.at < (live ? FAST_MS : SLOW_MS)) return;
    this.busy = true; this.at = Date.now();
    // Finished ones read twice in a row (the last lines land around the flag) aren't read again.
    const skip = [...this.byId.values()].filter(a => a.settled).map(a => a.id);
    const folder = `${path.replace(/\.jsonl$/, "")}/subagents`;
    cx.spawn(async cx => {
      try {
        this.program ??= await readTextFile(modFile("model/subagents.py"));
        const r = await python(["-c", this.program, folder, skip.join(","), path, String(this.offset)], t.machine ? { on: t.machine } : undefined);
        if (path !== this.path || r?.code !== 0) return;
        let changed = false;
        const got = JSON.parse(r.stdout || "{}");
        this.offset = got.offset ?? this.offset;
        for (const [id, status] of Object.entries(got.notes ?? {})) {
          if (this.notes.get(id) !== status) { this.notes.set(id, status); changed = true; }
        }
        for (const a of got.agents ?? []) {
          if (a.skipped) continue;
          const prev = this.byId.get(a.id);
          const over = x => Boolean(x?.finished || x?.stopped);
          a.settled = over(prev) && over(a);
          if (over(a) && this.stopping.delete(a.id)) changed = true;
          if (prev && JSON.stringify({ ...prev, settled: 0 }) === JSON.stringify({ ...a, settled: 0 })) { prev.settled = a.settled; continue; }
          this.byId.set(a.id, a);
          if (a.tool) this.byTool.set(a.tool, a);
          changed = true;
        }
        // Confirmed by the lead's notification, or given up after STOP_WAIT_MS (the row goes back to running, Stop again works).
        for (const [id, at] of this.stopping) {
          if (["killed", "failed", "completed"].includes(this.notes.get(id)) || Date.now() - at > STOP_WAIT_MS) { this.stopping.delete(id); changed = true; }
        }
        if (changed) { this.version++; cx.notify(); }
      } catch {} finally { this.busy = false; }
    });
  }
}
