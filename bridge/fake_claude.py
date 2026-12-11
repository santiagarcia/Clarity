"""A stand-in for Claude Code that speaks MCP over stdio to the clarity bridge.

It is NOT Claude. It starts ``clarity_bridge.py`` as a child process exactly as Claude Code would
(``python -I -B clarity_bridge.py``), performs the initialize handshake, lists and calls tools, and
collects ``notifications/claude/channel`` messages. Tests use it to drive the full loop here without
any Claude CLI.

Interactive use:  python -I -B fake_claude.py [--port N]
It prints the canvas link, puts a few things on the page, and then prints every channel event
until you press Ctrl+C.
"""

from __future__ import annotations

import argparse
import itertools
import json
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent


class FakeClaude:
    """Minimal MCP client over a child process's stdin and stdout."""

    def __init__(self, extra_args: list[str] | None = None, protocol: str = "2025-06-18") -> None:
        self.proc = subprocess.Popen(
            [sys.executable, "-I", "-B", str(HERE / "clarity_bridge.py"), *(extra_args or [])],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.ids = itertools.count(1)
        self.responses: dict[int, dict[str, Any]] = {}
        self.notifications: "queue.Queue[dict[str, Any]]" = queue.Queue()
        self.other: list[dict[str, Any]] = []
        self.cond = threading.Condition()
        self.stderr: list[str] = []
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._err, daemon=True).start()
        self.init = self.request("initialize", {"protocolVersion": protocol, "capabilities": {},
                                                "clientInfo": {"name": "fake-claude", "version": "0"}})
        self.notify("notifications/initialized")

    def _read(self) -> None:
        assert self.proc.stdout is not None
        for line in self.proc.stdout:
            msg = json.loads(line)
            if msg.get("method") == "notifications/claude/channel":
                self.notifications.put(msg)
            elif "id" in msg and msg["id"] is not None and ("result" in msg or "error" in msg):
                with self.cond:
                    self.responses[msg["id"]] = msg
                    self.cond.notify_all()
            else:
                with self.cond:
                    self.other.append(msg)
                    self.cond.notify_all()

    def _err(self) -> None:
        assert self.proc.stderr is not None
        for line in self.proc.stderr:
            self.stderr.append(line.decode("utf-8", "replace"))

    def send_raw(self, data: bytes) -> None:
        """Write raw bytes to the server's stdin."""
        assert self.proc.stdin is not None
        self.proc.stdin.write(data)
        self.proc.stdin.flush()

    def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        """Send a JSON-RPC notification."""
        self.send_raw(json.dumps({"jsonrpc": "2.0", "method": method, **({"params": params} if params else {})}).encode() + b"\n")

    def request(self, method: str, params: dict[str, Any] | None = None, timeout: float = 20) -> dict[str, Any]:
        """Send a request and wait for its response message."""
        mid = next(self.ids)
        self.send_raw(json.dumps({"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}}).encode() + b"\n")
        end = time.monotonic() + timeout
        with self.cond:
            while mid not in self.responses:
                left = end - time.monotonic()
                if left <= 0:
                    raise TimeoutError(f"no answer to {method}")
                self.cond.wait(left)
            return self.responses.pop(mid)

    def call(self, name: str, args: dict[str, Any] | None = None, timeout: float = 20) -> tuple[str, bool]:
        """Call a tool. Returns (text, isError). Raises on a protocol error."""
        r = self.request("tools/call", {"name": name, "arguments": args or {}}, timeout)
        if "error" in r:
            raise RuntimeError(r["error"]["message"])
        return r["result"]["content"][0]["text"], bool(r["result"].get("isError"))

    def wait_other(self, pred: Any, timeout: float = 5) -> dict[str, Any]:
        """Wait for a message that is neither a response with an id nor a channel event (id null errors)."""
        end = time.monotonic() + timeout
        with self.cond:
            while True:
                for m in self.other:
                    if pred(m):
                        self.other.remove(m)
                        return m
                left = end - time.monotonic()
                if left <= 0:
                    raise TimeoutError("message did not arrive")
                self.cond.wait(left)

    def next_event(self, timeout: float = 15) -> dict[str, Any]:
        """Next channel notification: its plain text content and meta."""
        msg = self.notifications.get(timeout=timeout)
        return {"content": msg["params"]["content"], "meta": msg["params"]["meta"]}

    def url(self) -> str:
        """Ask the bridge for the canvas link."""
        text, _ = self.call("canvas_url")
        return text.split("Clarity canvas: ", 1)[1].split(" ", 1)[0]

    def close(self) -> None:
        """Close stdin, which ends the bridge, then wait for it."""
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
            self.proc.wait(timeout=10)
        except Exception:  # noqa: BLE001
            self.proc.kill()


def main() -> int:
    """Interactive demonstration loop."""
    ap = argparse.ArgumentParser(description="Fake Claude client for the clarity bridge (not Claude)")
    ap.add_argument("--port", type=int, default=0)
    a = ap.parse_args()
    fc = FakeClaude(["--port", str(a.port)] if a.port else [])
    print("Negotiated", fc.init["result"]["protocolVersion"])
    print("Open this link:", fc.url())
    print(fc.call("narrate", {"beats": [{"text": "Hello from the FAKE Claude client. This is a test, not Claude."}]}))
    try:
        while True:
            try:
                ev = fc.next_event(timeout=1)
            except queue.Empty:
                continue
            print("channel event:", ev["meta"], ev["content"])
            if ev["meta"]["kind"] == "ask":
                print(fc.call("reply", {"text": "FAKE reply: received your question.", "in_reply_to": ev["meta"]["msg_id"]}))
    except KeyboardInterrupt:
        pass
    finally:
        fc.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
