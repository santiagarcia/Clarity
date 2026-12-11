"""Drive the built Clarity v0.3 pages in headless Chrome or Edge through the DevTools protocol.

Standard library only: a minimal WebSocket client talks to a locally started browser on 127.0.0.1.
Input is sent as real browser input events (mouse, wheel, keys, text), not as synthetic DOM events,
except where a test says otherwise.

Usage:  python -I -B tests/run_browser_tests.py [--browser PATH] [--keep-profile] [--against DIR]
Exit code 0 when every check passes.

--against DIR runs this suite against an older build: DIR/clarity.html for the page checks, and a temporary
unit test page made from DIR/clarity-library.js plus the current tests/unit-tests.js. It writes no file in the
tree and takes no screenshots. It is how regression tests are shown to fail on an older build.
"""

from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import re
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
ART = ROOT / "tests" / "artifacts"
CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
]


# ---------------------------------------------------------------- WebSocket
class WebSocket:
    """Just enough RFC 6455 for one DevTools connection: masked text frames out, any frames in."""

    def __init__(self, url: str) -> None:
        assert url.startswith("ws://")
        hostport, path = url[5:].split("/", 1)
        host, port = hostport.split(":")
        if host not in ("127.0.0.1", "localhost"):
            raise SystemExit("refusing a non-local DevTools endpoint")
        self.sock = socket.create_connection((host, int(port)), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        req = (f"GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
        self.sock.sendall(req.encode())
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
        head = bytes([0x81])
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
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


# --------------------------------------------------------------------- CDP
class Page:
    """A DevTools page session with small helpers for real input."""

    def __init__(self, ws_url: str) -> None:
        self.ws = WebSocket(ws_url)
        self.next = 0
        self.events: list[dict] = []
        for domain in ("Page", "Runtime", "Network", "Log"):
            self.call(f"{domain}.enable")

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
            raise RuntimeError(f"JS error in {expr[:80]}: {r['exceptionDetails'].get('exception', {}).get('description')}")
        return r["result"].get("value")

    def goto(self, url: str) -> None:
        self.events.clear()
        self.call("Page.navigate", url=url)
        self.wait("document.readyState === 'complete' && !!document.body")
        time.sleep(0.2)

    def wait(self, expr: str, timeout: float = 8.0, label: str = "") -> None:
        end = time.time() + timeout
        while time.time() < end:
            if self.js(f"!!({expr})"):
                return
            time.sleep(0.05)
        raise AssertionError(f"timed out waiting for {label or expr}")

    def center(self, selector: str) -> tuple[float, float]:
        r = self.js(f"""(() => {{ const el = document.querySelector({json.dumps(selector)});
            if (!el) return null; el.scrollIntoView({{block:'center', inline:'nearest'}});
            const b = el.getBoundingClientRect(); return [b.left + b.width/2, b.top + b.height/2]; }})()""")
        if r is None:
            raise AssertionError(f"no element {selector}")
        return r[0], r[1]

    def click(self, selector: str) -> None:
        x, y = self.center(selector)
        time.sleep(0.05)
        x, y = self.center(selector)
        for t in ("mouseMoved", "mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", type=t, x=x, y=y, button="left", clickCount=1)

    def wheel(self, selector: str, dy: float) -> None:
        x, y = self.center(selector)
        self.call("Input.dispatchMouseEvent", type="mouseWheel", x=x, y=y, deltaX=0, deltaY=dy)

    KEYS = {"Enter": (13, "\r"), "Tab": (9, ""), "Escape": (27, ""), "ArrowRight": (39, ""), "ArrowLeft": (37, ""),
            "ArrowUp": (38, ""), "ArrowDown": (40, ""), "Home": (36, ""), "End": (35, ""), " ": (32, " ")}

    def key(self, key: str, shift: bool = False) -> None:
        if key in self.KEYS:
            code, text = self.KEYS[key]
        else:
            code, text = ord(key.upper()) if key.isalpha() else {"/": 191, "[": 219, "]": 221}.get(key, ord(key)), key
        mods = 8 if shift else 0
        base = {"key": key, "windowsVirtualKeyCode": code, "nativeVirtualKeyCode": code, "modifiers": mods}
        self.call("Input.dispatchKeyEvent", type="keyDown" if text else "rawKeyDown", text=text, **base)
        self.call("Input.dispatchKeyEvent", type="keyUp", **base)

    def type(self, text: str) -> None:
        self.call("Input.insertText", text=text)

    def viewport(self, w: int, h: int, mobile: bool = False) -> None:
        self.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=mobile)

    def shot(self, name: str) -> Path | None:
        if not SHOTS[0]:
            return None
        ART.mkdir(parents=True, exist_ok=True)
        data = self.call("Page.captureScreenshot", format="png")["data"]
        path = ART / name
        path.write_bytes(base64.b64decode(data))
        return path

    def errors(self) -> list[str]:
        out = []
        for e in self.events:
            m = e.get("method")
            if m == "Runtime.exceptionThrown":
                out.append(e["params"]["exceptionDetails"].get("text", "exception"))
            elif m == "Runtime.consoleAPICalled" and e["params"]["type"] == "error":
                out.append(" ".join(str(a.get("value", a.get("description"))) for a in e["params"]["args"]))
            elif m == "Log.entryAdded" and e["params"]["entry"]["level"] == "error":
                out.append(e["params"]["entry"]["text"])
        return out

    def requests(self) -> list[str]:
        return [e["params"]["request"]["url"] for e in self.events if e.get("method") == "Network.requestWillBeSent"]


# ------------------------------------------------------------------ checks
RESULTS: list[tuple[str, bool, str]] = []
CHECK_NAMES: dict[str, str] = {}
UNIT_URL = [(DIST / "unit-tests.html").as_uri()]
SHOTS = [True]


def check(name: str):
    def deco(fn):
        def run(page: Page, url: str):
            try:
                detail = fn(page, url) or ""
                RESULTS.append((name, True, detail))
            except Exception as e:  # noqa: BLE001 - report every failure and continue
                RESULTS.append((name, False, f"{type(e).__name__}: {e}"))
        run.__name__ = fn.__name__
        CHECK_NAMES[fn.__name__] = name
        return run
    return deco


S = "clarityApp.code.store.peek()"
R = "clarityApp.run.store.peek()"
CS = "clarityApp.code.store"
RS = "clarityApp.run.store"

VIS = """window.__vis = (el) => {
  if (!el) return 'missing'; const r = el.getBoundingClientRect(); if (!r.width || !r.height) return 'no size';
  if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) return 'outside viewport ' + JSON.stringify([Math.round(r.top), Math.round(r.bottom), innerHeight]);
  const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]];
  for (const [x, y] of pts) { const h = document.elementFromPoint(x, y); if (!h || !(h === el || el.contains(h))) return 'covered at ' + Math.round(x) + ',' + Math.round(y) + ' by ' + (h ? h.tagName + '.' + h.className : 'nothing'); }
  return 'ok'; }; true"""

REC = """(() => { window.__ann = []; const el = document.querySelector('[data-page-announce]');
  new MutationObserver(() => { if (el.textContent) window.__ann.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true }); return true; })()"""

# Records every Web Animation started on the page, with its start time and target.
ANIM = """(() => { if (window.__anims) return true; window.__anims = []; const orig = Element.prototype.animate;
  Element.prototype.animate = function (k, o) { const a = orig.call(this, k, o); window.__anims.push({ a, el: this, t: performance.now() }); return a; }; return true; })()"""


def vis(p: Page, expr: str) -> str:
    p.js(VIS)
    return p.js(f"window.__vis({expr})")


def press_click(p: Page, selector: str, between=None) -> None:
    """A real mouse click without scrolling first. between() runs after the press and before the release."""
    r = p.js(f"(() => {{ const b = document.querySelector({json.dumps(selector)}).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
    p.call("Input.dispatchMouseEvent", type="mousePressed", x=r[0], y=r[1], button="left", clickCount=1)
    if between:
        between()
    p.call("Input.dispatchMouseEvent", type="mouseReleased", x=r[0], y=r[1], button="left", clickCount=1)


def stage_anims(p: Page, ws: str, since: float = 0) -> list:
    """Verb animations started in a workspace's scene since a page time: [id, element, start ms, duration]."""
    return p.js(f"""window.__anims.filter(x => x.t >= {since} && x.el.closest && x.el.closest('{ws} .cl-stage') && /^verb:/.test(x.a.id || ''))
        .map(x => [x.a.id, x.el.getAttribute('data-el') || String(x.el.getAttribute('class') || x.el.tagName), Math.round(x.t), x.a.effect.getTiming().duration])""")


# ------------------------------------------------------------- basics
@check("unit tests of state, commands, gate, narration schema and engine timing (in browser)")
def t_unit(p: Page, url: str):
    p.goto(UNIT_URL[0])
    p.wait("window.__clarityUnit", label="unit results")
    u = p.js("window.__clarityUnit")
    failed = [r for r in u["results"] if not r["ok"]]
    assert not failed, f"{u['passed']} passed, {len(failed)} failed: " + "; ".join(f"{r['name']} :: {r['error']}" for r in failed)
    return f"{u['passed']} passed"


@check("offline single file: one request, no console errors, CSP with script hashes only")
def t_offline(p: Page, url: str):
    p.goto(url)
    time.sleep(0.6)
    reqs = [u for u in p.requests() if not u.startswith("data:")]
    assert len(reqs) == 1 and reqs[0].startswith("file:"), reqs
    assert not p.errors(), p.errors()
    csp = p.js("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")
    script_src = [d for d in csp.split(";") if d.strip().startswith("script-src")][0]
    assert "default-src 'none'" in csp and "unsafe-inline" not in script_src and "sha256-" in script_src, csp
    p.js("document.body.insertAdjacentHTML('beforeend', '<img id=\"pwn3\" src=\"x\" onerror=\"window.__pwn3=1\">'); true")
    time.sleep(0.3)
    assert p.js("window.__pwn3") is None, "inline handler ran"
    return f"requests {reqs}; script-src has {script_src.count('sha256-')} hashes"


@check("H-01 MOCK everywhere: title, tabs, header sentence, every passage, decision card, run head, HUD")
def t_h01_mock(p: Page, url: str):
    p.goto(url + "&tab=run")
    assert "MOCK" in p.js("document.title")
    assert all("MOCK" in t for t in p.js("[...document.querySelectorAll('[role=tab]')].map(t => t.textContent)"))
    for ws in ("#ws-code", "#ws-run"):
        assert "Scripted replies, not a Claude session" in p.js(f"document.querySelector('{ws} [data-adapter]').textContent")
        untagged = p.js(f"[...document.querySelectorAll('{ws} .cl-p:not(.is-you)')].filter(li => !/MOCK/.test(li.querySelector('.cl-ptags')?.textContent || '')).length")
        assert untagged == 0, f"{untagged} passages without MOCK in {ws}"
    assert "MOCK" in p.js("document.querySelector('#ws-run .cl-decision h3').textContent")
    p.js(f"(() => {{ const d = {R}.decisions[{R}.decisionOrder[0]]; {RS}.dispatch({{op:'decide', decision:d.id, choice:'trial', configHash:d.configHash}}, 'human'); clarityApp.run.adapter.requestRun(d.id); }})()")
    p.wait("document.querySelector('#ws-run .cl-runhead') && document.querySelector('#ws-run .cl-hudstatus')", label="run head")
    assert "MOCK" in p.js("document.querySelector('#ws-run .cl-runhead').textContent")
    hud = p.js("document.querySelector('#ws-run .cl-hudstatus').textContent")
    assert "MOCK" in hud, hud
    assert "not a finite element result" in p.js("document.querySelector('#ws-run .cl-honest').textContent")
    body = p.js("document.body.innerText").replace("not a Claude session", "").replace("not Claude", "")
    assert "Claude session" not in body, "claims a Claude session"
    return hud.strip()


# ------------------------------------------------------- scene engine
@check("passage change animates the scene and lights the cue word with its named object, same tone, same moment")
def t_scene_highlight(p: Page, url: str):
    p.goto(url)
    p.js(ANIM)
    p.click('#ws-code [data-pb="next"]')
    t0 = p.js("performance.now()")
    p.click('#ws-code [data-pb="next"]')
    p.wait("clarityApp.code.sceneLog().some(x => x.key === '1.0')", label="scene job for passage 2")
    time.sleep(0.15)
    anims = stage_anims(p, "#ws-code", t0)
    assert anims, "no scene animation"
    lit = p.js("""(() => { const cue = document.querySelector('#ws-code .cl-lyrics .cl-cue.is-lit');
        const tgt = [...document.querySelectorAll('#ws-code .cl-stage .is-lit')];
        return cue ? [cue.textContent, cue.dataset.tone, cue.dataset.litAt, tgt.map(e => [e.getAttribute('data-mt') || e.getAttribute('data-ref'), e.dataset.tone, e.dataset.litAt])] : null; })()""")
    assert lit and lit[0] == "validate", lit
    assert lit[3] and all(t[1] == lit[1] and t[2] == lit[2] for t in lit[3]), lit
    first = min(a[2] for a in anims)
    assert abs(float(lit[2]) - first) < 50, (lit[2], first)
    # identity: the record keeps its element while it moves on
    p.js("window.__rec = document.querySelector('#ws-code [data-el=\"rec\"]'); window.__recT = window.__rec.style.transform; true")
    p.js(f"{CS}.dispatch({{op:'seek', position:3, beat:0}}, 'human')")
    p.wait("clarityApp.code.sceneLog().some(x => x.key === '3.0')", label="passage 4")
    time.sleep(0.6)
    same = p.js("document.querySelector('#ws-code [data-el=\"rec\"]') === window.__rec")
    moved = p.js("window.__rec.style.transform !== window.__recT")
    assert same and moved, (same, moved)
    return (f"{len(anims)} animations tagged {anims[0][0]}; lit '{lit[0]}' with {[t[0] for t in lit[3]]} in {lit[1]}, "
            f"{abs(float(lit[2]) - first):.0f} ms from the first animation; the record element kept its identity")


@check("simulation: supports and loads animate in, the camera eases to the hot point")
def t_sim_scene(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js(ANIM)
    t0 = p.js("performance.now()")
    p.click('#ws-run [data-pb="next"]')
    p.wait("clarityApp.run.sceneLog().some(x => x.key === '1.0')", label="supports")
    time.sleep(0.4)
    a1 = stage_anims(p, "#ws-run", t0)
    assert any(a[1] == "supports" for a in a1), a1
    cam0 = p.js("document.querySelector('#ws-run [data-layer=\"world\"]').style.transform")
    t1 = p.js("performance.now()")
    p.js(f"{RS}.dispatch({{op:'seek', position:2, beat:0}}, 'human')")
    p.wait("clarityApp.run.sceneLog().some(x => x.key === '2.0')", label="focus hot")
    time.sleep(0.3)
    cam1 = p.js("document.querySelector('#ws-run [data-layer=\"world\"]').style.transform")
    a2 = stage_anims(p, "#ws-run", t1)
    assert cam1 != cam0 and "scale(2)" in cam1, (cam0, cam1)
    assert any("layer" in a[1] or a[1] == "G" or a[1] == "g" for a in a2) or len(a2) > 0, a2
    return f"camera {cam0} to {cam1}; {len(a1)} + {len(a2)} animations"


@check("code step into transform(): inside card, code line, equation term move together; step out; example")
def t_step_code(p: Page, url: str):
    p.goto(url)
    p.click('#ws-code [data-key="act-step"]')
    p.wait("document.querySelector('#ws-code .cl-card.is-inside')", label="inside card")
    rows = []
    for i, line in enumerate((13, 14, 15)):
        if i:
            p.click('#ws-code [data-key="act-sub-next"]')
            time.sleep(0.3)
        p.wait(f"document.querySelector('#ws-code .cl-line.is-cued .cl-ln')?.textContent === '{line}'", label=f"line {line}")
        term = p.js("document.querySelector('#ws-code .cl-eqstrip .cl-term.is-on')?.getAttribute('data-mt')")
        station = p.js("document.querySelector('#ws-code .cl-station.is-on')?.getAttribute('data-part')")
        rows.append([line, term, station])
    assert rows == [[13, "t-norm", "step1"], [14, "t-status", "step2"], [15, "t-ret", "step3"]], rows
    p.click('#ws-code [data-key="act-step-out"]')
    p.wait("!document.querySelector('#ws-code .cl-card.is-inside')", label="stepped out")
    p.click('#ws-code [data-key="act-example"]')
    p.wait("document.querySelector('#ws-code .cl-err')", label="example")
    assert p.js("document.querySelector('#ws-code .cl-line.is-cued .cl-ln').textContent") == "9"
    return f"{rows}; the example shows the raise on line 9"


@check("simulation step into the hot point: trial stress, yield check, return, updated state, each with its term")
def t_step_sim(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.click('#ws-run [data-key="act-step"]')
    p.wait("document.querySelector('#ws-run .cl-mpcard')", label="material card")
    seen = []
    for i in range(4):
        if i:
            p.click('#ws-run [data-key="act-sub-next"]')
            time.sleep(0.25)
        seen.append(p.js("[document.querySelector('#ws-run .cl-mprow.is-on')?.getAttribute('data-part'), document.querySelector('#ws-run .cl-eqstrip .cl-term.is-on')?.getAttribute('data-mt')]"))
    assert seen == [["step1", "t-trial"], ["step2", "t-yield"], ["step3", "t-return"], ["step4", "t-update"]], seen
    txt = p.js("document.querySelector('#ws-run .cl-mpcard').textContent")
    assert "illustrative" in txt.lower() and "No material model runs" in txt, txt
    return str(seen)


@check("a MOCK run: increments fill, 'computing increment N, showing N-1', inspect an earlier one, return to latest")
def t_run(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.click('#ws-run [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1", label="run started")
    p.wait(f"{R}.execution.runs[{R}.execution.order[0]].frames.length >= 3", label="frames")
    hud = p.js("document.querySelector('#ws-run .cl-hudstatus').textContent")
    m = re.search(r"computing increment (\d+) of (\d+), showing (\d+)", hud)
    assert m and int(m.group(1)) == int(m.group(3)) + 1, hud
    p.js(f"{RS}.dispatch({{op:'view', id:'sim:plate', props:{{run:{R}.execution.order[0], frame:2}}}}, 'human')")
    time.sleep(0.3)
    assert "showing increment 2" in p.js("document.querySelector('#ws-run .cl-runhead').textContent")
    k = p.js(f"{R}.execution.runs[{R}.execution.order[0]].frames.length")
    time.sleep(0.4)
    assert p.js(f"{R}.execution.runs[{R}.execution.order[0]].frames.length") > k or p.js(f"{R}.execution.runs[{R}.execution.order[0]].status") == "completed", "inspecting paused the run"
    p.click('#ws-run [data-view-live]')
    time.sleep(0.2)
    assert "showing the latest" in p.js("document.querySelector('#ws-run .cl-runhead').textContent")
    p.wait(f"{R}.execution.runs[{R}.execution.order[0]].status === 'completed'", timeout=8, label="completed")
    return hud.strip()


# --------------------------------------------------------------- timeline
@check("D-06 timeline: scrolled back, new replies arrive without moving the reader; a pill counts them; Live returns")
def t_timeline(p: Page, url: str):
    p.goto(url)
    p.wheel("#ws-code .cl-lyrics", 300)
    p.wait(f"{S}.reading.follow === false", label="detached")
    before = p.js(f"[{S}.playback.position, {S}.reading.passage]")
    p.js(f"{CS}.dispatch({{op:'narrate', beats:[{{text:'A late note from the MOCK script.'}}]}}, 'agent'); {CS}.dispatch({{op:'narrate', beats:[{{text:'And another.'}}]}}, 'agent')")
    time.sleep(0.3)
    after = p.js(f"[{S}.playback.position, {S}.reading.passage]")
    assert before == after, (before, after)
    pill = p.js("document.querySelector('#ws-code [data-jump-now]')?.textContent")
    assert pill and pill.startswith("2 new MOCK replies"), pill
    p.click("#ws-code [data-live]")
    p.wait(f"{S}.reading.follow && {S}.playback.position === {S}.conversation.passages.length - 1", label="live")
    return f"{before} kept; pill '{pill}'"


@check("S-03 Go back twice restores the exact earlier scenes and sends nothing")
def t_goback(p: Page, url: str):
    p.goto(url)
    snaps = {}
    for pos, beat in ((2, 0), (1, 1), (2, 1)):
        p.js(f"{CS}.dispatch({{op:'seek', position:{pos}, beat:{beat}}}, 'human')")
        p.wait(f"clarityApp.code.snapshot().key === '{pos}.{beat}'", label=f"{pos}.{beat}")
        snaps[(pos, beat)] = p.js("JSON.stringify(clarityApp.code.snapshot())")
    out0 = p.js(f"{S}.outbox.length")
    p.click("#ws-code [data-goback]")
    p.wait("clarityApp.code.snapshot().key === '2.0'", label="back once")
    assert p.js("JSON.stringify(clarityApp.code.snapshot())") == snaps[(2, 0)]
    p.click("#ws-code [data-goback]")
    p.wait("clarityApp.code.snapshot().key === '1.1'", label="back twice")
    assert p.js("JSON.stringify(clarityApp.code.snapshot())") == snaps[(1, 1)]
    assert p.js(f"{S}.outbox.length") == out0
    p.click("#ws-code [data-goback-return]")
    p.wait("clarityApp.code.snapshot().key === '2.1'", label="returned")
    return "scenes equal the stored snapshots; nothing sent"


@check("D-01 the verb starts when the reading sweep reaches the cue word")
def t_d01(p: Page, url: str):
    p.goto(url.replace("?fast", "?normal") + "&tab=run")  # real timing, time scale 1
    p.js(f"{RS}.dispatch({{op:'seek', position:1, beat:0}}, 'human')")
    p.wait("clarityApp.run.sceneLog().some(x => x.key === '1.0')", timeout=5)
    p.wait("clarityApp.run.queueLog().every(x => x.done)", timeout=6, label="scene idle")
    time.sleep(0.2)
    p.js("window.__beatAt = null; clarityApp.run.store.subscribe(() => { const s = clarityApp.run.store.peek(); if (s.playback.beat === 1 && window.__beatAt === null) window.__beatAt = performance.now(); }); true")
    p.click('#ws-run [data-pb="next"]')
    p.wait("clarityApp.run.sceneLog().some(x => x.key === '1.1')", label="beat 2 job")
    got = p.js("clarityApp.run.sceneLog().find(x => x.key === '1.1').at - window.__beatAt")
    beat = p.js(f"Clarity.engine.beatsOf({R}.conversation.passages[1])[1]")
    expect = p.js(f"Clarity.engine.cueDelay({json.dumps(beat)}, Clarity.engine.readMs({json.dumps(beat['text'])}))")
    assert abs(got - expect) < 100, (got, expect)
    return f"started {got:.0f} ms after the beat began, cue word reached at {expect:.0f} ms (time scale 1)"


@check("D-11 one motion at a time: three verbs in a burst never overlap, and run in arrival order")
def t_d11(p: Page, url: str):
    p.goto(url)
    p.js(f"{CS}.dispatch({{op:'seek', position:5, beat:0}}, 'human'); {CS}.dispatch({{op:'follow'}}, 'human')")
    time.sleep(0.6)
    p.js(f"['validate','transform','save'].forEach((t, i) => setTimeout(() => {CS}.dispatch({{op:'narrate', beats:[{{text:'Look at ' + t + '.', do:{{verb:'focus', target:'scene:request#' + t}}}}]}}, 'agent'), i * 60)); true")
    worst = 0
    for _ in range(40):
        n = p.js("new Set(document.getAnimations().filter(a => /^verb:/.test(a.id || '') && a.playState === 'running' && a.effect.target.closest && a.effect.target.closest('#ws-code .cl-stage')).map(a => a.id)).size")
        worst = max(worst, n)
        time.sleep(0.05)
    ids = p.js("clarityApp.code.queueLog().map(x => x.id)")
    assert worst <= 1, worst
    assert ids == sorted(ids), ids
    return f"at most {worst} verb running at each 50 ms sample; jobs {ids[-3:]}"


@check("D-12 pointer in the scene: the camera move waits behind a pill; show applies it")
def t_d12(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js(f"{RS}.dispatch({{op:'seek', position:5, beat:1}}, 'human'); {RS}.dispatch({{op:'follow'}}, 'human')")
    time.sleep(0.6)
    x, y = p.center("#ws-run .cl-scene")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
    cam0 = p.js("document.querySelector('#ws-run [data-layer=\"world\"]').style.transform")
    p.js(f"{RS}.dispatch({{op:'narrate', beats:[{{text:'The hot point again.', do:{{verb:'focus', target:'scene:plate#hot'}}}}]}}, 'agent')")
    time.sleep(0.6)
    assert p.js("document.querySelector('#ws-run [data-layer=\"world\"]').style.transform") == cam0
    pill = p.js("document.querySelector('#ws-run [data-stagepill]').textContent")
    assert "1 scene change waiting" in pill, pill
    press_click(p, "#ws-run [data-scene-show]")
    p.wait(f"document.querySelector('#ws-run [data-layer=\"world\"]').style.transform !== {json.dumps(cam0)}", label="applied")
    return f"pill '{pill.strip()}', applied on request"


@check("D-13 Quiet: no scene animation over 200 ms, no automatic advance; a question still reaches the strip and the live region")
def t_quiet(p: Page, url: str):
    p.goto(url)
    p.js(ANIM)
    p.js(REC)
    p.click('#ws-code [data-mode="quiet"]')
    t0 = p.js("performance.now()")
    p.js(f"{CS}.dispatch({{op:'play'}}, 'human')")
    time.sleep(1.2)
    assert p.js(f"{S}.playback.position") == 0 and p.js(f"{S}.playback.beat") == 0, "advanced in Quiet"
    p.click('#ws-code [data-pb="next"]')
    p.click('#ws-code [data-pb="next"]')
    time.sleep(0.4)
    long = [a for a in stage_anims(p, "#ws-code", t0) if (a[3] or 0) > 200]
    assert not long, long
    p.js(f"{CS}.dispatch({{op:'question', id:'q1', question:'Keep the old record?', meanwhile:'I keep reading save()', options:[{{key:'a', label:'Yes'}}, {{key:'b', label:'No'}}]}}, 'agent')")
    p.wait("document.querySelector('#ws-code .cl-qstrip')", label="question strip")
    time.sleep(0.9)
    assert any("Claude asks" in a for a in p.js("window.__ann")), p.js("window.__ann")
    assert p.js("[...document.querySelectorAll('#ws-code .cl-qstrip input[type=radio]')].some(r => r.checked)") is False
    return "no motion, no advance; question shown with nothing preselected, and announced"


@check("D-14 prefers-reduced-motion: scene changes are instant, automatic advance continues")
def t_reduced(p: Page, url: str):
    p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
    try:
        p.goto(url)
        p.js(ANIM)
        t0 = p.js("performance.now()")
        p.js(f"{CS}.dispatch({{op:'play'}}, 'human')")
        p.wait(f"{S}.playback.position >= 1", timeout=6, label="advance")
        time.sleep(0.3)
        anims = stage_anims(p, "#ws-code", t0)
        assert not anims, anims
        log = p.js("clarityApp.code.queueLog()")
        assert log and all(not x["animate"] for x in log), log
    finally:
        p.call("Emulation.setEmulatedMedia", features=[])
    return f"{len(log)} scene jobs, none animated, playback advanced"


@check("D-16 one announcement per passage, with its beat texts")
def t_d16(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js(REC)
    p.js(f"{RS}.dispatch({{op:'seek', position:3, beat:0}}, 'human'); {RS}.dispatch({{op:'follow'}}, 'human'); {RS}.dispatch({{op:'play'}}, 'human')")
    p.wait(f"{R}.playback.position === 5", timeout=15, label="passage 6")
    time.sleep(1.0)
    ann = p.js("window.__ann")
    hits = [a for a in ann if "Step into the hot point" in a]
    assert len(hits) == 1 and "That gives the updated state" in hits[0], ann
    return hits[0][:100]


@check("D-07 D-08 D-10 plan: faint until observed, dropped kept and struck, unannounced edits, permission strip without a button")
def t_plan(p: Page, url: str):
    p.goto(url)
    p.js(f"{CS}.dispatch({{op:'observe', kind:'edit', tool:'Edit', path:'src/request_handler.py'}}, 'adapter')")
    p.js(f"{CS}.dispatch({{op:'observe', kind:'edit', tool:'Edit', path:'src/other.py'}}, 'adapter')")
    time.sleep(0.2)
    rows = p.js("[...document.querySelectorAll('#ws-code .cl-plan li')].map(li => [li.className, li.textContent.trim()])")
    assert any(c == "cl-plan-done" and "timestamp" in t for c, t in rows), rows
    assert any(c == "cl-plan-unann" and "other.py" in t for c, t in rows), rows
    p.js(f"{CS}.dispatch({{op:'narrate', beats:[{{text:'New plan.'}}], next:[{{text:'Wait for you'}}]}}, 'agent')")
    time.sleep(0.2)
    dropped = p.js("[...document.querySelectorAll('#ws-code .cl-plan-dropped s')].map(s => s.textContent)")
    assert "Answer questions about transform()" in dropped, dropped
    p.js(f"{CS}.dispatch({{op:'observe', kind:'permission', tool:'Bash', detail:'rm -rf build'}}, 'adapter')")
    time.sleep(0.2)
    strip = p.js("(() => { const s = document.querySelector('#ws-code .cl-waitstrip'); return s ? [s.textContent, s.querySelectorAll('button').length] : null; })()")
    assert strip and "waiting for your answer in the terminal" in strip[0] and strip[1] == 0, strip
    return f"{len(rows)} plan rows; strip '{strip[0][:60]}'"


# ------------------------------------------------------------ dialogue
@check("S-01 select and ask: short prompt plus a versioned reference; a MOCK reply arrives")
def t_select_ask(p: Page, url: str):
    p.goto(url)
    p.click('[data-ref="code:handler#transform"]')
    p.wait(f"{S}.selection[0] === 'code:handler#transform'", label="selection")
    p.click("#ws-code textarea")
    p.type("why did you change this?")
    p.key("Enter")
    p.wait(f"{S}.outbox.length === 1", label="outbox")
    msg = p.js(f"{S}.outbox[0]")
    assert msg["text"] == "why did you change this?", msg
    assert [r["ref"] for r in msg["refs"]] == ["code:handler#transform"], msg
    assert msg["refs"][0]["version"] == 1 and "lines 12-15" in msg["refs"][0]["label"], msg
    assert len(json.dumps(msg)) < 4096 and "<" not in json.dumps(msg)
    p.wait(f"{S}.conversation.passages.some(x => x.source === 'agent')", label="MOCK reply")
    return json.dumps(msg)[:170]


@check("design R2: after a question the answer itself becomes current and visible, not the closing disclaimer")
def t_r2(p: Page, url: str):
    p.goto(url)
    p.click('[data-ref="code:handler#transform"]')
    p.click("#ws-code textarea")
    p.type("what changes here?")
    p.key("Enter")
    p.wait(f"{S}.conversation.passages.filter(x => x.source === 'agent').length >= 2", label="two replies")
    time.sleep(0.8)
    cur = p.js(f"{S}.conversation.passages[{S}.playback.position]")
    assert cur["in_reply_to"] and cur["title"] == "About transform()", cur["title"]
    inbox = p.js("""(() => { const l = document.querySelector('#ws-code .cl-lyrics').getBoundingClientRect(); const c = document.querySelector('#ws-code .cl-p.is-current').getBoundingClientRect(); return c.top >= l.top - 1 && c.top < l.bottom - 10; })()""")
    assert inbox, "the answer is not in view in the explanation box"
    assert p.js("document.querySelector('#ws-code .is-you [data-msgstate]').textContent") == "Seen"
    return f"current: {cur['versions'][0]['text'][:70]}"


@check("S-04 S-05 Slower and reword: local first, sent only when asked, original kept")
def t_s04_s05(p: Page, url: str):
    p.goto(url)
    out0 = p.js(f"{S}.outbox.length")
    p.click("#ws-code [data-slower]")
    assert p.js(f"{S}.prefs.speed") == 0.75 and p.js(f"{S}.outbox.length") == out0
    p.click("#ws-code [data-slower]")
    p.wait("document.querySelector('#ws-code [data-offer-send]')", label="offer")
    assert p.js(f"{S}.outbox.length") == out0
    p.click('#ws-code [data-passage="passage:code-1"]')
    p.click('#ws-code [data-reword="plain"]')
    p.wait(f"{S}.conversation.passages[0].versions.length === 2")
    assert p.js(f"{S}.outbox.length") == out0, "an existing wording sent a message"
    p.js("document.querySelector('#ws-code [data-show-ahead]')?.click(); true")
    p.click('#ws-code [data-passage="passage:code-6"]')
    p.wait(f"{S}.reading.passage === 'passage:code-6'", label="reading passage 6")
    p.click('#ws-code [data-reword="plain"]')
    p.wait(f"{S}.outbox.length === {out0} + 1", label="reword request")
    m = p.js(f"{S}.outbox.slice(-1)[0]")
    assert m["kind"] == "reword" and m["about"] == "passage:code-6", m
    assert p.js(f"{S}.conversation.passages[5].versions[0].kind") == "original"
    return "Slower and an existing wording are local; one reword request for a new one"


@check("review M07: an agent or adapter rewording is tagged MOCK")
def t_m07(p: Page, url: str):
    p.goto(url)
    p.js(f"{CS}.dispatch({{op:'reword', passage:'passage:code-2', kind:'plain', text:'An agent wording.'}}, 'agent')")
    p.js(f"{CS}.dispatch({{op:'reword', passage:'passage:code-3', kind:'expand', text:'An adapter wording.'}}, 'adapter')")
    time.sleep(0.2)
    t2 = p.js("document.querySelector('#ws-code [data-passage=\"passage:code-2\"] .cl-ptags').textContent")
    t3 = p.js("document.querySelector('#ws-code [data-passage=\"passage:code-3\"] .cl-ptags').textContent")
    assert "reworded, MOCK" in t2 and "expanded, MOCK" in t3, (t2, t3)
    return f"{t2} | {t3}"


@check("S-06 S-07 typing pauses at the beat and anchors; Interrupt says when Claude sees it; Pause sends nothing; resume")
def t_s06(p: Page, url: str):
    p.goto(url)
    p.js(f"{CS}.dispatch({{op:'seek', position:2, beat:0}}, 'human'); {CS}.dispatch({{op:'play'}}, 'human')")
    time.sleep(0.2)
    p.js("document.querySelector('#ws-code textarea').focus()")
    p.type("w")
    p.wait(f"{S}.playback.playing === false", label="paused")
    at = p.js(f"[{S}.conversation.passages[{S}.playback.position].id, {S}.playback.beat]")
    p.type("hy is it mutated?")
    p.key("Enter")
    p.wait(f"{S}.outbox.length === 1")
    m = p.js(f"{S}.outbox[0]")
    assert m["anchor"] == {"passage": at[0], "beat": at[1]}, (m, at)
    p.wait("document.querySelector('#ws-code [data-resume]')", label="resume")
    name = p.js("document.querySelector('#ws-code [data-interrupt]').getAttribute('aria-label')")
    assert "current step ends" in name and "Esc in the terminal" in name, name
    n = p.js(f"{S}.outbox.length")
    p.click('#ws-code [data-pb="toggle"]')
    p.click('#ws-code [data-pb="toggle"]')
    assert p.js(f"{S}.outbox.length") == n, "Pause sent something"
    p.click("#ws-code [data-interrupt]")
    p.wait(f"{S}.outbox.slice(-1)[0].kind === 'interrupt'", label="interrupt")
    p.click("#ws-code [data-resume]")
    p.wait(f"{S}.playback.playing === true", label="resumed")
    return f"anchored at {at}"


@check("S-08 H-07 This is wrong marks what rests on it at once; the original stays, struck, with a link")
def t_s08(p: Page, url: str):
    p.goto(url)
    p.click('#ws-code [data-wrong="as:inplace"]')
    p.wait("document.querySelector('#ws-code [data-correct-text]')", label="correction box")
    p.type("It should copy the record")
    t0 = time.time()
    p.click("#ws-code [data-correct-send]")
    p.wait("document.querySelector('#ws-code .cl-p.is-marked')", label="marked")
    dt = time.time() - t0
    marked = p.js("[...document.querySelectorAll('#ws-code .cl-p.is-marked')].map(li => li.dataset.passageId)")
    assert marked == ["passage:code-3"], marked
    assert "1 later step rests on what you corrected" in p.js("document.querySelector('#ws-code .cl-now').textContent")
    assert p.js(f"{S}.outbox.slice(-1)[0].kind") == "correct"
    p.js(f"{CS}.dispatch({{op:'correct', target:'passage:code-4', text:'save copies it'}}, 'human')")
    time.sleep(0.2)
    s = p.js("document.querySelector('#ws-code [data-passage=\"passage:code-4\"] s')?.textContent || ''")
    assert "save writes" in s, s
    assert p.js("!!document.querySelector('#ws-code [data-goto-correction]')")
    return f"marked {marked} {dt * 1000:.0f} ms after the click, before any reply"


@check("S-10 Sent, then Not seen yet after 60 s, then Seen after a reply to it")
def t_s10(p: Page, url: str):
    p.goto(url)
    mid = p.js(f"{CS}.dispatch({{op:'ask', text:'are you there?', at: Date.now() - 61000}}, 'human')")
    time.sleep(0.2)
    st = p.js("document.querySelector('#ws-code .is-you [data-msgstate]').textContent")
    assert st.startswith("Not seen yet"), st
    p.js(f"{CS}.dispatch({{op:'narrate', in_reply_to:'{mid}', beats:[{{text:'Yes.'}}]}}, 'agent')")
    time.sleep(0.2)
    st2 = p.js("document.querySelector('#ws-code .is-you [data-msgstate]').textContent")
    assert st2 == "Seen", st2
    return f"'{st}' then '{st2}'"


@check("S-11 an agent select becomes a suggestion and never replaces the human's chip")
def t_s11(p: Page, url: str):
    p.goto(url)
    p.click('[data-ref="code:handler#transform"]')
    p.js(f"{CS}.dispatch({{op:'select', ids:['code:handler#save']}}, 'agent')")
    time.sleep(0.2)
    assert p.js(f"{S}.selection") == ["code:handler#transform"]
    assert p.js(f"{S}.suggestions") == ["code:handler#save"]
    assert p.js("document.querySelectorAll('#ws-code .cl-suggest').length") == 1
    return "chip kept, suggestion shown"


@check("S-12 keyboard only: into the scene, arrow to a part, Enter, Why; shortcuts act only inside the workspace")
def t_keyboard(p: Page, url: str):
    p.goto(url)
    p.js("document.querySelector('#ws-code .cl-scene [data-ref]').focus()")
    p.key("ArrowRight")
    ref = p.js("document.activeElement.dataset.ref")
    p.key("Enter")
    p.wait(f"{S}.selection.includes('{ref}')", label="selected by Enter")
    p.js("document.querySelector('#ws-code [data-quick=\"why\"]').focus()")
    p.key("Enter")
    p.wait(f"{S}.outbox.length === 1", label="why sent")
    assert p.js(f"{S}.outbox[0].refs[0].ref") == ref
    assert p.js("document.activeElement === document.querySelector('#ws-code textarea')")
    p.js("document.activeElement.blur(); true")
    pos = p.js(f"[{S}.playback.position, {S}.playback.beat]")
    p.key("j")
    assert p.js(f"[{S}.playback.position, {S}.playback.beat]") == pos, "a shortcut acted with focus outside"
    p.js("document.querySelector('#ws-code .cl-lyrics').focus()")
    p.key("j")
    p.wait(f"JSON.stringify([{S}.playback.position, {S}.playback.beat]) !== {json.dumps(json.dumps(pos, separators=(',', ':')))}", label="j inside")
    return f"selected {ref} and asked Why with the keyboard"


@check("H-03 H-04 H-05 a live-flagged adapter: PREPARED only on script passages, disconnected sentence, state unknown on replay")
def t_live_flags(p: Page, url: str):
    p.goto(url)
    p.js("""(() => {
      const box = document.createElement('div'); box.id = 'ws-live'; document.querySelector('main').appendChild(box);
      const store = Clarity.createStore({ name: 'live', connection: 'live' });
      store.dispatch({ op: 'show', id: 'sim:plate', type: 'runpreview', props: { slot: 'left', model: 'p' } }, 'script');
      store.dispatch({ op: 'show', id: 'gate:plate', type: 'decision', props: { slot: 'left', target: 'sim:plate' } }, 'script');
      store.dispatch({ op: 'say', id: 'passage:prep', text: 'Prepared text.' }, 'script');
      store.dispatch({ op: 'say', text: 'Agent text.' }, 'agent');
      store.dispatch({ op: 'propose', target: 'sim:plate', action: 'run' }, 'agent');
      const adapter = { kind: 'TEST', live: true, deliver() { return 0; }, reword() { return null; }, requestRun() { return { ok: false, reason: 'test' }; }, cancel() { return { ok: false }; }, destroy() {} };
      window.__live = Clarity.mountWorkspace(box, { store, adapter, title: 'Live test', label: 'Live test' });
      return true; })()""")
    tags = p.js("[...document.querySelectorAll('#ws-live .cl-p')].map(li => li.querySelector('.cl-ptags')?.textContent || '')")
    assert tags == ["PREPARED", ""], tags
    p.js("window.__live.store.dispatch({op:'connection', state:'disconnected', at: Date.now()}, 'adapter')")
    time.sleep(0.2)
    head = p.js("document.querySelector('#ws-live [data-adapter]').textContent")
    assert "Disconnected since" in head, head
    p.js("window.__live.store.dispatch({op:'connection', state:'replaying'}, 'adapter')")
    time.sleep(0.2)
    card = p.js("document.querySelector('#ws-live .cl-decision').textContent")
    assert "State unknown until the bridge reports" in card, card
    assert p.js("document.querySelector('#ws-live [data-decide=\"full\"]').disabled")
    p.js("window.__live.destroy(); document.getElementById('ws-live').remove(); true")
    return f"tags {tags}; '{head.strip()[:60]}'"


@check("H-06 a passage about an older version shows that version, hatched, with Show current")
def t_h06(p: Page, url: str):
    p.goto(url)
    p.js(f"(() => {{ const o = {S}.objects['code:handler']; const lines = o.props.lines.slice(); lines.splice(14, 0, '    rec.ts = now()'); {CS}.dispatch({{op:'patch', id:'code:handler', props:{{lines}}}}, 'agent'); }})()")
    p.js(f"{CS}.dispatch({{op:'seek', position:2, beat:0}}, 'human')")
    time.sleep(0.3)
    old = p.js("(() => { const c = document.querySelector('#ws-code [data-obj=\"code:handler\"]'); return [c.classList.contains('is-old'), c.querySelectorAll('.cl-line').length, !!c.querySelector('[data-show-current]')]; })()")
    assert old == [True, 19, True], old
    p.click('#ws-code [data-show-current="code:handler"]')
    time.sleep(0.2)
    assert p.js("document.querySelectorAll('#ws-code [data-obj=\"code:handler\"] .cl-line').length") == 20
    return "version 1 shown hatched; the current version on request"


# --------------------------------------------------------- review retest
N1_SNIPPET = """(() => { const R = clarityApp.run.store, o = R.peek().objects['sim:plate'];
  %s
  R.dispatch({op:'remove', id:'sim:plate'}, 'agent');
  R.dispatch({op:'show', id:'sim:plate', type:'runpreview', props:{title:o.props.title, slot:'left', model:o.props.model, params:{...o.props.params, mesh:120, ranks:16}}}, 'agent');
  R.dispatch({op:'propose', target:'sim:plate', action:'run', summary:'Start the plate with a hole run?'}, 'agent');
  %s
  return true; })()"""


def n1_case(p: Page, url: str, new_card: bool) -> str:
    p.goto(url + "&tab=run")
    p.js("document.querySelector('#ws-run [data-decide=\"full\"]').scrollIntoView({block:'center'}); true")
    time.sleep(0.2)
    pre = "R.dispatch({op:'remove', id:'gate:plate'}, 'agent');" if new_card else ""
    post = "R.dispatch({op:'show', id:'gate:plate-2', type:'decision', props:{title:'Your decision', slot:'left', target:'sim:plate'}}, 'agent');" if new_card else ""
    r = p.js("(() => { const b = document.querySelector('#ws-run [data-decide=\"full\"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
    p.js(N1_SNIPPET % (pre, post))
    p.js("[...document.querySelectorAll('#ws-run [data-decide=\"full\"]')].slice(-1)[0].scrollIntoView({block:'center'}); true")
    # Worst case: the pointer is on the NEW Run full when the press lands 0.15 s after the change.
    r = p.js("(() => { const b = [...document.querySelectorAll('#ws-run [data-decide=\"full\"]')].slice(-1)[0].getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
    time.sleep(0.15)
    under = p.js(f"document.elementFromPoint({r[0]}, {r[1]})?.closest('button')?.dataset.decision || ''")
    assert under == "decision:2", under
    p.call("Input.dispatchMouseEvent", type="mousePressed", x=r[0], y=r[1], button="left", clickCount=1)
    p.call("Input.dispatchMouseEvent", type="mouseReleased", x=r[0], y=r[1], button="left", clickCount=1)
    time.sleep(0.4)
    assert p.js(f"{R}.execution.order.length") == 0, "a run started"
    d2 = p.js(f"{R}.decisions['decision:2']")
    assert d2 and d2["needsAck"] is True and d2["status"] == "pending", d2
    card = p.js("[...document.querySelectorAll('#ws-run .cl-decision')].map(c => c.textContent).join(' ')")
    assert "(was 40)" in card and "The agent changed" in card, card[:300]
    assert p.js("document.querySelector('#ws-run [data-decide=\"full\"]').disabled")
    return "pressed Run full of decision:2 0.15 s after the change; nothing started; it needs acknowledgement; card shows (was 40)"


@check("review N1: remove and re-show under a new card id; a real press 0.15 s later starts nothing")
def t_n1_new(p: Page, url: str):
    return n1_case(p, url, True)


@check("review N1: the same with the card id unchanged")
def t_n1_same(p: Page, url: str):
    return n1_case(p, url, False)


@check("review N6: the re-arm waits until the card can be seen; the acknowledgement waits with it")
def t_n6(p: Page, url: str):
    p.goto(url)
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:16}}, 'agent')")
    time.sleep(1.3)
    p.click("#tab-run")
    time.sleep(0.05)
    st = p.js("[document.querySelector('#ws-run [data-decide=\"full\"]').disabled, document.querySelector('#ws-run [data-ack]').disabled]")
    assert st == [True, True], st
    p.wait("!document.querySelector('#ws-run [data-ack]').disabled", timeout=3, label="ack armed")
    assert p.js("document.querySelector('#ws-run [data-decide=\"full\"]').disabled"), "Run full on before the acknowledgement"
    return "both waited from the moment the tab became visible"


@check("review M17: the acknowledgement is bound at press time; a change between press and release acknowledges nothing new")
def t_m17(p: Page, url: str):
    p.goto(url + "&tab=run&rearm=0")
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:8}}, 'agent')")
    p.wait("document.querySelector('#ws-run [data-ack]') && !document.querySelector('#ws-run [data-ack]').disabled", label="ack button")
    p.js("document.querySelector('#ws-run [data-ack]').scrollIntoView({block:'center'}); true")
    time.sleep(0.1)

    def change():
        p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:16}}, 'agent')")
        time.sleep(0.15)
    press_click(p, "#ws-run [data-ack]", between=change)
    time.sleep(0.3)
    last = p.js(f"{R}.decisions[{R}.decisionOrder.slice(-1)[0]]")
    assert last["acknowledged"] is None and last["config"]["ranks"] == 16, last
    return f"{last['id']} (ranks 16) not acknowledged"


# ------------------------------------------------------- design R1 to R9
@check("design R1: no automatic scroll on first load; tabs and the MOCK note in view (1280x800, 375x740)")
def t_r1(p: Page, url: str):
    out = []
    for w, h, mob in ((1280, 800, False), (375, 740, True)):
        p.viewport(w, h, mob)
        p.goto(url)
        time.sleep(1.0)
        y = p.js("scrollY")
        assert y == 0, (w, y)
        for sel in ("#tab-code", "#tab-run", "[data-mock-note]"):
            r = p.js(f"(() => {{ const b = document.querySelector('{sel}').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }})()")
            assert r, (w, sel)
        out.append(f"{w}x{h} scrollY 0")
    return "; ".join(out)


@check("design R3 R4: safeguards never push the buttons away; acknowledging focuses the status and announces it (1280x800, 375x740)")
def t_r3_r4(p: Page, url: str):
    res = []
    for w, h, mob in ((1280, 800, False), (375, 740, True)):
        p.viewport(w, h, mob)
        p.goto(url + "&tab=run")
        p.js(REC)
        p.click("#ws-run [data-review]")
        time.sleep(0.8)
        top0 = p.js("document.querySelector('#ws-run .cl-choices').getBoundingClientRect().top")
        p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:16}}, 'agent')")
        time.sleep(0.15)
        top1 = p.js("document.querySelector('#ws-run .cl-choices').getBoundingClientRect().top")
        label = p.js("document.querySelector('#ws-run [data-decide=\"full\"]').textContent")
        v = vis(p, "document.querySelector('#ws-run .cl-choices')")
        assert v == "ok", (w, v)
        assert "confirm the change first" in label or "available in a moment" in label, label
        assert p.js("!!document.querySelector('#ws-run .cl-choices [data-ack]')"), "ack not in the choices row"
        assert p.js("!document.querySelector('#ws-run [data-decide=\"cancel\"]').disabled && !document.querySelector('#ws-run [data-decide=\"adjust\"]').disabled"), "cancel or adjust off"
        p.wait("!document.querySelector('#ws-run [data-ack]').disabled", timeout=3, label="ack armed")
        press_click(p, "#ws-run [data-ack]")
        p.wait("document.activeElement && document.activeElement.classList.contains('cl-status')", label="focus on the status line")
        time.sleep(1.0)
        ann = p.js("window.__ann")
        assert any("Change confirmed. Run full and Run smaller trial are on." in a for a in ann), ann
        assert not p.js("document.querySelector('#ws-run [data-decide=\"full\"]').disabled")
        res.append(f"{w}x{h}: row moved {abs(top1 - top0):.0f} px, '{label.strip()}'")
    return "; ".join(res)


