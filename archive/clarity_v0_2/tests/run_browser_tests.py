"""Drive the built Clarity pages in headless Chrome or Edge through the DevTools protocol.

Standard library only: a minimal WebSocket client talks to a locally started browser on 127.0.0.1.
Input is sent as real browser input events (mouse, wheel, keys, text), not as synthetic DOM events,
except where a test says otherwise.

Usage:  python -I -B tests/run_browser_tests.py [--browser PATH] [--keep-profile] [--against DIR]
Exit code 0 when every check passes.

--against DIR runs this suite against an older build: DIR/clarity.html for the page checks, and a temporary
unit test page made from DIR/clarity-library.js plus the current tests/unit-tests.js. It writes no file in the
tree and takes no screenshots. It is how the v0.2.1 regression tests are shown to fail on v0.2.0.
"""

from __future__ import annotations

import argparse
import base64
import importlib.util
import json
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


@check("unit tests of state, commands, history and gate (in browser)")
def t_unit(p: Page, url: str):
    p.goto(UNIT_URL[0])
    p.wait("window.__clarityUnit", label="unit results")
    u = p.js("window.__clarityUnit")
    failed = [r for r in u["results"] if not r["ok"]]
    assert not failed, f"{u['passed']} passed, {len(failed)} failed: " + "; ".join(f"{r['name']} :: {r['error']}" for r in failed)
    return f"{u['passed']} passed"


@check("select an object and ask: prompt plus object reference")
def t_select_ask(p: Page, url: str):
    p.goto(url)
    p.click('[data-ref="code:handler#transform"]')
    p.wait(f"{S}.selection[0] === 'code:handler#transform'", label="selection")
    assert "transform()" in p.js("document.querySelector('#ws-code .cl-attach').textContent")
    p.click("#ws-code textarea")
    p.type("why did you change this?")
    p.key("Enter")
    p.wait(f"{S}.outbox.length === 1", label="outbox")
    msg = p.js(f"{S}.outbox[0]")
    assert msg["text"] == "why did you change this?", msg
    assert [r["ref"] for r in msg["refs"]] == ["code:handler#transform"], msg
    assert msg["refs"][0]["version"] == 1 and "lines 12-16" in msg["refs"][0]["label"], msg
    assert len(json.dumps(msg)) < 400, len(json.dumps(msg))
    assert p.js("document.querySelector('#ws-code textarea').value") == ""
    p.wait(f"{S}.conversation.passages.some(x => x.source === 'agent')", label="MOCK reply")
    assert p.js("[...document.querySelectorAll('#ws-code .cl-tag-mock')].length") >= 2
    return f"sent {len(json.dumps(msg))} bytes: {json.dumps(msg)}"


@check("conversation scrolls on its own; reading position survives playback; return to current")
def t_scroll(p: Page, url: str):
    p.goto(url)
    p.viewport(1280, 760)
    assert p.js(f"{S}.reading.follow") is True
    p.wheel("#ws-code .cl-lyrics", 400)
    p.wait(f"{S}.reading.follow === false", label="detach on wheel")
    time.sleep(0.4)
    top0 = p.js("document.querySelector('#ws-code .cl-lyrics').scrollTop")
    pos0 = p.js(f"{S}.playback.position")
    read0 = p.js(f"{S}.reading.passage")
    p.click('#ws-code [data-pb="toggle"]')
    p.wait(f"{S}.playback.position >= {pos0} + 2", timeout=5, label="playback advanced")
    # a new agent passage while scrolled back must not move the reader
    p.js(f"clarityApp.code.store.dispatch({{op:'say', text:'A late passage from the MOCK script.', origin:'mock'}}, 'agent')")
    time.sleep(0.3)
    top1 = p.js("document.querySelector('#ws-code .cl-lyrics').scrollTop")
    assert abs(top1 - top0) < 2, (top0, top1)
    assert p.js(f"{S}.reading.passage") == read0
    assert "Return to current" in p.js("document.querySelector('#ws-code .cl-followbar').textContent")
    p.click("#ws-code [data-follow]")
    p.wait(f"{S}.reading.follow === true", label="follow")
    time.sleep(0.8)
    vis = p.js("""(() => { const l = document.querySelector('#ws-code .cl-lyrics'); const c = l.querySelector('.is-current');
        const a = l.getBoundingClientRect(), b = c.getBoundingClientRect(); return b.top >= a.top - 1 && b.bottom <= a.bottom + 1; })()""")
    assert vis, "current passage not visible after return"
    p.click('#ws-code [data-pb="toggle"]')
    return f"scrollTop held at {top0:.0f} while playback moved from {pos0}"


