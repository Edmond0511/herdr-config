#!/usr/bin/env python3
# Route telemetry: what happened to each routed brief the chat sent, kept in one SQLite file.
#
# A routed brief (model/route.js brief()) carries a "Route id:" line. The chat records the send (`send`), then
# `collect` reads what followed in Claude Code's own files and saves it:
#   - the lead's transcript (<session>.jsonl): the brief, whether the route skill loaded, every Agent call, its
#     launch result and hand-back, the lead's own tokens and tool calls, its closing receipt;
#   - each subagent's transcript (<session>/subagents/agent-<id>.jsonl + .meta.json): model, tokens, tools, report;
#   - Agent Router's records (plugins/data/agent-router-agent-router-tools/routes|observations): the role it picked,
#     the model and effort it pinned, the model Claude resolved and the models that answered.
# Then each route gets a verdict: hit (every planned role went out, on the model meant for it), partial or miss.
#
# Usage (stdlib only; python3 -I route_telemetry.py …):
#   send '<json>'                      record a send (route-bar.js)
#   collect [--transcript P] [--route ID] [--pending] [--json]
#   report [--limit N]                 the last routes, as a table
#   show ID                            one route and its subagents, as JSON
#   backfill [--days N]                briefs sent before route ids existed (from transcripts), as legacy-<uuid> routes
#   suggest '<json>'                   record what became of the tags a sent message brought up (route-bar.js)
#   suggestions [--days N] [--json]    per tag and per word: suggested, accepted, dismissed, ignored, faded, added
#   summary [--days N]                 everything the Routing modal shows, as JSON (0 days: all)
#   status [--since ISO]               for its footer button: routes under way, hits and misses since
#   roles | set-roles '{"task": "claude-haiku-5-5"}'   Agent Router's role models, read or set (settings.json)
#   coach '{"mode": "tune"|"change"|"ask", "days": 30, "tag": "ux", "text": "…"}'   ask Claude (one `claude -p`)
# The database: $ROUTE_TELEMETRY_DB, else ~/.config/herdr-app/route-telemetry.sqlite.
import glob, hashlib, json, os, re, shutil, sqlite3, subprocess, sys, tempfile, time
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
APP = os.environ.get("HERDR_APP_HOME") or os.path.join(HOME, ".config", "herdr-app")
DB = os.environ.get("ROUTE_TELEMETRY_DB") or os.path.join(APP, "route-telemetry.sqlite")
CLAUDE = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
ROUTER = os.path.join(CLAUDE, "plugins", "data", "agent-router-agent-router-tools")
SCHEMA = 6
BACK = 256 * 1024          # read this far before the send's offset: the brief can land before the size was taken
LOST_AFTER = 15 * 60       # a brief not in the transcript this long after the send never arrived
RECHECK_LOST = 24 * 3600   # ...but a lost route with a transcript is still read again this long after the send
STALE_AFTER = 30 * 60      # a route with nothing new in its transcript this long has stopped
TEXT_KEPT = 20000          # chars of a message kept in the log; it arrives as one argv string (Linux caps one at 128 KiB)
ROLES = ["scout", "task", "sonic", "reviewer", "security"]
ONCE = {"reviewer", "security"}
SEARCH_TOOLS = {"Read", "Grep", "Glob", "Bash", "LS", "WebFetch", "WebSearch"}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def epoch(s):
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


def connect():
    os.makedirs(os.path.dirname(DB), exist_ok=True)
    db = sqlite3.connect(DB, timeout=5)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA busy_timeout=5000")
    if db.execute("PRAGMA user_version").fetchone()[0] < SCHEMA:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS routes (
          route_id TEXT PRIMARY KEY,
          sent_at TEXT, source TEXT, harness TEXT, terminal TEXT, machine TEXT, cwd TEXT, space TEXT,
          opens TEXT, session_id TEXT, transcript TEXT, offset_hint INTEGER,
          tags TEXT, suggested TEXT, added TEXT, dismissed TEXT,
          routing_expected TEXT, role_models TEXT, task TEXT, brief_chars INTEGER,
          status TEXT, verdict TEXT, issues TEXT,
          brief_uuid TEXT, brief_at TEXT, planned TEXT,
          skill TEXT, skill_at TEXT, first_dispatch_at TEXT, ended_at TEXT,
          lead_model TEXT, lead_in INTEGER, lead_out INTEGER, lead_cache_read INTEGER, lead_cache_write INTEGER,
          lead_tool_calls INTEGER, lead_pre_dispatch INTEGER,
          dispatched INTEGER, launched INTEGER, denied INTEGER, finished INTEGER, stopped INTEGER, router_routed INTEGER,
          sub_in INTEGER, sub_out INTEGER, sub_cache_read INTEGER, sub_cache_write INTEGER,
          receipt TEXT, collected_at TEXT
        );
        CREATE INDEX IF NOT EXISTS routes_transcript ON routes(transcript);
        CREATE INDEX IF NOT EXISTS routes_status ON routes(status);
        CREATE TABLE IF NOT EXISTS dispatches (
          tool_use_id TEXT PRIMARY KEY, route_id TEXT, seq INTEGER, at TEXT,
          requested_type TEXT, requested_model TEXT, description TEXT, prompt_chars INTEGER, isolation TEXT, name TEXT,
          role TEXT, role_source TEXT, expected_model TEXT,
          launch TEXT, deny_text TEXT, agent_id TEXT, resolved_model TEXT,
          router_role TEXT, router_type TEXT, router_model TEXT, router_effort TEXT, router_resolved TEXT,
          router_state TEXT, router_observed TEXT,
          agent_type TEXT, model TEXT, model_ok INTEGER, finished INTEGER, stopped INTEGER, started_at TEXT, ended_at TEXT,
          tokens_in INTEGER, tokens_out INTEGER, cache_read INTEGER, cache_write INTEGER, tool_calls INTEGER,
          report_chars INTEGER, report_head TEXT, error TEXT
        );
        CREATE INDEX IF NOT EXISTS dispatches_route ON dispatches(route_id);
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, route_id TEXT, at TEXT, kind TEXT, detail TEXT
        );
        CREATE INDEX IF NOT EXISTS events_route ON events(route_id);
        CREATE TABLE IF NOT EXISTS suggestions (
          id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, message_id TEXT, route_id TEXT, sent_as TEXT,
          harness TEXT, terminal TEXT, machine TEXT, cwd TEXT, session_id TEXT,
          tag TEXT, words TEXT, outcome TEXT, text TEXT
        );
        CREATE INDEX IF NOT EXISTS suggestions_tag ON suggestions(tag);
        CREATE INDEX IF NOT EXISTS suggestions_at ON suggestions(at);
        CREATE TABLE IF NOT EXISTS coach (
          id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, mode TEXT, days REAL, tag TEXT, text TEXT,
          state TEXT, basis TEXT, model TEXT, ms INTEGER, result TEXT, error TEXT, profile TEXT
        );
        CREATE INDEX IF NOT EXISTS coach_mode ON coach(mode, id);
        """)
        # v4: the coach records the cvp profile it ran on; the rows before it ran on `default`.
        if "profile" not in {c[1] for c in db.execute("PRAGMA table_info(coach)")}:
            db.execute("ALTER TABLE coach ADD COLUMN profile TEXT")
            db.execute("UPDATE coach SET profile = 'default'")
        # v5: a subagent stopped before it reported (by you in Claude Code, or by the lead's TaskStop).
        for table in ("routes", "dispatches"):
            if "stopped" not in {c[1] for c in db.execute("PRAGMA table_info(%s)" % table)}:
                db.execute("ALTER TABLE %s ADD COLUMN stopped INTEGER" % table)
        # v6: the API error a subagent ended on ("503 server_error: …"), instead of a report.
        if "error" not in {c[1] for c in db.execute("PRAGMA table_info(dispatches)")}:
            db.execute("ALTER TABLE dispatches ADD COLUMN error TEXT")
        db.execute("PRAGMA user_version=%d" % SCHEMA)
        db.commit()
    return db


def event(db, route_id, kind, detail=None):
    db.execute("INSERT INTO events(route_id, at, kind, detail) VALUES (?,?,?,?)",
               (route_id, now(), kind, json.dumps(detail) if detail is not None else None))


# ---- The brief -------------------------------------------------------------------------------------------------

def role_of(t):
    s = re.sub(r"\s*\(.*\)\s*$", "", str(t or "")).strip()
    s = re.sub(r"^\[(\w+)\]$", r"\1", s)
    if re.search(r"scout|^explore$", s, re.I): return "scout"
    if re.search(r"security", s, re.I): return "security"
    if re.search(r"reviewer", s, re.I): return "reviewer"
    if re.search(r"sonic", s, re.I): return "sonic"
    if re.search(r"task|general-purpose", s, re.I): return "task"
    if re.search(r"^plan$", s, re.I): return "plan"
    return s or "agent"


def text_of(content):
    if isinstance(content, str): return content
    if isinstance(content, list):
        return "\n".join(str(c.get("text") or "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    return ""


def planned_roles(brief):
    """{role: {n, model}} from the brief's ## Route stages, counted as model/route.js plan() counts them."""
    s = brief.replace("\r", "")
    at = s.find("\n## Route\n")
    if at < 0: return {}
    out = {}
    for line in s[at + 10:].split("\n"):
        if line.startswith("## ") or line.startswith("Rules:"): break
        m = re.match(r"^\d+\. #([\w-]+): (.*)$", line)
        if not m: continue
        stage = {}
        for part in re.split(r",|\+", re.sub(r"\(([^()]*)\)", lambda g: "(" + g.group(1).replace(",", ";").replace("+", "&") + ")", m.group(2))):
            part = part.strip()
            if not part or part == "you": continue
            n = re.match(r"^(\d+) × (.*)$", part)
            count, who = (int(n.group(1)), n.group(2)) if n else (1, part)
            r = role_of(who)
            model = None
            mm = re.search(r"\(model: (\w+)\)|with model (\w+)", who) or re.search(r"\((claude-[\w.-]+|[\w./-]+/[\w.\[\]-]+)", who)
            if mm: model = next(g for g in mm.groups() if g)
            stage[r] = {"n": count, "model": model}
        for r, v in stage.items():
            cur = out.get(r)
            if not cur: out[r] = dict(v); continue
            cur["n"] = 1 if r in ONCE else cur["n"] + v["n"] if r == "scout" else max(cur["n"], v["n"])
            cur["model"] = cur["model"] or v["model"]
    return out


