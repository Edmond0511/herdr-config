import { hash } from "../hash.js";

export const KINDS = {
  shell:  { icon: "terminal",    label: "Ran",     one: "command",  many: "commands" },
  read:   { icon: "file-text",   label: "Read",    one: "file",     many: "files" },
  edit:   { icon: "square-pen",  label: "Edited",  one: "file",     many: "files" },
  search: { icon: "search",      label: "Searched", one: "pattern", many: "patterns" },
  web:    { icon: "globe",       label: "Searched the web", one: "", many: "" },
  image:  { icon: "image",       label: "Viewed",  one: "image",    many: "images" },
  agent:  { icon: "layers",      label: "Ran",     one: "agent",    many: "agents" },
  todo:   { icon: "circle-check", label: "Updated the to-do list", one: "", many: "" },
  other:  { icon: "settings",    label: "Used",    one: "tool",     many: "tools" },
};
export const STEP = { think: "Thought", say: "Said", shell: "Bash", read: "Read", edit: "Edit", search: "Search", web: "Web", image: "View", agent: "Agent", todo: "Todos", other: "Tool" };

/** A group of steps in a few words: "Ran 2 commands, edited main.js". */
export function summary(steps) {
  const calls = steps.filter(c => c.k !== "think" && c.k !== "say");
  if (!calls.length) return "Thought process";
  const order = [], counts = {}, files = {};
  for (const c of calls) {
    if (!(c.k in counts)) { order.push(c.k); counts[c.k] = 0; files[c.k] = new Set(); }
    counts[c.k]++;
    if (c.k === "edit") for (const f of (c.d || "").split(", ").filter(Boolean)) files.edit.add(f);
  }
  const parts = order.map(k => {
    const kind = KINDS[k] ?? KINDS.other, n = k === "edit" ? Math.max(1, files.edit.size) : counts[k];
    if (!kind.one) return kind.label;
    if (k === "shell") {
      const names = [...new Set(calls.filter(c => c.k === "shell").flatMap(c => commandNames(c.d)))];
      if (names.length) return `${kind.label} ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`;
    }
    if (n === 1 && calls.length === 1 && calls[0].d && k !== "shell") return `${kind.label} ${calls[0].d}`;
    return `${kind.label} ${n} ${n === 1 ? kind.one : kind.many}`;
  });
  const text = parts.join(", ");
  return parts.length ? text[0].toUpperCase() + text.slice(1).replace(/, (\w)/g, (_m, c) => `, ${c.toLowerCase()}`) : "";
}