@check("reword and expand keep the original wording")
def t_reword(p: Page, url: str):
    p.goto(url)
    p.click('#ws-code [data-passage="passage:code-2"]')
    p.wait(f"{S}.reading.passage === 'passage:code-2'")
    p.click('#ws-code [data-reword="expand"]')
    p.wait(f"{S}.conversation.passages[1].versions.length === 2", label="expanded")
    vs = p.js(f"{S}.conversation.passages[1].versions.map(v => [v.kind, v.text])")
    assert vs[0][0] == "original" and vs[0][1].startswith("validate checks"), vs
    p.click('#ws-code [data-version="0"]')
    p.wait(f"{S}.conversation.passages[1].shown === 0")
    assert "validate checks" in p.js("document.querySelector('#ws-code [data-passage=\"passage:code-2\"]').textContent")
    p.click('#ws-code [data-passage="passage:code-6"]')
    p.click('#ws-code [data-reword="plain"]')
    p.wait("document.querySelector('#ws-code .cl-error')", label="honest no-alternative message")
    return "original kept at index 0"


@check("pending approval keeps the MOCK run from starting")
def t_pending(p: Page, url: str):
    p.goto(url + "&tab=run")
    did = p.js(f"{R}.decisionOrder[0]")
    assert p.js(f"{R}.decisions['{did}'].status") == "pending"
    assert "pending" in p.js("document.querySelector('#ws-run .cl-status').textContent")
    r = p.js(f"clarityApp.run.adapter.requestRun('{did}')")
    assert r["ok"] is False and "pending" in r["reason"], r
    time.sleep(0.5)
    assert p.js(f"{R}.execution.order.length") == 0
    assert p.js(f"{R}.decisions['{did}'].status") == "pending"
    return r["reason"]


@check("user edits and agent commands stay in sync; a material change replaces the proposal")
def t_sync(p: Page, url: str):
    p.goto(url + "&tab=run")
    d0 = p.js(f"{R}.decisionOrder[0]")
    p.click('#ws-run [data-param="mesh"]')
    p.key("Home")  # keyboard on the slider: 10
    p.wait(f"{R}.objects['sim:plate'].props.params.mesh === 10", label="slider -> state")
    assert p.js(f"{R}.decisions['{d0}'].status") == "superseded"
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:70}, 'agent')")
    p.wait("document.querySelector('#ws-run [data-param=\"mesh\"]').value === '70'", label="agent -> slider")
    out = p.js("document.querySelector('#ws-run [data-param=\"mesh\"]').parentElement.querySelector('output').textContent")
    cell = p.js("[...document.querySelectorAll('#ws-run .cl-config tr')].find(r => r.querySelector('th').textContent === 'mesh').querySelector('td').textContent")
    assert out == "70" and cell.startswith("70"), (out, cell)
    log = p.js("clarityApp.run.store.log().filter(l => l.ok && l.cmd.op === 'set').map(l => l.source)")
    # Clicking the slider sets a value, Home sets another, then the agent sets one: one path, three sources logged.
    assert log[-1] == "agent" and set(log[:-1]) == {"human"}, log
    chain = p.js(f"{R}.decisionOrder.map(id => {R}.decisions[id].status)")
    assert chain[-1] == "pending" and all(x == "superseded" for x in chain[:-1]), chain
    return f"slider, output and decision table all show 70; sources {log}"


@check("a configuration change invalidates an approval and the adapter refuses it")
def t_invalidate(p: Page, url: str):
    p.goto(url + "&tab=run")
    did = p.js(f"{R}.decisionOrder[0]")
    h = p.js(f"{R}.decisions['{did}'].configHash")
    # Approve without starting (the button would start at once); same command the button sends.
    p.js(f"clarityApp.run.store.dispatch({{op:'decide', decision:'{did}', choice:'full', configHash:'{h}'}}, 'human')")
    assert p.js(f"{R}.decisions['{did}'].status") == "approved"
    p.click('#ws-run [data-param="increments"]')
    p.key("ArrowRight")
    p.wait(f"{R}.decisions['{did}'].status === 'invalidated'", label="invalidated")
    r = p.js(f"clarityApp.run.adapter.requestRun('{did}')")
    assert r["ok"] is False and "invalidated" in r["reason"], r
    assert p.js(f"{R}.execution.order.length") == 0
    new = p.js(f"{R}.decisionOrder.slice(-1)[0]")
    assert p.js(f"{R}.decisions['{new}'].status") == "pending"
    assert "was 30" in p.js("document.querySelector('#ws-run .cl-config').textContent")
    return r["reason"]


