// Set up routing: a guided wizard (like the Claude panel's setup) for routed briefs' optional pieces: Python 3 for the
// telemetry, the lead's /route skill and the Routing window (both from herdr-mods' pond-routing item), and Agent Router.
// Without them routed briefs still work (the brief carries its own rules). Opened as an agent-chat dialog
// (props.routingSetup) from pond-chrome's Routing button, the Route popover and a routed brief.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, readTextFile, openOverlay, closeOverlay, run, exec, props, theme } from "herdr";
import { claudeDir, loadRoles } from "./model/route.js";
import { mono } from "./ui/primitives.js";

const REPO = "https://github.com/SimonBystromTableCheck/herdr-mods";
const ROUTER_CMDS = "/plugin marketplace add alexandernicholson/agent-router\n/plugin install agent-router@agent-router-tools";

// readTextFile resolves null for a missing file (it doesn't reject).
const exists = async path => (await readTextFile(path).catch(() => null)) !== null;

/** What's installed: { skill, window } (the /route skill, mods/pond-routing). */
export async function routingPieces() {
  const [skill, window] = await Promise.all([
    exists(`${await claudeDir()}/skills/route/SKILL.md`),
    exists(`${appHome()}/mods/pond-routing/mod.json`),
  ]);
  return { skill, window };
}

export const isRoutingSetup = p => Boolean(p?.routingSetup);

/** The wizard, as a dialog. */
export function openRoutingSetup() {
  openOverlay({ mod: "agent-chat", kind: "dialog", width: 580, height: 640, props: { routingSetup: true } });
}

/** The Routing window when the skill and the window are there, else the wizard. */
export async function openRouting() {
  const have = await routingPieces();
  if (have.window && have.skill) run("mod.open", { name: "pond-routing" });
  else openRoutingSetup();
}

// Copies one folder of the pond-routing item from a shallow clone of herdr-mods to $3, never over an existing one.
const INSTALL = `set -e
src_rel="$2"; dest="$3"
[ -e "$dest" ] && { echo "$dest already exists: left as it is" >&2; exit 3; }
command -v git >/dev/null 2>&1 || { echo "git isn't installed" >&2; exit 4; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git clone -q --depth 1 "$1" "$tmp/r"
[ -d "$tmp/r/$src_rel" ] || { echo "not in herdr-mods: $src_rel" >&2; exit 2; }
mkdir -p "$(dirname "$dest")"
cp -R "$tmp/r/$src_rel" "$dest"`;

export class RoutingSetup {
  constructor(cx) {
    this.d = null; this.busy = {}; this.errors = {}; this.copied = false;
    this.check(cx);
  }

  /** Looks at this machine: python3, git, the skill, the window, Agent Router. */
  check(cx) {
    this.checking = true;
    cx.spawn(async cx => {
      try {
        const run1 = (cmd, args) => exec(cmd, args, { timeout: 10000 }).then(r => r.code === 0 ? (r.stdout || r.stderr).trim() : null, () => null);
        const [python, git, pieces, roles, dir] = await Promise.all([
          run1("python3", ["--version"]), run1("git", ["--version"]), routingPieces(), loadRoles().catch(() => null), claudeDir(),
        ]);
        this.d = { python, git, ...pieces, router: Boolean(roles?.enabled), dir };
        this.checkError = null;
      } catch (e) { this.checkError = `Couldn't check this machine: ${e?.message ?? e}`; }
      this.checking = false;
      cx.notify();
    });
  }

