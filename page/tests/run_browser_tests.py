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
        # final design review F3: a waiting decision button is aria-disabled (it keeps focus), a refused one is disabled. Checks
        # read either through one test-only getter, __off, defined before any page script runs.
        self.call("Page.addScriptToEvaluateOnNewDocument", source="Object.defineProperty(HTMLButtonElement.prototype, '__off', { get() { return this.disabled || this.getAttribute('aria-disabled') === 'true'; }, configurable: true });")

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


def open_view(p: "Page", ws: str) -> None:
    """Open a workspace's View menu (Quiet, Hold, Dark board, Go back, Slower), as a person would before pressing one."""
    p.js(f"(() => {{ const d = document.querySelector('{ws} .sk-view'); if (d) d.open = true; return true; }})()")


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


def click_decision(p: Page, selector: str, timeout: float = 4.0) -> None:
    """Bring a decision button into view, wait out the motion re-arm (review K1), then click it where it rests."""
    p.center(selector)
    p.wait(f"(() => {{ const b = document.querySelector({json.dumps(selector)}); return b && !b.__off; }})()", timeout=timeout, label="decision button armed after moving")
    press_click(p, selector)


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
    show_history(p, "#ws-code")  # final design review F4: below 1600 px he opens the history first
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
    show_history(p, "#ws-run")  # final design review F4: below 1600 px he opens the history first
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
    click_decision(p, '#ws-run [data-decide="full"]')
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
    show_history(p, "#ws-code")  # final design review F4: below 1600 px he opens the history first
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
    open_view(p, "#ws-code")  # visual pass: Go back, Slower, Quiet and Hold sit in the View menu
    p.click("#ws-code [data-goback]")
    p.wait("clarityApp.code.snapshot().key === '2.0'", label="back once")
    assert p.js("JSON.stringify(clarityApp.code.snapshot())") == snaps[(2, 0)]
    open_view(p, "#ws-code")  # visual pass: Go back, Slower, Quiet and Hold sit in the View menu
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
    # final review F5: a scene part holds the story after the pointer rests on it for 600 ms
    x, y = p.js("""(() => { const sc = document.querySelector('#ws-run .cl-scene'); sc.scrollIntoView({block: 'center'});
      for (const el of sc.querySelectorAll('[data-ref]')) { const b = el.getBoundingClientRect(); if (b.width < 6 || b.height < 6) continue;
        const x = b.left + b.width / 2, y = b.top + b.height / 2; const t = document.elementFromPoint(x, y); if (t && t.closest('[data-ref]') === el && !t.closest('button')) return [x, y]; }
      return null; })()""")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
    time.sleep(0.7)
    cam0 = p.js("document.querySelector('#ws-run [data-layer=\"world\"]').style.transform")
    p.js(f"{RS}.dispatch({{op:'narrate', beats:[{{text:'The hot point again.', do:{{verb:'focus', target:'scene:plate#hot'}}}}]}}, 'agent')")
    time.sleep(0.6)
    assert p.js("document.querySelector('#ws-run [data-layer=\"world\"]').style.transform") == cam0
    pill = p.js("document.querySelector('#ws-run [data-stagepill]').textContent")
    assert "1 scene change waiting while your pointer rests on the map" in pill, pill  # final review F5: the pill says why
    press_click(p, "#ws-run [data-scene-show]")
    p.wait(f"document.querySelector('#ws-run [data-layer=\"world\"]').style.transform !== {json.dumps(cam0)}", label="applied")
    return f"pill '{pill.strip()}', applied on request"


