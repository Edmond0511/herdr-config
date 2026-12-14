import { div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState } from "gpui-base";
import { switchTo, sessionOf, chatKey } from "../common.js";
import { onWindows } from "../platform.js";
import { target, readPrompt, readScreen, pressKeys, sendMessage, inputBox } from "../terminal-fix3.js";
import { parsePrompt, looksLikePrompt, keysFor, typedAnswer, sameOption, previewKey, fullPreview } from "../model/prompts.js";
import { askDaemon } from "./session-reader.js";
import { shared } from "herdr";
import { COLUMN, mono, icon, keyButton, checkbox } from "../ui/primitives.js";
import { designPx } from "../measure.js";
import { askKind } from "../model/ask-kind.js";

const BODY_HEIGHT = 264;
const ROW_CHARS = 96;
const DESC_CHARS = 110;
const PREVIEW_OPTIONS = 0.36;
const PREVIEW_LABEL_CHARS = 28;
const ROW_PAUSE = 500;
const SCROLL_TRIES = 12;
const ROW_SETTLE = 3000;
const DAEMON_SKIP = 30000;
const REPLY_KEPT = 20000;

/** Whether an option's description needs a line of its own. */
function stacked(o) {
  return o.desc.length > 0 && o.label.length + o.desc.join(" ").length > ROW_CHARS;
}

/**
 * The height of a prompt's answers and options, up to where they scroll. `grown`: how much taller than one line the
 * answer boxes have grown (measured as drawn); the limit rises with it, so a growing answer stays in view.
 */
function bodyHeight(q, grown = 0) {
  const shown = q.options.filter(o => !o.next);
  const wrapped = o => q.preview ? (Math.ceil(o.label.length / PREVIEW_LABEL_CHARS) - 1) * 19 : 0;
  const rows = shown.reduce((sum, o) => sum + 34 + wrapped(o) + (stacked(o) ? Math.ceil(o.desc.join(" ").length / DESC_CHARS) * 19 : 0), 0) + (shown.length - 1) * 6;
  const answers = q.review?.answers.length ? q.review.answers.length * 21 + 24 : 0;
  const preview = q.preview ? q.preview.text.length * 17 + (q.preview.hidden ? 40 : 18) : 0;
  return Math.min(BODY_HEIGHT + grown, Math.max(rows + grown + answers, preview));
}

export class QuestionCard {
  /**
   * A question on the agent's screen: read, shown as a card, answered with the harness's keys. `host` is the view: its
   * `sending` lock, `note`, `key`, `list` and `zoom`.
   */
  constructor(host) {
    this.host = host;
    this.choices = null; this.screen = ""; this.unread = false; this.currentStep = "";
    this.cardFold = ""; this.cardFolded = false;
    this.rowInputs = {
      text: TextareaState.new({ placeholder: "Type something…", rows: 1 }),
      chat: TextareaState.new({ placeholder: "Chat about this…", rows: 1 }),
    };
    for (const [kind, box] of Object.entries(this.rowInputs)) {
      box.set_soft_wrap(true);
      box.set_auto_grow(1, 3);
      box.on("submit", (e, cx) => { if (!e?.shift) this.enterRow(kind, cx); });
      box.on("change", (_e, cx) => {
        if (Date.now() - (this.enterAt ?? 0) < 400) {
          const v = box.value(), trimmed = v.replace(/\r?\n$/, "");
          if (trimmed !== v) box.set_value(trimmed);
        }
        this.rowChanged(kind, cx);
      });
    }
  }

  /**
   * An answer row's height as drawn, in design px (herdr reports zoomed ones): past one line (34 px), the options
   * area grows by the difference.
   */
  rowSized(kind, height, cx) {
    const extra = Math.max(0, Math.round(height - 34));
    if ((this.rowExtra ??= {})[kind] === extra) return;
    this.rowExtra[kind] = extra;
    cx.notify();
  }

  /**
   * How much the answer boxes this question shows have grown, together (a box from an earlier question doesn't count).
   */
  grown(q) {
    const kinds = new Set(q.options.map(o => o.input).filter(Boolean));
    return Object.entries(this.rowExtra ?? {}).reduce((sum, [kind, extra]) => sum + (kinds.has(kind) ? extra : 0), 0);
  }

  /** Whether a question or an unparsed prompt is on screen (whether the card shows: shows(active)). */
  get showing() {
    return Boolean(this.choices || this.unread);
  }

  /** Forgets the question: another conversation is shown. */
  clear() {
    this.screen = ""; this.choices = null; this.unread = false; this.replyScreen = null;
    this.previews = new Map();
  }