@check("design R5: only agent or adapter changes re-arm, only Run full and trial; slider key steps make one change")
def t_r5(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'load', value:300}}, 'human')")
    time.sleep(0.1)
    assert not p.js("document.querySelector('#ws-run [data-decide=\"full\"]').disabled"), "a human change re-armed"
    n0 = p.js(f"{R}.decisionOrder.length")
    p.js("document.querySelector('#ws-run [data-param=\"mesh\"]').focus()")
    for _ in range(3):
        p.key("ArrowRight")
        time.sleep(0.08)
    time.sleep(0.7)
    n1 = p.js(f"{R}.decisionOrder.length")
    assert n1 == n0 + 1, (n0, n1)
    assert p.js(f"{R}.objects['sim:plate'].props.params.mesh") == 70
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:8}}, 'agent')")
    time.sleep(0.1)
    st = p.js("['full','trial','adjust','cancel'].map(c => document.querySelector('#ws-run [data-decide=\"' + c + '\"]').disabled)")
    assert st == [True, True, False, False], st
    return f"3 key steps made 1 new decision; after an agent change full, trial, adjust, cancel disabled = {st}"


@check("design R6: playback never moves the page; a step the person takes brings the scene focus and code line into view")
def t_r6(p: Page, url: str):
    p.goto(url)
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=2, y=2)  # the pointer rests outside the scene
    p.js("scrollTo(0, 900); true")
    time.sleep(0.2)
    y0 = p.js("scrollY")
    p.js(f"{CS}.dispatch({{op:'play'}}, 'human')")
    time.sleep(2.0)
    assert p.js("scrollY") == y0, "page moved during playback"
    p.js(f"{CS}.dispatch({{op:'pause'}}, 'human')")
    p.js("document.querySelector('#ws-code [data-pb=\"next\"]').click(); true")
    time.sleep(1.2)
    line = p.js("(() => { const l = document.querySelector('#ws-code .cl-line.is-cued'); if (!l) return 'no line'; const b = l.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight ? 'ok' : 'outside ' + JSON.stringify([Math.round(b.top), Math.round(b.bottom), innerHeight, scrollY, l.textContent.slice(0, 30), clarityApp.code.store.peek().playback]); })()")
    scene = p.js("(() => { const b = document.querySelector('#ws-code .cl-scene').getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight ? 'ok' : 'outside'; })()")
    assert line == "ok" and scene == "ok", (line, scene)
    return f"held at scrollY {y0} while playing; the stepped focus came into view"


