EDIT_SIDE = 4000   # characters of one side of an edit the chat draws (a longer side is cut, as a tool's output is)
EDIT_HUNKS = 8     # hunks of a MultiEdit the chat draws

def edit_side(s):
    s = str(s or "").replace("\r", "")
    return s if len(s) <= EDIT_SIDE else s[:EDIT_SIDE] + "\n" + ELLIPSIS

def claude_edit(name, inp):
    """An Edit, MultiEdit or Write as the chat's card: the file, and the text it replaces with what (a Write: the new
    file). The chat draws the diff; the output stays for the tool's result, which for an edit is mostly "updated"."""
    fp = str(inp.get("file_path") or inp.get("notebook_path") or "")
    c = {"k": "edit", "d": leaf(fp), "n": 1}
    if fp: c["p"] = fp
    if name == "Write":
        c["new"] = edit_side(inp.get("content"))
    elif name == "MultiEdit":
        edits = [e for e in (inp.get("edits") or []) if isinstance(e, dict)]
        c["diff"] = [{"a": edit_side(e.get("old_string")), "b": edit_side(e.get("new_string"))} for e in edits[:EDIT_HUNKS]]
        if len(edits) > EDIT_HUNKS: c["more"] = len(edits) - EDIT_HUNKS
    else:
        c["diff"] = [{"a": edit_side(inp.get("old_string")), "b": edit_side(inp.get("new_string"))}]
    return c

def claude_call(name, inp):
    inp = inp if isinstance(inp, dict) else {}
    if name in ("Bash", "PowerShell"): return {"k": "shell", "d": short(inp.get("command"), 400)}
    if name == "Read":
        fp = str(inp.get("file_path", ""))
        if re.search(r"\.(png|jpe?g|gif|webp)$", fp, re.I): return {"k": "image", "d": leaf(fp), "p": fp}
        return {"k": "read", "d": leaf(fp)}
    if name in ("Edit", "MultiEdit", "Write"): return claude_edit(name, inp)
    if name == "NotebookEdit": return {"k": "edit", "d": leaf(inp.get("notebook_path")), "n": 1}
    if name in ("Grep", "Glob"): return {"k": "search", "d": short(inp.get("pattern"), 200)}
    if name == "WebFetch": return {"k": "web", "d": short(inp.get("url"), 200)}
    if name == "WebSearch": return {"k": "web", "d": short(inp.get("query"), 200)}
    if name in ("Agent", "Task"): return {"k": "agent", "d": short(inp.get("description"), 200), "t": short(inp.get("subagent_type") or "", 80)}
    if name == "TodoWrite":
        todos = [t for t in (inp.get("todos") or []) if isinstance(t, dict)]
        return {"k": "todo", "d": "", "todos": [{"t": short(t.get("content"), 160), "s": str(t.get("status", "")), "a": short(t.get("activeForm"), 160)} for t in todos[:40]]}
    if name == "TaskCreate": return {"k": "todo", "d": "", "task": {"t": short(inp.get("subject"), 160), "a": short(inp.get("activeForm"), 160)}}
    if name == "TaskUpdate": return {"k": "todo", "d": "", "update": {"id": str(inp.get("taskId", "")), "s": str(inp.get("status", "")), "t": short(inp.get("subject"), 160) if inp.get("subject") else ""}}
    if name == "Skill": return {"k": "other", "d": "Skill \u00b7 " + str(inp.get("skill", ""))}
    if name.startswith("mcp__"): return {"k": "other", "d": name[5:].replace("__", " \u00b7 ")}
    return {"k": "other", "d": name}