  /**
   * Fills in a preview the terminal's height cut: in Chat, where the terminal isn't in view, it's read once per option
   * at the height it needs, and remembered.
   */
  showPreview(cx, t) {
    const q = this.choices;
    if (!q?.preview) return;
    this.previews ??= new Map();
    const key = previewKey(q);
    if (!q.preview.hidden) { this.previews.set(key, q.preview.text); return; }
    const known = this.previews.get(key);
    if (known) { q.preview = { text: known, hidden: 0 }; cx.notify(); return; }
    if (this.fetchingPreview || known === null || onWindows() || shared("herdr-chat.mode") !== "chat") return;
    this.fetchingPreview = true;
    this.previews.set(key, null);
    cx.spawn(async cx => {
      const r = await inputBox("tall", t, String(q.preview.hidden)).catch(() => null);
      const text = r?.box ? fullPreview(t.harness, r.box, q) : null;
      const moved = !this.choices || previewKey(this.choices) !== key;
      if (text) this.previews.set(key, text);
      else if (moved) this.previews.delete(key);
      this.fetchingPreview = false;
      if (target()?.address === t.address) this.showPreview(cx, t);
      cx.notify();
    });
  }

  /** Whether the prompt shown is still the one on screen. */
  async stillCurrent(t) {
    if (target()?.address !== t.address) return false;
    if (this.choices?.daemon) {
      const r = await askDaemon(t, { op: "pending", thread: this.daemonThread(t) });
      return Boolean(r.requests?.some(q => q.method === this.choices.daemon.method && q.params.itemId === this.choices.daemon.item));
    }
    const text = await readPrompt(t);
    if (text == null) return false;
    if (this.choices) return parsePrompt(t.harness, text)?.sig === this.choices.sig;
    return (target()?.status === "blocked" || this.unread) && Boolean(this.screen) && text === this.screen;
  }

  /** Acts on a choice of the prompt on screen, with the keys its harness takes. */
  choose(index, cx) {
    const t = target(), shown = this.choices;
    if (!t || !shown || this.host.sending) return;
    if (shown.daemon) { this.chooseDaemon(index, "", cx); return; }
    this.host.sending = true; cx.notify();
    cx.spawn(async cx => {
      try {
        await this.flushRow(t, cx);
        const text = await readPrompt(t);
        const now = text != null ? parsePrompt(t.harness, text) : null;
        if (!now || now.sig !== shown.sig || target()?.address !== t.address) throw new Error("The question changed. Review it again before answering.");
        const at = now.options.findIndex(o => sameOption(shown.options[index], o));
        if (at < 0) throw new Error("The question changed. Review it again before answering.");
        const r = await pressKeys(t, keysFor(t.harness, now, at));
        if (r.code !== 0) throw new Error(r.stderr || "Key send failed");
        if (!now.multi) { this.choices = null; this.screen = ""; this.unread = false; }
      } catch (e) { this.host.note = String(e?.message ?? e); }
      finally { this.host.sending = false; cx.notify(); this.lookAgain(cx, t); }
    });
  }

  /** Keeps a multi-select's text row on the terminal as it's typed, once typing pauses. */
  rowChanged(kind, cx) {
    const t = target();
    if (kind !== "text" || !this.choices?.multi || this.rowSetting || !t) return;
    this.rowDirty = true;
    this.rowEditedAt = Date.now();
    const token = this.rowToken = (this.rowToken ?? 0) + 1;
    cx.notify();
    cx.spawn(async cx => {
      await cx.sleep(ROW_PAUSE);
      if (token !== this.rowToken) return;
      await this.flushRow(t, cx);
      this.lookAgain(cx, t);
    });
  }

  /** The prompt with its text row on screen, scrolling a list cut off below it. */
  async revealRow(t, cx) {
    const read = async () => { const screen = await readPrompt(t); return screen != null ? parsePrompt(t.harness, screen) : null; };
    let now = await read();
    for (let i = 0; i < SCROLL_TRIES && now?.options.find(o => o.input === "text")?.hidden; i++) {
      await pressKeys(t, ["down"]);
      await cx.sleep(200);
      now = await read();
    }
    return now;
  }

  /** Puts a multi-select's typed text on the terminal, where text ticks the row and no text unticks it. */
  flushRow(t, cx) {
    this.rowChain = (this.rowChain ?? Promise.resolve()).then(async () => {
      if (!this.rowDirty) return;
      this.rowDirty = false;
      const now = await this.revealRow(t, cx);
      const index = now?.options.findIndex(o => o.input === "text" && !o.hidden) ?? -1;
      if (index < 0) return;
      const { before } = typedAnswer(t.harness, now, index);
      if (before.length) await pressKeys(t, before);
      await cx.sleep(150);
      await inputBox("fill", t, this.rowInputs.text.value().trim());
      this.rowEditedAt = Date.now();
      await cx.sleep(300);
    }).catch(e => { this.host.note = String(e?.message ?? e); });
    return this.rowChain;
  }

