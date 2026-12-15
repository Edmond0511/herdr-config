import { foldActivity, CALL_SOURCE } from "./transcript.js";

/** A session's state before anything is read. */
export function blankSession(path = "", hint = "") {
  return { raw: [], calls: new Map(), offset: 0, leaf: "", path, hint, messages: [], clipped: false, note: "", open: {}, readAt: 0, meta: {} };
}

/** The reader's output as one update: its tags, and the entries it read, in order. */
export function parseReader(stdout) {
  const r = blankUpdate();
  for (let at = 0; at <= stdout.length; ) at = parseLine(r, stdout, at);
  return r;
}

/** parseReader in slices of about `sliceMs`, with `pause()` between them, so herdr doesn't stop a long read. */
export async function parseReaderInSlices(stdout, pause, sliceMs = 15) {
  const r = blankUpdate();
  let since = Date.now();
  for (let at = 0; at <= stdout.length; ) {
    at = parseLine(r, stdout, at);
    if (Date.now() - since > sliceMs) { await pause(); since = Date.now(); }
  }
  return r;
}

function blankUpdate() {
  return { path: null, hint: null, note: "", offset: null, leaf: null, reset: false, need: false, meta: null, added: [] };
}

/** Reads the line of `stdout` starting at `at` into `r`; returns where the next line starts. */
function parseLine(r, stdout, at) {
  let end = stdout.indexOf("\n", at);
  if (end < 0) end = stdout.length;
  const line = stdout.charCodeAt(end - 1) === 13 ? stdout.slice(at, end - 1) : stdout.slice(at, end);
  parseTagged(r, line);
  return end + 1;
}

/** One tagged line of the reader's output (PATH, NOTE, M, C, O, …) into `r`. */
function parseTagged(r, line) {
  const bar = line.indexOf("|"), tag = bar < 0 ? line : line.slice(0, bar), rest = line.slice(bar + 1);
  if (tag === "PATH") r.path = decodeURIComponent(rest);
  else if (tag === "HINT") r.hint = decodeURIComponent(rest);
  else if (tag === "NOTE") r.note = decodeURIComponent(rest);
  else if (tag === "OFFSET") r.offset = Number(rest) || 0;
  else if (tag === "LEAF") r.leaf = decodeURIComponent(rest);
  else if (tag === "META") { try { r.meta = JSON.parse(decodeURIComponent(rest)); } catch {} }
  else if (tag === "Q") { try { r.queued = JSON.parse(decodeURIComponent(rest)); } catch {} }
  else if (tag === "RESET") r.reset = true;
  else if (tag === "NEED") r.need = true;
  else if (tag === "S") r.added.push({ kind: "tick", ...JSON.parse(decodeURIComponent(rest)) });
  else if (tag === "R") r.added.push({ kind: "reasoning", text: decodeURIComponent(rest) });
  else if (tag === "K") { try { r.added.push({ kind: "compact", ...JSON.parse(decodeURIComponent(rest)) }); } catch {} }
  else if (tag === "C") {
    const [id, json] = rest.split("|");
    r.added.push({ kind: "call", id: decodeURIComponent(id), call: JSON.parse(decodeURIComponent(json)) });
  } else if (tag === "O") {
    const [id, ...text] = rest.split("|");
    r.added.push({ kind: "out", id: decodeURIComponent(id), text: decodeURIComponent(text.join("|")) });
  } else if (tag === "M") {
    const [role, phase, text = "", images] = rest.split("|");
    let body = decodeURIComponent(text);
    if (role === "user") body = body.replace(/^\s*<hc from="[^"]*"[^>]*>([\s\S]*?)<\/hc>\s*$/, "$1")
      // The pointer a provider switch puts on the first message (composer.js) is for the agent, not the bubble.
      .replace(/^\s*\[Earlier conversation in this chat, with [^\]]*? then answer the message below\.\]\s*/, "");
    const m = { kind: "message", role, phase, text: body };
    if (images) m.images = JSON.parse(decodeURIComponent(images));
    r.added.push(m);
  }
}

/**
 * Applies the reader's update `r` to session `s`: new entries added, rows rebuilt, note set. Returns whether anything
 * shown changed: an update with nothing new keeps `s.messages` (the same array), so the view needn't redraw or rebuild
 * rows.
 */
