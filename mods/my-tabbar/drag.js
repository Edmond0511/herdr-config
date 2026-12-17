import { closeOverlay, focused, hc, layout, notify, openOverlay, panes, run, settings, setShared, shared, spaces, terminals } from "herdr";

// Drag a session (a tab, a sidebar row or a pane header) onto a pane's edge to split it there, Orca style;
// drag a pane header onto the tab bar or the sidebar to give it its own tab again.
// Mods can't import each other, so this bar owns every drop: the sidebar (my-side) and pane headers
// (my-chat) start a drag by setting ACTIVE to { id, terminal, tab, pane? }. Herdr doesn't tell mods where
// panes are, so while a drag is on, the headers, the chat view and the sidebar footer publish their
// window boxes under `pane-drag.spot:<pane | "chat" | "foot">` as { drag: id, x, y, w, h }.
export const ACTIVE = "pane-drag.active";
const TARGET = "pane-drag.target";
const spotKey = id => `pane-drag.spot:${id}`;
const zoom = () => Number(settings().zoom) || 1;
// The pane header's height, from the layout's tab block.
function headerHeight(node = layout()) {
  if (node?.content?.tab) return node.content.pane?.header?.height ?? 0;
  for (const child of node?.children ?? []) {
    const h = headerHeight(child);
    if (h !== null) return h;
  }
  return null;
}

function spot(id, drag) {
  const s = shared(spotKey(id));
  return s?.drag === drag ? s : null;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function sidebarEdge() {
  const node = findNode(layout(), "sidebar");
  return node && !node.hidden ? (node.size?.px ?? 268) * zoom() : 0;
}

const chatShown = () => findNode(layout(), "chat-view")?.active === "chat-panel";

// The shown tab's panes as window boxes: a header's top and width, down to the next header below or the area's end.
function paneBoxes(drag) {
  const here = focused();
  if (!here?.tab) return [];
  if (chatShown()) {
    const area = spot("chat", drag);
    return area && here.pane ? [{ pane: here.pane, x: area.x, y: area.y, w: area.w, h: area.h }] : [];
  }
  const foot = spot("foot", drag);
  const heads = panes().filter(p => p.tab === here.tab).map(p => ({ pane: p.pane, s: spot(p.pane, drag) })).filter(h => h.s);
  const end = foot ? foot.y + foot.h - 8 * zoom() : Math.max(0, ...heads.map(h => h.s.y + 400));
  return heads.map(({ pane, s }) => {
    const below = heads.filter(o => o.s.y > s.y + 1 && o.s.x < s.x + s.w - 1 && o.s.x + o.s.w > s.x + 1).map(o => o.s.y);
    return { pane, x: s.x, y: s.y, w: s.w, h: (below.length ? Math.min(...below) - 4 * zoom() : end) - s.y };
  });
}

// The nearest edge of the box under the pointer, and the half of the box it shades.
function zoneIn(box, p) {
  const fx = (p.x - box.x) / box.w, fy = (p.y - box.y) / box.h;
  const side = [["left", fx], ["right", 1 - fx], ["up", fy], ["down", 1 - fy]].sort((a, b) => a[1] - b[1])[0][0];
  const half = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], up: [0, 0, 1, 0.5], down: [0, 0.5, 1, 0.5] }[side];
  return { side, x: box.x + box.w * half[0], y: box.y + box.h * half[1], w: box.w * half[2], h: box.h * half[3] };
}

const machineOf = address => address.includes("/") ? address.split("/")[0] : null;

export class PaneDrag {
  /** source: ACTIVE's value; pane is given for a pane header, which may also leave its tab. */
  constructor(source) {
    this.source = source;
    this.id = source.id;
    this.target = null;
    this.overlay = null;
    const pane = panes().find(x => x.terminal === source.terminal);
    const program = pane?.program ?? terminals().find(t => t.address === source.terminal)?.program;
    this.chip = { label: pane?.name || pane?.title || program?.name || source.terminal, icon: program?.icon ?? null, tint: Boolean(program?.tint) };
  }