def claude_user_text(t):
    t = re.sub(r'<pasted_content id="[^"]*">\r?\n?|\r?\n?</pasted_content id="[^"]*">', "", t)
    t = re.sub(r"(?s)<system-reminder>.*?</system-reminder>", "", t)
    t = re.sub(r"(?s)^\s*\[Conversation context carried over from an earlier agent.*?\[End of prior conversation context\. Respond to the user's message below\.\]\s*", "", t)
    m = re.search(r"(?s)The user sent a new message while you were working:\s*\r?\n(.*?)(\r?\n\s*\r?\nThis is how Claude Code surfaces|$)", t)
    if m: return m.group(1)
    m = re.search(r"<command-name>([^<]*)</command-name>", t)
    if m:
        # The chat's own switches (model, effort, fast, context) are plumbing, not conversation.
        if m.group(1).strip() in ("/model", "/effort", "/fast", "/context"): return ""
        a = re.search(r"(?s)<command-args>(.*?)</command-args>", t)
        return (m.group(1).strip() + " " + (a.group(1).strip() if a else "")).strip()
    m = re.search(r"(?s)<bash-input>(.*?)</bash-input>", t)
    if m: return "! " + m.group(1).strip()
    if re.match(r"^\s*<(local-command-stdout|local-command-caveat|bash-stdout|bash-stderr|task-notification)", t): return ""
    if re.match(r"^\s*\[Image: original", t): return ""
    return t

def claude_add_dir(dirs, d, base=None):
    """Adds a folder to `dirs` once, made absolute (a relative one against `base`, the process's folder)."""
    if not d: return
    d = os.path.expanduser(d)
    if not os.path.isabs(d) and base: d = os.path.join(base, d)
    d = os.path.abspath(d)
    if d not in dirs: dirs.append(d)

def claude_dirs():
    """The usual config folders for Claude Code's sessions: the reader's own CLAUDE_CONFIG_DIR, then ~/.claude."""
    dirs = []
    claude_add_dir(dirs, os.environ.get("CLAUDE_CONFIG_DIR"))
    claude_add_dir(dirs, os.path.join(HOME, ".claude"))
    return dirs

def claude_process_dirs():
    """The CLAUDE_CONFIG_DIR each process in the terminal was started with (a second account or profile): /proc on Linux,
    `ps eww` on macOS; Windows keeps to the usual folders."""
    dirs = []
    for pid in terminal_pids():
        try:
            if os.path.isdir("/proc"):
                with open("/proc/%d/environ" % pid, "rb") as f: env = f.read().split(b"\0")
                for e in env:
                    if e.startswith(b"CLAUDE_CONFIG_DIR="):
                        try: cwd = os.readlink("/proc/%d/cwd" % pid)
                        except OSError: cwd = None
                        claude_add_dir(dirs, e[len(b"CLAUDE_CONFIG_DIR="):].decode("utf-8", "replace"), cwd)
            elif os.name != "nt":
                import subprocess
                line = subprocess.run(["ps", "eww", "-o", "command=", "-p", str(pid)], capture_output=True, text=True).stdout
                for m in re.finditer(r"(?:^|\s)CLAUDE_CONFIG_DIR=(\S+)", line): claude_add_dir(dirs, m.group(1))
        except Exception: pass
    return dirs

def claude_record(sessions, parents):
    """This terminal's Claude session record in a sessions folder: the hinted one, else one whose process is the terminal's or
    under it (`parents`: pid -> parent pid, read once a scan needs it)."""
    if not os.path.isdir(sessions): return None
    if A.hint:
        try:
            with open(os.path.join(sessions, A.hint + ".json")) as f: info = json.load(f)
        except (OSError, ValueError): info = None
        if info and (not A.pid or belongs(int(info.get("pid") or 0))): return info
    if not A.pid: return None
    if not parents: parents.update(parent_map())
    for fp in glob.glob(os.path.join(sessions, "*.json")):
        try:
            with open(fp) as f: s = json.load(f)
        except (OSError, ValueError): continue
        p = int(s.get("pid") or 0)
        hit = p == A.pid
        for _ in range(8):
            if hit or not p: break
            p = parents.get(p, 0)
            hit = p == A.pid
        if hit: return s
    return None

