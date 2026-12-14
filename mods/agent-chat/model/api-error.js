// Claude Code's API errors: it gives up on a request and logs a stand-in assistant reply (model "<synthetic>",
// isApiErrorMessage) whose text is "API Error: 503 …", with the failure's kind (error) and HTTP status (apiErrorStatus).
// The readers pass those on: a chat message with phase "error:<kind>:<status>", a subagent's `error` {kind, status, text}.

const TITLES = {
  rate_limit: "Usage limit reached",
  authentication_failed: "Authentication failed",
  model_not_found: "Model unavailable",
  billing_error: "Billing problem",
  invalid_request: "Request rejected",
};

/** A message phase as { kind, status }, or null when it isn't an error. */
export function errorPhase(phase) {
  const m = /^error(?::([\w-]*))?(?::(\d*))?$/.exec(String(phase ?? ""));
  return m ? { kind: m[1] || "unknown", status: m[2] ? Number(m[2]) : null } : null;
}

/** An error's text without Claude Code's "API Error: 503" lead-in, a JSON body's message pulled out. */
function detailOf(text, status) {
  let s = String(text ?? "").replace(/^\s*Please run \/login\s*·\s*/i, "").replace(/^\s*(Failed to authenticate\.\s*)?API Error:\s*/i, "");
  if (status) s = s.replace(new RegExp(`^${status}\\s+`), "");
  const json = /\{[\s\S]*\}/.exec(s);
  if (json) {
    try {
      const o = JSON.parse(json[0]);
      const said = o?.error?.message ?? o?.detail ?? o?.message;
      if (typeof said === "string" && said.trim()) s = s.replace(json[0], said.trim());
    } catch {}
  }
  return s.replace(/^event: error\s*data:\s*/i, "").replace(/\s+/g, " ").trim();
}

/**
 * What to say about an error: a short title ("Server error 503", "Connection lost"), its detail, and whether trying
 * again is likely to help (server, network and rate-limit errors are; auth, model and request errors aren't).
 */
export function describeError({ kind, status, text }) {
  const raw = String(text ?? "");
  const detail = detailOf(raw, status);
  let title;
  if (TITLES[kind]) title = TITLES[kind];
  else if (/went to sleep|connection lost|can't reach|ENOTFOUND|ECONNRESET|socket hang up/i.test(raw)) title = "Connection lost";
  else if (/timed out|timeout/i.test(raw)) title = "Request timed out";
  else if (kind === "server_error" || status >= 500) title = status ? `Server error ${status}` : "Server error";
  else title = status ? `API error ${status}` : "API error";
  if (status && !title.includes(String(status)) && kind !== "rate_limit") title += ` · ${status}`;
  // 4xx (bar 408 and 429) is the request or the account, not the server: sending it again fails the same way.
  const retry = kind === "rate_limit" || (!TITLES[kind] && !(status >= 400 && status < 500 && status !== 408 && status !== 429));
  return { title, detail: detail || raw.trim(), retry };
}

/** One line for a row: "Server error 503: Spark upstream error 503". */
export function errorLine(e) {
  const d = describeError(e);
  return d.detail ? `${d.title}: ${d.detail}` : d.title;
}

// Claude Code retrying, as it draws it over the prompt (it logs nothing until it gives up):
//   ✻ 503 {"detail":"Synthetic unavailable: provider_quota_exhausted"} · retrying in 6s · attempt 5/10
//   ⎿  API Error (503 …) · Retrying in 6 seconds… (attempt 5/10)      (older versions)
const LINE = /^\s*(?:[^\w\s{("']\s*)*(.*?)\s*·\s*retrying in (\d+)\s*s(?:ec(?:ond)?s?)?…?\s*(?:·\s*|\()attempt (\d+)\s*\/\s*(\d+)/gim;
/** The retry on this screen (its bottom 30 lines, where Claude Code draws it), or null. */
export function retryOnScreen(screen) {
  const tail = String(screen ?? "").split("\n").slice(-30).join("\n");
  const m = [...tail.matchAll(LINE)].at(-1);
  if (!m) return null;
  const said = m[1].replace(/^API Error\s*\(?\s*/i, "").replace(/\)\s*$/, "").trim();
  const status = Number(/^(\d{3})\b/.exec(said)?.[1]) || null;
  const d = describeError({ kind: status >= 500 ? "server_error" : status === 429 ? "rate_limit" : "unknown", status, text: `API Error: ${said}` });
  return { title: d.title, detail: d.detail, raw: said, inSecs: Number(m[2]), attempt: Number(m[3]), max: Number(m[4]) };
}

