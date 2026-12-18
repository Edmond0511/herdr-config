import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, openOverlay, props, run, settings, setShared, shared, window } from "herdr";

// Agent CLIs installed as Homebrew casks. The brew API's version is what `brew upgrade` installs.
const PROVIDERS = [
  { cask: "claude-code", name: "Claude Code", icon: "mods/my-side/icons/claude.svg", tint: "#d97757" },
  { cask: "claude-code@latest", name: "Claude Code", icon: "mods/my-side/icons/claude.svg", tint: "#d97757" },
  { cask: "codex", name: "Codex", icon: "mods/my-side/icons/openai.svg", tint: null },
];
const FOUND = "provider-updates";
const LATER = "provider-updates.later";
const upgrade = cask => ["brew", "upgrade", "--cask", cask];

const newer = (a, b) => {
  const x = a.split(/[.,-]/).map(Number), y = b.split(/[.,-]/).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
};

// Updates not put off with Later; a newer release than the one put off shows again.
export const pending = () => (shared(FOUND) ?? []).filter(u => shared(LATER)?.[u.cask] !== u.to);

async function check() {
  const r = await exec("brew", ["list", "--cask", "--versions", ...PROVIDERS.map(p => p.cask)]);
  const installed = new Map(r.stdout.trim().split("\n").filter(Boolean).map(l => l.split(" ")));
  const found = [];
  for (const p of PROVIDERS.filter(p => installed.has(p.cask))) {
    const res = await fetch(`https://formulae.brew.sh/api/cask/${p.cask}.json`);
    if (!res.ok) continue;
    const to = String((await res.json()).version ?? "").split(",")[0];
    const from = installed.get(p.cask);
    if (to && newer(to, from)) found.push({ ...p, from, to });
  }
  return found;
}

export class ProviderUpdates {
  constructor(cx, persist) {
    if (!persist) return;
    this.check(cx);
    cx.timer.every(10 * 60 * 1000, cx => { if (window()?.visible) this.check(cx); });
  }

  check(cx) {
    cx.spawn(async () => {
      try {
        const found = await check();
        if (JSON.stringify(found) !== JSON.stringify(shared(FOUND) ?? [])) setShared(FOUND, found);
      } catch {}
    });
  }

  // Docked above the footer; on the rail, an icon with a dot.
  render(t, narrow) {
    const list = pending();
    const label = list.length === 1 ? `${list[0].name} update` : `${list.length} CLI updates`;
    const width = 420, height = 76 + 76 * list.length;
    // Anchored to the banner, not the pointer: above it, or beside it on the rail.
    const press = e => { if (e.bounds) this.bounds = e.bounds; };
    const open = () => {
      const b = this.bounds;
      // `at` and bounds are window px; the popup's size is scaled by zoom.
      const drawn = height * (settings().zoom ?? 1);
      const at = !b ? "pointer" : narrow ? { x: b.x + b.width + 4, y: b.y + b.height - drawn }
        : { x: b.x, y: b.y - drawn - 4 };
      openOverlay({ mod: "my-side", kind: "popup", width, height, at, props: { menu: "updates" } });
    };
    const glyph = svg("mods/my-side/icons/download.svg").size(15).flex_none();
    if (narrow) return h_flex().id("provider-updates").h(28).flex_none().items_center().justify_center()
      .child(h_flex().size(26).relative().items_center().justify_center().rounded(7).cursor_pointer()
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label)
        .on_mouse_down("left", press).on_click(open).child(glyph)
        .child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));
    return h_flex().id("provider-updates").h(34).flex_none().mx(8).my(6).px(10).gap(9).items_center().rounded(8)
      .bg(t.hover).text_size(12.5).text_color(t.foreground).hover(s => s.bg(t.selected)).cursor_pointer()
      .on_mouse_down("left", press).on_click(open).child(glyph).child(div().flex_1().min_w(0).truncate().child(label));
  }
}

export class UpdatesPopup {
  button(t, id, label, action, glyph) {
    return h_flex().id(id).h(26).flex_none().px(8).gap(6).items_center().rounded(6).border(1).border_color(t.border)
      .text_size(12).text_color(t.foreground).hover(s => s.bg(t.hover)).cursor_pointer().on_click(action)
      .when(Boolean(glyph), el => el.child(svg(glyph).size(13).flex_none())).child(label);
  }

  item(t, u) {
    const copy = (_e, cx) => {
      cx.write_to_clipboard(upgrade(u.cask).join(" "));
      this.copied = u.cask;
      cx.notify();
    };
    const update = () => {
      closeOverlay(props().overlay);
      run("tab.new", { name: `Update ${u.name}`, argv: upgrade(u.cask) });
    };
    return v_flex().flex_none().gap(6).py(6)
      .child(h_flex().gap(9).items_center()
        .child(svg(u.icon).size(16).flex_none().text_color(u.tint ?? t.foreground))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).child(u.name))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${u.from} → ${u.to}`))
        .child(this.button(t, `copy-${u.cask}`, this.copied === u.cask ? "Copied" : "Copy", copy, "mods/my-side/icons/copy.svg"))
        .child(this.button(t, `run-${u.cask}`, "Update", update)))
      .child(h_flex().flex_wrap().gap_x(5).items_center().text_size(11.5).text_color(t.dim).child("Run in a terminal:")
        .child(div().font_family(settings().font_family).text_color(t.muted).child(upgrade(u.cask).join(" "))));
  }

  render(t) {
    const list = pending();
    const later = () => {
      setShared(LATER, { ...(shared(LATER) ?? {}), ...Object.fromEntries(list.map(u => [u.cask, u.to])) });
      closeOverlay(props().overlay);
    };
    return v_flex().size_full().p(12).gap(4).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(11.5).font_medium().text_color(t.dim).child("CLIs"))
      .children(list.map(u => this.item(t, u)))
      .child(div().flex_1())
      .child(h_flex().justify_end().child(div().id("updates-later").px(8).py(4).rounded(6).text_size(12).text_color(t.dim)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(later).child("Later")));
  }
}
