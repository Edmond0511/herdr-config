// A routed turn's receipt, as the lead writes it at the end of its answer (the route skill asks for it):
//
//   Receipt (r-mx2sfyla-ckrx)
//   - #research: four scouts (Explore → `agent-router:scout`, Haiku 5.5) on privacy, … Out came …
//   - #review: one `agent-router:reviewer` (Opus 5.5) over the diff … I fixed what it confirmed.
//   - Deviations:
//     - The brief listed no scout questions, so I chose four.
//
// splitReceipt() cuts it out of the message so the chat can draw it as a card (ui/receipt.js); parseReceipt() reads it.
// No herdr imports: node can test it.

const HEAD = /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*|__)?Receipt[ \t]*\(?[ \t]*(r-[a-z0-9-]+)[ \t]*\)?(?:\*\*|__)?[ \t]*:?[ \t]*$/im;
const ITEM = /^([ \t]*)[-*+][ \t]+(.*)$/;
const MODEL = /\b(Haiku|Sonnet|Opus|Fable)[ \t]+\d+(?:\.\d+)?\b/g;
const NONE = /^(none|no deviations?|nothing)\.?$/i;

/** A bold item label made plain, whether the colon sits inside the bold ("**Deviations:**") or after it ("**#ux**:"). */
const unbold = s => String(s ?? "").replace(/^(\*\*|__)([^*_\n]{1,60}?):\1[ \t]*/, "$2: ").replace(/^(\*\*|__)([^*_\n]{1,60}?)\1[ \t]*:[ \t]*/, "$2: ").trim();

/** Model display names a line mentions ("Haiku 5.5", "Opus 5.5"), each once, in order. */
export const modelsIn = s => [...new Set(String(s ?? "").match(MODEL) ?? [])];

/**
 * The message's text around its receipt: [{ kind: "text", text }, { kind: "receipt", text, receipt }, …], or null when
 * it has none. The receipt runs from its "Receipt (r-…)" line through the list under it (blank lines inside it
 * included) and stops at the first line that isn't part of the list. A receipt inside a code fence is left alone.
 */
export function splitReceipt(text) {
  const s = String(text ?? "");
  if (!/Receipt/i.test(s)) return null;
  const lines = s.split("\n");
  let fence = false, head = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { fence = !fence; continue; }
    if (!fence && HEAD.test(lines[i])) { head = i; break; }
  }
  if (head < 0) return null;
  let end = head + 1, seen = false;
  for (let i = head + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) { if (seen) { end = i + 1; continue; } else continue; }
    if (ITEM.test(l) || (seen && /^[ \t]{2,}\S/.test(l))) { seen = true; end = i + 1; continue; }
    break;
  }
  if (!seen) return null;
  while (end > head + 1 && !lines[end - 1].trim()) end--;
  const block = lines.slice(head, end).join("\n");
  const receipt = parseReceipt(block);
  if (!receipt) return null;
  const before = lines.slice(0, head).join("\n").replace(/\s+$/, ""), after = lines.slice(end).join("\n").replace(/^\s*\n/, "");
  return [
    ...(before.trim() ? [{ kind: "text", text: before }] : []),
    { kind: "receipt", text: block, receipt },
    ...(after.trim() ? [{ kind: "text", text: after }] : []),
  ];
}

/**
 * A receipt's parts:
 *   id           the route id
 *   stages       [{ tag: "research", text, models: ["Haiku 5.5"] }]: one per "- #tag: …" line (text is Markdown)
 *   deviations   ["…"]: the "Deviations:" item's sub-items, or its inline text; [] when none
 *   notes        [{ label, text, items }]: any other item ("Open questions: …", "Decide: …"), label "" when it has none
 * null when there is no "Receipt (r-…)" line.
 */
export function parseReceipt(text) {
  const lines = String(text ?? "").split("\n");
  const at = lines.findIndex(l => HEAD.test(l));
  if (at < 0) return null;
  const id = HEAD.exec(lines[at])[1];
  // Top-level items with their sub-items; a wrapped line joins the item above it.
  const items = [];
  let base = null;
  for (const l of lines.slice(at + 1)) {
    if (!l.trim()) continue;
    const m = ITEM.exec(l);
    if (m) {
      const indent = m[1].replace(/\t/g, "  ").length;
      base ??= indent;
      if (indent <= base || !items.length) items.push({ text: m[2].trim(), subs: [] });
      else items[items.length - 1].subs.push(m[2].trim());
    } else if (items.length) {
      const last = items[items.length - 1];
      if (last.subs.length) last.subs[last.subs.length - 1] += ` ${l.trim()}`; else last.text += ` ${l.trim()}`;
    }
  }
  const stages = [], deviations = [], notes = [];
  for (const raw of items) {
    const it = { text: unbold(raw.text), subs: raw.subs.map(unbold) };
    const stage = /^(?:\*\*)?#([\w-]+)(?:\*\*)?[ \t]*[:—–-][ \t]*([\s\S]*)$/.exec(it.text);
    if (stage) {
      const body = [stage[2].trim(), ...it.subs.map(x => `- ${x}`)].filter(Boolean).join("\n");
      stages.push({ tag: stage[1], text: body, models: modelsIn(body) });
      continue;
    }
    const labelled = /^(?:\*\*)?([^:*]{1,40}?)(?:\*\*)?[ \t]*:[ \t]*([\s\S]*)$/.exec(it.text);
    const label = labelled ? labelled[1].trim() : "", rest = labelled ? labelled[2].trim() : it.text;
    if (/^deviations?$/i.test(label)) {
      for (const x of [rest, ...it.subs]) if (x && !NONE.test(x)) deviations.push(x);
      continue;
    }
    notes.push({ label, text: rest, items: it.subs });
  }
  return { id, stages, deviations, notes };
}
