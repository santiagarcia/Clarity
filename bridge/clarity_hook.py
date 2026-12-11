"""Forward one Claude Code hook event to the clarity bridge of the same session, trimmed. Never blocks Claude.

Configured as a command hook (see SETUP.md). Reads the hook JSON on stdin, keeps only what the canvas
needs (event name, tool, file path, command, exit code, the tail of the output), and posts it to the
bridge on 127.0.0.1 with that bridge's hook token. For UserPromptSubmit it prints canvas messages Claude
has not read yet as additionalContext, so they reach Claude with Santiago's next prompt.

Which bridge (review B1). Each bridge writes ``bridge-<owner>.json`` in the run folder, where owner is the Claude
Code process that started it. This script walks its own parent chain and posts only to the bridge whose owner
is one of its ancestors, that is, the bridge of its own session. It never falls back to another bridge. The
bridge checks the same thing from its side with the pid posted here.

Any failure (no bridge, no session id, oversized input, timeout) exits 0 without posting, so a dead canvas
never stalls Claude and a bad event never pins a wrong session (review B9).
Usage:  python -I -B clarity_hook.py [--run-dir DIR]
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
import urllib.request
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
MAX_IN = 1024 * 1024
CTRL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
SESSION = re.compile(r"[A-Za-z0-9_-]{1,100}")


def _load_proc() -> Any:
    spec = importlib.util.spec_from_file_location("clarity_proc", HERE / "clarity_proc.py")
    if spec is None or spec.loader is None:
        raise ImportError("clarity_proc.py is missing")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


proc = sys.modules.get("clarity_proc") or _load_proc()


def clean(value: Any, limit: int, tail: bool = False) -> str:
    """Text without control characters other than newline and tab, cut to ``limit`` characters."""
    s = CTRL.sub(" ", str(value or "").replace("\r\n", "\n"))
    return s[-limit:] if tail else s[:limit]


def trim(event: dict[str, Any]) -> dict[str, Any]:
    """Keep only the fields the bridge accepts. session_id is "" when the event has none usable."""
    tin = event.get("tool_input") if isinstance(event.get("tool_input"), dict) else {}
    tout = event.get("tool_response") if isinstance(event.get("tool_response"), dict) else {}
    out: dict[str, Any] = {
        "session_id": re.sub(r"[^A-Za-z0-9_-]", "", str(event.get("session_id") or ""))[:100],
        "hook_event_name": re.sub(r"[^A-Za-z]", "", str(event.get("hook_event_name", "")))[:40] or "Unknown",
    }
    tool = re.sub(r"[^A-Za-z0-9_.:-]", "", str(event.get("tool_name", "")))[:80]
    if tool:
        out["tool_name"] = tool
    path = tin.get("file_path") or tin.get("path") or tin.get("notebook_path")
    if path:
        out["path"] = clean(path, 400)
    if tin.get("command"):
        out["command"] = clean(tin["command"], 400)
    for key in ("exit_code", "exitCode", "returnCode"):
        if isinstance(tout.get(key), int) and not isinstance(tout.get(key), bool):
            out["exit_code"] = tout[key]
            break
    text = "\n".join(str(tout.get(k) or "") for k in ("stdout", "stderr") if tout.get(k))
    if text:
        out["excerpt"] = clean(text, 1200, tail=True)
    if event.get("message"):
        out["message"] = clean(event["message"], 300)
    return out


def find_bridge(run_dir: Path) -> dict[str, Any] | None:
    """The discovery record of this session's bridge: the nearest ancestor that owns one. None if there is none."""
    table = proc.process_table()
    if not table:
        return None
    for pid in proc.ancestors(os.getpid(), table):
        f = run_dir / f"bridge-{pid}.json"
        if f.is_file():
            info = json.loads(f.read_text(encoding="utf-8"))
            return info if isinstance(info, dict) and info.get("owner") == pid else None
    return None


def main(argv: list[str]) -> int:
    """Read, trim, post, and print context for UserPromptSubmit. Always returns 0."""
    run_dir = Path(argv[argv.index("--run-dir") + 1]) if "--run-dir" in argv else proc.default_run_dir()
    try:
        raw = sys.stdin.buffer.read(MAX_IN + 1)
        if not raw or len(raw) > MAX_IN:
            return 0  # review B9: an oversized event is dropped, never posted as an empty one
        event = json.loads(raw.decode("utf-8"))
        if not isinstance(event, dict):
            return 0
        body = trim(event)
        if not SESSION.fullmatch(body["session_id"]) or body["session_id"].lower() == "unknown":
            return 0
        info = find_bridge(run_dir)
        if info is None:
            return 0
        body["pid"] = os.getpid()
        port = int(info["port"])
        req = urllib.request.Request(f"http://127.0.0.1:{port}/hook", data=json.dumps(body).encode("utf-8"), method="POST",
                                     headers={"Content-Type": "application/json", "X-Clarity-Hook-Token": str(info["hook_token"])})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never through a proxy
        with opener.open(req, timeout=2) as res:
            reply = json.loads(res.read(256 * 1024).decode("utf-8"))
        if event.get("hook_event_name") == "UserPromptSubmit" and reply.get("context"):
            sys.stdout.write(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": reply["context"]}}))
    except Exception:  # noqa: BLE001, a dead canvas must never stall Claude
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