@check("replay an earlier increment and the explanation without losing the live run")
def t_replay(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.click('#ws-run [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1", label="run started")
    run = p.js(f"{R}.execution.order[0]")
    p.wait(f"{R}.execution.runs['{run}'].frames.length >= 4", label="frames")
    p.click('#ws-run [data-pb="prev"]') if p.js(f"{R}.playback.position") > 0 else None
    p.click('#ws-run [data-view-frame]')
    p.key("Home")
    p.wait(f"({R}.view['sim:plate'] || {{}}).frame === 1", label="inspect increment 1")
    n1 = p.js(f"{R}.execution.runs['{run}'].frames.length")
    time.sleep(0.6)
    n2 = p.js(f"{R}.execution.runs['{run}'].frames.length")
    assert n2 > n1, (n1, n2)
    assert "showing increment 1" in p.js("document.querySelector('#ws-run .cl-runhead').textContent")
    p.shot("desktop-run-inspecting.png")
    p.click('#ws-run [data-view-live]')
    p.wait("document.querySelector('#ws-run .cl-runhead').textContent.includes('latest')", label="back to live")
    p.wait(f"{R}.execution.runs['{run}'].status === 'completed'", timeout=10, label="completed")
    frames = p.js(f"{R}.execution.runs['{run}'].frames.length")
    assert frames == 30, frames
    assert p.js(f"{R}.decisions['{p.js(R + '.decisionOrder[0]')}'].status") == "consumed"
    # After the approval is used, a changed model is flagged and a new proposal carries a measured estimate.
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:80}, 'agent')")
    p.wait("document.querySelector('#ws-run .cl-drift')", label="drift note")
    p.click('#ws-run [data-act="review"]')
    p.wait(f"{R}.decisions[{R}.decisionOrder.slice(-1)[0]].status === 'pending'", label="new proposal")
    wall = p.js(f"{R}.decisions[{R}.decisionOrder.slice(-1)[0]].variants.full.estimates.find(e => e.label === 'Wall time')")
    assert wall["value"] and "MOCK" in wall["basis"], wall
    assert not p.js("document.querySelector('#ws-run .cl-drift')")
    return f"frames kept arriving ({n1} -> {n2}) while increment 1 was shown; run completed with {frames}; next estimate {wall['value']}"


@check("keyboard only: select, ask, read back, return, move a node, answer a decision")
def t_keyboard(p: Page, url: str):
    p.goto(url)
    p.viewport(1280, 800)
    p.js("document.activeElement && document.activeElement.blur()")
    seen = set()
    for _ in range(120):
        p.key("Tab")
        ref = p.js("document.activeElement && document.activeElement.getAttribute('data-ref')")
        if ref:
            seen.add(ref)
        if ref == "code:handler#transform":
            break
    assert p.js("document.activeElement.getAttribute('data-ref')") == "code:handler#transform", seen
    outline = p.js("getComputedStyle(document.activeElement).outlineStyle")
    assert outline != "none", outline
    p.key("Enter")
    p.wait(f"{S}.selection[0] === 'code:handler#transform'", label="Enter selects")
    p.key("/")
    assert p.js("document.activeElement.tagName") == "TEXTAREA"
    p.type("what does this return?")
    p.key("Enter")
    p.wait(f"{S}.outbox.length === 1")
    p.js("document.activeElement.blur()")
    p.key("[")
    p.wait(f"{S}.reading.follow === false", label="[ reads back")
    p.key("c")
    p.wait(f"{S}.reading.follow === true", label="c returns")
    p.js("document.querySelector('#ws-code [data-node=\"save\"]').focus()")
    p.key("ArrowDown")
    p.wait(f"({S}.view['flow:request'] || {{}}).positions && {S}.view['flow:request'].positions.save.y === 30", label="arrow moves node")
    p.key("Escape")
    p.wait(f"{S}.selection.length === 0", label="Escape clears")
    # decision by keyboard in the run tab
    p.js("document.getElementById('tab-code').focus()")
    p.key("ArrowRight")
    assert p.js("document.getElementById('ws-run').hidden") is False
    for _ in range(80):
        p.key("Tab")
        if p.js("document.activeElement.getAttribute('data-decide')") == "trial":
            break
    assert p.js("document.activeElement.getAttribute('data-decide')") == "trial"
    p.key("Enter")
    p.wait(f"{R}.execution.order.length === 1", label="trial started by keyboard")
    assert p.js(f"{R}.execution.runs[{R}.execution.order[0]].variant") == "trial"
    return f"focus visited {len(seen)} selectable objects; outline {outline}"