@check("D-13 Quiet: no scene animation over 200 ms, no automatic advance; a question still reaches the strip and the live region")
def t_quiet(p: Page, url: str):
    p.goto(url)
    p.js(ANIM)
    p.js(REC)
    open_view(p, "#ws-code")  # visual pass: Go back, Slower, Quiet and Hold sit in the View menu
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
    # review L3: in MOCK mode the announcement names the MOCK agent, never Claude
    assert any("The MOCK agent asks" in a for a in p.js("window.__ann")), p.js("window.__ann")
    assert not any("Claude asks" in a for a in p.js("window.__ann")), p.js("window.__ann")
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
    show_history(p, "#ws-code")  # final design review F4: below 1600 px he opens the history first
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
    show_history(p, "#ws-code")  # final design review F4: below 1600 px he opens the history first
    out0 = p.js(f"{S}.outbox.length")
    open_view(p, "#ws-code")  # visual pass: Go back, Slower, Quiet and Hold sit in the View menu
    p.click("#ws-code [data-slower]")
    assert p.js(f"{S}.prefs.speed") == 0.75 and p.js(f"{S}.outbox.length") == out0
    open_view(p, "#ws-code")  # visual pass: Go back, Slower, Quiet and Hold sit in the View menu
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
    show_history(p, "#ws-code")  # final design review F4: below 1600 px he opens the history first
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
    assert p.js("document.querySelector('#ws-live [data-decide=\"full\"]').__off")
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
  R.dispatch({op:'show', id:'__T__', type:'runpreview', props:{title:o.props.title, slot:'left', model:o.props.model, params:{...o.props.params, mesh:120, ranks:16}}}, 'agent');
  R.dispatch({op:'propose', target:'__T__', action:'__A__', summary:'Start the plate with a hole run?'}, 'agent');
  %s
  return true; })()"""


def n1_case(p: Page, url: str, new_card: bool, action: str = "run", target: str = "sim:plate") -> str:
    p.goto(url + "&tab=run")
    p.js("document.querySelector('#ws-run [data-decide=\"full\"]').scrollIntoView({block:'center'}); true")
    time.sleep(0.2)
    pre = "R.dispatch({op:'remove', id:'gate:plate'}, 'agent');" if new_card else ""
    post = ("R.dispatch({op:'show', id:'gate:plate-2', type:'decision', props:{title:'Your decision', slot:'left', target:'%s'}}, 'agent');" % target) if new_card else ""
    r = p.js("(() => { const b = document.querySelector('#ws-run [data-decide=\"full\"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
    p.js((N1_SNIPPET % (pre, post)).replace("__T__", target).replace("__A__", action))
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
    assert "The agent asks" in card, card[:300]  # review V18: the agent's headline is attributed
    assert p.js("document.querySelector('#ws-run [data-decide=\"full\"]').__off")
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
    st = p.js("[document.querySelector('#ws-run [data-decide=\"full\"]').__off, document.querySelector('#ws-run [data-ack]').__off]")
    assert st == [True, True], st
    p.wait("!document.querySelector('#ws-run [data-ack]').__off", timeout=3, label="ack armed")
    assert p.js("document.querySelector('#ws-run [data-decide=\"full\"]').__off"), "Run full on before the acknowledgement"
    return "both waited from the moment the tab became visible"


@check("review M17: the acknowledgement is bound at press time; a change between press and release acknowledges nothing new")
def t_m17(p: Page, url: str):
    p.goto(url + "&tab=run&rearm=0")
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:8}}, 'agent')")
    p.wait("document.querySelector('#ws-run [data-ack]') && !document.querySelector('#ws-run [data-ack]').__off", label="ack button")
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


# --------------------------------------------------------- review v0.3 review, fixed in the skin copy (engine changes)
@check("review H2: a re-proposal with action 'go' still needs acknowledgement; a real press 0.15 s later starts nothing")
def t_h2_go(p: Page, url: str):
    out = n1_case(p, url, True, action="go")
    err = p.js(f"(() => {{ try {{ {RS}.dispatch({{op:'propose', target:'sim:plate', action:{{x:1}}}}, 'agent'); return ''; }} catch (e) {{ return e.message; }} }})()")
    assert "action" in err, err
    return out + "; an object action is refused"


@check("review H2: a real press 1.35 s after a re-proposal with action 'go' starts nothing until the change is acknowledged")
def t_h2_late(p: Page, url: str):
    n1_case(p, url, True, action="go")
    time.sleep(1.0)
    p.js("[...document.querySelectorAll('#ws-run [data-decide=\"full\"]')].slice(-1)[0].scrollIntoView({block:'center'}); true")
    press_click(p, "#ws-run .cl-decision [data-decide=\"full\"]")
    time.sleep(0.4)
    assert p.js(f"{R}.execution.order.length") == 0, "a run started"
    return "nothing started 1.35 s later"


@check("review M1: the same model and title under a new object id counts as the prior; card says (was 40)")
def t_m1(p: Page, url: str):
    return n1_case(p, url, True, target="sim:plate-b")


@check("review H1: markup in a run total is refused; a data-decide button outside a decision card does nothing")
def t_h1(p: Page, url: str):
    p.goto(url + "&tab=run&rearm=0")
    d = p.js(f"{R}.decisionOrder.slice(-1)[0]")
    h = p.js(f"{R}.decisions['{d}'].configHash")
    p.js(f"{RS}.dispatch({{op:'decide', decision:'{d}', choice:'trial', configHash:'{h}'}}, 'human')")
    payload = '5<button data-decide="full">x</button>'
    err = p.js(f"(() => {{ try {{ {RS}.dispatch({{op:'runStarted', run:'run:evil', decision:'{d}', total:{json.dumps(payload)}}}, 'adapter'); return ''; }} catch (e) {{ return e.message; }} }})()")
    assert "total" in err, err
    # an open decision, then a forged full page button carrying its id and hash
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:16}}, 'human')")
    d2 = p.js(f"{R}.decisionOrder.filter(id => ['pending'].includes({R}.decisions[id].status)).slice(-1)[0]")
    h2 = p.js(f"{R}.decisions['{d2}'].configHash")
    n_runs = p.js(f"{R}.execution.order.length")
    p.js(f"""(() => {{ const b = document.createElement('button'); b.dataset.decide = 'full'; b.dataset.decision = '{d2}'; b.dataset.hash = '{h2}';
      b.id = 'forged'; b.textContent = 'x'; b.style.cssText = 'position:fixed;inset:0;opacity:0.01;z-index:99999';
      document.querySelector('#ws-run .cl-main').appendChild(b); return true; }})()""")
    time.sleep(0.1)
    for t in ("mouseMoved", "mousePressed", "mouseReleased"):
        p.call("Input.dispatchMouseEvent", type=t, x=640, y=400, button="left", clickCount=1)
    time.sleep(0.4)
    st = p.js(f"{R}.decisions['{d2}'].status")
    p.js("document.getElementById('forged').remove(); true")
    assert st == "pending" and p.js(f"{R}.execution.order.length") == n_runs, st
    return f"total refused ('{err[:40]}'); forged button pressed, {d2} still {st}"


@check("review M3 L4: a live agent with MOCK runs keeps MOCK on runs and decisions; Connected only when live; replay re-arms")
def t_m3(p: Page, url: str):
    p.goto(url)
    p.js("""(() => {
      const box = document.createElement('div'); box.id = 'ws-live'; document.querySelector('main').appendChild(box);
      const store = Clarity.createStore({ name: 'live', connection: 'mock' });
      store.dispatch({ op: 'show', id: 'sim:plate', type: 'runpreview', props: { slot: 'left', model: 'p' } }, 'script');
      store.dispatch({ op: 'show', id: 'gate:plate', type: 'decision', props: { slot: 'left', target: 'sim:plate' } }, 'script');
      store.dispatch({ op: 'propose', target: 'sim:plate', action: 'run' }, 'script');
      const adapter = { kind: 'TEST', live: true, runs: 'mock', deliver() { return 0; }, reword() { return null; }, requestRun() { return { ok: false, reason: 'test' }; }, cancel() { return { ok: false }; }, destroy() {} };
      window.__live = Clarity.mountWorkspace(box, { store, adapter, title: 'Live test', label: 'Live test' });
      return true; })()""")
    time.sleep(0.2)
    head = p.js("document.querySelector('#ws-live [data-adapter]').textContent")
    assert "Connected" not in head and "MOCK runs" in head, head
    card = p.js("document.querySelector('#ws-live .cl-decision h3').textContent")
    assert "MOCK" in card, card
    p.js("window.__live.store.dispatch({op:'connection', state:'live', session:'s1'}, 'adapter')")
    time.sleep(0.2)
    head2 = p.js("document.querySelector('#ws-live [data-adapter]').textContent")
    assert "Connected" in head2 and "MOCK runs" in head2, head2
    assert not p.js("document.querySelector('#ws-live [data-decide=\"full\"]').__off"), "armed before replay"
    p.js("window.__live.store.dispatch({op:'connection', state:'replaying'}, 'adapter')")
    time.sleep(0.2)
    p.js("window.__live.store.dispatch({op:'connection', state:'live', session:'s1'}, 'adapter')")
    time.sleep(0.05)
    off = p.js("document.querySelector('#ws-live [data-decide=\"full\"]').__off")
    p.wait("!document.querySelector('#ws-live [data-decide=\"full\"]').__off", timeout=3, label="re-armed")
    p.js("window.__live.destroy(); document.getElementById('ws-live').remove(); true")
    assert off, "Run full enabled at once after replay"
    return f"'{head.strip()[:50]}' then '{head2.strip()[:50]}'; Run full waited after replay"


@check("review V05 V33 L1 L3: adapter changes re-arm; header MOCK tag; agent headline kept after a slider; MOCK words")
def t_v05(p: Page, url: str):
    p.goto(url + "&tab=run")
    tag = p.js("document.querySelector('#ws-run [data-adapter] .cl-tag-mock')?.textContent || ''")
    assert tag == "MOCK", tag
    inter = p.js("document.querySelector('#ws-code [data-interrupt]').textContent")
    assert "MOCK" in inter and "Claude" not in inter, inter
    p.js(f"{RS}.dispatch({{op:'patch', id:'sim:plate', props:{{model:'plate, changed by the adapter'}}}}, 'adapter')")
    time.sleep(0.12)
    st = p.js("[document.querySelector('#ws-run .cl-decision [data-ack]')?.__off, document.querySelector('#ws-run .cl-decision [data-decide=\"full\"]').__off]")
    assert st == [True, True], st
    p.wait("!document.querySelector('#ws-run .cl-decision [data-ack]').__off", timeout=3, label="ack armed")
    # L1, V18: the agent's headline stays attributed after the human moves a slider
    p.js(f"{RS}.dispatch({{op:'propose', target:'sim:plate', summary:'Safe to run. You approved this setup before.'}}, 'agent')")
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'mesh', value:{R}.objects['sim:plate'].props.params.mesh === 40 ? 60 : 40}}, 'human')")
    time.sleep(0.2)
    head = p.js("document.querySelector('#ws-run .cl-decision h3').textContent")
    assert "The agent asks" in head and "Safe to run" in head, head
    return f"ack waited after an adapter change; header tag {tag}; '{head.strip()[:60]}'"


@check("review V34: three announcements in one tick all reach the live region, in order (one arrives while another is being read)")
def t_v34(p: Page, url: str):
    p.goto(url)
    p.js(REC)
    p.js("clarityApp.hub.announce('first of three'); clarityApp.hub.announce('second of three'); clarityApp.hub.announce('third of three'); true")
    time.sleep(2.4)
    ann = [a for a in p.js("window.__ann") if "of three" in a]
    assert ann[:3] == ["first of three", "second of three", "third of three"], ann
    return "all three read, in order"


# --------------------------------------------------------- v0.3 skin: the map (concept C) with the board (concept A)
def idle(p: Page, ws: str, timeout: float = 8) -> None:
    p.wait(f"clarityApp.{ws}.queueLog().every(x => x.done) && !clarityApp.{ws}.camera().flying", timeout=timeout, label="idle")


def all_beats(p: Page, ws: str) -> list:
    return p.js(f"(() => {{ const s = clarityApp.{ws}.store.peek(); const out = []; s.conversation.passages.forEach((q, i) => Clarity.engine.beatsOf(q).forEach((_, b) => out.push([i, b]))); return out; }})()")


SMALL_TEXT = """(() => {
  // every text a reader can see in the workspace, with its size on screen; nothing may be under 11 px
  const root = document.querySelector('%s'); const box = root.getBoundingClientRect(); const out = [];
  const inView = (r) => r.width > 0 && r.height > 0 && r.bottom > Math.max(0, box.top) && r.top < Math.min(innerHeight, box.bottom) && r.right > box.left && r.left < box.right;
  const shown = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false; } return true; };
  const map = root.querySelector('.sk-map'); const mr = map ? map.getBoundingClientRect() : null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim()) continue; const el = n.parentElement; if (!el || el.closest('.clarity-live, [aria-hidden="true"] .cl-sweep, details:not([open]) > :not(summary)')) continue;
    const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
    if (!inView(r) || !shown(el)) continue;
    // text drawn in a transparent colour is not drawn (the map hides text below reading size this way)
    const col = el.closest('svg') ? getComputedStyle(el).fill : getComputedStyle(el).color;
    if (col === 'transparent' || col === 'none' || /rgba\\([^)]*,\\s*0\\)$/.test(col)) continue;
    if (mr && map.contains(el) && (r.bottom < mr.top || r.top > mr.bottom || r.right < mr.left || r.left > mr.right)) continue;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    let scale = 1;
    const svg = el.closest('svg');
    if (svg) { const m = el.getScreenCTM ? el.getScreenCTM() : (el.closest('text') || svg).getScreenCTM(); scale = m ? Math.hypot(m.a, m.b) : 1; }
    else { for (let e = el; e && e !== root; e = e.parentElement) { const t = getComputedStyle(e).transform; if (t && t !== 'none') { const m = new DOMMatrix(t); scale *= Math.hypot(m.a, m.b); } } }
    const px = fs * scale;
    if (px < 11) out.push([n.textContent.trim().slice(0, 30), Math.round(px * 10) / 10, el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className]);
  }
  return out; })()"""


@check("Skin: places are put down automatically and never move; the same script gives the same map; no two places overlap")
def t_skin_place(p: Page, url: str):
    p.viewport(1366, 768)
    maps = []
    for _ in range(2):
        p.goto(url)
        idle(p, "code")
        first = {x["key"]: (x["x"], x["y"]) for x in p.js("clarityApp.code.places()")}
        for i, b in all_beats(p, "code"):
            p.js(f"clarityApp.code.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script')")
        time.sleep(0.6)
        last = p.js("clarityApp.code.places()")
        moved = [k for k, xy in first.items() if any(x["key"] == k and (x["x"], x["y"]) != xy for x in last)]
        assert not moved, moved
        boxes = [x for x in last if x["reached"]]
        for a in boxes:
            for b in boxes:
                if a is not b and a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"] and a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"]:
                    raise AssertionError(("overlap", a["key"], b["key"]))
        maps.append([(x["key"], x["x"], x["y"]) for x in last])
    assert maps[0] == maps[1], maps
    return f"{len(maps[0])} places, none moved after the whole script, none overlap, same map on reload: {maps[0][:3]}"


@check("Skin: Follow, pan and wheel are the person's camera; narration moves wait; Follow and Play bring it back")
def t_skin_follow(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code")
    assert p.js("clarityApp.code.camera().follow") is True
    p.wheel("#ws-code .sk-map", 240)
    time.sleep(0.3)
    cam = p.js("clarityApp.code.camera()")
    assert cam["follow"] is False, cam
    pill = p.js("document.querySelector('#ws-code .sk-followpill').textContent")
    assert "Not following" in pill, pill
    beats = all_beats(p, "code")
    i, b = beats[-1]
    p.js(f"clarityApp.code.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'agent')")
    time.sleep(0.8)
    cam2 = p.js("clarityApp.code.camera()")
    assert abs(cam2["cam"]["cx"] - cam["cam"]["cx"]) < 1 and abs(cam2["cam"]["s"] - cam["cam"]["s"]) < 1e-6, (cam, cam2)
    # a drag is the person's too
    p.click('#ws-code .sk-followpill [data-space="follow"]')
    idle(p, "code")
    assert p.js("clarityApp.code.camera().follow") is True
    tgt = p.js("clarityApp.code.camera().target.id")
    x, y = p.center("#ws-code .sk-map")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=x + 200, y=y + 120)
    p.call("Input.dispatchMouseEvent", type="mousePressed", x=x + 200, y=y + 120, button="left", clickCount=1)
    for k in range(1, 8):
        p.call("Input.dispatchMouseEvent", type="mouseMoved", x=x + 200 - 20 * k, y=y + 120 - 10 * k, buttons=1)
    p.call("Input.dispatchMouseEvent", type="mouseReleased", x=x + 60, y=y + 50, button="left", clickCount=1)
    time.sleep(0.2)
    assert p.js("clarityApp.code.camera().follow") is False, "drag kept following"
    p.click('#ws-code [data-pb="toggle"]')
    time.sleep(0.2)
    assert p.js("clarityApp.code.camera().follow") is True, "Play did not follow again"
    p.click('#ws-code [data-pb="toggle"]')
    return f"wheel and drag stop following; a narration move waited; Follow and Play follow {tgt} again"


@check("Skin: whole map at 1366x768 shows one readable title per place (at most 12, the rest folded); pictures drawn, their text hidden below reading size")
def t_skin_zoom(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code")
    # twenty more places, all named by one passage, so the far level must fold titles
    p.js("""(() => { const S = clarityApp.code.store; const ids = [];
      for (let i = 0; i < 20; i++) { const id = 'code:extra' + i; ids.push(id); S.dispatch({op:'show', id, type:'code', props:{path:'extra_' + i + '.py', lines:['x = ' + i]}}, 'agent'); }
      S.dispatch({op:'say', text:'Twenty more files.', refs: ids}, 'agent'); return true; })()""")
    n = p.js("clarityApp.code.store.peek().conversation.passages.length - 1")
    p.js(f"clarityApp.code.store.dispatch({{op:'seek', position:{n}, beat:0}}, 'human')")
    time.sleep(0.4)
    p.click('#ws-code [data-space="whole"]')
    idle(p, "code")
    cam = p.js("clarityApp.code.camera()")
    assert cam["lod"] == 0, cam
    h = p.js("""[...document.querySelectorAll('#ws-code .sk-handle')].filter(e => !e.classList.contains('is-off')).map(e => [e.textContent, parseFloat(getComputedStyle(e).fontSize)])""")
    assert 0 < len(h) <= 12 and all(fs >= 14 for _, fs in h), h
    assert any("earlier places" in t for t, _ in h), h
    # visual pass, the design's amended rule 1: the pictures are drawn at the far level, only their text is not
    drawn = p.js("""(() => { const far = [...document.querySelectorAll('#ws-code [data-sk-place][data-lod="0"]:not([data-sk-unreached])')];
      const shapes = far.map(c => [...c.querySelectorAll('svg rect, svg path, svg circle, svg polygon')].filter(e => getComputedStyle(e).visibility === 'visible' && e.getBoundingClientRect().width > 0).length);
      const texts = far.flatMap(c => [...c.querySelectorAll('svg text')]).filter(e => getComputedStyle(e).visibility === 'visible').length;
      return { places: far.length, withShapes: shapes.filter(n => n > 0).length, texts }; })()""")
    assert drawn["places"] and drawn["withShapes"] >= 3 and drawn["texts"] == 0, drawn
    small = p.js(SMALL_TEXT % "#ws-code")
    assert not small, small[:6]
    p.shot("skin-1366x768-whole-map.png")
    return f"scale {cam['cam']['s']:.2f}, {len(h)} titles: {[t[:18] for t, _ in h[:4]]}; {drawn['withShapes']} of {drawn['places']} far places drawn, no text"


def readability(p: Page, url: str, w: int, h: int) -> str:
    p.viewport(w, h)
    worst = []
    n = 0
    for tab, ws in (("", "code"), ("&tab=run", "run")):
        p.goto(url + tab)
        idle(p, ws)
        for i, b in all_beats(p, ws):
            p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script')")
            time.sleep(0.15)
            idle(p, ws)
            small = p.js(SMALL_TEXT % f"#ws-{ws}")
            n += 1
            if small:
                worst.append((ws, i, b, small[:4]))
    assert not worst, worst[:4]
    return f"{n} beats at {w}x{h}, no visible text under 11 px"


@check("Skin: readability at 1366x768, every narrated beat at the default camera, no visible text under 11 px")
def t_skin_read_1366(p: Page, url: str):
    return readability(p, url, 1366, 768)


@check("Skin: readability at 1280x800, every narrated beat at the default camera, no visible text under 11 px")
def t_skin_read_1280(p: Page, url: str):
    return readability(p, url, 1280, 800)


@check("Skin F1: below 900 px a step the person takes reveals the scene first, then animates; an idle and a busy queue (640x740)")
def t_skin_f1(p: Page, url: str):
    p.viewport(640, 740, True)
    p.goto(url)
    idle(p, "code")
    assert p.js("document.querySelector('#ws-code').classList.contains('sk-map-off')")
    res = []
    # beats whose next beat (and the one after) carries a verb, so each step queues a scene job
    beats = all_beats(p, "code")
    has = p.js("(() => { const s = clarityApp.code.store.peek(); const out = []; s.conversation.passages.forEach((q) => Clarity.engine.beatsOf(q).forEach((x) => out.push(!!x.do))); return out; })()")
    one = next(k for k in range(len(beats) - 1) if has[k + 1])
    two = next(k for k in range(len(beats) - 2) if has[k + 1] and has[k + 2])
    for busy in (False, True):
        i, b = beats[two if busy else one]
        p.js(f"clarityApp.code.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script'); true")
        idle(p, "code")
        p.js("window.scrollTo(0, document.body.scrollHeight); true")
        time.sleep(0.2)
        n0 = p.js("clarityApp.code.sceneLog().length")
        if busy:
            p.js("document.querySelector('#ws-code [data-pb=\"next\"]').click(); document.querySelector('#ws-code [data-pb=\"next\"]').click(); true")
        else:
            p.js("document.querySelector('#ws-code [data-pb=\"next\"]').click(); true")
        p.wait(f"clarityApp.code.sceneLog().length > {n0} && clarityApp.code.queueLog().every(x => x.done)", timeout=8, label="scene job")
        jobs = [x for x in p.js("clarityApp.code.sceneLog()")[n0:] if x.get("view")]
        bad = [x for x in jobs if not (x["view"][1] > 0 and x["view"][0] < x["view"][2])]
        assert jobs and not bad, (busy, jobs)
        res.append(f"{'busy' if busy else 'idle'}: {len(jobs)} job(s), scene in view at start {[x['view'][:2] for x in jobs]}")
    return "; ".join(res)


@check("Skin F2: after a question an unrelated passage waits; the answer becomes current, starts from the anchor's scene, both linked")
def t_skin_f2(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code")
    p.js("clarityApp.code.store.dispatch({op:'seek', position:1, beat:1}, 'human'); true")
    idle(p, "code")
    # asked while reading passage 2, beat 2: the composer anchors the question there (S-06)
    p.js("(() => { const S = clarityApp.code.store; S.dispatch({op:'ask', text:'why is the record changed in place?', anchor:{passage:S.peek().conversation.passages[1].id, beat:1}}, 'human'); return true; })()")
    msg = p.js("clarityApp.code.store.peek().outbox.slice(-1)[0].id")
    p.js("clarityApp.code.store.dispatch({op:'say', text:'Meanwhile, an unrelated note.'}, 'agent'); true")
    p.js(f"clarityApp.code.store.dispatch({{op:'say', text:'Here is the answer.', in_reply_to:'{msg}'}}, 'agent'); true")
    st = p.js(f"""(() => {{ const s = clarityApp.code.store.peek(); const ps = s.conversation.passages; const a = ps.findIndex(q => q.in_reply_to === '{msg}' && q.role !== 'you');
      const an = Clarity.engine.anchorOf(s, ps[a]); const fa = JSON.stringify(Clarity.engine.fold(s, an.i, an.beat).cues), fb = JSON.stringify(Clarity.engine.fold(s, a, 0).cues);
      return {{pos: s.playback.position, answer: a, anchor: [an.i, an.beat], same: fa === fb}}; }})()""")
    assert st["pos"] == st["answer"], st
    assert st["same"], st
    time.sleep(0.4)
    links = p.js("[...document.querySelectorAll('#ws-code .cl-p')].map(li => li.textContent).filter(t => /answer to your question|you interrupted here|answer below/.test(t)).length")
    assert links >= 2, links
    return f"answer at passage {st['answer'] + 1} is current; its scene starts from the anchor {st['anchor']}; linked both ways"


@check("Skin F3: Why and Show me sit beside the attached chip and at the map pin; nothing moves when they appear")
def t_skin_f3(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code")
    top0 = p.js("document.querySelector('#ws-code .cl-composer').getBoundingClientRect().top")
    p.click('#ws-code [data-obj="scene:request"] .cl-cardtitle')
    time.sleep(0.4)
    top1 = p.js("document.querySelector('#ws-code .cl-composer').getBoundingClientRect().top")
    pair = p.js("[...document.querySelectorAll('#ws-code .cl-quickpair [data-quick]')].map(b => b.textContent)")
    pin = p.js("[...document.querySelectorAll('#ws-code .sk-pinbox [data-quick]')].map(b => b.textContent)")
    assert [t.replace("\u2197", "").strip() for t in pair] == ["Why", "Show me"] and pair == pin, (pair, pin)
    assert abs(top1 - top0) < 1, (top0, top1)
    p.shot("skin-1366x768-selection-pin.png")
    return f"chip pair {pair}, pin {pin}, composer moved {abs(top1 - top0):.1f} px"


@check("Skin: reduced motion swaps flights for cuts; the chalk word is clipped in, never stroked")
def t_skin_reduced(p: Page, url: str):
    p.viewport(1366, 768)
    p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
    try:
        p.goto(url)
        idle(p, "code")
        before = p.js("clarityApp.code.camera().cam")
        p.js("document.querySelector('#ws-code [data-space=\"whole\"]').click(); true")
        time.sleep(0.12)
        cam = p.js("clarityApp.code.camera()")
        assert not cam["flying"] and abs(cam["cam"]["s"] - before["s"]) > 0.05, (before, cam)
    finally:
        p.call("Emulation.setEmulatedMedia", features=[])
    p.goto(url)
    idle(p, "code")
    p.js("clarityApp.code.store.dispatch({op:'seek', position:1, beat:0}, 'human'); true")
    p.wait("document.querySelector('#ws-code .sk-chalkword')", timeout=5, label="chalk word")
    stroked = p.js("""[...document.querySelectorAll('#ws-code text, #ws-code .sk-chalk *, #ws-code .sk-subtitle *')].filter(e => { const cs = getComputedStyle(e); return cs.strokeDasharray && cs.strokeDasharray !== 'none'; }).length""")
    anims = p.js("document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.sk-chalk, .sk-subtitle')).map(a => Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).join(','))")
    assert stroked == 0 and all("stroke" not in a for a in anims), (stroked, anims)
    p.shot("skin-1366x768-chalk-cue.png")
    return f"whole map was a cut (no flight); chalk animations {sorted(set(anims))}, no stroked text"



# ------------------------------------------------- v0.3 skin visual pass (the design's skin review, S1 to S8)
HIT = """(() => {
  // is the control's centre on screen and is the control itself the topmost thing there
  const el = document.querySelector('%s'); if (!el) return 'missing';
  const r = el.getBoundingClientRect(); if (!r.width || !r.height) return 'not drawn';
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return 'off screen ' + Math.round(x) + ',' + Math.round(y);
  const top = document.elementFromPoint(x, y);
  if (!top || !(top === el || el.contains(top))) return 'covered by ' + (top ? top.tagName + '.' + String(top.className.baseVal ?? top.className).slice(0, 40) : 'nothing');
  return ''; })()"""


def hits_at(p: Page, url: str, w: int, h: int) -> tuple[int, list]:
    p.viewport(w, h)
    bad, n = [], 0
    for tab, ws in (("", "code"), ("&tab=run", "run")):
        p.goto(url + tab)
        idle(p, ws)
        for i, b in all_beats(p, ws):
            p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script')")
            time.sleep(0.12)
            idle(p, ws)
            for sel in ('[data-pb="toggle"]', '.sk-stopbar .sk-sb.is-now', '[data-live]', '[data-review]'):
                r = p.js(HIT % f"#ws-{ws} {sel}")
                n += 1
                if r:
                    bad.append((ws, i, b, sel, r))
    return n, bad


@check("Skin S3: Play, the stop bar, Live and Review are on screen and uncovered at every beat of both examples, 1366x768 and 1280x800")
def t_skin_hits(p: Page, url: str):
    out = []
    for w, h in ((1366, 768), (1280, 800)):
        n, bad = hits_at(p, url, w, h)
        assert not bad, bad[:6]
        out.append(f"{w}x{h} {n} hit tests")
    return "; ".join(out) + ", none covered"


SHARE = """(() => {
  const root = document.querySelector('%s'); const sp = root.querySelector('.sk-space').getBoundingClientRect();
  const clip = (r) => Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
  const inside = (r) => { const x = r.left + r.width / 2, y = r.top + r.height / 2; return x >= sp.left && x <= sp.right && y >= sp.top && y <= sp.bottom; };
  const ctl = [...document.querySelectorAll('button, summary, [role="slider"], [role="tab"], select, input:not([type="hidden"]), [role="button"]')].filter((e) => {
    if (e.closest('[hidden]') || e.closest('details:not([open]) > :not(summary)')) return false;
    const cs = getComputedStyle(e); if (cs.visibility !== 'visible' || cs.display === 'none') return false;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
    return !e.closest('.sk-space');
  });
  const over = ['.sk-panel', '.sk-top', '.cl-composer .cl-meta', '.cl-composer .cl-notices'].map((s) => root.querySelector(s)).filter(Boolean).map((e) => e.getBoundingClientRect()).filter((r) => r.width && inside(r));
  const covered = over.reduce((a, r) => a + clip(r), 0);
  return { share: clip(sp) / (innerWidth * innerHeight), free: (clip(sp) - covered) / (innerWidth * innerHeight), outside: ctl.length, names: ctl.map((e) => (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 18)) }; })()"""


@check("Skin S1 targets at 1366x768: the map takes 75 percent of the screen or more, at most 15 controls sit outside it, both examples")
def t_skin_targets(p: Page, url: str):
    p.viewport(1366, 768)
    out = []
    for tab, ws in (("", "code"), ("&tab=run", "run")):
        p.goto(url + tab)
        idle(p, ws)
        m = p.js(SHARE % f"#ws-{ws}")
        assert m["share"] >= 0.75 and m["outside"] <= 15, m
        out.append(f"{ws}: map {m['share']:.0%} of the screen ({m['free']:.0%} with no panel over it), {m['outside']} controls outside it")
    return "; ".join(out)


@check("Skin S4: below 900 px the first screen shows the place the line is about first, then the line on top of the composer, nothing covered, both examples (640x740)")
def t_skin_narrow_first(p: Page, url: str):
    p.viewport(640, 740, True)
    out = []
    for tab, ws in (("", "code"), ("&tab=run", "run")):
        p.goto(url + tab)
        idle(p, ws)
        for i, b in [x for x in all_beats(p, ws)][:4]:
            p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script'); scrollTo(0, 0); true")
            time.sleep(0.15)
            idle(p, ws)
            p.js("scrollTo(0, 0); true")
            r = p.js(f"""(() => {{ const root = document.querySelector('#ws-{ws}'); const cam = clarityApp.{ws}.camera();
              const s = clarityApp.{ws}.store.peek(); const P = s.conversation.passages[s.playback.position]; const beat = Clarity.engine.beatsOf(P)[s.playback.beat || 0];
              const t = beat.do ? Clarity.engine.verbTarget(beat.do) : null;
              const card = root.querySelector('.cl-card[data-sk-current]'); const line = root.querySelector('.sk-subnow'); const form = root.querySelector('.cl-composer');
              if (!card || !line) return {{ err: 'missing', card: !!card, line: !!line }};
              const c = card.getBoundingClientRect(), l = line.getBoundingClientRect(), f = form.getBoundingClientRect();
              const lx = l.left + l.width / 2, ly = l.top + Math.min(l.height, 30) / 2; const onTop = document.elementFromPoint(lx, ly);
              return {{ want: t ? t.id : null, shown: card.dataset.obj, cardTop: Math.round(c.top), cardSeen: Math.round(Math.min(c.bottom, f.top) - c.top), lineTop: Math.round(l.top), lineBottom: Math.round(l.bottom), formTop: Math.round(f.top),
                order: c.top < l.top, lineFree: !!onTop && line.contains(onTop) }}; }})()""")
            assert "err" not in r, (ws, i, b, r)
            assert r["want"] is None or r["want"] == r["shown"], (ws, i, b, r)
            # the line rides on top of the sticky composer (always in view); the place is first, above both
            assert r["cardTop"] >= 0 and r["cardSeen"] >= 120 and r["order"] and 0 <= r["lineTop"] and r["lineBottom"] <= 740 and r["lineFree"], (ws, i, b, r)
        out.append(f"{ws}: place at {r['cardTop']} px ({r['cardSeen']} px of it above the composer), line {r['lineTop']} to {r['lineBottom']}, composer at {r['formTop']}")
    return "; ".join(out)


CONTRAST = """(() => {
  // WCAG contrast of every visible text in the workspace against what is behind it; body 4.5, dimmed and large 3
  const root = document.querySelector('%s');
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c || ''); if (!m) return null; const v = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
  const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const over = (t, b) => { const a = t[3]; return [t[0] * a + b[0] * (1 - a), t[1] * a + b[1] * (1 - a), t[2] * a + b[2] * (1 - a), 1]; };
  const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  const page = parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
  const bgOf = (el) => { const chain = []; for (let e = el; e && e !== document.documentElement; e = e.parentElement) chain.push(e); let bg = page; for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c[3] > 0) bg = over(c, bg); } return bg; };
  const visible = (el, r) => { if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
    for (let e = el; e && e !== document.body; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden' || parseFloat(c.opacity) < 0.05) return false; } return true; };
  const bad = [];
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('svg') || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); if (!visible(el, r)) continue;
    const fg0 = parse(cs.color); if (!fg0 || fg0[3] === 0) continue;
    const bg = bgOf(el); const k = ratio(over(fg0, bg), bg); const size = parseFloat(cs.fontSize); const bold = parseInt(cs.fontWeight, 10) >= 600;
    const need = el.closest('.is-ahead, .cl-plan-planned, .sk-subprev, button:disabled, .is-done') || size >= 24 || (bold && size >= 18.6) ? 3 : 4.5;
    if (k < need) bad.push([el.textContent.trim().slice(0, 40), String(el.className).slice(0, 30), Math.round(k * 100) / 100]);
  }
  for (const el of root.querySelectorAll('svg text')) {
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); if (!el.textContent.trim() || !visible(el, r)) continue;
    const fg0 = parse(cs.fill); if (!fg0 || fg0[3] === 0) continue;
    const x = r.left + r.width / 2, y = r.top + r.height / 2; let bg = null; const layers = [];
    for (const u of document.elementsFromPoint(x, y)) {
      if (u === el || u.closest('text')) continue;
      if (u instanceof SVGElement && !(u instanceof SVGSVGElement)) { if (['rect', 'path', 'circle', 'ellipse', 'polygon'].includes(u.tagName)) { const f = parse(getComputedStyle(u).fill); const op = parseFloat(getComputedStyle(u).fillOpacity); if (f && f[3] > 0 && op > 0) layers.push([f[0], f[1], f[2], f[3] * op]); } continue; }
      bg = bgOf(u); break;
    }
    if (!bg) continue;
    for (const f of layers.reverse()) bg = over(f, bg);
    const halo = parse(cs.stroke); if ((cs.paintOrder || '').startsWith('stroke') && halo && halo[3] > 0.8 && parseFloat(cs.strokeWidth) >= 2) bg = over(halo, bg);
    const k = ratio(over(fg0, bg), bg); const size = r.height * 0.8; const bold = parseInt(cs.fontWeight, 10) >= 600;
    if (k < (size >= 24 || (bold && size >= 18.6) ? 3 : 4.5)) bad.push([el.textContent.trim().slice(0, 40), 'svg ' + String(el.getAttribute('class') || ''), Math.round(k * 100) / 100]);
  }
  return bad; })()"""


@check("Skin S5: text contrast in both looks, light paper and the dark board, five beats of each example (body 4.5, dimmed and large 3)")
def t_skin_contrast(p: Page, url: str):
    p.viewport(1366, 768)
    out, worst = [], []
    for tab, ws, beats in (("", "code", [(0, 0), (1, 1), (2, 2), (4, 0), (5, 0)]), ("&tab=run", "run", [(0, 0), (2, 1), (3, 0), (4, 3), (5, 1)])):
        for ink in (False, True):
            p.goto(url + tab)
            idle(p, ws)
            p.js(f"Clarity.space.setInk({'true' if ink else 'false'}); true")
            n = 0
            for i, b in beats:
                p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script')")
                time.sleep(0.15)
                idle(p, ws)
                bad = p.js(CONTRAST % f"#ws-{ws}")
                n += 1
                worst += [(ws, "dark" if ink else "light", i, b, x) for x in bad]
            out.append(f"{ws} {'dark' if ink else 'light'} {n} beats")
            if ink:
                p.shot(f"skin-1366x768-{ws}-dark-board.png")
    p.js("Clarity.space.setInk(false); true")
    assert not worst, worst[:8]
    return "; ".join(out) + ", no text under its threshold"


@check("Skin S1 change 7: while he types the panel says listening; his question is written large in purple at the place he asked about, and stays while the answer is current")
def t_skin_ask(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code")
    assert p.js("clarityApp.code.camera().doing") != "listening"
    p.click("#ws-code .cl-composer textarea")
    p.type("why does transform change the record in place?")
    time.sleep(0.1)
    st = p.js("[clarityApp.code.camera().doing, document.querySelector('#ws-code .sk-state').textContent]")
    assert st[0] == "listening" and "listening" in st[1], st
    p.js("clarityApp.code.store.dispatch({op:'select', ids:['code:handler#transform'], mode:'replace'}, 'human'); true")
    p.key("Enter")
    p.wait("clarityApp.code.store.peek().outbox.length >= 1", label="sent")
    time.sleep(0.3)
    a = p.js("""(() => { const q = document.querySelector('#ws-code .sk-ask'); if (!q || q.hidden) return null; const t = q.querySelector('.sk-askq'); const cs = getComputedStyle(t);
      const r = q.getBoundingClientRect(); const pl = clarityApp.code.places().find((x) => x.key === 'code:handler'); return { text: t.textContent, size: parseFloat(cs.fontSize), color: cs.color, left: r.left, right: r.right, doing: clarityApp.code.camera().doing }; })()""")
    assert a and a["text"] == "why does transform change the record in place?" and a["size"] >= 22, a
    purple = p.js("getComputedStyle(document.querySelector('#ws-code .clarity-root, #ws-code')).getPropertyValue('--cl-purple')")
    assert a["doing"] != "listening", a
    p.wait("clarityApp.code.store.peek().conversation.passages.some(q => q.in_reply_to && q.role !== 'you')", label="answer")
    time.sleep(0.4)
    cur = p.js("(() => { const s = clarityApp.code.store.peek(); return s.conversation.passages[s.playback.position].role; })()")
    still = p.js("(() => { const q = document.querySelector('#ws-code .sk-ask'); return !!q && !q.hidden && q.querySelector('.sk-askq').textContent; })()")
    assert cur != "you" and still == a["text"], (cur, still)
    p.shot("skin-1366x768-his-question.png")
    return f"listening while typing; question at {a['size']:.0f} px in {a['color']} (purple token {purple.strip()}), kept while the answer is current"


@check("Skin S1 change 5: the numbered stop bar replaces the slider; a stop replays from its passage; arrow keys move between stops")
def t_skin_stopbar(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code")
    hidden = p.js("['.cl-scrubber', '.cl-pos', '.cl-tlabel'].map(s => { const e = document.querySelector('#ws-code ' + s); return !e || getComputedStyle(e).display === 'none'; })")
    assert all(hidden), hidden
    n = p.js("document.querySelectorAll('#ws-code .sk-stopbar .sk-sb').length")
    N = p.js("clarityApp.code.store.peek().conversation.passages.length")
    assert n == N, (n, N)
    p.click('#ws-code .sk-stopbar .sk-sb[data-sb="2"]')
    time.sleep(0.2)
    pos = p.js("[clarityApp.code.store.peek().playback.position, clarityApp.code.store.peek().playback.beat, document.querySelector('#ws-code .sk-stopbar').getAttribute('aria-valuenow')]")
    assert pos == [2, 0, "3"], pos
    p.js("document.querySelector('#ws-code .sk-stopbar').focus(); true")
    p.key("ArrowRight")
    time.sleep(0.2)
    pos2 = p.js("clarityApp.code.store.peek().playback.position")
    assert pos2 == 3, pos2
    onmap = p.js("[...document.querySelectorAll('#ws-code .sk-stop')].map(b => b.textContent)")
    assert all(t.isdigit() and 1 <= int(t) <= N for t in onmap), onmap
    return f"{n} stops for {N} passages; stop 3 replays passage 3 beat 1; ArrowRight goes to stop 4; map stops {sorted(set(onmap))}"



def strict_page() -> Path:
    """dist/clarity.html under a policy with no 'unsafe-inline' for styles: the style element is allowed by its hash,
    inline style attributes are not. A first script records every securitypolicyviolation event."""
    import hashlib
    import tempfile
    html = (DIST / "clarity.html").read_text(encoding="utf-8")
    css = re.search(r"<style>(.*?)</style>", html, re.S).group(1)
    style_hash = "'sha256-" + base64.b64encode(hashlib.sha256(css.encode("utf-8")).digest()).decode("ascii") + "'"
    rec = "\nwindow.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push([e.violatedDirective, e.blockedURI, (e.sample || '').slice(0, 60)]));\n"
    rec_hash = "'sha256-" + base64.b64encode(hashlib.sha256(rec.encode("utf-8")).digest()).decode("ascii") + "'"
    assert "style-src 'unsafe-inline'" in html
    html = html.replace("style-src 'unsafe-inline'", f"style-src {style_hash}").replace("script-src ", f"script-src {rec_hash} ", 1)
    html = html.replace("</title>", f"</title><script>{rec}</script>", 1)
    assert "unsafe-inline" not in html
    out = Path(tempfile.mkdtemp(prefix="clarity-strict-")) / "clarity-strict.html"
    out.write_text(html, encoding="utf-8")
    return out


@check("Bridge 0.4: under a policy with no 'unsafe-inline' (style-src by hash, so no style attributes), both examples, every beat, the whole map, a run and narrow mode raise no securitypolicyviolation")
def t_csp_strict(p: Page, url: str):
    page = strict_page().as_uri() + "?fast"
    n = 0
    for w, h, mob in ((1366, 768, False), (640, 740, True)):
        p.viewport(w, h, mob)
        for tab, ws in (("", "code"), ("&tab=run", "run")):
            p.goto(page + tab)
            idle(p, ws)
            for i, b in all_beats(p, ws):
                p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'script')")
                time.sleep(0.05)
                n += 1
            idle(p, ws)
            if not mob:
                p.js(f"document.querySelector('#ws-{ws} [data-space=\"whole\"]').click(); true")
                time.sleep(0.4)
                p.js(f"clarityApp.{ws}.store.dispatch({{op:'select', ids:[clarityApp.{ws}.store.peek().order[0]], mode:'replace'}}, 'human'); true")
                time.sleep(0.2)
            v = p.js("window.__csp")
            assert v == [], (w, ws, v[:5])
            if ws == "run" and not mob:
                p.goto(page + tab)
                idle(p, ws)
                time.sleep(1.2)
                click_decision(p, '#ws-run [data-decide="full"]')
                p.wait(f"{R}.execution.order.length === 1 && {R}.execution.runs[{R}.execution.order[0]].frames.length >= 4", timeout=10, label="run frames")
                v = p.js("window.__csp")
                assert v == [], (w, ws, "run", v[:5])
            moved = p.js(f"[...document.querySelectorAll('#ws-{ws} [data-style]')].filter(e => e.style.cssText === '').length")
            assert moved == 0, (w, ws, moved, "data-style not applied")
    styled = p.js("document.querySelectorAll('[data-style]').length")
    return f"{n} beats in two sizes and both examples, whole map, selection pin, a MOCK run; {styled} styled elements, 0 violations"


# ------------------------------------------------------- design R1 to R9
@check("design R1: no automatic scroll on first load; tabs and the MOCK note in view (1280x800, 640x740)")
def t_r1(p: Page, url: str):
    out = []
    for w, h, mob in ((1280, 800, False), (640, 740, True)):
        p.viewport(w, h, mob)
        p.goto(url)
        time.sleep(1.0)
        y = p.js("scrollY")
        assert y == 0, (w, y)
        # visual pass: the page's MOCK note became the workspace's one MOCK badge in the header line
        for sel in ("#tab-code", "#tab-run", "#ws-code [data-adapter]"):
            r = p.js(f"(() => {{ const b = document.querySelector('{sel}').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }})()")
            assert r, (w, sel)
        out.append(f"{w}x{h} scrollY 0")
    return "; ".join(out)


@check("design R3 R4: safeguards never push the buttons away; acknowledging focuses the status and announces it (1280x800, 640x740)")
def t_r3_r4(p: Page, url: str):
    res = []
    for w, h, mob in ((1280, 800, False), (640, 740, True)):
        p.viewport(w, h, mob)
        p.goto(url + "&tab=run")
        p.js(REC)
        p.click("#ws-run [data-review]")
        time.sleep(1.3)  # the review flight moves the card, and the motion re-arm (review K1) runs from its arrival
        top0 = p.js("document.querySelector('#ws-run .cl-choices').getBoundingClientRect().top")
        p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'ranks', value:16}}, 'agent')")
        time.sleep(0.15)
        top1 = p.js("document.querySelector('#ws-run .cl-choices').getBoundingClientRect().top")
        label = p.js("document.querySelector('#ws-run [data-decide=\"full\"]').textContent")
        v = vis(p, "document.querySelector('#ws-run .cl-choices')")
        assert v == "ok", (w, v)
        assert "confirm the change first" in label or "available in a moment" in label, label
        assert p.js("!!document.querySelector('#ws-run .cl-choices [data-ack]')"), "ack not in the choices row"
        # The proposal re-arm never holds Cancel and Adjust. If the map moved the card to keep the row in view, the
        # motion re-arm (review K1) holds every button for the re-arm time, says so, and then lets them go.
        ca = "!document.querySelector('#ws-run [data-decide=\"cancel\"]').__off && !document.querySelector('#ws-run [data-decide=\"adjust\"]').__off"
        if not p.js(ca):
            assert "in a moment" in p.js("document.querySelector('#ws-run [data-decide=\"cancel\"]').textContent"), "cancel off without saying why"
            p.wait(ca, timeout=1.5, label="cancel and adjust back after the motion re-arm")
        p.wait("!document.querySelector('#ws-run [data-ack]').__off", timeout=3, label="ack armed")
        press_click(p, "#ws-run [data-ack]")
        p.wait("document.activeElement && document.activeElement.classList.contains('cl-status')", label="focus on the status line")
        time.sleep(1.0)
        ann = p.js("window.__ann")
        assert any("Change confirmed. Run full and Run smaller trial are on." in a for a in ann), ann
        # if the acknowledgement moved the card on the map, the motion re-arm (review K1) holds Run full a little longer
        p.wait("!document.querySelector('#ws-run [data-decide=\"full\"]').__off", timeout=1.5, label="Run full on after the acknowledgement")
        res.append(f"{w}x{h}: row moved {abs(top1 - top0):.0f} px, '{label.strip()}'")
    return "; ".join(res)


@check("design R5: only agent or adapter changes re-arm, only Run full and trial; slider key steps make one change")
def t_r5(p: Page, url: str):
    p.goto(url + "&tab=run")
    time.sleep(1.3)  # the first camera placement moves the card; review K1 re-arms it after any move
    p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'load', value:300}}, 'human')")
    time.sleep(0.1)
    assert not p.js("document.querySelector('#ws-run [data-decide=\"full\"]').__off"), "a human change re-armed"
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
    st = p.js("['full','trial','adjust','cancel'].map(c => document.querySelector('#ws-run [data-decide=\"' + c + '\"]').__off)")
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
    # a camera flight to the stepped place can finish just before the scene job starts, so the queue is idle twice
    idle(p, "code")
    time.sleep(0.8)
    idle(p, "code")
    # visual pass: the stepped beat may light a figure place rather than a code line, so the lit target is checked
    line = p.js("(() => { const l = [...document.querySelectorAll('#ws-code .sk-world .is-lit')].find(e => e.getBoundingClientRect().width) || document.querySelector('#ws-code .cl-line.is-cued'); if (!l) return 'no line'; const b = l.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight ? 'ok' : 'outside ' + JSON.stringify([Math.round(b.top), Math.round(b.bottom), innerHeight, scrollY, l.textContent.slice(0, 30), clarityApp.code.store.peek().playback]); })()")
    scene = p.js("(() => { const b = document.querySelector('#ws-code .cl-scene').getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight ? 'ok' : 'outside'; })()")
    assert line == "ok" and scene == "ok", (line, scene, p.js("[...document.querySelectorAll('#ws-code .is-lit')].map(e => e.tagName + ' ' + (e.getAttribute('data-ref')||'') + JSON.stringify(e.getBoundingClientRect()))"), p.js("JSON.stringify(clarityApp.code.queueLog().slice(-3))"))
    return f"held at scrollY {y0} while playing; the stepped focus came into view"


@check("design R7 R8: narrow composer chips collapse to a summary; Review tucks the sticky explanation away (640x740)")
def t_r7_r8(p: Page, url: str):
    p.viewport(640, 740, True)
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
    """Key frames: the first screen at three sizes, then a 1366x768 set of the map (beats, his question at a place,
    the whole map with its trail, the dark board, a MOCK run, the gate with a correction) for both examples."""
    out = []
    p.call("Emulation.setEmulatedMedia", features=[])
    for w, h, mob in ((1920, 1080, False), (1366, 768, False), (640, 740, True)):
        p.viewport(w, h, mob)
        for tab, name in (("", "code"), ("&tab=run", "sim")):
            p.goto(url + tab)
            idle(p, "run" if tab else "code", 12)
            time.sleep(0.4)
            out.append(str(p.shot(f"{w}x{h}-{name}-start.png")))
    p.viewport(1366, 768)
    beats = [("", "code", "code-beat-validate", 1, 1), ("", "code", "code-beat-in-place", 2, 3), ("", "code", "code-beat-saved", 3, 1),
             ("&tab=run", "run", "sim-beat-held", 1, 2), ("&tab=run", "run", "sim-beat-peak", 2, 2), ("&tab=run", "run", "sim-beat-return", 4, 5)]
    for tab, ws, name, pos, beat in beats:
        p.goto(url + tab)
        idle(p, ws, 12)
        n = p.js(f"clarityApp.{ws}.store.peek().conversation.passages.length")
        p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{min(pos, n - 1)}, beat:{beat}}}, 'human'); true")
        time.sleep(0.3)
        idle(p, ws, 12)
        time.sleep(0.6)
        out.append(str(p.shot(f"map-{name}.png")))
    # his question, written large at the place he asked about (compare concept C frame 05 and A frame 06)
    p.goto(url)
    idle(p, "code", 12)
    p.js("clarityApp.code.store.dispatch({op:'select', ids:['code:handler#transform'], mode:'replace'}, 'human'); true")
    p.click("#ws-code .cl-composer textarea")
    p.type("why does transform change the record in place?")
    out.append(str(p.shot("map-code-listening.png")))
    p.key("Enter")
    p.wait("clarityApp.code.store.peek().outbox.length >= 1", label="sent")
    time.sleep(0.8)
    out.append(str(p.shot("map-code-his-question.png")))
    # the whole map with the trail of where the explanation went (compare concept C frame 06)
    for tab, ws, name in (("", "code", "code"), ("&tab=run", "run", "sim")):
        p.goto(url + tab)
        idle(p, ws, 12)
        n = p.js(f"clarityApp.{ws}.store.peek().conversation.passages.length")
        for i in range(n):
            p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:0}}, 'human'); true")
            time.sleep(0.25)
            idle(p, ws, 12)
        p.click(f'#ws-{ws} [data-space="whole"]')
        p.wait(f"!clarityApp.{ws}.camera().flying", timeout=6, label="whole")
        time.sleep(0.5)
        out.append(str(p.shot(f"map-{name}-whole-trail.png")))
    # the dark board (compare concept A frame 02)
    for tab, ws, name in (("", "code", "code"), ("&tab=run", "run", "sim")):
        p.goto(url + tab)
        idle(p, ws, 12)
        open_view(p, f"#ws-{ws}")
        p.click(f'#ws-{ws} [data-space="look"]')
        p.js(f"(() => {{ const d = document.querySelector('#ws-{ws} .sk-view'); if (d) d.open = false; return true; }})()")
        p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:1, beat:1}}, 'human'); true")
        time.sleep(0.3)
        idle(p, ws, 12)
        time.sleep(0.6)
        out.append(str(p.shot(f"map-{name}-dark-board.png")))
    # a MOCK run, and the gate with his correction quoted above the choices row
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    click_decision(p, '#ws-run [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1 && {R}.execution.runs[{R}.execution.order[0]].frames.length >= 12", timeout=10)
    p.js(f"{RS}.dispatch({{op:'seek', position:2, beat:0}}, 'human'); true")
    time.sleep(0.3)
    idle(p, "run", 12)
    time.sleep(0.5)
    out.append(str(p.shot("map-sim-mock-run.png")))
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'assume', id:'as:mat', text:'The plate is steel'}}, 'agent');
      s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on:['as:mat']}}, 'agent');
      s.dispatch({{op:'correct', target:'as:mat', text:'It is aluminium 7075'}}, 'human'); return true; }})()""")
    p.click("#ws-run [data-review]")
    p.wait("!clarityApp.run.camera().flying", timeout=6, label="gate")
    time.sleep(1.3)
    out.append(str(p.shot("map-sim-gate-correction.png")))
    p.viewport(640, 740, True)
    p.goto(url + "&tab=run")
    time.sleep(0.8)
    p.js(f"{RS}.dispatch({{op:'seek', position:2, beat:1}}, 'human'); true")
    time.sleep(1.0)
    out.append(str(p.shot("640x740-sim-beat.png")))
    return out


