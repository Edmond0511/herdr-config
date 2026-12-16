import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL(`./${name}.js`, import.meta.url);
const turn = () => new Promise(resolve => setImmediate(resolve));

test("the local probe only finds executables and never runs them", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "writer path "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ["claude", "codex", "copilot.cmd", "copilot.exe"]) {
    await writeFile(join(dir, name), "#!/bin/sh\necho ran > marker\n", { mode: name === "claude" ? 0o644 : 0o755 });
  }
  for (const windows of [false, true]) {
    const sh = args => ({ code: 0, stdout: execFileSync("/bin/sh", args, { cwd: dir, env: { PATH: dir }, encoding: "utf8" }) });
    const api = functionsFrom(source("write"), { sh, home: () => dir, needsGit: () => windows }, ["available"]);
    assert.deepEqual([...await api.available()], [windows ? "copilot" : "codex"]);
  }
  assert.ok(!(await readdir(dir)).includes("marker"));
});

// Exercise the real nextCommand loop and the rendered sparkle against a remote worktree.
function setup(installed, saved = null, failure = null) {
  const calls = [], probes = [], labels = [];
  let command, click, field = "";
  const write = functionsFrom(source("write"), {
    needsGit: () => false, home: () => "/local",
    sh: async (args, opts) => {
      probes.push({ args, opts });
      return { code: 0, stdout: (await installed).join("\r\n") };
    },
  }, ["WRITERS", "available", "writer"]);
  write.gather = async ({ root, on }) => { calls.push([root, on]); return {}; };
  write.prompt = () => "project data";
  write.write = async who => { calls.push(who.id); return failure ? { error: failure } : { message: "Generated" }; };
  const make = () => {
    let id;
    const el = new Proxy({}, { get: (_, method) => (...args) => {
      if (method === "id") id = args[0];
      if (method === "when" && args[0]) args[1](el);
      if (method === "on_click" && id === "git-write") click = args[0];
      if (method === "child" && typeof args[0] === "string") labels.push(args[0]);
      return el;
    } });
    return el;
  };
  const state = { new: () => ({ value: () => field, set_value: text => { field = text; }, set_auto_grow() {}, on() {} }) };
  const panel = view(source("main"), {
    write, nextCommand: () => new Promise(resolve => { command = resolve; }),
    localStorage: { getItem: key => key === "writer" ? saved : null },
    props: () => ({}), checking: () => false, git: { parseStatus: () => ({}) },
    TextareaState: state, InputState: state, VirtualListScrollHandle: { new() {} },
    div: make, h_flex: make, svg: make,
  });
  const cx = { spawn: fn => fn(cx), timer: { every() {} }, focus_handle() {}, stop_propagation() {}, notify() {} };
  panel.init({}, cx);
  Object.assign(panel, { root: "/repo", on: "remote", sel: { kind: "work" }, status: { staged: [1], unstaged: [] } });
  panel.showDraft(JSON.stringify([panel.on, panel.root]));
  panel.setDraft(panel.draftKey, "Draft");
  const label = () => { labels.length = 0; panel.writerButton({}, 1); return labels[0]; };
  const run = async action => {
    if (action === "sparkle") { label(); click({}, cx); }
    else command(action);
    await turn();
  };
  return { panel, calls, probes, label, run, cx };
}