  /** Enter in an answer box: answers once, however many of its key and submit events arrive. */
  enterRow(kind, cx) {
    const now = Date.now();
    if (now - (this.enterAt ?? 0) < 300) return;
    this.enterAt = now;
    this.answerRow(kind, cx);
  }

  /** Sends what's typed in a text row of the prompt; an empty row is picked like any choice. */
  answerRow(kind, cx) {
    const shown = this.choices, index = shown?.options.findIndex(o => o.input === kind) ?? -1;
    if (index < 0) return;
    if (shown.daemon) { this.chooseDaemon(index, this.rowInputs[kind].value(), cx); return; }
    const box = this.rowInputs[kind], text = box.value().trim();
    const t = target();
    if (shown.multi && kind === "text") {
      if (t) cx.spawn(async cx => { this.rowToken = (this.rowToken ?? 0) + 1; await this.flushRow(t, cx); this.lookAgain(cx, t); });
      return;
    }
    if (!text) { this.choose(index, cx); return; }
    if (!t || this.host.sending) return;
    this.host.sending = true; cx.notify();
    cx.spawn(async cx => {
      try {
        const now = kind === "text" ? await this.revealRow(t, cx) : parsePrompt(t.harness, (await readPrompt(t)) ?? "");
        if (!now || now.sig !== shown.sig || target()?.address !== t.address) throw new Error("The question changed. Review it again before answering.");
        const at = now.options.findIndex(o => o.input === kind && !o.hidden);
        if (at < 0) throw new Error("Couldn't reach that row. Open the terminal to answer.");
        const { before } = typedAnswer(t.harness, now, at);
        const moved = await pressKeys(t, before);
        if (moved.code !== 0) throw new Error(moved.stderr || "Key send failed");
        await cx.sleep(300);
        const sent = await sendMessage(t, text, true);
        if (sent.code !== 0) throw new Error(sent.stderr || "Send failed");
        box.set_value("");
        this.choices = null; this.screen = ""; this.unread = false;
      } catch (e) { this.host.note = String(e?.message ?? e); }
      finally { this.host.sending = false; cx.notify(); this.lookAgain(cx, t); }
    });
  }

  press(key, cx) {
    const t = target();
    if (!t || this.host.sending) return;
    this.host.sending = true; cx.notify();
    cx.spawn(async cx => {
      try {
        if (key !== "esc") await this.flushRow(t, cx);
        if (key !== "esc" && !(await this.stillCurrent(t))) throw new Error("The prompt changed. Review it again before answering.");
        const r = await pressKeys(t, [key]);
        if (r.code !== 0) throw new Error(r.stderr || "Key send failed");
      } catch (e) { this.host.note = String(e); }
      finally { this.host.sending = false; cx.notify(); this.lookAgain(cx, t); }
    });
  }

  /** The conversation the chat shows, as the agent's daemon names it ("" for agents with no daemon). */
  daemonThread(t) {
    return t?.harness.daemon && this.host.key === chatKey(t) ? t.harness.daemon.thread(this.host.sessionPath) : "";
  }

  /**
   * The card for the request the agent's daemon has open for this conversation, or undefined to read the screen
   * instead, as for agents with no daemon, conversations the daemon has closed, and requests the terminal handles.
   */
  async readDaemon(t) {
    const thread = t.status === "blocked" ? this.daemonThread(t) : "";
    if (!thread || (this.daemonSkip?.thread === thread && Date.now() < this.daemonSkip.until)) return undefined;
    const r = await askDaemon(t, { op: "pending", thread });
    if (!r.open || r.error) { this.daemonSkip = { thread, until: Date.now() + DAEMON_SKIP }; return undefined; }
    const request = (r.requests ?? []).sort((a, b) => (a.params.startedAtMs ?? 0) - (b.params.startedAtMs ?? 0) || a.id - b.id)[0];
    if (!request) return undefined;
    const shown = this.choices?.daemon;
    if (shown && shown.method === request.method && shown.item === request.params.itemId) return this.choices;
    this.daemonRequest = request;
    return t.harness.daemon.choices(request) ?? undefined;
  }

  /** Puts a daemon request's card up: its step, and an empty text row for a new question. */
  showDaemon(choices) {
    if (choices !== this.choices) this.rowInputs.text.set_value("");
    this.choices = choices; this.screen = `daemon:${choices.daemon.item}`; this.unread = false;
    this.currentStep = choices.steps[choices.daemon.step ?? 0]?.label ?? "";
  }

