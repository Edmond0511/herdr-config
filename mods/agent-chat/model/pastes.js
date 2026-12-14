// Long pastes in the reply box, folded as Claude Code's own input does: the box holds "[Pasted text #1 +42 lines]" and
// the text itself is kept aside (per chat session) until the message is sent, when each token is put back as its text.

const MIN_LINES = 5;     // a paste this many lines or more is folded
const MIN_CHARS = 800;   // so is a long single block

const TOKEN = /\[Pasted text #(\d+)(?: \+\d+ lines| \d+ chars)\]/g;

const norm = s => String(s ?? "").replace(/\r\n?/g, "\n");
export const lineCount = text => norm(text).split("\n").length;

/** Whether a paste is long enough to fold. */
export function foldable(text) {
  const s = norm(text);
  return s.trim().length > 0 && (lineCount(s) >= MIN_LINES || s.length >= MIN_CHARS);
}

/** The box's stand-in for paste `n`: how Claude Code writes it. */
export function tokenFor(n, text) {
  const lines = lineCount(text);
  return lines > 1 ? `[Pasted text #${n} +${lines} lines]` : `[Pasted text #${n} ${norm(text).length} chars]`;
}

/**
 * What an edit inserted, from the box's value before and after: the changed span in `next` as { start, end, text },
 * or null when nothing was added.
 */
export function inserted(prev, next) {
  let a = 0;
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++;
  let b = 0;
  while (b < prev.length - a && b < next.length - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  const end = next.length - b;
  return end > a ? { start: a, end, text: next.slice(a, end) } : null;
}

/** Whether `text` is the clipboard's text (as a textarea pastes it: line endings may differ, trailing space too). */
export function isClip(text, clip) {
  if (clip == null) return false;
  const a = norm(text), c = norm(clip);
  return a === c || a.trimEnd() === c.trimEnd();
}

/** The numbers of the pastes `text` still refers to, in order. */
export function referenced(text) {
  return [...String(text ?? "").matchAll(TOKEN)].map(m => Number(m[1]));
}

/** `text` with each token whose paste is in `pastes` (a Map of number → text) put back as that text. */
export function expand(text, pastes) {
  if (!pastes?.size) return text;
  return String(text ?? "").replace(TOKEN, (whole, n) => (pastes.has(Number(n)) ? pastes.get(Number(n)) : whole));
}

/** The first token for paste `n` in `text`, as { start, end }, or null. */
export function tokenAt(text, n) {
  for (const m of String(text ?? "").matchAll(TOKEN)) if (Number(m[1]) === n) return { start: m.index, end: m.index + m[0].length };
  return null;
}

// Sent pastes, so the message's bubble can fold them too: the log has the message's full text, so each paste is
// remembered by a fingerprint (its start, end and length; never the whole text) per chat session, in shared state.
const SENT_KEY = "herdr-chat.sent-pastes", EDGE = 120, PER_SESSION = 40, SESSIONS = 60;

/** A paste's fingerprint: enough to find it in a message again. */
export function sentRecord(text) {
  const s = norm(text).trim();
  return { head: s.slice(0, EDGE), tail: s.slice(-EDGE), chars: s.length, lines: lineCount(s) };
}

/** Remembers the pastes just sent from session `key`'s box. */
export function recordSent(key, texts, shared, setShared) {
  if (!key || !texts.length) return;
  const all = { ...(shared(SENT_KEY) ?? {}) };
  const list = [...(all[key] ?? []), ...texts.map(sentRecord)].slice(-PER_SESSION);
  delete all[key];
  all[key] = list;
  for (const old of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - SESSIONS))) delete all[old];
  setShared(SENT_KEY, all);
}

/** Session `key`'s sent paste fingerprints. */
export function sentPastes(key, shared) {
  return (key && (shared(SENT_KEY) ?? {})[key]) || [];
}

/** `s` without its whitespace, and where each kept character was in `s`. */
function squeeze(s) {
  let out = "";
  const at = [];
  for (let i = 0; i < s.length; i++) if (!/\s/.test(s[i])) { out += s[i]; at.push(i); }
  return { out, at };
}
const bare = s => s.replace(/\s+/g, "");

/**
 * A sent message split around the pastes it carries: [{ text } | { paste, lines }] in order, or null when it has none.
 * Matched with whitespace ignored: the chat's reader squeezes runs of spaces (readers/common.py), and the agent may
 * change line endings, so the logged text is rarely the paste byte for byte.
 */
export function splitSent(text, records) {
  if (!records?.length || !text) return null;
  const s = norm(text), q = squeeze(s), spans = [];
  for (const r of records) {
    const head = bare(r?.head ?? ""), tail = bare(r?.tail ?? "");
    if (!head || !tail || !(r.chars > 0)) continue;
    for (let from = 0; ;) {
      const i = q.out.indexOf(head, from);
      if (i < 0) break;
      // The tail's first match at or after the head that keeps the span no longer than the paste itself.
      const j = q.out.indexOf(tail, i), hit = j >= 0 && j + tail.length - i <= r.chars ? j : null;
      if (hit == null) { from = i + 1; continue; }
      const start = q.at[i], end = q.at[hit + tail.length - 1] + 1;
      spans.push({ start, end, lines: r.lines });
      from = hit + tail.length;
    }
  }
  if (!spans.length) return null;
  spans.sort((a, b) => a.start - b.start);
  const out = [];
  let at = 0;
  for (const sp of spans) {
    if (sp.start < at) continue;   // overlaps one already taken
    if (sp.start > at) out.push({ text: s.slice(at, sp.start) });
    out.push({ paste: s.slice(sp.start, sp.end), lines: sp.lines });
    at = sp.end;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}
