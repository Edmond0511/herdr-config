/** "claude-opus-5-5" as "Opus 5.5"; other models as they're named. */
export function modelName(id) {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(String(id ?? ""));
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : String(id ?? "");
}

/** 80341 as "80k", 1250000 as "1.25M", 1000000 as "1M". */
export function tokens(n) {
  if (n >= 1e6) return `${+(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/** The same model, whether one id carries the gateway's `[1m]` context suffix or not. */
export function sameModel(a, b) {
  if (!a || !b) return false;
  const bare = (id) => String(id).replace(/\[[^\]]*\]$/, "");
  return a === b || bare(a) === bare(b);
}

/**
 * { model, models, effort, efforts, mode, context, fast } (each null or empty when unknown):
 *   model { id, name }; models [{ id, name, switchTo, efforts? }] (switchTo: what the switch command names it);
 *   mode { key, text }; context { used, window?, share? }.
 */
export function runsWith(meta, harness = {}) {
  meta = meta ?? {};
  const listed = (harness.models ?? meta.models ?? []).map(m => ({ id: m.id, name: m.name ?? modelName(m.id), switchTo: m.alias ?? m.id, efforts: m.efforts, window: m.window }));
  const plain = s => String(s ?? "").toLowerCase().replace(/\s*\(.*?\)\s*/g, "").replace(/^claude\s+/, "").trim();
  // A /model typed in the terminal says its model before any reply does.
  const said = meta.model_named ? listed.find(m => plain(m.name) === plain(meta.model_named)) : null;
  const current = said ?? (meta.model ? listed.find(m => sameModel(m.id, meta.model)) : null);
  const model = said ? { id: said.id, name: said.name } : meta.model ? { id: meta.model, name: current?.name ?? modelName(meta.model) } : null;
  const efforts = harness.efforts ?? current?.efforts ?? [];
  const window = Number.isFinite(meta.window) && meta.window > 0 ? meta.window : current?.window ?? null;
  const used = Number.isFinite(meta.context) && meta.context > 0 ? meta.context : null;
  return {
    model,
    models: listed,
    effort: meta.effort ?? null,
    efforts,
    mode: meta.mode ? { key: meta.mode, text: harness.modes?.[meta.mode] ?? meta.mode } : null,
    fast: meta.fast === true,
    context: used == null ? null : { used, window, share: window ? Math.min(100, Math.round(100 * used / window)) : null },
  };
}

/**
 * The line that switches `what` ("model" or "effort"), its {model} and {effort} filled in; null when the harness can't.
 */
export function switchCommand(harness, what, values) {
  const pattern = harness?.switching?.[what];
  if (!pattern) return null;
  return pattern.replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? "");
}
