import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const source = name => new URL(`./${name}.js`, import.meta.url);

function panelWith(exec, id = "copilot:auto", servers = { code: 0, stdout: '{"mcpServers":{"fixture":{}}}', stderr: "" }) {
  const run = (command, args, options) => command === "copilot" && args[0] === "mcp" ? Promise.resolve(servers) : exec(command, args, options);
  const write = functionsFrom(source("write"), { exec: run, home: () => "/home/fixture" }, ["writer", "prompt", "write"]);
  write.gather = async () => ({ stat: "story.txt | 1 +", diff: "+new line", added: "", earlier: [] });
  const panel = view(source("main"), { write });
  let field = "";
  Object.assign(panel, {
    root: "/work", on: null, writer: id, status: { staged: [1], unstaged: [], branch: "main" },
    writerTools: new Set(["copilot"]), displayedWriter: id, view: "graph", sel: { kind: "work" },
    drafts: new Map(), writers: new Map(), pending: {},
    input: { value: () => field, set_value: value => { field = value; } },
  });
  panel.showDraft(JSON.stringify([null, "/work"]));
  panel.setDraft(panel.draftKey, "My draft");
  return { panel, field: () => field };
}

for (const id of ["copilot:auto", "copilot:gpt-5.3-codex"]) {
  test(`${id} fills the panel with a cleaned message without committing`, async () => {
    const { panel, field } = panelWith(async (command, args) => {
      if (command !== "copilot") throw new Error("Only Copilot is installed");
      // Auto chooses the model later, so the CLI rejects reasoning effort for it.
      if (args[args.indexOf("--model") + 1] === "auto" && args.includes("--effort")) {
        return { code: 1, stdout: "", stderr: 'Model "auto" does not support reasoning effort configuration' };
      }
      if (!args.includes("fixture")) return { code: 1, stdout: "", stderr: "A configured MCP server started instead of being disabled" };
      return { code: 0, stdout: "```text\r\nfeat: add a new line\r\n- extend the story\r\n```\r\n", stderr: "" };
    }, id);
    panel.ask = () => assert.fail("Generating a message must not commit");
    const { cx, settle } = events();
    panel.generate(cx); await settle();
    assert.equal(field(), "feat: add a new line\n\n- extend the story");
    assert.equal(panel.note, null);
  });
}

const failures = [
  ["authentication failure", async () => ({ code: 1, stdout: "Sign in to continue", stderr: "Authentication required" }),
    "Copilot · Auto did not answer: Authentication required"],
  ["empty response", async () => ({ code: 0, stdout: " \n", stderr: "" }), "Copilot · Auto did not answer"],
  ["missing CLI", async () => { throw new Error("copilot not found"); }, "The program “copilot” was not found"],
  ["timeout", async () => { throw new Error("Program timed out"); }, "Program timed out"],
];

for (const [name, exec, expected] of failures) {
  test(`Copilot ${name} keeps the draft and reports the error`, async () => {
    const { panel, field } = panelWith(exec);
    const { cx, settle } = events();
    panel.generate(cx); await settle();
    assert.equal(field(), "My draft");
    assert.equal(panel.note.error, expected);
    assert.equal(panel.drafts.get(panel.draftKey).suggestion, undefined);
  });
}

test("Copilot MCP inventory failure preserves the draft and does not launch generation", async () => {
  const { panel, field } = panelWith(async () => assert.fail("Do not generate with an unreadable MCP inventory"), "copilot:auto",
    { code: 1, stdout: "", stderr: "MCP configuration is unreadable" });
  const { cx, settle } = events();
  panel.generate(cx); await settle();
  assert.equal(field(), "My draft");
  assert.equal(panel.note.error, "Copilot · Auto could not list MCP servers: MCP configuration is unreadable");
  assert.equal(panel.drafts.get(panel.draftKey).suggestion, undefined);
});

