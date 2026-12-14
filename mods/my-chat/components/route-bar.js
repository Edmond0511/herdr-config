import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { focused, run, spaces, terminals, home, window } from "herdr";
import { icon, mono } from "../ui/primitives.js";
import { loadTags, loadRoles, loadPicks, picksFor, skillInstalled, detect, analyse, plan, brief, launchArgv, routeLine, delegates, modelName, tagColor, titleOf, ROLES,
  activeProfile, profileRouted, routingFor, sessionRouted, newRouteId, matches, suggestionEvents, typed } from "../model/route.js";
import { target } from "../terminal-fix3.js";
import { routingPieces, openRoutingSetup } from "../routing-setup.js";

const ROWS = 8;
const RELOAD_MS = 4000;
const TASK_KEPT = 20000;  // chars of the message kept in telemetry: it goes as one argv string (Windows caps a command line at ~32 K)
const NOTE_MS = 8000;

/**
 * Route tags in the reply box (model/route.js): tags the typed text brings up, shown dashed until accepted (→ at the end of the text, or a
 * click), `#` to add one by hand, and the route they make (where it runs, the Agent Router roles) as a pill under the
 * box that opens the plan. With tags accepted, sending goes where the tags say: this chat, whose lead keeps its model and
 * hands the stages to the roles (research, review), or a new tab started on the lead's model (a fix, a refactor). The
 * plan can switch it for one message. Claude Code only: the brief is run by its /route skill. `host` is the composer.
 */
export class RouteBar {
  constructor(host, cx) {
    this.host = host;
    this.tags = null; this.order = []; this.roles = null; this.skill = false; this.error = null;
    this.accepted = []; this.dismissed = [];
    // Tags added from the # menu rather than accepted from the suggestions (for the telemetry).
    this.manual = new Set();
    // Tags suggested while this message was written, with the words they showed for (for the suggestion log).
    this.seen = new Map(); this.seenText = null;
    this.index = 0; this.lastQuery = null; this.menuClosed = null;
    this.planOpen = false; this.planClosedAt = 0;
    // Where this message goes when the person picked it in the plan; null: where its tags say.
    this.where = null;
    this.reload(cx);
    cx.timer.every(RELOAD_MS, cx => { if (window()?.visible !== false) this.reload(cx); });
  }

  /**
   * Reads the tags file, Agent Router's role models, whether /route is installed, which Claude profiles (the
   * terminals' and the default one) have a gateway, and Agent Router's own record of the shown chat's session; redraws
   * when any changed.
   */
  reload(cx) {
    if (this.loading) return;
    this.loading = true;
    const names = new Set(terminals().map(x => x.labels?.["herdr.claude-profile"]).filter(Boolean));
    const sid = target()?.remote ? null : this.sessionId();
    cx.spawn(async cx => {
      try {
        const [t, roles, picks, skill, active, pieces] = await Promise.all([loadTags(), loadRoles(), loadPicks(), skillInstalled(), activeProfile(), routingPieces()]);
        // Agent Router's session record only matters while its roles are set up.
        const here = roles?.enabled ? await sessionRouted(sid) : null;
        if (active) names.add(active);
        const routed = {};
        for (const n of names) routed[n] = await profileRouted(n);
        const session = { id: sid, routed: here };
        const changed = t.tags !== this.tags || t.error !== this.error || skill !== this.skill || active !== this.activeProf || pieces.window !== this.routingWindow
          || JSON.stringify(roles) !== JSON.stringify(this.roles) || JSON.stringify(picks) !== JSON.stringify(this.picks) || JSON.stringify(routed) !== JSON.stringify(this.routed)
          || JSON.stringify(session) !== JSON.stringify(this.session);
        this.tags = t.tags; this.order = t.order; this.error = t.error; this.roles = roles; this.picks = picks; this.skill = skill;
        this.activeProf = active; this.routed = routed; this.session = session; this.routingWindow = pieces.window;
        if (changed) cx.notify();
      } catch {} finally { this.loading = false; }
    });
  }

