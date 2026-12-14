// Native chats: each one is a bridge (bridge/bridge.py) running in its own Herdr terminal, which owns a `claude -p`
// stream-json process. The chat sends and switches through the bridge's socket (bridge/client.py); the bridge keeps
// <dir>/state.json (model, effort, permission, context, approvals) for the chat to read.

import { appHome, exec, hc, readTextFile, writeTextFile } from "herdr";

const dirOf = t => t?.native || null;
const states = new Map(); // dir -> { at, state }

/** The bridge's last state for this chat, read from its state.json (null until it has written one). */
export async function readState(dir) {
  const text = await readTextFile(`${dir}/state.json`).catch(() => null);
  if (!text) return null;
  try { const s = JSON.parse(text); states.set(dir, { at: Date.now(), state: s }); return s; } catch { return states.get(dir)?.state ?? null; }
}

export const knownState = dir => states.get(dir)?.state ?? null;

/** One request to a chat's bridge: { ok, response } or { error }. */
export async function ask(t, req) {
  const dir = dirOf(t);
  if (!dir) return { error: "not a native chat" };
  const sock = (knownState(dir) ?? (await readState(dir)))?.sock;
  if (!sock) return { error: "the chat is still starting" };
  // netcat starts faster than Python; the Python client is the fallback where nc is missing.
  let r = await exec("sh", ["-c", 'printf "%s\\n" "$1" | nc -U "$0"', sock, JSON.stringify(req)], { timeout: 60000 })
    .catch(e => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  if (r.code !== 0 || !(r.stdout || "").trim())
    r = await exec("python3", ["-I", `${appHome()}/mods/my-chat/bridge/client.py`, sock, JSON.stringify(req)], { timeout: 60000 })
      .catch(e => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  try { return JSON.parse((r.stdout || "").trim().split("\n").at(-1)); } catch { return { error: (r.stderr || "no answer from the chat").trim() }; }
}

/**
 * Starts a native chat as a new tab of `space`, in `folder`: a kept core terminal running the bridge, labelled so
 * Herdr adopts it (a new tab id makes a new tab) and the chat knows it as native. Resolves the terminal's address.
 */
export async function startChat({ provider = "claude-code", space, tab, folder, model, effort, permission, resume, handoff, from }) {
  const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const dir = `${appHome()}/data/my-chat/native/${id}`;
  tab ??= "tb" + Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
  const script = provider === "codex" ? "codex_bridge.py" : "bridge.py";
  let handoffFile = null;
  if (handoff) { handoffFile = `${appHome()}/data/my-chat/native/${id}.handoff.txt`; await writeTextFile(handoffFile, handoff); }
  const args = ["run", "--bg", "--json", "--keep", "--outlive-parent", "--label", `herdr.space=${space}`, "--label", `herdr.tab=${tab}`,
    "--label", `my-chat.native=${dir}`, "--cwd", folder, "--", "python3", "-I", `${appHome()}/mods/my-chat/bridge/${script}`,
    "--dir", dir, "--cwd", folder];
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  if (permission) args.push("--permission", permission);
  if (resume) args.push("--resume", resume);
  if (handoffFile) args.push("--handoff", handoffFile);
  if (from) args.push("--from", from);
  const r = await hc(args);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "couldn't start the chat").trim());
  try { return JSON.parse(r.stdout).address ?? null; } catch { return null; }
}
