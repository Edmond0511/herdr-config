# The subagents of one Claude Code session, for the chat's agents card (model/runs.js runs this with `python3 -c`, on the
# session's machine): Claude Code keeps each one as <session>/subagents/agent-<id>.meta.json (its type, description, the
# Agent call's tool_use id, model, whether it finished or the person stopped it) and agent-<id>.jsonl (its own transcript).
# argv: the subagents folder, the ids to skip (finished and already read, comma separated), then the lead's transcript and
# the byte offset read up to last time (its task notifications: which subagents were killed, failed or completed).
# Prints {agents: [{id, type, desc, tool, model, finished, stopped, start, end, tools, last, in, out, read, write, text,
# prompt, steps, error}], notes: {id: status}, offset}. `error` ({kind, status, text}) is an API error it ended on.
import json, os, re, sys
from datetime import datetime

folder = sys.argv[1] if len(sys.argv) > 1 else ""
skip = set(filter(None, (sys.argv[2] if len(sys.argv) > 2 else "").split(",")))
lead = sys.argv[3] if len(sys.argv) > 3 else ""
offset = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4].isdigit() else 0
STEPS_KEPT = 40
STOPPED = re.compile(r"Successfully stopped task: ([0-9a-zA-Z_-]+)")
NOTE = re.compile(r"<task-id>([0-9a-zA-Z_-]+)</task-id>.*?<status>(\w+)</status>", re.S)

def when(s):
    try: return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except Exception: return None

def arg_of(name, i):
    i = i if isinstance(i, dict) else {}
    arg = i.get("pattern") or i.get("file_path") or i.get("command") or i.get("query") or i.get("url") or i.get("description") or i.get("prompt") or ""
    arg = os.path.basename(str(arg)) if name in ("Read", "Edit", "Write") else " ".join(str(arg).split())
    return arg[:160]

def what(name, i):
    """A tool call in a few words: "Grep pattern", "Read main.js"."""
    return (str(name) + " " + arg_of(name, i))[:100].strip()

def text_of(content):
    if isinstance(content, str): return content
    if isinstance(content, list):
        return "\n".join(str(c.get("text") or "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    return ""

out = []
try: names = sorted(n for n in os.listdir(folder) if n.endswith(".meta.json"))
except Exception: names = []
for n in names:
    aid = n[:-len(".meta.json")]
    aid = aid[len("agent-"):] if aid.startswith("agent-") else aid
    if aid in skip:
        out.append({"id": aid, "skipped": True})
        continue
    try:
        with open(os.path.join(folder, n)) as f: meta = json.load(f)
    except Exception: continue
    a = {"id": aid, "type": meta.get("agentType"), "desc": meta.get("description") or "", "tool": meta.get("toolUseId") or "",
         "model": meta.get("model") or "", "finished": bool(meta.get("finished")), "stopped": bool(meta.get("stoppedByUser")),
         "start": None, "end": None, "tools": 0, "last": "", "in": 0, "out": 0, "read": 0, "write": 0, "text": "",
         "prompt": "", "steps": [], "error": None}
    # Claude Code writes one row per content block, each with the whole message's usage: count each message once.
    seen, steps, by_id = set(), [], {}
    try:
        with open(os.path.join(folder, "agent-%s.jsonl" % aid), "rb") as f:
            for raw in f:
                try: o = json.loads(raw)
                except Exception: continue
                t = when(o.get("timestamp"))
                if t:
                    if a["start"] is None: a["start"] = t
                    a["end"] = t
                m = o.get("message") or {}
                if o.get("type") == "user":
                    content = m.get("content")
                    if not a["prompt"]:
                        p = text_of(content).strip()
                        if p and not p.startswith("<"): a["prompt"] = p[:2000]
                    for c in content if isinstance(content, list) else []:
                        if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("tool_use_id") in by_id:
                            s = by_id[c.get("tool_use_id")]
                            s["done"], s["err"] = True, bool(c.get("is_error"))
                    continue
                if o.get("type") != "assistant": continue
                if o.get("isApiErrorMessage"):
                    # Claude Code gave up on a request: the subagent ended on this error, not on a report.
                    a["error"] = {"kind": str(o.get("error") or "unknown"), "status": o.get("apiErrorStatus"),
                                  "text": text_of(m.get("content")).strip()[:1000]}
                    continue
                a["error"] = None   # it went on after the error (a retry that got through)
                if m.get("id") not in seen:
                    seen.add(m.get("id"))
                    u = m.get("usage") or {}
                    a["in"] += int(u.get("input_tokens") or 0)
                    a["out"] += int(u.get("output_tokens") or 0)
                    a["read"] += int(u.get("cache_read_input_tokens") or 0)
                    a["write"] += int(u.get("cache_creation_input_tokens") or 0)
                if m.get("model") and not str(m.get("model")).startswith("<"): a["model"] = m.get("model")
                for c in m.get("content") or []:
                    if not isinstance(c, dict): continue
                    if c.get("type") == "tool_use":
                        if c.get("name") == "SubagentHandback":
                            a["text"] = str((c.get("input") or {}).get("message") or a["text"])
                        else:
                            a["tools"] += 1
                            a["last"] = what(c.get("name"), c.get("input"))
                            s = {"n": str(c.get("name")), "a": arg_of(c.get("name"), c.get("input")), "at": t, "done": False, "err": False}
                            steps.append(s); by_id[c.get("id")] = s
                    elif c.get("type") == "text" and str(c.get("text") or "").strip():
                        a["text"] = str(c.get("text")).strip()
    except Exception: pass
    a["text"] = a["text"][:6000]
    a["steps"] = steps[-STEPS_KEPT:]
    out.append(a)

# The lead's task notifications since last time: "<status>killed</status>" is a subagent someone stopped.
notes = {}
try:
    size = os.path.getsize(lead) if lead else 0
    if size < offset: offset = 0
    if lead and size > offset:
        with open(lead, "rb") as f:
            f.seek(offset)
            chunk = f.read()
        end = chunk.rfind(b"\n") + 1
        for raw in chunk[:end].split(b"\n"):
            if b"task-notification" not in raw and b"Successfully stopped task" not in raw: continue
            try: o = json.loads(raw)
            except Exception: continue
            # A notification lands as a user row while the lead works, as a queue-operation row while it's idle.
            if o.get("type") == "queue-operation": text = str(o.get("content") or "")
            elif o.get("type") == "user":
                c = (o.get("message") or {}).get("content")
                text = text_of(c) + "\n" + "\n".join(text_of(x.get("content")) for x in (c if isinstance(c, list) else [])
                                                      if isinstance(x, dict) and x.get("type") == "tool_result")
            else: continue
            for tid, status in NOTE.findall(text): notes[tid] = status
            for tid in STOPPED.findall(text): notes[tid] = "killed"
        offset += end
except Exception: pass
print(json.dumps({"agents": out, "notes": notes, "offset": offset}))
