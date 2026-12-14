import { python, modFile } from "../platform.js";

const LIVE_MS = 2000;      // a route is under way: its strip follows the lead and its subagents
const IDLE_MS = 60000;     // every route here is settled: the odd check, for a late hand-back
const WAKE_MS = 10 * 60 * 1000;

/**
 * Route telemetry for the shown chat (model/route_telemetry.py, one SQLite file): `record` saves a routed brief as it's
 * sent, and `tick` has the collector read what followed (the transcript, the subagents, Agent Router's records) and
 * hands back each route's state, verdict and roles, which the brief's status strip shows. So the strip is what was
 * saved. Local chats only: a remote chat's transcript is on its machine.
 */
export class RouteTelemetry {
  constructor() {
    this.byId = new Map();
    this.version = 0; this.at = 0; this.busy = false; this.path = ""; this.known = false; this.wakeUntil = 0; this.error = "";
  }

  get(id) { return id ? this.byId.get(id) ?? null : null; }

  /** Saves a send (route-bar.js), then follows it closely for a while. */
  record(meta, cx) {
    this.wakeUntil = Date.now() + WAKE_MS; this.at = 0;
    cx.spawn(async () => {
      const r = await python(["-I", modFile("model/route_telemetry.py"), "send", JSON.stringify(meta)]).catch(e => ({ code: 1, stderr: String(e) }));
      this.error = r?.code === 0 ? "" : (r?.stderr || "route telemetry: send failed").trim();
    });
  }

  /** Saves a message's tag suggestions and what became of them (route-bar.js) in the suggestion log. */
  suggest(meta, cx) {
    cx.spawn(async () => {
      const r = await python(["-I", modFile("model/route_telemetry.py"), "suggest", JSON.stringify(meta)]).catch(e => ({ code: 1, stderr: String(e) }));
      if (r?.code !== 0) this.error = (r?.stderr || "route telemetry: suggest failed").trim();
    });
  }

  tick(t, path, cx) {
    if (!t || !path || t.remote) return;
    if (path !== this.path) { this.path = path; this.byId.clear(); this.at = 0; this.known = false; this.version++; }
    const live = Date.now() < this.wakeUntil || [...this.byId.values()].some(r => r.status === "sent" || r.status === "running");
    // A chat with no routes is asked once; a send (record) or a new transcript asks again.
    if (this.known && !this.byId.size && !live) return;
    if (this.busy || Date.now() - this.at < (live ? LIVE_MS : IDLE_MS)) return;
    this.busy = true; this.at = Date.now();
    cx.spawn(async cx => {
      try {
        const r = await python(["-I", modFile("model/route_telemetry.py"), "collect", "--transcript", path, "--json"]);
        if (path !== this.path) return;
        if (r?.code !== 0) { this.error = (r?.stderr || "route telemetry: collect failed").trim(); return; }
        this.known = true;
        let changed = false;
        for (const s of JSON.parse(r.stdout || "[]")) {
          const prev = this.byId.get(s.id);
          if (prev && JSON.stringify(prev) === JSON.stringify(s)) continue;
          this.byId.set(s.id, s);
          changed = true;
        }
        if (changed) { this.version++; cx.notify(); }
      } catch (e) { this.error = String(e); } finally { this.busy = false; }
    });
  }
}
