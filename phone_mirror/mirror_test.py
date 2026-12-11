"""Test the Clarity phone mirror (mirror.html) in headless Chrome at 390x844 with a stub claude.ai runtime.

Standard library only. A minimal WebSocket client drives a browser this script starts on 127.0.0.1 with its own
temporary profile, and stops it by pid in a finally block. A stub ``window.claude`` is installed before any page
script runs; it serves ``use("db")`` with fake data chosen by the ``?mode=`` query string, counts subscriptions and
records any attempt to write.

Usage:
    python -I -B mirror_test.py [--browser PATH] [--keep-profile] [--no-shots]
    python -I -B mirror_test.py --check FILE.json [--kind passage|state]

Exit code 0 when every check passes (or the checked document is valid).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAGE = HERE / "mirror.html"
SHOTS = HERE / "test_shots"
W, H = 390, 844
CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
]

# ------------------------------------------------------------------ schema caps (SCHEMA.md)
KINDS = {"claude", "you", "answer", "question", "decision"}
FUTURE_SLACK = timedelta(minutes=2)
PRIVACY = [
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "an email address"),
    (re.compile(r"\b[A-Za-z]:[\\/]"), "a drive path"),
    (re.compile(r"\\\\[\w.-]+\\"), "a network share"),
    (re.compile(r"(^|[\s\"'(])/(home|Users|scratch|projects|mnt|tmp)/", re.I), "an absolute path"),
    (re.compile(r"https?://|wss?://|127\.0\.0\.1|localhost", re.I), "a URL or local address"),
    (re.compile(r"\b(token|password|passwd|secret|api[_ -]?key|cookie|pairing code)\b", re.I), "a secret word"),
    (re.compile(r"[A-Za-z0-9_\-]{32,}"), "a long opaque string"),
    # Denylist (SCHEMA.md P3): names of collaborators and partner institutions, sponsors and materials. The entries
    # here are placeholders that keep the checks testable. Real names go in denylist.local.txt beside this script
    # (one name per line, # starts a comment; the file is git-ignored) and match case-insensitively as whole words.
    (re.compile(r"\b(Alex Sample|Sample University|Sample Institute|SAMPLEPROPS)\b", re.I), "a denylisted name"),
    (re.compile(r"\bSummit\b"), "a denylisted name"),  # capitalised only, so the ordinary word passes
    (re.compile(r"\bAlloy[- ]?X9\b", re.I), "a denylisted material"),
]
LOCAL_DENYLIST = HERE / "denylist.local.txt"
if LOCAL_DENYLIST.is_file():
    _names = [ln.strip() for ln in LOCAL_DENYLIST.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
    if _names:
        PRIVACY.append((re.compile(r"\b(" + "|".join(map(re.escape, _names)) + r")\b", re.I), "a denylisted name"))
DECIMAL = re.compile(r"\d+\.\d+|\d[eE][+-]?\d")


def digit_dense(text: str) -> bool:
    """True when a string looks like copied numbers: three or more decimals or exponents, or six or more digits
    making at least a quarter of its non-space characters."""
    digits = sum(c.isdigit() for c in text)
    body = sum(not c.isspace() for c in text) or 1
    return len(DECIMAL.findall(text)) >= 3 or (digits >= 6 and digits / body >= 0.25)


def _strings(v, key=""):
    if isinstance(v, str):
        yield key, v
    elif isinstance(v, dict):
        for k, x in v.items():
            yield from _strings(x, k)
    elif isinstance(v, list):
        for x in v:
            yield from _strings(x, key)


def check_doc(doc: dict, kind: str, now: datetime | None = None) -> list[str]:
    """Return the problems of one document against SCHEMA.md caps, plus privacy pattern warnings. Empty means valid."""
    bad: list[str] = []
    now = now or datetime.now(timezone.utc)

    def s(v, cap, name, nullable=False):
        if v is None and nullable:
            return
        if not isinstance(v, str):
            bad.append(f"{name} must be a string")
        elif len(v) > cap:
            bad.append(f"{name} is {len(v)} characters, cap {cap}")

    def at(v, name="at"):
        s(v, 32, name)
        if isinstance(v, str):
            try:
                t = datetime.fromisoformat(v.replace("Z", "+00:00"))
            except ValueError:
                bad.append(f"{name} is not an ISO 8601 time")
                return
            if t.tzinfo is None:
                bad.append(f"{name} must carry a time zone (UTC, ending in Z)")
            elif t - now > FUTURE_SLACK:
                bad.append(f"{name} is in the future")

    def integer(v):
        return isinstance(v, int) and not isinstance(v, bool)

    if not isinstance(doc, dict):
        return ["document must be a JSON object"]
    if len(json.dumps(doc, ensure_ascii=False).encode()) > 4096:
        bad.append("document is over 4 KB")
    if kind == "passage":
        allowed = {"seq", "title", "beats", "kind", "at", "reply_to_seq"}
        seq = doc.get("seq")
        if not integer(seq) or not 1 <= seq <= 999999:
            bad.append("seq must be an integer 1 to 999999")
        s(doc.get("title"), 80, "title")
        beats = doc.get("beats")
        if not isinstance(beats, list) or not 1 <= len(beats) <= 8:
            bad.append("beats must be a list of 1 to 8 items")
            beats = []
        for i, b in enumerate(beats):
            if not isinstance(b, dict) or set(b) - {"text", "cue"}:
                bad.append(f"beats[{i}] must be {{text, cue}}")
                continue
            s(b.get("text"), 200, f"beats[{i}].text")
            s(b.get("cue", ""), 40, f"beats[{i}].cue", nullable=True)
            cue, text = b.get("cue") or "", b.get("text") or ""
            if cue and isinstance(text, str) and isinstance(cue, str) and cue.lower() not in text.lower():
                bad.append(f"beats[{i}].cue does not appear in its text")
        if doc.get("kind") not in KINDS:
            bad.append(f"kind must be one of {sorted(KINDS)}")
        at(doc.get("at"))
        rt = doc.get("reply_to_seq")
        if rt is not None and not (integer(rt) and integer(seq) and 1 <= rt < seq):
            bad.append("reply_to_seq must be null or the integer seq of an earlier passage")
    elif kind == "state":
        allowed = {"status", "detail", "at", "open_questions", "decisions"}
        s(doc.get("status"), 24, "status")
        s(doc.get("detail", ""), 120, "detail")
        at(doc.get("at"))
        oq = doc.get("open_questions", [])
        if not isinstance(oq, list) or len(oq) > 5:
            bad.append("open_questions must be a list of at most 5")
            oq = []
        for i, q in enumerate(oq):
            s(q, 160, f"open_questions[{i}]")
        ds = doc.get("decisions", [])
        if not isinstance(ds, list) or len(ds) > 3:
            bad.append("decisions must be a list of at most 3")
            ds = []
        for i, d in enumerate(ds):
            if not isinstance(d, dict) or set(d) - {"title", "summary"}:
                bad.append(f"decisions[{i}] must be {{title, summary}}")
                continue
            s(d.get("title"), 80, f"decisions[{i}].title")
            s(d.get("summary", ""), 240, f"decisions[{i}].summary")
    else:
        return [f"unknown kind {kind}"]
    extra = set(doc) - allowed
    if extra:
        bad.append(f"unknown fields {sorted(extra)}")
    for key, text in _strings(doc):
        for rx, what in PRIVACY:
            if rx.search(text):
                bad.append(f"privacy: looks like {what}: {text[:60]!r}")
        if key != "at" and digit_dense(text):
            bad.append(f"privacy: digit-dense, looks like copied numbers: {text[:60]!r}")
    return bad


# ------------------------------------------------------------------ fake data
FIXTURE_EPOCH_MS = int(datetime.now(timezone.utc).timestamp() * 1000)


def iso(minutes_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def passage(seq, kind, title, beats, ago, reply_to_seq=None):
    return {"id": f"p{seq:04d}", "f": {"seq": seq, "title": title, "beats": [{"text": t, "cue": c} for t, c in beats],
                                       "kind": kind, "at": iso(ago), "reply_to_seq": reply_to_seq}}


DATA = {
    "passages": [
        # deliberately out of order, the page must sort by seq
        passage(3, "answer", "Where stress gathers", [("For a round hole the formula gives one plus two, so three times the pull.", "round hole")], 2, 2),
        passage(1, "claude", "The plate with a hole", [("Here is a flat plate pulled from both ends.", "plate"), ("The hole in the middle changes how the pull flows.", "hole")], 6),
        passage(2, "you", "Your question", [("why three times and not two?", "")], 4),
        passage(4, "decision", "The run, waiting for you", [("I would like to run the steel plate with a finer mesh.", "finer mesh")], 1),
        passage(5, "question", "Material", [("Is the plate steel or aluminium?", "steel")], 0.5),
    ],
    "state": {"status": "waiting for you", "detail": "Plate with a hole, decision proposed", "at": iso(0.5),
              "open_questions": ["Is the plate steel or aluminium?"],
              "decisions": [{"title": "Run the steel plate?", "summary": "Mesh 60 per edge, 30 increments, about 4 minutes on 4 ranks. Nothing has started."}]},
}
MARKUP = '<img src=x onerror="window.__pwned=1"><b>bold</b>'
INJECT = {
    "passages": [passage(1, "claude", '<script>window.__pwned=2</script>Title', [(MARKUP + " after", "<b>bold</b>"), ("plain \u202eevil\u202c text", "")], 1),
                 passage(2, "you", '<a href="https://example.com">link</a>', [('<iframe src="https://example.com"></iframe>', "")], 0.5)],
    "state": {"status": "<i>x</i>", "detail": '<img src=y onerror="window.__pwned=3">', "at": iso(0.5),
              "open_questions": ["<button>Approve</button>"], "decisions": [{"title": "<button data-decide>Run</button>", "summary": "<u>s</u>"}]},
}
LONG = {
    "passages": [passage(1, "claude", "T" * 500, [("x" * 900, "")] * 20, 1)],
    "state": {"status": "s" * 200, "detail": "d" * 900, "at": iso(1), "open_questions": ["q"] * 30, "decisions": [{"title": "t", "summary": "u"}] * 10},
}
STALE = {"passages": [passage(1, "claude", "Old", [("An old line.", "old")], 40)],
         "state": {"status": "idle", "detail": "", "at": iso(20), "open_questions": [], "decisions": []}}
STALE_LIVE = {"passages": [passage(1, "claude", "Old", [("An old line.", "old")], 25)],
              "state": {"status": "explaining", "detail": "still says explaining", "at": iso(20), "open_questions": [], "decisions": []}}
FUTURE = {"passages": [passage(1, "claude", "Earlier", [("A line from a minute ago.", "line")], 1),
                       passage(2, "claude", "From the future", [("This time is ten minutes ahead.", "ahead")], -10)],
          "state": {"status": "explaining", "detail": "", "at": iso(1), "open_questions": [], "decisions": []}}
EMPTY = {"passages": [], "state": None}
SETS = {"data": DATA, "shapeB": DATA, "inject": INJECT, "long": LONG, "stale": STALE, "empty": EMPTY, "stalelive": STALE_LIVE,
        "future": FUTURE}

# Modes. data: loose Firestore-like refs. shapeB: db.onSnapshot(query) with plain arrays. strict: the documented contract
# (slash paths, odd segments collection, even doc, exists boolean, frozen data(), docs plus metadata.fromCache, no
# orderBy, no db-level onSnapshot). strictfb: strict without db.doc, so state comes from collection("state").doc("now").
# noid: docs without id, some with ref.id. statefail and passfail: one listener errors. statenever: state never comes.
# cache: snapshots marked fromCache until __online(). slowuse: use("db") resolves after 12 s. never, error, null,
# throws, nouse: as named.
STUB = r"""
(() => {
  const mode = (new URLSearchParams(location.search).get("mode")) || "data";
  const SETS = %SETS%;
  // Fixture times were made when the suite started; shift them so "N minutes ago" is exact at this page load.
  const shift = Date.now() - %EPOCH%;
  const rebase = (x) => { if (Array.isArray(x)) return x.map(rebase); if (!x || typeof x !== "object") return x;
    const o = {}; for (const k in x) o[k] = k === "at" && typeof x[k] === "string" ? new Date(Date.parse(x[k]) + shift).toISOString().replace(/\.\d+Z$/, "Z") : rebase(x[k]); return o; };
  const set = rebase(SETS[mode] || SETS.data);
  const passages = JSON.parse(JSON.stringify(set.passages));
  let state = set.state;
  let cached = mode === "cache";
  const strict = mode === "strict" || mode === "strictfb";
  const calls = window.__calls = { use: 0, onSnapshot: 0, writes: 0, targets: [], paths: [] };
  const listeners = { passages: [], state: [] };
  const write = () => { calls.writes++; return Promise.resolve(); };
  const W = { set: write, add: write, update: write, delete: write, write: write, put: write, remove: write };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const freeze = (x) => { Object.values(x || {}).forEach(v => { if (v && typeof v === "object") freeze(v); }); return Object.freeze(x); };
  const meta = () => ({ fromCache: cached, hasPendingWrites: false });
  const pdoc = (d, i) => {
    if (mode === "noid") return i % 2 ? { ref: { id: d.id }, data: () => clone(d.f) } : { data: () => clone(d.f) };
    if (strict) return { id: d.id, ref: { id: d.id, path: "passages/" + d.id }, exists: true, data: () => freeze(clone(d.f)) };
    return { id: d.id, data: () => clone(d.f) };
  };
  const snapP = () => mode === "shapeB" ? passages.map(d => ({ id: "passages/" + d.id, data: clone(d.f) }))
    : { docs: passages.map(pdoc), metadata: meta() };
  const snapS = () => {
    if (mode === "shapeB") return state ? clone(state) : null;
    const base = { id: "now", ref: { id: "now", path: "state/now" }, metadata: meta() };
    return state ? Object.assign(base, { exists: true, data: () => (strict ? freeze(clone(state)) : clone(state)) })
                 : Object.assign(base, { exists: false, data: () => undefined });
  };
  const fire = () => { listeners.passages.forEach(f => f(snapP())); listeners.state.forEach(f => f(snapS())); };
  const sub = (kind, next, err) => {
    calls.onSnapshot++; calls.targets.push(kind);
    if (mode === "never") return () => {};
    if (mode === "error" || (mode === "statefail" && kind === "state") || (mode === "passfail" && kind === "passages")) {
      setTimeout(() => err && err(new Error("denied")), 30); return () => {}; }
    if (mode === "statenever" && kind === "state") return () => {};
    listeners[kind].push(next);
    setTimeout(() => next(kind === "passages" ? snapP() : snapS()), 40);
    return () => {};
  };
  const segs = (p) => { if (typeof p !== "string" || !p || p.split("/").some(s => !s)) throw new Error("bad path " + p); return p.split("/"); };
  const docRef = (path) => Object.assign({ id: path.split("/").pop(), path, onSnapshot: (n, e) => sub(path === "state/now" ? "state" : "other", n, e) }, W);
  const colRef = (path) => {
    const r = Object.assign({ id: path.split("/").pop(), path, onSnapshot: (n, e) => sub(path === "passages" ? "passages" : "other", n, e),
                              doc: (id) => { if (strict && String(id).includes("/")) throw new Error("bad id"); return docRef(path + "/" + id); } }, W);
    if (!strict) r.orderBy = () => r;
    return r;
  };
  const dbA = Object.assign({
    collection: (p) => { calls.paths.push("collection:" + p); if (strict && segs(p).length % 2 === 0) throw new Error("collection needs odd segments"); return colRef(p); },
    doc: (p) => { calls.paths.push("doc:" + p); if (strict && segs(p).length % 2 === 1) throw new Error("doc needs even segments"); return strict || p === "state/now" ? docRef(p) : colRef(p); },
  }, W);
  if (mode === "strictfb") delete dbA.doc;
  const dbB = Object.assign({ onSnapshot: (q, n, e) => sub(q.collection === "passages" ? "passages" : (q.doc === "state/now" ? "state" : "other"), n, e) }, W);
  window.__push = (doc) => { passages.push(doc); fire(); };
  window.__setState = (s) => { state = s; fire(); };
  window.__online = () => { cached = false; fire(); };
  if (mode === "nouse") return;
  window.claude = { use: (name) => {
    calls.use++;
    if (mode === "throws") return Promise.reject(new Error("no runtime"));
    if (mode === "null" || name !== "db") return Promise.resolve(null);
    if (mode === "slowuse") return new Promise(r => setTimeout(() => r(dbA), 12000));
    return Promise.resolve(mode === "shapeB" ? dbB : dbA);
  } };
})();
"""


# ------------------------------------------------------------------ WebSocket and CDP
class WebSocket:
    """Just enough RFC 6455 for one local DevTools connection."""

    def __init__(self, url: str) -> None:
        hostport, path = url[5:].split("/", 1)
        host, port = hostport.split(":")
        if host not in ("127.0.0.1", "localhost"):
            raise SystemExit("refusing a non-local DevTools endpoint")
        self.sock = socket.create_connection((host, int(port)), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("handshake failed")
            buf += chunk
        head, self.pending = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise ConnectionError(head.decode(errors="replace"))

    def _read(self, n: int) -> bytes:
        while len(self.pending) < n:
            chunk = self.sock.recv(1 << 16)
            if not chunk:
                raise ConnectionError("socket closed")
            self.pending += chunk
        out, self.pending = self.pending[:n], self.pending[n:]
        return out

    def send(self, text: str) -> None:
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        head = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536
                                else bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self) -> str:
        message = b""
        while True:
            b1, b2 = self._read(2)
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            payload = self._read(n)
            op = b1 & 0x0F
            if op == 0x8:
                raise ConnectionError("closed by browser")
            if op in (0x9, 0xA):
                continue
            message += payload
            if b1 & 0x80:
                return message.decode()


class Page:
    """One DevTools page session."""

    def __init__(self, ws_url: str) -> None:
        self.ws = WebSocket(ws_url)
        self.next = 0
        self.events: list[dict] = []
        for domain in ("Page", "Runtime", "Network", "Log"):
            self.call(f"{domain}.enable")
        self.call("Page.addScriptToEvaluateOnNewDocument", source=STUB.replace("%SETS%", json.dumps(SETS)).replace("%EPOCH%", str(FIXTURE_EPOCH_MS)))
        self.call("Emulation.setDeviceMetricsOverride", width=W, height=H, deviceScaleFactor=1, mobile=True)
        self.call("Emulation.setTouchEmulationEnabled", enabled=True, maxTouchPoints=5)

    def call(self, method: str, **params):
        self.next += 1
        my = self.next
        self.ws.send(json.dumps({"id": my, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == my:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            self.events.append(msg)

    def js(self, expr: str):
        r = self.call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in r:
            raise RuntimeError(f"JS error: {r['exceptionDetails'].get('exception', {}).get('description')}")
        return r["result"].get("value")

    def open(self, mode: str) -> None:
        self.events.clear()
        self.call("Page.navigate", url=PAGE.as_uri() + f"?mode={mode}")
        self.wait("document.readyState === 'complete'")
        time.sleep(0.3)

    def wait(self, expr: str, timeout: float = 5.0) -> None:
        end = time.time() + timeout
        while time.time() < end:
            if self.js(f"!!({expr})"):
                return
            time.sleep(0.05)
        raise AssertionError(f"timed out waiting for {expr}")

    def tap(self, x: float, y: float) -> None:
        self.call("Input.dispatchTouchEvent", type="touchStart", touchPoints=[{"x": x, "y": y}])
        self.call("Input.dispatchTouchEvent", type="touchEnd", touchPoints=[])

    def errors(self) -> list[str]:
        out = []
        for e in self.events:
            m = e.get("method")
            if m == "Runtime.exceptionThrown":
                out.append(e["params"]["exceptionDetails"].get("text", "exception"))
            elif m == "Runtime.consoleAPICalled" and e["params"]["type"] == "error":
                out.append(str(e["params"]["args"]))
            elif m == "Log.entryAdded" and e["params"]["entry"]["level"] == "error":
                out.append(e["params"]["entry"]["text"])
        return out

    def requests(self) -> list[str]:
        return [e["params"]["request"]["url"] for e in self.events if e.get("method") == "Network.requestWillBeSent"]

    def shot(self, name: str, full: bool = False) -> None:
        if not SHOT[0]:
            return
        SHOTS.mkdir(exist_ok=True)
        params = {"format": "png"}
        if full:
            hgt = self.js("document.documentElement.scrollHeight")
            params["clip"] = {"x": 0, "y": 0, "width": W, "height": hgt, "scale": 1}
            params["captureBeyondViewport"] = True
        (SHOTS / name).write_bytes(base64.b64decode(self.call("Page.captureScreenshot", **params)["data"]))


SHOT = [True]
RESULTS: list[tuple[str, bool, str]] = []


def check(name: str):
    def deco(fn):
        def run(p: Page):
            try:
                RESULTS.append((name, True, fn(p) or "ok"))
            except Exception as e:  # a failed check is reported and the run continues
                RESULTS.append((name, False, f"{type(e).__name__}: {e}"))
        run.__name__ = fn.__name__
        return run
    return deco


# ------------------------------------------------------------------ in-page probes
TEXT_SIZES = r"""(() => {
  const out = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const n = w.currentNode; if (!n.textContent.trim()) continue;
    const e = n.parentElement; if (e.closest('script,style')) continue;
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    if (!r.width || !r.height || cs.visibility === 'hidden' || e.closest('[hidden]')) continue;
    out.push([n.textContent.trim().slice(0, 30), parseFloat(cs.fontSize)]); }
  return out; })()"""

INTERACTIVE = r"""(() => {
  const sel = 'a,button,input,select,textarea,summary,details,label,iframe,[tabindex],[onclick],[contenteditable],[role=button],[role=link],[draggable=true]';
  return [...document.querySelectorAll(sel)].map(e => { const r = e.getBoundingClientRect();
    return [e.tagName, Math.round(r.width), Math.round(r.height)]; }); })()"""

CONTRAST = r"""(() => {
  const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return [0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]), m.length > 3 ? m[3] : 1]; };
  const bg = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (lum(c)[1] > 0.99) return c; } return 'rgb(255,255,255)'; };
  const bad = []; let n = 0; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const t = w.currentNode; if (!t.textContent.trim()) continue; const e = t.parentElement;
    if (e.closest('script,style,[hidden]')) continue; const r = e.getBoundingClientRect(); if (!r.width) continue;
    const a = lum(getComputedStyle(e).color)[0], b = lum(bg(e))[0]; const k = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); n++;
    if (k < 4.5) bad.push([t.textContent.trim().slice(0, 25), k.toFixed(2)]); }
  return [n, bad]; })()"""


# ------------------------------------------------------------------ checks
@check("render: passages newest first, titles, beats, cue colour, his words purple, answer quotes his question")
def t_render(p: Page):
    p.open("data")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    r = p.js(r"""(() => { const li = [...document.querySelectorAll('#passages > li')];
      const purple = getComputedStyle(document.querySelector('.k-you .beat')).color;
      return { kinds: li.map(e => e.className), titles: li.map(e => (e.querySelector('.ptitle') || {}).textContent),
        cues: [...document.querySelectorAll('.cue')].map(e => e.textContent), cueColor: getComputedStyle(document.querySelector('.cue')).color,
        purple, youSize: parseFloat(getComputedStyle(document.querySelector('.k-you .beat')).fontSize),
        reply: (document.querySelector('.k-answer .replyto') || {}).textContent, replyColor: getComputedStyle(document.querySelector('.k-answer .replyto .txt')).color,
        beats: document.querySelectorAll('.beat').length,
        decMust: (document.querySelector('.k-decision .must') || {}).textContent, qMust: (document.querySelector('.k-question .must') || {}).textContent }; })()""")
    assert r["kinds"] == ["passage k-question", "passage k-decision", "passage k-answer", "passage k-you", "passage k-claude"], r["kinds"]
    assert r["titles"][-1] == "The plate with a hole", r["titles"]
    assert r["cues"] == ["steel", "finer mesh", "round hole", "plate", "hole"], r["cues"]
    assert r["purple"] == "rgb(95, 42, 133)" and r["replyColor"] == r["purple"], (r["purple"], r["replyColor"])
    assert r["cueColor"] == "rgb(122, 79, 14)", r["cueColor"]
    assert r["youSize"] >= 20, r["youSize"]
    assert r["reply"] == "You askedwhy three times and not two?", r["reply"]
    assert r["beats"] == 6, r["beats"]
    assert "cannot approve" in r["decMust"] and "Approve on your computer" in r["decMust"], r["decMust"]
    assert r["qMust"] == "Answer on your computer.", r["qMust"]
    assert not p.errors(), p.errors()
    p.shot("data_top.png")
    p.shot("data_full.png", full=True)
    return f"5 passages in order {[k.split('-')[1] for k in r['kinds']]}, cues {r['cues']}, his words {r['purple']} at {r['youSize']} px"


@check("status line, last update time, open questions and decisions read only")
def t_state(p: Page):
    p.open("data")
    p.wait("document.querySelector('#status').textContent === 'waiting for you'")
    r = p.js(r"""(() => ({ status: document.querySelector('#status').textContent, detail: document.querySelector('#detail').textContent,
      dot: document.querySelector('#dot').className, updated: document.querySelector('#updated').textContent,
      waitingHidden: document.querySelector('#waiting').hidden,
      dec: [...document.querySelectorAll('.decision')].map(e => e.textContent), oq: [...document.querySelectorAll('.oq')].map(e => e.textContent),
      footer: document.querySelector('footer').textContent, notice: document.querySelector('#notice').hidden }))()""")
    assert r["detail"] == "Plate with a hole, decision proposed", r
    assert r["dot"] == "dot waiting", r["dot"]
    assert re.fullmatch(r"Last update \d{1,2}:\d{2}( [AP]M)?, (just now|1 minute ago)", r["updated"]), r["updated"]
    assert not r["waitingHidden"] and len(r["dec"]) == 1 and len(r["oq"]) == 1, r
    assert r["dec"][0].startswith("Run the steel plate?Mesh 60") and r["dec"][0].endswith("cannot approve it."), r["dec"]
    assert r["oq"][0] == "Is the plate steel or aluminium?Answer on your computer.", r["oq"]
    assert "later version" in r["footer"] and "cannot approve" in r["footer"], r["footer"]
    assert r["notice"], "the loading notice should be gone"
    return f"status '{r['status']}', '{r['updated']}', 1 decision and 1 question read only"


@check("stale data: last update older than 15 minutes is marked")
def t_stale(p: Page):
    p.open("stale")
    p.wait("document.querySelector('#status').textContent === 'idle'")
    u = p.js("[document.querySelector('#updated').textContent, document.querySelector('#updated').className]")
    assert u[1] == "updated stale" and "20 minutes ago" in u[0], u
    assert p.js("document.querySelector('#waiting').hidden"), "empty lists should hide the waiting section"
    return u[0]


@check("live update through the one subscription, no resubscribe")
def t_live(p: Page):
    p.open("data")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    p.js(f"window.__push({json.dumps(passage(6, 'claude', 'A new stop', [('The field fills in.', 'field')], 0))})")
    p.js(f"window.__setState({json.dumps({'status': 'running', 'detail': 'increment 3 of 30', 'at': iso(0), 'open_questions': [], 'decisions': []})})")
    p.wait("document.querySelector('#passages > li .ptitle').textContent === 'A new stop'", 1.0)
    r = p.js("[window.__calls.onSnapshot, window.__calls.targets, window.__calls.use, document.querySelector('#status').textContent, document.querySelector('#waiting').hidden]")
    assert r[0] == 2 and sorted(r[1]) == ["passages", "state"] and r[2] == 1, r
    assert r[3] == "running" and r[4] is True, r
    return f"new passage shown first within 1 s; onSnapshot called {r[0]} times ({r[1]}), use('db') once; cleared decisions hide"


@check("second runtime shape (db.onSnapshot(query), plain arrays) renders the same")
def t_shape_b(p: Page):
    p.open("shapeB")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    ids = p.js("[...document.querySelectorAll('#passages .ptitle')].map(e => e.textContent)")
    assert p.js("document.querySelector('#status').textContent") == "waiting for you"
    assert p.js("document.querySelector('.k-answer .replyto .txt').textContent") == "why three times and not two?"
    return f"{len(ids)} passages, answer linked by reply_to_seq"


@check("text only sinks: markup in every field shows as text, nothing runs")
def t_inject(p: Page):
    p.open("inject")
    p.wait("document.querySelectorAll('#passages > li').length === 2")
    time.sleep(0.3)
    r = p.js(r"""(() => ({ pwned: window.__pwned === undefined ? null : window.__pwned,
      tags: [...document.querySelectorAll('main *, header *')].map(e => e.tagName).filter(t => !['DIV','P','SPAN','H1','H2','H3','SECTION','OL','LI'].includes(t)),
      beat: document.querySelector('.k-claude .beat').textContent, cue: (document.querySelector('.k-claude .cue') || {}).textContent,
      title: document.querySelector('.k-claude .ptitle').textContent, you: document.querySelector('.k-you .beat').textContent,
      status: document.querySelector('#status').textContent, detail: document.querySelector('#detail').textContent,
      dec: document.querySelector('.decision h3').textContent, oq: document.querySelector('.oq .q').textContent,
      bidi: document.querySelectorAll('.k-claude .beat')[1].textContent,
      decide: document.querySelectorAll('[data-decide],[data-ack],[data-still-holds],button,a,iframe,img').length }))()""")
    assert r["pwned"] is None, f"injected script ran: {r['pwned']}"
    assert r["tags"] == [], r["tags"]
    assert r["decide"] == 0, r["decide"]
    assert r["beat"] == MARKUP + " after", r["beat"]
    assert r["cue"] == "<b>bold</b>", r["cue"]
    assert r["title"] == "<script>window.__pwned=2</script>Title", r["title"]
    assert r["you"] == '<iframe src="https://example.com"></iframe>', r["you"]
    assert r["status"] == "<i>x</i>" and r["detail"].startswith("<img"), r
    assert r["dec"] == "<button data-decide>Run</button>" and r["oq"] == "<button>Approve</button>", r
    assert r["bidi"] == "plain evil text", r["bidi"]
    reqs = [u for u in p.requests() if not u.startswith("file:")]
    assert not reqs, reqs
    p.shot("inject.png")
    return "markup shown literally in beats, cue, titles, status, detail, questions, decisions; 0 element nodes created from data; bidi overrides removed; 0 requests"


@check("caps: over-long values are cut on screen and nothing overflows sideways")
def t_long(p: Page):
    p.open("long")
    p.wait("document.querySelectorAll('#passages > li').length === 1")
    r = p.js(r"""({ title: document.querySelector('.ptitle').textContent.length, beats: document.querySelectorAll('.beat').length,
      beat: document.querySelector('.beat').textContent.length, status: document.querySelector('#status').textContent.length,
      detail: document.querySelector('#detail').textContent.length, oq: document.querySelectorAll('.oq').length,
      dec: document.querySelectorAll('.decision').length, sw: document.scrollingElement.scrollWidth })""")
    assert r == {"title": 80, "beats": 8, "beat": 200, "status": 24, "detail": 120, "oq": 5, "dec": 3, "sw": W}, r
    return f"{r}"


@check("empty states: no runtime, use('db') null, use rejects, no data, timeout after 10 s, source error")
def t_empty(p: Page):
    out = []
    for mode in ("nouse", "null", "throws"):
        p.open(mode)
        p.wait("document.querySelector('#notice-title').textContent === 'Cannot reach the session'", 3)
        assert "cannot be reached right now" in p.js("document.querySelector('#notice-text').textContent")
        r = p.js("[document.querySelector('#status').textContent, document.querySelector('#feed').hidden, document.querySelector('#waiting').hidden, document.querySelector('#notice').hidden]")
        assert r == ["not connected", True, True, False], (mode, r)
        out.append(f"{mode}: 'cannot be reached right now'")
    p.shot("empty_no_runtime.png")
    p.open("empty")
    p.wait("document.querySelector('#notice-title').textContent === 'Nothing yet'", 3)
    out.append("no documents: 'Nothing yet'")
    p.open("error")
    p.wait("document.querySelector('#notice-title').textContent === 'Cannot read the session'", 3)
    assert "reported an error" in p.js("document.querySelector('#notice-text').textContent")
    out.append("source error: 'Cannot read the session'")
    t0 = time.time()
    p.open("never")
    assert p.js("document.querySelector('#notice-title').textContent") == "Loading"
    time.sleep(9.0 - (time.time() - t0))
    assert p.js("document.querySelector('#notice-title').textContent") == "Loading", "timed out too early"
    p.wait("document.querySelector('#notice-title').textContent === 'Cannot read the session'", 3)
    waited = time.time() - t0
    assert "10 seconds" in p.js("document.querySelector('#notice-text').textContent")
    assert p.js("window.__calls.onSnapshot") == 2, "the page must not resubscribe after the timeout"
    p.shot("timeout.png")
    out.append(f"no snapshot: 'Loading' at 9 s, timeout notice by {waited:.1f} s, still 2 subscriptions")
    assert not p.errors(), p.errors()
    return "; ".join(out)


@check("12 px rule: no visible text under 12 px (data, inject, empty)")
def t_12px(p: Page):
    worst = []
    for mode in ("data", "inject", "nouse"):
        p.open(mode)
        time.sleep(0.3)
        sizes = p.js(TEXT_SIZES)
        small = [s for s in sizes if s[1] < 12]
        assert not small, (mode, small)
        worst.append(f"{mode} min {min(s[1] for s in sizes)} px over {len(sizes)} texts")
    return "; ".join(worst)


@check("44 px rule and nothing to press: no interactive or focusable element, every one would need 44x44")
def t_44px(p: Page):
    p.open("data")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    items = p.js(INTERACTIVE)
    small = [i for i in items if i[1] < 44 or i[2] < 44]
    assert not small, small
    assert items == [], f"interactive elements present: {items}"
    focusable = p.js("[...document.querySelectorAll('*')].filter(e => e.tabIndex >= 0).map(e => e.tagName)")
    assert focusable == [], focusable
    return "0 interactive elements, 0 focusable elements, so 0 under 44x44"


@check("nothing acts: touch taps on every element and Tab, Enter, Space change nothing and write nothing")
def t_no_action(p: Page):
    p.open("data")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    before = p.js("[location.href, document.body.textContent, document.documentElement.scrollWidth]")
    pts = p.js(r"""[...document.querySelectorAll('body *')].filter(e => !e.closest('script,style,[hidden]')).map(e => {
      const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })
      .filter(([x, y]) => x > 0 && y > 0 && x < innerWidth && y < innerHeight)""")
    pts += [[x, y] for x in range(20, W, 60) for y in range(20, H, 60)]
    targets_before = len(p.call("Target.getTargets")["targetInfos"])
    for x, y in pts:
        p.tap(x, y)
    for k in ("Tab", "Enter", " "):
        code = {"Tab": 9, "Enter": 13, " ": 32}[k]
        p.call("Input.dispatchKeyEvent", type="keyDown", key=k, windowsVirtualKeyCode=code, text="\r" if k == "Enter" else (" " if k == " " else ""))
        p.call("Input.dispatchKeyEvent", type="keyUp", key=k, windowsVirtualKeyCode=code)
    time.sleep(0.3)
    after = p.js("[location.href, document.body.textContent, document.documentElement.scrollWidth]")
    r = p.js("[window.__calls.writes, document.activeElement === document.body, window.__calls.onSnapshot]")
    assert after == before, "page changed after taps"
    assert r == [0, True, 2], r
    assert len(p.call("Target.getTargets")["targetInfos"]) == targets_before, "a tap opened a new target"
    reqs = [u for u in p.requests() if not u.startswith("file:")]
    assert not reqs, reqs
    return f"{len(pts)} taps and 3 keys: page text, URL and subscriptions unchanged, 0 writes, focus stays on body, no new tab"


@check("no external requests: only the file itself loads; source has no network or HTML sinks")
def t_network(p: Page):
    p.open("data")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    time.sleep(0.3)
    reqs = p.requests()
    assert reqs and all(u.startswith(PAGE.as_uri()) for u in reqs), reqs
    src = PAGE.read_text(encoding="utf-8")
    script = src.split("<script>", 1)[1]
    banned = ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "fetch(", "XMLHttpRequest",
              "WebSocket", "EventSource", "sendBeacon", "import(", "setAttribute(", "src=", "href=", "url(", "@import", "<link", "<img", "<iframe", "http"]
    found = [b for b in banned if b in script or (b in ("<link", "@import", "url(", "http") and b in src)]
    assert not found, found
    hidden = sorted({hex(ord(c)) for c in src if ord(c) > 126 or (ord(c) < 32 and c not in "\n\t")})
    assert not hidden, f"non-ASCII or control characters in the source (use escapes): {hidden}"
    return f"{len(reqs)} request(s), all the page file; none of {len(banned)} banned tokens; source is plain ASCII"


@check("layout at 390x844: no sideways scroll, contrast at least 4.5 to 1 for every text")
def t_layout(p: Page):
    out = []
    for mode in ("data", "stale"):
        p.open(mode)
        time.sleep(0.4)
        sw = p.js("document.scrollingElement.scrollWidth")
        assert sw <= W, (mode, sw)
        n, bad = p.js(CONTRAST)
        assert not bad, (mode, bad)
        out.append(f"{mode}: width {sw}, {n} texts all at least 4.5")
    return "; ".join(out)


@check("schema checker: fixtures valid, broken and private documents refused")
def t_schema(p: Page):
    for d in DATA["passages"]:
        assert check_doc(d["f"], "passage") == [], (d["id"], check_doc(d["f"], "passage"))
    assert check_doc(DATA["state"], "state") == []
    bad = dict(DATA["passages"][1]["f"], title="x" * 81, extra=1)
    bad["beats"] = [{"text": "hello", "cue": "missing"}]
    probs = check_doc(bad, "passage")
    assert any("title" in x for x in probs) and any("unknown fields" in x for x in probs) and any("cue does not appear" in x for x in probs), probs
    priv = dict(DATA["state"], detail=r"see C:\Users\someone\x.inp or mail a@b.org", open_questions=["SAMPLEPROPS(3) is 1200?"])
    probs = check_doc(priv, "state")
    assert sum(x.startswith("privacy") for x in probs) == 3, probs
    f = DATA["passages"][0]["f"]
    assert any("reply_to_seq" in x for x in check_doc(dict(f, reply_to_seq=3), "passage")), "reply_to_seq must be earlier"
    assert any("unknown fields" in x for x in check_doc(dict(f, reply_to="p0002"), "passage")), "old reply_to must be refused"
    assert any("future" in x for x in check_doc(dict(f, at=iso(-10)), "passage")), "future at must be refused"
    assert check_doc(dict(f, at=iso(-1)), "passage") == [], "1 minute of clock slack is allowed"
    deny = ["Alex Sample sent it", "the Sample University model", "for Summit", "Alloy-X9 constants", "Sample Institute data", "sampleprops of the model"]
    for text in deny:
        assert any("denylisted" in x for x in check_doc(dict(DATA["state"], detail=text), "state")), text
    assert check_doc(dict(DATA["state"], detail="we summit the ridge slowly"), "state") == []
    for text in ("values 1.25 3.5e2 0.33", "C11 168400 C12 95200"):
        assert any("digit-dense" in x for x in check_doc(dict(DATA["state"], detail=text), "state")), text
    return ("fixtures valid; over-cap, unknown field, missing cue, drive path, email, denylisted constants, later reply_to_seq, old reply_to, "
            f"future at, {len(deny)} denylisted names and 2 digit-dense strings refused; ordinary 'summit' and 1 minute slack pass")



STATUS_JS = "[document.querySelector('#status').textContent, document.querySelector('#dot').className, document.querySelector('#notice-title').textContent, document.querySelectorAll('#passages > li').length, document.querySelector('#waiting').hidden]"


@check("strict contract: slash paths with segment parity, exists and frozen data(), docs plus metadata, no orderBy; collection('state').doc('now') fallback")
def t_strict(p: Page):
    out = []
    for mode, paths in (("strict", ["collection:passages", "doc:state/now"]), ("strictfb", ["collection:passages", "collection:state"])):
        p.open(mode)
        p.wait("document.querySelectorAll('#passages > li').length === 5")
        p.wait("document.querySelector('#status').textContent === 'waiting for you'", 2)
        r = p.js("[window.__calls.paths, window.__calls.targets, document.querySelector('.k-answer .replyto .txt').textContent, document.querySelectorAll('.decision').length]")
        assert r[0] == paths, (mode, r[0])
        assert sorted(r[1]) == ["passages", "state"], (mode, r[1])
        assert r[2] == "why three times and not two?" and r[3] == 1, (mode, r)
        assert not p.errors(), (mode, p.errors())
        out.append(f"{mode}: paths {r[0]}, 5 passages, status and decision shown")
    return "; ".join(out)


@check("documents without id, or with only ref.id, still render and answers link by reply_to_seq")
def t_noid(p: Page):
    p.open("noid")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    q = p.js("document.querySelector('.k-answer .replyto .txt').textContent")
    assert q == "why three times and not two?", q
    return "5 passages from docs with no id or only ref.id; answer quotes passage seq 2"


@check("one listener failing never clears or hides the other's failure, and status is not painted over it")
def t_one_fails(p: Page):
    p.open("statefail")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    p.wait("document.querySelector('#status').textContent === 'Status unavailable'", 2)
    p.js(f"window.__push({json.dumps(passage(6, 'claude', 'Later', [('A later line.', 'later')], 0))})")
    p.wait("document.querySelectorAll('#passages > li').length === 6", 1)
    r = p.js(STATUS_JS)
    assert r[0] == "Status unavailable" and r[1] == "dot" and r[4] is True, r
    out = [f"state errors, passages snapshot after it: status '{r[0]}', grey dot, no stale decisions shown"]
    p.open("passfail")
    p.wait("document.querySelector('#notice-title').textContent === 'Cannot read the session'", 3)
    p.wait("document.querySelector('#status').textContent === 'waiting for you'", 2)
    p.js(f"window.__setState({json.dumps(dict(DATA['state'], status='explaining', at=iso(0)))})")
    p.wait("document.querySelector('#status').textContent === 'explaining'", 1)
    r = p.js(STATUS_JS)
    assert r[2] == "Cannot read the session" and r[3] == 0, r
    out.append("passages error, state snapshot after it: 'Cannot read the session' stays, status still updates")
    return "; ".join(out)


@check("state/now never arrives: 'Status unavailable' after 10 s, passages still shown")
def t_state_never(p: Page):
    t0 = time.time()
    p.open("statenever")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    assert p.js("document.querySelector('#status').textContent") == "loading"
    p.wait("document.querySelector('#status').textContent === 'Status unavailable'", 12)
    waited = time.time() - t0
    assert waited >= 9.5, waited
    assert p.js("document.querySelector('#notice').hidden"), "passages arrived, no notice expected"
    return f"'loading' then 'Status unavailable' at {waited:.1f} s"


@check("fromCache snapshot shows 'Offline, showing a saved copy' until a live snapshot")
def t_cache(p: Page):
    p.open("cache")
    p.wait("document.querySelectorAll('#passages > li').length === 5")
    r = p.js("[document.querySelector('#offline-banner').hidden, document.querySelector('#offline-banner').textContent]")
    assert r == [False, "Offline, showing a saved copy"], r
    p.shot("offline.png")
    p.js("window.__online()")
    p.wait("document.querySelector('#offline-banner').hidden", 1)
    return "banner shown while fromCache, hidden after a live snapshot"


@check("stale with a live status: grey dot and 'No update for N minutes' banner")
def t_stale_live(p: Page):
    p.open("stalelive")
    p.wait("document.querySelector('#status').textContent === 'explaining'")
    r = p.js("[document.querySelector('#dot').className, document.querySelector('#stale-banner').hidden, document.querySelector('#stale-banner').textContent]")
    assert r == ["dot", False, "No update for 20 minutes, the session may have stopped"], r
    p.shot("stale_live.png")
    p.open("data")
    p.wait("document.querySelector('#status').textContent === 'waiting for you'")
    assert p.js("document.querySelector('#stale-banner').hidden"), "fresh data must not show the stale banner"
    return f"dot '{r[0]}', banner '{r[2]}'; fresh data hides it"


@check("a time more than 2 minutes ahead of the phone is marked suspect and not used as last update")
def t_future(p: Page):
    p.open("future")
    p.wait("document.querySelectorAll('#passages > li').length === 2")
    r = p.js("[document.querySelector('#passages > li .when').className, document.querySelector('#passages > li .when').textContent, document.querySelector('#updated').textContent]")
    assert r[0] == "when suspect" and r[1].endswith("time ahead of this phone"), r
    assert ", 1 minute ago" in r[2] and "ahead of this phone's clock" in r[2], r[2]
    return f"'{r[1]}'; updated line '{r[2]}'"


@check("use('db') slow: 'Still connecting, this can take a minute' after 10 s, data when it resolves")
def t_slow_use(p: Page):
    t0 = time.time()
    p.open("slowuse")
    assert p.js("document.querySelector('#notice-more').hidden")
    p.wait("!document.querySelector('#notice-more').hidden", 12)
    first = time.time() - t0
    assert first >= 9.5, first
    assert p.js("document.querySelector('#notice-more').textContent") == "Still connecting, this can take a minute."
    p.wait("document.querySelectorAll('#passages > li').length === 5", 5)
    assert p.js("document.querySelector('#notice').hidden")
    return f"still-connecting line at {first:.1f} s, data at {time.time() - t0:.1f} s"


ALL = [t_render, t_state, t_stale, t_live, t_shape_b, t_inject, t_long, t_empty, t_12px, t_44px, t_no_action, t_network, t_layout, t_schema,
       t_strict, t_noid, t_one_fails, t_state_never, t_cache, t_stale_live, t_future, t_slow_use]


# ------------------------------------------------------------------ browser lifecycle
def find_browser(arg: str | None) -> str:
    for c in ([arg] if arg else []) + CANDIDATES:
        if c and Path(c).exists():
            return c
    raise SystemExit("No Chrome or Edge found. Pass --browser PATH.")


def stop_browser(proc: subprocess.Popen, profile: Path) -> list[int]:
    """Stop only what this run started: our Popen pid and its tree, then browser processes carrying our own profile path.

    The search is limited to chrome.exe and msedge.exe so the PowerShell query, whose own command line contains the
    profile path, is never counted or targeted."""
    stopped: list[int] = []
    try:
        proc.terminate()
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
    if os.name != "nt":
        return stopped
    subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, check=False)
    needle = str(profile).replace("'", "''")
    ps = ("Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'msedge.exe') -and $_.CommandLine -and $_.CommandLine.Contains('" + needle + "') } "
          "| ForEach-Object { $_.ProcessId }")
    out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, check=False).stdout
    for pid in (int(x) for x in out.split() if x.strip().isdigit()):
        if pid != os.getpid():
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, check=False)
            stopped.append(pid)
    return stopped


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser")
    ap.add_argument("--keep-profile", action="store_true")
    ap.add_argument("--no-shots", action="store_true")
    ap.add_argument("--check", help="check one JSON document against SCHEMA.md and exit")
    ap.add_argument("--kind", choices=["passage", "state"])
    ap.add_argument("--page", help="test another copy of mirror.html (used to show the checks fail on mutants)")
    args = ap.parse_args()
    if args.check:
        path = Path(args.check)
        kind = args.kind or ("state" if path.stem == "now" else "passage")
        probs = check_doc(json.loads(path.read_text(encoding="utf-8")), kind)
        print("\n".join(probs) if probs else f"valid {kind}")
        return 1 if probs else 0
    global PAGE
    if args.page:
        PAGE = Path(args.page).resolve()
    SHOT[0] = not args.no_shots and not args.page
    exe = find_browser(args.browser)
    profile = Path(tempfile.mkdtemp(prefix="mirror-cdp-"))
    proc = subprocess.Popen([exe, "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
                             f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
                             "--disable-extensions", "--disable-background-networking", "--disable-sync",
                             f"--window-size={W},{H}", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    stopped: list[int] = []
    try:
        port = 0
        for _ in range(200):
            try:
                port = int((profile / "DevToolsActivePort").read_text().split()[0])
                break
            except (OSError, ValueError, IndexError):
                time.sleep(0.05)
        version = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=10))
        targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10))
        page = Page(next(t for t in targets if t["type"] == "page")["webSocketDebuggerUrl"])
        print(f"Browser: {exe}\nVersion: {version.get('Browser')}\nPage: {PAGE}\nViewport: {W}x{H} mobile, touch\n")
        for fn in ALL:
            fn(page)
    finally:
        stopped = stop_browser(proc, profile)
        if not args.keep_profile:
            shutil.rmtree(profile, ignore_errors=True)
    failed = 0
    for name, ok, detail in RESULTS:
        failed += not ok
        detail = detail.encode("ascii", "backslashreplace").decode("ascii")  # any console, and hidden characters stay visible
        print(f"{'PASS' if ok else 'FAIL'}  {name}\n      {detail}")
    print(f"\n{len(RESULTS) - failed} passed, {failed} failed. Browser pid {proc.pid} stopped; leftover helpers stopped: {len(stopped)}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
