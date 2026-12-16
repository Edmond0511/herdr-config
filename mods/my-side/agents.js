import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, hc, run, shared, setAgentOrder, window, layoutOptions, layout, notify, settings, setShared } from "herdr";
const dbg = (...m) => setShared("debug.drag", [...(shared("debug.drag") ?? []).slice(-30), `${Date.now() % 100000} ${m.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")}`]);
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, findNode } from "./sidebar.js";

/**
 * Shows an agent's pane, and with it the Chat or Terminal view my-chat will pick for it (common.js preferredView), in
 * the same frame: left to my-chat's poll, the old view shows for a moment first.
 */
function focusAgent(a) {
  run("pane.focus", { pane: a.pane });
  const find = n => n?.id === "chat-view" ? n : (n?.children ?? []).map(find).find(Boolean);
  const term = terminals().find(x => x.address === a.address);
  if (!term || shared("herdr-chat.chat") === false || !find(layout())) return;
  const seen = (shared("herdr-chat.views") ?? {})[`${a.address}:${term.created_ms ?? 0}`];
  // As preferredView: native chats in Chat, else the view left in, else the default (Terminal unless set to Chat).
  const chatable = ["claude-code", "codex", "pi", "opencode"].includes(a.app);
  const view = term.labels?.["my-chat.native"] ? "chat"
    : seen === "chat" || seen === "terminal" ? seen
    : chatable && shared("herdr-chat.default-view") === "chat" ? "chat" : "terminal";
  run("layout.select", { stack: "chat-view", child: view === "chat" ? "chat-panel" : "terminal-panel" });
}

// Window px: the sidebar is the layout's leftmost column.
function pastSidebar(x) {
  const width = findNode(layout(), SIDEBAR.id)?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
  return x > width * (Number(settings().zoom) || 1);
}

/** Moves a session's terminal out of its tab and beside the shown tab's focused pane. */
function moveIntoShownTab(a, cx) {
  const here = focused();
  dbg("move", a.address, a.tab, here);
  if (!here?.pane || a.tab === here.tab) return;
  const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
  if ((spaces().find(s => s.id === here.space)?.machine ?? null) !== machine) {
    notify({ title: "Session not moved", body: "It runs on another machine than the shown space.", level: "warning" });
    return;
  }
  run("terminal.park", { terminal: a.address });
  // A keep sent before the park lands loses the terminal: wait until the core drops its keep and space label.
  cx.spawn(async () => {
    for (let i = 0; i < 40; i++) {
      const r = await hc(["get", a.address, "--json"]).catch(() => null);
      let t = null;
      try { t = r?.code === 0 ? JSON.parse(r.stdout) : null; } catch {}
      dbg("poll", i, r?.code, t?.keep, t?.labels?.["herdr.space"] ?? null);
      if (t && t.state !== "live") return;
      if (t && !t.keep && !t.labels?.["herdr.space"]) { run("terminal.keep", { terminal: a.address, place: "right" }); return; }
    }
    notify({ title: "Session not moved", body: "It is still running without a pane. Click to peek at it.", level: "error",
      action: { name: "terminal.peek", args: { terminal: a.address } } });
  });
}

const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
const sections = { blocked: "Needs you", done: "Done", working: "Working", idle: "Idle" };
export const groupedBySpace = () => shared("agents.sort") === "grouped";

// Keep the same title rules as the shipped Agents list.
const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const label = tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = JSON.stringify([a.space_name, detail]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1) entry.detail = entry.label;
  }
  return labels;
}

export function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// Claude Code and Codex show their makers' marks, as the chat does; other programs keep Herdr's icon.
const BRANDS = { "claude-code": ["claude", "#D97757"], claude: ["claude", "#D97757"], codex: ["openai", null] };

