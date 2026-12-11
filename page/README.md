# Clarity A2, the blackboard first (Slice 1, "See it")

Built on 11 Dec 2026 from the design in [`docs/design/a2-board-spec.md`](../docs/design/a2-board-spec.md), with the binding rulings of the A2 design review. Slice 1 has since been reviewed; see the top level README for the current status.

State is the board. `dist/clarity-a2.html` opens on an overview with one tile per project (pipeline of stations, workers at their station, run rings, changed marks, greying), a fixed needs corner at the top right, and one bottom line saying what the session says it is doing. A tile dives the camera into its project board. MOCK mode shows only sample projects, a "Sample board" watermark and the MOCK tag; the agent is called the sample agent, never Claude.

* `src/clarity-board.js` the board model: the page side check of review S1 to S11, the stamp (`as_of`, `rev`, per item `revs`), the `board` store component whose parts are its need ids, the needs list and the page-local look store (review ruling 2).
* `src/clarity-a2.js`, `src/clarity-a2.css` the A2 shell. All visible text is set with textContent or SVG text nodes. `REARM_QUESTIONS` is the one line that turns the question re-arm off.
* `examples/a2-fixture.js`, `examples/a2-app.js` the MOCK sample fixture and demo page (`?fast`, `?quiet`, `?bare`).
* `tests/a2-unit-tests.js` model tests in the browser; `tests/run_a2_browser_tests.py` Slice 1 browser checks, mutants built into a temporary folder; `shots/` screenshots.
* Slice 1 limit (review W1): Review shows a decision read only, with "Approve on the current page for now". Over bridge 0.5.0 that page is `/v03.html`.
* The v0.3 library is carried unchanged (its sources hash to the skin's 56e48036), so `dist/clarity.html` and `dist/unit-tests.html` still build and the v0.3 page still runs on this library.

```sh
python -I -B build.py
python -I -B -X utf8 tests/run_a2_browser_tests.py --browser CHROME --browser EDGE
```

# Clarity v0.3, scene engine, MOCK only

An offline HTML library that explains work as it happens. v0.3 replaces the v0.2.1 view with a scene engine: each workspace has one animated scene driven by narration. Claude (here a prepared MOCK script) narrates in short beats; each beat may carry one scene verb (focus, unfold, transform, compare, annotate, flow, assemble). The scene keeps object identity and morphs instead of redrawing, and the word being read lights up together with the thing it names. The v0.2.1 store, commands, decision gate and binding are kept, with the fixes from the reviews' v0.2.1 rechecks.

This milestone runs only against a **local MOCK adapter**. It is not a Claude session and it runs no real computation. The plate's colours come from Kirsch's analytic formula for a hole in a plate under tension, not from a finite element run. The material point update is a one dimensional illustration with made up constants. Every scripted passage, reply, run and card says MOCK.

**This copy (`clarity_v0_3_skin`) applies concepts C and A.** The workspace is one map: places appear as the narration visits them, put down automatically and never moved, and a camera flies between them along a trail of numbered stops. Each place is explained like a board, the current line written word by word with its cue word lit beside the thing it names. Light paper is the default, Dark board is the reader's option. Below 900 px a single current place is shown with a list of places. Below 600 px (or a short landscape phone) the phone view shows, the design's variant R: one place fitted to the stage, the active line in a band, a thumb bar with Play, Ask and Places, gestures on the stage, and decisions read only with "Approve on your computer" (ENGINE.md section 8b). ENGINE.md section 8a describes it. This copy also carries the engine fixes from the v0.3 safety review (H1, H2, M1 to M3, L1 to L4, and tests for its surviving mutants) and from the design's v0.3 recheck (F1 to F5). The visual pass (design S1, S3 to S6, S8) keeps pictures at every zoom, adds titled figure places, a one line header with a View menu, a full width active line, a numbered stop bar, his question written at the place, and a panel saying what the MOCK agent is doing. It also carries bridge 0.4 (no `style` attributes from renderers, `/` allowed in object ids), the skin review K1 (decision buttons wait after the card moves and refuse presses during a flight), K2, L5 to L8 and its survivor checks, design gate (a) "I checked, it still holds" and gate (b) the narrow acknowledgement skip, both as the reviewer ruled, and Hold letting the person's own camera moves through.

## Open it

Open `dist/clarity.html` in Chrome or Edge. One self-contained file, no network access, a Content Security Policy that allows only the page's own inline scripts by hash.

* **Pure code, MOCK.** One request through `request_handler.py`: the record moves from validate to transform to save, Step into transform() shows its three lines with the matching code line and equation term, Show example shows the missing id error, and the proposed edit (a timestamp) can be previewed and compared at save.
* **Simulation, MOCK.** A plate with a hole assembles, its supports and loads come in, the camera eases to the most stressed point, and Step into shows an illustrative material point update (trial stress, yield check, return, updated state). Nothing runs until you approve the exact configuration in the decision. A MOCK run then fills increment by increment ("computing increment N of T, showing N minus 1"); you can inspect an earlier increment or scroll back while it continues.

Controls: Play, beat back and forward, Go back (returns the exact earlier scene), Slower, the scrubber and Live in the explanation column; Quiet (no motion, no automatic advance) and Hold (the scene waits) in the header. Everything with a hollow circle is local; an arrow means it is sent to Claude. Keys with focus in a workspace: `/` message, `j` `k` beat, `[` `]` read back or forward, `l` live, `p` play, `q` quiet, `h` hold, `Esc` clear the selection. They can be switched off under Keys.

## Build and test

```sh
python -I -B build.py                                   # writes dist/ only
python -I -B tests/run_browser_tests.py                 # headless Chrome, stdlib only, writes tests/artifacts/*.png
python -I -B tests/run_browser_tests.py --browser "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

`python -I` ignores `PYTHONUTF8`, so on a Windows console add `-X utf8` (`python -I -B -X utf8 tests/run_browser_tests.py`) or the report fails to print its arrows. The narrow (600 to 899 px) checks run at 640x740, since 375 px is now the phone view. The phone checks are the design's P1 to P16 and P19 to P24, with touch emulated through the DevTools protocol. The shelf check hit-tests every "This is wrong" button with 4 and 8 assumptions, a waiting proposal and a simulated 122 px top strip at 1280x900 and 1366x768. The skin copy adds browser checks for the review's v0.3 findings and for the map (placement, Follow, semantic zoom, readability at 1366x768 and 1280x800, design F1 to F3, reduced motion). In v0.3 the suite had 38 browser checks plus 63 unit tests run in the page. They cover the scene engine (animation on a passage change with the matching highlight, identity kept, one motion at a time, Quiet, Hold, reduced motion, Go back), the design's dialogue tests (D, S and H, renderer parts), the design's R1 to R9 at the viewports it named, and the review's N1 to N8 with its mutants M07 and M17. Screenshots at 1920x1080, 1366x768 and 640x740, and phone screenshots of every state at 375x740 and 390x844 (`tests/artifacts/phone-*.png`), and key frames of both examples go to `tests/artifacts/`. `tests/artifacts/last-run-chrome.txt` and `last-run-edge.txt` hold the last runs.

## Files

| Path | Role |
| --- | --- |
| `src/clarity-core.js` | Store, command contract, registry, passages and beats, dialogue slices, decisions and the gate |
| `src/clarity-mock.js` | The labelled MOCK adapter (scripted replies, a scripted event timeline, synthetic timed runs, gate enforced) |
| `src/clarity-engine.js` | Timing, scene fold, trail, camera maths, keyed morphs with the Web Animations API, the motion queue |
| `src/clarity-components.js` | `code`, `flow`, `history` (shown as Proposed edit), `runpreview`, `decision`, plate geometry |
| `src/clarity-scenes.js` | `codescene` and `platescene` |
| `src/clarity-phone.js`, `src/clarity-phone.css` | The phone view (design variant R) |
| `src/clarity-shell.js` | Layout, lyrics, NOW lane, timeline, composer, strips, arming, keeping things in view |
| `src/clarity-engine.css` | Layout and motion rules only |
| `src/theme-default.css`, `src/clarity-skin.js` | The theme layer: every look decision |
| `examples/` | The two example workspaces and the demo page |
| `tests/` | Unit tests (in browser), the DevTools protocol runner, artifacts |

See ENGINE.md for the engine API and skin hooks, CONTRACT.md for the store interface, EXTENDING.md to add a component or scene.

## Review status and deferred findings

The review's v0.2.1 retest (review notes kept outside this repository) accepted the MOCK milestone but not a live bridge. In v0.3:

* Fixed with regression tests: N1 (re-arm keyed by proposal, acknowledgement from the prior decision in any status), N2, N3, N4, N5, N6, N7 (prepared passages say "MOCK, prepared"), N8, N9 (an agent headline reads "The agent asks: ..."), N10 (page announcements are queued, not replaced; still unverified with a screen reader), and the surviving mutants M07 and M17.
* **review 6, run report state checks: fixed** in the store (a run id starts once, `runEnded` only from running or cancelling, a measurement only for completed runs), with a unit test.
* **review 10, header from adapter.live and kind, advance timer source: fixed.** The header sentence and every MOCK tag come from the mounted adapter's `live` flag and kind and the store's `connection` slice, never from message fields; automatic advance is dispatched with source `script`, not `human`.
* **review 9, a reload forgets everything: deferred to the bridge.** The page keeps no state across a reload and the MOCK adapter does not replay. The renderer side is ready: a `connection` state of `replaying` or `disconnected` shows "State unknown until the bridge reports" on the decision and run cards, disables Run full and Run smaller trial, and the store refuses approval in that state. The replay of passages, decisions and runs after a reload must come from the bridge, which owns the session log. This must be done before any live use.

The design's v0.2.1 recheck R1 to R9 is folded into this view, each with a viewport test. Disagreements with the dialogue design are listed in the build notes, not silently implemented differently.

## Embed

```html
<link rel="stylesheet" href="dist/clarity-library.css">
<div id="ws"></div>
<script src="dist/clarity-library.js"></script>
<script>
  const store = Clarity.createStore({ name: 'mine' });
  const adapter = Clarity.createMockAdapter(store, { fallback: (m) => [{ op: 'say', in_reply_to: m.id, text: 'MOCK reply' }] });
  store.dispatch({ op: 'show', id: 'code:f', type: 'code', props: { path: 'f.py', lines: ['x = 1'] } }, 'script');
  store.dispatch({ op: 'narrate', id: 'passage:1', beats: [{ text: 'One line sets x.', cue_word: 'x', do: { verb: 'focus', target: 'code:f#L1' } }] }, 'script');
  Clarity.mountWorkspace('#ws', { store, adapter, title: 'My workspace' });
</script>
```
