"""Drive concept.html in headless Chrome over DevTools (concept C, scripted). Optional checks, then key frame screenshots.

python -I -B shoot.py HELPER CONCEPT_HTML OUTDIR [--frames t1,t2,...] [--prefix name]
"""
import base64, importlib.util, json, shutil, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

helper, html, outdir = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
args = sys.argv[4:]
spec = importlib.util.spec_from_file_location("rbt", helper)
rbt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rbt)

FRAMES = [(30.6, "01_assembly"), (43.6, "02_factor_four_gap"), (59.8, "03_L_versus_Le"),
          (66.6, "04_approval_gate"), (90.2, "05_santiago_asks"), (106, "06_whole_map_trail")]
if "--frames" in args:
    FRAMES = [(float(x), f"probe_{x}") for x in args[args.index("--frames") + 1].split(",")]
W, H = 1440, 900
if "--size" in args:
    W, H = map(int, args[args.index("--size") + 1].split("x"))

exe = rbt.find_browser(None)
profile = Path(tempfile.mkdtemp(prefix="conceptc-"))
proc = subprocess.Popen([exe, "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
                         f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
                         "--disable-background-networking", "--disable-sync", f"--window-size={W},{H}", "about:blank"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
out = []
try:
    port = 0
    for _ in range(200):
        try:
            port = int((profile / "DevToolsActivePort").read_text().split()[0]); break
        except (OSError, ValueError, IndexError):
            time.sleep(0.05)
    targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10))
    p = rbt.Page(next(t for t in targets if t["type"] == "page")["webSocketDebuggerUrl"])
    p.viewport(W, H)
    url = html.resolve().as_uri()
    p.goto(url)
    time.sleep(1.5)
    reqs = [u for u in p.requests() if not u.startswith("data:")]
    out.append(f"requests {reqs}")
    out.append(f"errors after load {p.errors()}")
    out.append(f"autoplay time after 1.5 s {p.js('conceptC.time'):.2f}")
    if "--checks" in args:
        # click on the matrix place with a real mouse event, type a question, press Enter
        p.js("conceptC.seek(40); conceptC.pause(); true"); time.sleep(0.3)
        xy = p.js("(() => { const r = document.querySelector('[data-place=matrix] .pframe').getBoundingClientRect(); return [r.left + r.width*0.45, r.top + r.height*0.5]; })()")
        for t in ("mouseMoved", "mousePressed", "mouseReleased"):
            p.call("Input.dispatchMouseEvent", type=t, x=xy[0], y=xy[1], button="left", clickCount=1)
        time.sleep(0.3)
        out.append(f"ask open {not p.js('document.getElementById(\"ask\").hidden')}  title {p.js('document.querySelector(\"#ask .t\").textContent')!r}")
        p.type("why is it four times too soft")
        p.key("Enter"); time.sleep(1.6)
        out.append(f"notes {p.js('conceptC.notes()')}  follow {p.js('conceptC.follow')}  playing paused at {p.js('conceptC.time'):.2f}")
        p.call("Page.captureScreenshot", format="png")
        data = p.call("Page.captureScreenshot", format="png")["data"]
        (outdir / "probe_user_ask.png").write_bytes(base64.b64decode(data)) if "--probe" in args else None
        # wheel zoom detaches the camera, Follow brings it back
        p.js("conceptC.seek(30); true")
        p.call("Input.dispatchMouseEvent", type="mouseWheel", x=W/2, y=H/2 - 50, deltaX=0, deltaY=-300)
        time.sleep(0.2)
        out.append(f"after wheel follow {p.js('conceptC.follow')}")
        p.js("document.getElementById('follow').click(); true"); time.sleep(1.5)
        out.append(f"after Follow follow {p.js('conceptC.follow')}")
        # approve during the gate jumps to the approval
        p.js("conceptC.seek(63); conceptC.pause(); true"); time.sleep(0.3)
        xy = p.js("(() => { const r = document.querySelector('[data-act=approve] rect').getBoundingClientRect(); return [r.left + r.width/2, r.top + r.height/2]; })()")
        for t in ("mouseMoved", "mousePressed", "mouseReleased"):
            p.call("Input.dispatchMouseEvent", type=t, x=xy[0], y=xy[1], button="left", clickCount=1)
        time.sleep(0.2)
        out.append(f"after Approve time {p.js('conceptC.time'):.2f} (expect about 68.6)")
        # reduced motion, camera cuts
        p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"}])
        time.sleep(0.2)
        p.js("conceptC.seek(18.0); conceptC.pause(); true"); time.sleep(0.2)
        cam = p.js("document.getElementById('cam').getAttribute('transform')")
        out.append(f"reduced at 18.0 cam {cam}  (shot at 17.6 is 520 940 width 980)")
        out.append(f"reduced label {p.js('document.getElementById(\"reduced\").textContent')!r}")
        p.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "no-preference"}])
        out.append(f"errors after checks {p.errors()}")
        out.append(f"scrollWidth {p.js('document.documentElement.scrollWidth')} innerWidth {p.js('innerWidth')}")
    for t, name in FRAMES:
        p.js(f"conceptC.seek({t}); conceptC.pause(); true")
        time.sleep(0.5)
        data = p.call("Page.captureScreenshot", format="png")["data"]
        path = outdir / f"{name}.png"
        path.write_bytes(base64.b64decode(data))
        out.append(f"shot {path}")
    out.append(f"errors at end {p.errors()}")
finally:
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
    shutil.rmtree(profile, ignore_errors=True)
    print("\n".join(out))

