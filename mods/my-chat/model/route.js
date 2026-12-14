// Route tags: what a prompt is about (#fix, #research, …), which model should lead it and which Agent Router roles
// get parts of it.
//
// A routed brief runs in the chat it's typed in: that chat's lead (a strong model) loads the route skill and hands the
// stages to cheaper, faster subagents. Each brief has a route id, which model/route_telemetry.py follows through the
// transcripts and Agent Router's records into route-telemetry.sqlite.
//
// The tags live in ~/.config/herdr-app/route-tags.json, written with the defaults below the first time it's missing.
// The roles' models are Agent Router's (/agent-models), read from ~/.claude/settings.json, for sessions it routes (a cvm
// profile with a gateway). Agent Router doesn't run on the others (claude.ai): there the brief names a model per role
// for the Agent tool, from route-roles.json's picks for that profile (loadPicks), else DEFAULT_PICKS.
import { appHome, home, readTextFile, writeTextFile, checking, exec } from "herdr";

export const MODELS = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", opus: "claude-opus-5-5", fable: "claude-fable-5-2" };
const RANK = { haiku: 1, sonnet: 2, fable: 2, opus: 3 };
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const ROLES = ["scout", "reviewer", "security", "task", "sonic"];
const AGENT = { scout: "agent-router:scout", reviewer: "agent-router:reviewer", security: "agent-router:security-reviewer", task: "agent-router:task", sonic: "agent-router:sonic" };
// Without Agent Router, Claude Code's own agent types do the same jobs.
const FALLBACK = { scout: "Explore", reviewer: "general-purpose", security: "general-purpose", task: "general-purpose", sonic: "general-purpose" };
const CONFIG_KEY = { scout: "scout", reviewer: "reviewer", security: "security_reviewer", task: "task", sonic: "sonic" };
export const ROLE_INFO = {
  scout: { name: "Scout", does: "read-only discovery" },
  reviewer: { name: "Reviewer", does: "code review" },
  security: { name: "Security", does: "vulnerability review" },
  task: { name: "Task", does: "delegated work" },
  sonic: { name: "Sonic", does: "mechanical edits" },
};
// One pass over the diff is enough: these never add up across tags.
const ONCE = new Set(["reviewer", "security"]);
const PLUGIN = "agent-router@agent-router-tools";

export const DEFAULT_TAGS = {
  read: {
    what: "Read and explain, no edits", color: "ansi6", lead: "sonnet", effort: "low", opens: "chat",
    words: ["explain", "what does", "walk me through", "summarise", "summarize"],
    roles: {}, fields: [],
    how: "Answer from the code. Make no edits.",
  },
  research: {
    what: "Each question goes to its own scout", color: "ansi4", lead: "sonnet", effort: "medium", opens: "chat", questions: true,
    words: ["why", "how does", "where", "investigate", "figure out", "find out", "look into", "trace"],
    roles: { scout: 1 }, fields: [],
    how: "Send one scout per question below, all in one message so they run in parallel, then work from their reports.",
  },
  fix: {
    what: "Small bug fix", color: "ansi1", lead: "sonnet", effort: "medium", opens: "chat", locate: true,
    words: ["bug", "bugs", "fix", "broken", "crash", "crashes", "regression", "not working", "doesn't work", "fails", "failing"],
    roles: { scout: 1 }, fields: ["Symptom", "Expected"],
    how: "Fix it yourself. If you don't know where the code is, send the scout to find it first.",
  },
  refactor: {
    what: "You plan it, sonic makes the edits", color: "ansi5", lead: "opus", effort: "high", opens: "chat",
    words: ["refactor", "rename", "extract", "split up", "clean up", "consolidate", "dedupe"],
    roles: { sonic: 2, reviewer: 1 }, fields: ["Scope"],
    how: "Plan the change yourself. Hand the mechanical edits to sonic in batches, each with the exact files and edits.",
  },
  perf: {
    what: "Measure, find the hot path, optimise", color: "ansi3", lead: "opus", effort: "high", opens: "chat",
    words: ["slow", "perf", "performance", "latency", "memory", "jank", "faster", "speed up", "optimise", "optimize"],
    roles: { scout: 1, reviewer: 1 }, fields: ["Metric", "Baseline", "Target"],
    how: "Measure a baseline first. Send the scout to map the hot path, optimise, then measure again.",
  },
  ux: {
    what: "UI variants side by side", color: "ansi2", lead: "opus", effort: "high", opens: "chat",
    words: ["ui", "ux", "design", "layout", "mockup", "mockups", "variants", "spacing", "styling"],
    roles: { scout: 1, task: 3 }, fields: ["Screens"],
    how: "Send the scout to list the existing components and styles, then build one variant per task agent, in parallel.",
  },
  review: {
    what: "A reviewer checks the diff", color: "ansi7", lead: "sonnet", effort: "low", opens: "chat",
    words: ["review", "diff", "pr", "code review"],
    roles: { reviewer: 1 }, fields: [],
    how: "When the work is done, send the reviewer over the diff (git diff) and fix what it confirms.",
  },
  security: {
    what: "Read-only vulnerability review", color: "blocked", lead: "sonnet", effort: "low", opens: "chat",
    words: ["security", "auth", "token", "tokens", "xss", "injection", "csrf", "secret", "secrets", "permissions", "vulnerability"],
    roles: { security: 1 }, fields: [],
    how: "When the work is done, send the security reviewer over the changed paths (read-only) and fix what it confirms.",
  },
};

