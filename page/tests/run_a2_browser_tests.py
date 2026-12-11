"""Slice 1 ("See it") browser checks for Clarity A2, in headless Chrome or Edge through the DevTools protocol.

Standard library only. Reuses the WebSocket and Page helpers of run_browser_tests.py (loaded by path). The browser runs
with its own temporary profile and is stopped by pid in a finally block. Mutant pages are built into that temporary
profile folder and never into the tree.

Usage:  python -I -B -X utf8 tests/run_a2_browser_tests.py [--browser PATH] [--no-shots]
"""

from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
SRC = ROOT / "src"
SHOTS = ROOT / "shots"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


rb = _load("clarity_v03_runner", ROOT / "tests" / "run_browser_tests.py")
build = _load("clarity_build", ROOT / "build.py")
Page = rb.Page

RESULTS: list[tuple[str, bool, str]] = []
TAG = [""]
TMP: list[Path] = []
MUTANTS = {
    "rearm-advance": ("if (view.open) cardAt = mono(); /*MUT-REARM-ADVANCE*/", "/*MUT-REARM-ADVANCE removed*/"),
    "handler-refusal": ("if (/*MUT-HANDLER-REFUSAL*/ (p && p.off) || !sendable(t))", "if (false)"),
    "innerhtml": ("function setText(el, s) { el.textContent = String(s); }", "function setText(el, s) { el.innerHTML = String(s); }"),
    # review F1: a reply counts as answered whatever the adapter says (the bug the review found)
    "delivery-ignored": ("const st = DELIVERED.includes(d.state) ? 'delivered'", "const st = true ? 'delivered'", "clarity-board.js"),
    # review F1: the buttons send while not connected
    "send-offline": ("const online = () => !isLive || connState() === 'live';", "const online = () => true;"),
}


def record(name: str, fn, *a) -> bool:
    try:
        detail = fn(*a) or ""
        RESULTS.append((f"{name}{TAG[0]}", True, detail))
        return True
    except Exception as e:  # noqa: BLE001 - every failure is reported and the run continues
        RESULTS.append((f"{name}{TAG[0]}", False, f"{type(e).__name__}: {e}"))
        return False


def mutant_page(name: str) -> str:
    """Build the A2 MOCK page with one mutation applied, into the temporary folder. Returns its file URL."""
    find, repl, *rest = MUTANTS[name]
    target = rest[0] if rest else "clarity-a2.js"
    src = (SRC / target).read_text(encoding="utf-8")
    if find not in src:
        raise AssertionError(f"mutation point for {name} not found")
    lib = [build.read(SRC / n) if n != target else src.replace(find, repl) for n in build.LIBRARY]
    html = build.page("Clarity A2 mutant " + name, build.read(SRC / "clarity-a2.css"), '<div id="a2"></div>',
                      ["\n".join(lib), build.read(ROOT / "examples" / "a2-fixture.js"), build.read(ROOT / "examples" / "a2-app.js")])
    out = TMP[0] / f"a2-mutant-{name}.html"
    out.write_text(html, encoding="utf-8")
    return out.as_uri()


def shot(p: Page, name: str) -> str:
    SHOTS.mkdir(parents=True, exist_ok=True)
    data = p.call("Page.captureScreenshot", format="png")["data"]
    path = SHOTS / name
    path.write_bytes(base64.b64decode(data))
    return str(path)


def load(p: Page, url: str, query: str = "") -> None:
    p.goto(url + query)
    p.wait("window.clarityA2 && document.querySelector('.a2-tile')", label="A2 board mounted")


def mouse_at(p: Page, x: float, y: float, kind: str) -> None:
    p.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="left", clickCount=1)


