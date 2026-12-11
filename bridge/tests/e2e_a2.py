"""End to end on the A2 board: fake Claude (MCP over stdio) -> bridge 0.5.0 -> real headless Chrome or Edge -> back.

Nothing here is Claude. Human input is real browser input through the DevTools protocol. Covers Slice 1 check 8 over
the bridge (the declared note and REPORTED), board restore after a reload from the bridge's slot (review S10), answering
a need and a question through the corner, and the CSP. Standard library only. Writes only to a temp folder. The
browser runs with its own temporary profile and is stopped by pid in a finally block.

Usage:  python -I -B -X utf8 tests/e2e_a2.py [--browser PATH] [--page DIST]
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


E = _load("e2e_browser", HERE / "tests" / "e2e_browser.py")
fake, Browser, Checks, expect = E.fake, E.Browser, E.Checks, E.expect
CSP_SPY = ("window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => "
           "window.__csp.push(e.violatedDirective + ' ' + (e.blockedURI || '') + ' ' + (e.sample || '').slice(0, 60)));")
ST = "clarityBridge.store.getState()"
SNAP = ("fetch('/api/state', { headers: { 'X-Clarity-Secret': sessionStorage.getItem('clarity-bridge-secret') }, credentials: 'omit' })"
        ".then(r => r.json())")
A2_DIST = HERE.parent / "page" / "dist"


def board(**over):
    a = {"project": "project:sample-paper", "title": "Sample paper", "order": 0,
         "steps": [{"id": "draft", "label": "Draft", "state": "done"}, {"id": "tables", "label": "Tables", "state": "now"},
                   {"id": "pick", "label": "Pick", "state": "waiting_you"}],
         "workers": [{"role": "builder", "at": "tables", "doing": "rebuilding the sample table", "phase": "editing", "heard_min": 1}],
         "runs": [{"id": "rerun", "label": "Sample rerun", "done": 60, "total": 100, "unit": "cases", "state": "running", "where": "cluster", "heard_min": 2}],
         "needs": [{"id": "choose", "text": "Choose the sample figure", "step": "pick"}]}
    a.update(over)
    return a


def stop_by_pid(br: Browser) -> None:
    """Close the browser, then stop its launched process tree by pid (never by window title)."""
    try:
        br.close()
    finally:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(br.proc.pid), "/T", "/F"], capture_output=True, check=False)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser", default=next((b for b in E.BROWSERS if Path(b).exists()), None))
    ap.add_argument("--page", default=str(A2_DIST))
    a = ap.parse_args()
    if not a.browser:
        print("no Chrome or Edge found")
        return 2
    tmp = Path(tempfile.mkdtemp(prefix="clarity-e2e-a2-"))
    root = tmp / "project"
    root.mkdir()
    port = E.free_port()
    fc = fake.FakeClaude(["--port", str(port), "--root", str(root), "--run-dir", str(tmp / "run"), "--ack-timeout", "8",
                          "--owner-pid", str(os.getpid()), "--page", a.page])
    br = None
    check = Checks()
    try:
        br = Browser(a.browser)
        br.cmd("Page.addScriptToEvaluateOnNewDocument", {"source": CSP_SPY})
        br.cmd("Emulation.setDeviceMetricsOverride", {"width": 1366, "height": 768, "deviceScaleFactor": 1, "mobile": False})
        br.cmd("Emulation.setFocusEmulationEnabled", {"enabled": True})
        print("browser", Path(a.browser).name)
        home = f"http://127.0.0.1:{port}/"
        link = fc.url()
        br.goto(link)
        check("the A2 page pairs and says LIVE and Connected only when the link is live", lambda: br.wait(
            "clarityBridge.adapter.status().connection === 'connected' && document.querySelector('.a2-tag').textContent === 'LIVE'"
            " && document.querySelector('.a2-conn').textContent === 'Connected'", 15))

        def draw() -> None:
            text, err = fc.call("status", {"phase": "planning", "detail": "the outline of the sample session"})
            expect(not err, text)
            text, err = fc.call("board", board())
            expect(not err and "Revision 1" in text, text)
            br.wait("[...document.querySelectorAll('.a2-tile')].some(t => t.dataset.board === 'board:sample-paper')", 8, "tile drawn")
        check("a board call draws a tile", draw)

        def honesty() -> None:
            t = br.js("({ decl: [...document.querySelectorAll('.a2-declared')].map(e => e.textContent), run: document.querySelector('.a2-run').textContent,"
                      " note: document.querySelector('.a2-bnote').textContent, line: document.querySelector('.a2-bline').textContent,"
                      " wm: !!document.querySelector('.a2-watermark') })")
            expect(t["decl"] == ["Claude says this, not observed"], str(t))
            expect("REPORTED" in t["run"] and "on the cluster" in t["run"], str(t))
            expect(t["note"] == "Claude says this, not observed" and t["line"].startswith("Claude is planning"), str(t))
            expect(not t["wm"], "no Sample board watermark over the bridge")
        check("check 8 over the bridge: the declared note, REPORTED, Claude named only live, no watermark", honesty)

        def answer_need() -> None:
            br.click(".a2-tab")
            br.wait("document.querySelector('.a2-needs[data-state=\"open\"] .a2-card[data-kind=\"need\"]')", 5, "need card")
            br.type_into(".a2-card textarea", "the left sample figure")
            br.wait("(() => { const b = document.querySelector('[data-a2-send=\"need\"]'); return b && b.getAttribute('aria-disabled') !== 'true'; })()", 4, "send armed")
            br.click("[data-a2-send='need']")
            text, err = fc.call("inbox", {"wait_s": 5})
            expect(not err and "the left sample figure" in text and "board:sample-paper#choose" in text,
                   text + " | panel: " + str(br.js("document.querySelector('.a2-needs').textContent")) + " | outbox: " + str(br.js(f"JSON.stringify({ST}.outbox)"))
                   + " | msgs: " + str(br.js("JSON.stringify(clarityBridge.adapter.messages())")))
            br.wait("document.querySelector('.a2-c-need').textContent === 'Nothing needs you'", 5, "answered need left the count")
            expect(br.js(f"{ST}.outbox.length") == 1, "exactly one message")
        check("a need answered through the corner reaches Claude with board:slug#need once, and leaves the count", answer_need)

        def question() -> None:
            text, err = fc.call("ask", {"id": "q1", "question": "Keep the sample defect?", "why": "Found in sample files",
                                        "options": [{"key": "keep", "label": "Keep it"}, {"key": "drop", "label": "Leave it out"}],
                                        "meanwhile": "Keeps rebuilding the sample table", "refs": ["board:sample-paper"]})
            expect(not err, text)
            br.wait("document.querySelector('.a2-card[data-kind=\"question\"]') || document.querySelector('.a2-tab')", 5)
            if br.js("!!document.querySelector('.a2-tab')"):
                br.click(".a2-tab")
            br.wait("document.querySelector('.a2-card[data-kind=\"question\"]')", 5, "question card")
            br.wait("(() => { const b = document.querySelector('.a2-opt'); return b && b.getAttribute('aria-disabled') !== 'true'; })()", 4, "options armed")
            br.click(".a2-opt[data-option='drop']")
            text, err = fc.call("inbox", {"wait_s": 5})
            expect(not err and "answer] Answer to q1" in text and text.rstrip().endswith(": drop") and text.count("[m") == 1, text)
            ops = br.js("clarityBridge.store.log().filter(e => e.ok && e.source === 'human').map(e => e.cmd.op)")
            expect("decide" not in ops and "acknowledge" not in ops and ops.count("answer") == 1, str(ops))
        check("a question answered in the corner sends one answer and no decide", question)

        def approve_link() -> None:
            text, err = fc.call("show", {"id": "sim:plate", "type": "runpreview", "props": {"title": "Sample plate", "model": "plate-with-hole"}})
            expect(not err, text)
            text, err = fc.call("propose", {"target": "sim:plate", "summary": "Start the sample plate run?"})
            expect(not err, text)
            br.wait("document.querySelector('.a2-c-need').textContent === '1 need you'", 5, "decision counted")
            br.js("clarityBridge.board.openPanel(); true")
            br.wait("document.querySelector('.a2-card[data-kind=\"decision\"]')", 5, "decision card")
            r = br.js("(() => { const a = document.querySelector('.a2-card a.a2-older'); return a ? [a.textContent, a.getAttribute('href'), a.href] : null; })()")
            expect(r is not None and r[1] == "/v03.html" and r[2] == home + "v03.html", str(r))
            expect("Approve it on the older page for now" in br.js("document.querySelector('.a2-needs').textContent"), "no older page sentence")
            br.js("clarityBridge.board.close(); true")
        check("review F5: the decision card links to the older page at /v03.html, where it is approved", approve_link)

        def reload_restores() -> None:
            br.goto(home)
            br.wait("clarityBridge.adapter.status().connection === 'connected'", 15, "reconnected")
            br.wait("[...document.querySelectorAll('.a2-tile')].some(t => t.dataset.board === 'board:sample-paper')", 8, "board restored")
            st = br.js("clarityBridge.adapter.status()")
            expect(not st.get("journalBroken") and not (st.get("restore") or {}).get("failure"), str(st.get("restore")))
            br.js("clarityBridge.board.dive('board:sample-paper'); true")
            br.wait("document.querySelector('.a2-proj .a2-need .a2-nmeta')", 5)
            meta = br.js("document.querySelector('.a2-proj .a2-need .a2-nmeta').textContent")
            expect(meta.startswith("You answered at ") and meta.endswith(", waiting for Claude"), meta)
        check("a reload restores the board from the slot, and the answered need says when", reload_restores)

        def update_and_stale_ref() -> None:
            b = board()
            b["steps"][2]["state"] = "now"
            b["steps"][1]["state"] = "done"
            b["needs"] = []
            b["workers"][0]["at"] = "pick"
            text, err = fc.call("board", b)
            expect(not err and "Revision 2" in text, text)
            br.wait(f"{ST}.objects['board:sample-paper'].props.rev === 2", 5)
            br.goto(home)  # the journal holds his reply naming a need this board no longer has
            br.wait("clarityBridge.adapter.status().connection === 'connected'", 15)
            st = br.js("clarityBridge.adapter.status()")
            expect(not st.get("journalBroken") and st.get("boardRefsDropped") == 1, str({k: st.get(k) for k in ("restore", "journalBroken", "boardRefsDropped")}))
        check("a replaced board does not break the restore of a reply that named its old need", update_and_stale_ref)

        def redeclared() -> None:
            text, err = fc.call("board", board(needs=[{"id": "choose", "text": "Choose the sample figure again, new words", "step": "pick"}]))
            expect(not err, text)
            br.wait("document.querySelector('.a2-c-need').textContent === '2 need you'", 5, "the re-declared need asks again")
        check("review F6 over the bridge: a need re-declared with new words under the same id asks again", redeclared)

        def not_journaled() -> None:
            # /api/state registers a new page, so this runs last, once the page's own work is done
            snap = br.js(SNAP)
            expect([b["project"] for b in snap["boards"]] == ["project:sample-paper"], str(snap["boards"])[:200])
            expect(not any(e["cmd"].get("type") == "board" or str(e["cmd"].get("id", "")).startswith("board:") for e in snap["journal"]),
                   "a board reached the journal")
            ops = [e["cmd"]["op"] for e in snap["journal"]]
            expect("decide" not in ops and "acknowledge" not in ops and ops.count("answer") == 1, str(ops))
        check("review S10: the board sits in the bridge's slot and never in the journal; the journal has one answer and no decide", not_journaled)

        def replaced_tab() -> None:
            # review L3: SNAP above registered a new page, so this tab is replaced. An answer here must never look sent.
            br.js("clarityBridge.board.openPanel('need:board:sample-paper#choose'); true")
            br.wait("document.querySelector('.a2-card[data-kind=\"need\"] textarea')", 5, "need card")
            br.type_into(".a2-card textarea", "the reply from a replaced tab")
            time.sleep(1.3)
            br.click("[data-a2-send='need']")
            time.sleep(2.0)
            r = br.js("({ note: (document.querySelector('.a2-sentnote') || {}).textContent || '', need: document.querySelector('.a2-c-need').textContent,"
                      " conn: clarityBridge.adapter.status().connection, msgs: clarityBridge.adapter.messages().map(m => m.state) })")
            expect("Sent" not in r["note"] and r["need"] == "2 need you", str(r))
            expect(r["note"] in ("Not connected, nothing was sent",) or r["note"].startswith("Not delivered"), str(r))
            text, _err = fc.call("inbox", {"wait_s": 1})
            expect("replaced tab" not in text, text)
            br.js("clarityBridge.board.close(); clarityBridge.board.dive('board:sample-paper'); true")
            time.sleep(0.7)
            meta = br.js("[...document.querySelectorAll('.a2-proj .a2-nmeta')].map(e => e.textContent).join(' | ')")
            expect("You answered" not in meta, meta)
        check("review F1 over the bridge: a reply in a replaced tab is never shown as sent and never reaches Claude", replaced_tab)

        def remove() -> None:
            br.goto(home)
            br.wait("clarityBridge.adapter.status().connection === 'connected'", 15)
            text, err = fc.call("board", {"project": "project:sample-paper", "remove": True})
            expect(not err, text)
            br.wait("!document.querySelector('.a2-tile')", 5, "tile removed")
        check("remove deletes the board on the page", remove)

        def csp() -> None:
            expect(br.js("window.__csp.length") == 0, "CSP violations: " + str(br.js("JSON.stringify(window.__csp)")))
            expect(not br.console, "page exceptions: " + "; ".join(br.console))
        check("no CSP violation and no page exception in the whole run", csp)

        def disconnect() -> None:
            fc.close()
            br.wait("document.querySelector('.a2-tag').textContent === 'NOT LIVE'", 10, "header not live")
            expect(br.js("document.querySelector('.a2-conn').textContent") != "Connected", "still says Connected")
        check("closing the session: the header leaves LIVE and Connected", disconnect)
    finally:
        if br is not None:
            stop_by_pid(br)
        try:
            fc.close()
        except Exception:  # noqa: BLE001
            pass
        shutil.rmtree(tmp, ignore_errors=True)
    failed = [r for r in check.results if not r[1]]
    print(f"\n{len(check.results) - len(failed)} of {len(check.results)} A2 end to end checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