def find_claude():
    """This terminal's Claude Code log, under the config folder its session record is in: ~/.claude or a CLAUDE_CONFIG_DIR.
    The usual folders come first, then the folders the terminal's processes were started with."""
    info = home = None
    parents = {}
    tried = claude_dirs()
    for d in tried:
        info = claude_record(os.path.join(d, "sessions"), parents)
        if info: home = d; break
    if not info and A.pid:
        for d in claude_process_dirs():
            if d in tried: continue
            info = claude_record(os.path.join(d, "sessions"), parents)
            if info: home = d; break
    if not info: return None
    state["hint"] = str(info.get("pid", ""))
    projects = os.path.join(home, "projects")
    sid = str(info.get("sessionId", ""))
    guess = os.path.join(projects, re.sub(r"[^A-Za-z0-9]", "-", str(info.get("cwd", ""))), sid + ".jsonl")
    if os.path.isfile(guess): return guess
    for fp in glob.glob(os.path.join(projects, "*", sid + ".jsonl")): return fp
    state["waiting"] = "Claude Code hasn't written this conversation yet. Send a message to start it."
    return None

CLAUDE_KEPT = 50

def claude_records(lines):
    """The log's tree nodes in file order: {u: uuid, p: parent, o: the entry if user/assistant, v: shows text}."""
    recs = []
    for line in lines:
        if len(line) < 20 or not line.startswith('{"parentUuid":') or '"isSidechain":true' in line[:300]: continue
        if re.search(r'"type":"(user|assistant)"', line):
            o = loads(line)
            if isinstance(o, dict) and o.get("type") in ("user", "assistant") and o.get("uuid"):
                content = (o.get("message") or {}).get("content")
                shows = isinstance(content, str) or any(isinstance(c, dict) and c.get("type") == "text" for c in content or [])
                recs.append({"u": o["uuid"], "p": o.get("parentUuid") or o.get("logicalParentUuid"), "o": o, "v": shows and not o.get("isMeta")})
                continue
        if '"compact_boundary"' in line:
            o = loads(line)
            if isinstance(o, dict) and o.get("subtype") == "compact_boundary" and o.get("uuid"):
                recs.append({"u": o["uuid"], "p": o.get("parentUuid") or o.get("logicalParentUuid"), "v": False,
                             "o": {"type": "compact", "uuid": o["uuid"], "timestamp": o.get("timestamp"), "meta": o.get("compactMetadata") or {}}})
                continue
        if '"queued_command"' in line and '"type":"attachment"' in line:
            o = loads(line)
            a = (o or {}).get("attachment") or {}
            if a.get("type") == "queued_command" and a.get("commandMode", "prompt") == "prompt" and (a.get("origin") or {}).get("kind", "human") == "human" and o.get("uuid"):
                said = {"type": "user", "uuid": o["uuid"], "message": {"role": "user", "content": str(a.get("prompt") or "")}}
                recs.append({"u": o["uuid"], "p": o.get("parentUuid") or o.get("logicalParentUuid"), "o": said, "v": bool(str(a.get("prompt") or "").strip())})
                continue
        ids = re.findall(r'"uuid":"([0-9a-f-]{36})"', line)
        if not ids: continue
        parent = re.match(r'\{"parentUuid":(?:null|"([^"]+)")', line).group(1)
        logical = re.search(r'"logicalParentUuid":"([^"]+)"', line)
        recs.append({"u": ids[-1], "p": parent or (logical.group(1) if logical else None), "o": None, "v": False})
    return recs

def claude_branch(recs, known):
    """The live branch through these nodes to the newest one, and the known tail it continues (or None)."""
    by = {r["u"]: r for r in recs}
    if not any(r["o"] is not None for r in recs): return [], known
    path, seen, x = [], set(), recs[-1]
    while x and x["u"] not in seen:
        seen.add(x["u"]); path.append(x); x = by.get(x["p"])
    path.reverse()
    if state["fresh"]: return path, []
    ids = [k[0] for k in known]
    joint = path[0]["p"]
    if joint not in ids: return path, None
    at = ids.index(joint)
    if any(flag == "v" for _, flag in known[at + 1:]): return path, None
    return path, known[:at + 1]