for (const stdout of ["not JSON", "null", "{}", '{"mcpServers":null}', '{"mcpServers":false}', '{"mcpServers":[]}', '{"mcpServers":["example"]}', '{"mcpServers":"example"}']) {
  test(`an unexpected Copilot MCP inventory keeps the draft: ${stdout}`, async () => {
    const { panel, field } = panelWith(async () => assert.fail("Do not generate with an unexpected MCP inventory"), "copilot:auto",
      { code: 0, stdout, stderr: "" });
    const { cx, settle } = events();
    panel.generate(cx); await settle();
    assert.equal(field(), "My draft");
    assert.equal(panel.note.error, "Copilot · Auto could not list MCP servers: unexpected response");
    assert.equal(panel.drafts.get(panel.draftKey).suggestion, undefined);
  });
}

async function cliCommand(file) {
  if (!/\.cmd$/i.test(file)) return { file, args: [] };
  // npm's global and project-local shims both resolve their package from here.
  const manifest = createRequire(resolve(file)).resolve("@github/copilot/package.json");
  const { bin } = JSON.parse(await readFile(manifest, "utf8"));
  const entry = typeof bin === "string" ? bin : bin.copilot;
  return { file: process.execPath, args: [resolve(dirname(manifest), entry)] };
}

function runCli(command, args, { cwd, env, signal, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let stopping, failure;
    const stop = () => {
      if (!child.pid || stopping) return;
      stopping = process.platform === "win32"
        ? new Promise((done, fail) => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, error => error ? fail(error) : done()))
        : Promise.resolve().then(() => {
          try { process.kill(-child.pid, "SIGKILL"); }
          catch (error) { if (error.code !== "ESRCH") throw error; }
        });
      stopping.catch(reject);
    };
    // spawn(), unlike execFile(), supports a separate POSIX process group.
    const child = spawn(command.file, [...command.args, ...args], { cwd, env, detached: process.platform !== "win32" });
    const output = { stdout: "", stderr: "" }, sizes = { stdout: 0, stderr: 0 };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", chunk => {
      if (failure) return;
      sizes[name] += Buffer.byteLength(chunk);
      if (sizes[name] > 1024 * 1024) {
        failure = new Error(`${name} exceeded maxBuffer`);
        stop();
      } else output[name] += chunk;
    });
    child.once("error", error => { failure = error; });
    child.once("close", async (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      try {
        await stopping;
        if (failure) reject(failure);
        else if (stopping) reject(signal?.aborted ? signal.reason : new Error("Program timed out"));
        else if (exitSignal) reject(new Error(`CLI terminated by ${exitSignal}`));
        else resolve({ code, ...output });
      } catch (error) { reject(error); }
    });
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    child.stdin.end();
  });
}

for (const cause of ["timeout", "cancellation"]) for (const forwarded of [false, true]) {
  test(`${cause} of a ${forwarded ? "forwarded" : "direct"} CLI leaves no live child`, { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let socket, connected;
    const ready = new Promise(resolve => { connected = resolve; });
    const server = createSocketServer();
    const closed = new Promise(resolve => server.once("connection", connection => {
      socket = connection;
      socket.once("close", resolve);
      // Windows resets, rather than ends, the connection of a process it kills.
      socket.on("error", error => assert.equal(error.code, "ECONNRESET"));
      connected();
    }));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    // The stalled process holds this connection until it exits; teardown alone can end it.
    const stalled = `require("node:net").createConnection(${server.address().port}, "127.0.0.1").on("end", () => process.exit(0));`;
    const script = forwarded
      ? `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(stalled)}], { stdio: "inherit" });`
      : stalled;
    const controller = new AbortController(), signal = AbortSignal.any([t.signal, controller.signal]);
    const result = runCli({ file: process.execPath, args: [] }, ["-e", script], { signal });
    const stopped = assert.rejects(result, cause === "timeout" ? /Program timed out/ : /Fixture cancelled/);
    t.after(async () => {
      socket?.end();
      await result.catch(() => {});
      await new Promise(resolve => server.close(resolve));
    });
    await ready;
    if (cause === "timeout") t.mock.timers.tick(10000);
    else controller.abort(new Error("Fixture cancelled"));
    await stopped;
    await closed;
  });
}