def center(p: Page, sel: str):
    r = p.js(f"(() => {{ const e = document.querySelector({json.dumps(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
    if r is None:
        raise AssertionError(f"no element {sel}")
    return r


def click_at(p: Page, x: float, y: float) -> None:
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
    mouse_at(p, x, y, "mousePressed")
    mouse_at(p, x, y, "mouseReleased")


OUT = "clarityA2.store.getState().outbox.length"
ANSWERS = "clarityA2.store.log().filter(e => e.cmd && e.cmd.op === 'answer' && e.ok !== false).length"
DECIDES = "clarityA2.store.log().filter(e => e.cmd && ['decide','acknowledge'].includes(e.cmd.op)).length"


def bare_questions(p: Page, url: str, n: int = 3, decision: bool = False) -> None:
    """A page with only test questions (and optionally one decision first), panel open on the first question."""
    load(p, url, "?quiet&bare")
    p.js(f"""(() => {{ const s = clarityA2.store;
      for (let i = 1; i <= {n}; i++) s.dispatch({{ op: 'question', id: 'qt' + i, question: 'Sample question ' + i + '?', why: 'Test card ' + i,
        options: [{{ key: 'yes', label: 'Yes for ' + i }}, {{ key: 'no', label: 'No for ' + i }}], meanwhile: 'Keeps working' }}, 'agent');
      if ({'true' if decision else 'false'}) {{
        for (const id of s.getState().order.filter(i => s.getState().objects[i].type === 'board')) s.dispatch({{ op: 'remove', id }}, 'agent');
        s.dispatch({{ op: 'propose', target: 'sample:rerun', action: 'run', summary: 'Run the sample' }}, 'agent'); }}
      return true; }})()""")
    p.js("clarityA2.board.openPanel('question:qt1'); true")
    p.wait("document.querySelector('.a2-card[data-item=\"question:qt1\"]')", label="card 1")


def wait_armed(p: Page) -> None:
    p.wait("(() => { const b = document.querySelector('.a2-opt'); return b && b.getAttribute('aria-disabled') !== 'true'; })()", timeout=4, label="options armed")


# ---------------------------------------------------------------- checks
def c_unit(p: Page, _url: str) -> str:
    out = []
    for page in ("a2-unit-tests.html", "unit-tests.html"):
        p.goto((DIST / page).as_uri())
        p.wait("window.__clarityUnit", timeout=60, label=page)
        r = p.js("window.__clarityUnit")
        bad = [x for x in r["results"] if not x["ok"]]
        if bad:
            raise AssertionError(f"{page}: " + "; ".join(f"{x['name']} :: {x['error']}" for x in bad[:5]))
        out.append(f"{page} {r['passed']} passed")
    return ", ".join(out)


def c_glance(p: Page, url: str) -> str:
    """Check 1 proxy. The four glance answers are on the overview as plain text; a cold reader still has to do the real test."""
    load(p, url, "?fast")
    p.wait("document.querySelector('.a2-c-chg').textContent.length > 0")
    t = p.js("""({ run: document.querySelector('.a2-c-run').textContent, work: document.querySelector('.a2-summary').textContent,
      need: document.querySelector('.a2-c-need').textContent, chg: document.querySelector('.a2-c-chg').textContent,
      top: document.querySelector('.a2-topline').textContent, tab: document.querySelector('.a2-tab').textContent })""")
    assert "running" in t["run"], t
    assert "Working now" in t["work"] and "builder on Sample paper A" in t["work"], t
    assert t["need"].endswith("need you") and t["tab"].startswith(t["need"]), t
    assert "changed" in t["chg"] or t["chg"] == "Nothing changed", t
    return json.dumps(t)


def c_space(p: Page, url: str) -> str:
    """Check 2. Board area with the panel collapsed, and the corner fixed through 20 camera flights."""
    load(p, url, "?quiet")
    vw, vh = p.js("[innerWidth, innerHeight]")
    board = p.js("(() => { const r = document.querySelector('.a2-board').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()")
    tab = p.js("(() => { const r = document.querySelector('.a2-needs').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()")
    ix = max(0, min(board[2], tab[2]) - max(board[0], tab[0])) * max(0, min(board[3], tab[3]) - max(board[1], tab[1]))
    share = ((board[2] - board[0]) * (board[3] - board[1]) - ix) / (vw * vh)
    assert share >= 0.75, f"board share {share:.3f}"
    assert 50 <= tab[3] - tab[1] <= 62, f"collapsed tab height {tab[3] - tab[1]}"
    rb.VIS and p.js(rb.VIS)
    details = []
    for mode in ("collapsed", "open"):
        if mode == "open":
            p.js("clarityA2.board.openPanel(); true")
        ref = p.js("JSON.stringify(document.querySelector('.a2-needs').getBoundingClientRect())")
        controls = ".a2-tab" if mode == "collapsed" else ".a2-needs button"
        flights = 0
        for i in range(20):
            tiles = p.js("[...document.querySelectorAll('.a2-grid .a2-tile')].length")
            sel = f".a2-grid .a2-tile:nth-child({i % tiles + 1})"
            x, y = center(p, sel)
            click_at(p, x, y)
            p.wait("clarityA2.board.view().mode === 'project'", label="dive")
            time.sleep(0.2)  # mid flight
            mid = p.js(f"[...document.querySelectorAll({json.dumps(controls)})].map(b => window.__vis(b)).filter(v => v !== 'ok')")
            assert not mid, f"flight {i} covered {mid}"
            assert p.js("JSON.stringify(document.querySelector('.a2-needs').getBoundingClientRect())") == ref, f"panel moved during dive {i}"
            p.wait("!clarityA2.board.flying()")
            p.js("clarityA2.board.back(); true")
            time.sleep(0.15)
            assert p.js("JSON.stringify(document.querySelector('.a2-needs').getBoundingClientRect())") == ref, f"panel moved during return {i}"
            p.wait("!clarityA2.board.flying() && clarityA2.board.view().mode === 'overview'")
            flights += 2
        after = p.js(f"[...document.querySelectorAll({json.dumps(controls)})].map(b => window.__vis(b)).filter(v => v !== 'ok')")
        assert not after, after
        details.append(f"{mode}: {flights} flights, fixed and uncovered")
    return f"board {share * 100:.1f} percent of {vw}x{vh}; " + "; ".join(details)


def c_empty(p: Page, url: str) -> str:
    """Check 3 and review S1, F4. 'No run reported' (never 'No simulation running'), and the stale wording on an old board."""
    load(p, url, "?quiet")
    t = p.js("[...document.querySelectorAll('.a2-tile')].find(t => t.dataset.board === 'board:sample-package-c').querySelector('.a2-norun').textContent")
    assert t == "No run reported", t
    assert "No simulation running" not in p.js("document.body.textContent")
    p.js("""(() => { const B = Clarity.board; const a = ClarityA2Sample.SAMPLES()[2]; a.project = 'project:sample-old-g'; a.title = 'Sample old G'; a.order = 4;
      a.workers[0].heard_min = 0; clarityA2.store.dispatch({ op: 'show', id: 'board:sample-old-g', type: 'board', props: B.stamp(null, a, 900, Date.now() - 40 * 60000) }, 'agent'); return true; })()""")
    p.wait("[...document.querySelectorAll('.a2-tile')].some(t => t.dataset.board === 'board:sample-old-g')")
    t2 = p.js("[...document.querySelectorAll('.a2-tile')].find(t => t.dataset.board === 'board:sample-old-g').querySelector('.a2-norun').textContent")
    assert t2 == "No run reported, last heard 40 min ago", t2
    # everything ended: the header says so too
    p.js("""(() => { const s = clarityA2.store; for (const id of s.getState().order.filter(i => s.getState().objects[i].type === 'board')) s.dispatch({ op: 'remove', id }, 'agent'); return true; })()""")
    p.wait("document.querySelector('.a2-c-run').textContent === 'No run reported'")
    return f"'{t}' and '{t2}', header 'No run reported' with no boards"


def c_grey(p: Page, url: str) -> str:
    """Check 4. heard_min 40 shows grey with 'Last heard 40 min ago'."""
    load(p, url, "?quiet")
    r = p.js("""(() => { const run = document.querySelector('[data-run="run:sample-tool-d/sweep"]');
      return { grey: run.classList.contains('is-grey'), text: run.textContent, glow: !!run.closest('.a2-tile').querySelector('.a2-worker.is-grey') }; })()""")
    assert r["grey"] and "Last heard 40 min ago" in r["text"] and r["glow"], r
    p.js("clarityA2.board.dive('board:sample-tool-d'); true")
    p.wait("!clarityA2.board.flying()")
    r2 = p.js("document.querySelector('.a2-proj [data-run=\"run:sample-tool-d/sweep\"]').textContent")
    assert "Last heard 40 min ago" in r2, r2
    return "run and worker grey with 'Last heard 40 min ago' on the tile and the project board"


APPROVE = """[...document.querySelectorAll('[data-decide],[data-ack],[data-still-holds],button')].filter(b => b.matches('[data-decide],[data-ack],[data-still-holds]') ||
  /^(Run full|Run smaller trial|Approve|I have read the change|I checked)/.test(b.textContent.trim())).map(b => b.outerHTML.slice(0, 80))"""


def c_approve(p: Page, url: str) -> str:
    """Check 5 and review W1. No approve control outside the panel; in Slice 1 none inside it either (Review is read only)."""
    load(p, url, "?quiet")
    assert p.js(APPROVE) == [], p.js(APPROVE)
    p.js("clarityA2.board.openPanel(); true")
    p.wait("document.querySelector('[data-a2-review]')")
    x, y = center(p, "[data-a2-review]")
    click_at(p, x, y)
    p.wait("document.querySelector('.a2-review')")
    found = p.js(APPROVE)
    assert found == [], found
    txt = p.js("document.querySelector('.a2-needs').textContent")
    assert "Approve it on the older page for now" in txt, txt
    for v in ("tolerance", "1e-3", "cases"):
        assert v in txt, v
    return "no data-decide, data-ack or approve button anywhere, before and after Review; Review shows the configuration read only"


def answer_flow(p: Page, url: str, delay: float, held: float | None = None) -> dict:
    """Answer card 1 with a real click, then press card 2's first option after delay s (held: release after held s)."""
    bare_questions(p, url)
    wait_armed(p)
    x, y = center(p, ".a2-card[data-item='question:qt1'] .a2-opt")
    before = p.js(OUT)
    click_at(p, x, y)
    p.wait("document.querySelector('.a2-card[data-item=\"question:qt2\"]')", timeout=3, label="card 2")
    t0 = time.time()
    x2, y2 = center(p, ".a2-card[data-item='question:qt2'] .a2-opt")
    time.sleep(max(0, delay - (time.time() - t0)))
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=x2, y=y2)
    mouse_at(p, x2, y2, "mousePressed")
    if held:
        time.sleep(held)
    mouse_at(p, x2, y2, "mouseReleased")
    time.sleep(0.1)
    return {"sent": p.js(OUT) - before, "answers": p.js(ANSWERS), "q2": p.js("clarityA2.store.getState().questions.qt2.status")}


