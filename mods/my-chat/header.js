import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, agents, setShared, shared } from "herdr";
import { SUPPORTED, switchTo, sessionKey, chatOn } from "./common.js";
import { programIcon, paneButtons, statusBadge, viewToggle } from "./ui/primitives.js";
import { duck } from "./duck.js";

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") || cwd.startsWith(h + "\\") ? "~" + cwd.slice(h.length) : cwd;
}

// Session drags are dropped by the tab bar (my-tabbar's drag.js). While one is on, headers and the chat
// view tell it where they are, since Herdr doesn't tell mods where panes sit.
export function publishSpot(id, e) {
  const drag = shared("pane-drag.active")?.id;
  if (!drag || !e?.bounds || shared(`pane-drag.spot:${id}`)?.drag === drag) return;
  setShared(`pane-drag.spot:${id}`, { drag, x: e.bounds.x, y: e.bounds.y, w: e.bounds.width, h: e.bounds.height });
}

export function isHeader(p) { return Boolean(p?.pane); }

export function terminalHeader(view) {
  const t = theme();
  const p = panes().find(x => x.pane === props()?.pane);
  if (!p) return div();
  const name = ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
  // Pond: a Claude agent's header shows its Pond figure, its mood the agent's status, in place of the program icon.
  const agent = p.program?.agent ? agents().find(a => a.address === p.terminal) : null;
  const figure = /^claude/.test(agent?.app ?? "") ? duck(p.status, 16, 0) : null;
  const pic = figure ?? programIcon(p.program, 14, t.dim), badge = statusBadge(t, p.status), pane = p.pane;
  return h_flex().id(`pane-head-${pane}`).size_full().px(14).gap(9).items_center()
    .bg(t.background).border_b(1).border_color(t.border).text_size(12)
    .on_hover((hovered, cx) => { view.hovered = hovered; cx.notify(); })
    .on_click(() => run("pane.focus", { pane }))
    // Pull a split pane's header 5 px to move it: onto another pane's edge, or onto the tab bar or sidebar for its own tab.
    .on_mouse_down("left", e => { view.press = { x: e.position.x, y: e.position.y, dragging: false }; })
    .on_window_mouse_move((e, cx) => {
      publishSpot(pane, e);
      const press = view.press;
      if (!press) return;
      if (e.pressed_button !== "left") { view.press = null; cx.notify(); return; }
      if (press.dragging || !p.terminal || Math.hypot(e.position.x - press.x, e.position.y - press.y) < 5) return;
      if (panes().filter(x => x.tab === p.tab).length < 2) return;
      press.dragging = true;
      setShared("pane-drag.active", { id: `${p.terminal}:${Date.now()}`, terminal: p.terminal, tab: p.tab, pane });
      cx.notify();
    })
    .on_window_mouse_up("left", (_e, cx) => { if (view.press) { view.press = null; cx.notify(); } })
    .when(Boolean(view.press?.dragging), el => el.opacity(0.7).cursor_grabbing())
    .when(Boolean(pic), el => el.child(pic))
    .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
    .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
    .when(Boolean(view.hovered), el => el.children(paneButtons(t, pane, p.zoomed, `ph-${pane}`)))
    .when(Boolean(badge), el => el.child(badge))
    .when(Boolean(SUPPORTED[p.app]) && chatOn(), el => el.child(viewToggle(t, "terminal", `view-${pane}`, () => switchTo("chat", sessionKey(p.terminal)), () => {})));
}