const HELP = [
  "Route tags: suggested as you type in the agent chat (Tab accepts, # adds one).",
  "words: whole words or phrases that bring the tag up, any case. questions: true also picks up lines ending in ?, one scout each.",
  "opens: \"chat\" (every tag by default) runs the brief in the conversation you're in: its lead keeps its model, loads the route skill and hands the stages to the roles. \"tab\" starts a new tab on the lead model below instead; one tag that opens a tab makes the whole message open one.",
  "lead / effort: the model a new tab starts on (haiku, sonnet, opus, fable or an exact model id) and its effort (low, medium, high, xhigh, max). With several tags the strongest lead wins.",
  "roles: Agent Router roles that get parts of the work, with a count: scout, reviewer, security, task, sonic. Their models are set with /agent-models.",
  "locate: true drops this tag's scout when a questions tag already sends scouts. how: the instruction this stage gives the lead. fields: what the stage asks for (write 'Name: value' lines to fill one).",
  "color: a theme colour (ansi0 to ansi15, accent, blocked, working, done) or #rrggbb. Add your own tags the same way; \"off\": true hides one.",
];

export const tagsPath = () => `${appHome()}/route-tags.json`;

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

function compileTag(id, raw) {
  const words = (Array.isArray(raw.words) ? raw.words : []).filter(w => typeof w === "string" && w.trim()).map(w => w.trim().toLowerCase());
  const roles = {};
  for (const r of ROLES) roles[r] = Math.max(0, Math.min(8, Math.round(Number(raw.roles?.[r]) || 0)));
  return {
    id, what: String(raw.what ?? ""), color: String(raw.color ?? "accent"),
    lead: String(raw.lead ?? "sonnet"), effort: EFFORTS.includes(raw.effort) ? raw.effort : "medium",
    opens: raw.opens === "tab" ? "tab" : "chat",
    words, re: words.length ? new RegExp(`\\b(?:${words.map(esc).join("|")})\\b`, "i") : null,
    questions: raw.questions === true, locate: raw.locate === true,
    roles, fields: (Array.isArray(raw.fields) ? raw.fields : []).map(String), how: String(raw.how ?? ""),
  };
}

let tagCache = { text: null, value: null };

/**
 * The tags: { tags: {id: tag}, order: [ids], error }. Writes the defaults when the file is missing; a file that
 * doesn't parse keeps the last good tags (or the defaults) and says why in `error`.
 */
export async function loadTags() {
  const path = tagsPath();
  let text = await readTextFile(path).catch(() => null);
  if (text === null) {
    text = `${JSON.stringify({ _help: HELP, tags: DEFAULT_TAGS }, null, 2)}\n`;
    if (!checking()) await writeTextFile(path, text, null).catch(() => null);
  }
  if (text === tagCache.text && tagCache.value) return tagCache.value;
  let file;
  try { file = JSON.parse(text) ?? {}; }
  catch (e) {
    const base = tagCache.value ?? fromFile({ tags: DEFAULT_TAGS });
    return { ...base, error: `route-tags.json doesn't parse: ${String(e?.message ?? e)}` };
  }
  const value = fromFile(file);
  tagCache = { text, value };
  return value;
}