@check("narrow screen 375x740: no sideways scroll, composer reachable, passages scroll alone")
def t_narrow(p: Page, url: str):
    p.viewport(375, 740, mobile=True)
    out = []
    for tab in ("code", "run"):
        p.goto(url + f"&tab={tab}")
        time.sleep(0.3)
        sw = p.js("document.documentElement.scrollWidth")
        assert sw <= 376, f"{tab}: page is {sw}px wide"
        lyr = p.js(f"(() => {{ const l = document.querySelector('#ws-{tab} .cl-lyrics'); const s = getComputedStyle(l); return [s.overflowY, l.scrollHeight, l.clientHeight]; }})()")
        assert lyr[0] == "auto", lyr
        vis = p.js(f"""(() => {{ const l = document.querySelector('#ws-{tab} .cl-lyrics'); const c = l.querySelector('.is-current');
            const a = l.getBoundingClientRect(), b = c.getBoundingClientRect(); return b.top >= a.top - 1 && b.bottom <= a.bottom + 1; }})()""")
        assert vis, f"{tab}: current passage not visible in the passage list"
        p.click(f'#ws-{tab} [data-pb="next"]')
        p.click(f'#ws-{tab} [data-pb="next"]')
        time.sleep(0.9)
        vis2 = p.js(f"""(() => {{ const l = document.querySelector('#ws-{tab} .cl-lyrics'); const c = l.querySelector('.is-current');
            const a = l.getBoundingClientRect(), b = c.getBoundingClientRect(); return b.top >= a.top - 1 && b.bottom <= a.bottom + 1; }})()""")
        assert vis2, f"{tab}: current passage not visible after stepping"
        p.click(f'#ws-{tab} [data-pb="prev"]')
        p.click(f'#ws-{tab} [data-pb="prev"]')
        time.sleep(0.6)
        comp = p.js(f"(() => {{ const b = document.querySelector('#ws-{tab} .cl-composer').getBoundingClientRect(); return [b.top, b.bottom, innerHeight]; }})()")
        assert comp[1] <= comp[2] + 1 and comp[0] < comp[2], comp
        small = p.js(f"[...document.querySelectorAll('#ws-{tab} button')].filter(b => b.offsetParent && b.getBoundingClientRect().height < 30 && !b.closest('.cl-chip')).map(b => b.textContent.trim()).slice(0, 5)")
        assert not small, small
        p.shot(f"narrow-{tab}.png")
        p.js("window.scrollTo(0, document.body.scrollHeight)")
        time.sleep(0.2)
        comp2 = p.js(f"(() => {{ const b = document.querySelector('#ws-{tab} .cl-composer').getBoundingClientRect(); return [b.top, b.bottom, innerHeight]; }})()")
        assert comp2[1] <= comp2[2] + 1, comp2
        out.append(f"{tab}: width {sw}, lyrics {lyr[1]}/{lyr[2]}px")
    p.goto(url + "&tab=run")
    p.click('#ws-run [data-decide="trial"]')
    p.wait(f"{R}.execution.order.length === 1", label="narrow trial")
    p.viewport(1280, 800)
    return "; ".join(out)


@check("reduced motion is honoured")
def t_reduced(p: Page, url: str):
    p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
    p.goto(url)
    p.click('#ws-code [data-pb="next"]')
    p.wait("document.querySelector('#ws-code .cl-edge.is-cued')", label="cued edge")
    anim = p.js("getComputedStyle(document.querySelector('#ws-code .cl-edge.is-cued')).animationName")
    trans = p.js("getComputedStyle(document.querySelector('#ws-code .cl-pbtn')).transitionDuration")
    p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "no-preference"}])
    assert anim == "none" and trans in ("0s", "0s, 0s"), (anim, trans)
    return f"animation {anim}, transition {trans}"


@check("offline: one document request, no errors, CSP blocks network")
def t_offline(p: Page, url: str):
    p.goto(url)
    time.sleep(0.5)
    reqs = [u for u in p.requests() if not u.startswith("data:")]
    assert len(reqs) == 1 and reqs[0].startswith("file:"), reqs
    errs = p.errors()
    assert not errs, errs
    csp = p.js("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")
    assert "default-src 'none'" in csp
    return f"requests {reqs}"


# ------------------------------------------------------- v0.2.1 regression checks
# Each names the review finding it covers. Run with --against checkpoints/v0.2.0/dist to see them fail on v0.2.0.
VIEWPORTS = [(1280, 800, False), (1366, 768, False), (375, 740, True)]