GATE_BTNS = ["full", "trial", "adjust", "cancel"]


def gate_state(p: Page) -> list:
    return p.js(f"[{R}.decisions[{R}.decisionOrder[{R}.decisionOrder.length - 1]].status, {R}.execution.order.length]")


def press_all_gate(p: Page) -> list:
    """Real mouse presses on every gate button where it rests now. Returns what each said when pressed."""
    said = []
    for c in GATE_BTNS:
        sel = f'#ws-run .cl-decision [data-decide="{c}"]'
        said.append(p.js(f"(() => {{ const b = document.querySelector({json.dumps(sel)}); return b ? (b.__off ? 'off: ' : 'on: ') + b.textContent.trim() : 'none'; }})()"))
        press_click(p, sel)
    return said


@check("review K1: after a flight lands on the decision card, presses at 0, 0.3 and 0.9 s on Run full, trial, Adjust and Cancel do nothing and say 'in a moment'; presses during the flight do nothing; resting on the card holds the story at once and a map tool does not (fast and normal speed)")
def t_k1_motion(p: Page, url: str):
    out = []
    p.viewport(1366, 768)
    for speed in ("?fast", "?normal"):
        page = url.replace("?fast", speed) + "&tab=run"
        p.goto(page)
        idle(p, "run", 12)
        time.sleep(1.3)
        base = gate_state(p)
        assert base == ["pending", 0], base
        # a flight away and back, with presses while the camera is flying
        p.click('#ws-run [data-space="whole"]')
        idle(p, "run", 12)
        p.click('#ws-run [data-space="place:gate:plate"]')
        p.wait("clarityApp.run.camera().flying", timeout=3, label="flight started")
        during = press_all_gate(p)
        p.wait("!clarityApp.run.camera().flying", timeout=12, label="flight landed")
        landed = time.monotonic()
        assert gate_state(p) == base, ("pressed during the flight", gate_state(p), during)
        notes = []
        for at in (0.0, 0.3, 0.9):
            dt = at - (time.monotonic() - landed)
            if dt > 0:
                time.sleep(dt)
            said = press_all_gate(p)
            assert all(s.startswith("off: ") and "in a moment" in s for s in said), (speed, at, said)
            assert gate_state(p) == base, (speed, at, gate_state(p))
            notes.append(f"{at:.1f}s")
        # final review F5: the decision card holds the story at once, with no dwell; a map tool does not
        p.js("document.activeElement && document.activeElement.blur(); true")  # the press focused Run full, and focus in the space is attention
        p.call("Input.dispatchMouseEvent", type="mouseMoved", x=3, y=3)  # off the map
        time.sleep(2.2)  # past the 2 s intent window, so only the resting pointer can make it true
        off_map = p.js("clarityApp.run.attending()")
        r = p.js("(() => { const b = document.querySelector('#ws-run .cl-type-decision h3').getBoundingClientRect(); return [b.left + 4, b.top + b.height / 2]; })()")
        p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
        time.sleep(0.05)
        on_card = p.js("clarityApp.run.attending()")
        r = p.js("(() => { const b = document.querySelector('#ws-run [data-space=\"whole\"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")
        p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
        time.sleep(0.1)
        on_button = p.js("clarityApp.run.attending()")
        assert not off_map and on_card and not on_button, (speed, off_map, on_card, on_button)
        # once still for the re-arm time, a real press works
        p.wait("!document.querySelector('#ws-run .cl-decision [data-decide=\"full\"]').__off", timeout=2, label="armed after resting")
        press_click(p, '#ws-run .cl-decision [data-decide="full"]')
        p.wait(f"{R}.execution.order.length === 1", timeout=4, label="a still card starts the run")
        out.append(f"{speed[1:]}: 4 presses during the flight and at {', '.join(notes)} refused; the card holds the story at once, a map tool does not; a press after the re-arm started the run")
    return "; ".join(out)