def test_a(p: Page, url: str) -> str:
    r1 = answer_flow(p, url, 0.3)
    if not (r1["sent"] == 1 and r1["answers"] == 1 and r1["q2"] == "open"):
        raise AssertionError(f"(a) click at 0.3 s on card 2 counted: {r1}")
    r2 = answer_flow(p, url, 1.2)
    if not (r2["sent"] == 2 and r2["answers"] == 2 and r2["q2"] == "answered"):
        raise AssertionError(f"(a) click at 1.2 s did not send exactly one: {r2}")
    return f"0.3 s {r1}, 1.2 s {r2}"


def test_b(p: Page, url: str) -> str:
    r = answer_flow(p, url, 0.9, held=0.3)
    if not (r["sent"] == 1 and r["answers"] == 1 and r["q2"] == "open"):
        raise AssertionError(f"(b) press at 0.9 s released at 1.2 s counted: {r}")
    return str(r)


def c_one_by_one(p: Page, url: str) -> str:
    out = []
    # exactly one message, no decide
    bare_questions(p, url, n=2, decision=True)
    wait_armed(p)
    before = p.js(OUT)
    x, y = center(p, ".a2-card[data-item='question:qt1'] .a2-opt")
    click_at(p, x, y)
    time.sleep(0.2)
    assert p.js(OUT) - before == 1 and p.js(DECIDES) == 0, (p.js(OUT), p.js(DECIDES))
    assert p.js("clarityA2.store.getState().outbox.slice(-1)[0].kind") == "answer"
    out.append("one answer sent exactly one answer message, no decide or acknowledge in the log")
    # card 2 waits about 1 s
    t0 = time.time()
    p.wait("(() => { const b = document.querySelector('.a2-card[data-item=\"question:qt2\"] .a2-opt'); return b && b.getAttribute('aria-disabled') === 'true' && /in a moment/.test(b.textContent); })()", timeout=0.5, label="card 2 waiting")
    p.wait("(() => { const b = document.querySelector('.a2-card[data-item=\"question:qt2\"] .a2-opt'); return b && b.getAttribute('aria-disabled') !== 'true'; })()", timeout=3)
    waited = time.time() - t0
    assert 0.7 <= waited + 0.2 <= 1.6, waited
    out.append(f"card 2 options aria-disabled 'in a moment' for about {waited + 0.2:.2f} s")
    # never auto-advance into a decision: answer card 2, the decision (first in order) comes next only behind the interstitial
    x, y = center(p, ".a2-card[data-item='question:qt2'] .a2-opt")
    click_at(p, x, y)
    p.wait("document.querySelector('.a2-card[data-kind=\"interstitial\"]')", timeout=2, label="interstitial")
    t = p.js("document.querySelector('.a2-card').textContent")
    assert "Next is a run that needs your approval" in t and not p.js("!!document.querySelector('[data-a2-review]')"), t
    out.append("after the last question the stack stopped at 'Next is a run that needs your approval' with Show")
    # (a) (b) (c)
    out.append("(a) " + test_a(p, url))
    out.append("(b) " + test_b(p, url))
    bare_questions(p, url)
    wait_armed(p)
    p.js("document.querySelector('.a2-card[data-item=\"question:qt1\"] .a2-opt').focus(); true")
    base = {"key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13}
    p.call("Input.dispatchKeyEvent", type="keyDown", text="\r", **base)
    for i in range(16):
        time.sleep(0.1)
        if i == 4:  # whatever happens to focus, put it on card 2's first option while the key is still held
            p.js("(() => { const b = document.querySelector('.a2-card[data-item=\"question:qt2\"] .a2-opt'); if (b) b.focus(); return true; })()")
        p.call("Input.dispatchKeyEvent", type="keyDown", text="\r", autoRepeat=True, **base)
    p.call("Input.dispatchKeyEvent", type="keyUp", **base)
    time.sleep(0.1)
    n = p.js(ANSWERS)
    assert n == 1 and p.js("clarityA2.store.getState().questions.qt2.status") == "open", n
    out.append("(c) Enter held for 1.6 s through the advance answered card 1 only; 16 repeats answered nothing")
    return "; ".join(out)


def c_mutants(p: Page, _url: str) -> str:
    """(d) each re-arm mutant fails (a) or (b)."""
    out = []
    for m in ("rearm-advance", "handler-refusal"):
        u = mutant_page(m)
        caught = []
        for name, fn in (("a", test_a), ("b", test_b)):
            try:
                fn(p, u)
            except AssertionError as e:
                if not str(e).startswith(f"({name})"):  # a timeout or a broken page is not a caught mutant
                    raise
                caught.append(f"{name}: {str(e)[:90]}")
        assert caught, f"mutant {m} survived (a) and (b)"
        out.append(f"{m} caught by " + " | ".join(caught))
    return "; ".join(out)


LITERAL = {"title": "<img src=x onerror=window.__pwn=1>", "step": "&amp;", "need": "<script>window.__pwn=2</script> &lt;b&gt;"}


def text_case(p: Page, url: str) -> dict:
    load(p, url, "?quiet&bare")
    p.js(f"""(() => {{ const L = {json.dumps(LITERAL)}; const a = {{ project: 'project:sample-text', title: L.title, order: 0,
      steps: [{{ id: 'a', label: L.step, state: 'now' }}, {{ id: 'b', label: 'Wait', state: 'waiting_you' }}], needs: [{{ id: 'n', text: L.need, step: 'b' }}] }};
      clarityA2.store.dispatch({{ op: 'show', id: 'board:sample-text', type: 'board', props: Clarity.board.stamp(null, a, 1, Date.now()) }}, 'agent'); return true; }})()""")
    p.wait("[...document.querySelectorAll('.a2-tile')].some(t => t.dataset.board === 'board:sample-text')")
    p.js("clarityA2.board.dive('board:sample-text'); true")
    p.wait("!clarityA2.board.flying() && document.querySelector('.a2-proj .a2-ntext')")
    time.sleep(0.2)
    return p.js("""(() => { const tile = [...document.querySelectorAll('.a2-tile')].find(t => t.dataset.board === 'board:sample-text');
      return { title: tile.querySelector('.a2-ttitle').textContent, step: tile.querySelector('.a2-slabel').textContent,
        need: document.querySelector('.a2-proj .a2-ntext').textContent, ptitle: document.querySelector('.a2-proj .a2-ptitle').textContent,
        els: document.querySelectorAll('.clarity-a2 img, .clarity-a2 script, .clarity-a2 b').length, pwn: window.__pwn || null }; })()""")


def literal_ok(r: dict) -> bool:
    return (r["title"] == LITERAL["title"] and r["ptitle"] == LITERAL["title"] and r["step"] == LITERAL["step"]
            and r["need"] == LITERAL["need"] and r["els"] == 0 and r["pwn"] is None)


def c_text(p: Page, url: str) -> str:
    r = text_case(p, url)
    assert literal_ok(r), r
    m = text_case(p, mutant_page("innerhtml"))
    assert not literal_ok(m), f"innerHTML mutant survived: {m}"
    return f"rendered literally {r}; innerHTML mutant caught ({m['els']} elements made, title read '{m['title'][:30]}')"


def c_mock(p: Page, url: str) -> str:
    """Check 8, MOCK side."""
    load(p, url, "?quiet")
    r = p.js("""({ wm: (() => { const w = document.querySelector('.a2-watermark'); return w ? [w.textContent, getComputedStyle(w).opacity] : null; })(),
      tag: document.querySelector('.a2-tag').textContent, text: document.querySelector('.clarity-a2').textContent })""")
    assert r["wm"] and r["wm"][0] == "Sample board", r["wm"]
    assert r["tag"] == "MOCK" and "LIVE" not in r["text"] and "Claude" not in r["text"], (r["tag"], [w for w in ("LIVE", "Claude") if w in r["text"]])
    p.js("clarityA2.board.dive('board:sample-paper-a'); clarityA2.board.openPanel(); true")
    p.wait("!clarityA2.board.flying()")
    time.sleep(0.2)
    t2 = p.js("document.querySelector('.clarity-a2').textContent")
    assert "Claude" not in t2 and "LIVE" not in t2 and p.js("!!document.querySelector('.a2-proj .a2-watermark, .a2-board .a2-watermark')")
    names = p.js("[...document.querySelectorAll('.a2-ttitle')].map(t => t.textContent)")
    assert all(n.startswith("Sample ") for n in names), names
    return f"watermark '{r['wm'][0]}' at opacity {r['wm'][1]}, tag MOCK, no LIVE and no Claude on overview, project board and open panel; tiles {names}"


def c_look(p: Page, url: str) -> str:
    """review ruling 2 in the browser: marks clear after 3 s in view, a reload keeps them, corrupt storage marks everything."""
    load(p, url, "?quiet")
    p.js("localStorage.removeItem('clarity-a2-look-v1'); true")
    load(p, url, "?quiet")
    focused = p.js("document.hasFocus()")
    if not focused:
        p.call("Emulation.setFocusEmulationEnabled", enabled=True)
    p.wait("/changed/.test(document.querySelector('.a2-c-chg').textContent) && /not yet seen/.test(document.querySelector('.a2-c-chg').textContent)", label="all changed at first")
    t0 = time.time()
    p.wait("document.querySelector('.a2-c-chg').textContent === 'Nothing changed'", timeout=8, label="marks cleared after 3 s in view")
    took = time.time() - t0
    load(p, url, "?quiet")
    time.sleep(0.4)
    after = p.js("document.querySelector('.a2-c-chg').textContent")
    assert after == "Nothing changed", after
    p.js("localStorage.setItem('clarity-a2-look-v1', '{broken'); true")
    load(p, url, "?quiet")
    corrupt = p.js("document.querySelector('.a2-c-chg').textContent")
    assert "not yet seen" in corrupt, corrupt
    tip = p.js("document.querySelector('.a2-seen').title")
    assert "per device and per browser" in tip, tip
    return f"cleared after {took:.1f} s in view; after reload '{after}'; corrupt storage '{corrupt}'; tooltip '{tip}'"


def c_reduced(p: Page, url: str) -> str:
    p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
    try:
        load(p, url, "?quiet")
        p.js("window.__fl = []; clarityA2.board.dive('board:sample-paper-a'); window.__fl.push(clarityA2.board.flying()); true")
        assert p.js("window.__fl[0]") is False and p.js("clarityA2.board.view().mode") == "project"
        anims = p.js("document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.classList && a.effect.target.classList.contains('a2-proj')).length")
        assert anims == 0, anims
    finally:
        p.call("Emulation.setEmulatedMedia", features=[])
    return "the dive is a cut under reduced motion"


def c_errors(p: Page, url: str) -> str:
    load(p, url, "?fast")
    time.sleep(1.5)
    errs = p.errors()
    reqs = [r for r in p.requests() if not r.startswith(("file:", "data:"))]
    assert not errs and not reqs, (errs, reqs)
    return "no console errors, no CSP violations, no network requests"


EXTRA = """(n, minutesAgo) => { const s = clarityA2.store; for (let i = 0; i < n; i++) {
  const a = { project: 'project:sample-extra-' + i, title: 'Sample extra ' + i, order: 10 + i,
    steps: [{ id: 'a', label: 'Plan', state: 'done' }, { id: 'b', label: 'Build', state: 'now' }, { id: 'c', label: 'Ship', state: 'next' }],
    workers: [{ role: 'builder', at: 'b', doing: 'building sample extra ' + i, phase: 'editing', heard_min: 0 }],
    runs: [{ id: 'r', label: 'Extra run ' + i, done: 1 + i, total: 20, state: 'running', where: 'here', heard_min: 0 }] };
  s.dispatch({ op: 'show', id: 'board:sample-extra-' + i, type: 'board', props: Clarity.board.stamp(null, a, 900 + i, Date.now() - (minutesAgo || 0) * 60000) }, 'agent'); } return true; }"""
VISIBLE = """(() => { const b = document.querySelector('.a2-board').getBoundingClientRect(); const tab = document.querySelector('.a2-needs').getBoundingClientRect();
  const ins = (r) => r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 && r.left >= b.left - 0.5 && r.right <= b.right + 0.5;
  const under = (r) => !(r.right <= tab.left || r.left >= tab.right || r.bottom <= tab.top || r.top >= tab.bottom);
  const tiles = [...document.querySelectorAll('.a2-over .a2-grid .a2-tile')].map(t => { const r = t.getBoundingClientRect(); return [t.dataset.board, ins(r) && !under(r)]; });
  const paused = [...document.querySelectorAll('.a2-over .a2-paused .a2-tile')].map(t => { const r = t.getBoundingClientRect(); return [t.dataset.board, ins(r) && !under(r)]; });
  const pager = document.querySelector('.a2-pager:not([hidden])'); const pmore = document.querySelector('.a2-pmore');
  const rings = [...document.querySelectorAll('.a2-over .a2-grid .a2-run')].filter(r => !r.classList.contains('is-grey') && ins(r.getBoundingClientRect()) && !under(r.getBoundingClientRect())).length;
  return { rings, tiles, paused, pager: pager ? pager.textContent : null, pagerVisible: pager ? ins(pager.getBoundingClientRect()) && !under(pager.getBoundingClientRect()) : null,
    pmore: pmore ? pmore.textContent : '', layout: document.querySelector('.a2-grid').dataset.layout, run: document.querySelector('.a2-c-run').textContent }; })()"""


def c_fit(p: Page, url: str) -> str:
    """review F2. With 8, 10 and 14 active projects every one is fully visible, or the page says how many are shown;
    the visible fresh rings match the header count when all fit; same with the panel open."""
    out = []
    for n_active in (8, 10, 14):
        for panel in (False, True):
            load(p, url, "?quiet&bare")
            p.js(f"({EXTRA})({n_active - 4}, 0)")
            if panel:
                p.js("clarityA2.board.openPanel(); true")
            time.sleep(0.4)
            v = p.js(VISIBLE)
            shown = [t for t in v["tiles"] if t[1]]
            assert len(shown) == len(v["tiles"]), f"{n_active} active, panel {panel}: tiles cut off {[t for t in v['tiles'] if not t[1]]}"
            assert all(t[1] for t in v["paused"]), f"paused cut off {v['paused']}"
            assert len(v["paused"]) == 2 or "more paused" in v["pmore"], v
            if len(shown) < n_active:
                assert v["pager"] and v["pagerVisible"] and f"Showing 1 to {len(shown)} of {n_active} projects" in v["pager"], v
                # page through: every project appears on some page
                seen = {t[0] for t in shown}
                for _ in range(5):
                    if len(seen) >= n_active:
                        break
                    x, y = center(p, ".a2-pager button")
                    click_at(p, x, y)
                    time.sleep(0.25)
                    v2 = p.js(VISIBLE)
                    assert all(t[1] for t in v2["tiles"]), v2
                    seen |= {t[0] for t in v2["tiles"]}
                assert len(seen) == n_active, f"paging reached {len(seen)} of {n_active}"
            else:
                assert v["pager"] is None, v
                assert v["run"] == f"{v['rings']} simulations running", f"header {v['run']} with {v['rings']} fresh rings in view"
            out.append(f"{n_active}{' open' if panel else ''} {v['layout']} {len(shown)} shown" + (f" ({v['pager']})" if v["pager"] else f", {v['run']}"))
    return "; ".join(out)


def c_stale(p: Page, url: str) -> str:
    """review F3. Stale runs and workers stay out of the header counts and Working now."""
    load(p, url, "?quiet")
    hdr = "({run: document.querySelector('.a2-c-run').textContent, work: document.querySelector('.a2-c-work').textContent, sum: document.querySelector('.a2-summary').textContent})"
    h1 = p.js(hdr)
    assert h1["run"] == "1 simulation running" and h1["work"] == "3 workers at work" and "checker on Sample tool D" not in h1["sum"] and "1 not heard lately" in h1["sum"], h1
    load(p, url, "?quiet&bare")
    p.js("(() => { const s = clarityA2.store; for (const id of s.getState().order.filter(i => s.getState().objects[i].type === 'board')) s.dispatch({ op: 'remove', id }, 'agent'); return true; })()")
    p.js(f"({EXTRA})(1, 45)")
    time.sleep(0.3)
    h2 = p.js(hdr)
    assert h2["run"] == "No run heard lately" and h2["work"] == "Nobody at work" and "Nobody reported at work" in h2["sum"], h2
    return f"sample fixture {h1['run']}, {h1['work']}; one board 45 min old {h2['run']}, {h2['work']}"


FAKE_LIVE = r"""(() => {
  clarityA2.board.destroy(); const old = document.getElementById('a2'); old.replaceChildren(); old.removeAttribute('class');
  const store = Clarity.createStore({ name: 'f1', connection: 'replaying' });
  store.dispatch({ op: 'connection', state: 'live', at: Date.now() }, 'adapter');
  ClarityA2Sample.start(store, { quiet: true });
  window.__dl = {}; window.__deliver = 0;
  const adapter = { live: true, deliver() { window.__deliver += 1; } };
  const board = Clarity.mountBoard('#a2', { store, adapter, session: () => 'f1-session', rearmMs: 50,
    delivery: (m) => window.__dl[m.id] || { state: 'unknown', error: null } });
  window.clarityA2 = { store, adapter, board }; return true; })()"""


def c_delivery(p: Page, url: str, mutant: str | None = None) -> str:
    """review F1. A reply shows as sent only by the adapter's record; while not live nothing can be sent."""
    load(p, url if mutant is None else mutant, "?quiet")
    p.js(FAKE_LIVE)
    p.wait("document.querySelector('.a2-tile')")
    need = "document.querySelector('.a2-c-need').textContent"
    n0 = p.js(need)
    p.js("clarityA2.board.openPanel('need:board:sample-seminar-b#pick'); true")
    p.wait("document.querySelector('.a2-card[data-kind=\"need\"] textarea')")
    p.js("document.querySelector('.a2-card textarea').value = 'the two sample captures'; true")
    time.sleep(0.2)
    x, y = center(p, "[data-a2-send='need']")
    click_at(p, x, y)
    p.wait("clarityA2.store.getState().outbox.length === 1", label="(f1) reply in the outbox")
    mid = p.js("clarityA2.store.getState().outbox[0].id")
    states = {}
    for st, err in (("queued", None), ("refused", "This tab was replaced. Send it again in the open tab."), ("sent", None)):
        p.js(f"window.__dl[{json.dumps(mid)}] = {{ state: {json.dumps(st)}, error: {json.dumps(err)} }}; clarityA2.board.refresh(); true")
        time.sleep(0.15)
        states[st] = p.js(f"({{ note: (document.querySelector('.a2-sentnote') || {{}}).textContent || '', need: {need} }})")
        p.js("clarityA2.board.dive('board:sample-seminar-b'); true")
        time.sleep(0.6)
        states[st]["meta"] = p.js("[...document.querySelectorAll('.a2-proj .a2-nmeta')].map(e => e.textContent).join(' | ')")
        p.js("clarityA2.board.back(); true")
        p.wait("!clarityA2.board.flying() && clarityA2.board.view().mode === 'overview'")
    assert states["queued"]["need"] == n0 and states["refused"]["need"] == n0, f"(f1) a reply not delivered left the count: {states}"
    assert "Sent" not in states["refused"]["note"] and "Not delivered" in states["refused"]["note"], f"(f1) refused note {states['refused']}"
    assert "did not reach" in states["refused"]["meta"] and "You answered" not in states["refused"]["meta"], f"(f1) refused meta {states['refused']}"
    assert "being sent" in states["queued"]["meta"], f"(f1) queued meta {states['queued']}"
    assert states["sent"]["need"] != n0 and "You answered at" in states["sent"]["meta"], f"(f1) sent {states['sent']}"
    # not live: the buttons say so and a press sends nothing
    p.js("clarityA2.store.dispatch({ op: 'connection', state: 'disconnected', at: Date.now() }, 'adapter'); clarityA2.board.openPanel('question:q1'); true")
    p.wait("document.querySelector('.a2-card[data-kind=\"question\"]')")
    time.sleep(0.3)
    why = p.js("document.querySelector('.a2-opt').textContent")
    before = p.js("clarityA2.store.getState().outbox.length")
    x, y = center(p, ".a2-opt")
    click_at(p, x, y)
    time.sleep(0.2)
    after = p.js("clarityA2.store.getState().outbox.length")
    hdr = p.js("document.querySelector('.a2-c-run').textContent")
    assert after == before and "not connected" in why, f"(f2) sent while not connected: {before} to {after}, '{why}'"
    assert hdr == "Runs unknown, not connected", hdr
    # a question answer that did not reach Claude is listed as such
    p.js("clarityA2.store.dispatch({ op: 'connection', state: 'live', at: Date.now() }, 'adapter'); true")
    time.sleep(0.2)
    p.js("clarityA2.board.openPanel('question:q1'); true")
    time.sleep(0.3)
    x, y = center(p, ".a2-opt")
    click_at(p, x, y)
    p.wait("clarityA2.store.getState().outbox.length === 2", label="(f1) answer in the outbox")
    aid = p.js("clarityA2.store.getState().outbox[1].id")
    p.js(f"window.__dl[{json.dumps(aid)}] = {{ state: 'refused', error: 'This tab was replaced. Send it again in the open tab.' }}; clarityA2.board.refresh(); true")
    time.sleep(0.2)
    und = p.js("clarityA2.board.openPanel('undelivered:' + " + json.dumps(aid) + "); (document.querySelector('.a2-card[data-kind=\"undelivered\"]') || {}).textContent || ''")
    assert "did not reach" in und, f"(f1) refused answer not listed: {und!r}"
    return (f"queued: '{states['queued']['note']}', count kept; refused: '{states['refused']['note'][:60]}', count kept, board '{states['refused']['meta'][:50]}'; "
            f"sent: count {states['sent']['need']}, '{states['sent']['meta'][:40]}'; not live: '{why.strip()}', nothing sent, header '{hdr}'; refused answer listed")


def c_delivery_mutants(p: Page, _url: str) -> str:
    out = []
    for m in ("delivery-ignored", "send-offline"):
        try:
            c_delivery(p, (DIST / "clarity-a2.html").as_uri(), mutant_page(m))
        except AssertionError as e:
            if not str(e).startswith(("(f1)", "(f2)")):
                raise
            out.append(f"{m} caught: {str(e)[:70]}")
            continue
        raise AssertionError(f"mutant {m} survived")
    return "; ".join(out)


def c_redeclare(p: Page, url: str) -> str:
    """review F6 and F7. An answered need leaves the hourglass; re-declared with new words it asks again. waiting_run has its
    own glyph. A paused board cannot wait for him, and a link to an item that no longer needs him opens nothing else."""
    load(p, url, "?quiet&bare")
    hg = "!!document.querySelector('[data-board=\"board:sample-seminar-b\"] [data-step=\"captures\"] .a2-g-waiting_you')"
    assert p.js(hg)
    p.js("clarityA2.store.dispatch({ op: 'ask', text: 'here are two', refs: ['board:sample-seminar-b#pick'], at: Date.now() }, 'human'); true")
    time.sleep(0.3)
    after = (p.js("document.querySelector('.a2-c-need').textContent"), p.js(hg), p.js("!!document.querySelector('[data-board=\"board:sample-seminar-b\"] [data-step=\"captures\"] .a2-g-answered')"))
    assert after == ("Nothing needs you", False, True), after
    p.js("""(() => { const a = ClarityA2Sample.SAMPLES()[1]; a.needs[0].text = 'Sign the sample release form today';
      const prev = clarityA2.store.getState().objects['board:sample-seminar-b'].props;
      clarityA2.store.dispatch({ op: 'show', id: 'board:sample-seminar-b', type: 'board', props: Clarity.board.stamp(prev, a, 950, Date.now() + 5) }, 'agent'); return true; })()""")
    time.sleep(0.3)
    again = (p.js("document.querySelector('.a2-c-need').textContent"), p.js(hg))
    assert again == ("1 need you", True), again
    wr = p.js("(() => { const g = document.querySelector('[data-board=\"board:sample-tool-d\"] .a2-g-waiting_run'); return g ? [g.querySelectorAll('circle').length, !!g.querySelector('.a2-wr-fg')] : null; })()")
    assert wr == [1, True], wr
    refused = p.js("""(() => { const a = { project: 'project:sample-paused-y', title: 'Sample paused Y', order: 5, paused: true,
      steps: [{ id: 'a', label: 'Draft', state: 'done' }, { id: 'b', label: 'Sign', state: 'waiting_you' }], needs: [{ id: 'sign', text: 'Sign it', step: 'b' }] };
      try { clarityA2.store.dispatch({ op: 'show', id: 'board:sample-paused-y', type: 'board', props: Clarity.board.stamp(null, a, 960, Date.now()) }, 'agent'); return 'accepted'; }
      catch (e) { return e.message; } })()""")
    assert "cannot wait for you" in refused, refused
    p.js("clarityA2.board.openPanel('need:board:sample-gone#x'); true")
    time.sleep(0.2)
    note = p.js("(document.querySelector('.a2-sentnote') || {}).textContent || ''")
    assert note == "That item no longer needs you", note
    return f"answered {after}; re-declared {again}; waiting_run glyph is a ring {wr}; paused refusal '{refused[:40]}'; stale link '{note}'"


def c_layout_bits(p: Page, url: str) -> str:
    """His list 3 and 6, review F8. Chips stop before the tab; a long worker text wraps to two lines; an empty send note
    does not move the controls."""
    load(p, url, "?quiet")
    p.js(f"({EXTRA})(3, 0)")
    time.sleep(0.3)
    r = p.js("""(() => { const tab = document.querySelector('.a2-needs').getBoundingClientRect();
      const chips = [...document.querySelectorAll('.a2-summary .a2-chip, .a2-summary .a2-more')].filter(c => c.textContent).map(c => c.getBoundingClientRect());
      return { worst: Math.max(...chips.map(c => c.right)), tab: tab.left, more: document.querySelector('.a2-more').textContent }; })()""")
    assert r["worst"] <= r["tab"], r
    p.js("""(() => { const a = ClarityA2Sample.SAMPLES()[0]; a.workers[0].doing = 'rebuilding the sample table with the corrected numbers';
      clarityA2.store.dispatch({ op: 'show', id: 'board:sample-paper-a', type: 'board', props: Clarity.board.stamp(null, a, 970, Date.now()) }, 'agent');
      clarityA2.board.dive('board:sample-paper-a'); return true; })()""")
    p.wait("!clarityA2.board.flying() && document.querySelector('.a2-proj .a2-wdoing')")
    lines = p.js("[...document.querySelectorAll('.a2-proj .a2-wdoing')].map(t => t.textContent)")
    assert len(lines) == 2 and " ".join(lines) == "rebuilding the sample table with the corrected numbers", lines
    load(p, url, "?quiet")
    p.js("clarityA2.board.openPanel('question:q1'); true")
    time.sleep(1.3)
    ys = "JSON.stringify([...document.querySelectorAll('.a2-needs button, .a2-needs textarea')].map(b => Math.round(b.getBoundingClientRect().y)))"
    before = p.js(ys)
    x, y = center(p, "[data-a2-send='free']")
    click_at(p, x, y)
    time.sleep(0.2)
    after = p.js(ys)
    note = p.js("(document.querySelector('.a2-sentnote') || {}).textContent || ''")
    assert before == after and note == "Write your answer first", (before, after, note)
    return f"chips end at {r['worst']:.0f} px, tab at {r['tab']:.0f} px ('{r['more']}'); worker text {lines}; empty send note '{note}' moved nothing"


def shots_ten(p: Page, url: str) -> list[str]:
    """New screenshots at 10 active projects, overview and open panel."""
    out = []
    for w, h in ((1366, 768), (1280, 800)):
        p.viewport(w, h)
        load(p, url, "?quiet")
        p.js(f"({EXTRA})(6, 0)")
        time.sleep(0.4)
        out.append(shot(p, f"a2-overview-10-projects-{w}x{h}-mock{TAG[0].replace(' ', '-')}.png"))
        p.js("clarityA2.board.openPanel(); true")
        time.sleep(0.3)
        out.append(shot(p, f"a2-panel-open-10-projects-{w}x{h}-mock{TAG[0].replace(' ', '-')}.png"))
    return out


def c_held_space(p: Page, url: str) -> str:
    """review W1, ported from the v0.3 shell. Space held on an armed option answers once; begun during the wait, nothing."""
    space = {"key": " ", "code": "Space", "windowsVirtualKeyCode": 32, "nativeVirtualKeyCode": 32}

    def hold(seconds: float) -> int:
        p.call("Input.dispatchKeyEvent", type="keyDown", text=" ", **space)
        t0, reps = time.time(), 0
        while time.time() - t0 < seconds:
            time.sleep(0.08)
            p.call("Input.dispatchKeyEvent", type="keyDown", text=" ", autoRepeat=True, **space)
            reps += 1
        p.call("Input.dispatchKeyEvent", type="keyUp", **space)
        return reps
    bare_questions(p, url)
    wait_armed(p)
    p.js("document.querySelector('.a2-opt').focus(); true")
    reps = hold(1.0)
    time.sleep(0.3)
    first = p.js(ANSWERS)
    assert first == 1, f"held Space on an armed option answered {first} times"
    p.wait("document.querySelector('.a2-card[data-item=\"question:qt2\"]')", label="card 2")
    p.js("document.querySelector('.a2-opt').focus(); true")
    hold(0.5)  # begins inside the 1 s wait of card 2
    time.sleep(0.3)
    second = p.js(ANSWERS)
    assert second == 1, f"Space begun during the wait answered ({second})"
    return f"held Space with {reps} repeats answered once; begun during the wait, nothing"


def screenshots(p: Page, url: str) -> list[str]:
    out = []
    for w, h in ((1366, 768), (1280, 800)):
        p.viewport(w, h)
        load(p, url, "?fast")
        p.wait("/changed since/.test(document.querySelector('.a2-c-chg').textContent) || document.querySelector('.a2-c-chg').textContent === 'Nothing changed'", timeout=6)
        p.wait("/ changed since /.test(document.querySelector('.a2-c-chg').textContent)", timeout=6, label="the sample update marked")
        time.sleep(0.3)
        out.append(shot(p, f"a2-overview-{w}x{h}-mock{TAG[0].replace(' ', '-')}.png"))
        p.js("clarityA2.board.openPanel(); true")
        time.sleep(0.2)
        out.append(shot(p, f"a2-panel-open-{w}x{h}-mock{TAG[0].replace(' ', '-')}.png"))
        p.js("clarityA2.board.close(); clarityA2.board.dive('board:sample-paper-a'); true")
        p.wait("!clarityA2.board.flying()")
        time.sleep(0.2)
        out.append(shot(p, f"a2-project-{w}x{h}-mock{TAG[0].replace(' ', '-')}.png"))
    return out


CHECKS = [("unit tests, A2 model and the v0.3 library (in browser)", c_unit),
          ("check 1 proxy, the four glance answers are on the overview as text", c_glance),
          ("check 2, board share and the fixed corner through 20 camera flights", c_space),
          ("check 3 and S1, empty state and the stale wording", c_empty),
          ("check 4, greying at heard_min 40", c_grey),
          ("check 5 and W1, no approve control anywhere, Review read only", c_approve),
          ("check 6 and review (a) to (c), one by one", c_one_by_one),
          ("check 6 (d), the two re-arm mutants are caught", c_mutants),
          ("check 7, text as text and the innerHTML mutant", c_text),
          ("check 8, MOCK honesty", c_mock),
          ("review ruling 2, look state in the browser", c_look),
          ("reduced motion, the dive is a cut", c_reduced),
          ("review F2, 8, 10 and 14 projects all visible or paged", c_fit),
          ("review F3, stale runs and workers are not counted", c_stale),
          ("review F1, sent only by the adapter's record, nothing sent while not live", c_delivery),
          ("review F1, the delivery mutants are caught", c_delivery_mutants),
          ("review F6 and F7, re-declared needs, glyphs, paused boards", c_redeclare),
          ("his list 3 and 6, review F8, chips, worker text and the note", c_layout_bits),
          ("review W1 port, held Space counts once and never from the wait", c_held_space),
          ("no console errors, CSP violations or requests", c_errors)]


def run_one(exe: str, take_shots: bool, sizes: list[tuple[int, int]]) -> list[str]:
    profile = Path(tempfile.mkdtemp(prefix="clarity-a2-cdp-"))
    TMP[:] = [profile]
    proc = subprocess.Popen([exe, "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
                             f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
                             "--disable-extensions", "--disable-background-networking", "--disable-sync",
                             "--window-size=1366,768", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shots: list[str] = []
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
        p = Page(next(t for t in targets if t["type"] == "page")["webSocketDebuggerUrl"])
        p.call("Emulation.setFocusEmulationEnabled", enabled=True)
        url = (DIST / "clarity-a2.html").as_uri()
        print(f"Browser: {exe}\nVersion: {version.get('Browser')}")
        for w, h in sizes:
            TAG[0] = f" [{Path(exe).stem} {w}x{h}]"
            for name, fn in CHECKS:
                p.viewport(w, h)
                record(name, fn, p, url)
        if take_shots:
            TAG[0] = f" [{Path(exe).stem}]"
            try:
                shots = screenshots(p, url) + shots_ten(p, url)
            except Exception as e:  # noqa: BLE001
                RESULTS.append((f"screenshots{TAG[0]}", False, f"{type(e).__name__}: {e}"))
    finally:
        rb.stop_browser(proc, profile)
        shutil.rmtree(profile, ignore_errors=True)
    return shots


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--browser", action="append", help="browser path; repeat for Chrome and Edge")
    ap.add_argument("--no-shots", action="store_true")
    ap.add_argument("--size", action="append", help="WxH, default 1366x768 and 1280x800")
    args = ap.parse_args()
    for name in ("clarity-a2.html", "a2-unit-tests.html", "unit-tests.html"):
        if not (DIST / name).exists():
            raise SystemExit(f"{DIST / name} missing. Run: python -I -B build.py")
    sizes = [tuple(int(v) for v in s.split("x")) for s in (args.size or ["1366x768", "1280x800"])]
    browsers = args.browser or [rb.find_browser(None)]
    shots: list[str] = []
    for exe in browsers:
        shots += run_one(exe, not args.no_shots, sizes)
    failed = 0
    for name, ok, detail in RESULTS:
        failed += not ok
        print(f"{'PASS' if ok else 'FAIL'}  {name}\n      {detail}")
    if shots:
        print("Screenshots:\n  " + "\n  ".join(shots))
    print(f"\n{len(RESULTS) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
