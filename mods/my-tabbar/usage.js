import { shared } from "herdr";

// Reads what the usage-limits mod saves; that mod (a zero-width block) does the fetching.
// Claude's 5-hour percent as "15%" (monthly spend on plans without one), or null before the first reading.
export function claudeUsage(now = Math.floor(Date.now() / 1000)) {
  const st = shared("usage-limits.state")?.claude;
  const report = st?.report?.status === "ok" ? st.report : st?.lastGood;
  const session = report?.windows?.find(w => w.id === "session") ?? report?.windows?.find(w => w.id === "spend");
  if (!session) return null;
  return `${session.resetsAt != null && session.resetsAt <= now ? 0 : session.percent}%`;
}