function fromFile(file) {
  const own = file?.tags && typeof file.tags === "object" ? file.tags : {};
  const ids = [...Object.keys(DEFAULT_TAGS), ...Object.keys(own).filter(id => !(id in DEFAULT_TAGS))];
  const tags = {}, order = [];
  for (const id of ids) {
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) continue;
    const raw = { ...(DEFAULT_TAGS[id] ?? {}), ...(own[id] ?? {}) };
    if (raw.off === true) continue;
    tags[id] = compileTag(id.toLowerCase(), raw);
    order.push(id.toLowerCase());
  }
  return { tags, order, error: null };
}

let claudeDirAsk = null;
/** Claude Code's config folder: $CLAUDE_CONFIG_DIR, else ~/.claude (asked of the shell once). */
export function claudeDir() {
  claudeDirAsk ??= exec("sh", ["-c", 'printf %s "${CLAUDE_CONFIG_DIR:-}"'])
    .then(r => r?.stdout?.trim() || `${home()}/.claude`, () => `${home()}/.claude`);
  return claudeDirAsk;
}

/** Agent Router's role models: { enabled, roles: { scout: { model, effort } … } } (model null when unset). */
export async function loadRoles() {
  const text = await readTextFile(`${await claudeDir()}/settings.json`).catch(() => null);
  let s = {};
  try { s = JSON.parse(text ?? "{}") ?? {}; } catch {}
  const cfg = s.pluginConfigs?.[PLUGIN];
  const o = cfg?.options ?? cfg ?? {};
  const roles = {};
  for (const r of ROLES) {
    const k = CONFIG_KEY[r], model = o[`${k}_model`], effort = o[`${k}_effort`];
    roles[r] = { model: typeof model === "string" && model.trim() ? model.trim() : null, effort: EFFORTS.includes(effort) ? effort : null };
  }
  return { enabled: s.enabledPlugins?.[PLUGIN] === true && ROLES.every(r => roles[r].model), roles };
}

/**
 * The role models for profiles Agent Router doesn't route (no gateway): the Agent tool only takes haiku, sonnet, opus
 * or fable there, each the family's newest. route-roles.json's `profiles.<name>` overrides any of them.
 */
export const DEFAULT_PICKS = { scout: "haiku", task: "sonnet", sonic: "haiku", reviewer: "opus", security: "opus" };

/** route-roles.json's picks: { <profile>: { <role>: model } }, only roles with a model the Agent tool can name. */
export async function loadPicks() {
  const text = await readTextFile(`${appHome()}/route-roles.json`).catch(() => null);
  let file = {};
  try { file = JSON.parse(text ?? "{}") ?? {}; } catch {}
  const out = {};
  for (const [name, roles] of Object.entries(file.profiles ?? {})) {
    if (!roles || typeof roles !== "object") continue;
    out[name] = Object.fromEntries(ROLES.filter(r => aliasOf(roles[r])).map(r => [r, aliasOf(roles[r])]));
  }
  return out;
}

/** The role models a session on `profile` gets when Agent Router isn't routing it: its picks over DEFAULT_PICKS. */
export function picksFor(picks, profile) {
  return { ...DEFAULT_PICKS, ...((profile && picks?.[profile]) || {}) };
}

/** Whether the /route skill is installed for Claude Code. */
export async function skillInstalled() {
  return (await readTextFile(`${await claudeDir()}/skills/route/SKILL.md`).catch(() => null)) !== null;
}

export const modelId = m => MODELS[String(m ?? "").toLowerCase()] ?? String(m ?? "");

/** "claude-sonnet-5-5" as "Sonnet 5.5"; other ids as they are. */
export function modelName(id) {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(modelId(id));
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : String(id ?? "");
}

const rankOf = m => RANK[Object.keys(MODELS).find(k => MODELS[k] === modelId(m)) ?? ""] ?? 2;