def claude_queued(lines):
    """The prompts the person has queued in Claude Code and not yet delivered, oldest first (its queue-operation lines:
    an enqueue is pending until a remove or dequeue; task notifications are the harness's, not the person's)."""
    pending = []
    for line in lines:
        if '"queue-operation"' not in line: continue
        o = loads(line) or {}
        text = o.get("content")
        if o.get("operation") == "enqueue":
            if isinstance(text, str) and text.strip() and not text.lstrip().startswith("<task-notification>"): pending.append(text)
        elif o.get("operation") == "remove" and isinstance(text, str):
            if text in pending: pending.remove(text)
        elif o.get("operation") == "dequeue" and pending:
            pending.pop(0)
    return pending

PASTED_SOURCE = re.compile(r"\[Image: source: ([^\]\n]+\.(?:png|jpe?g|gif|webp))\]", re.I)

def claude_pasted_images(o):
    """An image pasted in the terminal is sent inline; Claude Code notes its file in a meta record right after.
    Those files go on the person's message so the chat can show them."""
    content = (o.get("message") or {}).get("content")
    text = content if isinstance(content, str) else "\n".join(str(c.get("text") or "") for c in content or [] if isinstance(c, dict))
    paths = PASTED_SOURCE.findall(text)
    if not paths: return False
    for e in reversed(entries):
        if e["kind"] == "tick": continue
        if e["kind"] == "message" and e["role"] == "user":
            e["images"] = list(e.get("images") or []) + [p for p in paths if p not in (e.get("images") or [])]
        break
    return True

def parse_claude(path):
    lines = read_tail(path)
    emit("Q|" + esc(json.dumps(claude_queued(lines))))
    claude_runs_with(lines)
    known = [k.rsplit(".", 1) for k in A.leaf.split(",") if "." in k]
    recs = claude_records(lines)
    branch, base = claude_branch(recs, known)
    if base is None:
        A.offset = 0
        return parse_claude(path)
    if not branch:
        state["chain"] = A.leaf
        return
    on = {id(r) for r in branch}
    mids = {(r["o"].get("message") or {}).get("id") for r in branch if r["o"] and r["o"].get("type") == "assistant"}
    mids.discard(None)
    for r in recs:
        o = r["o"]
        if o is None: continue
        if id(r) in on or (o.get("type") == "assistant" and (o.get("message") or {}).get("id") in mids): claude_entry(o)
        elif o.get("type") == "user":
            for c in (o.get("message") or {}).get("content") or []:
                if isinstance(c, dict) and c.get("type") == "tool_result": set_output(str(c.get("tool_use_id", "")), content_text(c.get("content")))
    tail = base + [[r["u"], "v" if r["v"] else "t"] for r in branch]
    state["chain"] = ",".join("%s.%s" % (u, f) for u, f in tail[-CLAUDE_KEPT:])

def claude_runs_with(lines):
    """What the session runs with, from the newest lines that say it: model, effort and context used (an assistant reply's
    usage: what its request read), the permission mode, and fast mode."""
    meta = state["meta"]
    seen_reply = False   # the newest reply in this batch sets the model: /model can change it mid-session
    seen_fast = False    # a /fast newer than the last reply wins over that reply's speed
    seen_set = False     # so does a /model: its "Set model to X" names the model before any reply does
    for line in reversed(lines):
        if not seen_reply and not seen_set and "local-command-stdout>Set model to " in line:
            s = re.search(r"Set model to `([^`]+)`", line)
            if s: meta["model_named"], seen_set = s.group(1), True
        if not seen_fast and "local-command-stdout>Fast mode " in line:
            f = re.search(r"Fast mode (ON|OFF)", line)
            if f: meta["fast"], seen_fast = f.group(1) == "ON", True
        if '"type":"assistant"' in line and '"usage"' in line:
            o = loads(line) or {}
            m, u = o.get("message") or {}, (o.get("message") or {}).get("usage") or {}
            if o.get("isSidechain") or str(m.get("model", "")).startswith("<"): continue
            if not seen_reply:
                meta["model"] = m.get("model")
                if not seen_set: meta.pop("model_named", None)
                meta["context"] = sum(int(u.get(k) or 0) for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))
                if not seen_fast and u.get("speed"): meta["fast"], seen_fast = u.get("speed") == "fast", True
                seen_reply = True
            # The newest reply sets the model, but some replies leave effort out; keep looking back for it.
            if "effort" not in meta and o.get("effort"): meta["effort"] = o.get("effort")
        if "mode" not in meta and '"permission-mode"' in line:
            meta["mode"] = (loads(line) or {}).get("permissionMode")
        if seen_reply and "mode" in meta and "effort" in meta: break

