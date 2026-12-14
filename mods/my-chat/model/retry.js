// Claude Code retrying a failed request: it logs nothing until it gives up (then an API error row, model/api-error.js),
// and only draws the retry on its screen, over the prompt:
//   ✻ 503 {"detail":"Synthetic unavailable: provider_quota_exhausted"} · retrying in 6s · attempt 5/10
//   ⎿  API Error (503 …) · Retrying in 6 seconds… (attempt 5/10)      (older versions)
// RetryWatch reads that off the screen while the agent works, so the chat can say it.
import { readScreen } from "../terminal-fix3.js";
import { retryOnScreen } from "./api-error.js";

const READ_EVERY = 1500;   // ms between screen reads while the agent works
const FRESH = 4000;        // ms a retry stays shown after the screen last showed it

export class RetryWatch {
  constructor() { this.key = ""; this.retry = null; this.seenAt = 0; this.readAt = 0; this.reading = false; this.compacting = null; }

  /** Every view tick: reads the screen now and then while `t` (shown as `key`) works; redraws when the retry changes. */
  tick(t, key, visible, cx) {
    if (key !== this.key) { this.key = key; this.clear(cx); }
    if (!t || t.status !== "working" || !/claude/i.test(t.app ?? "")) { this.clear(cx); return; }
    if (!visible || this.reading || Date.now() - this.readAt < READ_EVERY) return;
    this.reading = true; this.readAt = Date.now();
    cx.spawn(async cx => {
      try {
        const screen = await readScreen(t, 0);
        const found = retryOnScreen(screen);
        if (this.key !== key) return;
        // "✻ Compacting conversation… (34s · esc to interrupt)": shown from the first sighting until it's gone.
        const tail = String(screen ?? "").split("\n").slice(-16).join("\n");
        const compact = /Compacting conversation/i.test(tail);
        if (compact && !this.compacting) { this.compacting = { since: Date.now(), detail: /auto-?compact/i.test(tail) ? "context was full" : "" }; cx.notify(); }
        else if (!compact && this.compacting) { this.compacting = null; cx.notify(); }
        if (found) {
          const same = this.retry && this.retry.attempt === found.attempt && this.retry.raw === found.raw;
          if (!same) { this.retry = found; this.seenAt = Date.now(); cx.notify(); }
        } else if (this.retry && Date.now() - this.seenAt > FRESH) { this.retry = null; cx.notify(); }
      } finally { this.reading = false; }
    });
  }

  clear(cx) { if (this.retry || this.compacting) { this.retry = null; this.compacting = null; cx.notify(); } }

  /** The compaction under way, { since, detail }, or null. */
  compactingShown(key) { return this.compacting && key === this.key ? this.compacting : null; }

  /** The retry to show, with the seconds left before it tries again, or null. */
  shown(key) {
    if (!this.retry || key !== this.key) return null;
    return { ...this.retry, left: Math.max(0, Math.ceil(this.retry.inSecs - (Date.now() - this.seenAt) / 1000)) };
  }
}