/** The tag's colour from the theme (a key such as "ansi4") or as written (#rrggbb). */
export function tagColor(t, tag) {
  const c = tag?.color ?? "accent";
  return t[c] ?? (/^#[0-9a-f]{6,8}$/i.test(c) ? c : t.accent);
}

/** The tags `text` brings up, in the order they first appear in it. */
export function detect(text, tags) {
  const s = String(text ?? "");
  const firstQuestion = s.split("\n").map(l => l.trim()).find(l => /\?$/.test(l));
  const found = [];
  for (const tag of Object.values(tags ?? {})) {
    let at = tag.re ? (tag.re.exec(s)?.index ?? -1) : -1;
    if (tag.questions && firstQuestion) { const q = s.indexOf(firstQuestion); if (at < 0 || q < at) at = q; }
    if (at >= 0) found.push({ id: tag.id, at });
  }
  return found.sort((a, b) => a.at - b.at).map(f => f.id);
}

/**
 * The tags written out in `text` as `#id` (anywhere, any case), in the order they appear. A `#…` still being typed at
 * the very end doesn't count yet: it may grow into another tag (#re → #research).
 */
export function typed(text, tags) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/(?:^|\s)#([a-z0-9][\w-]*)(?=[^\w-])/gi)) {
    const id = m[1].toLowerCase();
    if (tags?.[id] && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Which words bring each tag up in `text`: { id: ["layout", "design"] }, lower case, in the order they appear, each
 * once; "?" stands for a line ending in a question mark (a `questions` tag). Tags nothing in the text brings up are left out.
 */
export function matches(text, tags) {
  const s = String(text ?? ""), out = {};
  const asks = s.split("\n").some(l => /\?$/.test(l.trim()));
  for (const tag of Object.values(tags ?? {})) {
    const words = [];
    if (tag.re) {
      const re = new RegExp(tag.re.source, "gi");
      for (let m = re.exec(s); m; m = re.exec(s)) {
        const w = m[0].toLowerCase().replace(/\s+/g, " ");
        if (!words.includes(w)) words.push(w);
      }
    }
    if (tag.questions && asks) words.push("?");
    if (words.length) out[tag.id] = words;
  }
  return out;
}

/**
 * What became of each tag a message brought up, for the suggestion log: one { tag, words, outcome } per tag that was
 * suggested while it was written (`seen`: id → Set of words), accepted, dismissed or added from the # menu (`manual`).
 * outcome: "accepted" (Tab, a click, or the # menu for a tag the words bring up), "dismissed" (×), "ignored" (still
 * suggested when the message went), "faded" (its words were edited away), "added" (by hand, nothing brought it up),
 * "removed" (added by hand, then taken off: not a judgement on any suggestion).
 * `pending`: the tags still suggested at send; `found`: matches() of the text as sent.
 */
export function suggestionEvents({ seen, accepted, dismissed, manual, pending, found }) {
  const ids = [...new Set([...seen.keys(), ...accepted, ...dismissed, ...manual])];
  return ids.map(id => {
    const words = found[id] ?? [...(seen.get(id) ?? [])];
    const brought = seen.has(id) || Boolean(found[id]);
    const outcome = manual.has(id) && !brought ? (accepted.includes(id) ? "added" : "removed")
      : dismissed.includes(id) ? "dismissed" : accepted.includes(id) ? "accepted" : pending.includes(id) ? "ignored" : "faded";
    return { tag: id, words, outcome };
  });
}

/** What the text says beyond its tags: its lines, its questions, "Name: value" fields, a symptom and an expected result. */
export function analyse(text) {
  const lines = String(text ?? "").split("\n").map(l => l.trim()).filter(Boolean);
  const plain = l => l.replace(/^(?:[-*•]|\d+[.)])\s+/, "");
  const questions = lines.filter(l => /\?$/.test(l)).map(plain);
  const fields = {};
  for (const l of lines) { const m = /^([A-Za-z][\w ]{0,24}):\s+(.+)$/.exec(plain(l)); if (m) fields[m[1].trim().toLowerCase()] = m[2].trim(); }
  let expected = fields.expected ?? "";
  if (!expected) for (const l of lines) {
    if (/\?$/.test(l)) continue;
    const m = /\b(?:so that|so|should)\s+(.+)$/i.exec(l);
    if (m) { expected = m[1].replace(/[.!]+$/, ""); break; }
  }
  const symptom = fields.symptom ?? lines.map(plain).find(l => !/\?$/.test(l) && !/^(?:fix|review|refactor|expected)\b/i.test(l)) ?? "";
  return { lines, questions, fields, symptom, expected };
}

function fieldValue(name, a) {
  const key = name.toLowerCase();
  if (a.fields[key]) return a.fields[key];
  if (key === "symptom") return a.symptom;
  if (key === "expected") return a.expected;
  return "";
}

/**
 * The route for these tags: where it opens ("tab" when any tag opens one, else "chat", with the tags that asked for a
 * tab in `tabBy`), the lead a new tab starts on (the strongest model any tag asks for, then the highest effort;
 * `override` from the person wins), each tag's stage with its roles, and the role counts across the stages.
 */
export function plan(ids, tags, a = analyse(""), override = null) {
  const list = ids.filter(id => tags?.[id]);
  if (!list.length) return null;
  let best = null;
  for (const id of list) {
    const t = tags[id], score = rankOf(t.lead) * 10 + EFFORTS.indexOf(t.effort);
    if (!best || score > best.score) best = { score, model: t.lead, effort: t.effort, by: [id] };
    else if (score === best.score) best.by.push(id);
  }
  const lead = {
    model: modelId(override?.model ?? best.model), effort: override?.effort ?? best.effort,
    by: override?.model || override?.effort ? [] : best.by, own: Boolean(override?.model || override?.effort),
  };
  const asks = list.some(id => tags[id].questions);
  const counts = Object.fromEntries(ROLES.map(r => [r, 0]));
  const stages = list.map(id => {
    const t = tags[id], roles = { ...t.roles };
    if (t.questions && a.questions.length) roles.scout = a.questions.length;
    if (t.locate && asks) roles.scout = 0;
    for (const r of ROLES) {
      if (!roles[r]) continue;
      counts[r] = ONCE.has(r) ? 1 : r === "scout" ? counts[r] + roles[r] : Math.max(counts[r], roles[r]);
    }
    return { id, tag: t, roles, questions: t.questions ? a.questions : [], fields: t.fields.map(name => ({ name, value: fieldValue(name, a) })) };
  });
  const tabBy = list.filter(id => tags[id].opens === "tab");
  return { lead, opens: tabBy.length ? "tab" : "chat", tabBy, stages, counts, total: ROLES.reduce((n, r) => n + counts[r], 0) };
}

/** "2 scouts · reviewer": who the lead hands parts to. */
export function delegates(counts) {
  const out = [];
  if (counts.scout) out.push(counts.scout === 1 ? "scout" : `${counts.scout} scouts`);
  if (counts.task) out.push(counts.task === 1 ? "task" : `${counts.task} tasks`);
  if (counts.sonic) out.push(`${counts.sonic} sonic`);
  if (counts.reviewer) out.push("reviewer");
  if (counts.security) out.push("security");
  return out.join(" · ");
}

/** "Sonnet 5.5 · medium → 2 scouts · reviewer". */
export function summary(p) {
  if (!p) return "";
  const d = delegates(p.counts);
  return `${modelName(p.lead.model)} · ${p.lead.effort}${d ? ` → ${d}` : ""}`;
}

/** Where a route goes and who gets parts of it: "here → 2 scouts", or "new tab · Sonnet 5.5 · medium → scout". */
export function routeLine(p, where = p?.opens) {
  if (!p) return "";
  const d = delegates(p.counts);
  return where === "chat" ? `here${d ? ` → ${d}` : ""}` : `new tab · ${summary(p)}`;
}

/** A routed task's name: its first line, a few words of it. */
export function titleOf(text) {
  const first = String(text ?? "").trim().split("\n")[0].replace(/[#*`_>]/g, "").trim();
  const words = first.split(/\s+/).slice(0, 6).join(" ");
  return (words.length > 42 ? `${words.slice(0, 41)}…` : words) || "Routed task";
}

const rules = id => `Rules: dispatch every subagent listed (the independent ones in one message) and only the subagent types named ("general-purpose as reviewer" is subagent_type general-purpose doing the reviewer role). Where a role says "(model: X)" or "with model X", pass X as the Agent tool's model; an exact model id in parentheses is pinned by Agent Router, so pass no model there. Start each subagent's description with its role in brackets ([scout], [task], [sonic], [reviewer], [security]). Never set an Agent call's name (that makes a teammate on another model) and never fork. Don't do a scout's searching yourself first: work from the reports. Finish with "Receipt${id ? ` (${id})` : ""}": each stage, who ran it on which model, what came out.`;

/** A new route's id: "r-", the time in base 36 and four random characters; what route_telemetry.py finds it by. */
export function newRouteId() {
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
}

/** The Agent tool's name for a model (it takes haiku, sonnet, opus or fable, not exact ids), or null. */
export function aliasOf(model) {
  return /^claude-(haiku|sonnet|opus|fable)-/.exec(modelId(model))?.[1] ?? null;
}

/**
 * The message a routed task starts with: the task as written, then the route: its id, each stage, who runs it with
 * which subagent type (and model), its instruction, questions and fields; then `context` lines and the rules.
 * - `here`: for the conversation it's sent into, whose lead keeps its model and already knows where it is (no context).
 *   Text sent into a running chat arrives as a paste, which never runs a slash command, so the brief asks the lead to
 *   load the route skill itself (it's model-invocable for this) and carries the rules in case it can't.
 * - A new tab's starts with `/route` when the skill is installed (it is the launch prompt, so the skill runs).
 * - `routing` ("on", "off", "unknown"): whether Agent Router routes the session that runs it. Scouts and tasks are named
 *   Explore and general-purpose, which Agent Router turns into its scout and task roles. When it isn't routing, the
 *   Agent tool's own `model` picks the cheaper model instead (Claude Code would run them on the lead's), from the
 *   models the roles are set to; the reviewer, security reviewer and sonic exist only with Agent Router, so they get a
 *   general-purpose fallback on their role's model.
 * - `picks`: role → model for when Agent Router isn't routing (picksFor the session's profile); without them, the
 *   Agent Router role's own model where it names a family.
 * - `id`: the route id (newRouteId), for the telemetry.
 */
export function brief({ text, plan: p, roles, picks = null, context = [], skill = true, here = false, routing = roles?.enabled ? "on" : "off", id = null }) {
  const body = String(text ?? "").trim();
  if (!p) return body;
  const lines = body.split("\n");
  const slash = skill && !here;
  const out = [slash ? `/route ${lines[0]}` : lines[0], ...lines.slice(1)];
  const alias = r => aliasOf(picks?.[r]) ?? aliasOf(roles?.roles?.[r]?.model);
  const agentOf = r => {
    // "general-purpose as reviewer": the role stays readable for the lead, the card and the telemetry (role_of).
    const m = alias(r), asRole = FALLBACK[r] === "general-purpose" && r !== "task" ? ` as ${r}` : "";
    const native = `${FALLBACK[r]}${asRole}${m ? ` (model: ${m})` : ""}`;
    if (routing === "on") return r === "scout" || r === "task" ? FALLBACK[r] : AGENT[r];
    if (routing === "off" || r === "scout" || r === "task") return native;
    return `${AGENT[r]} (or ${FALLBACK[r]}${asRole}${m ? ` with model ${m}` : ""} if Agent Router refuses it here)`;
  };
  const modelOf = r => {
    const m = roles?.roles?.[r];
    return routing === "on" && m?.model ? ` (${m.model}${m.effort ? ` · ${m.effort}` : ""})` : "";
  };
  out.push("", "## Route");
  if (id) out.push(`Route id: ${id}${here && skill ? ` · load the route skill (Skill tool, skill "route") first, then run the stages below.` : ""}`);
  out.push(here
    ? "Lead: you, in this conversation, on the model it already runs on. Hand the stages below to the roles named."
    : `Lead: you, on ${p.lead.model} at ${p.lead.effort} effort.`);
  p.stages.forEach((s, i) => {
    const who = ROLES.filter(r => s.roles[r]).map(r => `${s.roles[r] > 1 && !ONCE.has(r) ? `${s.roles[r]} × ` : ""}${agentOf(r)}${modelOf(r)}`);
    out.push(`${i + 1}. #${s.id}: ${who.length ? `you + ${who.join(", ")}` : "you"}`);
    if (s.tag.how) out.push(`   ${s.tag.how}`);
    if (s.tag.locate && s.tag.roles.scout && !s.roles.scout) out.push("   The scouts above already cover where the code is: start from their reports.");
    for (const q of s.questions) out.push(`   - ${q}`);
    for (const f of s.fields) out.push(`   ${f.name}: ${f.value || "not given"}`);
  });
  if (context.length && !here) out.push("", "## Context", ...context.map(c => `- ${c}`));
  if (!slash) out.push("", rules(id));
  return out.join("\n");
}

const profileCache = {};

/** The cvm profile a new Claude starts on when nothing else picks one (~/.cvm/active-profile), or null. */
export async function activeProfile() {
  return (await readTextFile(`${home()}/.cvm/active-profile`).catch(() => null))?.trim() || null;
}

/**
 * Whether a cvm profile points Claude Code at a gateway (ANTHROPIC_BASE_URL in ~/.cvm/profiles/<name>.env): Agent
 * Router routes only such sessions. Only the variable's presence is read. Cached for half a minute.
 */
export async function profileRouted(name) {
  if (!name || !/^[\w.-]+$/.test(name)) return false;
  const hit = profileCache[name];
  if (hit && Date.now() - hit.at < 30000) return hit.on;
  const text = await readTextFile(`${home()}/.cvm/profiles/${name}.env`).catch(() => "");
  const on = /^\s*(?:export\s+)?ANTHROPIC_BASE_URL=\S/m.test(text ?? "");
  profileCache[name] = { at: Date.now(), on };
  return on;
}

const sessionCache = {};

/**
 * Whether Agent Router routes the running Claude Code session `id`, from its own record: sessions/<sha256(id)>/….json in
 * its data folder, written when the session starts and never changed afterwards. true or false; null without a record.
 * Truer than a terminal's herdr.claude-profile label, which names the last `claude` started in that terminal (a
 * `claude --help` run inside a session relabels it) rather than the profile the session itself started on.
 */
const MISS_TTL_MS = 60000;

export async function sessionRouted(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id ?? "")) return null;
  const hit = sessionCache[id];
  if (hit !== undefined && (hit.active !== null || Date.now() - hit.at < MISS_TTL_MS)) return hit.active;
  const r = await exec("sh", ["-c", 'if command -v sha256sum >/dev/null 2>&1; then printf %s "$1" | sha256sum; else printf %s "$1" | shasum -a 256; fi', "route-hash", id]).catch(() => null);
  const hash = /^[0-9a-f]{64}/.exec(r?.stdout ?? "")?.[0];
  if (!hash) { sessionCache[id] = { active: null, at: Date.now() }; return null; }
  const text = await readTextFile(`${await claudeDir()}/plugins/data/agent-router-agent-router-tools/sessions/${hash}/${hash}.json`).catch(() => null);
  let active = null;
  try { active = text ? JSON.parse(text).active === true : null; } catch {}
  // A record never changes once written; a missing one may still appear, so a miss is asked again after a minute.
  sessionCache[id] = { active, at: Date.now() };
  return active;
}

/**
 * Agent Router for a session on cvm profile `profile` ("on", "off", or "unknown" when the profile isn't known), given
 * `routed`: profile name → whether it has a gateway (profileRouted). Off everywhere when Agent Router isn't set up.
 */
export function routingFor(roles, profile, routed) {
  if (!roles?.enabled) return "off";
  if (!profile) return "unknown";
  return routed?.[profile] ? "on" : "off";
}

/** How a routed task starts in a new tab: Claude Code on the lead's model and effort, with the brief as its first message. */
export function launchArgv(p, profile, prompt) {
  const argv = profile ? ["env", `CVM_PROFILE=${profile}`, "claude"] : ["claude"];
  if (p) argv.push("--model", p.lead.model, "--effort", p.lead.effort);
  const first = String(prompt ?? "");
  if (first) argv.push(/^-/.test(first) ? `Task: ${first}` : first);
  return argv;
}