// Words after a program that name what it did: `git push`, `gh pr create`, `npm run build`, `cargo test`.
const SUBCOMMANDS = /^(git|gh|npm|pnpm|yarn|bun|cargo|go|docker|kubectl|hc|herdr-app|todo|brew|make|uv|pip|poetry|terraform|aws)$/;
// Programs that only look at or move things: left out of the title while something else ran.
const SKIP = /^(cd|echo|printf|true|false|sleep|export|set|test|\[|for|while|until|if|fi|done|esac|case|then|else|do)$/;
const QUIET = /^(ls|cat|head|tail|wc|grep|rg|sed|awk|tr|sort|uniq|cut|xargs|tee|test|\[|mkdir|rm|cp|mv|which|pwd|python3?|node|jq|find)$/;

/** The programs a shell command ran, as a title says them: "git commit", "gh pr create", "npm test". */
export function commandNames(cmd) {
  const out = [], quiet = [];
  // Only the command's first line counts (a heredoc's body isn't commands), split at && || ; |.
  // Only the command itself counts, not a heredoc's body (the reader may have joined its lines with spaces).
  const head = String(cmd || "").split(/\n/)[0].split(/<<-?\s*['"]?\w+['"]?/)[0];
  for (let part of head.split(/&&|\|\||;|\|/)) {
    // `X=$(mktemp -d)` ran mktemp: what's inside a command substitution counts, the assignment doesn't.
    part = part.trim().replace(/^\w+=["']?\$\(/, "").replace(/^\$\(/, "").replace(/^\(+/, "").replace(/^(?:\w+=\S*\s+)+/, "").replace(/^(?:(?:do|then|else|sudo|env|time|command|exec)\s+)+/, "");
    const words = part.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    if (!words.length) continue;
    const prog = words[0].split("/").pop();
    if (!/^[\w.+-]+$/.test(prog) || prog.startsWith("-")) continue;
    let name = prog;
    if (SUBCOMMANDS.test(prog)) {
      const rest = words.slice(1).filter((w, i, a) => !w.startsWith("-") && !(i > 0 && /^-[Cc]$/.test(a[i - 1])));
      if (rest[0] && /^[a-z][\w-]*$/.test(rest[0])) {
        name += ` ${rest[0]}`;
        if ((prog === "gh" || prog === "npm" && rest[0] === "run" || prog === "hc" && rest[0] === "machine") && rest[1] && /^[a-z][\w:-]*$/.test(rest[1])) name += ` ${rest[1]}`;
      }
    }
    if (SKIP.test(prog)) continue;
    (QUIET.test(prog) || name === "git add" ? quiet : out).push(name);
  }
  return out.length ? out : quiet.slice(0, 1);
}

/** The rows without the message the agent handed back (Claude Code, stopped before answering). */
export function withoutRetracted(messages, retracted) {
  if (!retracted) return { rows: messages, retracted: null };
  let last = messages.length - 1;
  while (last >= 0 && messages[last].kind !== "message") last--;
  const m = messages[last];
  if (!m || m.role !== "user" || m.text.trim() !== retracted.trim() || last !== messages.length - 1) return { rows: messages, retracted: null };
  return { rows: messages.slice(0, last), retracted };
}

/** Folds each run of tool calls and thoughts into one group of steps, in order. */
export function foldActivity(messages) {
  const out = [];
  for (const m of messages) {
    if (m.kind !== "tools" && m.kind !== "reasoning") { out.push(m); continue; }
    if (m.kind === "reasoning" && !m.text?.trim()) continue;
    let group = out[out.length - 1];
    if (group?.kind !== "tools") { group = { kind: "tools", calls: [] }; out.push(group); }
    if (m.kind === "reasoning") group.calls.push({ k: "think", d: "", o: m.text });
    else group.calls.push(...m.calls);
  }
  return out;
}

/** A short line the agent wrote between two runs of steps ("Now the reader."): at most two lines, no code. */
const NARRATION_CHARS = 280;
const narration = m => m?.kind === "message" && m.role !== "user" && Boolean(m.text?.trim()) && m.text.length <= NARRATION_CHARS
  && !m.text.includes("```") && !m.images?.length && m.text.split("\n").filter(l => l.trim()).length <= 2;

/**
 * Folds each short line the agent wrote between two groups of steps into one group: the line becomes a "say" step, so a
 * turn of "Let me check X" / steps / "Now Y" / steps reads as one line until opened. The reply's last words, and any
 * longer text, stay messages of their own. New rows, so the session's own rows are left as they were.
 */
export function foldNarration(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i], prev = out[out.length - 1], next = rows[i + 1];
    if (prev?.kind === "tools" && next?.kind === "tools" && narration(m)) {
      out[out.length - 1] = { kind: "tools", calls: [...prev.calls, { k: "say", d: "", o: m.text.trim() }, ...next.calls] };
      i++;
      continue;
    }
    out.push(m);
  }
  return out;
}

/** A web call's address (WebFetch) or null (a WebSearch's query). */
export const webUrl = c => (/^https?:\/\//i.test(c?.d ?? "") ? c.d : null);

/**
 * After each group of steps, a row of its web pages (each fetch and search once), shown whether the group is open or
 * not. Sub-agents get their cards from model/runs.js (withAgentCards).
 */
export function withExtras(rows) {
  return rows.flatMap(m => {
    if (m.kind !== "tools") return [m];
    const seen = new Set(), web = [];
    for (const c of m.calls) if (c.k === "web" && c.d && !seen.has(c.d)) { seen.add(c.d); web.push(c); }
    return web.length ? [m, { kind: "web", calls: web }] : [m];
  });
}

export const OUTPUT_LINES = 6, OUTPUT_CHARS = 700, THOUGHT_CHARS = 360, THOUGHT_LINES = 4;

/** A step's text: all of it when `open`, else a preview of a few lines, and whether anything was left out. */
export function stepText(c, open) {
  const text = (c.o || "").replace(/\s+$/, "").replace(/^\n+/, "");
  if (open || !text) return { text, more: false };
  if (c.k === "think") {
    const lines = text.split("\n");
    if (text.length <= THOUGHT_CHARS && lines.length <= THOUGHT_LINES) return { text, more: false };
    let cut = lines.slice(0, THOUGHT_LINES).join("\n").slice(0, THOUGHT_CHARS);
    const space = cut.lastIndexOf(" ");
    if (space > THOUGHT_CHARS * 0.6) cut = cut.slice(0, space);
    return { text: cut.replace(/[\s,;:.]+$/, "") + " \u2026", more: true };
  }
  const lines = text.split("\n");
  const shown = lines.slice(0, OUTPUT_LINES).join("\n");
  if (lines.length <= OUTPUT_LINES && shown.length <= OUTPUT_CHARS) return { text, more: false };
  return { text: shown.slice(0, OUTPUT_CHARS).replace(/\s+$/, "") + "\n\u2026", more: true, hidden: lines.length - Math.min(lines.length, OUTPUT_LINES) };
}

/**
 * Whether a step opens to anything: more output than its preview, or an edit's diff (the reader keeps an edit's old and
 * new text in `diff` or `new`, so the chat can draw what changed).
 */
export function stepHasBody(c) {
  if (stepText(c, false).more) return true;
  if (Array.isArray(c?.diff)) return c.diff.some(h => String(h?.a ?? "") !== String(h?.b ?? ""));
  return typeof c?.new === "string" && c.new !== "";
}

/** An opened group's steps, as rows of their own below its title. */
export function stepRows(group) {
  return group.calls.map((c, j) => ({ kind: "step", call: c, last: j === group.calls.length - 1, key: `${group.key}/${j}.${callDigest(c)}` }));
}

const DIGESTS = new WeakMap();
const CALL_DIGESTS = new WeakMap();
export const CALL_SOURCE = new WeakMap();
const sample = s => s.length > 512 ? `${s.length}:${s.slice(0, 256)}:${s.slice(-256)}` : s;

/** A tool call's digest: its input once per call, plus its output's size and end, which arrive later. */
function callDigest(c) {
  const source = CALL_SOURCE.get(c) ?? c;
  let base = CALL_DIGESTS.get(source);
  if (base === undefined) {
    base = hash(JSON.stringify(source, (k, v) => k === "o" ? undefined : typeof v === "string" ? sample(v) : v));
    CALL_DIGESTS.set(source, base);
  }
  const o = typeof c.o === "string" ? c.o : "";
  return `${base}.${o.length}.${hash(o.slice(-64))}`;
}

/** A row's content digest, computed once per row object. */
function digest(m) {
  let d = DIGESTS.get(m);
  if (d === undefined) {
    d = m.kind === "compact" ? hash(String(m.id)) : m.text != null ? hash(sample(m.text) + (m.images ?? []).join("|") + (m.stats ? JSON.stringify(m.stats) : "") + (m.at ? `@${m.at}` : "")) : hash((m.calls ?? []).map(callDigest).join("|"));
    DIGESTS.set(m, d);
  }
  return d;
}

export function keyRows(rows) {
  const seen = {};
  for (const m of rows) {
    const base = `${m.kind}-${m.role ?? ""}-${digest(m)}`;
    seen[base] = (seen[base] ?? 0) + 1;
    m.key = `${base}-${seen[base]}`;
  }
  rows.forEach((m, i) => {
    const mine = r => (r?.kind === "message" && r.role === "user") || Boolean(r?.prompt);
    const prev = rows[i - 1], user = mine(m);
    const prevUser = mine(prev);
    m.turnGap = Boolean(prev) && m.kind !== "note" && (user ? !prevUser : prevUser);
    if (m.turnGap) m.key += "-g";
  });
  return rows;
}

/** An assistant message split around its fenced code blocks: text, a code row, text, … (null when it has none). */
export function splitCode(text) {
  const parts = text.split(/```([^\n`]*)\n([\s\S]*?)```/g);
  if (parts.length === 1) return null;
  const out = [];
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]?.trim()) out.push({ kind: "text", text: parts[i].trim() });
    if (i + 2 < parts.length) out.push({ kind: "code", lang: parts[i + 1]?.trim() || "", text: parts[i + 2].replace(/\n$/, "") });
  }
  return out;
}

/**
 * The rows with a copy row after each agent response (the run of rows up to the next message from the person; the one
 * still being written gets none, so no empty band sits between the conversation and the working line over the reply
 * box), and one after each of the person's messages (`prompt`, drawn at the right, under its bubble). A turn's "stats"
 * row (see TurnClock) goes onto its response's copy row, which shows it.
 */
export function withCopyRows(rows, working) {
  const out = [];
  let texts = [], stats = null, edits = new Map(), prompt = "";
  const close = last => {
    if (texts.length && !(last && working)) {
      out.push({ kind: "copy", text: texts.join("\n\n"), ...(stats ? { stats } : {}) });
      if (edits.size) out.push({ kind: "files", files: [...edits.values()], prompt });
    }
    texts = []; stats = null; edits = new Map();
  };
  for (const m of rows) {
    if (m.kind === "stats") { stats = { secs: m.secs, out: m.out, tps: m.tps }; continue; }
    if (m.kind === "tools") for (const c of m.calls ?? []) {
      if (c.k !== "edit" || !(c.p || c.d)) continue;
      const key = c.p || c.d, e = edits.get(key) ?? { path: key, name: c.d || key.split("/").pop(), add: 0, del: 0, hunks: [] };
      const n = editCounts(c);
      e.add += n.add; e.del += n.del;
      if (c.new != null) e.hunks.push({ a: "", b: c.new, whole: true });
      else for (const h of c.diff ?? []) e.hunks.push({ a: h.a ?? "", b: h.b ?? "" });
      if (c.more) e.more = (e.more ?? 0) + c.more;
      edits.set(key, e);
    }
    if (m.kind === "message" && m.role === "user") {
      close(false); out.push(m);
      prompt = String(m.text ?? "").trim().slice(0, 300);
      if (m.text?.trim()) out.push({ kind: "copy", text: m.text.trim(), prompt: true, ...(m.at ? { at: m.at } : {}) });
      continue;
    }
    if (m.kind === "message" && m.text?.trim()) texts.push(m.text.trim());
    out.push(m);
  }
  close(true);
  return out;
}

/** Lines an edit call adds and removes: a Write counts its new text; a hunk counts the lines not on both sides. */
export function editCounts(c) {
  const lines = x => (x ? String(x).replace(/\n$/, "").split("\n") : []);
  if (c.new != null) return { add: lines(c.new).length, del: 0 };
  let add = 0, del = 0;
  for (const h of c.diff ?? []) {
    const a = lines(h.a), b = lines(h.b), left = new Map();
    for (const l of a) left.set(l, (left.get(l) ?? 0) + 1);
    for (const l of b) { const n = left.get(l) ?? 0; if (n > 0) left.set(l, n - 1); else add++; }
    for (const n of left.values()) del += n;
  }
  return { add, del };
}
