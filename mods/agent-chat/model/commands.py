# The shell commands of one Claude Code session, for the chat's commands card (model/commands.js runs this with
# `python3 -c`, on the session's machine): each Bash or Monitor call with its description and start time, its result's
# time (and the background task it started), the task notifications that say how a background one ended, and the last
# lines of the output files asked for.
# argv: the lead's transcript, the byte offset read up to last time, then the output files to tail (JSON list).
# Prints {calls: [{id, cmd, desc, bg, mon, at}], results: [{id, end, err, cut, task, file, exit}],
# notes: {tool_use_id: {status, exit, at, summary}}, stopped: [task ids], tails: {file: text}, offset}.
import json, os, re, sys
from datetime import datetime

lead = sys.argv[1] if len(sys.argv) > 1 else ""
offset = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 0
try: wanted = json.loads(sys.argv[3]) if len(sys.argv) > 3 else []
except Exception: wanted = []
TAIL_BYTES, TAIL_LINES = 6000, 14
NOTE = re.compile(r"<task-notification>(.*?)</task-notification>", re.S)
STOPPED = re.compile(r"Successfully stopped task: ([0-9a-zA-Z_-]+)")
EXIT = re.compile(r"exit code (-?\d+)", re.I)
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07")

def when(s):
    try: return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except Exception: return None

def tag(text, name):
    m = re.search(r"<%s>(.*?)</%s>" % (name, name), text, re.S)
    return m.group(1).strip() if m else ""

def text_of(content):
    if isinstance(content, str): return content
    if isinstance(content, list):
        return "\n".join(str(c.get("text") or "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    return ""

calls, results, notes, stopped = [], [], {}, []

def note_from(text, at):
    for body in NOTE.findall(text):
        tid = tag(body, "tool-use-id")
        if not tid: continue
        summary = tag(body, "summary")
        m = EXIT.search(summary)
        notes[tid] = {"status": tag(body, "status"), "exit": int(m.group(1)) if m else None, "at": at, "summary": summary[:300]}
    stopped.extend(STOPPED.findall(text))

try:
    size = os.path.getsize(lead) if lead else 0
    if size < offset: offset = 0
    if lead and size > offset:
        with open(lead, "rb") as f:
            f.seek(offset)
            chunk = f.read()
        end = chunk.rfind(b"\n") + 1
        for raw in chunk[:end].split(b"\n"):
            shell = b'"name":"Bash"' in raw or b'"name":"Monitor"' in raw or b'"name":"PowerShell"' in raw
            result = b'"tool_result"' in raw
            noted = b"task-notification" in raw or b"Successfully stopped task" in raw
            if not (shell or result or noted): continue
            try: o = json.loads(raw)
            except Exception: continue
            if o.get("isSidechain"): continue
            at = when(o.get("timestamp"))
            if o.get("type") == "queue-operation":
                if o.get("operation") == "enqueue": note_from(str(o.get("content") or ""), at)
                continue
            content = (o.get("message") or {}).get("content")
            if o.get("type") == "assistant":
                for c in content if isinstance(content, list) else []:
                    if not isinstance(c, dict) or c.get("type") != "tool_use" or c.get("name") not in ("Bash", "Monitor", "PowerShell"): continue
                    i = c.get("input") if isinstance(c.get("input"), dict) else {}
                    calls.append({"id": str(c.get("id") or ""), "cmd": str(i.get("command") or "")[:2000], "desc": str(i.get("description") or "")[:200],
                                  "bg": bool(i.get("run_in_background")), "mon": c.get("name") == "Monitor", "at": at})
                continue
            if o.get("type") != "user": continue
            if isinstance(content, str):
                note_from(content, at)
                continue
            tur = o.get("toolUseResult") if isinstance(o.get("toolUseResult"), dict) else {}
            for c in content if isinstance(content, list) else []:
                if not isinstance(c, dict): continue
                if c.get("type") == "text": note_from(str(c.get("text") or ""), at)
                if c.get("type") != "tool_result": continue
                body = text_of(c.get("content"))
                note_from(body, at)
                m = re.match(r"\s*Exit code (-?\d+)", body)
                results.append({"id": str(c.get("tool_use_id") or ""), "end": at, "err": bool(c.get("is_error")),
                                "cut": bool(tur.get("interrupted")) or "[Request interrupted" in body,
                                "task": str(tur.get("backgroundTaskId") or tur.get("taskId") or ""),
                                "file": str(tur.get("backgroundOutputPath") or ""), "exit": int(m.group(1)) if m else None})
        offset += end
except Exception: pass

tails = {}
for path in wanted[:12]:
    try:
        with open(path, "rb") as f:
            f.seek(0, 2); n = f.tell(); f.seek(max(0, n - TAIL_BYTES))
            text = f.read().decode("utf-8", "replace")
        lines = [ANSI.sub("", l).rstrip() for l in text.replace("\r\n", "\n").split("\n")]
        # A progress bar redraws its line with \r: the last state of each line counts.
        lines = [l.split("\r")[-1] for l in lines]
        while lines and not lines[-1].strip(): lines.pop()
        tails[path] = "\n".join(lines[-TAIL_LINES:])
    except Exception: tails[path] = None

print(json.dumps({"calls": calls, "results": results, "notes": notes, "stopped": stopped, "tails": tails, "offset": offset}))