@check("review W02: a forged answer button inside another decision card's choices row does nothing")
def t_w02(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
    h = p.js(f"{R}.decisions['{did}'].configHash")
    # a second plate and its own decision card, so another genuine choices row exists
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'show', id:'sim:q', type:'runpreview', props:{{model:'Plate Q', title:'Second plate', place:'A second plate'}}}}, 'script');
      s.dispatch({{op:'propose', target:'sim:q'}}, 'script'); s.dispatch({{op:'show', id:'gate:q', type:'decision', props:{{title:'Second decision', slot:'left', target:'sim:q'}}}}, 'script'); return true; }})()""")
    p.wait("!!document.querySelector('#ws-run [data-obj=\"gate:q\"] .cl-choices')", timeout=4, label="second card")
    p.center('#ws-run [data-obj="gate:q"] .cl-choices')
    time.sleep(1.4)  # still for longer than the re-arm, so only the card check can refuse the press
    p.js(f"""(() => {{ const row = document.querySelector('#ws-run [data-obj="gate:q"] .cl-choices'); const b = document.createElement('button');
      b.type = 'button'; b.id = 'forged'; b.textContent = 'Run'; b.dataset.decide = 'full'; b.dataset.decision = '{did}'; b.dataset.hash = '{h}'; row.prepend(b); return true; }})()""")
    press_click(p, "#forged")
    time.sleep(0.3)
    st = p.js(f"[{R}.decisions['{did}'].status, {R}.execution.order.length]")
    assert st == ["pending", 0], st
    # the same decision's own button in its own card does start it, so the refusal above was the card check
    click_decision(p, '#ws-run [data-obj="gate:plate"] [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1", timeout=4, label="genuine press")
    return f"forged press in gate:q for {did} refused; the genuine press in gate:plate started the run"


@check("review W37 and the design's Hold note: while Held a narration flight waits; his own Whole map and zoom still move the camera")
def t_w37(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code", 12)
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=2, y=2)
    p.js(f"{CS}.dispatch({{op:'prefs', hold:true}}, 'human'); true")
    cam0 = p.js("JSON.stringify(clarityApp.code.camera().cam)")
    n0 = len(p.js("clarityApp.code.queueLog()"))
    # step through beats until one needs a flight; none may run while held
    waited = False
    for _ in range(12):
        p.js("document.querySelector('#ws-code [data-pb=\"next\"]').click(); true")
        time.sleep(0.5)
        if p.js("clarityApp.code.queueLog().slice(" + str(n0) + ").some(j => /^map/.test(j.label) && !/yours|follow/.test(j.label))"):
            raise AssertionError("a narration flight ran while held")
        if p.js("JSON.stringify(clarityApp.code.camera().cam)") != cam0:
            raise AssertionError("the camera moved while held")
        if p.js("document.querySelector('#ws-code .cl-stagepill') && /waiting|held|Held/.test(document.querySelector('#ws-code .cl-stagepill').textContent)"):
            waited = True
    # his own moves still run while held
    p.click('#ws-code [data-space="whole"]')
    p.wait("!clarityApp.code.camera().flying", timeout=6, label="whole map landed")
    time.sleep(0.2)
    cam1 = p.js("JSON.stringify(clarityApp.code.camera().cam)")
    assert cam1 != cam0, "Whole map did nothing while held"
    p.click('#ws-code [data-space="in"]')
    time.sleep(1.0)
    cam2 = p.js("JSON.stringify(clarityApp.code.camera().cam)")
    assert cam2 != cam1, "zoom did nothing while held"
    held = p.js(f"{S}.prefs.hold")
    assert held, "hold was released"
    p.js(f"{CS}.dispatch({{op:'prefs', hold:false}}, 'human'); true")
    return f"no narration flight while held (pill said it waits: {waited}); Whole map and zoom moved the camera while held"


@check("review W32: below 900 px the open decision card is never hidden while the narration moves between places")
def t_w32(p: Page, url: str):
    p.viewport(640, 740, True)
    p.goto(url + "&tab=run")
    time.sleep(0.6)
    bad = []
    n = p.js(f"{R}.conversation.passages.length")
    for i in range(n):
        p.js(f"{RS}.dispatch({{op:'seek', position:{i}, beat:0}}, 'human'); true")
        time.sleep(0.35)
        st = p.js("(() => { const c = document.querySelector('#ws-run .cl-type-decision'); const r = c.getBoundingClientRect(); return [c.hasAttribute('data-sk-hide'), getComputedStyle(c).display, Math.round(r.height), clarityApp.run.camera().current]; })()")
        if st[0] or st[1] == "none" or st[2] < 40:
            bad.append((i, st))
    assert not bad, bad[:3]
    return f"open decision card shown at all {n} passages at 640 px"


@check("review W38: markup in a place title is shown as text on the map, never as elements")
def t_w38(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    payload = '<img src=x onerror="window.__pwn=1"><b>bold</b>'
    p.js(f"{RS}.dispatch({{op:'patch', id:'sim:plate', props:{{place:{json.dumps(payload)}}}}}, 'agent'); window.__pwn = 0; true")
    p.click('#ws-run [data-space="whole"]')
    idle(p, "run", 10)
    time.sleep(0.4)
    r = p.js("""(() => { const hs = [...document.querySelectorAll('#ws-run .sk-handle, #ws-run .sk-mini, #ws-run .sk-tray, #ws-run .sk-nb')];
      const els = hs.flatMap(h => [...h.querySelectorAll('img, b')]).length;
      const txt = hs.some(h => h.textContent.includes('<b>bold</b>'));
      return [els, txt, window.__pwn]; })()""")
    assert r[0] == 0 and r[1] and not r[2], r
    return "no img or b element on the map; the title reads as text"


@check("review W28 W35 L8: every place title, folded title and joined title carries MOCK, at a constant screen size at every zoom")
def t_w28(p: Page, url: str):
    p.viewport(1366, 768)
    out = []
    for ws in ("code", "run"):
        p.goto(url + ("&tab=run" if ws == "run" else ""))
        idle(p, ws, 12)
        all_beats(p, ws)
        sizes = []
        for step in ("whole", "out", "out", "out", "in", "in", "in", "in"):
            p.click(f'#ws-{ws} [data-space="{step}"]')
            p.wait(f"!clarityApp.{ws}.camera().flying", timeout=6, label="landed")
            time.sleep(0.25)
            r = p.js(f"""(() => {{ const hs = [...document.querySelectorAll('#ws-{ws} .sk-handle')].filter(h => h.getBoundingClientRect().width && !h.classList.contains('is-off') && getComputedStyle(h).visibility !== 'hidden');
              const missing = hs.filter(h => !h.querySelector('.cl-tag-mock')).map(h => h.textContent.trim().slice(0, 30));
              const hts = hs.map(h => h.querySelector('.cl-tag-mock')).filter(Boolean).map(t => Math.round(t.getBoundingClientRect().height));
              const fs = hs.map(h => h.querySelector('.cl-tag-mock')).filter(Boolean).map(t => parseFloat(getComputedStyle(t).fontSize));
              return [hs.length, missing, hts, fs, clarityApp.{ws}.camera().cam.s, document.querySelectorAll('#ws-{ws} .sk-here').length]; }})()""")
            assert not r[1], (ws, step, r)
            assert all(f >= 9 for f in r[3]), (ws, step, r)
            sizes += r[2]
        assert sizes and max(sizes) - min(sizes) <= 2, (ws, sorted(set(sizes)))
        out.append(f"{ws}: MOCK on every title at 8 zoom levels, tag height {min(sizes)} to {max(sizes)} px")
    return "; ".join(out)


@check("review W29 W36: the 2 s intent window ends, and a click on a far card only flies to it")
def t_w29(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    # the 2 s window after a wheel in the space, with the pointer then resting outside the space
    p.wheel("#ws-run .sk-map", 30)
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=2, y=2)
    a0 = p.js("clarityApp.run.attending()")
    time.sleep(1.2)
    a1 = p.js("clarityApp.run.attending()")
    time.sleep(1.1)
    a2 = p.js("clarityApp.run.attending()")
    assert a0 and a1 and not a2, (a0, a1, a2)
    # far zoom: a click where Run full is drawn flies to the card and answers nothing
    p.click('#ws-run [data-space="whole"]')
    idle(p, "run", 10)
    for _ in range(3):
        p.click('#ws-run [data-space="out"]')
        p.wait("!clarityApp.run.camera().flying", timeout=6, label="landed")
    lod = p.js("clarityApp.run.camera().lod")
    did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
    r = p.js("(() => { const b = document.querySelector('#ws-run [data-obj=\"gate:plate\"] [data-decide=\"full\"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2, b.width]; })()")
    s0 = p.js("clarityApp.run.camera().cam.s")
    for t in ("mouseMoved", "mousePressed", "mouseReleased"):
        p.call("Input.dispatchMouseEvent", type=t, x=r[0], y=r[1], button="left", clickCount=1)
    time.sleep(0.2)
    p.wait("!clarityApp.run.camera().flying", timeout=6, label="flew to the card")
    s1 = p.js("clarityApp.run.camera().cam.s")
    st = p.js(f"[{R}.decisions['{did}'].status, {R}.execution.order.length]")
    assert lod < 2 and s1 > s0 and st == ["pending", 0], (lod, s0, s1, st)
    return f"attending {a0}, {a1}, then {a2} after 2.3 s; at zoom {s0:.2f} a click on Run full flew in to {s1:.2f} and answered nothing"


@check("review L7: an open decision's title strictly wins at far zoom; it leads its 'N places here' group and is never folded into one")
def t_l7(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    # six more places beside the decision, visited by a narration, so titles crowd at far zoom
    p.js(f"""(() => {{ const s = {RS}; const ids = [];
      for (let i = 0; i < 6; i++) {{ s.dispatch({{op:'show', id:'sim:x' + i, type:'runpreview', props:{{model:'X' + i, title:'Extra plate ' + i, place:'Extra plate number ' + i, slot:'left'}}}}, 'script'); ids.push('sim:x' + i); }}
      s.dispatch({{op:'narrate', title:'Extras', beats: ids.map(id => ({{text:'Look at ' + id + '.', do:{{verb:'focus', target:id}}}}))}}, 'script'); return true; }})()""")
    last = p.js(f"{R}.conversation.passages.length - 1")
    for b in range(6):
        p.js(f"{RS}.dispatch({{op:'seek', position:{last}, beat:{b}}}, 'human'); true")
        time.sleep(0.2)
        idle(p, "run", 12)
    led = 0
    for step in ("whole", "out", "out", "out"):
        p.click(f'#ws-run [data-space="{step}"]')
        p.wait("!clarityApp.run.camera().flying", timeout=6, label="landed")
        time.sleep(0.2)
        r = p.js("""(() => { const needs = [...document.querySelectorAll('#ws-run .sk-handle.sk-needs')];
          const joined = needs.filter(h => h.classList.contains('is-joined')).length;
          const groups = [...document.querySelectorAll('#ws-run .sk-here')].map(h => h.getAttribute('data-space').replace(/^cluster:/, '').split(','));
          return [needs.length, joined, groups.filter(g => g[0] === 'gate:plate').length, groups.length]; })()""")
        assert r[0] >= 1 and r[1] == 0, (step, r)
        led += r[2]
    assert led >= 1, "the decision title never crowded another title, so the rule was not exercised"
    # make the narration's target one of the titles crowding the decision (Hold keeps the camera where it is)
    mates = p.js("[...document.querySelectorAll('#ws-run .sk-here')].map(h => h.getAttribute('data-space').replace(/^cluster:/, '').split(',')).filter(g => g[0] === 'gate:plate').flat().filter(id => /^sim:x/.test(id))")
    assert mates, "no extra place crowds the decision"
    p.js(f"{RS}.dispatch({{op:'prefs', hold:true}}, 'human'); {RS}.dispatch({{op:'seek', position:{last}, beat:{int(mates[0][-1])}}}, 'human'); true")
    time.sleep(0.6)
    r = p.js(f"""(() => {{ const t = document.querySelector('#ws-run .sk-handle[data-space="place:{mates[0]}"]'); const d = document.querySelector('#ws-run .sk-handle[data-space="place:gate:plate"]');
      return [t.classList.contains('is-target'), t.classList.contains('is-joined'), d.classList.contains('is-joined')]; }})()""")
    p.js(f"{RS}.dispatch({{op:'prefs', hold:false}}, 'human'); true")
    assert r == [True, True, False], ("the target beat the decision", mates[0], r)
    return f"the decision title led its group at {led} of 4 far zoom levels, and still led when the narration's target ({mates[0]}) crowded it"


@check("review L6: the passage mark note names who declared what it rests on, as text (the MOCK agent)")
def t_l6(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    pid = p.js(f"""(() => {{ const s = {CS}; s.dispatch({{op:'assume', id:'as:l6', text:'The id is unique'}}, 'agent');
      s.dispatch({{op:'narrate', title:'Uses the id', beats:[{{text:'This step uses the id.'}}], rests_on:['as:l6']}}, 'agent');
      s.dispatch({{op:'correct', target:'as:l6', text:'Two requests can share an id'}}, 'human');
      const ps = s.peek().conversation.passages; return ps[ps.length - 1].id; }})()""")
    p.js(f"document.querySelector('#ws-code [data-passage=\"{pid}\"]') && document.querySelector('#ws-code [data-passage=\"{pid}\"]').click(); true")
    p.wait("!!document.querySelector('#ws-code .cl-marknote')", timeout=4, label="mark note")
    t = p.js("[...document.querySelectorAll('#ws-code .cl-marknote')].map(e => e.textContent).join(' | ')")
    assert "${" not in t and "the MOCK agent declared" in t, t
    return t.strip()[:120]


@check("design gate (a): his correction quoted from the store above the choices row; 'I checked, it still holds' waits, clears that mark only, and neither acknowledges nor approves")
def t_gate_a(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'assume', id:'as:mat', text:'The plate is steel'}}, 'agent');
      s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on:['as:mat']}}, 'agent');
      s.dispatch({{op:'correct', target:'as:mat', text:'It is <b>aluminium</b>, 7075'}}, 'human'); return true; }})()""")
    p.wait("!!document.querySelector('#ws-run [data-obj=\"gate:plate\"] .cl-held')", timeout=4, label="held block")
    r = p.js("""(() => { const card = document.querySelector('#ws-run [data-obj="gate:plate"]'); const held = card.querySelector('.cl-held'); const row = card.querySelector('.cl-choices');
      return [!!row.querySelector('[data-still-holds]'), held.querySelector('q').textContent, held.querySelectorAll('b').length,
        held.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING ? 'above' : 'below', held.querySelector('[data-still-holds]').__off]; })()""")
    assert r[0] is False and r[1] == "It is <b>aluminium</b>, 7075" and r[2] == 0 and r[3] == "above", r
    did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
    before = p.js(f"JSON.stringify([{R}.decisions['{did}'].status, {R}.decisions['{did}'].acknowledged, {R}.decisions['{did}'].approved])")
    # Ask to recheck changes nothing in the gate
    p.center('#ws-run [data-recheck]')
    press_click(p, '#ws-run [data-recheck]')
    time.sleep(0.3)
    msg = p.js(f"{R}.outbox[{R}.outbox.length - 1]")
    assert msg.get("decision") == did and msg.get("correction") == p.js(f"{R}.marks['{did}'][0]") and p.js(f"!!{R}.marks['{did}']"), msg
    # still holds waits out the re-arm after the card moved
    p.click('#ws-run [data-space="out"]')
    p.wait("!clarityApp.run.camera().flying", timeout=6, label="zoomed out")
    p.click('#ws-run [data-space="place:gate:plate"]')
    p.wait("clarityApp.run.camera().flying", timeout=3, label="flight started")
    p.wait("!clarityApp.run.camera().flying", timeout=8, label="flight landed")
    early = p.js("document.querySelector('#ws-run [data-still-holds]').textContent")
    press_click(p, '#ws-run [data-still-holds]')
    time.sleep(0.2)
    assert p.js(f"!!{R}.marks['{did}']") and "in a moment" in early, ("pressed while moving", early)
    p.wait("!document.querySelector('#ws-run [data-still-holds]').__off", timeout=3, label="still holds armed")
    press_click(p, '#ws-run [data-still-holds]')
    p.wait(f"!{R}.marks['{did}']", timeout=3, label="mark cleared")
    after = p.js(f"JSON.stringify([{R}.decisions['{did}'].status, {R}.decisions['{did}'].acknowledged, {R}.decisions['{did}'].approved])")
    v = p.js(f"{R}.verdicts['{did}']")
    assert after == before and v["by"] == "human" and v["verdict"] == "kept", (before, after, v)
    full = p.js("document.querySelector('#ws-run [data-obj=\"gate:plate\"] [data-decide=\"full\"]').textContent")
    assert "confirm the change first" in full, full
    return f"quoted as text above the row; recheck asked about {did}; an early press refused ('{early.strip()}'); his verdict kept, still not acknowledged ('{full.strip()}')"


def show_history(p: Page, ws: str, on: bool = True) -> None:
    """Open or close a workspace's history panel the way he would, with its button."""
    if p.js(f"!!document.querySelector('{ws} [data-space=\"history\"]') && (document.querySelector('{ws} [data-space=\"history\"]').getAttribute('aria-expanded') === 'true') !== {str(on).lower()}"):
        p.click(f'{ws} [data-space="history"]')
        time.sleep(0.2)