  targetAt(p) {
    const { source } = this;
    const boxes = paneBoxes(this.id);
    const top = boxes.length ? Math.min(...boxes.map(b => b.y)) : -Infinity;
    // The tab bar or the top header row: until the panes report where they are, only the sidebar counts.
    if (source.pane && (p.x < sidebarEdge() || p.y < top + (headerHeight() ?? 0) * zoom())) {
      const alone = panes().filter(x => x.tab === source.tab).length < 2;
      return alone ? null : { kind: "detach", key: "detach" };
    }
    const box = boxes.find(b => p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h);
    // The tab already on screen can't be split into itself; remembered so the drop can say why.
    this.onScreen = Boolean(box) && !source.pane && source.tab === focused()?.tab;
    if (this.onScreen) return null;
    if (!box || box.pane === source.pane) return null;
    const zone = zoneIn(box, p);
    return { kind: "split", pane: box.pane, ...zone, key: `${box.pane}:${zone.side}` };
  }

  move(p) {
    const target = this.targetAt(p);
    const changed = (target?.key ?? null) !== (this.target?.key ?? null);
    this.target = target;
    // One layer for the whole drag; it follows the pointer itself, and only target changes go through shared.
    this.overlay ??= openOverlay({ mod: "pane-drag", kind: "window", frame: "none", at: { x: 0, y: 0 }, width: 1, height: 1,
      props: { ...this.chip, drag: this.id, at: { x: p.x, y: p.y } } });
    if (changed) setShared(TARGET, target ? { drag: this.id, kind: target.kind, x: target.x, y: target.y, w: target.w, h: target.h } : null);
  }

  /** Ends the drag; drops on the last target when drop is true. */
  end(cx, drop = true) {
    if (this.overlay) closeOverlay(this.overlay);
    this.overlay = null;
    if (shared(TARGET)?.drag === this.id) setShared(TARGET, null);
    if (shared(ACTIVE)?.id === this.id) setShared(ACTIVE, null);
    const target = this.target;
    this.target = null;
    if (drop && target) cx.spawn(async () => moveSession(this.source.terminal, target));
    else if (drop && this.onScreen) notify({ title: "Already on screen",
      body: "This session's tab is the one shown. Switch to another tab, then drag it in.", level: "info" });
  }
}

// Herdr gives a terminal a new place in two steps; a keep sent before the park lands loses the terminal.
async function waitFor(terminal, ready) {
  for (let i = 0; i < 40; i++) {
    const r = await hc(["get", terminal, "--json"]).catch(() => null);
    let t = null;
    try { t = r?.code === 0 ? JSON.parse(r.stdout) : null; } catch {}
    if (t && t.state !== "live") return false;
    if (t && ready(t)) return true;
  }
  return false;
}

async function moveSession(terminal, target) {
  const space = spaces().find(s => s.id === focused()?.space);
  if (target.kind === "split" && (space?.machine ?? null) !== machineOf(terminal)) {
    notify({ title: "Session not moved", body: "It runs on another machine than the shown space.", level: "warning" });
    return;
  }
  run("terminal.park", { terminal });
  if (!await waitFor(terminal, t => !t.keep && !t.labels?.["herdr.space"])) {
    notify({ title: "Session not moved", body: "It is still running without a pane. Click to peek at it.", level: "error",
      action: { name: "terminal.peek", args: { terminal } } });
    return;
  }
  if (target.kind === "detach") { run("terminal.keep", { terminal, place: "tab" }); return; }
  run("pane.focus", { pane: target.pane });
  run("terminal.keep", { terminal, place: target.side === "left" || target.side === "right" ? "right" : "down" });
  if (chatShown()) run("layout.select", { stack: "chat-view", child: "terminal-panel" });
  if (target.side !== "left" && target.side !== "up") return;
  // keep only splits right or down: trade places for left and up.
  if (!await waitFor(terminal, () => panes().some(p => p.terminal === terminal))) return;
  const pane = panes().find(p => p.terminal === terminal)?.pane;
  if (pane) run("pane.swap", { pane, target: target.pane });
}
