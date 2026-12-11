"""Take key-frame screenshots of concept.html in headless Chrome through the DevTools protocol.

Standard library only. Usage:  python -I -B shoot_keyframes.py [--browser PATH]
Writes keyframe_1.png ... keyframe_6.png beside this script and prints interaction checks, page errors and requests.
The WebSocket and page helpers are trimmed from archive/clarity_v0_2/tests/run_browser_tests.py.
"""

from __future__ import annotations

import argparse
import base64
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

HERE = Path(__file__).resolve().parent
PAGE = HERE / "concept.html"
CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
]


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
            buf += self.sock.recv(4096)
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
        if n < 126:
            head = bytes([0x81, 0x80 | n])
        elif n < 65536:
            head = bytes([0x81, 0x80 | 126]) + struct.pack(">H", n)
        else:
            head = bytes([0x81, 0x80 | 127]) + struct.pack(">Q", n)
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
    """A DevTools page session."""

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
            raise RuntimeError(f"JS error in {expr[:80]}: {r['exceptionDetails']}")
        return r["result"].get("value")

    def click_at(self, x: float, y: float) -> None:
        for t in ("mouseMoved", "mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", type=t, x=x, y=y, button="left", clickCount=1)

    def hover_at(self, x: float, y: float) -> None:
        self.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)

    def drag(self, x: float, y: float, dx: float) -> None:
        self.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
        self.call("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", clickCount=1)
        for k in range(1, 11):
            self.call("Input.dispatchMouseEvent", type="mouseMoved", x=x + dx * k / 10, y=y, button="left", buttons=1)
            time.sleep(0.02)
        self.call("Input.dispatchMouseEvent", type="mouseReleased", x=x + dx, y=y, button="left", clickCount=1)

    def shot(self, path: Path) -> None:
        path.write_bytes(base64.b64decode(self.call("Page.captureScreenshot", format="png")["data"]))

    def errors(self) -> list[str]:
        out = []
        for e in self.events:
            m = e.get("method")
            if m == "Runtime.exceptionThrown":
                d = e["params"]["exceptionDetails"]
                out.append(d.get("exception", {}).get("description") or d.get("text", "exception"))
            elif m == "Runtime.consoleAPICalled" and e["params"]["type"] == "error":
                out.append(" ".join(str(a.get("value", a.get("description"))) for a in e["params"]["args"]))
            elif m == "Log.entryAdded" and e["params"]["entry"]["level"] == "error":
                out.append(e["params"]["entry"]["text"])
        return out

    def requests(self) -> list[str]:
        return [e["params"]["request"]["url"] for e in self.events if e.get("method") == "Network.requestWillBeSent"]


