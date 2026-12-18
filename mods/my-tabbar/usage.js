import { shared } from "herdr";

// Reads what the usage-limits mod saves; that mod (a zero-width block) does the fetching.
// An agent's 5-hour percent as "15%" (monthly spend on plans without one), or null before the first reading.
export function agentUsage(id, now = Math.floor(Date.now() / 1000)) {
  const st = shared("usage-limits.state")?.[id];
  const report = st?.report?.status === "ok" ? st.report : st?.lastGood;
  const pick = report?.windows?.find(w => w.durationSec === 5 * 3600) ?? report?.windows?.find(w => w.id === "spend");
  if (!pick) return null;
  return `${pick.resetsAt != null && pick.resetsAt <= now ? 0 : pick.percent}%`;
}
