import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { mono } from "./primitives.js";
import { modelName, tagColor } from "../model/route.js";

// A routed turn's receipt (model/receipt.js) as a timeline. Each stage is a node on a rail (its dot in the tag's colour), then the
// #tag and its models on one line, then the stage's Markdown. Deviations and notes close the story as hollow nodes.

// The route's verdict, as routeStatus in agents-card.js words it: its label and the theme colour it takes.
const VERDICT = { hit: ["hit", "ansi2"], partial: ["partial", "working"], miss: ["miss", "blocked"], unplanned: ["unplanned", "working"], "n/a": ["no subagents", "muted"] };
// A route that hasn't reached its verdict yet: its state's label and colour.
const STATE = { sent: ["waiting", "dim"], running: ["running", "working"], lost: ["never reached chat", "blocked"], failed: ["failed", "blocked"], stalled: ["stopped early", "working"] };

/** The header's telemetry strip: "hit · scout 4/4 · reviewer 1/1", coloured by verdict. Null when there is no status. */
function strip(t, key, status) {
  if (!status) return null;
  let label, color;
  if (status.status === "done" || !STATE[status.status]) {
    const v = VERDICT[status.verdict] ?? [String(status.verdict ?? ""), "muted"];
    label = v[0];
    color = t[v[1]] ?? t.muted;
  } else {
    label = STATE[status.status][0];
    color = t[STATE[status.status][1]] ?? t.muted;
  }
  const roles = Object.entries(status.roles ?? {}).map(([r, x]) => `${r} ${x?.got ?? 0}/${x?.want ?? 0}`);
  const tip = [`Route ${status.route ?? ""}`.trim(), ...(status.issues ?? []).map(i => `· ${i}`)].filter(Boolean).join("\n");
  return h_flex().id(`${key}-strip`).h(20).min_w(0).gap(6).items_center().font_family(mono()).text_size(11)
    .tooltip(tip || "Saved in route-telemetry.sqlite")
    .child(div().flex_none().text_color(color).child(label))
    .when(roles.length > 0, el => el.child(div().flex_none().text_color(t.dim).child("·"))
      .child(div().min_w(0).truncate().text_color(t.muted).child(roles.join(" · "))));
}

/** A model as a subtle badge on the node's title line. */
function badge(t, id, name) {
  return div().id(id).h(18).px(6).flex_none().flex().items_center().rounded(5).border_1().border_color(t.border)
    .font_family(mono()).text_size(10.5).text_color(t.muted).child(name);
}

/**
 * One node of the rail: its dot (filled, or hollow for the labelled items), the rail down to the next node, and the
 * node's title line, Markdown body and dim item lines. The last node has no rail below it.
 */
function node(t, ctx, n, last) {
  const dot = n.hollow
    ? div().size(10).rounded(5).border_1().border_color(n.color).bg(t.background)
    : div().size(10).rounded(5).bg(n.color);
  const left = v_flex().w(10).flex_none().items_center()
    .child(dot.mt(4))
    .when(!last, el => el.child(div().flex_1().w(2).rounded(1).bg(t.border)));
  const title = n.mono
    ? div().flex_none().font_family(mono()).text_size(12).font_medium().text_color(n.color).child(n.title)
    : div().flex_none().text_size(12.5).font_medium().text_color(n.color).child(n.title);
  const right = v_flex().flex_1().min_w(0).gap(6).pb(last ? 0 : 22)
    .child(h_flex().w_full().h(18).gap(8).items_center().child(title).children(n.models.map((m, j) => badge(t, `${n.id}-b${j}`, m))))
    .when(Boolean(n.body), el => el.child(div().w_full().text_size(13.5).text_color(t.foreground).child(ctx.md(`${n.id}-md`, n.body))))
    .children(n.items.map((s, i) => div().w_full().text_size(12.5).text_color(t.dim).child(ctx.md(`${n.id}-i${i}`, s))));
  return h_flex().id(`${n.id}-node`).w_full().items_stretch().gap(12).child(left).child(right);
}

/** The receipt as a timeline: a header, then the route's stages, deviations and notes down a rail. */
export function receiptView(t, receipt, ctx) {
  const r = receipt ?? {};
  const key = ctx.key;
  const stages = Array.isArray(r.stages) ? r.stages : [];
  const devs = Array.isArray(r.deviations) ? r.deviations.map(String) : [];
  const notes = Array.isArray(r.notes) ? r.notes : [];

  const nodes = [
    ...stages.map((s, i) => ({
      id: `${key}-s${i}`, mono: true, color: tagColor(t, ctx.tags?.[s.tag]), title: `#${s.tag ?? ""}`,
      models: (Array.isArray(s.models) ? s.models : []).map(modelName), body: String(s.text ?? "").trim(), items: [],
    })),
    ...(devs.length ? [{ id: `${key}-dev`, hollow: true, color: t.working, title: "Deviations", models: [], body: "", items: devs }] : []),
    ...notes.map((n, i) => ({
      id: `${key}-n${i}`, hollow: true, color: t.accent, title: String(n.label ?? "Note"), models: [],
      body: String(n.text ?? "").trim(), items: (Array.isArray(n.items) ? n.items : []).map(String),
    })),
  ];

  const head = h_flex().id(`${key}-head`).w_full().h(26).gap(10).items_center()
    .child(div().flex_none().text_size(13.5).font_medium().text_color(t.foreground).child("Receipt"))
    .child(div().min_w(0).truncate().font_family(mono()).text_size(11).text_color(t.dim).child(String(r.id ?? "")))
    .child(div().flex_1())
    .when(Boolean(ctx.status), el => el.child(strip(t, key, ctx.status)));

  return v_flex().id(`${key}-receipt`).w_full().gap(14).child(head)
    .when(nodes.length === 0, el => el.child(div().text_size(12.5).text_color(t.dim).child("No stages in this receipt")))
    .children(nodes.map((n, i) => node(t, ctx, n, i === nodes.length - 1)));
}
