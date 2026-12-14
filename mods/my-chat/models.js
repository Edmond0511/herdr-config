// The models a gateway profile (its env sets ANTHROPIC_BASE_URL) offers: that gateway's GET /v1/models,
// through pond-profiles' ctl.py. Other profiles use the harness's own catalog, so the menu never waits.

import { appHome, exec, home, readTextFile } from "herdr";

const KEEP = 15 * 1000;
const lists = new Map(); // key → { at, profile, list, current, source, error }
const inflight = new Map();

const keyOf = (app, address, profile) => `${app ?? "claude-code"}@${address ?? ""}@${profile ?? ""}`;

/** The list read for this agent (and profile) since the menu last opened, or null. */
export function modelList(address, app = "claude-code", profile = null) {
  const e = lists.get(keyOf(app, address, profile));
  return e?.list?.length ? e : null;
}

/** Whether the profile starts Claude Code on a gateway (its env sets ANTHROPIC_BASE_URL). */
async function isGateway(profile) {
  if (!profile) return false;
  const text = await readTextFile(`${home()}/.cvm/profiles/${profile}.env`).catch(() => null);
  return text !== null && /^\s*ANTHROPIC_BASE_URL\s*=\s*\S/m.test(text);
}

/** The gateway's own list: pond-profiles' ctl.py asks it (GET /v1/models) with the profile's token. */
async function fromGateway(profile) {
  const source = `the ${profile} gateway`;
  const r = await exec("python3", [`${appHome()}/mods/pond-profiles/ctl.py`, "models", profile], { timeout: 20000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  let d = null;
  try { d = JSON.parse(r.stdout); } catch { /* not JSON */ }
  if (d?.ok && Array.isArray(d.models)) {
    return {
      source,
      error: null,
      current: null,
      list: d.models.map((m) => ({ id: String(m.id), name: String(m.name || m.id), window: m.context ?? undefined })),
    };
  }
  return { source, error: (d?.error || r.stderr || "").trim() || `exit ${r.code}`, current: null, list: [] };
}

/**
 * Reads the agent's model list for its profile: the gateway's, or none. An answer from
 * KEEP ms ago is reused, and one read is shared by every caller waiting on it.
 */
export async function fetchModels(t, profile) {
  const app = t?.harness?.id ?? "claude-code";
  const key = keyOf(app, t?.address, profile);
  const hit = lists.get(key);
  if (hit && Date.now() - hit.at < KEEP) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const read = (async () => {
    const gateway = await isGateway(profile).catch(() => false);
    const res = gateway ? await fromGateway(profile) : { source: null, error: null, current: null, list: [] };
    const entry = { at: Date.now(), profile, ...res };
    lists.set(key, entry);
    return entry;
  })().finally(() => inflight.delete(key));
  inflight.set(key, read);
  return read;
}
