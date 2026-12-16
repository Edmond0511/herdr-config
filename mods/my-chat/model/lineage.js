// A chat switched to another provider keeps what came before in view: the earlier rows, frozen in a file, above a
// divider naming the switch. Kept per tab in shared state, so every copy of the chat and a restart show the same.
import { appHome, writeTextFile, readTextFile, shared, setShared } from "herdr";
import { mkdir } from "fs/promises";

const KEY = "herdr-chat.lineage", KEPT = 50;

/** An agent as a switch tells it apart: a new agent can start in the same terminal, so the program counts too. */
export const agentKey = t => t ? `${t.address}:${t.app ?? ""}` : "";

/** The tab's earlier conversation ({ file, old }: `old` is the agent it came from), or null. */
export function lineageFor(tab) {
  return tab ? (shared(KEY) ?? {})[tab] ?? null : null;
}

/** The conversation's messages as shown, without what's transient (queued prompts, a reply read off the screen). */
export function keepable(messages) {
  return (messages ?? []).filter(r => r.kind === "switch" || (r.kind === "message" && (r.role === "user" || r.role === "assistant")
    && r.phase !== "queued" && r.phase !== "screen" && String(r.text ?? "").trim()))
    .map(r => r.kind === "switch" ? r : { kind: "message", role: r.role, phase: r.phase ?? "", text: r.text, at: r.at, images: r.images });
}

/** Saves `rows` and a divider for the switch as the tab's earlier conversation; answers what it saved. */
export async function saveLineage(tab, old, rows, from, to) {
  const at = Date.now();
  const frozen = [...rows, { kind: "switch", from: from.label, to: to.label, fromId: from.id, toId: to.id, at, text: `${from.label} → ${to.label}` }];
  const dir = `${appHome()}/data/my-chat/lineage`, file = `${dir}/${tab}-${at}.json`;
  await mkdir(dir, { recursive: true });
  await writeTextFile(file, JSON.stringify(frozen), null);
  const all = { ...(shared(KEY) ?? {}) };
  delete all[tab];
  all[tab] = { file, old };
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - KEPT))) delete all[k];
  setShared(KEY, all);
  return { file, rows: frozen };
}

/** Forgets the tab's earlier conversation (switched back to the session it came from). */
export function dropLineage(tab) {
  const all = { ...(shared(KEY) ?? {}) };
  if (!(tab in all)) return;
  delete all[tab];
  setShared(KEY, all);
}

export async function readLineage(file) {
  try { return JSON.parse((await readTextFile(file)) ?? "[]"); } catch { return []; }
}