  /** The shown chat's Claude Code session id, from the transcript it reads (<id>.jsonl), or null. */
  sessionId() {
    return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(this.host.host?.sessionPath ?? "")?.[1] ?? null;
  }

  /** The Claude profile the shown agent's terminal last started Claude on (its herdr.claude-profile label), or null. */
  chatProfile(active) {
    return terminals().find(x => x.address === active?.address)?.labels?.["herdr.claude-profile"] || null;
  }

  /**
   * Whether Agent Router routes where the message goes: this chat, as Agent Router's own record of its session says
   * ("unknown" until there is one), or a new tab, by the profile it starts on (the chat's label, else the default one).
   */
  routingOf(active, where) {
    if (where === "tab") return routingFor(this.roles, this.chatProfile(active) || this.activeProf, this.routed);
    if (!this.roles?.enabled) return "off";
    const sid = this.sessionId(), s = sid && this.session?.id === sid ? this.session.routed : null;
    return s === true ? "on" : s === false ? "off" : "unknown";
  }

  enabled(active) { return Boolean(this.tags) && active?.harness?.id === "claude-code"; }

  text() { return this.host.input.value(); }

  /** Back to no tags: after a send, and for another session's draft. */
  reset() { this.accepted = []; this.dismissed = []; this.manual = new Set(); this.seen = new Map(); this.seenText = null; this.planOpen = false; this.menuClosed = null; this.where = null; }

  /** Where the route goes: the person's pick for this message, else its tags'. */
  whereOf(p) { return this.where ?? p?.opens ?? "chat"; }