def model_matches(actual, expected):
    if not expected: return None
    a, e = str(actual or "").lower(), str(expected).lower()
    if not a: return None
    if e in ("haiku", "sonnet", "opus", "fable"): return e in a
    return a.split("[")[0] == e.split("[")[0]


# ---- Claude Code's files ---------------------------------------------------------------------------------------

def rows_from(path, offset):
    """The transcript's rows from `offset` (less BACK) on, each with its byte position."""
    out = []
    try:
        size = os.path.getsize(path)
        start = max(0, min(int(offset or 0), size) - BACK)
        with open(path, "rb") as f:
            f.seek(start)
            if start: f.readline()
            while True:
                pos = f.tell()
                raw = f.readline()
                if not raw: break
                try: out.append((pos, json.loads(raw)))
                except Exception: pass
    except OSError:
        pass
    return out


def human(o):
    """A message the person typed (not a hand-back, a task notification, a tool result or the harness's own)."""
    if o.get("type") != "user" or o.get("isSidechain") or o.get("isMeta"): return False
    origin = o.get("origin")
    c = (o.get("message") or {}).get("content")
    if is_stop_request(text_of(c)): return False
    if isinstance(origin, dict): return origin.get("kind") == "human"
    return isinstance(c, str) and not c.lstrip().startswith("<")


STOP_REQUEST = re.compile(r'^Stop subagent "[^"\n]*" \(task_id [0-9a-zA-Z_-]{6,}\)')


def is_stop_request(text):
    """The chat card's Stop button message (model/runs.js stopRequest): part of the routed turn, not a new one."""
    return bool(STOP_REQUEST.match(str(text or "").strip()))


def subagent(transcript, agent_id):
    """One subagent from its own transcript: type, model, finished, tokens (each message once), tools, report."""
    folder = transcript[:-len(".jsonl")] + "/subagents" if transcript.endswith(".jsonl") else ""
    a = {"type": None, "model": None, "finished": False, "stopped": False, "start": None, "end": None, "in": 0, "out": 0, "read": 0,
         "write": 0, "tools": 0, "report": "", "error": None}
    if not folder or not agent_id: return a
    try:
        with open(os.path.join(folder, "agent-%s.meta.json" % agent_id)) as f: meta = json.load(f)
        a["type"], a["finished"], a["stopped"] = meta.get("agentType"), bool(meta.get("finished")), bool(meta.get("stoppedByUser"))
        if meta.get("model") and str(meta.get("model")).startswith("claude-"): a["model"] = meta.get("model")
    except Exception:
        pass
    seen = set()
    try:
        with open(os.path.join(folder, "agent-%s.jsonl" % agent_id), "rb") as f:
            for raw in f:
                try: o = json.loads(raw)
                except Exception: continue
                ts = o.get("timestamp")
                if ts:
                    a["start"] = a["start"] or ts
                    a["end"] = ts
                if o.get("type") != "assistant": continue
                m = o.get("message") or {}
                if o.get("isApiErrorMessage"):
                    # Claude Code gave up on a request: the subagent ended on this error, not a report.
                    status = o.get("apiErrorStatus")
                    said = re.sub(r"^(Please run /login\s*\S\s*)?(Failed to authenticate\.\s*)?API Error:\s*(%s\s+)?" % (status or r"\d{3}"), "",
                                  " ".join(text_of(m.get("content")).split()))
                    a["error"] = ("%s %s" % (status or o.get("error") or "", said)).strip()[:500]
                    continue
                a["error"] = None   # it went on after the error
                if m.get("model") and not str(m.get("model")).startswith("<"): a["model"] = m.get("model")
                mid = m.get("id")
                if mid not in seen:
                    seen.add(mid)
                    u = m.get("usage") or {}
                    a["in"] += int(u.get("input_tokens") or 0)
                    a["out"] += int(u.get("output_tokens") or 0)
                    a["read"] += int(u.get("cache_read_input_tokens") or 0)
                    a["write"] += int(u.get("cache_creation_input_tokens") or 0)
                for c in m.get("content") or []:
                    if not isinstance(c, dict): continue
                    if c.get("type") == "tool_use":
                        if c.get("name") == "SubagentHandback": a["report"] = str((c.get("input") or {}).get("message") or a["report"])
                        else: a["tools"] += 1
                    elif c.get("type") == "text" and str(c.get("text") or "").strip():
                        a["report"] = str(c.get("text")).strip()
    except Exception:
        pass
    return a


_obs_cache = {}


def router(tool_use_id, agent_id):
    """Agent Router's record of this Agent call (any session folder: after /clear it files them under the old id)."""
    if not tool_use_id: return None
    hits = glob.glob(os.path.join(ROUTER, "routes", "*", sha(tool_use_id) + ".json"))
    if not hits: return None
    try:
        with open(hits[0]) as f: r = json.load(f)
    except Exception:
        return None
    out = {"role": r.get("role"), "type": r.get("effectiveType"), "model": r.get("effectiveModel"),
           "effort": r.get("effectiveEffort"), "resolved": r.get("resolvedModel"), "state": r.get("state"),
           "requested_model": r.get("requestedModel"), "observed": []}
    folder = os.path.join(ROUTER, "observations", os.path.basename(os.path.dirname(hits[0])))
    if folder not in _obs_cache:
        obs = []
        for p in glob.glob(os.path.join(folder, "*.json")):
            try:
                with open(p) as f: obs.append(json.load(f))
            except Exception: pass
        _obs_cache[folder] = obs
    models = []
    for o in _obs_cache[folder]:
        if o.get("agentId") == (agent_id or r.get("agentId")):
            for m in o.get("responseModels") or []:
                if m not in models: models.append(m)
    out["observed"] = models
    return out


# ---- One route -------------------------------------------------------------------------------------------------

def find_transcript(route):
    """A new tab's transcript: the newest one in its folder's project that mentions the route id."""
    cwd = route["cwd"] or ""
    if not cwd: return None
    proj = os.path.join(CLAUDE, "projects", re.sub(r"[^A-Za-z0-9]", "-", cwd))
    since = (epoch(route["sent_at"]) or 0) - 60
    for p in sorted(glob.glob(os.path.join(proj, "*.jsonl")), key=os.path.getmtime, reverse=True):
        if os.path.getmtime(p) < since: break
        try:
            with open(p, "rb") as f:
                if route["route_id"].encode() in f.read(4 * 1024 * 1024): return p
        except OSError:
            pass
    return None