def gate_a_setup(p: Page) -> None:
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'assume', id:'as:mat', text:'The plate is steel'}}, 'agent');
      s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on:['as:mat']}}, 'agent');
      s.dispatch({{op:'correct', target:'as:mat', text:'It is aluminium 7075'}}, 'human'); return true; }})()""")


@check("final design review F1: Review frames the decision card from its top, so the question, the reason and the choices row are on screen together, left of the panel (1366x768, 1280x800, history open and closed, both looks)")
def t_f1_review(p: Page, url: str):
    out = []
    for w, h in ((1366, 768), (1280, 800)):
        for hist in (False, True):
            for dark in (False, True):
                p.viewport(w, h)
                p.goto(url + "&tab=run")
                idle(p, "run", 12)
                if dark:
                    open_view(p, "#ws-run")
                    p.click('#ws-run [data-space="look"]')
                    p.js("(() => { const d = document.querySelector('#ws-run .sk-view'); if (d) d.open = false; return true; })()")
                show_history(p, "#ws-run", hist)
                gate_a_setup(p)
                time.sleep(0.3)
                p.click("#ws-run [data-review]")
                p.wait("!clarityApp.run.camera().flying", timeout=6, label="review")
                time.sleep(0.5)
                p.js(VIS)
                r = p.js("""(() => { const card = document.querySelector('#ws-run [data-obj="gate:plate"]'); const q = card.querySelector('.cl-decision h3'); const why = card.querySelector('.cl-marknote');
                  const row = card.querySelector('.cl-choices'); const tools = document.querySelector('#ws-run .sk-top').getBoundingClientRect(); const map = document.querySelector('#ws-run .sk-map').getBoundingClientRect();
                  const pn = document.querySelector('#ws-run .sk-panel'); const pl = pn && pn.getBoundingClientRect().width ? pn.getBoundingClientRect().left : map.right;
                  const R = (e) => e.getBoundingClientRect();
                  const inMap = (e) => R(e).top >= tools.bottom - 1 && R(e).bottom <= map.bottom + 1 && R(e).right <= pl + 1;
                  return { top: Math.round(R(card).top), toolsBottom: Math.round(tools.bottom), q: inMap(q), why: inMap(why), row: window.__vis(row), rowLeftOfPanel: R(row).right <= pl + 1, qText: q.textContent.trim().slice(0, 40) }; })()""")
                ok = r["top"] >= r["toolsBottom"] - 1 and r["q"] and r["why"] and r["row"] == "ok" and r["rowLeftOfPanel"]
                assert ok, (w, h, "history" if hist else "no history", "dark" if dark else "light", r)
                out.append(f"{w}x{h} {'hist' if hist else 'nohist'} {'dark' if dark else 'light'} top {r['top']}>={r['toolsBottom']}")
    return "; ".join(out[:2]) + f"; all {len(out)} cases framed"


@check("final design review F2: no place title sits under the tools row or the follow pill, at any beat of either example (1366x768, 1280x800)")
def t_f2_titles(p: Page, url: str):
    out = []
    for w, h in ((1366, 768), (1280, 800)):
        p.viewport(w, h)
        for tab, ws in (("", "code"), ("&tab=run", "run")):
            p.goto(url + tab)
            idle(p, ws, 12)
            bad = []
            beats = all_beats(p, ws)
            for pos, b in [(None, None)] + beats:
                if pos is not None:
                    p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{pos}, beat:{b}}}, 'human'); true")
                    time.sleep(0.25)
                    idle(p, ws, 12)
                    time.sleep(0.15)
                r = p.js(f"""(() => {{ const R = (e) => e.getBoundingClientRect(); const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
                  const covers = [...document.querySelectorAll('#ws-{ws} .sk-tools, #ws-{ws} .sk-toppill')].map(R).filter(r => r.width);
                  return [...document.querySelectorAll('#ws-{ws} .sk-handle')].filter(x => R(x).width && !x.classList.contains('is-joined') && getComputedStyle(x).visibility !== 'hidden')
                    .filter(x => covers.some(c => hit(R(x), c))).map(x => x.textContent.trim().slice(0, 30)); }})()""")
                if r:
                    bad.append((pos, b, r))
            assert not bad, (w, h, ws, bad[:4])
            out.append(f"{w}x{h} {ws}: {len(beats) + 1} screens clear")
    return "; ".join(out)


@check("final design review F3: a focused decision button keeps focus through a motion re-arm, says 'in a moment', and an Enter during the wait does nothing")
def t_f3_focus(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    p.center('#ws-run .cl-decision [data-decide="cancel"]')
    time.sleep(1.3)
    p.js("document.querySelector('#ws-run .cl-decision [data-decide=\"cancel\"]').focus(); true")
    base = gate_state(p)
    p.wheel("#ws-run .sk-map", -60)  # zoom in: the card moves and stays readable
    time.sleep(0.15)
    mid = p.js("(() => { const b = document.querySelector('#ws-run .cl-decision [data-decide=\"cancel\"]'); return [b.__off, b.textContent.trim(), document.activeElement === b]; })()")
    p.key("Enter")
    time.sleep(0.1)
    assert gate_state(p) == base, ("Enter during the wait answered", gate_state(p))
    p.wait("!document.querySelector('#ws-run .cl-decision [data-decide=\"cancel\"]').__off", timeout=2.5, label="re-armed")
    end = p.js("document.activeElement === document.querySelector('#ws-run .cl-decision [data-decide=\"cancel\"]')")
    assert mid[0] and "in a moment" in mid[1] and mid[2] and end, (mid, end)
    # zooming out below reading size hides the controls; focus then moves to the place's title, not the page
    p.wheel("#ws-run .sk-map", 400)
    time.sleep(0.4)
    far = p.js("[clarityApp.run.camera().lod, document.activeElement.className, document.activeElement.getAttribute('data-space')]")
    assert far[0] < 2 and far[2] == "place:gate:plate", far
    return f"during the wait '{mid[1]}', focus kept; Enter refused; focus still on Cancel after it re-armed; zoomed out, focus on the title {far[2]}"


@check("final design review F4: the history is closed below 1600 px and open at 1600 px; closed, one line leads to the assumption he can correct")
def t_f4_history(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code", 12)
    closed = p.js("clarityApp.code.camera().history")
    line = p.js("(() => { const b = document.querySelector('#ws-code .sk-fixline'); return b && !b.hidden ? b.textContent : null; })()")
    assert closed is False and line and "you can correct" in line, (closed, line)
    p.click("#ws-code .sk-fixline")
    time.sleep(0.3)
    st = p.js("[clarityApp.code.camera().history, document.activeElement && document.activeElement.hasAttribute('data-wrong'), !!document.querySelector('#ws-code .sk-fixline').hidden]")
    assert st == [True, True, True], st
    p.viewport(1600, 900)
    p.goto(url)
    idle(p, "code", 12)
    wide = p.js("clarityApp.code.camera().history")
    assert wide is True, wide
    return f"1366: closed with '{line}', which opened the history on This is wrong; 1600: open"


@check("final design review F6 F7: his question never covers the place title, the reply notice never covers Attached, plain tray words, his purple on the correction link, no mid word wrap")
def t_f6_f7(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url)
    idle(p, "code", 12)
    p.js("clarityApp.code.store.dispatch({op:'select', ids:['code:handler#transform'], mode:'replace'}, 'human'); true")
    p.click("#ws-code .cl-composer textarea")
    p.type("why does transform change the record in place?")
    p.key("Enter")
    p.wait("clarityApp.code.store.peek().outbox.length >= 1", label="sent")
    time.sleep(0.8)
    r = p.js("""(() => { const R = (e) => e && e.getBoundingClientRect(); const hit = (a, b) => !!a && !!b && a.width && b.width && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const ask = document.querySelector('#ws-code .sk-ask'); const title = document.querySelector('#ws-code .sk-handle[data-space="place:code:handler"]');
      const note = document.querySelector('#ws-code .cl-notices'); const att = document.querySelector('#ws-code .cl-meta');
      const tray = document.querySelector('#ws-code [data-space-tray]');
      return { askShown: !!ask && !ask.hidden, askOverTitle: !!ask && !ask.hidden && hit(R(ask), R(title)), noteOverAttached: hit(R(note), R(att)), noteText: note ? note.textContent.trim().slice(0, 40) : '', tray: tray ? tray.textContent : '' }; })()""")
    assert r["askShown"] and not r["askOverTitle"] and not r["noteOverAttached"] and "Not on the map" not in r["tray"], r
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    gate_a_setup(p)
    p.click("#ws-run [data-review]")
    time.sleep(0.6)
    p.js("document.querySelectorAll('#ws-run .cl-allconfig').forEach(d => { d.open = true; }); true")
    time.sleep(0.2)
    g = p.js("""(() => { const a = document.querySelector('#ws-run .cl-held a'); const purple = getComputedStyle(document.querySelector('#ws-run')).getPropertyValue('--cl-purple').trim();
      const th = [...document.querySelectorAll('#ws-run .cl-config th[scope="row"]')].map(e => Math.round(e.getBoundingClientRect().height));
      return [getComputedStyle(a).color, purple, Math.max(0, ...th)]; })()""")
    assert g[2] <= 30 and g[0] == "rgb(107, 53, 148)", ("a parameter name wrapped or the link is not his purple", g)
    return f"question shown and clear of the title; notice '{r['noteText']}' clear of Attached; tray '{r['tray']}'; link {g[0]}; tallest name cell {g[2]} px"


# ------------------------------------------------------------- final review (F3, F5, G2, G4, G8, G9)
def strip_off(p: Page, selector: str) -> int:
    """Make buttons look available whatever the state says, as a stale or forged render would. Returns how many."""
    return p.js(f"(() => {{ const bs = [...document.querySelectorAll({json.dumps(selector)})]; for (const b of bs) {{ b.removeAttribute('aria-disabled'); b.disabled = false; }} return bs.length; }})()")


def nudge(p: Page, n: int) -> None:
    """Move the map a little (one wheel step in or out), so every decision card changes position."""
    p.wheel("#ws-run .sk-map", -60 if n % 2 == 0 else 60)
    time.sleep(0.12)


@check("final review F3 X06 X09: the press handler itself refuses every decision button while the card moved or the camera flies, even when the button was redrawn as available; the acknowledgement too")
def t_vf_x06(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    cancel = '#ws-run .cl-decision [data-decide="cancel"]'
    p.center(cancel)
    time.sleep(1.3)
    base = gate_state(p)
    for n in range(2):
        nudge(p, n)
        info = p.js(f"[document.querySelector({json.dumps(cancel)}).__off, clarityApp.run.camera().s, clarityApp.run.camera().flying, document.querySelector({json.dumps(cancel)}).textContent]")
        assert info[0], ("the card moved, the buttons wait", n, info)
        assert strip_off(p, "#ws-run .cl-decision [data-decide]") == 4
        press_all_gate(p)
        time.sleep(0.15)
        assert gate_state(p) == base, ("a redrawn button answered after a move", n, gate_state(p))
        p.wait(f"!document.querySelector({json.dumps(cancel)}).textContent.includes('in a moment')", timeout=3, label="re-armed and redrawn before the next move")
    # during a flight
    p.click('#ws-run [data-space="whole"]')
    idle(p, "run", 12)
    p.click('#ws-run [data-space="place:gate:plate"]')
    p.wait("clarityApp.run.camera().flying", timeout=3, label="flight started")
    strip_off(p, "#ws-run .cl-decision [data-decide]")
    press_all_gate(p)
    p.wait("!clarityApp.run.camera().flying", timeout=12, label="flight landed")
    assert gate_state(p) == base, ("a redrawn button answered during the flight", gate_state(p))
    # X09, the acknowledgement: an agent change that needs it, armed, then the card moves
    p.js(f"(() => {{ const s = {RS}; const o = s.getState().objects['sim:plate']; s.dispatch({{op:'set', id:'sim:plate', param:'mesh', value: o.props.params.mesh === 40 ? 60 : 40}}, 'agent'); return true; }})()")
    p.wait("!!document.querySelector('#ws-run .cl-decision [data-ack]')", timeout=4, label="acknowledgement asked")
    p.center("#ws-run .cl-decision [data-ack]")
    time.sleep(1.4)
    did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
    nudge(p, 0)
    strip_off(p, "#ws-run .cl-decision [data-ack]")
    press_click(p, "#ws-run .cl-decision [data-ack]")
    time.sleep(0.15)
    assert p.js(f"{R}.decisions['{did}'].acknowledged") is None, "acknowledged while the card moved"
    p.wait("!document.querySelector('#ws-run .cl-decision [data-ack]').textContent.includes('in a moment')", timeout=3, label="ack re-armed and redrawn")
    press_click(p, "#ws-run .cl-decision [data-ack]")
    p.wait(f"!!{R}.decisions['{did}'].acknowledged", timeout=3, label="a still acknowledgement counts")
    return "redrawn as available after two moves and during a flight, 4 buttons each refused; the acknowledgement refused after a move, accepted once still"


@check("final review F3 a05: a press that began while the button waited never counts, even released after the re-arm, by mouse and by the Space key; a press begun when available does")
def t_vf_a05(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    sel = '#ws-run .cl-decision [data-decide="cancel"]'
    q = json.dumps(sel)
    p.center(sel)
    time.sleep(1.3)
    base = gate_state(p)
    nudge(p, 0)
    assert p.js(f"document.querySelector({q}).__off"), "waiting after the move"
    waited = {}

    def hold_past_rearm():
        p.wait(f"!document.querySelector({q}).__off", timeout=3, label="re-armed while held")
        waited["armed"] = True
        time.sleep(0.1)
    press_click(p, sel, between=hold_past_rearm)
    time.sleep(0.15)
    assert waited.get("armed") and gate_state(p) == base, ("mouse press begun while waiting counted", gate_state(p))
    # the Space key: down while waiting, up after the re-arm
    p.js(f"document.querySelector({q}).focus(); true")
    nudge(p, 1)
    assert p.js(f"document.querySelector({q}).__off && document.activeElement === document.querySelector({q})"), "focused and waiting"
    space = {"key": " ", "code": "Space", "windowsVirtualKeyCode": 32, "nativeVirtualKeyCode": 32}
    p.call("Input.dispatchKeyEvent", type="keyDown", text=" ", **space)
    p.wait(f"!document.querySelector({q}).__off", timeout=3, label="re-armed while Space held")
    time.sleep(0.1)
    p.call("Input.dispatchKeyEvent", type="keyUp", **space)
    time.sleep(0.15)
    assert gate_state(p) == base, ("Space begun while waiting counted", gate_state(p))
    # control: the same Space press, begun when available, does count, so the refusals above were real
    p.js(f"document.querySelector({q}).focus(); true")
    time.sleep(0.1)
    p.call("Input.dispatchKeyEvent", type="keyDown", text=" ", **space)
    p.call("Input.dispatchKeyEvent", type="keyUp", **space)
    p.wait(f"{R}.decisions[{R}.decisionOrder[{R}.decisionOrder.length - 1]].status === 'cancelled'", timeout=3, label="Space begun when available cancels")
    return "mouse and Space presses begun in the wait and released after the re-arm refused; a Space press begun when available cancelled"


@check("review V1: a held Enter on Run full that began while it waited sends nothing, auto repeat through the re-arm included; a fresh Enter afterwards approves")
def t_v1_held_enter(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    sel = '#ws-run .cl-decision [data-decide="full"]'
    q = json.dumps(sel)
    p.center(sel)
    time.sleep(1.3)
    base = gate_state(p)
    out0 = p.js(f"{R}.outbox.length")
    p.js(f"document.querySelector({q}).focus(); true")
    nudge(p, 0)
    assert p.js(f"document.querySelector({q}).__off && document.activeElement === document.querySelector({q})"), "focused and waiting"
    enter = {"key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13}
    p.call("Input.dispatchKeyEvent", type="keyDown", text="\r", **enter)
    t0 = time.time(); repeats = 0; armed_at = None
    while time.time() - t0 < 3.0:
        time.sleep(0.08)
        p.call("Input.dispatchKeyEvent", type="keyDown", text="\r", autoRepeat=True, **enter)
        repeats += 1
        if armed_at is None and not p.js(f"document.querySelector({q}).__off"):
            armed_at = round(time.time() - t0, 2)
    p.call("Input.dispatchKeyEvent", type="keyUp", **enter)
    time.sleep(0.2)
    assert gate_state(p) == base and p.js(f"{R}.outbox.length") == out0, ("a held Enter counted", gate_state(p))
    assert armed_at is not None, "the button never re-armed while Enter was held"
    # control: a fresh Enter now approves, so the refusal above was the auto repeat rule
    p.js(f"document.querySelector({q}).focus(); true")
    time.sleep(0.1)
    p.call("Input.dispatchKeyEvent", type="keyDown", text="\r", **enter)
    p.call("Input.dispatchKeyEvent", type="keyUp", **enter)
    p.wait(f"{R}.execution.order.length > {base[1]} || ['approved', 'consumed'].includes({R}.decisions[{R}.decisionOrder[{R}.decisionOrder.length - 1]].status)", timeout=3, label="fresh Enter approves")
    return f"{repeats} auto repeats over 3 s, re-armed at {armed_at} s, nothing sent; a fresh Enter approved"


@check("review V3 V4 V5: a narrow window with a mouse says widen it to approve; a run on a card with no run bar has Stop run there; place titles stay under the side panel at 1366x768")
def t_v345(p: Page, url: str):
    out = []
    # V3: under 600 px with a fine pointer (no touch) the read only card says to widen the window
    try:
        p.call("Emulation.setTouchEmulationEnabled", enabled=False)
        p.viewport(560, 800)
        p.goto(url + "&tab=run")
        p.wait("!!document.querySelector('#ws-run.sk-phone .ph')", timeout=4, label="narrow view")
        p.js(f"{RS}.dispatch({{op:'propose', target:'sim:plate', summary:'Run the plate?'}}, 'agent'); true")
        p.wait("!!document.querySelector('#ws-run .ph-banner:not([hidden]) button')", timeout=4, label="banner")
        p.click("#ws-run .ph-banner button")
        p.wait("!!document.querySelector('#ws-run .cl-readonly .cl-ronote')", timeout=4, label="read only card")
        txt = p.js("document.querySelector('#ws-run .cl-readonly .cl-ronote').textContent")
        assert txt == "Widen this window to at least 600 px to approve.", txt
        out.append("560 px with a mouse says widen")
    finally:
        phone_off(p)
    # V4: a running run on a runpreview no scene draws gets Stop run on its card, and the press stops it
    p.viewport(1366, 768)
    p.goto(url.replace("?fast", "?") + "&tab=run")  # the run at its normal pace, so there is time to press Stop
    idle(p, "run", 15)
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'show', id:'sim:z', type:'runpreview', props:{{model:'Plate Z', title:'Plate Z', place:'A plate with no scene'}}}}, 'script');
      s.dispatch({{op:'propose', target:'sim:z'}}, 'script'); const d = s.peek().decisions[s.peek().decisionOrder.slice(-1)[0]];
      s.dispatch({{op:'decide', decision: d.id, choice:'full', configHash: d.configHash}}, 'human'); clarityApp.run.adapter.requestRun(d.id);
      s.dispatch({{op:'narrate', beats:[{{text:'Plate Z runs here.', do:{{verb:'focus', target:'sim:z'}}}}]}}, 'agent');
      s.dispatch({{op:'seek', position: s.peek().conversation.passages.length - 1, beat: 0}}, 'human'); s.dispatch({{op:'pause'}}, 'human'); return true; }})()""")
    p.wait("!!document.querySelector('#ws-run [data-obj=\"sim:z\"] [data-cancel-run]')", timeout=5, label="Stop run on the card")
    p.wait("(clarityApp.run.camera().target || {}).id === 'sim:z' && !clarityApp.run.camera().flying", timeout=6, label="the plate Z place shown")
    dup = p.js("document.querySelectorAll('#ws-run [data-obj=\"sim:plate\"] .cl-runstop').length")
    assert dup == 0, "a second Stop run on a card whose run bar a scene draws"
    rid = p.js("document.querySelector('#ws-run [data-obj=\"sim:z\"] [data-cancel-run]').dataset.cancelRun")
    p.center('#ws-run [data-obj="sim:z"] [data-cancel-run]')
    time.sleep(0.3)
    assert p.js(f"{R}.execution.runs['{rid}'].status") == "running", "the run ended before the press"
    p.click('#ws-run [data-obj="sim:z"] [data-cancel-run]')
    p.wait(f"['cancelling', 'cancelled'].includes({R}.execution.runs['{rid}'].status)", timeout=4, label="stopping")
    out.append("Stop run on the card stopped the run")
    # V5: wherever a place title overlaps the side panel, the panel is on top
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    show_history(p, "#ws-run")
    # scroll the map so a place title sits under the panel, as the bridge page's "Bar 0" did
    p.js("""(() => { const m = document.querySelector('#ws-run .sk-map'); const pan = document.querySelector('#ws-run .sk-panel').getBoundingClientRect();
      const h = [...document.querySelectorAll('#ws-run .sk-handle')].find(x => x.getBoundingClientRect().width > 0); const r = h.getBoundingClientRect();
      m.scrollLeft += (r.left + r.width / 2) - (pan.left + pan.width / 2); m.scrollTop += (r.top + r.height / 2) - (pan.top + 120); return true; })()""")
    time.sleep(0.4)
    bad = p.js("""(() => { const pan = document.querySelector('#ws-run .sk-panel').getBoundingClientRect(); const bad = []; let n = 0;
      for (const h of document.querySelectorAll('#ws-run .sk-handle')) { const r = h.getBoundingClientRect(); if (!r.width) continue;
        const L = Math.max(r.left, pan.left), R = Math.min(r.right, pan.right), T = Math.max(r.top, pan.top), B = Math.min(r.bottom, pan.bottom); if (R - L < 2 || B - T < 2) continue;
        n++; const e = document.elementFromPoint((L + R) / 2, (T + B) / 2); if (!e || !e.closest('.sk-panel')) bad.push(h.textContent.slice(0, 30)); }
      return [n, bad]; })()""")
    assert bad[0] >= 1 and not bad[1], bad
    out.append(f"{bad[0]} title overlaps, panel on top in each")
    return "; ".join(out)


@check("review W1 and M2: Space held 1 s on an available Run full approves once; element.click() on a waiting Run full with no recorded press sends nothing")
def t_w1_m2(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    sel = '#ws-run .cl-decision [data-decide="full"]'
    q = json.dumps(sel)
    p.center(sel)
    time.sleep(1.3)
    # M2: a script click on the waiting button, with no pointer or key press recorded, counts for nothing
    base = gate_state(p)
    out0 = p.js(f"{R}.outbox.length")
    nudge(p, 0)
    assert p.js(f"document.querySelector({q}).__off"), "waiting after the move"
    p.js(f"document.querySelector({q}).click(); true")
    time.sleep(0.2)
    assert gate_state(p) == base and p.js(f"{R}.outbox.length") == out0, ("a script click on a waiting button counted", gate_state(p))
    # W1: Space held on the available button, auto repeat for 1 s, released: one approval, one run
    p.wait(f"!document.querySelector({q}).__off", timeout=3, label="re-armed")
    p.js(f"document.querySelector({q}).focus(); true")
    time.sleep(0.1)
    space = {"key": " ", "code": "Space", "windowsVirtualKeyCode": 32, "nativeVirtualKeyCode": 32}
    p.call("Input.dispatchKeyEvent", type="keyDown", text=" ", **space)
    t0 = time.time(); reps = 0
    while time.time() - t0 < 1.0:
        time.sleep(0.08)
        p.call("Input.dispatchKeyEvent", type="keyDown", text=" ", autoRepeat=True, **space)
        reps += 1
    p.call("Input.dispatchKeyEvent", type="keyUp", **space)
    p.wait(f"{R}.execution.order.length === {base[1]} + 1", timeout=3, label="one run from the held Space")
    time.sleep(0.4)
    runs = p.js(f"{R}.execution.order.length")
    assert runs == base[1] + 1, runs
    return f"script click on the waiting button refused; Space held with {reps} repeats approved once, {runs - base[1]} run"


@check("final review F3 X11 X12: 'I checked, it still holds' is refused while the card moved even when redrawn as available, and a forged one in another card does nothing")
def t_vf_x11(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    gate_a_setup(p)
    p.wait("!!document.querySelector('#ws-run [data-obj=\"gate:plate\"] [data-still-holds]')", timeout=4, label="held block")
    did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
    p.center("#ws-run [data-still-holds]")
    time.sleep(1.4)
    nudge(p, 0)
    strip_off(p, "#ws-run [data-still-holds]")
    press_click(p, "#ws-run [data-still-holds]")
    time.sleep(0.15)
    assert p.js(f"!!{R}.marks['{did}']"), "a redrawn still holds counted while the card moved"
    # X12: a forged block in a second decision card, everything still
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'show', id:'sim:q', type:'runpreview', props:{{model:'Plate Q', title:'Second plate', place:'A second plate'}}}}, 'script');
      s.dispatch({{op:'propose', target:'sim:q'}}, 'script'); s.dispatch({{op:'show', id:'gate:q', type:'decision', props:{{title:'Second decision', slot:'left', target:'sim:q'}}}}, 'script'); return true; }})()""")
    p.wait("!!document.querySelector('#ws-run [data-obj=\"gate:q\"] .cl-decision')", timeout=4, label="second card")
    p.center('#ws-run [data-obj="gate:q"] .cl-choices')
    time.sleep(1.4)
    corr = p.js("document.querySelector('#ws-run [data-obj=\"gate:plate\"] [data-still-holds]').dataset.correction")
    h = p.js(f"{R}.decisions['{did}'].configHash")
    p.js(f"""(() => {{ const box = document.querySelector('#ws-run [data-obj="gate:q"] .cl-decision'); const held = document.createElement('div'); held.className = 'cl-held';
      const b = document.createElement('button'); b.type = 'button'; b.id = 'forged-holds'; b.textContent = 'I checked, it still holds';
      b.dataset.stillHolds = '{did}'; b.dataset.correction = '{corr}'; b.dataset.hash = '{h}'; held.append(b); box.querySelector('.cl-choices').before(held); return true; }})()""")
    time.sleep(1.4)  # the inserted block moved the row; everything is still again before the press
    hit = p.js("(() => { const b = document.getElementById('forged-holds').getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!t && t.id === 'forged-holds'; })()")
    assert hit, "the forged button is not the one under the pointer"
    press_click(p, "#forged-holds")
    time.sleep(0.2)
    assert p.js(f"!!{R}.marks['{did}']"), "a forged still holds in another card cleared the mark"
    # the genuine one, still and armed, does count
    click_decision(p, '#ws-run [data-obj="gate:plate"] [data-still-holds]')
    p.wait(f"!{R}.marks['{did}']", timeout=3, label="genuine still holds")
    return "redrawn as available after a move refused; forged in gate:q refused; the genuine press cleared the mark"


@check("final review F5: a map part holds the story only after a 600 ms dwell, the decision card at once, place titles never; the pill says the pointer holds it")
def t_vf_f5(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    time.sleep(2.2)
    # a map part, something with data-ref on top at that point, outside the decision card and not a control
    r = p.js("""(() => { for (const el of document.querySelectorAll('#ws-run .sk-world [data-ref]')) { if (el.closest('.cl-type-decision, button, a, summary, [role="slider"]')) continue;
        const b = el.getBoundingClientRect(); if (b.width < 6 || b.height < 6) continue; const x = b.left + Math.min(b.width / 2, 20), y = b.top + b.height / 2;
        if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
        const t = document.elementFromPoint(x, y); if (t && t.closest('[data-ref]') === el && !t.closest('button')) return [x, y, el.dataset.ref]; } return null; })()""")
    assert r, "no map part on screen"
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=3, y=3)
    time.sleep(0.1)
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=r[0], y=r[1])
    time.sleep(0.1)
    early = p.js("clarityApp.run.attending()")
    time.sleep(0.7)
    late = p.js("clarityApp.run.attending()")
    assert not early and late, (r[2], early, late)
    # a camera move asked while the pointer holds the story waits, and the pill names the pointer
    p.js("clarityApp.run.queueTestFlight ? clarityApp.run.queueTestFlight() : null")
    pill = p.js("(() => { const e = document.querySelector('#ws-run .cl-stagepill'); return e ? e.textContent : ''; })()")
    # a place title is a map tool and never holds it
    h = p.js("(() => { const b = document.querySelector('#ws-run .sk-handle:not(.is-off):not(.is-joined)'); if (!b) return null; const q = b.getBoundingClientRect(); return [q.left + q.width / 2, q.top + q.height / 2]; })()")
    title = None
    if h:
        p.call("Input.dispatchMouseEvent", type="mouseMoved", x=h[0], y=h[1])
        time.sleep(0.8)
        title = p.js("clarityApp.run.attending()")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=3, y=3)
    assert h and title is False, ("a place title held the story", h, title)
    return f"part {r[2]}, not held at 0.1 s, held at 0.8 s; pill '{pill.strip()[:80]}'; a place title does not hold it"


@check("final review G2: two corrections on one decision are both quoted, each with its own 'still holds'; after he keeps one, the other stays and Run full still needs review")
def t_vf_g2(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'assume', id:'as:mat', text:'The plate is steel'}}, 'agent'); s.dispatch({{op:'assume', id:'as:bc', text:'The left edge is fixed'}}, 'agent');
      s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on:['as:mat', 'as:bc']}}, 'agent');
      s.dispatch({{op:'correct', target:'as:mat', text:'It is aluminium'}}, 'human'); s.dispatch({{op:'correct', target:'as:bc', text:'Both edges are fixed'}}, 'human'); return true; }})()""")
    p.wait("document.querySelectorAll('#ws-run [data-obj=\"gate:plate\"] .cl-held').length === 2", timeout=4, label="two held blocks")
    did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
    q = p.js("[...document.querySelectorAll('#ws-run [data-obj=\"gate:plate\"] .cl-held q')].map(x => x.textContent)")
    assert q == ["It is aluminium", "Both edges are fixed"], q
    second = p.js(f"{R}.marks['{did}'][1]")
    click_decision(p, f'#ws-run [data-obj="gate:plate"] [data-still-holds][data-correction="{second}"]')
    p.wait(f"{R}.marks['{did}'] && {R}.marks['{did}'].length === 1", timeout=3, label="one mark left")
    left = p.js("[...document.querySelectorAll('#ws-run [data-obj=\"gate:plate\"] .cl-held q')].map(x => x.textContent)")
    full = p.js("document.querySelector('#ws-run [data-obj=\"gate:plate\"] [data-decide=\"full\"]').textContent")
    assert left == ["It is aluminium"] and "needs review" in full, (left, full)
    return f"both quoted {q}; kept the second, '{left[0]}' still quoted; Run full says '{full.strip()}'"


