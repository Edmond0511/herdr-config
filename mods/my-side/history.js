import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, exec, hc, home, notify, panes, readTextFile, run, spaces, window } from "herdr";
import { age } from "./agents.js";
import { newChat } from "./projects.js";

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
        const ids = await Promise.all(agents().filter(a => a.app === "claude-code" && !a.address.includes("/"))
          .map(a => sessionOf(a.address).catch(() => null)));
        this.live = new Set(ids.filter(Boolean));
      } catch {}
      cx.notify();
    });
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
      // Back as a native chat (my-chat's bridge resuming the session) in its space; with no space there yet, a terminal.
      if (space) await newChat(cx, space, { folder, resume: s.id });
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
