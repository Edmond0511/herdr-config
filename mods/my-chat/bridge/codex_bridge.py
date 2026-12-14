#!/usr/bin/env python3
"""One native Codex chat: owns a `codex app-server` (JSON-RPC over stdio) and takes the same socket commands as
bridge.py, so the chat drives Claude and Codex the same way. Settings change with thread/settings/update; nothing typed.
"""
import argparse, json, os, socket, subprocess, sys, threading, time, uuid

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
SOCK_DIR = "/tmp/hc-chat-%d" % os.getuid()
os.makedirs(SOCK_DIR, mode=0o700, exist_ok=True)
SOCK = os.path.join(SOCK_DIR, os.path.basename(os.path.normpath(A.dir)) + ".sock")

lock = threading.Lock()
state = {"provider": "codex", "cwd": A.cwd, "sock": SOCK, "pid": os.getpid(), "status": "starting", "session_id": A.resume,
         "model": A.model, "effort": A.effort, "fast": False, "ultracode": False, "permission": A.permission or "default",
         "context": None, "pending": {}, "sent": False,
         "came_from": dict(zip(("provider", "session_id"), A.came_from.split(":", 1))) if A.came_from else None, "error": None, "turn": None, "updated": 0}

def log(line):
    sys.stdout.write(line + "\n"); sys.stdout.flush()

def report():
    s = state["status"]
    word = {"starting": "working", "exited": "idle"}.get(s, s)
    extra = ":kind=permission" if s == "blocked" else ""
    sys.stdout.write("\x1b]7501;state=%s:app=codex%s\x07" % (word, extra)); sys.stdout.flush()

def save(**changes):
    with lock:
        state.update(changes)
        state["updated"] = int(time.time() * 1000)
        tmp = STATE + ".tmp"
        with open(tmp, "w") as f: json.dump(state, f)
        os.replace(tmp, STATE)
    if "status" in changes: report()