export function applyRead(s, r) {
  const note = s.note;
  if (r.hint != null) s.hint = r.hint;
  if (r.offset != null) s.offset = r.offset;
  if (r.leaf != null) s.leaf = r.leaf;
  const path = r.path ?? s.path;
  const changed = Boolean(r.reset) || path !== s.path || r.added.length > 0;
  const meta = JSON.stringify(s.meta ?? {});
  const queued = JSON.stringify(s.queued ?? []);
  if (Array.isArray(r.queued)) s.queued = r.queued;
  if (r.reset || path !== s.path) { s.raw = []; s.calls = new Map(); s.meta = {}; }
  if (r.meta) s.meta = { ...(s.meta ?? {}), ...r.meta };
  s.path = path;
  for (const e of r.added) {
    if (e.kind === "call") { s.raw.push(e); if (e.id) s.calls.set(e.id, e.call); }
    else if (e.kind === "out") { const c = s.calls.get(e.id); if (c) c.o = e.text; }
    // A compaction's summary can come in a later read than its divider: it joins the divider (a new object, so it redraws).
    else if (e.kind === "compact" && s.raw.some(x => x.kind === "compact" && x.id === e.id)) {
      const i = s.raw.findIndex(x => x.kind === "compact" && x.id === e.id);
      s.raw[i] = { ...s.raw[i], ...Object.fromEntries(Object.entries(e).filter(([, v]) => v != null)) };
    }
    else s.raw.push(e);
  }
  if (s.raw.length > 1200) s.raw = s.raw.slice(-1000);
  if (changed) s.messages = shapeRows(s.raw);
  if (r.note || r.reset) {
    // A reset can come without a note (a first read): that must not throw, or the whole read is lost.
    s.clipped = Boolean(r.note?.startsWith("Showing the recent part"));
    s.note = s.clipped ? "" : (r.note ?? "");
  } else if (s.note && s.messages.length) s.note = "";
  return changed || s.note !== note || JSON.stringify(s.meta ?? {}) !== meta || JSON.stringify(s.queued ?? []) !== queued;
}

/** The session's entries as rows: each run of tool calls one "tools" row, then activity folded. */
function shapeRows(raw) {
  const shaped = [], turn = new TurnClock();
  for (const e of raw) {
    if (e.kind === "tick") {
      turn.tick(e);
      // A prompt's time comes right after it: it goes on the message, for the time under its bubble.
      const last = shaped[shaped.length - 1];
      if (e.p && last?.kind === "message" && last.role === "user" && last.at == null) shaped[shaped.length - 1] = { ...last, at: e.at };
      continue;
    }
    if (e.kind === "message" && e.role === "user") turn.end(shaped);
    if (e.kind !== "call") { shaped.push(e); continue; }
    const last = shaped[shaped.length - 1];
    const copy = { ...e.call };
    // A subagent's call keeps its tool_use id: the agents card (model/runs.js) finds the subagent by it.
    // A shell call keeps it too: the commands card (ui/commands-card.js) finds its timing by it.
    if ((copy.k === "agent" || copy.k === "shell") && e.id) copy.id = e.id;
    CALL_SOURCE.set(copy, e.call);
    if (last?.kind === "tools") last.calls.push(copy); else shaped.push({ kind: "tools", calls: [copy] });
  }
  turn.end(shaped);
  return foldActivity(shaped);
}

/**
 * A turn's numbers from the reader's ticks (each log line's time): how long it took, from the prompt to the reply's
 * last line; its output tokens (each reply counted once, by id); and tokens per second over the model's own time (each
 * reply's lines since the log line before it, so tool time is left out). end() adds them as a "stats" row at the turn's
 * end.
 */