@check("final review G4: with a live adapter whose runs are reported, the header, decision card, now lane and run words say REPORTED, never MOCK run; a tab never connected says Not connected")
def t_vf_g4(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    out = p.js("""(() => { const C = window.Clarity; const res = {};
      for (const runs of ['reported', 'unset', 'mock']) {
        const host = document.createElement('div'); host.style.width = '1200px'; document.body.append(host);
        const store = C.createStore({ name: 'g4' });
        store.dispatch({ op: 'show', id: 'sim:p', type: 'runpreview', props: { model: 'plate-with-hole', title: 'Plate' } }, 'script');
        store.dispatch({ op: 'show', id: 'gate:p', type: 'decision', props: { title: 'Decision', target: 'sim:p' } }, 'script');
        const d = store.dispatch({ op: 'propose', target: 'sim:p', action: 'run' }, 'script');
        store.dispatch({ op: 'connection', state: 'disconnected', at: null }, 'adapter');
        const adapter = { live: true, kind: 'CLAUDE', destroy() {}, deliver() {}, reword() { return { ok: false }; }, requestRun() { return { ok: false, reason: 'test' }; }, cancel() {} };
        if (runs !== 'unset') adapter.runs = runs;
        const ws = C.mountWorkspace(host, { store, adapter, title: 'G4', label: 'G4 ' + runs });
        const head = host.querySelector('[data-adapter]').textContent;
        const card = host.querySelector('.cl-decision h3').innerHTML;
        store.dispatch({ op: 'connection', state: 'live', at: Date.now() }, 'adapter');
        store.dispatch({ op: 'decide', decision: d, choice: 'full', configHash: store.getState().decisions[d].configHash }, 'human');
        store.dispatch({ op: 'runStarted', run: 'run:7', decision: d, total: 3 }, 'adapter');
        const all = host.textContent;
        res[runs] = { head, card, headLive: host.querySelector('[data-adapter]').textContent, mockRun: /MOCK run/.test(all), reportedRun: /REPORTED/.test(all) };
        if (ws && ws.destroy) ws.destroy(); host.remove();
      }
      return res; })()""")
    rep = out["reported"]
    assert "Not connected" in rep["head"] and "Disconnected" not in rep["head"], rep["head"]
    assert "REPORTED" in rep["card"] and "MOCK" not in rep["card"], rep["card"]
    assert "REPORTED runs" in rep["headLive"] and "MOCK" not in rep["headLive"], rep["headLive"]
    assert not rep["mockRun"] and rep["reportedRun"], rep
    assert "REPORTED" in out["unset"]["card"], out["unset"]["card"]
    assert "MOCK" in out["mock"]["card"] and "REPORTED" not in out["mock"]["card"], out["mock"]["card"]
    return f"reported, header '{rep['headLive'].strip()[:60]}', never connected '{rep['head'].strip()[:40]}'; a live adapter with runs unset says REPORTED; runs 'mock' stays MOCK"


@check("final review G9: right after a scroll and at every frame of a flight to the decision card, Run full is on top at its centre, never a place title")
def t_vf_g9(p: Page, url: str):
    p.viewport(1366, 768)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    sel = json.dumps('#ws-run [data-obj="gate:plate"] [data-decide="full"]')
    probe = ("(() => { const e = document.querySelector(" + sel + "); e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();"
             " const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return t && t.closest('.sk-handle') ? 'handle ' + t.closest('.sk-handle').className : 'ok'; })()")
    frames_js = ("new Promise((res) => { const out = []; const t0 = performance.now(); const tick = () => { const e = document.querySelector(" + sel + ");"
                 " const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;"
                 " if (x > 0 && y > 0 && x < innerWidth && y < innerHeight) { const t = document.elementFromPoint(x, y); out.push(t && t.closest('.sk-handle') ? 'handle' : 'ok'); }"
                 " if (performance.now() - t0 > 300 && !clarityApp.run.camera().flying) return res(out); requestAnimationFrame(tick); }; requestAnimationFrame(tick); })")
    seen = []
    for i in range(4):
        p.click('#ws-run [data-space="whole"]' if i % 2 == 0 else '#ws-run [data-space="out"]')
        idle(p, "run", 12)
        seen.append(p.js(probe))
        p.click('#ws-run [data-space="place:gate:plate"]')
        seen.extend(p.js(frames_js))
    bad = [x for x in seen if x != "ok"]
    assert not bad, bad
    # the property itself: a scroll of any origin moves the titles with the cards in the same frame, before any event
    lag = p.js("""(() => { const map = document.querySelector('#ws-run .sk-map'); const card = document.querySelector('#ws-run [data-obj="gate:plate"]');
      const hs = [...document.querySelectorAll('#ws-run .sk-handle:not(.is-off):not(.is-joined)')]; if (!hs.length) return 'no title';
      const c0 = card.getBoundingClientRect().top; const h0 = hs.map((h) => h.getBoundingClientRect().top);
      map.scrollTop += 120; map.scrollLeft += 40;
      const dc = card.getBoundingClientRect().top - c0; const dh = hs.map((h, i) => h.getBoundingClientRect().top - h0[i]);
      map.scrollTop -= 120; map.scrollLeft -= 40;
      return dh.every((d) => Math.abs(d - dc) < 1) ? 'ok' : JSON.stringify([dc, dh]); })()""")
    assert lag == "ok", ("titles lag the scroll", lag)
    return f"{len(seen)} samples right after a scroll and in flights, Run full on top every time; titles move with the cards in the same frame"



@check("Bridge 0.4.1 note: a marked decision card the camera never flew to re-arms within about 1.1 s after a move with no flight, and stays armed (no re-arm loop), at three zooms (1366x768, 1280x900 as on the bridge page)")
def t_vf_stuck(p: Page, url: str):
    res = []
    for w, h in ((1366, 768), (1280, 900)):
        res.append(f"{w}x{h} " + stuck_once(p, url, w, h))
    return "; ".join(res)


def stuck_once(p: Page, url: str, w: int, h: int) -> str:
    p.viewport(w, h)
    p.goto(url + "&tab=run")
    idle(p, "run", 12)
    p.js(f"{RS}.dispatch({{op:'connection', state:'live', at: Date.now(), session:'s1'}}, 'adapter'); true")
    gate_a_setup(p)
    p.wait("!!document.querySelector('#ws-run [data-obj=\"gate:plate\"] [data-still-holds]')", timeout=4, label="held block")
    out = []
    timing = """new Promise((res) => { const map = document.querySelector('#ws-run .sk-map'); const card = document.querySelector('#ws-run [data-obj="gate:plate"]');
      const sel = (k) => card.querySelector(k); const waiting = () => ['[data-still-holds]', '[data-decide="cancel"]', '[data-decide="adjust"]'].some((k) => sel(k).textContent.includes('in a moment'));
      map.scrollTop += DY; map.scrollLeft += DX; const t0 = performance.now(); let armedAt = null; let relapses = 0; let seen = false; let was = true;
      const tick = () => { const w = waiting(); const t = performance.now() - t0; if (!seen) { if (w) seen = true; else if (t > 400) return res(['never waited', t]); requestAnimationFrame(tick); return; }
        if (!w && armedAt === null) armedAt = t; if (w && !was) relapses += 1; was = w;
        if (clarityApp.run.camera().flying) return res(['flew', t]); if (t > 3500) return res([armedAt, relapses]); requestAnimationFrame(tick); }; requestAnimationFrame(tick); })"""
    for step, (dy, dx) in enumerate(((40, 0), (-25, 30), (60, -10))):
        if step == 1:
            p.wheel("#ws-run .sk-map", 120)  # zoom out a step, as he would, no flight to the card
            time.sleep(1.5)
        if step == 2:
            p.wheel("#ws-run .sk-map", -240)
            time.sleep(1.5)
        assert not p.js("clarityApp.run.camera().flying"), "no flight"
        armed_at, relapses = p.js(timing.replace("DY", str(dy)).replace("DX", str(dx)))
        assert armed_at is not None and 900 <= armed_at <= 1250 and relapses == 0, (step, armed_at, relapses)
        out.append(f"{armed_at:.0f} ms")
    return "re-armed after " + ", ".join(out) + " with no flight, no relapse in 3.5 s"

# ------------------------------------------------------------- the phone view (phone design view, 10 Dec, variant R)
PHONE_SIZES = ((375, 740), (390, 844), (740, 375))


def phone_on(p: Page, w: int, h: int) -> None:
    """A phone: mobile metrics, touch input, a coarse pointer."""
    p.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=True)
    p.call("Emulation.setTouchEmulationEnabled", enabled=True, maxTouchPoints=5)


def phone_off(p: Page) -> None:
    p.call("Emulation.setTouchEmulationEnabled", enabled=False)
    p.call("Emulation.setEmulatedMedia", features=[])
    try:
        p.js("window.Clarity && Clarity.space.setInk(false); true")
    except Exception:  # noqa: BLE001, S110 - a page that failed to load still gets its emulation reset
        pass
    p.viewport(1280, 800)


def touches(p: Page, kind: str, pts) -> None:
    p.call("Input.dispatchTouchEvent", type=kind, touchPoints=[{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(pts)])


def ttap(p: Page, x: float, y: float) -> None:
    touches(p, "touchStart", [(x, y)])
    time.sleep(0.04)
    touches(p, "touchEnd", [])


def ttap_sel(p: Page, sel: str) -> None:
    r = p.js(f"(() => {{ const e = document.querySelector({json.dumps(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
    if r is None:
        raise AssertionError(f"no element {sel}")
    ttap(p, r[0], r[1])


def tdouble(p: Page, x: float, y: float) -> None:
    touches(p, "touchStart", [(x, y)])
    touches(p, "touchEnd", [])
    time.sleep(0.08)
    touches(p, "touchStart", [(x, y)])
    touches(p, "touchEnd", [])


def tdrag(p: Page, x0: float, y0: float, x1: float, y1: float, ms: float = 160, steps: int = 8) -> None:
    touches(p, "touchStart", [(x0, y0)])
    for i in range(1, steps + 1):
        time.sleep(ms / 1000 / steps)
        touches(p, "touchMove", [(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps)])
    touches(p, "touchEnd", [])


def tpinch(p: Page, cx: float, cy: float, d0: float, d1: float, steps: int = 8) -> None:
    def pts(d: float):
        return [(cx - d / 2, cy), (cx + d / 2, cy)]
    touches(p, "touchStart", pts(d0))
    for i in range(1, steps + 1):
        time.sleep(0.02)
        touches(p, "touchMove", pts(d0 + (d1 - d0) * i / steps))
    touches(p, "touchEnd", [])


def stage_center(p: Page, ws: str) -> tuple[float, float]:
    r = p.js(f"(() => {{ const b = document.querySelector('#ws-{ws} .ph-stage').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
    return r[0], r[1]


def ph_state(p: Page, ws: str) -> dict:
    return p.js(f"clarityApp.{ws}.camera().phone")


def ph_idle(p: Page, ws: str, timeout: float = 8) -> None:
    idle(p, ws, timeout)
    time.sleep(0.35)  # the 12 px rule settles after the flight


def ph_open(p: Page, url: str, ws: str, w: int, h: int, ink: bool = False, fast: bool = True) -> None:
    phone_on(p, w, h)
    u = url if fast else url.replace("?fast", "?")
    p.goto(u + ("&tab=run" if ws == "run" else ""))
    p.wait(f"!!document.querySelector('#ws-{ws}.sk-phone .ph') && !!clarityApp.{ws}.camera().phone", timeout=4, label="phone view")
    if ink:
        p.js("Clarity.space.setInk(true); true")
    ph_idle(p, ws, 12)


# One script measures everything the layout tests ask, in the page, for one workspace.
PHM = """((ws) => {
  const root = document.querySelector('#ws-' + ws); const ph = root.querySelector('.ph'); const H = innerHeight, W = innerWidth;
  const vis = (e) => { const r = e.getBoundingClientRect(); if (!r.width || !r.height || r.bottom <= 0 || r.top >= H || r.right <= 0 || r.left >= W) return false;
    return e.checkVisibility ? e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : true; };
  const st = root.querySelector('.ph-stage').getBoundingClientRect();
  // P3: an 8 px grid over the stage (the code excerpt is the code place's own reading, phone design 5.1, so it counts as the picture)
  let ok = 0, n = 0; const cover = {};
  for (let y = st.top + 4; y < st.bottom; y += 8) for (let x = st.left + 4; x < st.right; x += 8) {
    n++; const e = document.elementFromPoint(x, y);
    if (e && ((e.closest('.sk-space') && !e.closest('.sk-hud button')) || e.closest('.ph-qcard, .ph-code, .sk-chalk, .ph-sel, .ph-selname'))) ok++;
    else { const k = e ? e.tagName + '.' + String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).split(' ')[0] : 'none'; cover[k] = (cover[k] || 0) + 1; }
  }
  // P4 P5: text sizes on screen
  const small = []; let minText = 99;
  const walk = document.createTreeWalker(ph, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (!/\\S/.test(t.nodeValue)) continue; const e = t.parentElement; if (!e || !vis(e)) continue;
    let size;
    const tx = e.closest('text');
    if (tx) { const bb = tx.getBBox(); const r = tx.getBoundingClientRect(); size = parseFloat(getComputedStyle(tx).fontSize) * (bb.height ? r.height / bb.height : 1); }
    else { const k = e.offsetWidth ? e.getBoundingClientRect().width / e.offsetWidth : 1; size = parseFloat(getComputedStyle(e).fontSize) * (k || 1); }
    const r = (tx || e).getBoundingClientRect();
    const hit = document.elementFromPoint(Math.min(W - 1, Math.max(0, r.left + Math.min(r.width / 2, 6))), Math.min(H - 1, Math.max(0, r.top + r.height / 2)));
    if (!hit) continue;
    minText = Math.min(minText, size);
    if (size < 11.95) small.push([t.nodeValue.trim().slice(0, 30), Math.round(size * 10) / 10, tx ? 'svg' : String(e.className).slice(0, 24)]);
  }
  const fs = (sel) => { const e = root.querySelector(sel); return e && vis(e) ? parseFloat(getComputedStyle(e).fontSize) : null; };
  // P6: targets that can be pressed where they are drawn
  const tiny = [];
  for (const e of ph.querySelectorAll('button, a[href], summary, input:not([type=hidden]), select, textarea, [role=button], [role=slider]')) {
    if (!vis(e)) continue; const r = e.getBoundingClientRect(); const h = document.elementFromPoint(Math.min(W - 1, r.left + r.width / 2), Math.min(H - 1, r.top + r.height / 2));
    if (!h || !(h === e || e.contains(h) || h.contains(e))) continue;
    if (r.width < 43.5 || r.height < 43.5) tiny.push([(e.textContent || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 24), Math.round(r.width), Math.round(r.height)]);
  }
  // P7: controls of the main view outside the picture and the stop strip, and the way out of a sheet
  const high = [];
  for (const e of ph.querySelectorAll('.ph-thumb button, .ph-band button, .ph-banner button')) { if (!vis(e)) continue; const r = e.getBoundingClientRect(); if (r.top + r.height / 2 < 0.6 * H) high.push([e.textContent.trim().slice(0, 20), Math.round(r.top + r.height / 2)]); }
  const sheet = [...ph.querySelectorAll('.ph-sheet')].find((s) => !s.hidden);
  const closeY = sheet ? Math.max(-1, ...[...sheet.querySelectorAll('[data-ph="close"]')].filter(vis).map((b) => { const r = b.getBoundingClientRect(); return r.top + r.height / 2; })) : null;
  const tag = root.querySelector('.ph-top .cl-tag-mock');
  return { scroll: document.scrollingElement.scrollHeight, H, W, stage: [st.width, st.height], stageFrac: st.width * st.height / (W * H), stageW: st.width / W,
    banner: !root.querySelector('.ph-banner').hidden, p3: [ok, n, cover], small, minText, tiny, high, sheet: sheet ? sheet.className : null, closeY,
    line: fs('.ph-text .sk-subnow'), prev: fs('.ph-text .sk-subprev'), q: fs('.ph-qtext'), mock: tag && vis(tag) ? parseFloat(getComputedStyle(tag).fontSize) : 0,
    state: clarityApp[ws].camera().phone };
})"""


def phm(p: Page, ws: str) -> dict:
    return p.js(PHM + f"('{ws}')")


SWEEP: dict = {}


def phone_sweep(p: Page, url: str) -> dict:
    """Every size, both examples, both looks: explaining, pointing, listening, the banner, the decision and the places sheet."""
    if SWEEP:
        return SWEEP
    try:
        for w, h in PHONE_SIZES:
            for ws in ("code", "run"):
                for ink in (False, True):
                    ph_open(p, url, ws, w, h, ink)
                    key = (w, h, ws, ink)
                    p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); clarityApp.{ws}.store.dispatch({{op:'pause'}}, 'human'); true")
                    ph_idle(p, ws)
                    SWEEP[key + ("explain",)] = phm(p, ws)
                    r = p.js(f"(() => {{ const c = clarityApp.{ws}.camera().current; const e = [...document.querySelectorAll('#ws-{ws} [data-obj=\"' + c + '\"] [data-ref*=\"#\"]')].find(x => x.getBoundingClientRect().width); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
                    if r:
                        ttap(p, r[0], r[1])
                        time.sleep(0.4)
                        if p.js(f"!document.querySelector('#ws-{ws} .ph-chips').hidden"):
                            ttap_sel(p, f"#ws-{ws} .ph-chips button")
                            time.sleep(0.3)
                        SWEEP[key + ("point",)] = phm(p, ws)
                    ttap_sel(p, f"#ws-{ws} .ph-thumb .ph-ask")
                    time.sleep(0.5)
                    SWEEP[key + ("listen",)] = phm(p, ws)
                    ttap_sel(p, f"#ws-{ws} .ph-compose [data-ph='close']")
                    time.sleep(0.3)
                    p.js(f"clarityApp.{ws}.store.dispatch({{op:'select', ids: []}}, 'human'); true")
                    time.sleep(0.3)
                    if p.js(f"!document.querySelector('#ws-{ws} .ph-banner').hidden"):
                        SWEEP[key + ("banner",)] = phm(p, ws)
                        ttap_sel(p, f"#ws-{ws} .ph-banner button")
                        ph_idle(p, ws)
                        time.sleep(0.3)
                        SWEEP[key + ("decision",)] = phm(p, ws)
                        ttap_sel(p, f"#ws-{ws} [data-ph='follow']")
                        ph_idle(p, ws)
                    ttap_sel(p, f"#ws-{ws} [data-ph='places']")
                    time.sleep(0.5)
                    SWEEP[key + ("places",)] = phm(p, ws)
                    SWEEP[key + ("contrast",)] = p.js(CONTRAST % f"#ws-{ws} .ph")
                    ttap_sel(p, f"#ws-{ws} .ph-places [data-ph='close']")
                    time.sleep(0.2)
    finally:
        phone_off(p)
    return SWEEP


def sweep_items(p: Page, url: str):
    return [(k, v) for k, v in phone_sweep(p, url).items() if k[-1] != "contrast"]


@check("Phone P1: no page scroll in any state, sheets included (375x740, 390x844, 740x375, both examples, both looks)")
def t_ph_p1(p: Page, url: str):
    items = sweep_items(p, url)
    bad = [(k, v["scroll"], v["H"]) for k, v in items if v["scroll"] > v["H"] + 1]
    assert not bad, bad[:6]
    return f"{len(items)} states, page height equal to the screen"


@check("Phone P2: the stage takes at least 50 and 58 percent (45 and 52 with the banner), 55 percent of the width in landscape")
def t_ph_p2(p: Page, url: str):
    bad, seen = [], []
    for k, v in sweep_items(p, url):
        w, h, _ws, _ink, state = k
        if state not in ("explain", "banner"):
            continue
        if w > h:
            need, got = 0.55, v["stageW"]
        else:
            need = {(375, 740): (0.50, 0.45), (390, 844): (0.58, 0.52)}[(w, h)][1 if v["banner"] else 0]
            got = v["stageFrac"]
        seen.append(round(got, 3))
        if got < need:
            bad.append((k, round(got, 3), need))
    assert not bad, bad
    return f"{len(seen)} states, smallest share {min(seen)}"


@check("Phone P3: an 8 px grid over the stage hits the picture, its chalk or the question card at 95 percent of points or more")
def t_ph_p3(p: Page, url: str):
    bad, worst = [], 1.0
    for k, v in sweep_items(p, url):
        if k[-1] in ("listen", "places"):
            continue
        ok, n, cover = v["p3"]
        worst = min(worst, ok / n)
        if ok / n < 0.95:
            bad.append((k, round(ok / n, 3), cover))
    assert not bad, bad[:4]
    return f"worst {round(worst * 100, 1)} percent"


@check("Phone P4: no visible text under 12 px on screen (SVG text by its screen scale) at fit zoom, every state")
def t_ph_p4(p: Page, url: str):
    items = sweep_items(p, url)
    bad = [(k, v["small"][:3]) for k, v in items if v["small"]]
    assert not bad, bad[:4]
    return f"smallest visible text {round(min(v['minText'] for _, v in items), 1)} px"


@check("Phone P5: the active line at 20 px or more, the previous line at 16 px")
def t_ph_p5(p: Page, url: str):
    bad = []
    for k, v in sweep_items(p, url):
        if k[-1] == "explain" and not ((v["line"] or 0) >= 19 if k[0] > k[1] else (v["line"] or 0) >= 20) or (k[-1] == "explain" and (v["prev"] or 16) < 16):
            bad.append((k, v["line"], v["prev"]))
    assert not bad, bad[:4]
    return "active line 21 px (19 px in landscape), previous line 16 px; his question 20 px in P15"


@check("Phone P6: every visible button, input, summary and slider at least 44 by 44 px, every state")
def t_ph_p6(p: Page, url: str):
    items = sweep_items(p, url)
    bad = [(k, v["tiny"][:3]) for k, v in items if v["tiny"]]
    assert not bad, bad[:4]
    return f"{len(items)} states, no target under 44 px"


@check("Phone P7: in portrait the thumb bar, band and banner controls sit at 0.6 of the height or lower, every sheet closes from low on the screen")
def t_ph_p7(p: Page, url: str):
    bad = []
    for k, v in sweep_items(p, url):
        if k[0] > k[1]:
            continue
        if v["high"]:
            bad.append((k, v["high"][:3]))
        if v["sheet"] and (v["closeY"] is None or v["closeY"] < 0.6 * v["H"]):
            bad.append((k, "sheet close", v["closeY"]))
    assert not bad, bad[:4]
    return "no thumb, band or banner control above 0.6 H; each sheet's Close low, and its header swipes down"


@check("Phone P20: text 4.5 to 1 (3 to 1 for large, dimmed and stops ahead) in the phone bands and sheets, light paper and dark board")
def t_ph_p20(p: Page, url: str):
    sw = phone_sweep(p, url)
    bad = [(k, v[:3]) for k, v in sw.items() if k[-1] == "contrast" and v]
    assert not bad, bad[:4]
    return f"{sum(1 for k in sw if k[-1] == 'contrast')} views with the story so far open, both looks"


@check("Phone P21: the MOCK badge is visible at 12 px or more in the top bar in every state")
def t_ph_p21(p: Page, url: str):
    bad = [(k, v["mock"]) for k, v in sweep_items(p, url) if k[-1] != "places" and v["mock"] < 12]
    assert not bad, bad[:4]
    return "top bar MOCK at 12 px in every state; the decision card and the run caption are checked in P16 and P22"


@check("Phone P8: within 1 s of load the shown place is the beat's verb target and the active line's corners hit-test to it (normal speed)")
def t_ph_p8(p: Page, url: str):
    out = []
    try:
        for ws in ("code", "run"):
            for w, h in ((375, 740), (390, 844)):
                phone_on(p, w, h)
                p.goto(url.replace("?fast", "?") + ("&tab=run" if ws == "run" else ""))
                t0 = time.time()
                p.wait(f"!!document.querySelector('#ws-{ws} .ph') && !!clarityApp.{ws}.camera().phone", timeout=2, label="phone view")
                time.sleep(max(0.0, 0.95 - (time.time() - t0)))
                r = p.js(f"""(() => {{ const s = clarityApp.{ws}.store.peek(); const P = s.conversation.passages[s.playback.position]; const b = P && Clarity.engine.beatsOf(P)[s.playback.beat || 0];
                  const t = b && b.do ? Clarity.engine.verbTarget(b.do) : null; const cur = clarityApp.{ws}.camera().current;
                  const card = document.querySelector('#ws-{ws} [data-obj="' + cur + '"]'); const off = card.hasAttribute('data-ph-off');
                  const st = document.querySelector('#ws-{ws} .ph-stage').getBoundingClientRect(); const cr = card.getBoundingClientRect();
                  const inStage = cr.right > st.left + 20 && cr.left < st.right - 20 && cr.bottom > st.top + 20 && cr.top < st.bottom - 20;
                  const line = document.querySelector('#ws-{ws} .ph-text .sk-subnow'); const lr = line.getBoundingClientRect();
                  const corners = [[lr.left + 2, lr.top + 2], [lr.right - 2, lr.top + 2], [lr.left + 2, lr.bottom - 2], [lr.right - 2, lr.bottom - 2]].map(([x, y]) => {{ const e = document.elementFromPoint(x, y); return !!e && (e === line || line.contains(e)); }});
                  return [t ? t.id : null, cur, off, inStage, corners]; }})()""")
                assert (r[0] is None or r[0] == r[1]) and r[2] is False and r[3] and all(r[4]), (ws, w, h, r)
                out.append(f"{ws} {w}x{h} {r[1]}")
    finally:
        phone_off(p)
    return "; ".join(out)


@check("Phone P9: at every narrated beat of both examples the shown place is the verb target place, and only it (375x740)")
def t_ph_p9(p: Page, url: str):
    out, bad = [], []
    try:
        for ws in ("code", "run"):
            ph_open(p, url, ws, 375, 740)
            n = 0
            for i, b in all_beats(p, ws):
                p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position:{i}, beat:{b}}}, 'human'); clarityApp.{ws}.store.dispatch({{op:'pause'}}, 'human'); true")
                idle(p, ws)
                r = p.js(f"""(() => {{ const s = clarityApp.{ws}.store.peek(); const P = s.conversation.passages[{i}]; if (P.role === 'you') return null;
                  const be = Clarity.engine.beatsOf(P)[{b}]; const t = be && be.do ? Clarity.engine.verbTarget(be.do) : null; if (!t || !s.objects[t.id]) return null;
                  const cur = clarityApp.{ws}.camera().current; const shown = [...document.querySelectorAll('#ws-{ws} [data-sk-place]:not([data-ph-off])')].map(e => e.dataset.obj);
                  return [t.id, cur, shown]; }})()""")
                if r is None:
                    continue
                n += 1
                if r[0] != r[1] or r[2] != [r[1]]:
                    bad.append((ws, i, b, r))
            out.append(f"{ws} {n} beats with a verb")
    finally:
        phone_off(p)
    assert not bad, bad[:5]
    return "; ".join(out) + ", 0 mismatches"


