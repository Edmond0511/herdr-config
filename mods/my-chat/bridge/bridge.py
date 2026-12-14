#!/usr/bin/env python3
"""One native chat: owns a `claude -p` stream-json process and takes commands on a unix socket.

Run in a Herdr terminal (so the chat has a tab, and its status shows in the sidebar). The chat UI talks to it with
client.py: one JSON request per connection, one JSON reply. Settings change through Claude Code's control requests,
never typed slash commands. State is kept in <dir>/state.json for the UI to read.
"""
import argparse, glob, json, os, socket, subprocess, sys, threading, time, uuid

ap = argparse.ArgumentParser()
ap.add_argument("--dir", required=True)
ap.add_argument("--cwd", required=True)
ap.add_argument("--model")
ap.add_argument("--effort")
ap.add_argument("--permission")
ap.add_argument("--resume")
ap.add_argument("--handoff", help="a file with earlier conversation to put in front of the first message")
ap.add_argument("--from", dest="came_from", help="provider:session this chat was switched from (switching back before sending restores it)")
A = ap.parse_args()
os.makedirs(A.dir, exist_ok=True)
STATE = os.path.join(A.dir, "state.json")
# Unix socket paths are capped near 104 bytes, so sockets live in a short private folder, named after the chat.
SOCK_DIR = "/tmp/hc-chat-%d" % os.getuid()
os.makedirs(SOCK_DIR, mode=0o700, exist_ok=True)
SOCK = os.path.join(SOCK_DIR, os.path.basename(os.path.normpath(A.dir)) + ".sock")

lock = threading.Lock()
state = {"provider": "claude-code", "cwd": A.cwd, "sock": SOCK, "pid": os.getpid(), "status": "starting", "session_id": A.resume,
         "model": A.model, "effort": A.effort, "fast": False, "ultracode": False, "permission": A.permission or "default",
         "context": None, "pending": {}, "sent": False,
         "came_from": dict(zip(("provider", "session_id"), A.came_from.split(":", 1))) if A.came_from else None, "error": None, "updated": 0}
waiters = {}  # control request id -> [Event, response]

def log(line):
    sys.stdout.write(line + "\n"); sys.stdout.flush()

def report():
    """Tells Herdr this terminal's status (OSC 7501), so the sidebar shows the chat as an agent."""
    s = state["status"]
    word = {"starting": "working", "exited": "idle"}.get(s, s)
    extra = ":kind=permission" if s == "blocked" else ""
    sys.stdout.write("\x1b]7501;state=%s:app=claude-code%s\x07" % (word, extra)); sys.stdout.flush()

def save(**changes):
    with lock:
        state.update(changes)
        state["updated"] = int(time.time() * 1000)
        tmp = STATE + ".tmp"
        with open(tmp, "w") as f: json.dump(state, f)
        os.replace(tmp, STATE)
    if "status" in changes: report()

args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        "--permission-prompt-tool", "stdio"]
if A.model: args += ["--model", A.model]
if A.effort: args += ["--effort", A.effort]
if A.permission == "bypassPermissions": args += ["--dangerously-skip-permissions"]
elif A.permission: args += ["--permission-mode", A.permission]
if A.resume: args += ["--resume", A.resume]

def transcript(session):
    """The session's title (as the Settled list shows it) and whether it last ran in Code Mode, which claude needs on to resume it."""
    on, title, named = False, None, False
    for p in glob.glob(os.path.expanduser("~/.claude/projects/*/%s.jsonl" % glob.escape(session))):
        with open(p) as f:
            for line in f:
                if not any(k in line for k in ('"repl-mode"', '"ai-title"', '"custom-title"', '"summary"')): continue
                try: d = json.loads(line)
                except ValueError: continue
                t = d.get("type")
                if t == "repl-mode": on = bool(d.get("replMode"))
                elif t == "custom-title" and d.get("customTitle"): title, named = d["customTitle"], True
                elif t == "ai-title" and d.get("aiTitle") and not named: title = d["aiTitle"]
                elif t == "summary" and d.get("summary") and not title: title = d["summary"]
    return on, title