proc = subprocess.Popen(["codex", "app-server"], cwd=A.cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
wlock = threading.Lock()
waiters, server_requests = {}, {}

def write(obj):
    obj.setdefault("jsonrpc", "2.0")
    with wlock:
        proc.stdin.write(json.dumps(obj) + "\n"); proc.stdin.flush()

def request(method, params, timeout=30):
    rid = "chat-" + uuid.uuid4().hex[:10]
    w = waiters[rid] = [threading.Event(), None]
    write({"id": rid, "method": method, "params": params})
    if not w[0].wait(timeout): waiters.pop(rid, None); return {"error": "no answer in %ds (it may still apply)" % timeout}
    waiters.pop(rid, None)
    m = w[1] or {}
    if "error" in m: return {"error": (m["error"] or {}).get("message") or str(m["error"])}
    return {"ok": True, "response": m.get("result") or {}}

# Permission modes as the chat names them (Claude's ids), in Codex's terms, as Orca maps them.
def permission_params(mode):
    if mode == "bypassPermissions": return {"approvalPolicy": "never", "sandboxPolicy": {"type": "dangerFullAccess"}}
    if mode in ("acceptEdits", "auto"):
        p = {"approvalPolicy": "on-request", "sandboxPolicy": {"type": "workspaceWrite", "writableRoots": [], "networkAccess": False, "excludeTmpdirEnvVar": False, "excludeSlashTmp": False}}
        # "Approve for me" lets Codex's reviewer answer; otherwise approvals come to the person, whatever config.toml says.
        p["approvalsReviewer"] = "auto_review" if mode == "auto" else "user"
        return p
    return {"approvalPolicy": "on-request", "approvalsReviewer": "user", "sandboxPolicy": {"type": "readOnly", "networkAccess": False}}

stream = {"id": None, "text": "", "flushed": 0.0}

def on_message(m):
    if "id" in m and "method" not in m:
        w = waiters.get(m["id"])
        if w: w[1] = m; w[0].set()
        return
    method, p = m.get("method"), m.get("params") or {}
    if "id" in m:  # a request from Codex: approvals wait for the person, the rest are declined
        if method in ("item/commandExecution/requestApproval", "item/fileChange/requestApproval"):
            rid = str(m["id"]); server_requests[rid] = m["id"]
            files = method.startswith("item/fileChange")
            tool = "Edit files" if files else "Run command"
            inp = {"command": p.get("command"), "cwd": p.get("cwd"), "reason": p.get("reason")} if not files else {"reason": p.get("reason"), "files": p.get("grantRoot")}
            pending = dict(state["pending"]); pending[rid] = {"tool": tool, "input": inp, "suggestions": True, "at": int(time.time() * 1000)}
            save(pending=pending, status="blocked"); log("? %s wants approval" % tool)
        else:
            write({"id": m["id"], "error": {"code": -32601, "message": "not handled by the chat"}})
        return
    if method == "turn/started":
        save(status="working" if not state["pending"] else "blocked", turn=(p.get("turn") or {}).get("id") or p.get("turnId"))
    elif method == "turn/completed":
        save(status="idle", turn=None); log("· turn done")
    elif method == "item/agentMessage/delta":
        if stream["id"] != p.get("itemId"): stream.update(id=p.get("itemId"), text="")
        stream["text"] += p.get("delta", "")
        if time.time() - stream["flushed"] > 0.06:
            stream["flushed"] = time.time(); save(stream={"id": stream["id"], "text": stream["text"]})
    elif method == "item/completed" and (p.get("item") or {}).get("type") == "agentMessage" and stream["text"]:
        save(stream={"id": stream["id"], "text": stream["text"], "done": True})
    elif method == "thread/tokenUsage/updated":
        u = p.get("tokenUsage") or {}; last = u.get("last") or {}; window = u.get("modelContextWindow")
        used = last.get("totalTokens") or 0
        cats = [{"name": n, "tokens": last.get(k) or 0} for n, k in (("Input", "inputTokens"), ("Cached input", "cachedInputTokens"), ("Output", "outputTokens"), ("Reasoning", "reasoningOutputTokens"))]
        if window: cats.append({"name": "Free space", "tokens": max(0, window - used)})
        save(context={"used": used, "window": window, "percent": round(100 * used / window) if window else None, "categories": cats})
    elif method == "thread/settings/updated":
        s = p.get("threadSettings") or {}
        save(model=s.get("model") or state["model"], effort=s.get("effort") or state["effort"], fast=s.get("serviceTier") == "priority")

def read_out():
    for line in proc.stdout:
        line = line.strip()
        if not line: continue
        try: on_message(json.loads(line))
        except Exception as e: log("! %s" % e)
    save(status="exited", error=(proc.stderr.read() or "").strip()[-2000:] or None)
    log("· codex exited (%s)" % proc.wait())
    try: os.unlink(SOCK)
    except OSError: pass
    os._exit(0)

def thread_settings(**fields):
    return request("thread/settings/update", dict(fields, threadId=state["session_id"]))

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
        text = req.get("text", "")
        if not state.get("title"):
            title = " ".join(text.split())[:60] or "New chat"
            save(title=title); sys.stdout.write("\x1b]0;%s\x07" % title); sys.stdout.flush()
        if handoff: text, handoff = handoff + "\n\n" + text, None
        inp = [{"type": "text", "text": text, "text_elements": []}]
        if state.get("turn"): r = request("turn/steer", {"threadId": state["session_id"], "expectedTurnId": state["turn"], "input": inp})
        else: r = request("turn/start", {"threadId": state["session_id"], "input": inp})
        if r.get("ok"): save(status="working", sent=True); log("> sent")
        return r
    if op == "interrupt":
        if not state.get("turn"): return {"ok": True}
        return request("turn/interrupt", {"threadId": state["session_id"], "turnId": state["turn"]})
    if op == "set_model":
        r = thread_settings(model=req["model"])
        if r.get("ok"): save(model=req["model"]); log("· model %s" % req["model"])
        return r
    if op == "set_effort":
        r = thread_settings(effort=req["effort"])
        if r.get("ok"): save(effort=req["effort"]); log("· effort %s" % req["effort"])
        return r
    if op == "set_fast":
        r = thread_settings(serviceTier="priority" if req["on"] else None)
        if r.get("ok"): save(fast=bool(req["on"]))
        return r
    if op == "set_permission":
        mode = req["mode"]
        if mode == "plan":
            r = thread_settings(collaborationMode={"mode": "plan", "settings": {"model": state["model"], "reasoning_effort": state["effort"], "developer_instructions": None}})
        else:
            r = thread_settings(collaborationMode={"mode": "default", "settings": {"model": state["model"], "reasoning_effort": state["effort"], "developer_instructions": None}}, **permission_params(mode))
        if r.get("ok"): save(permission=mode); log("· permission %s" % mode)
        return r
    if op == "context": return {"ok": True, "context": state["context"]}
    if op == "models":
        r = request("model/list", {})
        if not r.get("ok"): return r
        models = [{"value": m.get("model") or m.get("id"), "displayName": m.get("displayName"), "description": m.get("description"),
                   "supportedEffortLevels": [e.get("reasoningEffort") or e.get("effort") or e for e in (m.get("supportedReasoningEfforts") or []) if e],
                   "supportsFastMode": any((t or {}).get("id") == "priority" for t in (m.get("serviceTiers") or []))}
                  for m in r["response"].get("data") or [] if not m.get("hidden")]
        for m in models: m["supportedEffortLevels"] = [e if isinstance(e, str) else str(e) for e in m["supportedEffortLevels"]]
        return {"ok": True, "response": {"models": models}}
    if op == "approve":
        rid = req.get("id"); p = state["pending"].get(rid)
        if not p: return {"error": "no such approval"}
        decision = "decline" if not req.get("allow") else "acceptForSession" if req.get("always") else "accept"
        write({"id": server_requests.pop(rid, rid), "result": {"decision": decision}})
        log("%s %s (from %s)" % ("✓ allowed" if req.get("allow") else "✗ denied", p.get("tool"), req.get("source") or "the chat"));
        pending = dict(state["pending"]); pending.pop(rid, None)
        save(pending=pending, status="working" if not pending else "blocked")
        return {"ok": True}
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

sys.stdout.write("\x1b]0;%s\x07" % ("Resumed chat" if A.resume else "New chat")); sys.stdout.flush()
threading.Thread(target=read_out, daemon=True).start()
init = request("initialize", {"clientInfo": {"name": "herdr-chat", "title": "Herdr Chat", "version": "1"}, "capabilities": {"experimentalApi": True}}, 60)
write({"method": "initialized"})
params = dict(cwd=A.cwd, **permission_params(state["permission"]))
if A.model: params["model"] = A.model
if A.resume: r = request("thread/resume", {"threadId": A.resume}, 60)
else:
    # thread/start takes the sandbox as a mode name; settings updates take the full policy.
    params["sandbox"] = {"bypassPermissions": "danger-full-access", "acceptEdits": "workspace-write", "auto": "workspace-write"}.get(state["permission"], "read-only")
    params.pop("sandboxPolicy", None)
    r = request("thread/start", params, 60)
thread = ((r.get("response") or {}).get("thread") or {})
save(status="idle" if r.get("ok") else "idle", session_id=thread.get("id") or A.resume, model=(r.get("response") or {}).get("model") or A.model,
     effort=(r.get("response") or {}).get("reasoningEffort") or A.effort, error=r.get("error") or init.get("error"))
if r.get("ok") and A.effort: thread_settings(effort=A.effort)
log("· ready (%s) in %s" % (state["session_id"], A.cwd))
serve_thread = threading.Thread(target=serve, daemon=True); serve_thread.start()
while True: time.sleep(3600)