export class TurnClock {
  constructor() { this.prev = null; this.reset(); }
  reset() { this.start = null; this.last = null; this.replies = new Map(); }
  tick(e) {
    if (e.p) this.start = e.at;
    if (e.id) {
      const r = this.replies.get(e.id);
      if (r) { r.to = e.at; r.out = Math.max(r.out, e.out ?? 0); }
      else this.replies.set(e.id, { from: this.prev ?? e.at, to: e.at, out: e.out ?? 0 });
      this.last = e.at;
    }
    this.prev = e.at;
  }
  end(rows) {
    const replies = [...this.replies.values()], out = replies.reduce((n, r) => n + r.out, 0);
    const spent = replies.reduce((n, r) => n + Math.max(0, r.to - r.from), 0);
    if (replies.length) rows.push({
      kind: "stats", text: "",
      secs: this.start != null && this.last != null ? Math.max(0, this.last - this.start) : null,
      out, tps: out && spent > 0.5 ? out / spent : null,
    });
    this.reset();
  }
}

const REMOTE_TAIL_MB = 6;
const REMOTE_ENTRIES = 150;

/** The reader's arguments for a terminal, from where its session was last read. */
export function readerArgs(t, at) {
  const args = ["--app", t.harness.reader, "--label", t.label, "--pid", String(t.pid), "--created", String(t.created), "--offset", String(at.offset || 0)];
  if (at.screen != null) args.push("--screen", at.screen);
  if (at.peers) args.push("--peers", String(at.peers));
  if (t.cwd) args.push("--cwd", t.cwd);
  if (at.path) args.push("--known", at.path);
  if (at.hint) args.push("--hint", at.hint);
  if (at.leaf) args.push("--leaf", at.leaf);
  if (t.remote) args.push("--tail", String(REMOTE_TAIL_MB), "--entries", String(REMOTE_ENTRIES));
  return args;
}

const SPLIT = "--herdr-chat-session--";

/**
 * A Python expression for the reader's code, carried whole in the command: for machines that don't have the mod's
 * files.
 */
export function embeddedReader(readerBase64) {
  return `compile(__import__('base64').b64decode('${readerBase64}'),'read_session.py','exec')`;
}

/** A Python expression for the reader's source, joined from readers/ in manifest order. */
function folderSource(folderBase64) {
  return `(lambda d:'\\n'.join(open(d+'/'+f,encoding='utf-8').read() for f in __import__('json').load(open(d+'/manifest.json'))))(__import__('base64').b64decode('${folderBase64}').decode('utf-8'))`;
}

/**
 * A Python expression for the reader's code, loaded from readers/: short enough for Windows' 32767-character command
 * line, which the whole reader isn't.
 */
export function readerFromFolder(folderBase64) {
  return `compile(${folderSource(folderBase64)},'read_session.py','exec')`;
}

/** A `python3 -c` program that prints the reader's source, compressed, for compressedReader. */
export function compressProgram(folderBase64) {
  return `import base64,zlib;print(base64.b64encode(zlib.compress(${folderSource(folderBase64)}.encode('utf-8'),9)).decode())`;
}

/**
 * A Python expression for the reader's code, compressed in the command: how Windows, with its short command line, sends
 * it to other machines.
 */
export function compressedReader(zlibBase64) {
  return `compile(__import__('zlib').decompress(__import__('base64').b64decode('${zlibBase64}')),'read_session.py','exec')`;
}

/** A `python3 -c` program that runs the reader once, with the arguments that follow it. */
export function readerProgram(code) {
  return `import sys;sys.argv[0]='read_session';exec(${code})`;
}

/** A `python3 -c` program that runs the reader once per argument list, in one process for all of a machine's agents. */
export function batchProgram(code) {
  return [
    "import base64,io,json,sys",
    `code=${code}`,
    "for argv in json.loads(base64.b64decode(sys.argv[1]).decode('utf-8')):",
    "  buf=io.StringIO(); real=sys.stdout; sys.stdout=buf",
    "  try:",
    "    sys.argv=['read_session']+argv; exec(code,{'__name__':'read_session'})",
    "  except SystemExit: pass",
    "  except Exception as e: buf=io.StringIO(); buf.write('ERROR|'+repr(e)+'\\n')",
    "  finally: sys.stdout=real",
    `  sys.stdout.write(${JSON.stringify(SPLIT)}+'\\n'+buf.getvalue())`,
  ].join("\n");
}

/** A batch run's output, split into each session's own (in the order they were asked for). */
export function splitBatch(stdout) {
  return stdout.split(new RegExp(SPLIT + "\\r?\\n")).slice(1);
}