// Opt in to the installed CLI, never the owner's Copilot configuration or a real provider.
const cli = process.env.COPILOT_WRITER_TEST_CLI;
for (const mode of ["native", "npm-global", "npm-local"]) for (const id of ["copilot:auto", "copilot:gpt-5.3-codex"]) {
  test(`${id} exposes no tools through the real CLI (${mode})`, { skip: !cli, timeout: 20000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "writer-tools-"));
    const requests = [], message = "fix(search): match queries case-insensitively";
    let invocation;
    const server = createServer(async (req, res) => {
      if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      const base = { id: "chatcmpl-fixture", created: 1, model: "gpt-5.3-codex" };
      if (body.stream) {
        res.setHeader("content-type", "text/event-stream");
        res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: message }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      } else {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: message }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }
    });
    t.after(async () => {
      await invocation?.catch(() => {});
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    let command = await cliCommand(cli);
    if (mode !== "native") {
      const prefix = join(root, "npm prefix with spaces"), packageRoot = join(prefix, "node_modules", "@github", "copilot");
      const shim = mode === "npm-global" ? join(prefix, "copilot.cmd") : join(prefix, "node_modules", ".bin", "copilot.cmd");
      await mkdir(packageRoot, { recursive: true });
      await mkdir(dirname(shim), { recursive: true });
      await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "@github/copilot", type: "module", bin: { copilot: "npm-loader.js" } }));
      await writeFile(join(packageRoot, "npm-loader.js"), `import { spawn } from "node:child_process";
const child = spawn(${JSON.stringify(command.file)}, [...${JSON.stringify(command.args)}, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("exit", code => { process.exitCode = code ?? 1; });
`);
      // This must never run: the JavaScript entry point, not the shell shim, is launched.
      await writeFile(shim, "@echo off\r\nexit /b 1\r\n");
      command = await cliCommand(shim);
    }
    // Allow only platform process essentials; no inherited credentials or GIT_ variables.
    const env = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "PATHEXT", "TMPDIR", "TMP", "TEMP"]
      .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    Object.assign(env, {
      HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
      COPILOT_HOME: root, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_STATE_HOME: root,
      COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
      COPILOT_PROVIDER_TYPE: "openai", COPILOT_PROVIDER_WIRE_API: "completions",
      COPILOT_PROVIDER_MODEL_ID: "gpt-5.3-codex", COPILOT_PROVIDER_API_KEY: "fixture",
      COPILOT_AUTO_UPDATE: "false", DO_NOT_TRACK: "1", NO_COLOR: "1",
    });
    const exec = (_command, args, options) => invocation = runCli(command, args, { cwd: options.cwd, env, signal: t.signal });
    const api = functionsFrom(source("write"), { exec, home: () => root }, ["writer", "prompt", "write"]);
    const marker = "literal & | < > % ! $ ' \" \\ $(not-a-command)";
    const text = api.prompt({ stat: "search.js | 2 +-", diff: `- return name.includes(query);\n+ return name.toLowerCase().includes(query.toLowerCase());\n+ // ${marker}`, added: "", earlier: [], branch: "fix/search-case" });
    const result = await api.write(api.writer(id), text);
    assert.equal(result.message, message, result.error);
    assert.ok(requests.length > 0, "The CLI must send an actual model request");
    for (const request of requests) assert.deepEqual(request.tools ?? [], [], "No file, shell or other tools may reach the model");
    const userText = requests.flatMap(request => request.messages ?? []).filter(message => message.role === "user")
      .flatMap(message => typeof message.content === "string" ? [message.content] : message.content.filter(part => part.type === "text").map(part => part.text));
    assert.ok(userText.some(text => text.includes(marker)), "Prompt punctuation must reach the model literally, without a shell");
  });
}