def analyse(route, rows):
    """What followed the brief in the lead's transcript, as the route's row and its dispatches."""
    rid, legacy = route["route_id"], route["route_id"].startswith("legacy-")
    marker = None if legacy else rid
    start = None
    for i, (_pos, o) in enumerate(rows):
        if o.get("type") != "user" or o.get("isSidechain"): continue
        content = (o.get("message") or {}).get("content")
        if legacy:
            if o.get("uuid", "").startswith(rid[len("legacy-"):]): start = i; break
        elif marker in text_of(content) or (isinstance(content, str) and marker in content):
            start = i; break
    r = {"status": "sent", "issues": [], "dispatches": []}
    if start is None:
        sent = epoch(route["sent_at"]) or time.time()
        if time.time() - sent > LOST_AFTER: r["status"], r["verdict"] = "lost", "miss"; r["issues"].append("brief never reached the transcript")
        else: r["verdict"] = "pending"
        return r
    pos, b = rows[start]
    brief = text_of((b.get("message") or {}).get("content"))
    r.update(brief_uuid=b.get("uuid"), brief_at=b.get("timestamp"), offset=pos, planned=planned_roles(brief))
    r["skill"] = "slash" if "<command-name>/route</command-name>" in brief else None
    # A brief sent without the skill installed doesn't ask for it (it carries the rules itself): no skill is no fault then.
    r["skill_asked"] = "load the route skill" in brief or "/route" in brief
    seen, lead = set(), {"in": 0, "out": 0, "read": 0, "write": 0, "tools": 0, "pre": 0, "model": None}
    calls, order, errors = {}, [], []
    last_stop, last_lead_at, last_back_at, last_at, closed, final = None, None, None, b.get("timestamp"), False, ""
    ended_tasks = {}  # tool_use_id or agent id -> "killed" | "failed" | "completed", from the lead's task notifications
    for _pos, o in rows[start + 1:]:
        note_text = str(o.get("content") or "") if o.get("type") == "queue-operation" else ""
        if o.get("type") == "user":
            c = (o.get("message") or {}).get("content")
            note_text = text_of(c) + "\n" + "\n".join(text_of(x.get("content")) if not isinstance(x.get("content"), str) else x.get("content")
                                                     for x in (c if isinstance(c, list) else []) if isinstance(x, dict) and x.get("type") == "tool_result")
        if "task-notification" in note_text or "Successfully stopped task" in note_text:
            for block in re.findall(r"<task-notification>(.*?)</task-notification>", note_text, re.S):
                st = re.search(r"<status>(\w+)</status>", block)
                for k in re.findall(r"<(?:task-id|tool-use-id)>([\w-]+)</", block):
                    if st: ended_tasks[k] = st.group(1)
            for k in re.findall(r"Successfully stopped task: ([\w-]+)", note_text): ended_tasks[k] = "killed"
        if human(o): closed = True; break
        if o.get("isSidechain"): continue
        last_at = o.get("timestamp") or last_at
        kind = o.get("type")
        if kind == "assistant" and o.get("isApiErrorMessage"):
            errors.append(text_of((o.get("message") or {}).get("content"))[:300])
            continue
        if kind == "assistant":
            m = o.get("message") or {}
            if m.get("model") and str(m.get("model")).startswith("claude"): lead["model"] = lead["model"] or m.get("model")
            if m.get("id") not in seen:
                seen.add(m.get("id"))
                u = m.get("usage") or {}
                lead["in"] += int(u.get("input_tokens") or 0)
                lead["out"] += int(u.get("output_tokens") or 0)
                lead["read"] += int(u.get("cache_read_input_tokens") or 0)
                lead["write"] += int(u.get("cache_creation_input_tokens") or 0)
            last_stop, last_lead_at = m.get("stop_reason") or last_stop, o.get("timestamp") or last_lead_at
            for c in m.get("content") or []:
                if not isinstance(c, dict): continue
                if c.get("type") == "text" and str(c.get("text") or "").strip(): final = str(c.get("text")).strip()
                if c.get("type") != "tool_use": continue
                name, inp = c.get("name"), c.get("input") or {}
                if name == "Skill" and str(inp.get("skill") or inp.get("command") or "").split(":")[-1].lstrip("/") == "route":
                    r["skill"] = r["skill"] or "tool"; r["skill_at"] = o.get("timestamp")
                elif name in ("Agent", "Task"):
                    d = {"tool_use_id": c.get("id"), "seq": len(order) + 1, "at": o.get("timestamp"),
                         "requested_type": inp.get("subagent_type") or "general-purpose", "requested_model": inp.get("model"),
                         "description": str(inp.get("description") or ""), "prompt_chars": len(str(inp.get("prompt") or "")),
                         "isolation": inp.get("isolation"), "name": inp.get("name"), "launch": "pending"}
                    calls[c.get("id")] = d; order.append(d)
                    r["first_dispatch_at"] = r.get("first_dispatch_at") or o.get("timestamp")
                else:
                    lead["tools"] += 1
                    if not order and name in SEARCH_TOOLS: lead["pre"] += 1
        elif kind == "user":
            m = o.get("message") or {}
            content = m.get("content")
            if isinstance(content, list):
                for c in content:
                    if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("tool_use_id") in calls:
                        d = calls[c.get("tool_use_id")]
                        res = o.get("toolUseResult") if isinstance(o.get("toolUseResult"), dict) else {}
                        txt = text_of(c.get("content")) if not isinstance(c.get("content"), str) else c.get("content")
                        if c.get("is_error") or re.search(r"<tool_use_error>|^\s*Error:", txt or ""):
                            d["launch"], d["deny_text"] = "denied", re.sub(r"</?tool_use_error>", "", txt or "").strip()[:500]
                        else:
                            d["launch"] = "launched"
                            d["agent_id"] = res.get("agentId") or (re.search(r"agentId:\s*([0-9a-f]{8,})", txt or "") or [None, None])[1]
                            d["resolved_model"] = res.get("resolvedModel")
                            if res.get("status") == "completed" or not res.get("isAsync", True): d["sync_done"] = True
            origin = o.get("origin") if isinstance(o.get("origin"), dict) else {}
            if origin.get("handback"):
                tid = origin.get("handbackToolUseId")
                for d in order:
                    if d["tool_use_id"] == tid or d.get("agent_id") == origin.get("from"):
                        d["handback"] = str(origin.get("handbackReportText") or "")
                # Only hand-backs wait for the lead: a task notification can land after its final answer.
                last_back_at = o.get("timestamp") or last_back_at
    transcript = route["transcript"]
    for d in order:
        rt = router(d["tool_use_id"], d.get("agent_id"))
        if rt:
            d.update(router_role=rt["role"], router_type=rt["type"], router_model=rt["model"], router_effort=rt["effort"],
                     router_resolved=rt["resolved"], router_state=rt["state"], router_observed=",".join(rt["observed"]))
        a = subagent(transcript, d.get("agent_id")) if d.get("agent_id") else None
        if a:
            report = d.get("handback") or a["report"]
            finished = bool(a["finished"] or d.get("handback") or d.get("sync_done") or ended_tasks.get(d.get("agent_id")) == "completed")
            note = ended_tasks.get(d["tool_use_id"]) or ended_tasks.get(d.get("agent_id"))
            d["stopped"] = not finished and (a["stopped"] or note in ("killed", "failed"))
            d.update(agent_type=a["type"], model=a["model"] or d.get("resolved_model"), finished=finished,
                     started_at=a["start"], ended_at=a["end"], tokens_in=a["in"], tokens_out=a["out"], cache_read=a["read"],
                     cache_write=a["write"], tool_calls=a["tools"], report_chars=len(report), report_head=report[:400],
                     error=None if d.get("handback") else a["error"])
        else:
            d["finished"] = d["launch"] == "denied"
        tag = re.match(r"^\s*\[(\w+)\]", d["description"])
        if tag and role_of(tag.group(1)) in ROLES: d["role"], d["role_source"] = role_of(tag.group(1)), "description"
        elif d.get("router_role"): d["role"], d["role_source"] = role_of(d["router_role"]), "router"
        else: d["role"], d["role_source"] = role_of(d["requested_type"]), "type"
        exp = (r["planned"].get(d["role"]) or {}).get("model")
        d["expected_model"] = exp
        d["model_ok"] = model_matches(d.get("model"), exp)
    r["dispatches"] = order
    launched = [d for d in order if d["launch"] == "launched"]
    # A stopped subagent is over too: it won't report, so the route ends when the lead does.
    done = all(d.get("finished") or d.get("stopped") for d in launched)
    ended = closed or (done and last_stop == "end_turn" and (not last_back_at or (last_lead_at or "") >= last_back_at))
    # Nothing new for this long and still not ended: the lead stopped (an error, an interrupt, a closed tab).
    stale = not ended and time.time() - (epoch(last_at) or time.time()) > STALE_AFTER
    r["status"] = "done" if ended else "failed" if errors and not order else "stalled" if stale else "running"
    # The receipt the brief asks for ("Receipt (<id>)"), else the lead's last words.
    at = final.find("Receipt")
    receipt = final[max(0, final.rfind("\n", 0, at) + 1):] if at >= 0 else final[-2000:]
    r.update(ended_at=(last_lead_at or last_at) if r["status"] != "running" else None, receipt=(receipt or (errors[-1] if errors else ""))[:2000],
             lead=lead, closed=closed)
    # The verdict, and what kept it from a hit.
    issues = r["issues"]
    planned = r["planned"]
    for e in errors[-2:]: issues.append("API error: %s" % " ".join(e.split())[:200])
    if r["status"] == "stalled": issues.append("lead stopped before the route finished")
    stopped = [d for d in launched if d.get("stopped")]
    errored = [d for d in launched if d.get("error")]
    for d in errored: issues.append("%s failed: API error %s" % (d["role"], d["error"][:200]))
    if stopped: issues.append("%d of %d subagents stopped before reporting" % (len(stopped), len(launched)))
    if r["status"] == "done" and not legacy and at < 0: issues.append("no receipt")
    if not r["skill"] and (r["skill_asked"] or legacy): issues.append("route skill not loaded")
    got = {}
    for d in launched: got[d["role"]] = got.get(d["role"], 0) + 1
    short = False
    for role, p in planned.items():
        if got.get(role, 0) < p["n"]:
            short = True
            issues.append("%s: %d of %d dispatched" % (role, got.get(role, 0), p["n"]))
    for role, n in got.items():
        if role not in planned: issues.append("unplanned: %d %s" % (n, role))
    for d in order:
        if d["launch"] == "denied": issues.append("refused: %s (%s)" % (d["requested_type"], (d.get("deny_text") or "")[:120]))
    wrong = [d for d in launched if d.get("model_ok") is False]
    for d in wrong: issues.append("%s ran on %s, meant %s" % (d["role"], d.get("model"), d["expected_model"]))
    expect_router = route["routing_expected"] == "on"
    unrouted = [d for d in launched if expect_router and not d.get("router_model")]
    if unrouted: issues.append("%d not routed by Agent Router" % len(unrouted))
    for d in launched:
        if d.get("router_model") and d.get("router_resolved") and not model_matches(d["router_resolved"], d["router_model"]):
            issues.append("Agent Router picked %s, Claude resolved %s" % (d["router_model"], d["router_resolved"]))
    if any(d.get("name") for d in launched): issues.append("a subagent was named (a teammate, on the teammate model)")
    if planned.get("scout") and lead["pre"]: issues.append("lead ran %d search/read calls before dispatching" % lead["pre"])
    if r["status"] == "running": r["verdict"] = "pending"
    elif r["status"] == "failed": r["verdict"] = "miss"
    elif not planned: r["verdict"] = "n/a" if not launched else "unplanned"
    elif not launched or len(errored) == len(launched): r["verdict"] = "miss"
    elif short or errored or wrong or unrouted or stopped or any(d["launch"] == "denied" for d in order): r["verdict"] = "partial"
    else: r["verdict"] = "hit"
    return r


