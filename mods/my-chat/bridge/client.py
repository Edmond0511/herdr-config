#!/usr/bin/env python3
"""One request to a chat's bridge: client.py <socket> '<json>' prints the bridge's JSON reply."""
import json, socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.settimeout(45)
try:
    s.connect(sys.argv[1])
    f = s.makefile("rw")
    f.write(sys.argv[2] + "\n"); f.flush()
    print(f.readline().strip() or json.dumps({"error": "no reply"}))
except OSError as e:
    print(json.dumps({"error": "bridge unreachable: %s" % e}))