  install(id, from, dest, cx) {
    this.busy[id] = true; delete this.errors[id]; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", ["-c", INSTALL, "routing-install", REPO, from, dest], { timeout: 120000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop());
        if (id === "window") {
          const c = await exec("herdr-app", ["check", dest], { timeout: 60000 }).catch(() => null);
          if (c && c.code !== 0) throw new Error(`installed, but herdr-app check failed: ${(c.stderr || c.stdout).trim().split("\n").pop()}`);
        }
      } catch (e) { this.errors[id] = String(e?.message ?? e); }
      this.busy[id] = false;
      this.check(cx);
    });
  }

  render(cx) {
    const t = theme(), d = this.d;
    const button = (id, label, primary, onClick, { busy, disabled } = {}) =>
      div().id(`rs-${id}`).h(28).px(12).flex().items_center().rounded(7).text_size(12)
        .when(primary, el => el.bg(disabled ? t.raised : t.accent).text_color(disabled ? t.dim : t.accent_foreground).font_semibold())
        .when(!primary, el => el.border_1().border_color(t.input).text_color(disabled ? t.dim : t.foreground))
        .when(!disabled && !busy, el => el.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
        .child(busy || label);
    const steps = [
      { id: "python", title: "Python 3", done: Boolean(d?.python),
        text: d?.python ? `${d.python}: records every routed brief in route-telemetry.sqlite (stdlib only).`
          : "Records every routed brief and reads its subagents back for the Route card and the Routing window. Install Python 3 (python.org or your package manager), then Check again." },
      { id: "skill", title: "The /route skill", done: d?.skill,
        text: d?.skill ? `In ${d.dir}/skills/route. New Claude sessions load it for routed briefs.`
          : `The lead's routing protocol: dispatch the stages to the roles named, label them, end with a receipt. Copies pond-routing/skills/route from herdr-mods into ${d?.dir ?? "~/.claude"}/skills/route.`,
        warn: d && !d.git ? "Needs git to fetch it." : null,
        action: ["Install the skill", cx => this.install("skill", "pond-routing/skills/route", `${d.dir}/skills/route`, cx), "Installing…"] },
      { id: "window", title: "The Routing window", done: d?.window,
        text: d?.window ? "mods/pond-routing: every route, hits and misses, the Tags editor. Open it below or from ⇄ in the sidebar's footer."
          : "Every route with its subagents and models, hits and misses over time, and the Tags editor. Copies the pond-routing mod from herdr-mods into mods/pond-routing (updatable from Pond settings).",
        warn: d && !d.git ? "Needs git to fetch it." : null,
        action: ["Install the window", cx => this.install("window", "pond-routing/mods/pond-routing", `${appHome()}/mods/pond-routing`, cx), "Installing…"] },
    ];
    const optional = [
      { id: "router", title: "Agent Router (optional)", done: d?.router,
        text: d?.router ? "Its roles are set: subagents run on the models you picked (Tags tab in the Routing window)."
          : "A Claude Code plugin that pins each role to a model (Haiku scouts, Opus reviewer…). It routes only on a gateway profile (ANTHROPIC_BASE_URL); without it the brief names a model per role and Claude Code's own Explore / general-purpose agents run. Install it from a Claude session, then set the role models in the Routing window's Tags tab.",
        code: d?.router ? null : ROUTER_CMDS,
        button: d?.router ? null : button("copy-router", this.copied ? "Copied" : "Copy the commands", false, cx => {
          cx.write_to_clipboard(ROUTER_CMDS); this.copied = true; cx.notify();
          cx.timer.after(1500, cx => { this.copied = false; cx.notify(); });
        }) },
    ];
    const row = (s, i) => {
      const badge = s.done
        ? div().size(18).flex_none().flex().items_center().justify_center().rounded_full().bg(t.ansi2).text_color(t.background).text_size(11).child("✓")
        : div().size(18).flex_none().flex().items_center().justify_center().rounded_full().border_1().border_color(t.accent).text_size(10.5).text_color(t.muted).child(String(i));
      return v_flex().id(`rs-step-${s.id}`).gap(6).p(10).rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(h_flex().gap(8).items_center().child(badge).child(div().flex_1().font_semibold().text_color(s.done ? t.muted : t.foreground).child(s.title)))
        .child(div().pl(26).text_size(11.5).text_color(t.dim).whitespace_normal().child(s.text))
        .when(Boolean(s.warn) && !s.done, el => el.child(div().pl(26).text_size(11.5).text_color(t.ansi3).child(s.warn)))
        .when(Boolean(s.code), el => el.child(div().ml(26).p(8).rounded(6).bg(t.surface).font_family(mono()).text_size(11).text_color(t.muted)
          .children(s.code.split("\n").map(l => div().child(l)))))
        .when(!s.done && (Boolean(s.action) || Boolean(s.button)), el => el.child(h_flex().pl(26).gap(8)
          .when(Boolean(s.action), el => el.child(button(`do-${s.id}`, s.action[0], true, s.action[1], { busy: this.busy[s.id] ? s.action[2] : null, disabled: !d || !d.git })))
          .when(Boolean(s.button), el => el.child(s.button))))
        .when(Boolean(this.errors[s.id]), el => el.child(div().pl(26).text_size(11.5).text_color(t.blocked).whitespace_normal().child(this.errors[s.id])));
    };
    const ready = Boolean(d?.skill && d?.window);
    const close = () => closeOverlay(props().overlay);
    return v_flex().id("routing-setup").size_full().p(16).gap(10).bg(t.popover ?? t.surface).text_color(t.foreground).text_size(13)
      .child(v_flex().gap(3)
        .child(div().text_size(15).font_semibold().child("Set up routing"))
        .child(div().text_size(11.5).text_color(t.dim).whitespace_normal().child("Routed briefs (#research, #review, #fix… in the chat) hand stages to cheaper subagents. They already work; these steps add the lead's protocol, the record and the Routing window. Installs come from herdr-mods; nothing else leaves this machine.")))
      .child(v_flex().id("routing-setup-steps").flex_1().min_h(0).overflow_y_scrollbar().gap(8)
        .children(steps.map((s, i) => row(s, i + 1)))
        .child(div().pt(4).text_size(11).font_medium().text_color(t.dim).child("OPTIONAL"))
        .children(optional.map((s, i) => row(s, steps.length + i + 1))))
      .child(h_flex().gap(8).pt(4).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child(this.checkError ?? (!d ? "Checking this machine…" : ready ? "Ready. New Claude sessions load the skill." : "Install the skill and the window to finish.")))
        .child(button("recheck", "Check again", false, cx => this.check(cx), { busy: this.checking ? "Checking…" : null }))
        .child(ready
          ? button("open", "Open the Routing window", true, () => { close(); run("mod.open", { name: "pond-routing" }); })
          : button("close", "Close", false, () => close())));
  }
}