def save(db, route, r):
    rid = route["route_id"]
    prev = db.execute("SELECT status, verdict, skill FROM routes WHERE route_id=?", (rid,)).fetchone()
    lead, order = r.get("lead") or {}, r.get("dispatches") or []
    launched = [d for d in order if d.get("launch") == "launched"]
    sums = {k: sum(int(d.get(k) or 0) for d in order) for k in ("tokens_in", "tokens_out", "cache_read", "cache_write")}
    db.execute("""UPDATE routes SET status=?, verdict=?, issues=?, brief_uuid=?, brief_at=?, planned=?, skill=?, skill_at=?,
        first_dispatch_at=?, ended_at=?, lead_model=?, lead_in=?, lead_out=?, lead_cache_read=?, lead_cache_write=?,
        lead_tool_calls=?, lead_pre_dispatch=?, dispatched=?, launched=?, denied=?, finished=?, stopped=?, router_routed=?,
        sub_in=?, sub_out=?, sub_cache_read=?, sub_cache_write=?, receipt=?, collected_at=?,
        offset_hint=COALESCE(?, offset_hint), transcript=COALESCE(transcript, ?) WHERE route_id=?""",
        (r["status"], r.get("verdict"), json.dumps(r["issues"]), r.get("brief_uuid"), r.get("brief_at"),
         json.dumps(r.get("planned") or {}), r.get("skill"), r.get("skill_at"), r.get("first_dispatch_at"), r.get("ended_at"),
         lead.get("model"), lead.get("in"), lead.get("out"), lead.get("read"), lead.get("write"), lead.get("tools"), lead.get("pre"),
         len(order), len(launched), sum(1 for d in order if d.get("launch") == "denied"),
         sum(1 for d in launched if d.get("finished")), sum(1 for d in launched if d.get("stopped")), sum(1 for d in launched if d.get("router_model")),
         sums["tokens_in"], sums["tokens_out"], sums["cache_read"], sums["cache_write"], r.get("receipt"), now(),
         r.get("offset"), route["transcript"], rid))
    cols = ["tool_use_id", "route_id", "seq", "at", "requested_type", "requested_model", "description", "prompt_chars", "isolation",
            "name", "role", "role_source", "expected_model", "launch", "deny_text", "agent_id", "resolved_model", "router_role",
            "router_type", "router_model", "router_effort", "router_resolved", "router_state", "router_observed", "agent_type",
            "model", "model_ok", "finished", "stopped", "started_at", "ended_at", "tokens_in", "tokens_out", "cache_read", "cache_write",
            "tool_calls", "report_chars", "report_head", "error"]
    for d in order:
        d = dict(d, route_id=rid)
        vals = [d.get(c) if not isinstance(d.get(c), bool) else int(d.get(c)) for c in cols]
        db.execute("INSERT OR REPLACE INTO dispatches(%s) VALUES (%s)" % (",".join(cols), ",".join("?" * len(cols))), vals)
    now_state = (r["status"], r.get("verdict"), r.get("skill"))
    if not prev or tuple(prev) != now_state:
        event(db, rid, "status", {"status": r["status"], "verdict": r.get("verdict"), "skill": r.get("skill"),
                                  "launched": len(launched), "issues": r["issues"]})


def summary(db, rid):
    """A route as the chat shows it: its state, verdict, the roles planned against what went out, and what it cost."""
    row = db.execute("SELECT * FROM routes WHERE route_id=?", (rid,)).fetchone()
    if not row: return None
    planned = json.loads(row["planned"] or "{}")
    ds = db.execute("SELECT * FROM dispatches WHERE route_id=? ORDER BY seq", (rid,)).fetchall()
    roles = {}
    for role, p in planned.items(): roles[role] = {"want": p["n"], "got": 0, "done": 0, "stopped": 0, "models": []}
    by_model = {}
    for d in ds:
        if d["launch"] != "launched": continue
        x = roles.setdefault(d["role"], {"want": 0, "got": 0, "done": 0, "stopped": 0, "models": []})
        x["got"] += 1
        x["done"] += 1 if d["finished"] else 0
        x["stopped"] = x.get("stopped", 0) + (1 if d["stopped"] else 0)
        m = d["model"] or d["router_model"] or ""
        if m and m not in x["models"]: x["models"].append(m)
        k = m or "unknown"
        bm = by_model.setdefault(k, {"n": 0, "in": 0, "out": 0})
        bm["n"] += 1
        bm["in"] += int(d["tokens_in"] or 0) + int(d["cache_read"] or 0) + int(d["cache_write"] or 0)
        bm["out"] += int(d["tokens_out"] or 0)
    return {"id": rid, "status": row["status"] or "sent", "verdict": row["verdict"] or "pending", "skill": row["skill"],
            "routing": row["routing_expected"], "roles": roles, "issues": json.loads(row["issues"] or "[]"),
            "launched": row["launched"] or 0, "finished": row["finished"] or 0, "stopped": row["stopped"] or 0, "denied": row["denied"] or 0,
            "routed": row["router_routed"] or 0, "lead": {"model": row["lead_model"], "out": row["lead_out"] or 0,
            "tools": row["lead_tool_calls"] or 0, "pre": row["lead_pre_dispatch"] or 0}, "byModel": by_model,
            "sentAt": row["sent_at"], "endedAt": row["ended_at"]}


# ---- Commands --------------------------------------------------------------------------------------------------

def cmd_send(args):
    meta = json.loads(args[0] if args else sys.stdin.read())
    rid = str(meta.get("id") or "")
    if not re.match(r"^r-[a-z0-9-]{4,40}$", rid): raise SystemExit("send: bad route id")
    transcript = meta.get("transcript") or None
    try: offset = os.path.getsize(transcript) if transcript else None
    except OSError: offset = None
    db = connect()
    j = lambda k: json.dumps(meta.get(k) or [])
    db.execute("""INSERT INTO routes(route_id, sent_at, source, harness, terminal, machine, cwd, space, opens, session_id,
        transcript, offset_hint, tags, suggested, added, dismissed, routing_expected, role_models, task, brief_chars, status, verdict)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'sent','pending')
        ON CONFLICT(route_id) DO NOTHING""",
        (rid, meta.get("sentAt") or now(), meta.get("source") or "agent-chat", meta.get("harness"), meta.get("terminal"),
         meta.get("machine"), meta.get("cwd"), meta.get("space"), meta.get("opens") or "chat", meta.get("sessionId"), transcript,
         offset, j("tags"), j("suggested"), j("added"), j("dismissed"), meta.get("routing"), json.dumps(meta.get("roleModels") or {}),
         str(meta.get("task") or "")[:TEXT_KEPT], int(meta.get("briefChars") or 0)))
    event(db, rid, "sent", {"tags": meta.get("tags"), "routing": meta.get("routing"), "opens": meta.get("opens")})
    db.commit()
    print(json.dumps({"ok": True, "id": rid, "db": DB}))


def opt(args, name, default=None):
    return args[args.index(name) + 1] if name in args and args.index(name) + 1 < len(args) else default


def cmd_collect(args):
    db = connect()
    transcript, rid = opt(args, "--transcript"), opt(args, "--route")
    if rid: routes = db.execute("SELECT * FROM routes WHERE route_id=?", (rid,)).fetchall()
    elif transcript: routes = db.execute("SELECT * FROM routes WHERE transcript=? ORDER BY sent_at DESC LIMIT 40", (transcript,)).fetchall()
    else: routes = db.execute("SELECT * FROM routes WHERE status IN ('sent','running','lost') OR status IS NULL").fetchall()
    shown = [r["route_id"] for r in routes]
    # A lost route whose transcript is known is read again for a day: a brief queued behind a long turn lands late.
    def wanted(r):
        if r["status"] == "lost": return bool(r["transcript"]) and time.time() - (epoch(r["sent_at"]) or 0) < RECHECK_LOST
        return r["status"] not in ("done", "failed")
    work = [dict(r) for r in routes if "--all" in args or wanted(r)]
    for route in work:
        if not route["transcript"]:
            found = find_transcript(route)
            if not found:
                # Never found its transcript (a new tab that didn't start, no folder): lost once LOST_AFTER has passed.
                if route["status"] != "lost" and time.time() - (epoch(route["sent_at"]) or time.time()) > LOST_AFTER:
                    save(db, route, {"status": "lost", "verdict": "miss", "issues": ["brief never reached a transcript"], "dispatches": []})
                    db.commit()
                continue
            route["transcript"] = found
            db.execute("UPDATE routes SET transcript=? WHERE route_id=?", (found, route["route_id"]))
            db.commit()
    by_file = {}
    for route in work:
        if route["transcript"]: by_file.setdefault(route["transcript"], []).append(route)
    for path, group in by_file.items():
        rows = rows_from(path, min(int(r["offset_hint"] or 0) for r in group))
        for route in group:
            r = analyse(route, rows)
            if r.get("brief_uuid") is None and r["status"] == "sent" and route["offset_hint"]:
                r = analyse(route, rows_from(path, 0))  # landed before the offset window: read it all once
            save(db, route, r)
            db.commit()  # one route at a time, so a concurrent send never waits on the whole collect
    if "--json" in args:
        print(json.dumps([s for s in (summary(db, x) for x in shown) if s]))


def cmd_report(args):
    db = connect()
    n = int(opt(args, "--limit", "20"))
    rows = db.execute("SELECT * FROM routes ORDER BY sent_at DESC LIMIT ?", (n,)).fetchall()
    print("%-22s %-8s %-8s %-6s %-4s %-28s %s" % ("route", "status", "verdict", "skill", "subs", "tags", "issues"))
    for r in rows:
        print("%-22s %-8s %-8s %-6s %-4s %-28s %s" % (r["route_id"][:22], r["status"], r["verdict"], r["skill"] or "-",
              "%d/%d" % (r["launched"] or 0, r["dispatched"] or 0), ",".join(json.loads(r["tags"] or "[]"))[:28],
              "; ".join(json.loads(r["issues"] or "[]"))[:120]))


def cmd_show(args):
    db = connect()
    rid = args[0] if args else ""
    row = db.execute("SELECT * FROM routes WHERE route_id=?", (rid,)).fetchone()
    if not row: raise SystemExit("no route %s" % rid)
    out = dict(row)
    out["dispatches"] = [dict(d) for d in db.execute("SELECT * FROM dispatches WHERE route_id=? ORDER BY seq", (rid,))]
    out["events"] = [dict(e) for e in db.execute("SELECT * FROM events WHERE route_id=? ORDER BY id", (rid,))]
    print(json.dumps(out, indent=2))