@check("design R7 R8: narrow composer chips collapse to a summary; Review tucks the sticky explanation away (375x740)")
def t_r7_r8(p: Page, url: str):
    p.viewport(375, 740, True)
    p.goto(url)
    p.js(f"{CS}.dispatch({{op:'select', ids:['code:handler#transform']}}, 'human'); {CS}.dispatch({{op:'suggest', ids:['code:handler#save']}}, 'agent')")
    time.sleep(0.2)
    txt = p.js("document.querySelector('#ws-code .cl-attach').textContent.trim()")
    assert txt.startswith("1 attached, 1 suggested"), txt
    h = p.js("document.querySelector('#ws-code .cl-composer').getBoundingClientRect().height")
    p.click("#ws-code [data-review]")
    time.sleep(0.8)
    tucked = p.js("document.querySelector('#ws-run .cl-convo').classList.contains('is-tucked')")
    v = vis(p, "document.querySelector('#ws-run .cl-choices')")
    assert tucked and v == "ok", (tucked, v)
    return f"composer {h:.0f} px with '{txt}'; choices row {v}"


@check("design R9: linked chip says 'mesh 40, now 60'; one run id everywhere; tab shows decision and run; run config visible")
def t_r9(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.click('[data-ref="sim:plate"]')
    p.click("#ws-run textarea")
    p.type("what does this cost?")
    p.key("Enter")
    p.wait(f"{R}.conversation.passages.some(x => x.source === 'agent' && x.about.some(a => a.deps))", label="reply with a dependency")
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'mesh', value:60}}, 'human')")
    pid = p.js(f"{R}.conversation.passages.find(x => x.source === 'agent' && x.about.some(a => a.deps)).id")
    p.js(f"{RS}.dispatch({{op:'read', passage:'{pid}'}}, 'human')")
    time.sleep(0.2)
    chips = p.js("[...document.querySelectorAll('#ws-run .cl-refs .cl-chip')].map(c => c.textContent)")
    assert any("mesh 40, now 60" in c for c in chips), chips
    p.js(f"(() => {{ const d = {R}.decisions[{R}.decisionOrder.slice(-1)[0]]; {RS}.dispatch({{op:'decide', decision:d.id, choice:'full', configHash:d.configHash}}, 'human'); clarityApp.run.adapter.requestRun(d.id); }})()")
    p.wait(f"{R}.execution.order.length === 1")
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'load', value:300}}, 'human'); {RS}.dispatch({{op:'propose', target:'sim:plate', action:'run'}}, 'human')")
    time.sleep(0.3)
    tab = p.js("document.querySelector('#tab-run').textContent")
    assert "decision waiting" in tab and "run mock-1" in tab, tab
    now = p.js("document.querySelector('#ws-run .cl-now').textContent")
    head = p.js("document.querySelector('#ws-run .cl-runhead').textContent")
    cfg = p.js("document.querySelector('#ws-run .cl-runcfg').textContent")
    assert "mock-1" in now and "mock-1" in head and "This run uses" in cfg, (now, head, cfg)
    return f"chip '{[c for c in chips if 'now 60' in c][0].strip()}'; tab '{tab}'"