def centre(p: Page, selector: str):
    return p.js(f"""(() => {{ const e = document.querySelector({json.dumps(selector)}); if (!e) return null;
        const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()""")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser")
    ap.add_argument("--extra", help="directory for extra check screenshots (not deliverables)")
    args = ap.parse_args()
    exe = next((c for c in ([args.browser] if args.browser else []) + CANDIDATES if c and Path(c).exists()), None)
    if not exe:
        raise SystemExit("No Chrome or Edge found")
    profile = Path(tempfile.mkdtemp(prefix="clarity-b-"))
    proc = subprocess.Popen([exe, "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
                             f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
                             "--disable-background-networking", "--disable-sync", "--hide-scrollbars", "--window-size=1440,900",
                             "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    report: list[str] = []
    try:
        port = 0
        for _ in range(200):
            try:
                port = int((profile / "DevToolsActivePort").read_text().split()[0])
                break
            except (OSError, ValueError, IndexError):
                time.sleep(0.05)
        targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10))
        p = Page(next(t for t in targets if t["type"] == "page")["webSocketDebuggerUrl"])
        p.call("Emulation.setDeviceMetricsOverride", width=1440, height=900, deviceScaleFactor=1, mobile=False)
        p.call("Page.navigate", url=PAGE.as_uri())
        for _ in range(100):
            if p.js("!!window.clarityB"):
                break
            time.sleep(0.05)
        time.sleep(1.5)
        report.append(f"autoplay clock after 1.5 s: {p.js('clarityB.state().t'):.2f} s")

        def at(t: float, settle: float = 0.9) -> None:
            p.js(f"clarityB.pause(); clarityB.seek({t}); true")
            time.sleep(0.15)
            p.js(f"clarityB.seek({t}); true")
            time.sleep(settle)

        frames = [
            (9.6, "keyframe_1.png", "section 1, the bar drawn as the sentence names it"),
            (None, "keyframe_2.png", "section 2, element blocks flying onto the diagonal of K"),
            (54.5, "keyframe_3.png", "section 3, the factor equals the element count, two explanations struck"),
            (69.0, "keyframe_4.png", "section 4, line 5 unfolded into L versus Le"),
            (80.6, "keyframe_5.png", "section 5, the inline proposal waiting while the scripted pointer moves to approve"),
        ]
        cues = p.js("clarityB.state().cues")
        for t, name, what in frames:
            if t is None:
                t = round(cues["e1"] - 0.3 + 2 * 1.35 + 0.55, 2)
            at(t)
            p.shot(HERE / name)
            report.append(f"{name} at t = {t} s, {what}")
        if args.extra:
            for t in (88.5, 92.5, 99.5, 120):
                at(t)
                p.shot(Path(args.extra) / f"check_{t}.png")
        at(111.8)
        p.call("Input.dispatchMouseEvent", type="mouseWheel", x=700, y=400, deltaX=0, deltaY=-1)
        time.sleep(0.3)
        p.js("window.scrollBy(0, document.querySelectorAll('h2')[6].getBoundingClientRect().top - 60); true")
        time.sleep(0.4)
        xy = centre(p, '#p11 .nk[data-k="K"]')
        p.hover_at(*xy)
        time.sleep(0.3)
        p.click_at(*xy)
        time.sleep(0.3)
        chip = centre(p, "#askChips button")
        p.click_at(*chip)
        time.sleep(3.2)
        p.shot(HERE / "keyframe_6.png")
        report.append("keyframe_6.png at t = 111.8 s, section 7 springs answer, viewer clicked K in the prose and asked")
        report.append("ask popover open: " + str(p.js("!document.getElementById('ask').hidden")))
        report.append("reply text: " + str(p.js("document.querySelector('#askA .ans').textContent")))
        # Interaction checks with real input.
        p.js("document.getElementById('askX').click(); true")
        at(54.5, 0.5)
        sc = centre(p, '#p6 .sc[data-v="n"]')
        p.drag(sc[0], sc[1], 44)
        time.sleep(0.4)
        brace = p.js("[...document.querySelectorAll('#f3 [data-k~=gap] text')].map(e => e.textContent).join(', ')")
        report.append(f"drag n by 44 px gives n = {p.js('clarityB.state().n')}, figure 3 brace says '{brace}'")
        p.js("clarityB.set('n', 4); true")
        at(70, 0.3)
        p.js("clarityB.play(); true")
        p.call("Input.dispatchMouseEvent", type="mouseWheel", x=700, y=400, deltaX=0, deltaY=-1600)
        time.sleep(1.0)
        pill = p.js("document.getElementById('live').hidden ? 'hidden' : document.getElementById('live').textContent")
        report.append(f"after scrolling back while playing, follow = {p.js('clarityB.state().follow')}, pill = '{pill}'")
        p.js("clarityB.pause(); true")
        at(79.0, 0.4)
        p.js("document.querySelector('#prop .acts').scrollIntoView({block: 'center'}); true")
        time.sleep(0.2)
        p.js("clarityB.play(); true")
        p.click_at(*centre(p, "#prop .acts button:nth-child(2)"))
        time.sleep(0.4)
        st = p.js("clarityB.state()")
        report.append(f"Not yet: playing = {st['playing']}, t = {st['t']:.1f}, note = '{p.js('document.querySelector(\"#prop .held\").textContent')}'")
        p.click_at(*centre(p, "#prop .acts button.yes"))
        time.sleep(0.4)
        st = p.js("clarityB.state()")
        report.append(f"Approve by the viewer: t = {st['t']:.1f}, approver = {st['approver']}, header = '{p.js('document.querySelector(\"#prop .ph\").textContent')}'")
        p.js("clarityB.pause(); true")
        p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
        p.call("Page.navigate", url=PAGE.as_uri())
        time.sleep(1.2)
        report.append("reduced motion: rm = " + str(p.js("clarityB.state().rm")) + ", unit transition = "
                      + str(p.js("getComputedStyle(document.querySelector('.u')).transitionDuration")))
        errs = p.errors()
        reqs = [u for u in p.requests() if not u.startswith("data:")]
        report.append(f"page errors: {errs or 'none'}")
        report.append(f"requests: {reqs}")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(profile, ignore_errors=True)
    print("\n".join(report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