function appIcon(program, size, t) {
  const brand = BRANDS[program?.key];
  if (brand) return svg(`mods/my-side/icons/${brand[0]}.svg`).size(size).flex_none().text_color(brand[1] ?? t.foreground);
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

// Fixed vivid colors: the theme's working and green read too dim beside the sidebar text.
const GREEN = "#22e47a", WORKING = "#ffb21e";

export function mark(t, status, compact = false) {
  if (status === "blocked") return h_flex().h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)
    .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().child(compact ? "!" : "Needs you");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(WORKING).spin(900));
  if (status === "idle" || status === "done") return slot.child(svg("mods/workspace-chrome/circle-check.svg").size(13).text_color(GREEN));
  return slot;
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose. Read fresh
// each time: several copies of this mod share the store, and none may write over another's click.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    this.folded = new Set();
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    this.drag = null;
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    // The core's label is the confirmation, even if the write was sent earlier.
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    // A fold outlives its agent only as long as the agent's age record does.
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  /** Drag a session row past the sidebar to make it a pane in the shown tab. */
  draggable(el, a) {
    const mine = () => this.drag?.address === a.address;
    return el
      .on_mouse_down("left", e => { dbg("down", a.address, e.position); this.drag = { address: a.address, x: e.position.x, y: e.position.y, moving: false }; })
      .on_window_mouse_move((e, cx) => {
        if (!mine()) return;
        if (!this.drag.logged) { this.drag.logged = true; dbg("move-evt", e.pressed_button ?? null, e.position); }
        if (e.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
        const over = pastSidebar(e.position.x);
        const moving = this.drag.moving || Math.hypot(e.position.x - this.drag.x, e.position.y - this.drag.y) > 5;
        if (moving === this.drag.moving && over === this.drag.over) return;
        Object.assign(this.drag, { moving, over });
        cx.notify();
      })
      .on_window_mouse_up("left", (e, cx) => {
        dbg("up", mine(), this.drag, e.position, pastSidebar(e.position.x));
        if (!mine()) return;
        const drop = this.drag.moving && pastSidebar(e.position.x);
        this.drag = null;
        cx.notify();
        if (drop) moveIntoShownTab(a, cx);
      })
      .when(mine() && this.drag.moving, row => row.cursor_grabbing().bg(this.drag.over ? "#ffffff1a" : "#ffffff0d"));
  }

  row(t, a, { label, detail }, members, now, byPriority, folded, forced) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const duration = age(now - this.changed[a.address].at);
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    const pic = appIcon(a.program, 15, t);
    const title = a.pane_name || detail || (/^\d+$/.test(label) ? a.program?.name || label : label);
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    // w_full + min_w(0) + overflow_hidden: the row never grows past its card; the title gives way first.
    return this.draggable(h_flex(), a).id(`agent-${a.address}`).w_full().min_w(0).overflow_hidden().h(30).px(8).gap(7).rounded(7).flex_none().items_center()
      .when(this.pad > 0, el => el.pl(8 + this.pad))
      .child(mark(t, a.status, byPriority && !a.pinned))
      // The session on screen: a gray well, clearly stronger than its card.
      .when(a.focused, el => el.bg("#ffffff08"))
      .hover(s => s.bg("#ffffff05")).cursor_pointer()
      .tooltip([a.space_name, detail, machine].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => focusAgent(a))
      .when(Boolean(pic), el => el.child(div().id(`agent-icon-${a.address}`).flex_none().child(pic)
        .when(members.length > 0 && !forced, icon => icon.on_click(toggle))))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        .child(div().min_w(40).max_w(200).truncate().text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(title))
        // A pinned agent from another space says where it lives; it shrinks to nothing before the title drops under 40 px.
        .when(a.pinned && a.space !== this.active, el => el.child(div().min_w(0).max_w(80).truncate().text_size(10.5).text_color(t.dim).child(a.space_name ?? ""))))
      .when(Boolean(machine), el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(machine)))
      .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
        .text_size(11.5).text_color(folded ? t[helperStatus] ?? t.dim : t.dim)
        .when(!forced, btn => btn.h(18).px(3).rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
        .when(folded, btn => btn.child(String(members.length)))))
      .when(this.hovered === a.address, el => el.child(
        div().id(`pin-${a.address}`).p(2).rounded(4).flex_none().text_color(a.pinned ? t.foreground : t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(a.pinned ? "Unpin" : "Pin to top")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.togglePin(a, cx);
          })
          .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13))).child(
        div().id(`rename-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Rename")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run("pane.rename", { pane: a.pane });
          })
          .child(svg("mods/workspace-chrome/square-pen.svg").size(13))))
      .when(this.hovered !== a.address && a.pinned, el => el.child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.dim)))
      .when(this.hovered !== a.address, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration)))
      ;
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority) {
    const pic = appIcon(k.program, 14, t);
    return h_flex().id(`helper-${parent}-${k.address}`).h(26).pl(28 + this.pad).pr(8).rounded(7).flex_none().items_center()
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .child(div().mr(6).child(mark(t, status, byPriority)))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      ;
  }

  /** A subagent the chat reported (no terminal of its own): a click shows its session. */
  chatRow(t, a, { chat: sub, status, lines }, byPriority) {
    return h_flex().id(`subagent-${a.address}-${sub.id}`).h(26).pl(28 + this.pad).pr(8).rounded(7).flex_none().items_center()
      .hover(s => s.bg(t.hover)).cursor_pointer().tooltip(`${sub.role} · ${sub.label}`)
      .on_click(() => focusAgent(a))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .child(div().mr(6).child(mark(t, status, byPriority)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(sub.label));
  }

  rows(t, rail, spaceId) {
    const all = terminals();
    if (this.persist) this.restorePins(all);
    const list = agents().map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, a.status]));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    // Claude Code's own subagents have no terminal: the chat (my-chat) shares the running ones, listed first.
    const chatSubs = shared("chat.subagents") ?? {};
    const fromChat = (address, after) => (chatSubs[address] ?? []).map((sub, i, all) => ({ chat: sub, status: "working",
      lines: [i === all.length - 1 && !after ? "└" : "├"] }));
    const helpers = new Map(list.map(a => { const kids = tree(a.address); return [a.address, [...fromChat(a.address, kids.length > 0), ...kids]]; }));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.filter(k => k.terminal).map(k => k.terminal.address)));
    const status = a => [a.status, ...helpers.get(a.address).map(k => k.status === "done" ? "idle" : k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    const now = Date.now();
    this.track(list, now);
    const active = spaceId ?? spaces().find(s => s.active)?.id;
    this.active = active;
    // spaceId: undefined = the agents list, null = the Pinned card, else one project card.
    const sidebar = spaceId === undefined;
    const shows = a => {
      if (rail) return true;
      if (nested.has(a.address)) return false;
      if (spaceId === null) return a.pinned;
      // Pinned sessions sit in the Pinned card, not their project's.
      if (spaceId !== undefined) return a.space === spaceId && !a.pinned;
      return a.space === active || a.pinned;
    };
    // Session rows under a space row line their icon up with its name.
    this.pad = spaceId === undefined ? 0 : 19;
    const top = list.filter(shows).map(a => ({ agent: a, state: status(a) }));
    const byPriority = false;
    const ordered = sidebar ? [...top.filter(x => x.agent.pinned), ...top.filter(x => !x.agent.pinned)] : top;
    if (spaceId === undefined) setAgentOrder(ordered.map(({ agent }) => agent.address));
    // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
    if (rail) return ordered.map(({ agent: a }, i) => h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(36).h(26).px(1).gap(3)
      .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(`${a.space_name} · ${a.tab_name}`).on_click(() => focusAgent(a))
      .child(h_flex().flex_1().min_w(0).justify_end().child(appIcon(a.program, 15, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
      .child(mark(t, a.status, true))));

    const titles = labelsFor(ordered.map(({ agent }) => agent));
    const shown = focused()?.agent;
    const choices = helperChoices();
    const groups = ordered.map(({ agent: a }) => {
      const kids = helpers.get(a.address);
      const forced = kids.some(k => k.status === "blocked");
      // Until the person chooses, the layout's option decides; a helper that needs you always shows.
      const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
      return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced),
        ...(folded ? [] : kids.map(k => k.chat ? this.chatRow(t, a, k, byPriority) : this.subRow(t, a.address, k, shown, listed, byPriority)))];
    });
    const pinned = sidebar ? ordered.filter(({ agent }) => agent.pinned).length : 0;
    if (!pinned) return groups.flat();
    return [
      h_flex().h(22).px(8).flex_none().items_center().text_size(11).text_color(t.dim).child("Pinned"),
      ...groups.slice(0, pinned).flat(),
      ...(groups.length > pinned ? [div().mx(8).my(4).h(1).flex_none().bg(t.border), ...groups.slice(pinned).flat()] : []),
    ];
  }
}