def cmd_backfill(args):
    """Briefs sent before route ids existed, found in recent transcripts (their tags read from the brief)."""
    db = connect()
    days = float(opt(args, "--days", "14"))
    since = time.time() - days * 86400
    added = 0
    for path in glob.glob(os.path.join(CLAUDE, "projects", "*", "*.jsonl")):
        if os.path.getmtime(path) < since: continue
        for pos, o in rows_from(path, 0):
            if not human(o): continue
            text = text_of((o.get("message") or {}).get("content"))
            if "\n## Route\n" not in text or "Route id:" in text: continue
            rid = "legacy-" + str(o.get("uuid") or "")[:8]
            tags = re.findall(r"^\d+\. #([\w-]+):", text, re.M)
            cur = db.execute("""INSERT INTO routes(route_id, sent_at, source, transcript, offset_hint, session_id, tags,
                routing_expected, task, brief_chars, status, verdict, opens)
                VALUES (?,?,?,?,?,?,?,?,?,?,'sent','pending',?) ON CONFLICT(route_id) DO NOTHING""",
                (rid, o.get("timestamp"), "backfill", path, pos, o.get("sessionId"), json.dumps(tags), "unknown",
                 text.split("\n## Route\n")[0].strip()[:TEXT_KEPT], len(text), "chat" if "in this conversation" in text else "tab"))
            added += cur.rowcount
    db.commit()
    print(json.dumps({"added": added}))


# ---- What the Routing modal (mods/pond-routing) and its footer button read -------------------------------------

ISSUE_KINDS = [
    ("skill", "No skill", r"^route skill not loaded"),
    ("searched", "Searched first", r"^lead ran \d+ search"),
    ("short", "Too few subagents", r"^\w+: \d+ of \d+ dispatched"),
    ("model", "Wrong model", r" ran on .*, meant "),
    ("refused", "Refused", r"^refused:"),
    ("api", "API error", r"^API error"),
    ("subapi", "Subagent API error", r"^\w+ failed: API error"),
    ("unrouted", "Not routed", r"not routed by Agent Router"),
    ("receipt", "No receipt", r"^no receipt"),
    ("stopped", "Stopped early", r"^lead stopped"),
    ("halted", "Subagents stopped", r"subagents? stopped before reporting"),
    ("unplanned", "Unplanned", r"^unplanned"),
    ("named", "Teammate", r"subagent was named"),
    ("resolved", "Model mismatch", r"Claude resolved"),
    ("lost", "Never arrived", r"never reached"),
]
FINISHED = ("done", "failed", "stalled", "lost")


def issue_kind(text):
    for kind, label, rx in ISSUE_KINDS:
        if re.search(rx, text or ""): return kind
    return "other"


def model_short(m):
    x = re.match(r"^claude-([a-z]+)-(\d+)-(\d+)", str(m or ""))
    return "%s %s.%s" % (x.group(1).capitalize(), x.group(2), x.group(3)) if x else (str(m) if m else "")


def clean_task(s):
    """The task as the person wrote it: no paste or command wrappers, no ## Route section, one line."""
    s = str(s or "")
    args = re.search(r"<command-args>(.*?)(?:</command-args>|$)", s, re.S)
    if "<command-name>/route</command-name>" in s and args: s = "/route " + args.group(1)
    s = re.sub(r"<[^>]+>", " ", s).split("\n## Route\n")[0]
    return " ".join(s.split())[:300]


def local_day(iso):
    t = epoch(iso)
    return datetime.fromtimestamp(t).strftime("%Y-%m-%d") if t else None


def local_time(iso):
    """As the modal shows it: this machine's local time."""
    t = epoch(iso)
    return datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M") if t else ""


def tok(n):
    n = int(n or 0)
    return "%.1fk" % (n / 1000) if n >= 1000 else str(n)


def route_view(r, ds):
    """One route as the Routes tab lists and details it."""
    issues = json.loads(r["issues"] or "[]")
    kinds = {issue_kind(i) for i in issues}
    planned = json.loads(r["planned"] or "{}")
    launched = [d for d in ds if d["launch"] == "launched"]
    t0 = epoch(r["brief_at"])
    off = lambda iso: (round(epoch(iso) - t0, 1) if t0 and epoch(iso) else None)
    back = max((d["ended_at"] for d in launched if (d["finished"] or d["stopped"]) and d["ended_at"]), default=None)
    status = r["status"] or "sent"
    dispatch_dot = ("skip" if not planned else "fail" if not launched else
                    "warn" if kinds & {"short", "model", "refused", "searched", "unrouted", "named"} else "ok")
    dots = [
        "ok" if r["brief_at"] else ("fail" if status == "lost" else "run"),
        "ok" if r["skill"] else "skip",
        dispatch_dot if r["brief_at"] else "skip",
        ("fail" if launched and any(d["error"] for d in launched) and all(d["finished"] or d["stopped"] for d in launched)
         else "warn" if launched and all(d["finished"] or d["stopped"] for d in launched) and any(d["stopped"] for d in launched)
         else "ok" if launched and all(d["finished"] for d in launched) else "run" if launched and status == "running" else "skip"),
        {"done": "ok", "failed": "fail", "lost": "fail", "stalled": "warn"}.get(status, "run"),
    ]
    count = {}
    for d in launched: count[model_short(d["model"]) or "?"] = count.get(model_short(d["model"]) or "?", 0) + 1
    subs = " · ".join("%d %s" % (n, m.split(" ")[0]) for m, n in count.items()) or ("refused" if ds else "none")
    split = {}
    for d in launched: split[d["model"] or "unknown"] = split.get(d["model"] or "unknown", 0) + int(d["tokens_out"] or 0)
    rows = []
    for d in ds:
        ok = d["launch"] == "launched" and not d["error"] and d["model_ok"] != 0 and not (r["routing_expected"] == "on" and not d["router_model"])
        rows.append({"role": d["role"], "desc": re.sub(r"^\s*\[\w+\]\s*", "", d["description"] or "") or d["requested_type"],
                     "type": d["requested_type"], "model": model_short(d["model"]) if d["launch"] == "launched" else "",
                     "modelId": d["model"], "via": "Agent Router" if d["router_model"] else ("refused" if d["launch"] == "denied" else "Claude Code"),
                     "out": tok(d["tokens_out"]) if d["launch"] == "launched" else "", "ok": bool(ok), "launch": d["launch"],
                     "deny": d["deny_text"], "finished": bool(d["finished"]), "stopped": bool(d["stopped"]),
                     "error": d["error"]})
    end = r["ended_at"]
    return {
        "id": r["route_id"], "task": clean_task(r["task"]), "sentAt": r["sent_at"], "status": status, "verdict": r["verdict"] or "pending",
        "skill": r["skill"], "routing": r["routing_expected"], "lead": model_short(r["lead_model"]), "leadId": r["lead_model"],
        "terminal": r["terminal"], "cwd": r["cwd"],
        "tags": json.loads(r["tags"] or "[]"), "duration": off(end) if end else None,
        "steps": [0 if t0 else None, off(r["skill_at"]), off(r["first_dispatch_at"]), off(back), off(end)],
        "dots": dots, "subs": subs, "dispatches": rows, "issues": issues, "kinds": sorted(kinds),
        "leadOut": int(r["lead_out"] or 0), "split": split, "receipt": (r["receipt"] or "")[:1200],
    }


def since_iso(days):
    return datetime.fromtimestamp(time.time() - days * 86400, timezone.utc).isoformat().replace("+00:00", "Z") if days else "0000"


def cmd_summary(args):
    """Everything the Routing modal shows for the last N days (0: all of it), as JSON."""
    data = modal_summary(float(opt(args, "--days", "30")))
    db = connect()
    data["coach"] = {mode: coach_last(db, mode) for mode in COACH_MODES}
    print(json.dumps(data))


def modal_summary(days):
    cmd_collect([])
    db = connect()
    since = since_iso(days)
    routes = [dict(r) for r in db.execute("SELECT * FROM routes WHERE sent_at >= ? ORDER BY sent_at DESC", (since,))]
    ds_by = {}
    for d in db.execute("SELECT * FROM dispatches ORDER BY seq"):
        ds_by.setdefault(d["route_id"], []).append(dict(d))
    views = [route_view(r, ds_by.get(r["route_id"], [])) for r in routes]
    fin = [v for v in views if v["status"] in FINISHED]
    judged = [v for v in fin if v["verdict"] in ("hit", "partial", "miss")]
    briefed = [r for r in routes if r["brief_at"]]
    lead_out = sum(int(r["lead_out"] or 0) for r in routes if r["status"] in FINISHED)
    sub_out = sum(int(r["sub_out"] or 0) for r in routes if r["status"] in FINISHED)
    by_model = {}
    for r in routes:
        for d in ds_by.get(r["route_id"], []):
            if d["launch"] == "launched": by_model[d["model"] or "unknown"] = by_model.get(d["model"] or "unknown", 0) + int(d["tokens_out"] or 0)
    span = int(days) if days else 30
    today = datetime.now().date()
    daily = []
    for i in range(span - 1, -1, -1):
        day = (today.toordinal() - i)
        key = datetime.fromordinal(day).strftime("%Y-%m-%d")
        daily.append({"date": key, "hit": 0, "partial": 0, "miss": 0})
    index = {d["date"]: d for d in daily}
    for v in judged:
        d = index.get(local_day(v["sentAt"]))
        if d: d[v["verdict"]] += 1
    tags = {}
    for v in views:
        for t in v["tags"]:
            x = tags.setdefault(t, {"id": t, "routes": 0, "hit": 0, "partial": 0, "miss": 0, "other": 0, "leadOut": 0, "subOut": 0,
                                    "suggested": 0, "accepted": 0, "dismissed": 0, "added": 0})
            x["routes"] += 1
            x[v["verdict"] if v["verdict"] in ("hit", "partial", "miss") else "other"] += 1
            if v["status"] in FINISHED:
                x["leadOut"] += v["leadOut"]; x["subOut"] += sum(v["split"].values())
    for s in db.execute("SELECT tag, outcome FROM suggestions WHERE at >= ?", (since,)):
        x = tags.setdefault(s["tag"], {"id": s["tag"], "routes": 0, "hit": 0, "partial": 0, "miss": 0, "other": 0, "leadOut": 0, "subOut": 0,
                                       "suggested": 0, "accepted": 0, "dismissed": 0, "added": 0})
        if s["outcome"] not in BY_HAND: x["suggested"] += 1
        if s["outcome"] in x: x[s["outcome"]] += 1
    counts = {}
    for v in views:
        for k in v["kinds"]: counts[k] = counts.get(k, 0) + 1
    labels = {k: l for k, l, _ in ISSUE_KINDS}
    issues = sorted(({"kind": k, "label": labels.get(k, "Other"), "n": n} for k, n in counts.items()), key=lambda x: -x["n"])
    words = []
    for s in db.execute("SELECT tag, words, outcome FROM suggestions WHERE at >= ?", (since,)):
        for w in json.loads(s["words"] or "[]"):
            words.append((s["tag"], w, s["outcome"]))
    return {
        "generated": now(), "days": days,
        "kpis": {"routes": len(views), "judged": len(judged), "hits": sum(1 for v in judged if v["verdict"] == "hit"),
                 "partial": sum(1 for v in judged if v["verdict"] == "partial"), "miss": sum(1 for v in judged if v["verdict"] == "miss"),
                 "skill": sum(1 for r in briefed if r["skill"]), "briefed": len(briefed), "leadOut": lead_out, "subOut": sub_out,
                 "subagents": sum(int(r["launched"] or 0) for r in routes), "byModel": by_model,
                 "running": sum(1 for v in views if v["status"] in ("sent", "running"))},
        "daily": daily, "tags": sorted(tags.values(), key=lambda x: (-x["routes"], -x["suggested"])), "issues": issues,
        "routes": views[:80], "insights": insights(views, fin, counts, words), "wordStats": word_stats(words),
    }


