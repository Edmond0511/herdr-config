def pi_call(name, inp):
    inp = inp if isinstance(inp, dict) else {}
    if name == "bash": return {"k": "shell", "d": short(inp.get("command"), 400)}
    if name == "read":
        p = str(inp.get("path", ""))
        if re.search(r"\.(png|jpe?g|gif|webp)$", p, re.I): return {"k": "image", "d": leaf(p), "p": p}
        return {"k": "read", "d": leaf(p)}
    if name in ("edit", "write"): return {"k": "edit", "d": leaf(inp.get("path")), "n": 1}
    if name in ("grep", "find", "ls"): return {"k": "search", "d": short(inp.get("pattern") or inp.get("path"), 200)}
    return {"k": "other", "d": name}

def find_pi():
    """Pi keeps a folder of sessions per working folder: the terminal's folders first, then (a session resumed from
    another folder's) any folder, which the screen must confirm.
    """
    sessions = os.path.join(HOME, ".pi", "agent", "sessions")
    own = []
    for cwd in candidate_cwds():
        own += glob.glob(os.path.join(sessions, "--" + re.sub(r"[\\/:]", "-", cwd.lstrip("\\/")) + "--", "*.jsonl"))
    files = written_since_start(own)
    confirm = not files
    if confirm: files = written_since_start(glob.glob(os.path.join(sessions, "*", "*.jsonl")))
    if not files: return None
    if A.known and files[0] == A.known: return A.known
    return pick_session(files, log_texts(pi_message), confirm)

def pi_message(line):
    """A Pi log line's message text from the person or Pi, or None."""
    if '"type":"message"' not in line: return None
    m = (loads(line) or {}).get("message") or {}
    return content_text(m.get("content")) if m.get("role") in ("user", "assistant") else None

def pi_runs_with(lines):
    """The model, thinking level and context (input + cache) of Pi's newest reply; a later level change wins."""
    meta = state["meta"]
    for line in reversed(lines):
        if "effort" not in meta and '"thinkingLevel"' in line:
            o = loads(line) or {}
            level = o.get("thinkingLevel") or (o.get("message") or {}).get("thinkingLevel")
            if level: meta["effort"] = level
        if "model" not in meta and '"role":"assistant"' in line and '"usage"' in line:
            m = (loads(line) or {}).get("message") or {}
            u = m.get("usage") or {}
            if m.get("model"):
                meta["model"] = m.get("model")
                pi_model_facts(meta, str(m.get("provider") or ""), meta["model"])
            meta["context"] = sum(int(u.get(k) or 0) for k in ("input", "cacheRead", "cacheWrite"))
        if "model" in meta and "effort" in meta: break

def pi_model_facts(meta, provider, model):
    """The model's name and context window as Pi knows them: its name from ~/.pi/agent/models.json (a provider's
    modelOverrides or models), its window from models-store.json (the models Pi found); both as the chat's model list."""
    base = os.path.join(HOME, ".pi", "agent")
    def load(name):
        try:
            with open(os.path.join(base, name), encoding="utf-8") as f: return json.load(f)
        except (OSError, ValueError): return {}
    def find(providers):
        p = (providers or {}).get(provider) or {}
        listed = {m.get("id"): m for m in p.get("models") or [] if isinstance(m, dict)}
        return (p.get("modelOverrides") or {}).get(model) or listed.get(model) or {}
    own, found = find(load("models.json").get("providers")), find(load("models-store.json"))
    window = own.get("contextWindow") or found.get("contextWindow")
    if window: meta["window"] = int(window)
    meta["models"] = [{"id": model, "name": own.get("name") or found.get("name") or model}]

def pi_header(path):
    """A Pi log's first line (its session header, with the folder it runs in), or None."""
    try:
        with open(path, encoding="utf-8") as f: return loads(f.readline())
    except OSError: return None

def parse_pi(path):
    since = A.created - 10000 if A.created else 0
    lines = read_tail(path)
    pi_runs_with(lines)
    if state["fresh"]:
        head = loads(lines[0]) if lines and not state["clipped"] else pi_header(path)
        if isinstance(head, dict) and head.get("type") == "session" and head.get("cwd"): state["meta"]["cwd"] = head["cwd"]
    for line in lines:
        if '"type":"message"' not in line: continue
        o = loads(line)
        if not isinstance(o, dict): continue
        stamp = iso_ms(str(o.get("timestamp", "")))
        if since and stamp is not None and stamp < since: continue
        m = o.get("message") or {}
        role = m.get("role")
        content = m.get("content") or []
        if role == "user":
            said = re.sub(r'(?s)<skill name="([^"]+)"[^>]*>.*?</skill>\s*', r"/skill:\1 ", content_text(content))
            add_message("user", "", *placed_images(said))
            add_tick(iso_time(o.get("timestamp")), prompt=True)
        elif role == "assistant":
            if isinstance(m.get("timestamp"), (int, float)): add_tick(m["timestamp"] / 1000)
            add_tick(iso_time(o.get("timestamp")), mid=str(o.get("id") or m.get("responseId") or stamp), out=(m.get("usage") or {}).get("output"))
            for c in content if isinstance(content, list) else []:
                if not isinstance(c, dict): continue
                if c.get("type") == "text": add_message("assistant", "final", c.get("text"))
                elif c.get("type") == "thinking": add_reasoning(c.get("thinking"))
                elif c.get("type") == "toolCall": add_call(pi_call(str(c.get("name", "")), c.get("arguments")), str(c.get("id", "")))
        elif role == "toolResult":
            add_tick(iso_time(o.get("timestamp")))
            set_output(str(m.get("toolCallId", "")), "\n".join(str(c.get("text", "")) for c in content if isinstance(c, dict) and c.get("type") == "text"))

READERS["pi"] = (find_pi, parse_pi)