  /** Tags the text brings up that aren't accepted or dismissed yet; none for a slash command. */
  pending(active) {
    if (!this.enabled(active)) return [];
    const text = this.text();
    if (/^\s*\//.test(text)) return [];
    this.takeTyped(text);
    const clean = text.replace(/(?:^|\s)#[\w-]*$/, "");
    const ids = detect(clean, this.tags).filter(id => !this.accepted.includes(id) && !this.dismissed.includes(id));
    this.noteSeen(clean, ids);
    return ids;
  }

  /**
   * Accepts each `#tag` written out in the text ("Please #fix this"), as if it were picked from the # menu; the text
   * keeps it. A tag the person took off (×) stays off.
   */
  takeTyped(text) {
    for (const id of typed(text, this.tags)) {
      if (this.accepted.includes(id) || this.dismissed.includes(id)) continue;
      this.accepted.push(id);
      this.manual.add(id);
    }
  }

  /** Remembers the words each suggested tag showed for, as the text changes (for the suggestion log). */
  noteSeen(text, ids) {
    if (!ids.length || text === this.seenText) return;
    this.seenText = text;
    const found = matches(text, this.tags);
    for (const id of ids) {
      const words = this.seen.get(id) ?? new Set();
      for (const w of found[id] ?? []) words.add(w);
      this.seen.set(id, words);
    }
  }

  /** The route of the accepted tags, or null. */
  route(active) {
    if (!this.enabled(active)) return null;
    if (!/^\s*\//.test(this.text())) this.takeTyped(this.text());
    return plan(this.accepted.filter(id => this.tags[id]), this.tags, analyse(this.text()));
  }

  accept(ids, cx) {
    for (const id of ids) if (!this.accepted.includes(id)) this.accepted.push(id);
    this.dismissed = this.dismissed.filter(id => !ids.includes(id));
    cx.notify();
  }

  dismiss(id, cx) {
    this.accepted = this.accepted.filter(x => x !== id);
    if (!this.dismissed.includes(id)) this.dismissed.push(id);
    if (!this.accepted.length) this.planOpen = false;
    cx.notify();
  }

  // ---- The # menu ------------------------------------------------------------------

  /** The `#tag` being typed at the end of the box and the tags it matches, or null when the menu is closed. */
  view(active) {
    if (!this.enabled(active)) return null;
    const text = this.text();
    if (text === this.menuClosed) return null;
    const m = /(^|\s)#([\w-]*)$/.exec(text);
    if (!m) return null;
    const query = m[2].toLowerCase();
    const items = this.order.filter(id => !this.accepted.includes(id) && id.startsWith(query));
    if (!items.length) return null;
    if (query !== this.lastQuery) { this.lastQuery = query; this.index = 0; }
    this.index = Math.min(this.index, items.length - 1);
    return { start: m.index + m[1].length, items };
  }

  /** ↑ or ↓ while the menu is open; false when it's closed. */
  move(active, dir, cx) {
    const v = this.view(active);
    if (!v) return false;
    this.index = (this.index + dir + v.items.length) % v.items.length;
    cx.notify();
    return true;
  }

  /** Adds the chosen tag and completes the `#…` in the box to it, so the sentence keeps it; false when the menu is closed. */
  pick(active, cx, index = this.index) {
    const v = this.view(active);
    if (!v) return false;
    this.host.input.set_value(`${this.text().slice(0, v.start)}#${v.items[index]} `);
    this.host.input.set_selected_range({ start: this.host.input.value().length, end: this.host.input.value().length });
    this.host.input.focus();
    this.manual.add(v.items[index]);
    this.accept([v.items[index]], cx);
    this.host.keepDraft(cx);
    return true;
  }

  /** Tab: picks from the # menu; false when it's closed. (Suggested tags are added with →: acceptPending.) */
  tab(active, cx) {
    return this.pick(active, cx);
  }

  /** →: accepts every suggested tag; false when there's none. */
  acceptPending(active, cx) {
    const pending = this.pending(active);
    if (!pending.length) return false;
    this.accept(pending, cx);
    return true;
  }

  /** Esc closes the menu (until the text changes) or the plan; false when neither is open. */
  close(active, cx) {
    if (this.view(active)) { this.menuClosed = this.text(); cx.notify(); return true; }
    if (this.planOpen) { this.planOpen = false; cx.notify(); return true; }
    return false;
  }

  // ---- Sending ---------------------------------------------------------------------

  /** Where the brief runs: the space's name and folder, and its branch. */
  context(active) {
    const f = focused(), s = spaces().find(x => x.id === f?.space);
    const out = [];
    const folder = active?.cwd ? active.cwd.replace(home(), "~") : "";
    if (s) out.push(`Space: ${s.name}${folder ? ` (${folder})` : ""}`);
    else if (folder) out.push(`Folder: ${folder}`);
    if (s?.branch) out.push(`Branch: ${s.branch}`);
    return out;
  }

  /**
   * Sends the box as a routed task when tags are accepted: here, as a brief this chat's lead runs on the model it's on
   * (the composer's own send, so a failed send leaves the brief in the box), or in a new tab on the lead's model.
   * False when there's no route, so the box sends as usual.
   */
  send(active, cx) {
    const p = this.route(active), text = this.host.expandPastes(this.text()).trim();
    if (!p || !text) return false;
    const id = newRouteId(), where = this.whereOf(p), routing = this.routingOf(active, where);
    // Where Agent Router doesn't route, each role's model comes from the picks for the profile the chat runs on.
    const picks = picksFor(this.picks, this.chatProfile(active) || this.activeProf);
    this.logSuggestions(active, { routeId: id, sentAs: where === "chat" ? "routed" : "tab", text }, cx);
    if (where === "chat") {
      const prompt = brief({ text, plan: p, roles: this.roles, picks, skill: this.skill, here: true, routing, id });
      this.record(active, { id, where, routing, text, prompt }, cx);
      this.host.input.set_value(prompt);
      this.host.send(cx);
      return true;
    }
    const prompt = brief({ text, plan: p, roles: this.roles, picks, context: this.context(active), skill: this.skill, routing, id });
    this.record(active, { id, where, routing, text, prompt }, cx);
    const view = this.host.host;
    this.reset();
    const profile = terminals().find(x => x.address === active.address)?.labels?.["herdr.claude-profile"] || null;
    const name = titleOf(text);
    try {
      run("tab.new", { space: focused()?.space ?? undefined, folder: active.cwd || undefined, name, argv: launchArgv(p, profile, prompt) });
    } catch (e) {
      view.note = `Couldn't open a tab: ${String(e?.message ?? e)}`;
      cx.notify();
      return true;
    }
    this.host.input.set_value("");
    this.host.keepDraft(cx);
    const note = `Opened “${name}” in a new tab on ${modelName(p.lead.model)} · ${p.lead.effort}${this.skill ? "" : " (no /route skill: the brief is sent as plain text)"}`;
    view.note = note;
    cx.timer.after(NOTE_MS, cx => { if (view.note === note) { view.note = null; cx.notify(); } });
    cx.notify();
    return true;
  }

  /**
   * Saves the send in the route telemetry (model/route-telemetry.js): the tags (suggested or added by hand, and the ones
   * dismissed), where it runs, whether Agent Router was expected to route it, the role models, and for this chat its
   * transcript, which the collector then follows. A new tab's transcript is found later by its route id. Local only.
   */
  record(active, { id, where, routing, text, prompt }, cx) {
    const telemetry = this.host.host?.routeTelemetry;
    if (!telemetry || active?.remote) return;
    const tags = this.accepted.filter(x => this.tags?.[x]), space = spaces().find(s => s.id === focused()?.space);
    telemetry.record({
      id, source: "agent-chat", harness: active?.harness?.id ?? null, terminal: active?.address ?? null, cwd: active?.cwd ?? null,
      space: space?.name ?? null, opens: where, routing, tags, suggested: tags.filter(x => !this.manual.has(x)),
      added: tags.filter(x => this.manual.has(x)), dismissed: [...this.dismissed], roleModels: this.roles?.roles ?? {},
      sessionId: where === "chat" ? this.sessionId() : null, transcript: where === "chat" ? this.host.host?.sessionPath || null : null,
      task: text.slice(0, TASK_KEPT), briefChars: prompt.length, sentAt: new Date().toISOString(),
    }, cx);
  }

  /**
   * Saves what became of the tags this message brought up (model/route.js suggestionEvents) in the suggestion log, with
   * the route id when it went as a route. Nothing for a slash command or a message no tag came up for.
   */
  logSuggestions(active, { routeId = null, sentAs, text }, cx) {
    const telemetry = this.host.host?.routeTelemetry;
    if (!telemetry || !this.tags || !text || /^\s*\//.test(text)) return;
    const clean = text.replace(/(?:^|\s)#[\w-]*$/, "");
    const events = suggestionEvents({ seen: this.seen, accepted: this.accepted.filter(x => this.tags[x]), dismissed: this.dismissed,
      manual: this.manual, pending: this.pending(active), found: matches(clean, this.tags) });
    if (!events.length) return;
    telemetry.suggest({
      at: new Date().toISOString(), routeId, sentAs, harness: active?.harness?.id ?? null, terminal: active?.address ?? null,
      machine: active?.machine ?? null, cwd: active?.cwd ?? null, sessionId: this.sessionId(), text: text.slice(0, 20000), events,
    }, cx);
  }

  /** A message sent without a route: what became of the tags it brought up. */
  logPlain(active, cx) {
    if (!this.enabled(active)) return;
    this.logSuggestions(active, { sentAs: "plain", text: this.text().trim() }, cx);
  }

  setWhere(where, cx) {
    this.where = where;
    cx.notify();
  }

  // ---- Drawing ---------------------------------------------------------------------

  keycap(t, text) {
    return div().h(16).px(5).flex().items_center().flex_none().rounded(4).border_1().border_color(t.border).bg(t.raised)
      .font_family(mono()).text_size(10).text_color(t.foreground).child(text);
  }

  /** The tags over the text: accepted ones filled, suggested ones dashed with a spark; null when there are none. */
  chips(t, active) {
    if (!this.enabled(active)) return null;
    const pending = this.pending(active), accepted = this.accepted.filter(id => this.tags[id]);
    if (!accepted.length && !pending.length) return null;
    const chip = (id, suggested) => {
      const tag = this.tags[id], c = tagColor(t, tag).slice(0, 7);
      return h_flex().id(`route-tag-${id}`).h(22).flex_none().items_center().rounded(6).border_1()
        .when(suggested, el => el.border_dashed())
        .border_color(suggested ? `${c}99` : `${c}59`).bg(suggested ? "#00000000" : `${c}1f`)
        .text_size(11.5).font_family(mono()).text_color(c)
        .tooltip(suggested ? `${tag.what} · click or → to accept` : tag.what)
        .child(h_flex().id(`route-tag-${id}-take`).h_full().pl(7).pr(3).gap(4).items_center()
          .when(suggested, el => el.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.accept([id], cx); }))
          .when(suggested, el => el.child(icon("sparkle", 9, c)))
          .child(`#${id}`))
        .child(div().id(`route-tag-${id}-x`).h_full().w(18).flex().items_center().justify_center().cursor_pointer().opacity(0.7)
          .hover(s => s.opacity(1)).tooltip(suggested ? "Dismiss" : "Remove")
          .on_click((_e, cx) => { cx.stop_propagation(); this.dismiss(id, cx); })
          .child(icon("x", 9, c)));
    };
    return h_flex().w_full().flex_wrap().gap(5).items_center().pt(2).pb(4)
      .children([...accepted.map(id => chip(id, false)), ...pending.map(id => chip(id, true))])
      .when(pending.length > 0, el => el.child(h_flex().flex_none().gap(4).items_center().pl(2).text_size(11).text_color(t.dim)
        .child(this.keycap(t, "→")).child("accepts")));
  }

  /** The # menu, floating above the box like the skill menu; null when it's closed. */
  menu(t, active) {
    const v = this.view(active);
    if (!v) return null;
    const first = Math.max(0, Math.min(this.index - Math.floor(ROWS / 2), v.items.length - ROWS));
    return v_flex().id("route-menu").absolute().bottom_full().left(0).right(0).mb(6).p(4).rounded(14).border_1().border_color(t.border).bg(t.surface)
      .children(v.items.slice(first, first + ROWS).map((id, i) => {
        const at = first + i, chosen = at === this.index, tag = this.tags[id], c = tagColor(t, tag);
        return h_flex().id(`route-menu-${id}`).w_full().h(32).px(10).gap(12).items_center().rounded(9).cursor_pointer()
          .border_1().border_color(chosen ? t.accent : "#00000000")
          .when(chosen, el => el.bg(t.raised)).hover(st => st.bg(t.raised))
          .on_click((_e, cx) => { cx.stop_propagation(); this.pick(active, cx, at); })
          .child(div().size(8).flex_none().rounded(4).bg(c))
          .child(div().w(96).flex_none().text_size(13).font_family(mono()).text_color(c).child(`#${id}`))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(chosen ? t.foreground : t.muted).child(tag.what))
          .child(div().flex_none().text_size(11).font_family(mono()).text_color(t.dim).child(routeLine(plan([id], this.tags))));
      }))
      .child(div().w_full().px(10).pt(4).pb(2).text_size(11).text_color(t.dim)
        .child(`${v.items.length} tag${v.items.length === 1 ? "" : "s"} · ↑↓ to choose · Enter or Tab to add · Esc to close · edit them in route-tags.json`));
  }

  /** Under the box, after the effort: where the message goes and on what. A click opens the plan. */
  pill(t, active) {
    const p = this.route(active);
    if (!p) return null;
    const d = delegates(p.counts), tab = this.whereOf(p) === "tab", routing = this.routingOf(active, tab ? "tab" : "chat");
    const tip = routing === "on" ? "Where this message goes, on which model · click for the plan"
      : routing === "off" ? `Agent Router is off ${tab ? "for the new tab (its Claude profile has no gateway)" : "in this chat (its session started without a gateway)"}: subagents run as Claude Code's own · click for the plan`
        : "Agent Router has no record of this chat's session yet, so it may be off here: the message names fallbacks · click for the plan";
    return h_flex().id("route-pill").h(22).px(8).gap(6).flex_none().items_center().rounded(11).border_1()
      .border_color(this.planOpen ? t.accent : t.input).when(this.planOpen, el => el.bg(t.raised))
      .cursor_pointer().hover(s => s.bg(t.hover)).text_size(11.5).text_color(t.foreground)
      .tooltip(tip)
      .on_click((_e, cx) => {
        if (!this.planOpen && Date.now() - this.planClosedAt < 400) return;
        this.planOpen = !this.planOpen;
        cx.notify();
      })
      .child(icon("route", 12, routing === "on" ? t.accent : t.working))
      .child(div().text_color(tab ? t.muted : t.foreground).child(tab ? "New tab" : "This chat"))
      .when(tab, el => el.child(div().child(`${modelName(p.lead.model)} · ${p.lead.effort}`)))
      .when(Boolean(d), el => el.child(div().text_color(t.muted).child(`→ ${d}`)));
  }

  /** The plan over the box: the lead, each stage with who runs it on what, where it goes, and Send. */
  plan(t, active) {
    if (!this.planOpen) return null;
    const p = this.route(active);
    if (!p) return null;
    const where = this.whereOf(p), tab = where === "tab";
    const routing = this.routingOf(active, where);
    const roleModel = r => {
      if (routing !== "on") return r === "scout" ? "Explore" : "general-purpose";
      const m = this.roles.roles[r];
      return `${modelName(m.model)}${m.effort ? ` · ${m.effort}` : ""}`;
    };
    const roleName = r => (r === "security" ? "security-reviewer" : r);
    const routerNote = routing === "on" ? "Agent Router roles"
      : routing === "off" ? `Agent Router is off ${tab ? "for the new tab: its Claude profile has no gateway" : "in this chat: its session started without a gateway"}`
        : "Agent Router may be off in this chat (no record of its session): the message names fallbacks";
    const lead = tab ? `${modelName(p.lead.model)} · ${p.lead.effort}` : "this chat's model";
    const segment = (id, label, on) => div().id(`route-to-${id}`).h(24).px(10).flex().items_center().rounded(7).cursor_pointer().text_size(12)
      .text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.raised)).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); this.setWhere(id, cx); })
      .child(label);
    const tags = ids => ids.map(id => `#${id}`).join(", ");
    const why = this.where && this.where !== p.opens
      ? "your pick for this message"
      : tab ? `${tags(p.tabBy)} ${p.tabBy.length === 1 ? "needs" : "need"} a lead of ${p.tabBy.length === 1 ? "its" : "their"} own`
        : "these tags only hand work out";
    const command = tab
      ? `claude --model ${p.lead.model} --effort ${p.lead.effort} · ${this.skill ? "/route" : "brief"} with ${p.stages.length} stage${p.stages.length === 1 ? "" : "s"}`
      : `the brief as a message here · ${this.skill === false ? "the brief carries the routing rules (no /route skill)" : "the lead loads the route skill"} and keeps its model · ${routing === "on" ? "the roles run on their Agent Router models" : "the roles' models go in the Agent calls"} · tracked in route-telemetry.sqlite`;
    return v_flex().id("route-plan").absolute().bottom_full().left(0).right(0).mb(6).p(14).gap(10).rounded(14)
      .border_1().border_color(t.border).bg(t.popover ?? t.raised).shadow_md().text_size(12.5)
      .on_mouse_down_out((_e, cx) => { if (this.planOpen) { this.planOpen = false; this.planClosedAt = Date.now(); cx.notify(); } })
      .child(h_flex().gap(8).items_center()
        .child(icon("route", 14, t.accent))
        .child(div().text_size(13.5).font_semibold().child("Route"))
        .child(div().min_w(0).truncate().text_color(routing === "on" ? t.muted : t.working).child(`${p.stages.length} stage${p.stages.length === 1 ? "" : "s"} · ${routerNote}`))
        .child(div().flex_1())
        .child(div().id("route-plan-close").size(24).flex().items_center().justify_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); this.planOpen = false; cx.notify(); })
          .child(icon("x", 11, t.muted))))
      .child(h_flex().gap(8).items_center()
        .child(div().w(64).flex_none().text_color(t.muted).child("Runs"))
        .child(div().flex_none().text_color(t.foreground).child(tab ? "In a new tab" : "Here, in this chat"))
        .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`· ${why}`)))
      .child(h_flex().gap(8).items_center()
        .child(div().w(64).flex_none().text_color(t.muted).child("Lead"))
        .when(tab, el => el
          .child(div().h(26).px(9).flex().items_center().rounded(7).border_1().border_color(t.input).font_family(mono()).text_size(12).child(p.lead.model))
          .child(div().h(26).px(9).flex().items_center().rounded(7).border_1().border_color(t.input).text_size(12).child(p.lead.effort))
          .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(p.lead.by.length ? `set by ${tags(p.lead.by)}` : "")))
        .when(!tab, el => el
          .child(div().flex_none().text_color(t.foreground).child("this chat, on the model it's on"))
          .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`· a new tab would start on ${modelName(p.lead.model)} · ${p.lead.effort}`))))
      .child(v_flex().pt(4).border_t_1().border_color(t.border)
        .children(p.stages.map((s, i) => {
          const roles = ROLES.filter(r => s.roles[r]);
          const who = ["you", ...roles.map(r => `${s.roles[r] > 1 && r !== "reviewer" && r !== "security" ? `${s.roles[r]} × ` : ""}${roleName(r)}`)].join(" + ");
          const models = roles.length ? [...new Set(roles.map(roleModel))].join(", ") : lead;
          const c = tagColor(t, s.tag);
          return h_flex().id(`route-stage-${s.id}`).h(30).gap(10).items_center()
            .child(div().w(14).flex_none().font_family(mono()).text_size(11.5).text_color(t.dim).child(String(i + 1)))
            .child(h_flex().w(96).flex_none().gap(6).items_center().child(div().size(7).rounded(4).bg(c))
              .child(div().font_family(mono()).text_size(12).text_color(c).child(`#${s.id}`)))
            .child(div().flex_none().text_color(t.foreground).child(who))
            .child(div().flex_1().min_w(0).truncate().text_right().font_family(mono()).text_size(11.5).text_color(t.muted).child(models));
        })))
      .child(h_flex().gap(8).items_center().pt(10).border_t_1().border_color(t.border)
        .child(div().w(64).flex_none().text_color(t.muted).child("Send to"))
        .child(h_flex().p(2).gap(2).rounded(9).border_1().border_color(t.border).bg(t.background)
          .child(segment("chat", "This chat", !tab))
          .child(segment("tab", "New tab", tab)))
        .child(div().flex_1())
        .child(h_flex().id("route-send").h(28).px(12).gap(8).items_center().rounded(8).cursor_pointer().bg(t.accent).text_color(t.accent_foreground)
          .font_semibold().hover(s => s.opacity(0.88))
          .on_click((_e, cx) => { cx.stop_propagation(); this.send(active, cx); })
          .child("Send").child(div().text_size(11).opacity(0.75).child("⏎"))))
      .child(div().font_family(mono()).text_size(11).text_color(t.muted).child(command))
      // The skill or the Routing window missing: routing still works, this offers the rest (routing-setup.js).
      .when(this.skill === false || this.routingWindow === false, el => el.child(h_flex().id("route-setup").gap(8).items_center()
        .text_size(11.5).text_color(t.muted).cursor_pointer().hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.planOpen = false; openRoutingSetup(); cx.notify(); })
        .child(icon("route", 11, t.working))
        .child(div().min_w(0).truncate().child(`${[!this.skill && "No /route skill", !this.routingWindow && "no Routing window"].filter(Boolean).join(", ")}: set up routing…`))))
      .when(Boolean(this.error), el => el.child(div().text_size(11.5).text_color(t.blocked).child(this.error)));
  }
}