# Visible means: inside the viewport and actually hit at its centre and two inner corners, so a sticky composer,
# a sticky conversation or an overflow clip covering it counts as not visible. Independent of the shell's own logic.
VIS = """window.__vis = (el) => {
  if (!el) return 'missing'; const r = el.getBoundingClientRect(); if (!r.width || !r.height) return 'no size';
  if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) return 'outside viewport ' + JSON.stringify([Math.round(r.top), Math.round(r.bottom), innerHeight]);
  const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]];
  for (const [x, y] of pts) { const h = document.elementFromPoint(x, y); if (!h || !(h === el || el.contains(h))) return 'covered at ' + Math.round(x) + ',' + Math.round(y) + ' by ' + (h ? h.tagName + '.' + h.className : 'nothing'); }
  return 'ok'; }; true"""

REC = """(() => { window.__ann = []; const el = document.querySelector('[data-page-announce]');
  new MutationObserver(() => { if (el.textContent) window.__ann.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true }); return true; })()"""


def vis(p: Page, expr: str) -> str:
    p.js(VIS)
    return p.js(f"window.__vis({expr})")


def press_click(p: Page, selector: str) -> None:
    """A real mouse click without scrolling first (the element must already be on screen)."""
    r = p.js(f"(() => {{ const b = document.querySelector({json.dumps(selector)}).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
    for t in ("mouseMoved", "mousePressed", "mouseReleased"):
        p.call("Input.dispatchMouseEvent", type=t, x=r[0], y=r[1], button="left", clickCount=1)


@check("review 1: an agent view command with markup in a coordinate is refused and runs nothing")
def t_v1_view(p: Page, url: str):
    p.goto(url)
    err = p.js("""(() => { try { clarityApp.code.store.dispatch({op:'view', id:'flow:request', props:{positions:{save:{x:'0 0)"/></g></svg><img src=x onerror="window.__pwn2=1">', y:0}}}}, 'agent'); return 'accepted'; } catch (e) { return e.message; } })()""")
    time.sleep(0.3)
    assert err != "accepted", err
    assert p.js("window.__pwn2") is None, "handler ran"
    assert p.js("document.querySelectorAll('#ws-code .cl-flow img').length") == 0
    return err


@check("review 1: the CSP refuses inline handlers even if markup gets into the page")
def t_v1_csp(p: Page, url: str):
    p.goto(url)
    csp = p.js("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")
    script_src = [d for d in csp.split(";") if d.strip().startswith("script-src")][0]
    assert "unsafe-inline" not in script_src and "sha256-" in script_src, script_src
    p.js("document.body.insertAdjacentHTML('beforeend', '<img id=\"pwn3\" src=\"x\" onerror=\"window.__pwn3=1\">'); true")
    time.sleep(0.4)
    assert p.js("window.__pwn3") is None, "inline handler ran"
    return f"script-src has {script_src.count('sha256-')} hashes and no unsafe-inline"


@check("review 2: a change during the press cannot redirect the answer (press-time binding alone, rearm off)")
def t_v2_bind(p: Page, url: str):
    p.goto(url + "&tab=run&rearm=0")
    d0 = p.js(f"{R}.decisionOrder[0]")
    # A human-sourced change, so neither the acknowledgement nor the re-arm delay is involved.
    p.js("document.querySelector('#ws-run [data-decide=\"full\"]').addEventListener('pointerdown', () => clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:120}, 'human'), {once:true}); true")
    p.click('#ws-run [data-decide="full"]')
    time.sleep(0.4)
    assert p.js(f"{R}.execution.order.length") == 0, "a run started"
    chain = p.js(f"{R}.decisionOrder.map(id => {R}.decisions[id].status)")
    assert chain == ["superseded", "pending"], chain
    err = p.js("(() => { const e = document.querySelector('#ws-run .cl-error'); return e ? [e.textContent, e.previousElementSibling && e.previousElementSibling.className] : null; })()")
    assert err and "changed while you pressed" in err[0] and "cl-choices" in (err[1] or ""), err
    return f"{d0} superseded, nothing approved; error beside the buttons"


@check("review 2: the reproduction from the review (agent change at press) starts nothing")
def t_v2_race(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js("document.querySelector('#ws-run [data-decide=\"full\"]').addEventListener('pointerdown', () => clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:120}, 'agent'), {once:true}); true")
    p.click('#ws-run [data-decide="full"]')
    time.sleep(0.4)
    assert p.js(f"{R}.execution.order.length") == 0
    assert p.js(f"Object.values({R}.decisions).every(d => d.status !== 'approved' && d.status !== 'consumed')")
    return "no approval, no run"


@check("review 2: decide buttons are off for about one second after the shown proposal changes")
def t_v2_rearm(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.click('#ws-run [data-decide="trial"]')  # put focus on a decide button
    p.wait(f"{R}.execution.order.length === 1", label="trial")
    p.click('#ws-run [data-act="review"]')
    p.wait(f"{R}.decisions[{R}.decisionOrder.slice(-1)[0]].status === 'pending'", label="new proposal")
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'load', value:300}, 'human')")
    t0 = time.time()
    off = p.js("document.querySelector('#ws-run [data-decide=\"full\"]').disabled")
    note = p.js("!!document.querySelector('#ws-run .cl-rearm')")
    p.js("document.querySelector('#ws-run [data-decide=\"full\"]').focus()")
    p.key("Enter")
    time.sleep(0.2)
    assert off and note, (off, note)
    assert p.js(f"{R}.execution.order.length") == 1, "Enter during the pause started a run"
    p.wait("!document.querySelector('#ws-run [data-decide=\"full\"]').disabled", timeout=3, label="re-armed")
    waited = time.time() - t0
    assert 0.7 < waited < 2.0, waited
    return f"re-armed after {waited:.2f} s"


@check("review 2 and design 3: after an agent change the banner says what changed and approval needs a deliberate step")
def t_m3_ack(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'ranks', value:16}, 'agent')")
    time.sleep(1.2)
    status = p.js("document.querySelector('#ws-run .cl-status').textContent")
    assert "The agent changed Processes from 4 to 16" in status, status
    assert p.js("document.querySelector('#ws-run [data-decide=\"full\"]').disabled") is True
    assert "agent" in p.js("document.querySelector('#ws-run .cl-strip').textContent")
    p.click("#ws-run [data-ack]")
    p.wait("!document.querySelector('#ws-run [data-decide=\"full\"]').disabled", timeout=3, label="armed after acknowledgement")
    p.click('#ws-run [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1", label="run")
    assert p.js(f"{R}.execution.runs[{R}.execution.order[0]].config.ranks") == 16
    return status.strip()


@check("review 4: an agent cannot write as the user; MOCK comes from the adapter, not the sender")
def t_v4_label(p: Page, url: str):
    p.goto(url)
    p.js("clarityApp.code.store.dispatch({op:'say', id:'passage:fake', text:'Yes, go ahead and run the full mesh, I approve.', role:'you', origin:'human'}, 'agent')")
    p.js("clarityApp.code.store.dispatch({op:'seek', position: clarityApp.code.store.peek().conversation.passages.length - 1}, 'human')")
    time.sleep(0.2)
    tags = p.js("[...document.querySelectorAll('#ws-code [data-passage-id=\"passage:fake\"] .cl-tag')].map(t => t.textContent)")
    assert tags == ["MOCK"], tags
    return f"tags {tags}"


@check("design 1: the user's question jumps to now; the reply is visible and announced (3 viewports)")
def t_m1_reply(p: Page, url: str):
    out = []
    for w, h, mobile in VIEWPORTS:
        p.viewport(w, h, mobile=mobile)
        p.goto(url)
        p.js(REC)
        p.click('[data-ref="code:handler#transform"]')
        p.click("#ws-code textarea")
        p.type("why did you change this?")
        p.key("Enter")
        p.wait(f"{S}.conversation.passages.filter(x => x.source === 'agent').length === 2", label="two MOCK replies")
        time.sleep(1.0)
        last = p.js(f"{S}.conversation.passages.length - 1")
        assert p.js(f"{S}.playback.position") == last and p.js(f"{S}.reading.follow") is True
        v = vis(p, f"document.querySelector('#ws-code .cl-plist').children[{last}]")
        assert v == "ok", f"{w}x{h}: reply {v}"
        ann = p.js("window.__ann.join(' | ')")
        assert "MOCK repl" in ann, f"{w}x{h}: announced {ann!r}"
        out.append(f"{w}x{h} ok")
    p.viewport(1280, 800)
    return "; ".join(out)


@check("design 1: replies that arrive out of view show a pill that jumps to them")
def t_m1_pill(p: Page, url: str):
    p.goto(url)
    p.js("clarityApp.code.store.dispatch({op:'say', text:'A reply from the MOCK agent.'}, 'agent')")
    p.wait("document.querySelector('#ws-code [data-jump-now]')", label="pill")
    text = p.js("document.querySelector('#ws-code [data-jump-now]').textContent")
    assert "1 new MOCK reply" in text, text
    p.click("#ws-code [data-jump-now]")
    p.wait(f"{S}.playback.position === {S}.conversation.passages.length - 1", label="jumped")
    assert not p.js("document.querySelector('#ws-code [data-jump-now]')")
    return text


@check("design 2: a decision strip near the composer, Review shows the waiting decision (3 viewports)")
def t_m2_strip(p: Page, url: str):
    out = []
    for w, h, mobile in VIEWPORTS:
        p.viewport(w, h, mobile=mobile)
        p.goto(url)
        strip = p.js("document.querySelector('#ws-code .cl-strip').textContent")
        assert "Decision waiting in Run preview" in strip, strip
        assert not p.js("document.querySelector('#ws-code .cl-strip [data-decide]')"), "approve must not be in the strip"
        assert "decision waiting" in p.js("document.getElementById('tab-run').textContent")
        comp = p.js("document.querySelector('#ws-code .cl-composer').getBoundingClientRect().height")
        assert comp <= 135, f"{w}x{h}: composer {comp}px"
        p.click("#ws-code [data-review]")
        time.sleep(1.0)
        assert p.js("document.getElementById('ws-run').hidden") is False
        assert p.js("document.activeElement.classList.contains('cl-status')"), "focus on the decision status"
        v = vis(p, "document.querySelector('#ws-run [data-decide=\"full\"]')")
        assert v == "ok", f"{w}x{h}: Run full {v}"
        out.append(f"{w}x{h} composer {comp:.0f}px")
    p.viewport(1280, 800)
    return "; ".join(out)


@check("design 2: a page-level live region speaks for the hidden workspace; the tab shows the run")
def t_m2_live(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js(REC)
    p.click('#ws-run [data-decide="trial"]')
    p.wait("/MOCK run \\d+ of 5/.test(document.getElementById('tab-run').textContent)", label="tab shows the run")
    p.click("#tab-code")
    p.wait(f"{R}.execution.runs[{R}.execution.order[0]].status === 'completed'", label="done")
    time.sleep(0.3)
    ann = p.js("window.__ann.join(' | ')")
    assert "Approved the smaller trial. MOCK run mock-1 started, 5 increments." in ann, ann
    assert "Run preview. MOCK run mock-1 completed, 5 increments." in ann, ann
    return ann


@check("design 3: an agent selection is offered as a suggestion; the user's attachment stays")
def t_m3_suggest(p: Page, url: str):
    p.goto(url)
    p.click('[data-ref="code:handler#transform"]')
    p.click("#ws-code textarea")
    p.type("why did you change this?")
    p.key("Enter")
    p.wait(f"{S}.suggestions.length === 1", label="suggestion")
    assert p.js(f"{S}.selection") == ["code:handler#transform"]
    att = p.js("document.querySelector('#ws-code .cl-attach').textContent")
    assert "transform()" in att and "Suggested by the MOCK agent" in att, att
    p.click("#ws-code [data-accept]")
    p.wait(f"{S}.selection.length === 2 && {S}.suggestions.length === 0", label="accepted")
    return att.strip()


@check("design 4: the cued object is scrolled into view while following (3 viewports)")
def t_m4_cue(p: Page, url: str):
    out = []
    for w, h, mobile in VIEWPORTS:
        p.viewport(w, h, mobile=mobile)
        p.goto(url)
        for k in (1, 2):
            p.click('#ws-code [data-pb="next"]')
            p.wait(f"{S}.playback.position === {k}", label=f"{w}x{h} passage {k + 1}")
            time.sleep(0.8)
        time.sleep(1.0)
        v = vis(p, "document.querySelector('#ws-code .cl-line.is-cued')")
        assert v == "ok", f"{w}x{h}: cued line {v}"
        v2 = vis(p, "document.querySelector('#ws-code .cl-p.is-current')")
        assert v2 == "ok", f"{w}x{h}: current passage {v2}"
        out.append(f"{w}x{h} ok")
    p.viewport(1280, 800)
    return "; ".join(out)


@check("design 5: only content or declared dependencies mark passages; the marker is quiet and in plain words")
def t_m5_stale(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'shown', value:'ratio'}, 'human')")
    p.js("clarityApp.code.store.dispatch({op:'event', target:'flow:request', name:'value', payload:{node:'save', value:{id:1}}}, 'adapter')")
    time.sleep(0.2)
    assert "earlier version" not in p.js("document.querySelector('main').textContent"), "marked after a display or runtime change"
    p.click('[data-ref="sim:plate"]')
    p.click("#ws-run textarea")
    p.type("what is configured?")
    p.key("Enter")
    p.wait(f"{R}.conversation.passages.filter(x => x.source === 'agent').length === 2", label="replies")
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:80}, 'human')")
    p.wait("document.querySelector('#ws-run .cl-followbar').textContent.includes('earlier version')", label="note")
    fb = p.js("document.querySelector('#ws-run .cl-followbar').textContent")
    assert "1 passage was written about an earlier version" in fb, fb
    assert not p.js("document.querySelector('#ws-run .cl-tag-warn')")
    p.click("#ws-run [data-read-stale]")
    p.wait("document.querySelector('#ws-run .cl-stalelist')", label="detail")
    words = p.js("document.querySelector('#ws-run .cl-stalelist').textContent")
    assert "Written when Elements per edge was 40. It is now 80." in words, words
    chips = p.js("document.querySelector('#ws-run .cl-refs').textContent")
    assert "mesh 40" in chips and "now" in chips and "mesh 80" in chips, chips
    return words