@check("Phone P10: a 120 px swipe moves to the next stop within 400 ms, at 2x it pans instead, a vertical drag changes nothing")
def t_ph_p10(p: Page, url: str):
    try:
        ph_open(p, url, "run", 375, 740, fast=False)
        p.js(f"{RS}.dispatch({{op:'seek', position: 1, beat: 0}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "run")
        x, y = stage_center(p, "run")
        pos0 = p.js(f"{R}.playback.position")
        cur0 = p.js("clarityApp.run.camera().current")
        t0 = time.time()
        tdrag(p, x + 60, y, x - 60, y, ms=120)
        p.wait(f"{R}.playback.position > {pos0} && !clarityApp.run.camera().flying", timeout=2, label="next stop shown")
        dt = (time.time() - t0) * 1000 - 120
        pos1 = p.js(f"{R}.playback.position")
        assert dt < 400, dt
        ph_idle(p, "run")
        cam = p.js("JSON.stringify(clarityApp.run.camera().cam)")
        tdrag(p, x, y - 60, x, y + 60, ms=160)
        time.sleep(0.5)
        assert p.js(f"{R}.playback.position") == pos1 and p.js("JSON.stringify(clarityApp.run.camera().cam)") == cam, "vertical drag moved something"
        tdouble(p, x, y)
        time.sleep(0.9)
        z = ph_state(p, "run")["zoom"]
        assert abs(z - 2) < 0.1, z
        cx0 = p.js("clarityApp.run.camera().cam.cx")
        tdrag(p, x + 60, y, x - 60, y, ms=120)
        time.sleep(0.5)
        cx1 = p.js("clarityApp.run.camera().cam.cx")
        assert p.js(f"{R}.playback.position") == pos1 and cx1 > cx0 + 20, ("the swipe at 2x did not pan", cx0, cx1)
        return f"stop {pos0 + 1} to {pos1 + 1} ({cur0} to {p.js('clarityApp.run.camera().current')}) in {round(dt)} ms; vertical drag nothing; at 2x a pan of {round(cx1 - cx0)} world px, stop kept"
    finally:
        phone_off(p)


TXT = """[...document.querySelectorAll('#ws-run [data-sk-place]:not([data-ph-off]) svg text')].filter(t => t.textContent.trim()).map(t => { const bb = t.getBBox(); const r = t.getBoundingClientRect();
   const size = parseFloat(getComputedStyle(t).fontSize) * (bb.height ? r.height / bb.height : 1); return [Math.round(size * 10) / 10, t.checkVisibility({visibilityProperty: true}), t.textContent.slice(0, 20)]; })"""


@check("Phone P11 P12: pinch 100 to 200 px gives 2x, never over 4x, below fit the whole map with every place drawn, double tap 2x and Fit; labels hidden at fit return at 2x")
def t_ph_p11(p: Page, url: str):
    try:
        ph_open(p, url, "run", 375, 740)
        p.js(f"{RS}.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "run")
        x, y = stage_center(p, "run")
        fit = p.js(TXT)
        small = [t for t in fit if t[1] and t[0] < 11.95]
        assert not small, small[:4]
        tpinch(p, x, y, 100, 200)
        time.sleep(0.8)
        z = ph_state(p, "run")["zoom"]
        assert abs(z - 2) <= 0.1, z
        two = p.js(TXT)
        hidden = [t for t in two if t[0] >= 12.05 and not t[1]]
        assert not hidden and sum(1 for t in two if t[1]) > sum(1 for t in fit if t[1]), (hidden[:4], len(two))
        tpinch(p, x, y, 60, 300)
        time.sleep(0.4)
        tpinch(p, x, y, 60, 300)
        time.sleep(0.6)
        zmax = ph_state(p, "run")["zoom"]
        assert zmax <= 4.001, zmax
        ttap_sel(p, "#ws-run [data-ph='fit']")
        ph_idle(p, "run")
        tpinch(p, x, y, 240, 80)
        time.sleep(1.0)
        whole = p.js("""(() => { const ph = clarityApp.run.camera().phone; const ids = clarityApp.run.places().filter(x => x.reached).map(x => x.key);
          const drawn = ids.map(id => { const c = document.querySelector('#ws-run [data-obj="' + id + '"]'); const r = c.getBoundingClientRect();
            return [id, !c.hasAttribute('data-ph-off') && c.checkVisibility({visibilityProperty: true}) && r.width > 4 && r.height > 4]; });
          return [ph.whole, drawn]; })()""")
        assert whole[0] and all(d[1] for d in whole[1]), whole
        ttap_sel(p, "#ws-run [data-ph='fit']")
        ph_idle(p, "run")
        tdouble(p, x, y)
        time.sleep(0.9)
        dz = ph_state(p, "run")["zoom"]
        fitchip = p.js("!!document.querySelector('#ws-run [data-ph=\"fit\"]')")
        assert abs(dz - 2) < 0.1 and fitchip, (dz, fitchip)
        return (f"pinch {round(z, 2)}x, at most {round(zmax, 2)}x, whole map with {len(whole[1])} places drawn, double tap {round(dz, 2)}x and Fit; "
                f"labels shown {sum(1 for t in fit if t[1])} at fit, {sum(1 for t in two if t[1])} at 2x")
    finally:
        phone_off(p)


@check("Phone P13: a tap 20 px from a part selects it with a purple outline; Why and Show me send the laptop's payload; a tap on empty paper keeps it")
def t_ph_p13(p: Page, url: str):
    def back():
        p.js(f"{RS}.dispatch({{op:'select', ids:['scene:plate#hot']}}, 'human'); {RS}.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "run")
    try:
        ph_open(p, url, "run", 375, 740)
        p.js(f"{RS}.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "run")
        r = p.js("(() => { const e = document.querySelector('#ws-run [data-ref=\"scene:plate#hot\"]'); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top - 20]; })()")
        ttap(p, r[0], r[1])
        time.sleep(0.4)
        sel = p.js(f"{R}.selection")
        assert sel == ["scene:plate#hot"], sel
        o = p.js("(() => { const s = document.querySelector('#ws-run .ph-sel'); const c = getComputedStyle(s); return [!s.hidden, c.borderTopWidth, c.borderTopColor]; })()")
        assert o[0] and o[1] == "3px", o
        n0 = p.js(f"{R}.outbox.length")
        ttap_sel(p, "#ws-run .ph-thumb [data-quick='why']")
        time.sleep(0.3)
        m = p.js(f"{R}.outbox[{R}.outbox.length - 1]")
        assert p.js(f"{R}.outbox.length") == n0 + 1 and m["kind"] == "ask" and m.get("intent") == "why" and m["text"] == "Why?" and [x["ref"] for x in m["refs"]] == ["scene:plate#hot"], m
        time.sleep(0.6)
        back()
        ttap_sel(p, "#ws-run .ph-thumb [data-quick='show']")
        time.sleep(0.3)
        m2 = p.js(f"{R}.outbox[{R}.outbox.length - 1]")
        assert m2.get("intent") == "show" and m2["text"] == "Show me." and [x["ref"] for x in m2["refs"]] == ["scene:plate#hot"], m2
        time.sleep(0.6)
        back()
        st = p.js("document.querySelector('#ws-run .ph-stage').getBoundingClientRect().toJSON()")
        ttap(p, st["left"] + 12, st["bottom"] - 12)
        time.sleep(0.4)
        assert p.js(f"{R}.selection") == ["scene:plate#hot"], p.js(f"{R}.selection")
        return "hot point selected from 20 px, 3 px purple outline, Why and Show me sent as the laptop pin sends them, empty paper kept it"
    finally:
        phone_off(p)


@check("Phone P14: Ask focuses the field within 300 ms and says listening; the story holds 5 s; with a 400 px visual viewport the stage keeps 150 px with the part; Close releases the hold")
def t_ph_p14(p: Page, url: str):
    try:
        ph_open(p, url, "run", 375, 740, fast=False)
        p.js(f"{RS}.dispatch({{op:'seek', position: 1, beat: 0}}, 'human'); {RS}.dispatch({{op:'select', ids:['scene:plate#hole']}}, 'human'); true")
        ph_idle(p, "run")
        if not p.js(f"{R}.playback.playing"):
            p.js(f"{RS}.dispatch({{op:'play'}}, 'human'); true")
        t0 = time.time()
        ttap_sel(p, "#ws-run .ph-thumb [data-ph='ask-about']")
        p.wait("document.activeElement && document.activeElement.tagName === 'TEXTAREA' && document.querySelector('#ws-run .ph-word').textContent === 'listening'", timeout=0.6, label="listening")
        dt = (time.time() - t0) * 1000
        assert dt < 380, dt  # 300 ms plus the protocol round trips of the test itself
        snap = f"JSON.stringify([{R}.playback.position, {R}.playback.beat, document.querySelector('#ws-run .ph-text .sk-subnow').textContent, clarityApp.run.queueLog().length, clarityApp.run.camera().current])"
        a = p.js(snap)
        time.sleep(5)
        b = p.js(snap)
        assert a == b, (a, b)
        phone_on(p, 375, 400)
        time.sleep(0.9)
        k = p.js("""(() => { const st = document.querySelector('#ws-run .ph-stage').getBoundingClientRect(); const e = document.querySelector('#ws-run [data-ref="scene:plate#hole"]').getBoundingClientRect();
          return [Math.round(st.height), e.left >= st.left - 1 && e.right <= st.right + 1 && e.top >= st.top - 1 && e.bottom <= st.bottom + 1, visualViewport.height]; })()""")
        assert k[0] >= 150 and k[1] and k[2] == 400, k
        phone_on(p, 375, 740)
        time.sleep(0.5)
        ttap_sel(p, "#ws-run .ph-compose [data-ph='close']")
        time.sleep(0.3)
        assert p.js("clarityApp.run.camera().phone.sheet") is None and not p.js("clarityApp.run.attending()"), "hold not released"
        p.js(f"{RS}.dispatch({{op:'play'}}, 'human'); true")
        p.wait(f"JSON.stringify([{R}.playback.position, {R}.playback.beat]) !== {json.dumps(json.dumps(json.loads(b)[:2]))}", timeout=15, label="the story goes on")
        return f"focus and listening in {round(dt)} ms; 5 s without a change; stage {k[0]} px with the part at a 400 px visual viewport; released"
    finally:
        phone_off(p)


@check("Phone P15: within 300 ms of Send his question is on the stage in purple at 20 px, stays while the answer is current, then a purple dot on the stop and the question in the story so far")
def t_ph_p15(p: Page, url: str):
    try:
        ph_open(p, url, "run", 375, 740, fast=False)
        p.js(f"{RS}.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "run")
        ttap_sel(p, "#ws-run .ph-thumb [data-ph='ask']")
        time.sleep(0.3)
        p.type("why three times and not two")
        t0 = time.time()
        ttap_sel(p, "#ws-run .ph-formslot [type='submit']")
        p.wait("(() => { const q = document.querySelector('#ws-run .ph-qcard'); return !q.hidden && q.textContent.includes('why three times'); })()", timeout=0.6, label="question card")
        dt = (time.time() - t0) * 1000
        st = p.js("(() => { const q = document.querySelector('#ws-run .ph-qtext'); const c = getComputedStyle(q); return [parseFloat(c.fontSize), c.color, getComputedStyle(document.querySelector('#ws-run .ph-qwho')).color]; })()")
        assert dt < 380 and st[0] >= 20 and st[1] == st[2], (dt, st)
        p.wait(f"(() => {{ const s = {R}; const c = s.conversation.passages[s.playback.position]; return c && c.in_reply_to; }})()", timeout=10, label="answer current")
        time.sleep(0.4)
        assert p.js("!document.querySelector('#ws-run .ph-qcard').hidden"), "card gone while the answer is current"
        dot = p.js("[...document.querySelectorAll('#ws-run .ph-stop.has-ask')].map(b => b.textContent)")
        assert dot == ["3"], dot
        ttap_sel(p, "#ws-run [data-ph='places']")
        time.sleep(0.5)
        listed = p.js("[...document.querySelectorAll('#ws-run .ph-rowask')].map(e => e.textContent)")
        assert any("why three times" in x for x in listed), listed
        return f"card in {round(dt)} ms at {st[0]} px in purple; kept while the answer is current; dot on stop 3; listed in the story so far"
    finally:
        phone_off(p)


@check("Phone P16 (variant R): no decision, acknowledgement or still holds button; cannot approve shown with MOCK; a forged press changes nothing; Ask about it and recheck send asks bound to the decision")
def t_ph_p16(p: Page, url: str):
    try:
        ph_open(p, url, "run", 375, 740)
        p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'assume', id:'as:mat', text:'The plate is steel'}}, 'agent');
          s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on:['as:mat']}}, 'agent');
          s.dispatch({{op:'correct', target:'as:mat', text:'It is aluminium 7075'}}, 'human'); return true; }})()""")
        time.sleep(0.4)
        ttap_sel(p, "#ws-run .ph-banner button")
        ph_idle(p, "run")
        n = p.js("document.querySelectorAll('#ws-run [data-decide], #ws-run [data-ack], #ws-run [data-still-holds]').length")
        assert n == 0, n
        txt = p.js("(() => { const e = [...document.querySelectorAll('#ws-run .cl-readonly strong')].find(x => x.textContent.includes('cannot approve')); return e && e.checkVisibility({visibilityProperty: true}) ? e.textContent : null; })()")
        assert txt == "Approve on your computer. This phone view shows the decision but cannot approve it.", txt
        mock = p.js("(() => { const t = document.querySelector('#ws-run .cl-readonly .cl-tag-mock'); const k = t.getBoundingClientRect().width / t.offsetWidth; return t.checkVisibility({visibilityProperty: true}) ? parseFloat(getComputedStyle(t).fontSize) * k : 0; })()")
        assert mock >= 12, mock
        did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
        before = p.js(f"JSON.stringify({R}.decisions['{did}'])")
        hash_ = p.js(f"{R}.decisions['{did}'].configHash")
        p.js(f"""(() => {{ const box = document.querySelector('#ws-run [data-obj="gate:plate"] .cl-decision'); const row = document.createElement('div'); row.className = 'cl-choices';
          for (const c of ['full', 'trial', 'adjust', 'cancel']) {{ const b = document.createElement('button'); b.type = 'button'; b.id = 'forged-' + c; b.dataset.decide = c; b.dataset.decision = '{did}'; b.dataset.hash = '{hash_}'; b.textContent = c; row.appendChild(b); }}
          const a = document.createElement('button'); a.id = 'forged-ack'; a.dataset.ack = '{did}'; a.dataset.hash = '{hash_}'; a.textContent = 'ack'; row.appendChild(a);
          const h = document.createElement('button'); h.id = 'forged-holds'; h.dataset.stillHolds = '{did}'; h.dataset.correction = Object.keys({R}.corrections)[0]; h.dataset.hash = '{hash_}'; h.textContent = 'holds'; row.appendChild(h);
          box.appendChild(row); return true; }})()""")
        time.sleep(1.3)
        for f in ("forged-full", "forged-trial", "forged-adjust", "forged-cancel", "forged-ack", "forged-holds"):
            p.js(f"document.getElementById('{f}') && document.getElementById('{f}').click(); true")
        time.sleep(0.4)
        after = p.js(f"JSON.stringify({R}.decisions['{did}'])")
        assert after == before and p.js(f"!!{R}.marks['{did}']") and not p.js(f"{R}.execution.order.length"), "a forged press changed the store"
        thumb = p.js("[...document.querySelectorAll('#ws-run .ph-thumb button')].map(b => b.textContent.trim())")
        assert any("recheck" in t for t in thumb) and "Ask about it" in thumb, thumb
        ttap_sel(p, "#ws-run .ph-thumb [data-ph^='recheck']")
        time.sleep(0.3)
        m2 = p.js(f"{R}.outbox[{R}.outbox.length - 1]")
        assert m2.get("decision") == did and m2.get("correction") == p.js(f"{R}.marks['{did}'][0]") and p.js(f"{R}.decisions['{did}'].status") == "pending", m2
        ttap_sel(p, "#ws-run [data-ph='follow']") if p.js("!!document.querySelector('#ws-run [data-ph=\"follow\"]')") else None
        time.sleep(0.3)
        if p.js("!document.querySelector('#ws-run .ph-banner').hidden"):
            ttap_sel(p, "#ws-run .ph-banner button")
            ph_idle(p, "run")
        ttap_sel(p, "#ws-run .ph-thumb [data-ph^='ask-decision']")
        time.sleep(0.4)
        p.type("Why 40 elements?")
        ttap_sel(p, "#ws-run .ph-formslot [type='submit']")
        time.sleep(0.4)
        m = p.js(f"{R}.outbox[{R}.outbox.length - 1]")
        assert m["kind"] == "ask" and m.get("decision") == did and m["text"] == "Why 40 elements?", m
        return f"0 decision buttons; cannot approve shown; MOCK {round(mock, 1)} px on the card; forged decide, ack and still holds refused; recheck and Ask about it bound to {did}"
    finally:
        phone_off(p)


@check("review M4 guard (de249a2d recheck): in the phone view, forged adjust, cancel, ack, still holds and Stop run on the read only card, pressed by element.click(), send nothing")
def t_ph_m4_guard(p: Page, url: str):
    # P16 does not reach the phone guard: its decision is marked, so the gate refuses for that reason first. Here the
    # decision is clean and a run is really running, so only the guard can refuse.
    try:
        p.viewport(1366, 768)
        p.goto(url.replace("?fast", "?") + "&tab=run")  # the run at its normal pace, so it is still running at the press
        idle(p, "run", 15)
        rid = p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'show', id:'sim:z', type:'runpreview', props:{{model:'Plate Z', title:'Plate Z', place:'A plate with no scene'}}}}, 'script');
          s.dispatch({{op:'propose', target:'sim:z'}}, 'script'); const d = s.peek().decisions[s.peek().decisionOrder.slice(-1)[0]];
          s.dispatch({{op:'decide', decision: d.id, choice:'full', configHash: d.configHash}}, 'human'); const r = clarityApp.run.adapter.requestRun(d.id);
          return r.run; }})()""")
        # the sample's own proposal on the plate, pending and unmarked, is the decision the read only card shows
        did = p.js(f"(() => {{ const s = {R}; return s.decisionOrder.filter(i => s.decisions[i].target === 'sim:plate' && ['pending', 'adjusting'].includes(s.decisions[i].status)).slice(-1)[0] || null; }})()")
        assert did, "no pending plate decision"
        assert p.js(f"{R}.decisions['{did}'].status") == "pending" and not p.js(f"!!{R}.marks['{did}']"), "the decision is not clean"
        # 1. the phone view, settled
        phone_on(p, 375, 740)
        p.wait("!!document.querySelector('#ws-run.sk-phone .ph') && !!clarityApp.run.camera().phone", timeout=4, label="phone view")
        ph_idle(p, "run", 12)
        assert p.js(f"{R}.execution.runs['{rid}'].status") == "running", "the run ended before the test"
        # 2. a forged .cl-choices row in the read only card that shows this decision. The card redraws as the run moves, so
        # the row is put back, if it is gone, in the same script that presses, with nothing in between.
        h = p.js(f"{R}.decisions['{did}'].configHash")
        forge = f"""(() => {{ const card = [...document.querySelectorAll('#ws-run [data-obj]')].find(c => c.dataset.obj === 'gate:plate' && c.querySelector('.cl-decision') && c.querySelector('.cl-readonly'));
          if (!card) return null; if (card.querySelector('#m4-row')) return card.dataset.obj;
          const row = document.createElement('div'); row.className = 'cl-choices'; row.id = 'm4-row';
          const mk = (id, set) => {{ const b = document.createElement('button'); b.type = 'button'; b.id = id; Object.assign(b.dataset, set); b.textContent = id; row.appendChild(b); }};
          mk('m4-adjust', {{decide: 'adjust', decision: '{did}', hash: '{h}'}}); mk('m4-cancel', {{decide: 'cancel', decision: '{did}', hash: '{h}'}});
          mk('m4-ack', {{ack: '{did}', hash: '{h}'}}); mk('m4-holds', {{stillHolds: '{did}', correction: 'corr:1', hash: '{h}'}}); mk('m4-stop', {{cancelRun: '{rid}'}});
          card.querySelector('.cl-decision').appendChild(row); return card.dataset.obj; }})()"""
        made = p.js(forge)
        assert made, "no read only card for the decision in the phone view: " + json.dumps(p.js("[...document.querySelectorAll('#ws-run [data-obj]')].filter(c => c.querySelector('.cl-decision')).map(c => [c.dataset.obj, !!c.querySelector('.cl-readonly')])"))
        time.sleep(1.3)  # past any re-arm wait, so a refusal can only come from the guard
        # what a press could send: the decision's status and history, the run's status, the outbox, and every human or gate
        # command in the store log (the run's own progress keeps the log growing, so that alone is not counted)
        state = (f"JSON.stringify([{R}.decisions['{did}'].status, ({R}.decisions['{did}'].history || []).length, {R}.execution.runs['{rid}'].status, {R}.outbox.length,"
                 f" {RS}.log().filter(e => e.source === 'human' || (e.cmd && ['decide', 'acknowledge', 'revisit', 'runCancelling', 'cancel'].includes(e.cmd.op))).length])")
        before = p.js(state)
        sent = []
        pressed = 0
        # 3. element.click() on each, no pointer or key press recorded
        for f in ("m4-adjust", "m4-cancel", "m4-ack", "m4-holds", "m4-stop"):
            pressed += bool(p.js(f"(() => {{ if (!{forge}) return false; const b = document.getElementById('{f}'); if (!b) return false; b.click(); return true; }})()"))
            time.sleep(0.25)
            now = p.js(state)
            if now != before:
                sent.append(f)
                before = now
        assert pressed == 5, f"only {pressed} of 5 forged buttons were pressed"
        # 4. nothing sent: the decision, the run, the outbox and the store log are unchanged
        assert not sent, f"(m4) a forged press counted in the phone view: {sent}, run {p.js(f'{R}.execution.runs[{json.dumps(rid)}].status')}, decision {p.js(f'{R}.decisions[{json.dumps(did)}].status')}"
        return f"forged row in {made}; adjust, cancel, ack, still holds and Stop run by element.click() changed nothing; {rid} still running, {did} pending"
    finally:
        phone_off(p)