  /** Answers the daemon's request with a row's decision (or shows the next question, for a request with several). */
  chooseDaemon(index, typed, cx) {
    const t = target(), shown = this.choices, reply = shown && t?.harness.daemon ? t.harness.daemon.reply(shown, index, typed) : null;
    if (!t || !reply || this.host.sending) return;
    if (reply.step !== undefined) { this.showDaemon(t.harness.daemon.choices(this.daemonRequest, reply.step, reply.answers)); cx.notify(); return; }
    this.host.sending = true; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await askDaemon(t, { op: "answer", thread: this.daemonThread(t), method: shown.daemon.method, item: shown.daemon.item, result: reply.result });
        if (r.why === "gone") throw new Error("The question changed. Review it again before answering.");
        if (!r.ok) throw new Error(`Answer this one in ${t.label}'s terminal (${r.error || r.why}).`);
        if (typed) this.rowInputs.text.set_value("");
        this.choices = null; this.screen = ""; this.unread = false;
      } catch (e) { this.host.note = String(e?.message ?? e); }
      finally { this.host.sending = false; cx.notify(); this.lookAgain(cx, t); }
    });
  }

  /** Reads the screen soon after keys, since a blocked agent reports no change when a question moves on. */
  lookAgain(cx, t) {
    cx.spawn(async cx => {
      for (const ms of [250, 700]) {
        await cx.sleep(ms);
        if (target()?.address === t.address) this.read(cx, target());
      }
    });
  }

  /** Folds the prompt card down to its title row, or opens it again. */
  toggle(cx) {
    this.cardFolded = !this.cardFolded;
    if (this.host.list.following) this.host.list.follow();
    cx.notify();
  }

  /** What the agent is waiting on (model/ask-kind.js), worked out once per screen, prompt and status. */
  askFor(active) {
    const key = [active?.address, active?.status, active?.kind];
    const c = this.askCache;
    if (c && c.choices === this.choices && c.unread === this.unread && c.screen === this.screen && c.key.every((v, i) => v === key[i])) return c.ask;
    const ask = askKind({ active, choices: this.choices, unread: this.unread, screenText: this.screen });
    this.askCache = { key, choices: this.choices, unread: this.unread, screen: this.screen, ask };
    return ask;
  }

  /** Whether the card shows for this agent: the one answer the card, main.js and the composer all use. */
  shows(active) {
    // A native chat has no terminal prompt to read: its approvals come from the bridge (controls.js).
    return Boolean(active && !active.native && this.askFor(active));
  }

  /** The person's last message in this conversation: what Retry sends again after an API error. */
  lastSent() {
    const m = [...(this.host.reader?.session?.messages ?? [])].reverse().find(m => m.kind === "message" && m.role === "user");
    return String(m?.text ?? "").trim();
  }

  /**
   * Retry after an API error: Claude Code asks for the message again, so the composer sends the last one as a preset
   * (its blocked-screen check makes sure the error is still what's on screen).
   */
  retry(cx) {
    const text = this.lastSent(), t = target();
    if (!text || !t || this.host.sending || !this.host.composer) return;
    this.host.composer.sendPreset(text, cx);
    this.lookAgain(cx, t);
  }

  /** The card's colour, icon, title and subtitle for each kind of ask. */
  look(t, ask, active, q) {
    const who = active.label;
    if (ask.kind === "permission") return { tone: t.blocked, glyph: "shield", title: ask.title, sub: `${who} needs permission`, gist: ask.code[0] ?? ask.prompt };
    if (ask.kind === "question") return {
      tone: t.accent, glyph: "question", title: q.review ? "Review your answers" : `${who} is asking`,
      sub: q.multi ? "Pick all that apply" : q.steps.length > 1 ? `${q.steps.length} questions` : "Pick one", gist: q.question.at(-1) ?? "",
    };
    if (ask.kind === "error") return { tone: t.ansi1 || t.blocked, glyph: ask.retry ? "rotate-cw" : "x", title: ask.title, sub: `${who}'s request failed`, gist: ask.detail };
    return { tone: t.muted, glyph: "message", title: "Waiting in the terminal", sub: `${who} needs your input`, gist: ask.excerpt.at(-1)?.trim() ?? "" };
  }

  /** One option of a question, as a row: a choice, a typed answer box, or (Windows multi-select) a pointer to the terminal. */
  optionRow(t, q, o, i, active) {
    if (o.next) return null;
    if (o.input && q.multi && o.input === "text" && onWindows()) return h_flex().id(`choice-${i}`).flex_none().w_full().px(10).py(5).gap(7).items_center().rounded(7)
      .border_1().border_color(t.border).bg(t.background).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click(() => switchTo("terminal", sessionOf(active)))
      .child(checkbox(t, Boolean(o.checked)))
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.muted).child(o.typed ? `${o.typed} (edit it in the terminal)` : "Type your own answer in the terminal"));
    if (o.input) return v_flex().id(`choice-${i}`).flex_none().w_full().px(10).py(5).rounded(7)
      .border_1().border_color(t.border).bg(t.background)
      .on_size_change((size, cx) => this.rowSized(o.input, designPx(size.height, this.host.zoom ?? 1), cx))
      .child(h_flex().gap(7).items_start()
        .child(o.checked === undefined
          ? div().flex_none().text_size(12).text_color(t.dim).child(o.n ? `${o.n}.` : "")
          : checkbox(t, Boolean(this.rowInputs.text.value().trim())))
        .child(div().flex_1().min_w(0)
          .on_key_down((e, cx) => {
            if (e.key !== "enter" || e.modifiers.shift || e.modifiers.alt) return;
            cx.stop_propagation();
            this.enterRow(o.input, cx);
          })
          .child(Textarea.new(this.rowInputs[o.input]).w_full().text_size(12.5).text_color(t.foreground))));
    const on = q.options.some(x => x.answered) ? o.answered : o.selected;
    return v_flex().id(`choice-${i}`).flex_none().w_full().px(10).py(6).gap(1).rounded(7)
      .border_1().border_color(on ? t.accent : t.border).bg(on ? t.accent.slice(0, 7) + "12" : t.background).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.choose(i, cx))
      .child(h_flex().gap(7).items_center()
        .child(o.checked === undefined
          ? div().flex_none().text_size(12).text_color(on ? t.accent : t.dim).child(o.n ? `${o.n}.` : "→")
          : checkbox(t, o.checked))
        .child(div().when(o.desc.length > 0 && !stacked(o), el => el.flex_none()).when(o.desc.length === 0 || stacked(o), el => el.flex_1().min_w(0)).text_size(12.5).text_color(t.foreground).child(o.label))
        .when(o.desc.length > 0 && !stacked(o), el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(o.desc.join(" "))))
        .when(Boolean(o.answered), el => el.child(icon("check", 12, t.accent))))
      .when(stacked(o), el => el.child(div().pl(19).text_size(11.5).text_color(t.muted).child(o.desc.join(" "))));
  }

  /** The cleaned screen, under a "Show screen" disclosure. */
  screenToggle(t) {
    return h_flex().id("k-screen").h(24).px(8).gap(4).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.screenOpen = !this.screenOpen; if (this.host.list.following) this.host.list.follow(); cx.notify(); })
      .child(icon(this.screenOpen ? "chevron-down" : "chevron-right", 12, t.dim))
      .child(this.screenOpen ? "Hide screen" : "Show screen");
  }

  screenBlock(t, lines, id = "prompt-screen") {
    return div().id(id).flex_none().max_h(200).overflow_y_scrollbar().px(10).py(8).rounded(8).bg(t.background)
      .font_family(mono()).text_size(11.5).text_color(t.muted)
      .child(lines.length ? lines.join("\n") : "Nothing readable on screen: open the terminal.");
  }

  /** A question: breadcrumb steps, the question, its options (and preview), Submit for a multi-select. */
  questionBody(t, q, active, key) {
    const next = q.options.findIndex(o => o.next);
    return v_flex().gap(7)
      .when(q.steps.length > 0, el => el.child(h_flex().gap(3).items_center().flex_wrap()
        .when(!q.daemon, el => el.child(key("k-back", "←", "left")))
        .children(q.steps.flatMap((s, i) => {
          const here = q.steps.length === 1 || s.label === this.currentStep;
          const crumb = h_flex().id(`step-${i}`).h(24).px(8).gap(5).items_center().rounded(6).text_size(12)
            .text_color(here || s.done ? t.foreground : t.muted)
            .when(here, el => el.bg(t.selected))
            .child(s.done ? icon("check", 11, t.done || t.accent) : div().text_size(11).text_color(here ? t.accent : t.dim).child(String(i + 1)))
            .child(s.label);
          return i ? [div().text_size(12).text_color(t.dim).child("·"), crumb] : [crumb];
        }))
        .when(!q.daemon, el => el.child(key("k-forward", "→", "right")))))
      .when(q.question.length > 1, el => el.child(div().flex_none().h(Math.min(90, q.question.slice(0, -1).length * 17 + 10)).overflow_y_scrollbar().px(8).py(4).rounded(6).bg(t.background)
        .font_family(mono()).text_size(11).text_color(t.muted).child(q.question.slice(0, -1).join("\n"))))
      .child(div().text_size(13.5).text_color(t.foreground).child(q.question.at(-1) ?? ""))
      .when(Boolean(q.review?.warning), el => el.child(div().text_size(11.5).text_color(t.blocked).child(q.review.warning)))
      .child(h_flex().flex_none().w_full().gap(8).items_start()
        .child(v_flex().id("prompt-body").flex_none().when(!q.preview, el => el.w_full()).when(Boolean(q.preview), el => el.w(COLUMN * PREVIEW_OPTIONS)).h(bodyHeight(q, this.grown(q))).overflow_y_scrollbar().gap(6)
          .when(Boolean(q.review?.answers.length), el => el.child(v_flex().flex_none().gap(2).px(10).py(6).rounded(8).bg(t.background)
            .children(q.review.answers.map(a => h_flex().gap(8).items_baseline()
              .child(div().flex_none().w(150).truncate().text_size(11.5).text_color(t.muted).child(a.question))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(a.answer || "Not answered"))))))
          .children(q.options.map((o, i) => this.optionRow(t, q, o, i, active)).filter(Boolean)))
        .when(Boolean(q.preview), el => el.child(v_flex().id("prompt-preview").flex_1().min_w(0).h(bodyHeight(q, this.grown(q))).overflow_scrollbar().gap(6).px(10).py(6).rounded(7).bg(t.background)
          .child(v_flex().flex_none().font_family(mono()).text_size(11.5).text_color(t.foreground)
            .children(q.preview.text.map(line => div().flex_none().min_h(16).whitespace_nowrap().child(line || " "))))
          .when(q.preview.hidden > 0, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${q.preview.hidden} more line${q.preview.hidden === 1 ? "" : "s"} hidden: open the terminal to read them`))))))
      .when(q.more, el => el.child(div().text_size(11.5).text_color(t.dim).child("More choices below: use ↓ or open the terminal.")))
      .child(h_flex().gap(6).flex_wrap().items_center()
        .when(q.more || Boolean(q.preview), el => el.child(key("k-up", "↑", "up")).child(key("k-down", "↓", "down")))
        .child(key("k-esc", "Esc", "esc"))
        .child(div().flex_1())
        .child(key("k-term", "Open terminal", "terminal"))
        .when(next >= 0, el => el.child(this.action(t, "k-next", q.steps.length > 1 && !q.review ? "Next" : "Submit", "solid", (_e, cx) => this.choose(next, cx), q.steps.length > 1 && !q.review ? "chevron-right" : "check"))));
  }

  /** A real button: "solid" (the primary action), "outline" or "quiet" (a muted one that warms on hover). */
  action(t, id, label, style, onClick, glyph = null, tip = "") {
    const solid = style === "solid", quiet = style === "quiet";
    return h_flex().id(id).h(28).px(12).gap(6).items_center().rounded(7).cursor_pointer().text_size(12.5).flex_none()
      .when(solid, el => el.bg(t.solid).text_color(t.solid_foreground).font_medium().hover(s => s.bg(t.accent).text_color(t.accent_foreground)))
      .when(style === "outline", el => el.border_1().border_color(t.input).bg(t.background).text_color(t.foreground).hover(s => s.bg(t.hover)))
      .when(quiet, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.blocked)))
      .when(Boolean(tip), el => el.tooltip(tip))
      .on_click(onClick)
      .when(Boolean(glyph), el => el.child(icon(glyph, 13, solid ? t.solid_foreground : quiet ? t.muted : t.foreground)))
      .child(label);
  }

  /** A permission: what it would run, in a code block, then Allow / Always allow / Deny, each the matching option. */
  permissionBody(t, q, ask, active, key) {
    const choose = i => (_e, cx) => this.choose(i, cx);
    const label = i => q.options[i]?.label ?? "";
    return v_flex().gap(8)
      // A plain block, not a scroll area: a scroller in this column reserved its whole max height and pushed the buttons out.
      .when(ask.code.length > 0, el => el.child(div().id("perm-code").w_full().px(10).py(7).rounded(8)
        .bg(t.background).border_1().border_color(t.border).font_family(mono()).text_size(12).text_color(t.foreground).whitespace_normal()
        .child(ask.code.slice(0, 6).join("\n"))
        .when(ask.code.length > 6, b => b.child(div().pt(4).text_size(11).text_color(t.dim).child(`+${ask.code.length - 6} more lines · Open terminal to see all`)))))
      .when(ask.context.length > 0, el => el.child(div().text_size(11.5).text_color(t.muted).child(ask.context.join(" "))))
      .when(Boolean(ask.prompt), el => el.child(div().text_size(12.5).text_color(t.foreground).child(ask.prompt)))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .when(ask.allow >= 0, el => el.child(this.action(t, `choice-${ask.allow}`, "Allow", "solid", choose(ask.allow), "check", label(ask.allow))))
        .when(ask.always >= 0, el => el.child(this.action(t, `choice-${ask.always}`, "Always allow", "outline", choose(ask.always), "shield", label(ask.always))))
        .when(ask.deny >= 0, el => el.child(this.action(t, `choice-${ask.deny}`, "Deny", "quiet", choose(ask.deny), "x", label(ask.deny))))
        .child(div().flex_1())
        .child(key("k-term", "Open terminal", "terminal")))
      .when(Boolean(ask.scope), el => el.child(div().text_size(11.5).text_color(t.dim).child(`Always allow: ${ask.scope}`)))
      .when(ask.extras.length > 0, el => el.child(v_flex().gap(6).children(ask.extras.map(i => this.optionRow(t, q, q.options[i], i, active)).filter(Boolean))));
  }

  /** An API error: what went wrong in words, Retry (sends the last message again) and the terminal. */
  errorBody(t, ask, key) {
    const last = this.lastSent();
    const short = last.length > 80 ? `${last.slice(0, 79)}…` : last;
    return v_flex().gap(8)
      .when(Boolean(ask.detail) && ask.detail !== ask.title, el => el.child(div().text_size(12.5).text_color(t.muted).child(ask.detail)))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .when(Boolean(last), el => el.child(this.action(t, "k-retry", this.host.sending ? "Sending…" : "Retry", ask.retry ? "solid" : "outline",
          (_e, cx) => this.retry(cx), "rotate-cw", `Send your last message again: “${short}”`)))
        .child(key("k-term", "Open terminal", "terminal"))
        .child(div().flex_1())
        .child(this.screenToggle(t)))
      .when(!last, el => el.child(div().text_size(11.5).text_color(t.dim).child("Send your message again from the box below to retry.")))
      .when(Boolean(last) && !ask.retry, el => el.child(div().text_size(11.5).text_color(t.dim).child("Trying again will likely fail the same way until this is fixed.")))
      .when(Boolean(this.screenOpen), el => el.child(this.screenBlock(t, ask.lines)));
  }

  /** A screen with no prompt it can read: its last lines, cleaned, and the keys. */
  unknownBody(t, ask, key) {
    return v_flex().gap(8)
      .child(div().id("prompt-excerpt").flex_none().px(10).py(8).rounded(8).bg(t.background).font_family(mono()).text_size(12).text_color(t.foreground)
        .child(ask.excerpt.length ? ask.excerpt.join("\n") : "Open the terminal to see what it's waiting for."))
      .child(h_flex().gap(6).flex_wrap().items_center()
        .child(key("k-up", "↑", "up")).child(key("k-down", "↓", "down"))
        .child(key("k-enter", "Enter", "enter")).child(key("k-esc", "Esc", "esc"))
        .child(div().flex_1())
        .when(ask.lines.length > ask.excerpt.length, el => el.child(this.screenToggle(t)))
        .child(key("k-term", "Open terminal", "terminal")))
      .when(Boolean(this.screenOpen) && ask.lines.length > ask.excerpt.length, el => el.child(this.screenBlock(t, ask.lines)));
  }

  /** The card for what the agent waits on: a permission, a question, an error or an unread screen, each its own. */
  render(t, active) {
    if (active?.native) return null;
    const ask = active ? this.askFor(active) : null;
    if (!ask) return null;
    const q = ask.kind === "permission" || ask.kind === "question" ? this.choices : null;
    const fold = q ? JSON.stringify(q.steps.length ? q.steps.map(s => s.label) : q.question) : `${ask.kind}:${active.address}`;
    if (fold !== this.cardFold) { this.cardFold = fold; this.cardFolded = false; this.screenOpen = false; }
    const look = this.look(t, ask, active, q);
    const tone = String(look.tone || t.blocked).slice(0, 7);
    const titleRow = h_flex().id("card-title").gap(9).items_center().cursor_pointer().on_click((_e, cx) => this.toggle(cx))
      .child(div().size(24).flex_none().rounded(7).flex().items_center().justify_center().bg(tone + "24").child(icon(look.glyph, 14, tone)))
      .child(h_flex().flex_1().min_w(0).gap(7).items_baseline()
        .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(look.title))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
          .child(this.cardFolded && look.gist ? look.gist : look.sub)))
      .child(icon(this.cardFolded ? "chevron-right" : "chevron-down", 14, t.dim));
    const shell = v_flex().flex_none().w_full().max_w(COLUMN).rounded(12).border_1().border_color(tone + "99").bg(t.surface);
    if (this.cardFolded) return shell.px(10).py(8).child(titleRow);
    const key = (id, label, k) => keyButton(t, id, label, (_e, cx) => k === "terminal" ? switchTo("terminal", sessionOf(active)) : this.press(k, cx));
    const body = ask.kind === "permission" ? this.permissionBody(t, q, ask, active, key)
      : ask.kind === "question" ? this.questionBody(t, q, active, key)
      : ask.kind === "error" ? this.errorBody(t, ask, key)
      : this.unknownBody(t, ask, key);
    return shell.p(10).gap(9).child(titleRow).child(body);
  }

  /** Reads the agent's screen for a question while it works or is blocked (Pi asks while working). */
  read(cx, t) {
    if (t.status !== "blocked" && t.status !== "working") {
      if (this.replyScreen && !this.replyScreen.goneAt) this.replyScreen = { ...this.replyScreen, goneAt: Date.now() };
      if (this.screen) { this.screen = ""; this.choices = null; this.unread = false; cx.notify(); }
      return;
    }
    if (this.readingScreen) { this.screenAgain = true; return; }
    this.readingScreen = true;
    cx.spawn(async cx => {
      try {
        const fromDaemon = await this.readDaemon(t);
        if (fromDaemon) {
          if (fromDaemon !== this.choices) { this.showDaemon(fromDaemon); cx.notify(); }
          return;
        }
        const text = (await readPrompt(t)) ?? "";
        if (text !== this.screen) {
          await this.readReply(t, text);
          this.screen = text; this.choices = parsePrompt(t.harness, text);
          this.showPreview(cx, t);
          this.unread = !this.choices && looksLikePrompt(text);
          this.syncRowBox();
          this.readStep(cx, t);
          cx.notify();
        }
      } finally {
        this.readingScreen = false;
        if (this.screenAgain) { this.screenAgain = false; const now = target(); if (now && chatKey(now) === this.host.key) this.read(cx, now); }
      }
    });
  }

  /**
   * Keeps the whole screen while Claude Code asks: the reply above the question isn't in its log until the question is
   * answered, so the chat shows it from here (replyFromScreen). Once the prompt goes, the screen stays a little while,
   * until the log has the reply.
   */
  async readReply(t, prompt) {
    const asking = t.status === "blocked" && t.harness?.reader === "claude-code" && (parsePrompt(t.harness, prompt) || looksLikePrompt(prompt));
    if (!asking) {
      if (this.replyScreen && !this.replyScreen.goneAt) this.replyScreen = { ...this.replyScreen, goneAt: Date.now() };
      return;
    }
    const screen = await readScreen(t, 0);
    if (screen) this.replyScreen = { key: this.host.key, screen };
  }

  /** The screen the reply above a question is read from, or null (another session, or long since answered). */
  screenForReply() {
    const r = this.replyScreen;
    if (!r || r.key !== this.host.key) return null;
    if (r.goneAt && Date.now() - r.goneAt > REPLY_KEPT) { this.replyScreen = null; return null; }
    return r.screen;
  }

  /** Shows a multi-select's typed text in its box, and clears the box when the question changes. */
  syncRowBox() {
    if (this.rowDirty) return;
    const q = this.choices, page = q?.question.join("\n") ?? "";
    const box = this.rowInputs.text, kept = this.rowKept ??= new Map();
    const typed = q?.options.find(o => o.input === "text")?.typed;
    const moved = page !== this.rowPage;
    if (moved && this.rowPage) kept.set(this.rowPage, box.value());
    this.rowPage = page;
    if (typed === undefined && !moved) return;
    if (!moved && Date.now() - (this.rowEditedAt ?? 0) < ROW_SETTLE) return;
    const text = typed ?? kept.get(page) ?? "";
    if (box.value() === text) return;
    this.rowSetting = true;
    box.set_value(text);
    this.rowSetting = false;
  }

  /** Finds which step a prompt is on when it changes page: the screen's text doesn't show it, only its colours. */
  readStep(cx, t) {
    const sig = JSON.stringify([this.choices?.question, this.choices?.steps]);
    if (sig === this.stepSig) return;
    this.stepSig = sig; this.currentStep = "";
    if (!(this.choices?.steps.length > 1) || onWindows()) return;
    cx.spawn(async cx => {
      const r = await inputBox("step", t);
      if (this.stepSig === sig && r.box) { this.currentStep = r.box; cx.notify(); }
    });
  }
}
