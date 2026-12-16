import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, exec, hc, home, notify, panes, readTextFile, run, spaces, terminals, window } from "herdr";
import { age } from "./agents.js";

const oneLine = s => String(s ?? "").replace(/\s+/g, " ").trim();
const project = cwd => !cwd ? "" : cwd === home() ? "~" : cwd.split("/").filter(Boolean).pop();

// Claude Code writes ~/.claude/sessions/<pid>.json for each running session; the core knows the pid.
async function sessionOf(address) {
  const r = await hc(["get", address, "--json"]);
  const pid = r.code === 0 ? JSON.parse(r.stdout).foreground?.pid : null;
  if (!pid) return null;
  try { return JSON.parse(await readTextFile(`${home()}/.claude/sessions/${pid}.json`)).sessionId ?? null; }
  catch { return null; }
}

// Changes only on a reboot, which kills every session while herdr-core keeps the panes.
async function bootId() {
  const r = await exec("sysctl", ["-n", "kern.boottime"]).catch(() => null);
  return r?.stdout.match(/sec = (\d+)/)?.[1] ?? null;
}

const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };

// Settled: every Claude session not running now, newest first. Settling a live one ends its terminal;
// its .jsonl stays, so resuming brings it back whole.
export class History {
  constructor(cx, persist) {
    this.sessions = [];
    this.live = new Set();
    this.open = localStorage.getItem("settled.open") === "true";
    if (!persist) return;
    this.load(cx);
    cx.timer.every(30000, cx => { if (window()?.visible) this.load(cx); });
  }

  // Past sessions from pond-history's indexer (it caches, so a refresh is cheap), and the ids running now.
  load(cx) {
    cx.spawn(async cx => {
      try {
        const r = await exec("python3", [`${appHome()}/mods/pond-history/index.py`, "300"], { timeout: 60000 });
        const d = JSON.parse(r.stdout);
        if (d.ok) this.sessions = d.sessions;
        const claude = agents().filter(a => a.app === "claude-code" && !a.address.includes("/"));
        const ids = await Promise.all(claude.map(a => sessionOf(a.address).catch(() => null)));
        this.live = new Set(ids.filter(Boolean));
        await this.track(Object.fromEntries(claude.map((a, i) => [a.address, ids[i]]).filter(([, id]) => id)));
      } catch {}
      cx.notify();
    });
  }

  // Remembers which session each pane runs. After a reboot, the last boot's sessions become resumable in place.
  async track(sessions) {
    const boot = await bootId();
    if (!boot) return;
    const last = readJson("resume.last", null);
    if (last && last.boot !== boot) localStorage.setItem("resume.pending", JSON.stringify(last.sessions));
    localStorage.setItem("resume.last", JSON.stringify({ boot, sessions }));
  }

  // Lost sessions whose pane is back as a bare shell.
  resumable() {
    const pending = readJson("resume.pending", {});
    const shells = new Set(terminals().map(x => x.address));
    for (const a of agents()) shells.delete(a.address);
    return Object.entries(pending).filter(([address, id]) => shells.has(address) && !this.live.has(id));
  }

  resumeAll(list, cx) {
    localStorage.removeItem("resume.pending");
    cx.spawn(async cx => {
      for (const [address, id] of list) await hc(["send", address, `claude --resume ${id}`]).catch(() => null);
      cx.timer.after(1500, cx => this.load(cx));
    });
    cx.notify();
  }

  // A new tab in a space already on the session's folder (the shown one first), else a new space there.
  resume(s, cx) {
    cx.spawn(async cx => {
      const folder = s.cwd ?? home();
      const ok = await exec("test", ["-d", folder]).then(r => r.code === 0).catch(() => false);
      if (!ok) {
        notify({ title: "Can't resume this session", body: `Its folder is gone: ${folder}`, level: "error" });
        return;
      }
      const cwds = new Map();
      for (const p of panes()) if (p.cwd) cwds.set(p.tab, [...(cwds.get(p.tab) ?? []), p.cwd]);
      const here = spaces().filter(p => !p.machine)
        .filter(p => p.folder === folder || p.tabs.some(t => (cwds.get(t.id) ?? []).includes(folder)));
      const space = here.find(p => p.active) ?? here[0];
      // Back in a terminal, so both Chat and Terminal views work: a new tab in its space, else a new space.
      if (space) run("tab.new", { space: space.id, folder, argv: ["claude", "--resume", s.id] });
      else run("space.new", { folder, argv: ["claude", "--resume", s.id] });
      cx.timer.after(1500, cx => this.load(cx));
    });
  }

  row(t, s) {
    const title = oneLine(s.title || s.first) || "Untitled session";
    return h_flex().id(`settled-${s.id}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .hover(st => st.bg(t.hover))
      .tooltip([title, s.cwd, s.branch].filter(Boolean).join(" · "))
      .on_click((_e, cx) => this.resume(s, cx))
      .child(svg("mods/workspace-chrome/clock.svg").size(13).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(title))
      .child(div().flex_none().max_w(70).truncate().text_size(11).text_color(t.dim).child(project(s.cwd)))
      .when(Boolean(s.updated), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(age(Date.now() - s.updated))));
  }

  // Docked at the sidebar's bottom: a bar that opens upward into a scrolling list.
  render(t) {
    const past = this.sessions.filter(s => !this.live.has(s.id));
    const lost = this.resumable();
    const bar = h_flex().id("settled-head").h(30).flex_none().mx(8).px(8).gap(7).items_center().rounded(7).cursor_pointer()
      .text_size(11.5).font_medium().text_color(t.dim).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.open = !this.open;
        localStorage.setItem("settled.open", String(this.open));
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${this.open ? "down" : "right"}.svg`).size(11).flex_none())
      .child(div().child("Settled"))
      .when(past.length > 0, el => el.child(div().opacity(0.8).child(String(past.length))))
      .child(div().flex_1())
      .when(lost.length > 0, el => el
        .child(div().id("settled-resume").px(6).rounded(4).bg(t.accent).text_color(t.accent_foreground)
          .tooltip("Resume the sessions the restart ended, each in its own pane")
          .on_click((_e, cx) => { cx.stop_propagation(); this.resumeAll(lost, cx); })
          .child(`Resume ${lost.length}`))
        .child(div().id("settled-resume-dismiss").px(3).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Dismiss")
          .on_click((_e, cx) => { cx.stop_propagation(); localStorage.removeItem("resume.pending"); cx.notify(); })
          .child("×")))
      .child(div().id("settled-all").px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Search all sessions")
        .on_click((_e, cx) => { cx.stop_propagation(); run("mod.open", { name: "pond-history" }); })
        .child(svg("mods/workspace-chrome/search.svg").size(12)));
    return v_flex().flex_none().pt(4).border_t(1).border_color(t.border)
      .when(this.open, el => el.max_h(360))
      .child(bar)
      .when(this.open, el => el.child(v_flex().id("settled-list").flex_1().min_h(0).px(8).pb(4)
        .overflow_y_scrollbar().mode("hover").children(past.map(s => this.row(t, s)))));
  }
}