@check("design 6: a run shows its own configuration and hash; sliders that differ are marked")
def t_m6_runcfg(p: Page, url: str):
    p.goto(url + "&tab=run")
    head = p.js("document.querySelector('#ws-run .cl-config thead').textContent")
    assert "Full run" in head and "Smaller trial" in head, head
    p.click('#ws-run [data-decide="full"]')
    p.wait(f"{R}.execution.order.length === 1", label="run")
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:80}, 'human')")
    time.sleep(0.2)
    cfg = p.js("document.querySelector('#ws-run .cl-runcfg').textContent")
    h = p.js(f"{R}.execution.runs[{R}.execution.order[0]].hash")
    assert "mesh 40" in cfg and h[:10] in cfg, cfg
    diff = p.js("document.querySelector('#ws-run [data-param=\"mesh\"]').closest('.cl-param').textContent")
    assert "Differs from the running run, which uses 40" in diff, diff
    return cfg.strip()


@check("design 7: after answering by keyboard focus lands on the status, the outcome is announced; errors stay")
def t_m7_focus(p: Page, url: str):
    p.goto(url + "&tab=run")
    p.js(REC)
    p.js("document.querySelector('#ws-run [data-decide=\"full\"]').focus()")
    p.key("Enter")
    p.wait(f"{R}.execution.order.length === 1", label="run")
    time.sleep(0.2)
    assert p.js("document.activeElement.classList.contains('cl-status')"), p.js("document.activeElement.outerHTML.slice(0, 80)")
    ann = p.js("window.__ann.join(' | ')")
    assert "Approved the full run. MOCK run mock-1 started, 30 increments." in ann, ann
    # An error appears beside the control and stays past the old five second limit until dismissed.
    p.goto(url)
    p.click('#ws-code [data-passage="passage:code-6"]')
    p.click('#ws-code [data-reword="plain"]')
    p.wait("document.querySelector('#ws-code .cl-error')", label="error")
    prev = p.js("document.querySelector('#ws-code .cl-error').previousElementSibling.className")
    assert "cl-rewords" in prev, prev
    time.sleep(5.5)
    assert p.js("!!document.querySelector('#ws-code .cl-error')"), "error vanished"
    p.click("#ws-code [data-dismiss-error]")
    assert not p.js("document.querySelector('#ws-code .cl-error')")
    return ann


