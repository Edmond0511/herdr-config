// The lead's shell commands (Bash, and Monitor watchers) as the commands card and the live strip show them: what each
// one is, whether it's still running (a background one until its task notification), how long it took, how it ended,
// and the last lines of a background one's output file. Read by model/commands.py on the session's machine.
import { readTextFile } from "herdr";
import { modFile, python } from "../platform.js";
import { commandNames } from "./transcript.js";

const FAST_MS = 1000, SLOW_MS = 6000;
// A foreground command earns a place in the card once it has run this long (or took this long); background ones always.
export const SLOW_RUN_S = 3, SLOW_DONE_S = 8;
const KEPT = 400;

/** A command's short name: Claude Code's description of it, else the programs it runs. */
export function commandLabel(c) {
  return c.desc || commandNames(c.cmd).join(", ") || String(c.cmd ?? "").slice(0, 60);
}

/** The programs a command runs, for the strip ("vitest", "tsc, vitest"). */
export function commandShort(c) {
  return commandNames(c.cmd).slice(0, 2).join(", ") || commandLabel(c);
}

export class CommandRuns {
  constructor() {
    this.byTool = new Map(); this.byTask = new Map(); this.tails = new Map();
    this.version = 0; this.at = 0; this.busy = false; this.path = ""; this.offset = 0; this.program = null;
  }

  /** One command by its tool_use id, or null. */
  get(id) { return this.byTool.get(id) ?? null; }

  /**
   * What a command is doing: running, done, failed or stopped, with its seconds so far (or in all) and its exit code. A
   * background one runs from its launch until its notification; a foreground one until its result. One the agent left
   * behind (it isn't working and nothing came back) counts as stopped.
   */
  state(c, working) {
    const note = c.note;
    const now = Date.now() / 1000;
    let state, end = null, exit = c.exit ?? null;
    if (c.bg || c.mon) {
      if (note) {
        end = note.at ?? c.end;
        exit = note.exit ?? exit;
        state = note.status === "killed" || note.status === "stopped" ? "stopped" : note.status === "failed" || (exit != null && exit !== 0) ? "failed" : "done";
      } else if (c.stopped) { state = "stopped"; end = c.end; }
      else if (c.end != null && c.err) { state = "failed"; end = c.end; }
      else state = "running";
    } else if (c.end != null) {
      end = c.end;
      state = c.cut ? "stopped" : c.err ? "failed" : "done";
    } else state = working ? "running" : "stopped";
    const secs = c.at ? (end ?? (state === "running" ? now : c.at)) - c.at : null;
    return { state, secs, exit, live: state === "running" };
  }

  /** Whether a command goes in the card: any background one or watcher, and foreground ones that run or ran long. */
  notable(c, working) {
    if (c.bg || c.mon) return true;
    const s = this.state(c, working);
    return s.secs != null && (s.live ? s.secs >= SLOW_RUN_S : s.secs >= SLOW_DONE_S);
  }

  /** The commands running now, oldest first. */
  running(working) {
    return [...this.byTool.values()].filter(c => this.state(c, working).live).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  }

  /** The last lines of a background command's output, or "" when none were read. */
  tail(c) { return (c.file && this.tails.get(c.file)) || ""; }

  tick(t, path, working, cx) {
    if (!t || !path) return;
    if (path !== this.path) {
      this.path = path; this.byTool.clear(); this.byTask.clear(); this.tails.clear(); this.offset = 0; this.at = 0; this.version++;
    }
    const all = [...this.byTool.values()];
    const live = working || all.some(c => this.state(c, working).live);
    if (this.busy || Date.now() - this.at < (live ? FAST_MS : SLOW_MS)) return;
    this.busy = true; this.at = Date.now();
    // Running background output is read every time; a finished one once more, for its last lines.
    const files = all.filter(c => c.file && (this.state(c, working).live || !this.tails.has(c.file))).map(c => c.file).slice(-12);
    cx.spawn(async cx => {
      try {
        this.program ??= await readTextFile(modFile("model/commands.py"));
        const r = await python(["-c", this.program, path, String(this.offset), JSON.stringify(files)], t.machine ? { on: t.machine } : undefined);
        if (path !== this.path || r?.code !== 0) return;
        if (this.merge(JSON.parse(r.stdout || "{}"))) { this.version++; cx.notify(); }
      } catch {} finally { this.busy = false; }
    });
  }

  /** Takes in what the script read; whether anything shown changed. */
  merge(got) {
    let changed = false;
    this.offset = got.offset ?? this.offset;
    for (const c of got.calls ?? []) {
      if (!c.id || this.byTool.has(c.id)) continue;
      this.byTool.set(c.id, { ...c }); changed = true;
    }
    for (const r of got.results ?? []) {
      const c = this.byTool.get(r.id);
      if (!c) continue;
      Object.assign(c, { end: r.end, err: r.err, cut: r.cut, exit: r.exit, file: r.file || c.file, task: r.task || c.task });
      if (c.task) this.byTask.set(c.task, c);
      changed = true;
    }
    for (const [id, n] of Object.entries(got.notes ?? {})) {
      const c = this.byTool.get(id);
      if (c && JSON.stringify(c.note) !== JSON.stringify(n)) { c.note = n; changed = true; }
    }
    for (const task of got.stopped ?? []) {
      const c = this.byTask.get(task);
      if (c && !c.stopped) { c.stopped = true; changed = true; }
    }
    for (const [file, text] of Object.entries(got.tails ?? {})) {
      if (text == null || this.tails.get(file) === text) continue;
      this.tails.set(file, text); changed = true;
    }
    if (this.byTool.size > KEPT) {
      const drop = [...this.byTool.keys()].slice(0, this.byTool.size - KEPT);
      for (const id of drop) this.byTool.delete(id);
    }
    return changed;
  }
}
