// Dictated text (VoiceInk): its pastes carry a "com.VoiceInk.PasteSession" type on the clipboard, which a plain copy
// never has. The box marks those spans as dictated while drafting, and the sent message's bubble says so.
import { exec } from "herdr";

const SESSION_TYPE = "com.VoiceInk.PasteSession";
const PROBE = `ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.types.js.map(t => t.js).includes(${JSON.stringify(SESSION_TYPE)})`;

/** Whether the clipboard now holds a VoiceInk dictation paste (macOS; false elsewhere or if the check fails). */
export async function clipIsDictation() {
  try {
    const r = await exec("osascript", ["-l", "JavaScript", "-e", PROBE], { timeout: 3000 });
    return r.code === 0 && r.stdout.trim() === "true";
  } catch { return false; }
}

/**
 * Ranges ({ start, end } in the box's text) moved to follow an edit from `prev` to `next`: text typed inside one joins
 * it, an edit over one of its ends trims it, and one deleted whole is dropped.
 */
export function shiftRanges(ranges, prev, next) {
  if (!ranges.length || prev === next) return ranges;
  let a = 0;
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++;
  let b = 0;
  while (b < prev.length - a && b < next.length - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  const pe = prev.length - b, ne = next.length - b, delta = next.length - prev.length;
  const out = [];
  for (const r of ranges) {
    let { start, end } = r;
    if (end <= a) {}                                    // before the edit
    else if (start >= pe) { start += delta; end += delta; }   // after it
    else if (start < a && end > pe) end += delta;       // inside it
    else if (start < a) end = a;                        // over its end
    else if (end > pe) { start = ne; end += delta; }    // over its start
    else continue;                                      // all of it
    if (end > start) out.push({ ...r, start, end });
  }
  return out;
}

// Sent messages' dictated parts, per chat session in shared state: each message by a fingerprint of its text with
// whitespace left out (the log rarely keeps it byte for byte), and its dictated spans as offsets in that text.
const KEY = "herdr-chat.sent-voice", EDGE = 60, PER_SESSION = 40, SESSIONS = 60;
const bare = s => String(s ?? "").replace(/\r\n?/g, "\n").replace(/\s+/g, "");

/** `text` without whitespace, and where each kept character was in `text`. */
function squeeze(text) {
  let out = "";
  const at = [];
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i])) { out += text[i]; at.push(i); }
  return { out, at };
}

/** Remembers that `typed`, just sent from session `key`, has `pieces` (texts within it) dictated. */
export function recordVoice(key, typed, pieces, shared, setShared) {
  const whole = bare(typed);
  if (!key || !whole || !pieces.length) return;
  const spans = [];
  let from = 0;
  for (const p of pieces) {
    const b = bare(p);
    if (!b) continue;
    const i = whole.indexOf(b, from);
    if (i < 0) continue;
    spans.push([i, i + b.length]);
    from = i + b.length;
  }
  if (!spans.length) return;
  const all = { ...(shared(KEY) ?? {}) };
  const list = [...(all[key] ?? []), { head: whole.slice(0, EDGE), tail: whole.slice(-EDGE), chars: whole.length, spans }].slice(-PER_SESSION);
  delete all[key];
  all[key] = list;
  for (const old of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - SESSIONS))) delete all[old];
  setShared(KEY, all);
}

/** Session `key`'s sent dictation records. */
export function sentVoice(key, shared) {
  return (key && (shared(KEY) ?? {})[key]) || [];
}

/**
 * The dictated parts of a sent message: { spans: [{ start, end }] in `text` (line endings as "\n"), share: how much
 * of the message they are, 0..1 }, or null when none of it was dictated.
 */
export function voiceSpans(text, records) {
  if (!records?.length || !text) return null;
  const s = String(text).replace(/\r\n?/g, "\n"), q = squeeze(s);
  for (let k = records.length - 1; k >= 0; k--) {
    const r = records[k];
    if (!r?.head || !(r.chars > 0)) continue;
    const i = q.out.indexOf(r.head);
    if (i < 0 || !q.out.slice(i, i + r.chars).endsWith(r.tail)) continue;
    const spans = r.spans.filter(([a, b]) => b > a && i + b <= q.out.length)
      .map(([a, b]) => ({ start: q.at[i + a], end: q.at[i + b - 1] + 1 }));
    if (!spans.length) return null;
    const dictated = r.spans.reduce((n, [a, b]) => n + (b - a), 0);
    return { spans, share: Math.min(1, dictated / Math.max(1, q.out.length)) };
  }
  return null;
}