if A.resume:
    code, title = transcript(A.resume)
    if code: args += ["--settings", json.dumps({"env": {"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "1"}})]
    if title: state["title"] = " ".join(title.split())[:60]
proc = subprocess.Popen(args, cwd=A.cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
wlock = threading.Lock()

def write(obj):
    with wlock:
        proc.stdin.write(json.dumps(obj) + "\n"); proc.stdin.flush()

def control(subtype, timeout=30, **fields):
    """A control request to Claude Code; its response, or {"error": ...}. A timeout means the outcome is unknown."""
    rid = "chat-" + uuid.uuid4().hex[:10]
    w = waiters[rid] = [threading.Event(), None]
    write({"type": "control_request", "request_id": rid, "request": dict(fields, subtype=subtype)})
    if not w[0].wait(timeout): waiters.pop(rid, None); return {"error": "no answer in %ds (it may still apply)" % timeout}
    waiters.pop(rid, None)
    r = w[1] or {}
    return {"error": r.get("error") or "failed"} if r.get("subtype") == "error" else {"ok": True, "response": r.get("response") or {}}

def refresh_context():
    r = control("get_context_usage", detail="summary")
    if r.get("ok"):
        u = r["response"]
        cats = [{"name": c.get("name"), "tokens": c.get("tokens"), "deferred": c.get("deferred", False)} for c in (u.get("categories") or [])[:64]]
        save(context={"used": u.get("totalTokens"), "window": u.get("rawMaxTokens") or u.get("maxTokens"),
                      "percent": u.get("percentage"), "categories": cats})

stream = {"id": None, "text": "", "flushed": 0.0}

def on_stream(e):
    """The reply as it's written (text deltas), saved at most every 60 ms so the chat can show it live."""
    k = e.get("type")
    if k == "message_start":
        stream.update(id=(e.get("message") or {}).get("id"), text="")
    elif k == "content_block_delta" and (e.get("delta") or {}).get("type") == "text_delta":
        stream["text"] += e["delta"].get("text", "")
        if time.time() - stream["flushed"] > 0.06:
            stream["flushed"] = time.time()
            save(stream={"id": stream["id"], "text": stream["text"]})
    elif k == "message_stop" and stream["text"]:
        save(stream={"id": stream["id"], "text": stream["text"], "done": True})

def on_line(o):
    t = o.get("type")
    if t == "stream_event":
        on_stream(o.get("event") or {}); return
    if t == "control_response":
        r = o.get("response") or {}
        w = waiters.get(r.get("request_id"))
        if w: w[1] = r; w[0].set()
    elif t == "control_request":
        req, rid = o.get("request") or {}, o.get("request_id")
        if req.get("subtype") == "can_use_tool":
            pending = dict(state["pending"]); pending[rid] = {"tool": req.get("tool_name"), "input": req.get("input"),
                                                             "suggestions": req.get("permission_suggestions"), "at": int(time.time() * 1000)}
            save(pending=pending, status="blocked")
            log("? %s wants approval" % req.get("tool_name"))
        else:
            write({"type": "control_response", "response": {"subtype": "error", "request_id": rid, "error": "not handled by the chat"}})
    elif t == "system" and o.get("subtype") == "init":
        save(session_id=o.get("session_id"), model=o.get("model"), permission=o.get("permissionMode") or state["permission"])
        log("· session %s on %s" % (o.get("session_id"), o.get("model")))
    elif t == "system" and o.get("permissionMode"):
        save(permission=o["permissionMode"])
    elif t == "assistant":
        m = (o.get("message") or {}).get("model")
        if state["status"] != "blocked": save(status="working", **({"model": m} if m else {}))
    elif t == "result":
        save(status="idle", error=o.get("result") if o.get("is_error") else None)
        log("· turn done")
        threading.Thread(target=refresh_context, daemon=True).start()

def read_out():
    for line in proc.stdout:
        line = line.strip()
        if not line: continue
        try: on_line(json.loads(line))
        except Exception as e: log("! %s" % e)
    save(status="exited", error=(proc.stderr.read() or "").strip()[-2000:] or None)
    log("· claude exited (%s)" % proc.wait())
    try: os.unlink(SOCK)
    except OSError: pass
    os._exit(0)

def answer(req):
    """The chat's answer to an approval: allow (with the tool's input) or deny (with a note for the model)."""
    rid = req.get("id"); p = state["pending"].get(rid)
    if not p: return {"error": "no such approval"}
    resp = {"behavior": "allow", "updatedInput": p["input"]} if req.get("allow") else {"behavior": "deny", "message": req.get("message") or "The user declined."}
    if req.get("allow") and req.get("always") and p.get("suggestions"): resp["updatedPermissions"] = p["suggestions"]
    write({"type": "control_response", "response": {"subtype": "success", "request_id": rid, "response": resp}})
    log("%s %s (from %s)" % ("✓ allowed" if req.get("allow") else "✗ denied", p.get("tool"), req.get("source") or "the chat"))
    pending = dict(state["pending"]); pending.pop(rid, None)
    save(pending=pending, status="working" if not pending else "blocked")
    return {"ok": True}

handoff = None
if A.handoff:
    try:
        with open(A.handoff) as f: handoff = f.read()
    except OSError: handoff = None

def handle(req):
    global handoff
    op = req.get("op")
    if op == "state": return {"ok": True, "state": state}
    if op == "send":
        if not state.get("title"):
            title = " ".join(req.get("text", "").split())[:60] or "New chat"
            save(title=title)
            sys.stdout.write("\x1b]0;%s\x07" % title); sys.stdout.flush()
        text = req.get("text", "")
        if handoff: text, handoff = handoff + "\n\n" + text, None
        write({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]},
               "parent_tool_use_id": None, "session_id": state["session_id"] or ""})
        save(status="working", sent=True); log("> sent")
        return {"ok": True}
    if op == "interrupt": return control("interrupt")
    if op == "set_model":
        r = control("set_model", model=req["model"])
        if r.get("ok"): save(model=(r["response"] or {}).get("model") or req["model"]); log("· model %s" % state["model"])
        return r
    if op == "set_effort":
        settings = {"effortLevel": req["effort"]}
        if "ultracode" in req: settings["ultracode"] = bool(req["ultracode"])
        r = control("apply_flag_settings", settings=settings)
        if r.get("ok"): save(effort=req["effort"], ultracode=bool(req.get("ultracode"))); log("· effort %s" % req["effort"])
        return r
    if op == "set_fast":
        r = control("apply_flag_settings", settings={"fastMode": bool(req["on"])})
        if r.get("ok"): save(fast=bool(req["on"])); log("· fast %s" % ("on" if req["on"] else "off"))
        return r
    if op == "set_permission":
        r = control("set_permission_mode", mode=req["mode"])
        if r.get("ok"): save(permission=(r["response"] or {}).get("mode") or req["mode"]); log("· permission %s" % state["permission"])
        return r
    if op == "context": refresh_context(); return {"ok": True, "context": state["context"]}
    if op == "settings": return control("get_settings")
    if op == "models": return control("list_models")
    if op == "approve": return answer(req)
    if op == "stop": proc.terminate(); return {"ok": True}
    return {"error": "unknown op %r" % op}

def serve():
    try: os.unlink(SOCK)
    except OSError: pass
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); srv.bind(SOCK); os.chmod(SOCK, 0o600); srv.listen(8)
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=client, args=(conn,), daemon=True).start()

def client(conn):
    with conn:
        f = conn.makefile("rw")
        try: out = handle(json.loads(f.readline()))
        except Exception as e: out = {"error": "%s: %s" % (type(e).__name__, e)}
        f.write(json.dumps(out) + "\n"); f.flush()

sys.stdout.write("\x1b]0;%s\x07" % (state.get("title") or ("Resumed chat" if A.resume else "New chat"))); sys.stdout.flush()
threading.Thread(target=read_out, daemon=True).start()
threading.Thread(target=serve, daemon=True).start()
init = control("initialize", timeout=60)
save(status="idle", **({"error": init["error"]} if init.get("error") else {}))
log("· ready in %s" % A.cwd)
while True: time.sleep(3600)
