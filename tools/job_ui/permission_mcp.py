#!/usr/bin/env python3
"""Permission prompts for a headless Claude Code run, answered in the job UI.

Claude Code starts this as a stdio MCP server for one apply job and calls its
`approve` tool (--permission-prompt-tool mcp__jobui__approve) whenever a tool
call is neither allowed nor denied by the job's rules. Each call is forwarded
to the job UI server, which shows it on the Apply panel and answers once the
user clicks Allow or Deny, or denies by itself after a timeout.

Environment (set by claude_bridge.py on the claude process, inherited here):
  JOBUI_URL     http://127.0.0.1:<port> of the job UI server
  JOBUI_JOB     the job id
  JOBUI_TOKEN   per-job secret, so only this helper can file requests

Stdlib only. Anything that goes wrong answers "deny".
"""

import json
import os
import sys
import threading
import urllib.error
import urllib.request

TOOL = {
    "name": "approve",
    "description": "Ask the user in the job UI whether Claude may use a tool.",
    "inputSchema": {
        "type": "object",
        "properties": {
            "tool_name": {"type": "string"},
            "input": {"type": "object"},
            "tool_use_id": {"type": "string"},
        },
        "required": ["tool_name", "input"],
    },
}

_out_lock = threading.Lock()


def send(msg):
    with _out_lock:
        sys.stdout.write(json.dumps(msg) + "\n")
        sys.stdout.flush()


def ask(args):
    """Forward one request to the UI server; returns the permission decision."""
    deny = {"behavior": "deny", "message": "The permission request could not reach the job UI, so it was denied."}
    try:
        url = f"{os.environ['JOBUI_URL']}/api/claude/jobs/{os.environ['JOBUI_JOB']}/permission-request"
        body = json.dumps({
            "tool_name": str(args.get("tool_name", "")),
            "input": args.get("input") if isinstance(args.get("input"), dict) else {},
            "tool_use_id": str(args.get("tool_use_id", "")),
        }).encode("utf-8")
        req = urllib.request.Request(url, data=body, method="POST", headers={
            "Content-Type": "application/json", "X-Job-Token": os.environ["JOBUI_TOKEN"],
        })
        # The server holds the request until the user answers or its own timeout denies.
        with urllib.request.urlopen(req, timeout=900) as res:
            decision = json.loads(res.read())
    except (KeyError, OSError, ValueError, urllib.error.URLError):
        return deny
    if decision.get("behavior") == "allow":
        return {"behavior": "allow", "updatedInput": args.get("input") or {}}
    return {"behavior": "deny", "message": str(decision.get("message") or "Denied by the user in the job UI.")}


def handle(msg):
    mid, method = msg.get("id"), msg.get("method")
    if mid is None:
        return  # notification
    if method == "initialize":
        version = (msg.get("params") or {}).get("protocolVersion") or "2025-06-18"
        result = {"protocolVersion": version, "capabilities": {"tools": {}},
                  "serverInfo": {"name": "jobui", "version": "1.0"}}
    elif method == "tools/list":
        result = {"tools": [TOOL]}
    elif method == "tools/call":
        params = msg.get("params") or {}
        if params.get("name") != "approve":
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "unknown tool"}})
            return
        decision = ask(params.get("arguments") or {})
        result = {"content": [{"type": "text", "text": json.dumps(decision)}]}
    elif method == "ping":
        result = {}
    else:
        send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}})
        return
    send({"jsonrpc": "2.0", "id": mid, "result": result})


def main():
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        # A prompt can wait minutes for the user; parallel tool calls each get their own.
        if msg.get("method") == "tools/call":
            threading.Thread(target=handle, args=(msg,), daemon=True).start()
        else:
            handle(msg)


if __name__ == "__main__":
    main()
