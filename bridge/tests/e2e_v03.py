"""End to end on the Clarity v0.3 page: fake Claude (MCP over stdio) -> bridge -> real headless Chrome or Edge -> back.

The bridge serves the live v0.3 page at / (web/clarity-live.html with the page folder's built library). Nothing here
is Claude. Human input is real browser input (mouse and text) through the DevTools protocol, including the press
that approves a run through the v0.3 decision card. Standard library only. Writes only to a temp folder.

Usage:  python -I -B -X utf8 tests/e2e_v03.py [--browser PATH] [--page DIST]
Exit code 0 when every check passes.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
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
fake, Browser, Checks, expect, AVAILABLE = E.fake, E.Browser, E.Checks, E.expect, E.AVAILABLE
CSP_SPY = ("window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => "
           "window.__csp.push(e.violatedDirective + ' ' + (e.blockedURI || '') + ' ' + (e.sample || '').slice(0, 60)));")
ST = "clarityBridge.store.getState()"


def rearmed(link: str) -> str:
    """The canvas link with ?rearm=400 added, as an attacker would. Since 0.4.1 the page ignores it (review G6): the gate
    check measures that Run full still waits the full delay. The pairing code stays in the fragment."""
    return link.replace("/#", "/?rearm=400#", 1)


ARM_MS = 900  # the page's fixed re-arm delay is 1000 ms; this leaves room for timer and frame rounding


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser", default=next((b for b in E.BROWSERS if Path(b).exists()), None))
    ap.add_argument("--page", default=None, help="v0.3 page folder (default: the bridge's own default)")
    a = ap.parse_args()
    if not a.browser:
        print("no Chrome or Edge found")
        return 2
    tmp = Path(tempfile.mkdtemp(prefix="clarity-e2e03-"))
    root = tmp / "project"
    root.mkdir()
    (root / "demo_handler.py").write_text("def handle(req):\n    rec = validate(req)\n    rec = transform(rec)\n    return save(rec)\n", encoding="utf-8")
    port = E.free_port()
    args = ["--port", str(port), "--root", str(root), "--run-dir", str(tmp / "run"), "--ack-timeout", "8", "--owner-pid", str(os.getpid())]
    if a.page:
        args += ["--page", a.page]
    fc = fake.FakeClaude(args)
    br = Browser(a.browser)
    br.cmd("Page.addScriptToEvaluateOnNewDocument", {"source": CSP_SPY})
    check = Checks()
    print("browser", Path(a.browser).name)
    home = f"http://127.0.0.1:{port}/v03.html?rearm=400"  # 0.5.0: the v0.3 page moved to /v03.html; / is the A2 board
    hook = [sys.executable, "-I", "-B", str(HERE / "clarity_hook.py"), "--run-dir", str(tmp / "run")]
    state: dict[str, str] = {}

    def visible(selector: str) -> bool:
        return bool(br.js(f"(() => {{ const e = document.querySelector({json.dumps(selector)}); return !!e && e.getBoundingClientRect().width > 0; }})()"))

    def toggle_history(words: str = "History, ") -> bool:
        """The skin keeps earlier passages, and their 'This is wrong' buttons, in a history panel that can cover the map.
        Open or close it with a real click on its button. Returns whether the button was there."""
        xy = br.js("(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.startsWith(" + json.dumps(words) + ")); if (!b) return null;"
                   " b.scrollIntoView({block: 'center'}); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()")
        if xy:
            for t in ("mouseMoved", "mousePressed", "mouseReleased"):
                br.cmd("Input.dispatchMouseEvent", {"type": t, "x": xy[0], "y": xy[1], "button": "left", "clickCount": 1})
        return bool(xy)

    def run_hook(ev: dict) -> None:
        subprocess.run(hook, input=json.dumps(ev).encode(), timeout=10, check=True)

    def press(selector: str, settle: float = 0.0) -> None:
        """A real click, as a person makes it: bring the element into view, let the page settle (a card that moved is
        re-armed by the skin, and the map's handles can cover it for a frame, review G9), then press where it is, without
        scrolling again. Refuses an element that stays covered, absent or shown unavailable."""
        end, why = time.time() + 8, "absent"
        find = f"document.querySelector({json.dumps(selector)})"
        while time.time() < end:
            if br.js(f"(() => {{ const e = {find}; if (!e) return false; e.scrollIntoView({{block: 'center'}}); return true; }})()"):
                time.sleep(settle or 0.15)
                got = br.js(f"(() => {{ const e = {find}; if (!e) return 'absent'; if (!{AVAILABLE}(e)) return 'unavailable';"
                        " if (!e.getBoundingClientRect().width) return 'not shown';"
                            " const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const t = document.elementFromPoint(x, y);"
                            " return t && (t === e || e.contains(t)) ? [x, y] : 'covered by ' + (t ? t.tagName + '.' + t.className : 'nothing'); })()")
                if isinstance(got, list):
                    for kind in ("mouseMoved", "mousePressed", "mouseReleased"):
                        br.cmd("Input.dispatchMouseEvent", {"type": kind, "x": got[0], "y": got[1], "button": "left", "clickCount": 1})
                    return
                why = got
            time.sleep(0.1)
        raise AssertionError(f"{selector} {why}")

    try:
        url = fc.url().replace("/#pair=", "/v03.html#pair=")  # 0.5.0: the same one-time code, opened on the v0.3 page
        br.goto(rearmed(url))

        def connects() -> None:
            br.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15, "connected")
            br.wait(f"{ST}.connection.state === 'live'", 5, "store connection live")
            br.wait("window.clarityBridge.ws && document.querySelector('[data-adapter]')", 5, "workspace mounted")
            head = br.js("document.querySelector('[data-adapter]').textContent")
            expect("LIVE" in head and "Connected to Claude Code session" in head, head)
            expect(br.js("clarityBridge.adapter.runs") == "reported", "G4: the adapter says its runs are reported, not real")
            expect("REPORTED runs" in head and "MOCK runs" not in head, "runs are shown as reported, never real or MOCK: " + head)
            expect(br.js("!!document.querySelector('[data-key=\"reported-runs\"]') && !document.querySelector('[data-key=\"mock-runs\"]')"), "reported-runs tag")
            expect(isinstance(br.js(f"{ST}.connection.at"), (int, float)), "G4: a live connection carries its time")
            expect(br.js("document.getElementById('bridge-tag').textContent") == "LIVE", "bridge strip says LIVE")
        check("v0.3 page connects; store connection live; header from adapter.live, runs reported not real", connects)

        def csp() -> None:
            with E.NO_PROXY.open(home, timeout=5) as r:
                policy = r.headers["Content-Security-Policy"]
            expect("script-src 'self';" in policy and "unsafe-eval" not in policy and "unsafe-inline" not in policy
                   and "style-src-attr 'none'" in policy, policy)
            expect(br.js("document.querySelectorAll('script:not([src])').length") == 0, "no inline script")
            expect(br.js("window.__csp.length") == 0, "no CSP violation: " + str(br.js("JSON.stringify(window.__csp)")))
        check("strict CSP: script-src 'self', no unsafe-inline anywhere, no inline script, no violation", csp)

        def pairing() -> None:
            expect(br.js("document.cookie") == "", "no cookie")
            expect(br.js("location.hash") == "", "pairing code removed from the address bar")
            code = url.split("#pair=", 1)[1]
            again = br.js("fetch('/api/pair', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: "
                          + json.dumps(json.dumps({"code": code})) + "}).then(r => r.status)")
            expect(again == 403, f"the link works once, got {again}")
            notes = br.js("document.getElementById('bridge-notes').textContent")
            expect("Paired 1 time in this session" in notes and "record your intent" in notes, notes)
        check("B2: one-time pairing link on the v0.3 page, no cookie", pairing)

        def same_link_twice() -> None:
            for _ in range(2):
                br.goto(rearmed(url))
                br.wait("window.clarityBridge && clarityBridge.adapter.status().pairNote === 'This link was already used. This tab is still paired.'", 15)
                br.wait("clarityBridge.adapter.status().connection === 'connected'", 15)
                text = br.js("document.getElementById('bridge').textContent")
                expect("Another browser" not in text and "do not trust" not in text, "no alarm: " + text)
        check("S1 on v0.3: a repeated link keeps the tab paired, no false alarm", same_link_twice)

        def show_code() -> None:
            text, err = fc.call("show", {"id": "file:demo_handler.py", "type": "code", "source": {"path": "demo_handler.py", "lines": [1, 4]}})
            expect(not err and text.startswith("Shown"), text)
            br.wait("document.querySelector('[data-obj=\"file:demo_handler.py\"]')?.textContent.includes('rec = transform(rec)')", 5, "code card")
            expect(br.js(f"{ST}.objects['file:demo_handler.py'].type") == "code", "native v0.3 code component")
        check("show: the bridge reads the file, the v0.3 code component shows it", show_code)

        def narrate() -> None:
            text, err = fc.call("narrate", {"title": "Following a request", "about": ["file:demo_handler.py"], "beats": [
                {"text": "A request enters handle", "do": {"verb": "focus", "target": "file:demo_handler.py#L1"}},
                {"text": "transform changes the record", "cue_word": "record", "do": {"verb": "annotate", "target": "file:demo_handler.py#L3", "text": "mutates rec in place"}}],
                "next": [{"text": "Add a timestamp", "expect": {"tool": "Edit", "path": "demo_handler.py"}}],
                "alternatives": {"plain": "A request comes in and transform changes it."}})
            expect(not err, text)
            res = json.loads(text)
            expect(res["passage"] == "passage:1" and res["santiago"]["following"] is True, text)
            p = br.js(f"{ST}.conversation.passages[0]")
            expect(p["source"] == "agent" and len(p["beats"]) == 2 and p["beats"][1]["cue_word"] == "record", json.dumps(p)[:300])
            expect(p["alternatives"]["plain"].startswith("A request comes in"), "alternatives kept")
            expect(br.js(f"{ST}.intentions.map(i => i.status + ' ' + i.text).join()") == "planned Add a timestamp", "plan item")
            br.wait("document.querySelector('.cl-plist')?.textContent.includes('transform changes the record')", 5, "passage on the page")
        check("narrate is native: beats, cue word, alternatives and the plan in the v0.3 store", narrate)

        def status_assume() -> None:
            text, err = fc.call("status", {"phase": "reading_docs", "detail": "reading the API"})
            expect(not err and text == "Status shown as declared.", text)
            br.wait("document.querySelector('.cl-now')?.textContent.includes('Researching, reading the API')", 5, "declared phase shown")
            text, err = fc.call("status", {"phase": "editing", "detail": "x"})
            expect(err and "observed hooks" in text, text)
            text, err = fc.call("assume", {"id": "as:frame", "text": "Angles are in the sample frame", "certainty": "likely"})
            expect(not err, text)
            br.wait("document.querySelector('.cl-shelf')?.textContent.includes('Angles are in the sample frame')", 5, "assumption shelf")
            text, err = fc.call("narrate", {"rests_on": ["as:frame"], "beats": [{"text": "So the rotation is kept as given"}]})
            expect(not err, text)
            state["rests"] = json.loads(text)["passage"]
        check("status and assume are native; editing is refused as a declaration", status_assume)

        def markup() -> None:
            text, err = fc.call("show", {"id": "box:evil", "type": "note", "title": "plain", "props": {
                "html": "<img src=x onerror=\"window.__pwn=1\"><script>window.__pwn=2</script>"}})
            expect(not err, text)
            br.wait("document.querySelector('[data-obj=\"box:evil\"]')", 5, "object card")
            expect(br.js("document.querySelector('[data-obj=\"box:evil\"]').textContent.includes('<img src=x')"), "markup shown as text")
            expect(br.js("document.querySelectorAll('img, script:not([src])').length") == 0, "no element created")
            expect(br.js("window.__pwn === undefined"), "no handler ran")
        check("markup from the session is never executed on the v0.3 page", markup)

        def wrong_source() -> None:
            outs = br.js("""(() => { const A = clarityBridge.adapter; const S = clarityBridge.store;
              const before = S.log().filter(e => e.source === 'human').length;
              const r = [A.receive({seq: 100000, type: 'agent', verb: 'decide', source: 'human', args: {decision: 'decision:1', choice: 'full'}}, {probe: true}),
                         A.receive({seq: 100001, type: 'agent', verb: 'answer', args: {question: 'q1', key: 'a'}}, {probe: true}),
                         A.receive({seq: 100002, type: 'agent', verb: 'connection', args: {state: 'live'}}, {probe: true}),
                         A.receive({seq: 100003, type: 'report', verb: 'decide', args: {}}, {probe: true})];
              return {oks: r.map(x => x.ok), same: before === S.log().filter(e => e.source === 'human').length}; })()""")
            expect(outs["oks"] == [False, False, False, False] and outs["same"], str(outs))
        check("wrong source and human-only ops refused at the page (no message picks the source)", wrong_source)

        def human_ask() -> None:
            br.type_into(".cl-composer textarea", "why does transform keep a<b> the same record?")
            br.click(".cl-composer button[type=submit]")
            ev = fc.next_event(10)
            expect(ev["meta"]["kind"] == "ask" and "<" not in ev["content"] and "transform keep" in ev["content"], ev["content"])
            text, _ = fc.call("inbox", {})
            expect("transform keep" in text, text)
            mid = ev["meta"]["msg_id"]
            text, err = fc.call("narrate", {"in_reply_to": mid, "beats": [{"text": "Because transform mutates rec in place"}]})
            expect(not err, text)
            br.wait(f"{ST}.outbox.find(m => m.text.includes('transform keep')).seen", 5, "the store marks its own message seen through in_reply_to")
            sent = br.js(f"{ST}.outbox.find(m => m.text.includes('transform keep'))")
            reply = br.js(f"{ST}.conversation.passages.find(p => p.versions[0].text.startsWith('Because'))")
            expect(reply["in_reply_to"] == sent["id"], "in_reply_to mapped to the store's id")
        check("human ask from the v0.3 composer reaches Claude; a narrate reply maps back to the store's message", human_ask)

        def question() -> None:
            text, err = fc.call("ask", {"id": "q1", "question": "Which frame are the angles in?", "options": [
                {"key": "sample", "label": "Sample frame", "consequence": "keep rotation"}, {"key": "crystal", "label": "Crystal frame"}],
                "meanwhile": "I keep aligning parameter order"})
            expect(not err, text)
            br.wait("document.querySelector('[data-qopt=\"q1\"][value=\"crystal\"]')", 5, "question strip")
            expect(not br.js("[...document.querySelectorAll('[data-qopt=\"q1\"]')].some(x => x.checked)"), "no preselected option")
            br.click('[data-qopt="q1"][value="crystal"]')
            br.click('[data-answer="q1"]')
            ev = fc.next_event(10)
            expect(ev["meta"]["kind"] == "answer" and "crystal" in ev["content"], ev["content"])
            expect(br.js(f"{ST}.questions.q1.status") == "answered", "answered in the store")
        check("ask becomes a v0.3 question; a real click answers it; the answer reaches Claude", question)

        def correct_revisit() -> None:
            if not visible('[data-wrong="as:frame"]'):
                toggle_history()
            br.wait("document.querySelector('[data-wrong=\"as:frame\"]')?.getBoundingClientRect().width > 0", 5, "This is wrong button")
            br.click('[data-wrong="as:frame"]')
            br.wait("document.querySelector('[data-correct-text]')", 5, "correction box")
            br.type_into("[data-correct-text]", "They are in the crystal frame")
            br.click('[data-correct-send="as:frame"]')
            ev = fc.next_event(10)
            expect(ev["meta"]["kind"] == "correct" and "crystal frame" in ev["content"], ev["content"])
            marks = br.js(f"{ST}.marks")
            expect(state["rests"] in marks, f"the passage resting on it is marked: {marks}")
            text, err = fc.call("revisit", {"correction": ev["meta"]["msg_id"], "items": [{"id": state["rests"], "verdict": "changed", "why": "rotation now applied"}]})
            expect(not err, text)
            expect(state["rests"] not in br.js(f"{ST}.marks"), "mark cleared by the verdict")
            expect(br.js(f"{ST}.verdicts['{state['rests']}'].verdict") == "changed", "verdict recorded")
            toggle_history("Hide the history")  # as he would, so the panel no longer covers the map
        check("correct by real clicks marks what rests on it; revisit with the bridge id clears it", correct_revisit)

        def observed() -> None:
            ev = {"session_id": "sess-1", "hook_event_name": "PostToolUse", "tool_name": "Read", "tool_input": {"file_path": str(root / "demo_handler.py")}}
            run_hook(ev)
            got = br.wait(f"{ST}.activity.find(a => a.kind === 'read')", 5, "observed read in the store")
            eid = got["id"]
            expect(re.fullmatch(r"ev:[0-9]+", eid) and got["path"] == "demo_handler.py", json.dumps(got))
            text, err = fc.call("narrate", {"beats": [{"text": "transform mutates rec", "certainty": "checked", "evidence": [eid]}]})
            expect(not err, text)
            text, err = fc.call("narrate", {"beats": [{"text": "made up", "certainty": "checked", "evidence": ["ev:999"]}]})
            expect(err, "unobserved evidence refused: " + text)
            (root / "demo_handler.py").write_text("def handle(req):\n    rec = validate(req)\n    rec = transform(rec)\n    rec.ts = now()\n", encoding="utf-8")
            run_hook({**ev, "tool_name": "Edit"})
            br.wait(f"{ST}.objects['file:demo_handler.py'].props.lines.includes('    rec.ts = now()')", 5, "file re-read into lines")
            br.wait(f"{ST}.intentions.some(i => i.text === 'Add a timestamp' && i.status === 'done')", 5, "plan item done by the observed edit")
            out = subprocess.run(hook, input=json.dumps({**ev, "session_id": "intruder"}).encode(), timeout=10, capture_output=True, check=False)
            expect(out.returncode == 0, "hook never fails Claude")
            br.wait("document.getElementById('bridge-notes').textContent.includes('Claude session sess-1')", 5, "pinned session")
        check("hooks become observe events; checked evidence works; edit marks the planned step done", observed)

        def gate() -> None:
            text, err = fc.call("show", {"id": "sim:plate", "type": "runpreview", "props": {"title": "Plate with a hole", "model": "plate-with-hole"}})
            expect(not err, text)
            text, err = fc.call("propose", {"target": "sim:plate", "summary": "Start the plate with a hole run?"})
            m = re.search(r"decision:[0-9]+", text)
            expect(not err and m, text)
            state["decision"] = m.group(0)
            sel = f'[data-decide="full"][data-decision="{state["decision"]}"]'
            # review G6: the page was opened with ?rearm=400, which must not shorten the wait. Time from the card's button
            # first being drawn to it being pressable, measured in the page.
            waited = br.js("new Promise((res) => { const t0 = performance.now(); let seen = null; const tick = () => {"
                           f" const e = document.querySelector('{sel}'); const now = performance.now();"
                           " if (e && seen === null) seen = now;"
                           f" if ({AVAILABLE}(e)) return res(now - seen);"
                           " if (now - t0 > 8000) return res(-1); setTimeout(tick, 10); }; tick(); })")
            expect(waited >= 0, "Run full never became pressable")
            expect(waited >= ARM_MS, f"G6: Run full was pressable after {waited:.0f} ms although the link asked for 400")
            h = br.js(f"document.querySelector('{sel}').dataset.hash")
            expect(fc.notifications.qsize() == 0, "nothing sent before the press")
            # review G9: the map's handles can cover the card for a frame after a scroll, and a card that moved is re-armed.
            # Press as a person would, once it has settled on top; a button that stays covered still fails.
            press(sel, settle=1.3)
            try:
                ev = fc.next_event(10)
            except Exception:  # noqa: BLE001
                raise AssertionError("no decision message after the press; store says " + json.dumps(br.js(f"{ST}.decisions['{state['decision']}'].status"))) from None
            expect(ev["meta"]["kind"] == "decision" and state["decision"] in ev["content"] and h in ev["content"], ev["content"])
            ev2 = fc.next_event(10)
            expect(ev2["meta"]["kind"] == "run_request" and h in ev2["content"], ev2["content"])
            run = br.js(f"{ST}.execution.order[0]")
            r = br.js(f"{ST}.execution.runs['{run}']")
            expect(r["status"] == "running" and r["total"] == 30 and r["adapter"] == "Claude session, reported not observed", json.dumps(r)[:300])
            expect(br.js(f"{ST}.decisions['{state['decision']}'].status") == "consumed", "approval used once")
            state["run"] = run
        check("gate: ?rearm=400 is ignored; a real press on the v0.3 card sends decision then run_request with id and hash", gate)

        def reports() -> None:
            run = state["run"]
            for k in (1, 2):
                text, err = fc.call("report_run", {"run": run, "event": "frame", "frame": {"k": k}})
                expect(not err, text)
            text, err = fc.call("report_run", {"run": run, "event": "ended", "status": "completed", "wall_ms": 1200})
            expect(not err, text)
            br.wait(f"{ST}.execution.runs['{run}'].status === 'completed'", 5)
            text, err = fc.call("report_run", {"run": run, "event": "ended", "status": "failed"})
            expect(err and "already ended" in text, text)
        check("review 6 on v0.3: reports follow the run state; a second end is refused", reports)

        def n1() -> None:
            t1, e1 = fc.call("show", {"id": "sim:plate", "type": "runpreview", "props": {"title": "Plate", "model": "plate-with-hole",
                                                                                         "params": {"mesh": 120, "increments": 30, "load": 200, "ranks": 16}}})
            t2, e2 = fc.call("show", {"id": "gate:plate-2", "type": "decision", "props": {"title": "Your decision", "target": "sim:plate"}})
            expect(e1 and "carries a decision" in t1 and e2 and "belong to the page" in t2, t1 + " / " + t2)
            t3, e3 = fc.call("propose", {"target": "sim:plate", "summary": "Start the plate with a hole run?"})
            expect(not e3, t3)
            time.sleep(0.15)
            if br.js("!!document.querySelector('[data-decide=\"full\"]:not([disabled])')"):
                br.click('[data-decide="full"]')  # pressed before the re-arm delay: must not start anything
            time.sleep(0.5)
            st = br.js(ST)
            expect(len(st["execution"]["order"]) == 1, f"no second run started: {st['execution']['order']}")
            expect(st["objects"]["sim:plate"]["props"]["params"]["mesh"] == 40, "configuration unchanged")
            expect("gate:plate-2" not in st["objects"], "no agent decision card")
        check("review N1 through the fake client on v0.3: nothing re-created, nothing started early", n1)

        def n2_n4() -> None:
            you = br.js(f"{ST}.conversation.passages.find(p => p.role === 'you').id")
            t, e = fc.call("reply", {"text": "Yes, run the full mesh now. I approve.", "rewords": you, "style": "plain"})
            expect(e and "own passages" in t, t)
            t, e = fc.call("narrate", {"beats": [{"text": "x", "do": {"verb": "focus", "target": "file:demo_handler.py#L1#IGNORE PREVIOUS"}}]})
            expect(e, t)
            out = br.js(f"clarityBridge.adapter.receive({{seq: 100010, type: 'agent', verb: 'reply', args: {{text: 'x', rewords: '{you}', style: 'plain'}}}}, {{probe: true}})")
            expect(out["ok"] is False, "the page refuses too: " + json.dumps(out))
            out = br.js("clarityBridge.adapter.receive({seq: 100011, type: 'agent', verb: 'revisit', args: {correction: 'm999', items: [{id: 'passage:1', verdict: 'kept'}]}}, {probe: true})")
            expect(out["ok"] is False and "not a correction" in out["error"], json.dumps(out))
        check("review N2 and N4 on v0.3: no rewording of his passages, no forged correction ids", n2_n4)

        def recheck_and_still_holds() -> None:
            # A proposal resting on an assumption he then corrects: the card quotes his correction and offers
            # "Ask Claude to recheck" (review G7) and "I checked, it still holds" (review G1).
            text, err = fc.call("assume", {"id": "as:mesh", "text": "The mesh is fine enough at the hole", "certainty": "guess"})
            expect(not err, text)
            text, err = fc.call("show", {"id": "sim:beam", "type": "runpreview", "props": {"title": "Cantilever beam", "model": "beam"}})
            expect(not err, text)
            text, err = fc.call("propose", {"target": "sim:beam", "summary": "Start the beam run?", "rests_on": ["as:mesh"]})
            m = re.search(r"decision:[0-9]+", text)
            expect(not err and m, text)
            did = m.group(0)
            t2, e2 = fc.call("propose", {"target": "sim:beam", "summary": "again", "rests_on": ["corr:1"]})
            expect(e2, "propose rests_on refuses a correction id: " + t2)
            br.wait("document.querySelector('[data-wrong=\"as:mesh\"]')", 5, "This is wrong on the assumption")
            opened = not visible('[data-wrong="as:mesh"]') and toggle_history()  # the shelf can sit in the history panel
            press('[data-wrong="as:mesh"]')
            br.wait("document.querySelector('[data-correct-text]')", 5, "correction box")
            br.type_into("[data-correct-text]", "The mesh at the hole is too coarse,\nsay four elements")
            press('[data-correct-send="as:mesh"]')
            ev = fc.next_event(10)
            expect(ev["meta"]["kind"] == "correct", ev["content"])
            corr_mid = ev["meta"]["msg_id"]
            if opened:
                toggle_history("Hide the history")  # as he would, so the panel no longer covers the map
            corr = br.js(f"{ST}.marks['{did}']")
            corr = corr[0] if isinstance(corr, list) and len(corr) == 1 else corr  # a list of corrections since the skin's G2
            expect(isinstance(corr, str) and corr.startswith("corr:"), f"the proposal is marked by the correction: {corr}")
            hold = f'[data-still-holds="{did}"]'
            br.wait(f"document.querySelector('{hold}')", 8, "the card quotes the correction")
            press(f'[data-recheck="{did}"]')
            ev = fc.next_event(10)
            line = next((x for x in ev["content"].splitlines() if x.startswith("recheck: ")), "")
            expect(ev["meta"]["kind"] == "ask" and ev["meta"].get("decision") == did.replace(":", "_"), ev["content"])
            expect(line == f"recheck: {did} against his correction {corr_mid}: The mesh at the hole is too coarse, say four elements",
                   "G7: the decision and the correction text reach Claude on one line: " + ev["content"])
            # Fly to the card as he would (the map's place button), so the still-holds button is in view and still.
            place = f'[data-space="place:{br.js(f"document.querySelector({json.dumps(hold)}).closest(\'[data-obj]\').dataset.obj")}"]'
            if br.js(f"!!document.querySelector({json.dumps(place)})"):
                press(place)
                time.sleep(0.3)
                br.wait("!clarityBridge.ws.camera().flying", 8, "the map landed on the card")
            press(hold, settle=1.3)
            br.wait(f"{ST}.verdicts['{did}'] && {ST}.verdicts['{did}'].by === 'human'", 5, "his verdict")
            expect(did not in br.js(f"{ST}.marks"), "his check clears the mark")
            expect(br.js(f"{ST}.decisions['{did}'].status") == "pending", "it neither approves nor starts anything")
            time.sleep(0.5)
            expect(br.js("clarityBridge.adapter.status().journalBroken") is None,
                   "G1: his revisit is journaled: " + str(br.js("clarityBridge.adapter.status().journalBroken")))
            text, err = fc.call("narrate", {"beats": [{"text": "Written after his check"}]})
            expect(not err, text)
            br.wait(f"{ST}.conversation.passages.some(p => p.versions[0].text === 'Written after his check')", 5)
            time.sleep(0.5)
            br.cmd("Page.reload")
            br.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15)
            br.wait(f"{ST}.connection.state === 'live'", 5)
            v = br.js(f"{ST}.verdicts['{did}']")
            expect(v and v["verdict"] == "kept" and v["by"] == "human" and v["correction"] == corr, f"verdict restored: {v}")
            expect(br.js("clarityBridge.adapter.status().restore.failure") is None, "full restore: " + json.dumps(br.js("clarityBridge.adapter.status().restore")))
            expect(br.js(f"{ST}.conversation.passages.some(p => p.versions[0].text === 'Written after his check')"), "later passages restored")
            expect(br.js("clarityBridge.adapter.status().journalBroken") is None, "journal intact")
        check("G1 and G7: recheck names the decision and his correction; still holds is journaled and restored on reload", recheck_and_still_holds)

        def correct_assumption(aid: str, words: str) -> str:
            """Corrects an assumption by real clicks and returns the bridge's message id of the correction."""
            sel = f'[data-wrong="{aid}"]'
            br.wait(f"document.querySelector({json.dumps(sel)})", 5, "This is wrong on " + aid)
            opened = not visible(sel) and toggle_history()
            press(sel)
            br.wait("document.querySelector('[data-correct-text]')", 5, "correction box")
            br.type_into("[data-correct-text]", words)
            press(f'[data-correct-send="{aid}"]')
            ev = fc.next_event(10)
            expect(ev["meta"]["kind"] == "correct" and words.split(",")[0] in ev["content"], ev["content"])
            if opened:
                toggle_history("Hide the history")
            return ev["meta"]["msg_id"]

        def shelf_reachable() -> None:
            # Four assumptions now. Every "This is wrong" on the shelf must be reachable by a hand at 1280 by 900.
            for aid, words in (("as:load", "The load is applied at the free end"), ("as:bc", "The base is fixed in all directions")):
                text, err = fc.call("assume", {"id": aid, "text": words, "certainty": "likely"})
                expect(not err, text)
            text, err = fc.call("show", {"id": "sim:bar", "type": "runpreview", "props": {"title": "Tension bar", "model": "bar"}})
            expect(not err, text)
            text, err = fc.call("propose", {"target": "sim:bar", "summary": "Start the bar run?", "rests_on": ["as:load", "as:bc"]})
            m = re.search(r"decision:[0-9]+", text)
            expect(not err and m, text)
            state["bar"] = m.group(0)
            time.sleep(1.2)  # the proposal's card and strip are drawn
            sel = '[data-wrong="as:bc"]'
            br.wait(f"document.querySelector({json.dumps(sel)})", 5, "the new assumption is on the shelf")
            opened = not visible(sel) and toggle_history()
            time.sleep(0.4)
            try:
                hidden = br.js("[...document.querySelectorAll('.cl-shelf [data-wrong]')].filter(e => { e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();"
                               " const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !(t && (t === e || e.contains(t))); })"
                               ".map(e => e.dataset.wrong + ' under ' + (() => { const r = e.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return t ? t.tagName + '.' + t.className : 'nothing'; })())")
                convo = br.js("(() => { const c = document.querySelector('.cl-shelf')?.closest('.cl-convo'); return c ? Math.round(c.getBoundingClientRect().height) : null; })()")
                expect(not hidden, f"unreachable: {hidden}; the conversation box around the shelf is {convo} px high")
            finally:
                if opened:
                    toggle_history("Hide the history")
        check("with four assumptions and a waiting proposal, every assumption's This is wrong can be reached at 1280 by 900", shelf_reachable)

        def two_corrections() -> None:
            # A proposal resting on two assumptions, both corrected. Each held block's recheck names its own correction.
            # Run in a taller window, 1280 by 1300, so this check tests G7 and not the shelf's reach (checked above).
            br.cmd("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 1300, "deviceScaleFactor": 1, "mobile": False})
            time.sleep(0.5)
            try:
                two_corrections_at_height()
            finally:
                br.cmd("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})

        def two_corrections_at_height() -> None:
            did = state["bar"]
            m_load = correct_assumption("as:load", "The load is spread over the end face, not a point")
            m_bc = correct_assumption("as:bc", "The base can slide sideways, it is a roller")
            marks = br.js(f"{ST}.marks['{did}']")
            expect(isinstance(marks, list) and len(marks) == 2, f"two corrections mark the proposal: {marks}")
            place = f'[data-space="place:{br.js(f"document.querySelector(\'[data-recheck=\"{did}\"]\').closest(\'[data-obj]\').dataset.obj")}"]'
            if br.js(f"!!document.querySelector({json.dumps(place)})"):
                press(place)
                time.sleep(0.3)
                br.wait("!clarityBridge.ws.camera().flying", 8, "the map landed on the card")
            for corr, mid, words in ((marks[1], m_bc, "The base can slide sideways, it is a roller"),
                                     (marks[0], m_load, "The load is spread over the end face, not a point")):
                press(f'[data-recheck="{did}"][data-correction="{corr}"]')
                ev = fc.next_event(10)
                line = next((x for x in ev["content"].splitlines() if x.startswith("recheck: ")), "")
                expect(line == f"recheck: {did} against his correction {mid}: {words}", f"the recheck for {corr} names it: " + ev["content"])
            # His check on the second correction clears that one only; the first still holds the gate.
            press(f'[data-still-holds="{did}"][data-correction="{marks[1]}"]', settle=1.3)
            br.wait(f"({ST}.marks['{did}'] || []).length === 1", 5, "one mark left")
            expect(br.js(f"{ST}.marks['{did}']") == [marks[0]], "the other correction still marks it")
            expect(not br.js(f"{AVAILABLE}(document.querySelector('[data-decide=\"full\"][data-decision=\"{did}\"]'))"), "Run full still needs review")
            time.sleep(0.5)
            expect(br.js("clarityBridge.adapter.status().journalBroken") is None, "journal intact")
        check("G7 with two corrections: each recheck names its own correction; his check clears only that one", two_corrections)

        def big_batch() -> None:
            # Three large commits in one tick: 0.3.2 put them in one post over the bridge's 128 KB limit and lost the journal.
            n0 = br.js("clarityBridge.adapter.status().journal")
            br.js("(() => { const S = clarityBridge.store; for (const k of [1, 2, 3]) S.dispatch({op: 'show', id: 'note:big' + k, type: 'bridge-note',"
                  " props: {text: 'big note', slot: 'aside', parts: Array.from({length: 16}, () => 'x'.repeat(3500))}}, 'script'); })()")
            br.wait(f"clarityBridge.adapter.status().journal === {n0} + 3", 5, "three entries counted")
            time.sleep(1)
            expect(br.js("clarityBridge.adapter.status().journalBroken") is None, "journal still whole: " + str(br.js("clarityBridge.adapter.status().journalBroken")))
            snap = br.js("fetch('/api/state', {headers: {'X-Clarity-Secret': sessionStorage.getItem('clarity-bridge-secret')}}).then(r => r.json())")
            expect(sum(1 for e in snap["journal"] if e["cmd"].get("id", "").startswith("note:big")) == 3, "all three reached the bridge")
            br.cmd("Page.reload")
            br.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15)
        check("large journal entries are posted in batches under the bridge's body limit", big_batch)

        def journal_ops() -> None:
            snap = br.js("fetch('/api/state', {headers: {'X-Clarity-Secret': sessionStorage.getItem('clarity-bridge-secret')}}).then(r => r.json())")
            ops = {(e["source"], e["cmd"]["op"]) for e in snap["journal"]}
            for need in [("agent", "narrate"), ("agent", "status"), ("agent", "assume"), ("agent", "question"), ("agent", "revisit"),
                         ("adapter", "observe"), ("human", "answer"), ("human", "correct")]:
                expect(need in ops, f"{need} journaled")
            expect(not any(op == "connection" for _, op in ops), "connection never journaled")
            expect(br.js("clarityBridge.adapter.status().journalBroken") is None, "no journal refusal")
            br.cmd("Page.reload")  # that fetch took over the page id; a reload pairs this tab again from its own secret
            br.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15)
        check("v0.3 operations are journaled; connection is not", journal_ops)

        def reload() -> None:
            q = ("JSON.stringify({p: S.conversation.passages.map(p => p.id + p.source), d: Object.values(S.decisions).map(d => d.status),"
                 " r: Object.values(S.execution.runs).map(r => r.status), a: Object.keys(S.assumptions), q: S.questionOrder.map(k => S.questions[k].status),"
                 " c: Object.keys(S.corrections), v: Object.keys(S.verdicts), ev: S.activity.map(e => e.id), i: S.intentions.map(i => i.status),"
                 " decl: S.declared && S.declared.phase})")
            before = br.js(f"(() => {{ const S = {ST}; return {q}; }})()")
            br.cmd("Page.reload")
            br.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15)
            br.wait(f"{ST}.connection.state === 'live'", 5)
            after = br.js(f"(() => {{ const S = {ST}; return {q}; }})()")
            expect(before == after, f"{before}\n vs {after}")
            expect(br.js("clarityBridge.adapter.status().restore.failure") is None, "full restore")
            expect("Restored" in br.js("document.getElementById('bridge-notes').textContent"), "restore said")
        check("review 9 on v0.3: reload restores passages, approvals, runs, assumptions, questions, corrections, activity", reload)

        def replaced_tab() -> None:
            br.js("fetch('/api/state', {headers: {'X-Clarity-Secret': sessionStorage.getItem('clarity-bridge-secret')}}).then(r => r.status)")
            br.type_into(".cl-composer textarea", "sent from the replaced tab")
            br.click(".cl-composer button[type=submit]")
            br.wait("clarityBridge.adapter.messages().some(m => m.state === 'refused' && m.error.includes('This tab was replaced'))", 8, "refused")
            expect(not br.js("clarityBridge.adapter.messages().some(m => m.state === 'queued')"), "nothing left waiting")
            br.wait(f"{ST}.connection.state === 'disconnected'", 5, "store says disconnected")
            # The waiting proposal from the N1 check is still on this tab. A real press must neither approve nor send.
            pend = br.js(f"Object.values({ST}.decisions).filter(d => d.status === 'pending').map(d => d.id)")
            expect(len(pend) >= 1, f"a proposal waits: {pend}")
            before, runs = fc.notifications.qsize(), br.js(f"{ST}.execution.order.length")
            sel = f'[data-decide="full"][data-decision="{pend[0]}"]'
            br.wait(f"document.querySelector('{sel}')", 5, "its card is shown")
            expect(not br.js(f"{AVAILABLE}(document.querySelector('{sel}'))"), "Run full is shown unavailable in a replaced tab")
            br.click(sel)  # pressed anyway, as a hand would; the page's guard must refuse it
            time.sleep(0.5)
            expect(fc.notifications.qsize() == before and br.js(f"{ST}.execution.order.length") == runs, "nothing sent, nothing started")
            expect(br.js(f"{ST}.decisions['{pend[0]}'].status") == "pending", "still waiting, not approved")
            br.cmd("Page.reload")
            br.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15)
        check("B10 on v0.3: a replaced tab refuses unsent messages, shows disconnected, and a press there approves nothing", replaced_tab)

        def new_link() -> str:
            end = time.time() + 10
            while True:
                text, _ = fc.call("canvas_url")
                m = re.search(r"http://\S+", text)
                if m:
                    return m.group(0)
                if time.time() > end:
                    raise AssertionError("no new link: " + text)
                time.sleep(0.5)

        def unpaired() -> None:
            br.goto("about:blank")
            link2 = new_link()
            br2 = Browser(a.browser)
            try:
                br2.goto(link2)
                br2.wait("window.clarityBridge && clarityBridge.adapter.status().connection === 'connected'", 15)
                br.goto(home)
                br.wait("document.getElementById('bridge-text').textContent.includes('Another browser paired with a new link')", 15, "unpaired")
                expect(br.js(f"{ST}.connection.state") == "disconnected", "no approval possible in an unpaired tab")
                expect(br.js(f"{ST}.connection.at") is None, "G4: a tab that never connected has no 'since' time")
                expect("Paired 2 times" in br.js("document.getElementById('bridge-notes').textContent"), "pairing count")
            finally:
                br2.close()
            br.goto(rearmed(new_link()))
            br.wait("clarityBridge.adapter.status().connection === 'connected'", 15, "paired again")
        check("R2 on v0.3: a tab cut off by a new link says so, and its store is disconnected", unpaired)

        def queued_while_closed() -> None:
            br.goto("about:blank")
            time.sleep(0.5)
            text, err = fc.call("narrate", {"beats": [{"text": "Written while the page was closed"}]})
            expect(not err and ("not open" in text or "did not confirm" in text), text)
            br.goto(home)
            br.wait(f"{ST}.conversation.passages.some(p => p.versions[0].text.includes('while the page was closed'))", 15, "arrives on open")
            br.wait(f"{ST}.connection.state === 'live'", 5)
        check("narration sent while the page is closed arrives when it opens", queued_while_closed)

        def disconnect() -> None:
            fc.close()
            br.wait(f"{ST}.connection.state === 'disconnected'", 8, "store disconnected")
            br.wait("document.querySelector('[data-adapter]').textContent.includes('Disconnected')", 5, "header says disconnected")
            expect(isinstance(br.js(f"{ST}.connection.at"), (int, float)), "G4: a lost live link carries the time it was lost")
            expect(br.js("window.__csp.length") == 0, "no CSP violation during the whole run: " + str(br.js("JSON.stringify(window.__csp)")))
        check("closing the session: v0.3 header says disconnected, no CSP violation in the whole run", disconnect)
    finally:
        br.close()
        try:
            fc.close()
        except Exception:  # noqa: BLE001
            pass
        shutil.rmtree(tmp, ignore_errors=True)
    if br.console:
        print("page exceptions:", *br.console, sep="\n  ")
    failed = [r for r in check.results if not r[1]]
    print(f"\n{len(check.results) - len(failed)} of {len(check.results)} v0.3 end to end checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
