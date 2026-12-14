// What a blocked (or asking) agent is waiting on, so the chat can draw a card made for it: a permission to grant, a
// question to answer, an error to retry, or a screen it can't read. Pure: the card and main.js share one answer.

import { describeError } from "./api-error.js";

const RULEISH = /^[\s─━═╌┄┈╍┉\-_╭╮╰╯┌┐└┘├┤┬┴┼│┃|]*$/;
const BOX_TOP = /^\s*[╭┌][─━]+[╮┐]\s*$/;
const RULE = /^\s*[─━═]{8,}\s*$/;
const INPUT = /^\s*[│┃]?\s*[>❯›]\s?/;
const NOISE = [
  /\[\s*⇄\s*\]/, /\bActivity\s+\d+\s+running\b/i, /◆◆/, /[░▒▓█]{2,}/, /\bTTL\s+\d+\s*[smh]\b/, /⏵⏵/,
  /shift\+tab to cycle/i, /\?\s+for shortcuts/i, /esc to interrupt/i, /\bcontext left\b/i, /^\s*\[hc\]/,
];
const ERROR = /API Error\b|Resend your message|overloaded_error|Request failed with status/i;
const RESEND = /\s*[·•-]?\s*Resend your message to try again\.?/i;
const YES = /^yes\b/i, NO = /^no\b/i;
const ALWAYS = /don'?t ask again|\balways\b|allow all|for (this|the) session|auto-?accept/i;

/**
 * A screen's text without what isn't the agent's: the input box at the bottom and everything under it (status lines),
 * box and rule lines, frame bars, and status-line noise. Blank runs collapse to one; none at the ends.
 */
export function cleanScreen(text) {
  let lines = String(text ?? "").replace(/ /g, " ").split("\n").filter(l => !l.startsWith("[hc]"));
  for (let i = lines.length - 1; i > 0 && i >= lines.length - 14; i--) {
    const above = lines[i - 1];
    if (INPUT.test(lines[i]) && (RULE.test(above) || BOX_TOP.test(above))) { lines = lines.slice(0, i - 1); break; }
  }
  const out = [];
  for (const raw of lines) {
    const line = raw.replace(/^\s*[│┃] ?/, " ").replace(/\s*[│┃]\s*$/, "").replace(/\s+$/, "");
    if (line.trim() && RULEISH.test(line)) continue;
    if (NOISE.some(re => re.test(line))) continue;
    if (!line.trim()) { if (out.length && out.at(-1) !== "") out.push(""); continue; }
    out.push(line);
  }
  while (out.at(-1) === "") out.pop();
  const indent = Math.min(...out.filter(Boolean).map(l => /^\s*/.exec(l)[0].length));
  return Number.isFinite(indent) && indent > 0 ? out.map(l => l.slice(indent)) : out;
}

/** The last index whose item passes, or -1. */
function lastIndex(list, test) {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i;
  return -1;
}

/** "provider_quota_exhausted" → "Provider quota exhausted". */
function humanCode(s) {
  const code = /\b([a-z]+(?:_[a-z]+){1,5})\b/.exec(s)?.[1];
  return code ? code.replace(/_/g, " ").replace(/^\w/, c => c.toUpperCase()) : "";
}