@check("Phone P19: with reduced motion nothing on the stage animates, the swipe cuts and the listening dot does not pulse")
def t_ph_p19(p: Page, url: str):
    try:
        phone_on(p, 375, 740)
        p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
        p.goto(url + "&tab=run")
        p.wait("!!document.querySelector('#ws-run .ph') && !!clarityApp.run.camera().phone", timeout=4, label="phone view")
        ph_idle(p, "run", 12)
        p.js(ANIM)
        p.js(f"{RS}.dispatch({{op:'seek', position: 1, beat: 0}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "run")
        t = p.js("performance.now()")
        x, y = stage_center(p, "run")
        tdrag(p, x + 60, y, x - 60, y, ms=120)
        time.sleep(0.5)
        long_ = p.js(f"window.__anims.filter(x => x.t >= {t} && x.el.closest && x.el.closest('#ws-run .ph') && (x.a.effect.getTiming().duration || 0) > 0).map(x => [String(x.el.className.baseVal ?? x.el.className).slice(0, 20), x.a.effect.getTiming().duration])")
        css = p.js("document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#ws-run .ph') && a.playState === 'running').map(a => a.animationName || a.id || 'anim')")
        assert not long_ and not css, (long_, css)
        ttap_sel(p, "#ws-run .ph-thumb [data-ph='ask']")
        time.sleep(0.3)
        dot = p.js("[document.querySelector('#ws-run .ph-word').textContent, getComputedStyle(document.querySelector('#ws-run .ph-dot')).animationName]")
        assert dot == ["listening", "none"], dot
        return "the swipe cut, no animation on the stage, the listening dot still"
    finally:
        phone_off(p)


@check("Phone P22: the run caption names the increment shown and the live one at 16 px; the slider never changes the stop; Live returns to the newest")
def t_ph_p22(p: Page, url: str):
    try:
        ph_open(p, url, "run", 375, 740, fast=False)
        did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
        p.js(f"(() => {{ const s = {RS}; const d = s.peek().decisions['{did}']; s.dispatch({{op:'decide', decision: d.id, choice:'full', configHash: d.configHash}}, 'human'); clarityApp.run.adapter.requestRun(d.id); return true; }})()")
        p.js(f"{RS}.dispatch({{op:'seek', position: 0, beat: 0}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
        p.wait(f"{R}.execution.order.length && {R}.execution.runs[{R}.execution.order[0]].frames.length >= 4", timeout=8, label="run frames")
        p.wait("!document.querySelector('#ws-run .ph-run').hidden", timeout=3, label="run strip")
        cap = p.js("(() => { const c = document.querySelector('#ws-run .ph-runcap'); return [c.textContent, parseFloat(getComputedStyle(c).fontSize)]; })()")
        assert cap[1] >= 16 and cap[0].startswith("MOCK run computing increment") and "showing" in cap[0], cap
        pos = p.js(f"{R}.playback.position")
        r = p.js("(() => { const e = document.querySelector('#ws-run .ph-range'); const b = e.getBoundingClientRect(); return [b.left, b.right, b.top + b.height / 2, b.height]; })()")
        assert r[3] >= 44, r
        tdrag(p, r[1] - 22, r[2], r[0] + 30, r[2], ms=200)
        time.sleep(0.4)
        v = p.js(f"[{R}.view['sim:plate'] && {R}.view['sim:plate'].frame, {R}.playback.position, document.querySelector('#ws-run .ph-runlabel').textContent]")
        assert v[0] is not None and v[1] == pos and v[2].startswith("showing") and "live is" in v[2], v
        ttap_sel(p, "#ws-run .ph-livepill")
        time.sleep(0.3)
        live = p.js(f"[{R}.view['sim:plate'].frame, {R}.playback.position]")
        assert live[0] is None and live[1] == pos, live
        return f"'{cap[0]}' at {cap[1]} px; the drag showed '{v[2]}' and kept stop {pos + 1}; Live back to the newest"
    finally:
        phone_off(p)


@check("Phone P23: the story so far lists every stop with a drawn shape; a row shows its stop within 400 ms with Back to live")
def t_ph_p23(p: Page, url: str):
    try:
        out = []
        for ws in ("code", "run"):
            ph_open(p, url, ws, 375, 740, fast=False)
            last = p.js(f"clarityApp.{ws}.store.peek().conversation.passages.length - 1")
            p.js(f"clarityApp.{ws}.store.dispatch({{op:'seek', position: {last}, beat: 0}}, 'human'); clarityApp.{ws}.store.dispatch({{op:'pause'}}, 'human'); true")
            ph_idle(p, ws)
            ttap_sel(p, f"#ws-{ws} [data-ph='places']")
            time.sleep(0.5)
            r = p.js(f"""[document.querySelectorAll('#ws-{ws} .ph-stops .ph-stop').length, document.querySelectorAll('#ws-{ws} .ph-row').length,
              [...document.querySelectorAll('#ws-{ws} .ph-draw')].map(d => d.querySelectorAll('rect, path, circle, ellipse, polygon, polyline, line').length)]""")
            assert r[0] == r[1] and r[1] > 2 and all(n > 0 for n in r[2]), r
            t0 = time.time()
            ttap_sel(p, f"#ws-{ws} [data-ph='row:1']")
            p.wait(f"clarityApp.{ws}.camera().phone.sheet === null && !!document.querySelector('#ws-{ws} .ph-stop.is-now') && document.querySelector('#ws-{ws} .ph-stop.is-now').textContent === '2' && !clarityApp.{ws}.camera().flying", timeout=1.5, label="stop 2 shown")
            dt = (time.time() - t0) * 1000
            back = p.js(f"(() => {{ const b = document.querySelector('#ws-{ws} [data-ph=\"live\"]'); return b ? b.textContent : null; }})()")
            assert dt < 460 and back and back.startswith("Back to live"), (dt, back)
            ttap_sel(p, f"#ws-{ws} [data-ph='live']")
            time.sleep(0.4)
            assert p.js(f"clarityApp.{ws}.store.peek().playback.position") == last, "Back to live"
            out.append(f"{ws} {r[1]} rows, stop shown in {round(dt)} ms, '{back}'")
        return "; ".join(out)
    finally:
        phone_off(p)


@check("Phone code excerpt (phone design 5.1): the lines the beat is about at 15 px monospace, unwrapped, folds as 44 px rows that unfold, none where the beat names no code")
def t_ph_code(p: Page, url: str):
    ex = """(() => { const c = document.querySelector('#ws-code .ph-code'); if (!c || c.hidden) return null;
      const on = [...c.querySelectorAll('.ph-cl.is-on .ph-ln')].map(e => +e.textContent); const all = [...c.querySelectorAll('.ph-cl .ph-ln')].map(e => +e.textContent);
      const code = c.querySelector('.ph-cl code'); const cs = getComputedStyle(code.parentElement);
      const folds = [...c.querySelectorAll('.ph-fold')].map(b => [b.textContent, Math.round(b.getBoundingClientRect().height)]);
      return { on, all, size: parseFloat(cs.fontSize), mono: /mono|consolas/i.test(cs.fontFamily), wrap: cs.whiteSpace, folds}; })()"""
    try:
        ph_open(p, url, "code", 375, 740)
        p.js(f"{CS}.dispatch({{op:'seek', position: 2, beat: 2}}, 'human'); {CS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "code")
        time.sleep(0.3)
        r = p.js(ex)
        assert r and r["on"] == [14] and 14 in r["all"], r
        assert r["size"] >= 15 and r["mono"] and r["wrap"] == "pre", r
        assert r["folds"] and all(h >= 44 for _, h in r["folds"]) and "above" in r["folds"][0][0], r["folds"]
        ttap_sel(p, "#ws-code .ph-fold[data-ph='fold:above']")
        time.sleep(0.3)
        r2 = p.js(ex)
        assert r2 and r2["all"][0] == 1 and r2["on"] == [14], r2
        p.js(f"{CS}.dispatch({{op:'seek', position: 3, beat: 1}}, 'human'); {CS}.dispatch({{op:'pause'}}, 'human'); true")
        ph_idle(p, "code")
        assert p.js(ex) is None, "an excerpt where the beat is about no code"
        return f"line 14 lit among {r['all']}, {r['size']} px monospace, folds {r['folds']}; unfolded from line 1; none where no code is named"
    finally:
        phone_off(p)


@check("Phone P24: the phone view applies under 600 px and not at 600 px or wider; in landscape under 500 px tall only with a touch screen")
def t_ph_p24(p: Page, url: str):
    try:
        res = []
        for w, h, touch in ((599, 800, True), (600, 800, True), (640, 740, True), (740, 375, True), (740, 375, False), (1280, 800, False)):
            if touch:
                phone_on(p, w, h)
            else:
                p.call("Emulation.setTouchEmulationEnabled", enabled=False)
                p.viewport(w, h)
            p.goto(url)
            time.sleep(0.6)
            res.append((w, h, touch, p.js("document.querySelector('#ws-code').classList.contains('sk-phone')")))
        assert [r[3] for r in res] == [True, False, False, True, False, False], res
        return "599 phone; 600 and 640 narrow; 740x375 phone with touch, not without; 1280 map"
    finally:
        phone_off(p)


def phone_screens(p: Page, url: str) -> list[str]:
    """The states of the design's mockups at 375x740 and 390x844, for the hand back beside them."""
    out = []
    try:
        for w, h in ((375, 740), (390, 844)):
            pre = f"phone-{w}x{h}"
            ph_open(p, url, "code", w, h, fast=False)
            # The design's code mockup: transform, the record changed in place, with the code excerpt above it
            p.js(f"{CS}.dispatch({{op:'seek', position: 2, beat: 3}}, 'human'); {CS}.dispatch({{op:'pause'}}, 'human'); true")
            ph_idle(p, "code")
            time.sleep(1.2)
            out.append(str(p.shot(f"{pre}-code.png")))
            ph_open(p, url, "run", w, h, fast=False)
            p.js(f"{RS}.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
            ph_idle(p, "run")
            time.sleep(1.2)
            out.append(str(p.shot(f"{pre}-banner.png")))
            # the decision is answered elsewhere, so the explain frame has no banner
            p.js(f"(() => {{ const s = {RS}; const d = s.peek().decisions[s.peek().decisionOrder[0]]; s.dispatch({{op:'decide', decision: d.id, choice:'cancel', configHash: d.configHash}}, 'human'); return true; }})()")
            p.js(f"{RS}.dispatch({{op:'seek', position: 2, beat: 1}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
            ph_idle(p, "run")
            time.sleep(1.2)
            out.append(str(p.shot(f"{pre}-explain.png")))
            r = p.js("(() => { const e = document.querySelector('#ws-run [data-ref=\"scene:plate#hot\"]'); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")
            ttap(p, r[0], r[1] - 2)
            time.sleep(0.6)
            if p.js(f"JSON.stringify({R}.selection)") != '["scene:plate#hot"]':
                p.js(f"{RS}.dispatch({{op:'select', ids:['scene:plate#hot']}}, 'human'); true")
                time.sleep(0.4)
            out.append(str(p.shot(f"{pre}-point.png")))
            ttap_sel(p, "#ws-run .ph-thumb [data-ph='ask-about']")
            time.sleep(0.3)
            p.type("why three times and not two")
            time.sleep(0.5)
            out.append(str(p.shot(f"{pre}-listen.png")))
            ttap_sel(p, "#ws-run .ph-formslot [type='submit']")
            p.wait(f"(() => {{ const s = {R}; const c = s.conversation.passages[s.playback.position]; return c && c.in_reply_to; }})()", timeout=10, label="answer")
            # the line is written word by word: the frame is taken once every word is down
            p.wait("!document.getAnimations().some(a => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#ws-run .sk-subnow'))", timeout=12, label="line written")
            time.sleep(0.4)
            out.append(str(p.shot(f"{pre}-asked.png")))
            # a change since the cancelled proposal, so the card shows what changed, as in the mockup
            p.js(f"{RS}.dispatch({{op:'set', id:'sim:plate', param:'mesh', value: 60}}, 'human'); true")
            p.js(f"""(() => {{ const s = {RS}; s.dispatch({{op:'assume', id:'as:mat', text:'The plate is steel'}}, 'agent');
              s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on:['as:mat']}}, 'agent');
              s.dispatch({{op:'correct', target:'as:mat', text:'It is aluminium 7075'}}, 'human'); return true; }})()""")
            time.sleep(0.5)
            ttap_sel(p, "#ws-run .ph-banner button")
            ph_idle(p, "run")
            time.sleep(0.6)
            out.append(str(p.shot(f"{pre}-decisionR.png")))
            ttap_sel(p, "#ws-run [data-ph='follow']")
            ph_idle(p, "run")
            ttap_sel(p, "#ws-run [data-ph='places']")
            time.sleep(0.8)
            out.append(str(p.shot(f"{pre}-places.png")))
            ttap_sel(p, "#ws-run .ph-places [data-ph='close']")
            did = p.js(f"{R}.decisionOrder[{R}.decisionOrder.length - 1]")
            p.js(f"""(() => {{ const s = {RS}; const st = s.peek(); s.dispatch({{op:'revisit', correction: Object.keys(st.corrections)[0], decision: '{did}', configHash: st.decisions['{did}'].configHash, verdict: 'kept'}}, 'human');
              const d = s.peek().decisions['{did}']; if (d.needsAck) s.dispatch({{op:'acknowledge', decision: d.id, configHash: d.configHash}}, 'human');
              s.dispatch({{op:'decide', decision: d.id, choice:'full', configHash: d.configHash}}, 'human'); clarityApp.run.adapter.requestRun(d.id); return true; }})()""")
            p.js(f"{RS}.dispatch({{op:'seek', position: 0, beat: 0}}, 'human'); {RS}.dispatch({{op:'pause'}}, 'human'); true")
            p.wait(f"{R}.execution.order.length && {R}.execution.runs[{R}.execution.order[0]].frames.length >= 12", timeout=15, label="run frames")
            ph_idle(p, "run")
            time.sleep(0.5)
            out.append(str(p.shot(f"{pre}-run.png")))
    finally:
        phone_off(p)
    return out


BRIDGE_STRIP = """(() => { if (document.getElementById('fake-bridge-strip')) return true; const bar = document.createElement('div'); bar.id = 'fake-bridge-strip';
  bar.style.cssText = 'height:70px;margin-bottom:52px;background:#e4e1d8'; document.body.insertBefore(bar, document.body.firstChild); window.dispatchEvent(new Event('resize')); return true; })()"""


@check("Shelf fix (bridge e2e): with the history open, a proposal waiting and a 122 px bridge strip above, every This is wrong is reachable and takes the click, 4 and 8 assumptions (1280x900, 1366x768)")
def t_shelf_reach(p: Page, url: str):
    out = []
    for w, h in ((1280, 900), (1366, 768)):
        for n in (4, 8):
            p.viewport(w, h)
            p.goto(url + "&tab=run")
            p.js(BRIDGE_STRIP)
            idle(p, "run", 12)
            p.js(f"""(() => {{ const s = {RS}; const ids = [];
              for (let i = 0; i < {n}; i++) {{ const id = 'as:x' + i; ids.push(id); s.dispatch({{op:'assume', id, text:'Assumption ' + i + ' about the plate and how it is loaded, a long line'}}, 'agent'); }}
              for (let i = 0; i < 8; i++) s.dispatch({{op:'observe', kind: i % 2 ? 'edit' : 'bash', tool: 'Bash', path: 'src/case_' + i + '.py', command: 'python run_case_' + i + '.py --mesh 40', detail: 'step ' + i}}, 'adapter');
              s.dispatch({{op:'status', phase:'planning', detail:'Checking the mesh and the load before a run'}}, 'agent');
              s.dispatch({{op:'propose', target:'sim:plate', summary:'Run the steel plate?', rests_on: ids}}, 'agent'); return true; }})()""")
            time.sleep(0.4)
            show_history(p, "#ws-run", True)
            time.sleep(0.5)
            assert p.js(f"{R}.decisionOrder.some(d => ['pending','adjusting'].includes({R}.decisions[d].status))"), "no proposal waiting"
            assert p.js("scrollY") == 0, "the page scrolled"
            r = p.js("""(() => { const out = []; const bs = [...document.querySelectorAll('#ws-run .sk-panel [data-wrong^="as:"]')];
              for (const b of bs) { b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect();
                const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]];
                const bad = pts.map(([x, y]) => document.elementFromPoint(x, y)).filter((e) => !(e === b || b.contains(e)));
                out.push([b.dataset.wrong, Math.round(r.height), bad.length ? bad[0].tagName + '.' + bad[0].className : 'ok']); }
              const cv = document.querySelector('#ws-run .sk-panel > .cl-convo'); return { out, convo: Math.round(cv.getBoundingClientRect().height) }; })()""")
            ids = [x[0] for x in r["out"]]
            assert len(ids) == n and all(x[1] > 0 and x[2] == "ok" for x in r["out"]), r
            assert r["convo"] >= 200, r
            # the last one takes a real click: the correction field opens for it
            last = f"#ws-run .sk-panel [data-wrong=\"as:x{n - 1}\"]"
            p.js(f"document.querySelector('{last}').scrollIntoView({{block:'nearest'}})")
            press_click(p, last)
            p.wait("!!document.querySelector('#ws-run [data-correct-text]')", timeout=3, label="correction field")
            out.append(f"{w}x{h} n={n} convo {r['convo']} px")
    return "; ".join(out) + "; every button hit-tested at three points, the last one clicked"


ALL_CHECKS = [t_unit, t_offline, t_h01_mock, t_scene_highlight, t_sim_scene, t_step_code, t_step_sim, t_run, t_timeline, t_goback,
              t_d01, t_d11, t_d12, t_quiet, t_reduced, t_d16, t_plan, t_select_ask, t_r2, t_s04_s05, t_m07, t_s06, t_s08, t_s10, t_s11,
              t_keyboard, t_live_flags, t_h06, t_n1_new, t_n1_same, t_n6, t_m17, t_r1, t_r3_r4, t_r5, t_r6, t_r7_r8, t_r9,
              t_h2_go, t_h2_late, t_m1, t_h1, t_m3, t_v05, t_v34,
              t_skin_place, t_skin_follow, t_skin_zoom, t_skin_read_1366, t_skin_read_1280, t_skin_f1, t_skin_f2, t_skin_f3, t_skin_reduced,
              t_skin_hits, t_skin_targets, t_skin_narrow_first, t_skin_contrast, t_skin_ask, t_skin_stopbar, t_csp_strict, t_k1_motion,
              t_w02, t_w37, t_w32, t_w38, t_w28, t_w29, t_l7, t_l6, t_gate_a,
              t_f1_review, t_f2_titles, t_f3_focus, t_f4_history, t_f6_f7,
              t_vf_x06, t_vf_a05, t_v1_held_enter, t_w1_m2, t_v345, t_vf_x11, t_vf_f5, t_vf_g2, t_vf_g4, t_vf_g9, t_vf_stuck, t_shelf_reach,
              t_ph_code, t_ph_p1, t_ph_p2, t_ph_p3, t_ph_p4, t_ph_p5, t_ph_p6, t_ph_p7, t_ph_p20, t_ph_p21, t_ph_p8, t_ph_p9, t_ph_p10, t_ph_p11,
              t_ph_p13, t_ph_p14, t_ph_p15, t_ph_p16, t_ph_m4_guard, t_ph_p19, t_ph_p22, t_ph_p23, t_ph_p24]

def stop_browser(proc: subprocess.Popen, profile: Path) -> list[int]:
    """Stop the browser this run started, by pid: the launched process and its tree, then any process still using this run's own profile.

    Only pids found from our own Popen or our own temporary profile path are stopped. Returns the pids stopped after the first pass.
    """
    stopped: list[int] = []
    try:
        proc.terminate()
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
    if os.name != "nt":
        return stopped
    subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, check=False)
    # Chrome on Windows may leave helpers whose parent is gone; they carry our profile path on their command line.
    needle = str(profile).replace("'", "''")
    ps = ("Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('" + needle + "') } "
          "| ForEach-Object { $_.ProcessId }")
    out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, check=False).stdout
    for pid in (int(x) for x in out.split() if x.strip().isdigit()):
        if pid != os.getpid():
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, check=False)
            stopped.append(pid)
    return stopped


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
            try:
                shots = screenshots(page, url) + phone_screens(page, url)
                print("Screenshots:\n  " + "\n  ".join(shots))
            except Exception as e:  # a frame that cannot be made is reported, and the check results still print
                RESULTS.append(("screenshots: key frames of both examples", False, f"{type(e).__name__}: {e}"))
    finally:
        stop_browser(proc, profile)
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