# ------------------------------------------------------------- screenshots
def screenshots(p: Page, url: str) -> list[str]:
    """Key frames of both examples and the three required viewport sizes."""
    out = []
    p.call("Emulation.setEmulatedMedia", features=[])
    for w, h, mob in ((1920, 1080, False), (1366, 768, False), (375, 740, True)):
        p.viewport(w, h, mob)
        for tab, name in (("", "code"), ("&tab=run", "sim")):
            p.goto(url + tab)
            time.sleep(0.8)
            out.append(str(p.shot(f"{w}x{h}-{name}-start.png")))
    p.viewport(1366, 768)
    frames = [
        ("", "code-1-validate", "clarityApp.code", 1, 1),
        ("", "code-2-inside-transform", "clarityApp.code", 2, 2),
        ("", "code-3-compare-preview", "clarityApp.code", 4, 1),
        ("&tab=run", "sim-1-loads", "clarityApp.run", 1, 1),
        ("&tab=run", "sim-2-hot-point", "clarityApp.run", 2, 1),
        ("&tab=run", "sim-3-return-mapping", "clarityApp.run", 4, 3),
    ]
    for tab, name, ws, pos, beat in frames:
        p.goto(url + tab)
        p.js(f"{ws}.store.dispatch({{op:'seek', position:{pos}, beat:{beat}}}, 'human')")
        time.sleep(1.6)
        p.js(f"(() => {{ const s = document.querySelector('{'#ws-run' if 'run' in ws else '#ws-code'} .cl-stage'); scrollTo(0, Math.max(0, s.getBoundingClientRect().top + scrollY - 70)); return true; }})()")
        time.sleep(0.3)
        out.append(str(p.shot(f"frame-{name}.png")))
    p.goto(url + "&tab=run")
    p.click('#ws-run [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1 && {R}.execution.runs[{R}.execution.order[0]].frames.length >= 12", timeout=10)
    p.js(f"{RS}.dispatch({{op:'seek', position:2, beat:0}}, 'human')")
    time.sleep(1.2)
    p.js("(() => { const s = document.querySelector('#ws-run .cl-stage'); scrollTo(0, Math.max(0, s.getBoundingClientRect().top + scrollY - 70)); return true; })()")
    time.sleep(0.2)
    out.append(str(p.shot("frame-sim-4-mock-run.png")))
    return out


ALL_CHECKS = [t_unit, t_offline, t_h01_mock, t_scene_highlight, t_sim_scene, t_step_code, t_step_sim, t_run, t_timeline, t_goback,
              t_d01, t_d11, t_d12, t_quiet, t_reduced, t_d16, t_plan, t_select_ask, t_r2, t_s04_s05, t_m07, t_s06, t_s08, t_s10, t_s11,
              t_keyboard, t_live_flags, t_h06, t_n1_new, t_n1_same, t_n6, t_m17, t_r1, t_r3_r4, t_r5, t_r6, t_r7_r8, t_r9]

def find_browser(arg: str | None) -> str:
    for c in ([arg] if arg else []) + CANDIDATES:
        if c and Path(c).exists():
            return c
    raise SystemExit("No Chrome or Edge found. Pass --browser PATH.")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser")
    ap.add_argument("--keep-profile", action="store_true")
    ap.add_argument("--against", help="directory of an older dist/ to run this suite against")
    ap.add_argument("--only", help="comma separated substrings; run only checks whose name contains one (unit tests always run)")
    args = ap.parse_args()
    dist = Path(args.against).resolve() if args.against else DIST
    for name in ("clarity.html", "clarity-library.js") if args.against else ("clarity.html", "unit-tests.html"):
        if not (dist / name).exists():
            raise SystemExit(f"{dist / name} missing. Run: python -I -B build.py")
    exe = find_browser(args.browser)
    profile = Path(tempfile.mkdtemp(prefix="clarity-cdp-"))
    if args.against:
        SHOTS[0] = False
        spec = importlib.util.spec_from_file_location("clarity_build", ROOT / "build.py")
        build = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(build)
        unit = profile / "unit-against.html"
        unit.write_text(build.page("Clarity unit tests against an older build",
                                   "body{font:14px system-ui;margin:20px} .fail{color:#a04a41} .pass{color:#1f6f6b}",
                                   "<h1>Clarity unit tests</h1><pre id=\"out\">running</pre>",
                                   [(dist / "clarity-library.js").read_text(encoding="utf-8"),
                                    (ROOT / "examples" / "examples.js").read_text(encoding="utf-8"),
                                    (ROOT / "tests" / "unit-tests.js").read_text(encoding="utf-8")]), encoding="utf-8")
        UNIT_URL[0] = unit.as_uri()
    proc = subprocess.Popen([exe, "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
                             f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
                             "--disable-extensions", "--disable-background-networking", "--disable-sync",
                             "--window-size=1280,800", "about:blank"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        port_file = profile / "DevToolsActivePort"
        port = 0
        for _ in range(200):
            try:
                port = int(port_file.read_text().split()[0])
                break
            except (OSError, ValueError, IndexError):  # not written yet, or still locked by the browser
                time.sleep(0.05)
        version = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=10))
        targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10))
        page_target = next(t for t in targets if t["type"] == "page")
        page = Page(page_target["webSocketDebuggerUrl"])
        page.viewport(1280, 800)
        url = (dist / "clarity.html").as_uri() + "?fast"
        print(f"Browser: {exe}\nVersion: {version.get('Browser')}\nPage: {url}\n")
        for fn in ALL_CHECKS:
            if args.only and fn is not t_unit and not any(k.strip() in CHECK_NAMES[fn.__name__] for k in args.only.split(",")):
                continue
            page.viewport(1280, 800)
            fn(page, url)
        if not args.only and SHOTS[0]:
            shots = screenshots(page, url)
            print("Screenshots:\n  " + "\n  ".join(shots))
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        if not args.keep_profile:
            shutil.rmtree(profile, ignore_errors=True)
    failed = 0
    for name, ok, detail in RESULTS:
        failed += not ok
        print(f"{'PASS' if ok else 'FAIL'}  {name}\n      {detail}")
    print(f"\n{len(RESULTS) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