def word_stats(words):
    """{tag: {word: {suggested, accepted, dismissed, ignored, faded}}} from (tag, word, outcome) rows."""
    out = {}
    for tag, w, o in words:
        x = out.setdefault(tag, {}).setdefault(w, {"suggested": 0, "accepted": 0, "dismissed": 0, "ignored": 0, "faded": 0})
        if o in BY_HAND: continue
        x["suggested"] += 1
        if o in x: x[o] += 1
    return out


def insights(views, fin, counts, words):
    """A few plain observations from the data, the most pressing first."""
    out = []
    api = [v for v in fin if "api" in v["kinds"]]
    if api:
        m = re.search(r"Model '([^']+)'", " ".join(api[0]["issues"]))
        name = model_short(m.group(1)) if m else "a model"
        out.append({"kind": "warn", "title": "The gateway refused %s" % name,
                    "body": "%d route%s failed with an API error before the lead ran." % (len(api), "" if len(api) == 1 else "s"), "route": api[0]["id"]})
    subapi = [v for v in fin if "subapi" in v["kinds"]]
    if subapi:
        out.append({"kind": "warn", "title": "%d route%s lost a subagent to an API error" % (len(subapi), "" if len(subapi) == 1 else "s"),
                    "body": "The gateway failed mid-run (server errors, limits, auth): the lead got an error, not a report.", "route": subapi[0]["id"]})
    fresh = [v for v in fin if v["id"].startswith("r-")]
    noskill = [v for v in fresh if "skill" in v["kinds"]]
    if noskill:
        out.append({"kind": "warn", "title": "The route skill didn't load in %d route%s" % (len(noskill), "" if len(noskill) == 1 else "s"),
                    "body": "The lead answered without it, so the brief's rules weren't followed.", "route": noskill[0]["id"]})
    wrong = [v for v in fin if "model" in v["kinds"]]
    if wrong:
        out.append({"kind": "warn", "title": "%d route%s ran a subagent on the wrong model" % (len(wrong), "" if len(wrong) == 1 else "s"),
                    "body": "Usually the lead's own model, in a session without Agent Router.", "route": wrong[0]["id"]})
    stats = {}
    for tag, w, o in words:
        x = stats.setdefault((tag, w), [0, 0])
        if o not in BY_HAND: x[0] += 1
        if o == "dismissed": x[1] += 1
    noisy = sorted(((k, v) for k, v in stats.items() if v[0] >= 2 and v[1] * 2 >= v[0]), key=lambda kv: -kv[1][1])
    if noisy:
        (tag, w), (n, d) = noisy[0]
        out.append({"kind": "warn", "title": "#%s fires on “%s”" % (tag, w), "body": "Dismissed %d of %d times it came up." % (d, n), "tag": tag})
    recent = fresh[:5]
    if len(recent) >= 2 and all(v["verdict"] == "hit" for v in recent):
        out.append({"kind": "good", "title": "The last %d routes hit" % len(recent), "body": "The skill loaded and every subagent ran on its model.", "route": recent[0]["id"]})
    if len(views) < 20:
        out.append({"kind": "info", "title": "%d route%s so far" % (len(views), "" if len(views) == 1 else "s"),
                    "body": "Tag advice gets useful at about 20; the numbers here are early."})
    return out[:4]


def cmd_status(args):
    """For the footer button: routes under way, and how the ones since --since went."""
    cmd_collect([])
    db = connect()
    since = opt(args, "--since", since_iso(1))
    running = db.execute("SELECT COUNT(*) FROM routes WHERE status IN ('sent','running') AND sent_at >= ?", (since_iso(0.1),)).fetchone()[0]
    rows = db.execute("SELECT verdict FROM routes WHERE sent_at >= ? AND status IN ('done','failed','stalled','lost')", (since,)).fetchall()
    v = [r[0] for r in rows]
    print(json.dumps({"running": running, "routes": len(v), "hits": v.count("hit"), "misses": sum(1 for x in v if x in ("miss", "partial")), "at": now()}))


# ---- Agent Router's role models (what the Tags tab shows and saves) ---------------------------------------------

PLUGIN = "agent-router@agent-router-tools"
ROLE_KEYS = {"scout": "scout", "task": "task", "sonic": "sonic", "reviewer": "reviewer", "security": "security_reviewer"}
SETTINGS = os.path.join(CLAUDE, "settings.json")


def read_roles():
    try:
        with open(SETTINGS) as f: s = json.load(f)
    except (FileNotFoundError, ValueError): s = {}
    if not isinstance(s, dict): s = {}
    cfg = (s.get("pluginConfigs") or {}).get(PLUGIN) or {}
    o = cfg.get("options", cfg) if isinstance(cfg, dict) else {}
    roles = {}
    for r, k in ROLE_KEYS.items():
        e = o.get(k + "_effort")
        roles[r] = {"model": o.get(k + "_model") or None, "effort": e if e in ("low", "medium", "high", "xhigh", "max") else None}
    return {"enabled": bool((s.get("enabledPlugins") or {}).get(PLUGIN)), "roles": roles}


def cmd_roles(args):
    print(json.dumps(read_roles()))


def cmd_set_roles(args):
    """Sets role models ({role: exact model id}) in Agent Router's options in ~/.claude/settings.json, nothing else.
    New sessions pick them up; a running one with /agent-models-apply."""
    want = json.loads(args[0] if args else sys.stdin.read())
    if not isinstance(want, dict) or not want: raise SystemExit("set-roles: give {role: model}")
    for r, m in want.items():
        if r not in ROLE_KEYS: raise SystemExit("set-roles: unknown role %s" % r)
        if not isinstance(m, str) or not re.match(r"^[A-Za-z0-9][A-Za-z0-9._/:\[\]-]{1,120}$", m) or m.lower() in ("inherit", "haiku", "sonnet", "opus", "fable"):
            raise SystemExit("set-roles: %s needs an exact model id" % r)
    with open(SETTINGS) as f: text = f.read()
    s = json.loads(text)
    cfg = s.setdefault("pluginConfigs", {}).setdefault(PLUGIN, {})
    opts = cfg.setdefault("options", {})
    for r, m in want.items(): opts[ROLE_KEYS[r] + "_model"] = m
    out = json.dumps(s, indent=2, ensure_ascii=False) + ("\n" if text.endswith("\n") else "")
    tmp = SETTINGS + ".route-telemetry.tmp"
    with open(tmp, "w") as f: f.write(out)
    with open(SETTINGS) as f:
        if f.read() != text: os.unlink(tmp); raise SystemExit("set-roles: settings.json changed while saving; try again")
    os.replace(tmp, SETTINGS)
    print(json.dumps(read_roles()))


OUTCOMES = ("accepted", "dismissed", "ignored", "faded", "added", "removed")
BY_HAND = ("added", "removed")