/** An API error near the bottom of a cleaned screen: { title, detail, retry, raw }, or null. */
export function errorOf(lines) {
  const tail = lines.slice(-14);
  const at = lastIndex(tail, l => ERROR.test(l));
  if (at < 0) return null;
  let start = at;
  if (!/API Error/i.test(tail[at])) { const lead = lastIndex(tail.slice(0, at), l => /API Error/i.test(l)); if (lead >= 0 && at - lead <= 4) start = lead; }
  const parts = [];
  for (let i = start; i < tail.length && tail[i] !== ""; i++) parts.push(tail[i].trim());
  const raw = parts.join(" ").replace(/^[⎿⏺●•✻*\s]+/, "").replace(RESEND, "").trim();
  const status = Number(/API Error:?\s*\(?\s*(\d{3})\b/i.exec(raw)?.[1]) || null;
  const kind = status === 429 ? "rate_limit" : status === 401 ? "authentication_failed" : status >= 500 ? "server_error" : /overloaded/i.test(raw) ? "server_error" : "unknown";
  const d = describeError({ kind, status, text: raw || "API Error" });
  const named = humanCode(d.detail);
  const title = named ? `${named}${status ? ` (${status})` : ""}` : d.title;
  return { title, detail: d.detail === raw ? d.detail.replace(/^API Error:?\s*/i, "") : d.detail, retry: d.retry, raw };
}

/** "Bash command" → "Allow Bash command?"; no header → "Allow this action?". */
function permissionTitle(header) {
  return header ? `Allow ${header.replace(/[.:?]+$/, "")}?` : "Allow this action?";
}

/** A Yes / Yes-always / No prompt as a permission: what it would do and which option each button picks. */
function permissionOf(q) {
  const opts = q.options;
  const usable = opts.map((o, i) => ({ o, i })).filter(({ o }) => !o.next && !o.hidden);
  const always = usable.find(({ o }) => YES.test(o.label) && ALWAYS.test(o.label))?.i
    ?? usable.find(({ o }) => ALWAYS.test(o.label) && !NO.test(o.label))?.i ?? (usable.length >= 3 ? usable[1].i : -1);
  const allow = usable.find(({ o, i }) => YES.test(o.label) && i !== always)?.i ?? usable[0]?.i ?? -1;
  const deny = usable.find(({ o, i }) => NO.test(o.label) && i !== allow && i !== always)?.i
    ?? usable.filter(({ i }) => i !== allow && i !== always).at(-1)?.i ?? -1;
  const lines = q.question.slice(0, -1);
  const header = lines.length && lines[0].length <= 40 && !/[.?!]$/.test(lines[0]) ? lines[0] : "";
  const body = header ? lines.slice(1) : lines;
  const prompt = q.question.at(-1) ?? "";
  const scope = always >= 0 ? opts[always].label.replace(/^yes,?\s*(and\s+)?/i, "").replace(/^\w/, c => c.toUpperCase()) : "";
  return {
    kind: "permission", header, title: permissionTitle(header), code: body.slice(0, 1), context: body.slice(1),
    prompt: /^do you want to (proceed|make this edit|create|allow)/i.test(prompt) ? "" : prompt,
    allow, always, deny, scope,
    extras: opts.map((_o, i) => i).filter(i => ![allow, always, deny].includes(i) && !opts[i].next),
  };
}

/** Whether a parsed prompt is shaped like a permission: Yes first, a No, nothing to tick, no steps. */
export function looksLikePermission(q) {
  return Boolean(q && !q.multi && !q.steps.length && q.options.length <= 5 && YES.test(q.options[0]?.label ?? "") && q.options.some(o => NO.test(o.label)));
}

/**
 * What the agent is waiting on, or null when no card shows:
 *   { kind: "permission", title, header, code[], context[], prompt, allow, always, deny, scope, extras[] }
 *   { kind: "question", multi, steps }
 *   { kind: "error", title, detail, retry, raw, lines[] }
 *   { kind: "unknown", excerpt[], lines[] }
 * `choices`: the parsed prompt (parsePrompt), `unread`: a prompt footer with choices that couldn't be read.
 */
export function askKind({ active, choices, unread, screenText }) {
  const status = active?.status;
  const q = status === "blocked" || status === "working" ? choices : null;
  if (q) return active?.kind === "permission" || looksLikePermission(q) ? permissionOf(q) : { kind: "question", multi: q.multi, steps: q.steps };
  if (status !== "blocked" && !unread) return null;
  const lines = cleanScreen(screenText);
  const error = !unread && status === "blocked" ? errorOf(lines) : null;
  if (error) return { kind: "error", ...error, lines };
  return { kind: "unknown", excerpt: lines.slice(-6), lines };
}