def claude_entry(o):
        if o.get("type") == "compact":
            # Claude Code summarised the conversation to free context: a divider in the chat, with its numbers.
            md = o.get("meta") or {}
            e = {"kind": "compact", "id": o["uuid"], "trigger": str(md.get("trigger") or ""), "at": iso_time(o.get("timestamp"))}
            for k, src in (("pre", "preTokens"), ("post", "postTokens"), ("ms", "durationMs")):
                if isinstance(md.get(src), (int, float)): e[k] = int(md[src])
            entries.append(e)
            return
        if o.get("isCompactSummary") and not o.get("isSidechain"):
            # The summary the agent continues from: it goes with its divider (opened by a click), not as a message.
            content = (o.get("message") or {}).get("content")
            text = content if isinstance(content, str) else "\n".join(str(c.get("text") or "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")
            text = re.sub(r"(?s)<system-reminder>.*?</system-reminder>\s*", "", text)
            text = re.sub(r"^This session is being continued from a previous conversation[^\n]*\n+", "", text.strip())
            text = re.sub(r"^Summary:\s*\n", "", text.strip())
            if o.get("parentUuid"): entries.append({"kind": "compact", "id": o["parentUuid"], "summary": clip(text)})
            return
        if o.get("isMeta") and o["type"] == "user" and not o.get("isSidechain") and claude_pasted_images(o): return
        if o.get("isSidechain") or o.get("isMeta") or o.get("isCompactSummary"): return
        content = (o.get("message") or {}).get("content")
        at = iso_time(o.get("timestamp"))
        if o["type"] == "user":
            if isinstance(content, str):
                said = claude_user_text(content)
                if said.strip(): add_message("user", "", *placed_images(said)); add_tick(at, prompt=True)
                return
            texts = []
            for c in content or []:
                if not isinstance(c, dict): continue
                if c.get("type") == "tool_result": set_output(str(c.get("tool_use_id", "")), content_text(c.get("content")))
                elif c.get("type") == "text":
                    t = claude_user_text(str(c.get("text", "")))
                    if t.strip(): texts.append(t)
            add_message("user", "", *placed_images("\n".join(texts)))
            add_tick(at, prompt=bool(texts))
            return
        m = o.get("message") or {}
        if o.get("isApiErrorMessage"):
            # Claude Code gave up on a request: its stand-in reply is the error, drawn as one (phase error:<kind>:<status>).
            kind = re.sub(r"[^\w-]", "", str(o.get("error") or "unknown"))
            status = o.get("apiErrorStatus")
            text = "\n".join(str(c.get("text") or "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")
            add_message("assistant", "error:%s:%s" % (kind, status if isinstance(status, int) else ""), text or "API error")
            return
        add_tick(at, mid=m.get("id"), out=(m.get("usage") or {}).get("output_tokens"))
        for c in content or []:
            if not isinstance(c, dict): continue
            if c.get("type") == "text": add_message("assistant", "final", c.get("text"))
            elif c.get("type") == "thinking": add_reasoning(c.get("thinking"))
            elif c.get("type") == "tool_use": add_call(claude_call(str(c.get("name", "")), c.get("input")), str(c.get("id", "")))

READERS["claude-code"] = (find_claude, parse_claude)

def claude_listed_skills(path):
    """The skills Claude Code told its model about, built-in and plugin ones too; a name's newest description wins."""
    found = {}
    for line in log_lines(path, b'"skill_listing"'):
        a = (loads(line) or {}).get("attachment") or {}
        if a.get("type") != "skill_listing": continue
        descs = dict(re.findall(r"(?m)^- ([^:\n]+(?::[^:\s]+)?): (.*)$", str(a.get("content", ""))))
        for name in a.get("names") or []: found[name] = (name, descs.get(name, ""), "")
    return list(found.values())

SKILL_LOGS["claude-code"] = claude_listed_skills