def cmd_suggest(args):
    """One row per tag a sent message brought up (or had added by hand), with its words and what became of it."""
    meta = json.loads(args[0] if args else sys.stdin.read())
    events = [e for e in (meta.get("events") or []) if isinstance(e, dict) and e.get("outcome") in OUTCOMES and re.match(r"^[a-z0-9][a-z0-9_-]*$", str(e.get("tag") or ""))]
    if not events: raise SystemExit("suggest: no events")
    db = connect()
    mid = "m-%s-%s" % (hex(int(time.time() * 1000))[2:], hashlib.sha1(json.dumps(meta, sort_keys=True).encode()).hexdigest()[:6])
    for e in events:
        words = [str(w)[:80] for w in (e.get("words") or []) if str(w).strip()][:12]
        db.execute("""INSERT INTO suggestions(at, message_id, route_id, sent_as, harness, terminal, machine, cwd, session_id, tag, words, outcome, text)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (meta.get("at") or now(), mid, meta.get("routeId"), meta.get("sentAs") or "plain", meta.get("harness"), meta.get("terminal"),
             meta.get("machine"), meta.get("cwd"), meta.get("sessionId"), e["tag"], json.dumps(words), e["outcome"], str(meta.get("text") or "")[:TEXT_KEPT]))
    db.commit()
    print(json.dumps({"ok": True, "message": mid, "rows": len(events)}))


def cmd_suggestions(args):
    """Per tag and per word, over the last N days (default 30): how often each came up and what became of it."""
    db = connect()
    days = float(opt(args, "--days", "30"))
    since = datetime.fromtimestamp(time.time() - days * 86400, timezone.utc).isoformat().replace("+00:00", "Z")
    rows = db.execute("SELECT tag, words, outcome, route_id FROM suggestions WHERE at >= ?", (since,)).fetchall()
    verdict = {r["route_id"]: r["verdict"] for r in db.execute("SELECT route_id, verdict FROM routes")}
    blank = lambda: dict({o: 0 for o in OUTCOMES}, suggested=0, routed=0, hit=0)
    tags, words = {}, {}
    for r in rows:
        t = tags.setdefault(r["tag"], blank())
        t[r["outcome"]] += 1
        if r["outcome"] not in BY_HAND: t["suggested"] += 1
        if r["route_id"] and r["outcome"] in ("accepted", "added"):
            t["routed"] += 1
            t["hit"] += 1 if verdict.get(r["route_id"]) == "hit" else 0
        for w in json.loads(r["words"] or "[]"):
            x = words.setdefault(r["tag"], {}).setdefault(w, blank())
            x[r["outcome"]] += 1
            if r["outcome"] not in BY_HAND: x["suggested"] += 1
    if "--json" in args:
        print(json.dumps({"days": days, "tags": tags, "words": words}))
        return
    print("%-12s %-22s %5s %5s %5s %5s %5s %5s" % ("tag", "word", "sugg", "acc", "dism", "ign", "fade", "added"))
    for tag in sorted(tags, key=lambda k: -tags[k]["suggested"]):
        t = tags[tag]
        print("%-12s %-22s %5d %5d %5d %5d %5d %5d" % ("#" + tag, "(all)", t["suggested"], t["accepted"], t["dismissed"], t["ignored"], t["faded"], t["added"]))
        for w, x in sorted(words.get(tag, {}).items(), key=lambda kv: -kv[1]["suggested"]):
            print("%-12s %-22s %5d %5d %5d %5d %5d %5d" % ("", w[:22], x["suggested"], x["accepted"], x["dismissed"], x["ignored"], x["faded"], x["added"]))


# ---- The Claude coach: the Routing modal's Tune with Claude, Describe a change and Ask about your routes -----------
#
# One `claude -p` per request, on the active cvp profile (~/.cvm/active-profile, what a new terminal's claude uses),
# with no tools, MCP servers, user plugins or saved session. It reads a digest of the telemetry and answers with JSON
# (--json-schema); every change it proposes is checked here against route-tags.json before the modal shows it. Sonnet
# first; a profile whose gateway refuses a model gets the next one. Each request is a row in `coach` (running, then done
# or failed, with the profile and model), so a closed modal finds the answer when it opens.

CVM_DIR = os.environ.get("CVM_DIR") or os.path.join(HOME, ".cvm")
COACH_TRY = ("sonnet", "opus", "haiku")
REFUSED = re.compile(r"(?i)model '[^']*' is not available|disabled by your|not_found_error|model[^.]{0,40}not (found|available|allowed|supported)")
COACH_TIMEOUT = 240
COACH_MODES = ("tune", "change", "ask")
COACH_MODELS = ("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5")
TAGS_FILE = os.path.join(APP, "route-tags.json")
TAG_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,23}$")
OPS = ("add", "rm", "how", "role", "questions", "off", "newtag", "model")

COACH_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["headline", "answer", "proposals"],
    "properties": {
        "headline": {"type": "string"},
        "answer": {"type": "string"},
        "proposals": {"type": "array", "maxItems": 6, "items": {
            "type": "object", "additionalProperties": False, "required": ["tag", "title", "evidence", "why", "ops"],
            "properties": {
                "tag": {"type": "string"}, "title": {"type": "string"}, "evidence": {"type": "string"}, "why": {"type": "string"},
                "ops": {"type": "array", "minItems": 1, "items": {
                    "type": "object", "additionalProperties": False, "required": ["op"],
                    "properties": {
                        "op": {"enum": list(OPS)}, "tag": {"type": "string"}, "word": {"type": "string"}, "text": {"type": "string"},
                        "role": {"enum": ROLES}, "n": {"type": "integer"}, "on": {"type": "boolean"}, "model": {"enum": list(COACH_MODELS)},
                        "what": {"type": "string"}, "words": {"type": "array", "items": {"type": "string"}},
                        "roles": {"type": "object", "additionalProperties": {"type": "integer"}}}}}}}}}}

COACH_SYSTEM = """You tune the route tags of Herdr's agent chat. Read the telemetry in the user message and answer with the JSON the schema asks for.

How routing works here:
- While the user types in the chat, a tag (#fix, #ux, ...) is suggested when one of its trigger words or phrases appears in the message (case-insensitive, whole words; a phrase matches only whole). A tag with questions on also fires on a line ending in "?", one scout per such line. A tag that is off is never suggested.
- What became of each suggestion is logged: accepted (kept), dismissed (removed by the user), ignored (still suggested when sent, not used), faded (its words were edited away), added (picked by hand from the # menu, nothing suggested it), removed (added by hand, then removed).
- A message sent with tags becomes a routed brief. The lead (the chat's own model, usually Opus) loads the route skill and sends subagents by role, as each tag asks: scout (Explore: finds the code), task (general-purpose: builds one part), sonic (strictly mechanical edits), reviewer (checks the diff; at most 1), security (reads for holes; at most 1). The tag's brief line ("how") tells the lead what to do with them.
- Agent Router pins each role to one model, the same for every tag. A tag can't pick its own model: it can change its role counts, or a role's model changes for every tag.
- A route is a hit when the skill loaded and every planned role went out on its model; partial or miss otherwise, with the reasons in its issues.
- Every brief already tells the lead to load the route skill first, label each dispatch with its role, send the scouts before searching itself, and end with a receipt. A tag's brief line doesn't need to repeat that; it says what this kind of work needs.
- Routes marked legacy were sent before briefs carried a route id and told the lead to load the skill: their skill and receipt issues say nothing about the tags today.

Good looks like: tags that come up when the user wants them and not otherwise (few dismissals), routine parts delegated to cheaper models without misses, brief lines the lead follows.

Rules:
- Ground every proposal in the numbers or messages given, and quote them in evidence (for example "dismissed 4 of 5 times"). With little data, say so and propose only what the data shows directly. Never invent usage.
- Prefer a precise phrase to a generic single word; don't add a word that would fire on everyday text.
- Don't turn a tag off, or remove one of its last two words, on fewer than 5 suggestions.
- Brief lines are short imperative sentences addressed to the lead.
- Operations: add / rm (tag, word); how (tag, text); role (tag, role, n; 0 removes the role); questions / off (tag, on); newtag (tag, what, words, roles, how); model (role, model; changes that role for every tag).
- Each proposal is one change the user can apply on its own. Its tag is the tag it changes (for model, the tag whose routes show the problem).
- Plain words, no markdown. headline: one sentence, at most 90 characters. title: at most 60 characters. evidence: at most 140. why: at most 320. answer: at most 120 words."""


def coach_tags():
    try:
        with open(TAGS_FILE) as f: raw = (json.load(f).get("tags") or {})
    except FileNotFoundError: raw = {}
    return {k: v for k, v in raw.items() if TAG_ID.match(k) and isinstance(v, dict)}


def coach_digest(days, focus):
    """What Claude reads: the tags as written, their numbers and words' outcomes, recent routes and messages."""
    data = modal_summary(days)
    db = connect()
    stats = {x["id"]: x for x in data["tags"]}
    tags = []
    for tid, t in coach_tags().items():
        s = stats.get(tid, {})
        tags.append({"tag": tid, "what": t.get("what", ""), "words": t.get("words", []),
                     "roles": {r: n for r, n in (t.get("roles") or {}).items() if n}, "how": t.get("how", ""),
                     "questions": t.get("questions") is True, "off": t.get("off") is True,
                     "routes": s.get("routes", 0), "hit": s.get("hit", 0), "partial": s.get("partial", 0), "miss": s.get("miss", 0),
                     "suggested": s.get("suggested", 0), "accepted": s.get("accepted", 0), "dismissed": s.get("dismissed", 0),
                     "added_by_hand": s.get("added", 0), "words_outcomes": data["wordStats"].get(tid, {})})
    routes = [{"id": r["id"], "legacy": r["id"].startswith("legacy-"), "sent": local_time(r["sentAt"]), "task": (r["task"] or "")[:600], "tags": r["tags"],
               "verdict": r["verdict"], "status": r["status"],
               "issues": r["issues"][:4], "subagents": [{"role": d["role"], "model": d["model"], "ok": d["ok"], "launch": d["launch"]} for d in r["dispatches"]]}
              for r in data["routes"][:25]]
    msgs = [{"at": local_time(s["at"]), "tag": s["tag"], "outcome": s["outcome"], "words": json.loads(s["words"] or "[]"), "text": (s["text"] or "")[:1500]}
            for s in db.execute("SELECT at, tag, outcome, words, text FROM suggestions WHERE at >= ? ORDER BY id DESC LIMIT 60", (since_iso(days),))]
    k = data["kpis"]
    return {"range": "the last %d days" % days if days else "all time", "times": "local",
            "totals": {x: k.get(x, 0) for x in ("routes", "judged", "hits", "partial", "miss", "skill", "briefed", "subagents")},
            "role_models": {r: v["model"] for r, v in read_roles()["roles"].items()},
            "tags": tags, "miss_reasons": [{"reason": i["label"], "routes": i["n"]} for i in data["issues"]],
            "recent_routes": routes, "recent_suggestions": msgs, "editing_tag": focus}


def coach_prompt(mode, tag, text, digest):
    ask = {
        "tune": "Review every tag and propose the changes most worth making, at most 5, the most useful first. If nothing is worth "
                "changing yet, return no proposals and say why in headline. Leave answer empty.",
        "change": "The user is editing #%s and asks: \"%s\". Propose one to three changes that do what they ask, or the closest this "
                  "system allows. If it can't be done, return no proposals and say why in answer. headline: what you propose." % (tag, text),
        "ask": "The user asks about their routes: \"%s\". Answer from the data in answer. Add proposals only if the answer points to a "
               "change (at most 2). headline: the answer in one sentence." % text,
    }[mode]
    return "%s\n\nTelemetry (JSON):\n%s" % (ask, json.dumps(digest, ensure_ascii=False, separators=(",", ":")))


def coach_profile():
    """The active cvp profile, as a new terminal's claude would use it; None without cvm (plain claude, its own login)."""
    try:
        with open(os.path.join(CVM_DIR, "active-profile")) as f: name = f.read().strip()
    except OSError:
        return None
    return name if re.match(r"^[A-Za-z0-9._-]+$", name) and os.path.exists(os.path.join(CVM_DIR, "profiles", name + ".env")) else None


def coach_run(prompt, profile):
    """`claude -p` on the profile: (answer dict, model id). Sonnet first; the next model only when the profile refuses one."""
    exe = os.path.join(CVM_DIR, "bin", "claude")
    if not os.path.exists(exe): exe = shutil.which("claude") or "claude"
    # A clean environment: only the profile's variables (cvm's wrapper adds them), no Claude Code session variables, and
    # no terminal id (the launch hook labels terminals by it). The profile is named, so a stray CVM_PROFILE can't win.
    env = {k: v for k, v in os.environ.items()
           if not (k.startswith("ANTHROPIC_") or k.startswith("CLAUDE_CODE_") or k in ("CLAUDECODE", "HC_TERMINAL_ID", "CVM_PROFILE"))}
    if profile: env["CVM_PROFILE"] = profile
    cwd = os.path.join(tempfile.gettempdir(), "herdr-route-coach")
    os.makedirs(cwd, exist_ok=True)
    end, refused = time.time() + COACH_TIMEOUT, []
    for model in COACH_TRY:
        cmd = [exe, "-p", "--model", model, "--output-format", "json", "--json-schema", json.dumps(COACH_SCHEMA),
               "--tools", "", "--strict-mcp-config", "--setting-sources", "project", "--disable-slash-commands",
               "--no-session-persistence", "--system-prompt", COACH_SYSTEM]
        try:
            p = subprocess.run(cmd, input=prompt, capture_output=True, text=True, env=env, cwd=cwd, timeout=max(5, end - time.time()))
        except subprocess.TimeoutExpired:
            raise RuntimeError("Claude took longer than %d s" % COACH_TIMEOUT)
        try:
            o = json.loads(p.stdout)
        except Exception:
            text = (p.stderr or p.stdout or "").strip()
            raise RuntimeError(text.splitlines()[-1][:300] if text else "claude -p failed")
        if o.get("is_error") or o.get("subtype") != "success":
            err = str(o.get("result") or o.get("api_error_status") or o.get("subtype") or "Claude failed")
            if not REFUSED.search(err): raise RuntimeError(err[:300])
            refused.append(model)
            continue
        out = o.get("structured_output")
        if not isinstance(out, dict):
            out = json.loads(re.sub(r"^```(?:json)?|```$", "", (o.get("result") or "").strip()).strip())
        return out, next(iter(o.get("modelUsage") or {}), model)
    raise RuntimeError("The %s profile refused %s" % (profile or "claude", ", ".join(refused)))


def coach_word(w):
    w = " ".join(str(w or "").lower().split())
    return w if 0 < len(w) <= 40 and not w.startswith("#") else None


def coach_ops(ops, tags, made):
    """The operations that make sense for route-tags.json as it is now; anything else is dropped."""
    out = []
    for o in ops or []:
        if not isinstance(o, dict): continue
        op, tag = o.get("op"), str(o.get("tag") or "").strip().lower().lstrip("#")
        if op == "model":
            if o.get("role") in ROLES and o.get("model") in COACH_MODELS: out.append({"op": op, "role": o["role"], "model": o["model"]})
        elif op == "newtag":
            if TAG_ID.match(tag) and tag not in tags and tag not in made:
                words = [w for w in dict.fromkeys(coach_word(w) for w in (o.get("words") or [])) if w][:12]
                roles = {r: max(0, min(1 if r in ONCE else 4, int(n))) for r, n in (o.get("roles") or {}).items() if r in ROLES and isinstance(n, int) and n > 0}
                out.append({"op": op, "tag": tag, "what": " ".join(str(o.get("what") or "").split())[:80], "words": words, "roles": roles,
                            "how": " ".join(str(o.get("how") or "").split())[:600]})
                made.add(tag)
        elif tag in tags or tag in made:
            have = (tags.get(tag) or {}).get("words") or []
            if op in ("add", "rm"):
                w = coach_word(o.get("word"))
                if w and (w not in have if op == "add" else w in have): out.append({"op": op, "tag": tag, "word": w})
            elif op == "how":
                text = " ".join(str(o.get("text") or "").split())[:600]
                if text: out.append({"op": op, "tag": tag, "text": text})
            elif op == "role":
                if o.get("role") in ROLES and isinstance(o.get("n"), int):
                    out.append({"op": op, "tag": tag, "role": o["role"], "n": max(0, min(1 if o["role"] in ONCE else 4, o["n"]))})
            elif op in ("questions", "off"):
                if isinstance(o.get("on"), bool): out.append({"op": op, "tag": tag, "on": o["on"]})
    return out


def coach_clean(out, tags):
    made, props = set(), []
    for p in (out.get("proposals") or [])[:6]:
        if not isinstance(p, dict): continue
        ops = coach_ops(p.get("ops"), tags, made)
        if not ops: continue
        tag = str(p.get("tag") or "").strip().lower().lstrip("#")
        if tag not in tags and tag not in made: tag = next((o["tag"] for o in ops if o.get("tag")), "")
        props.append({"id": sha(json.dumps(ops, sort_keys=True))[:10], "tag": tag, "title": str(p.get("title") or "")[:90],
                      "evidence": str(p.get("evidence") or "")[:200], "why": str(p.get("why") or "")[:500], "ops": ops})
    return {"headline": str(out.get("headline") or "")[:160], "answer": str(out.get("answer") or "")[:1400], "proposals": props}


def coach_basis(db):
    """What a coach answer was drawn from: when it changes, the answer is marked as older than the data."""
    n = db.execute("SELECT COUNT(*) FROM routes WHERE status IN ('done','failed','stalled','lost')").fetchone()[0]
    s = db.execute("SELECT COUNT(*) FROM suggestions").fetchone()[0]
    try:
        with open(TAGS_FILE, "rb") as f: t = hashlib.sha1(f.read()).hexdigest()[:8]
    except OSError:
        t = ""
    return "%d:%d:%s" % (n, s, t)


def coach_view(db, row):
    if not row: return None
    state, error = row["state"], row["error"]
    if state == "running" and (time.time() - (epoch(row["at"]) or 0)) > COACH_TIMEOUT + 60: state, error = "failed", "Stopped without an answer"
    res = json.loads(row["result"] or "{}")
    return {"id": row["id"], "at": row["at"], "mode": row["mode"], "tag": row["tag"], "text": row["text"], "state": state, "error": error,
            "model": model_short(row["model"]) if row["model"] else None, "seconds": round((row["ms"] or 0) / 1000),
            "profile": row["profile"], "stale": state == "done" and row["basis"] != coach_basis(db),
            "headline": res.get("headline", ""), "answer": res.get("answer", ""), "proposals": res.get("proposals", [])}


def coach_last(db, mode):
    return coach_view(db, db.execute("SELECT * FROM coach WHERE mode = ? ORDER BY id DESC LIMIT 1", (mode,)).fetchone())


def cmd_coach(args):
    req = json.loads(args[0] if args else sys.stdin.read())
    mode, text = req.get("mode"), " ".join(str(req.get("text") or "").split())[:600]
    tag = str(req.get("tag") or "").strip().lower().lstrip("#") or None
    days = float(req.get("days", 30) or 0)
    if mode not in COACH_MODES: raise SystemExit("coach: mode is tune, change or ask")
    if mode != "tune" and not text: raise SystemExit("coach: say what to ask")
    db = connect()
    profile = coach_profile()
    rid = db.execute("INSERT INTO coach(at, mode, days, tag, text, state, profile) VALUES (?,?,?,?,?,'running',?)",
                     (now(), mode, days, tag, text, profile)).lastrowid
    db.commit()
    t0 = time.time()
    try:
        prompt = coach_prompt(mode, tag, text, coach_digest(days, tag))
        out, model = coach_run(prompt, profile)
        result = coach_clean(out, coach_tags())
        db.execute("UPDATE coach SET state='done', basis=?, model=?, ms=?, result=? WHERE id=?",
                   (coach_basis(db), model, int((time.time() - t0) * 1000), json.dumps(result), rid))
    except Exception as e:
        db.execute("UPDATE coach SET state='failed', ms=?, error=? WHERE id=?", (int((time.time() - t0) * 1000), str(e)[:400], rid))
    db.commit()
    print(json.dumps(coach_view(db, db.execute("SELECT * FROM coach WHERE id = ?", (rid,)).fetchone())))


def main():
    if len(sys.argv) < 2: raise SystemExit(__doc__ or "usage: route_telemetry.py send|collect|report|show|backfill")
    cmd, args = sys.argv[1], sys.argv[2:]
    {"send": cmd_send, "collect": cmd_collect, "report": cmd_report, "show": cmd_show, "backfill": cmd_backfill,
     "suggest": cmd_suggest, "suggestions": cmd_suggestions, "summary": cmd_summary, "status": cmd_status,
     "roles": cmd_roles, "set-roles": cmd_set_roles, "coach": cmd_coach}.get(
        cmd, lambda a: (_ for _ in ()).throw(SystemExit("unknown command %s" % cmd)))(args)


if __name__ == "__main__":
    main()