for (const action of ["sparkle", "write"]) {
  for (const [installed, id, label] of [
    [["claude"], "claude:haiku", "Claude · Haiku"],
    [["codex"], "codex:gpt-6-luna", "Codex · GPT-6 Luna"],
    [["copilot"], "copilot:auto", "Copilot · Auto"],
    [["copilot", "codex"], "codex:gpt-6-luna", "Codex · GPT-6 Luna"],
    [["copilot", "codex", "claude"], "claude:haiku", "Claude · Haiku"],
  ]) {
    test(`${action} shows and uses ${id} with ${installed}`, async () => {
      const { panel, calls, probes, label: shown, run } = setup(installed);
      await turn();
      assert.equal(shown(), label);
      assert.equal(probes.length, 1);
      assert.equal(probes[0].opts.cwd, "/local");
      assert.equal(probes[0].opts.on, undefined);
      assert.deepEqual(Array.from(probes[0].args.slice(4)), ["claude", "codex", "copilot"]);
      assert.deepEqual(calls, []);
      await run(action);
      assert.deepEqual(calls, [["/repo", "remote"], id]);
      assert.equal(panel.message, "Generated");
      assert.equal(panel.pending.writer, undefined);
    });
  }

  test(`${action} with no CLI offers setup and leaves manual commit available`, async () => {
    const { panel, calls, run, cx, label } = setup([]);
    await turn();
    assert.match(label(), /Set up/);
    await run(action);
    assert.match(panel.note.error, /Install.*Git: Refresh/);
    assert.deepEqual(calls, []);
    let request;
    panel.ask = r => { request = r; };
    panel.commit(cx);
    assert.equal(request.message, "Draft");
  });

  for (const missing of [true, false]) {
    test(`${action} keeps a ${missing ? "missing" : "failing"} saved writer and offers the picker`, async () => {
      const { panel, calls, run, label } = setup(missing ? ["claude"] : ["claude", "codex"], "codex:gpt-6.1-terra", "Login required");
      await turn();
      assert.equal(label(), "Codex · GPT-6.1 Terra");
      await run(action);
      assert.deepEqual(calls, missing ? [] : [["/repo", "remote"], "codex:gpt-6.1-terra"]);
      assert.equal(panel.message, "Draft");
      assert.equal(panel.note.writer, true);
      assert.match(panel.note.error, missing ? /unavailable/ : /Login required/);
      let menu;
      panel.menu = m => { menu = m; };
      panel.chooseWriter();
      assert.equal(menu.writer, "codex:gpt-6.1-terra");
      assert.equal(panel.pending.writer, undefined);
    });
  }
}

test("a pending probe never queues generation or replaces a picker choice", async () => {
  let finish;
  const { panel, calls, label, run, cx } = setup(new Promise(resolve => { finish = resolve; }));
  assert.match(label(), /Checking/);
  await run("sparkle");
  await run("write");
  await panel.act({ op: "writer", id: "claude:sonnet" }, cx);
  finish(["claude", "codex"]);
  await turn();
  assert.equal(panel.pending.writer, "claude:sonnet");
  assert.equal(label(), "Claude · Sonnet");
  assert.deepEqual(calls, []);
});

test("the palette reveals a hidden recipient before sending the diff", async () => {
  const { panel, calls, run, label } = setup(["copilot"]);
  await turn();
  panel.view = "refs";
  panel.sel = null;
  await run("write");
  assert.deepEqual(calls, []);
  assert.equal(panel.view, "graph");
  assert.equal(panel.sel.kind, "work");
  assert.equal(label(), "Copilot · Auto");
  await run("write");
  assert.equal(calls[1], "copilot:auto");
});

test("refresh cannot send to a newly detected provider before it is shown", async () => {
  const tools = ["codex"];
  const { panel, calls, run, label } = setup(tools);
  panel.refresh = () => {};
  await turn();
  assert.equal(label(), "Codex · GPT-6 Luna");
  tools.push("claude");
  await run("refresh");
  await run("write");
  assert.deepEqual(calls, []);
  assert.equal(label(), "Claude · Haiku");
  await run("write");
  assert.equal(calls[1], "claude:haiku");
});

test("a failed check leaves the draft and does not guess a writer", async () => {
  const installed = Promise.reject(new Error("PATH unavailable"));
  const { panel, calls, run } = setup(installed);
  await turn();
  await run("write");
  assert.match(panel.note.error, /PATH unavailable/);
  assert.deepEqual(calls, []);
  assert.equal(panel.message, "Draft");
});