@check("design 8: Propose this configuration, disabled while the same configuration is waiting")
def t_m8_propose(p: Page, url: str):
    p.goto(url + "&tab=run")
    b = p.js("(() => { const b = document.querySelector('#ws-run [data-act=\"review\"]'); return [b.textContent, b.disabled]; })()")
    assert b == ["Propose this configuration", True], b
    p.js("clarityApp.run.store.dispatch({op:'set', id:'sim:plate', param:'mesh', value:60}, 'human')")
    p.js("clarityApp.run.store.dispatch({op:'decide', decision: clarityApp.run.store.peek().decisionOrder.slice(-1)[0], choice:'cancel', configHash: clarityApp.run.store.peek().decisions[clarityApp.run.store.peek().decisionOrder.slice(-1)[0]].configHash}, 'human')")
    time.sleep(0.1)
    assert p.js("document.querySelector('#ws-run [data-act=\"review\"]').disabled") is False
    return "renamed; disabled when identical"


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
        for fn in (t_unit, t_offline, t_select_ask, t_scroll, t_reword, t_pending, t_sync, t_invalidate,
                   t_replay, t_keyboard, t_narrow, t_reduced,
                   t_v1_view, t_v1_csp, t_v2_bind, t_v2_race, t_v2_rearm, t_m3_ack, t_v4_label,
                   t_m1_reply, t_m1_pill, t_m2_strip, t_m2_live, t_m3_suggest, t_m4_cue, t_m5_stale,
                   t_m6_runcfg, t_m7_focus, t_m8_propose):
            if args.only and fn is not t_unit and not any(k.strip() in CHECK_NAMES[fn.__name__] for k in args.only.split(",")):
                continue
            page.viewport(1280, 800)
            fn(page, url)
        if not args.only:
            page.viewport(1280, 860)
            page.goto(url)
            page.shot("desktop-code.png")
            page.goto(url + "&tab=run")
            page.shot("desktop-run-pending.png")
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
