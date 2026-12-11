# Clarity v0.2.1, library milestone

A small offline HTML library for explaining work as it happens: a stable composer, a karaoke style conversation you can scroll back through and reword, a canvas of components with stable IDs, and decisions that hold a costly action until you answer.

This milestone runs only against a **local MOCK adapter**. It is not connected to Claude and it runs no real computation. Every scripted reply and every synthetic run is labelled MOCK on screen.

## Open it

Open `dist/clarity.html` in Chrome or Edge (the browsers tested here). It is one self-contained file with no network access. Its Content Security Policy blocks all requests and allows only the page's own three inline scripts, by hash. Two tabs:

* **Pure code.** A prepared trace of one request through `request_handler.py`, a data flow you can rearrange, and a change history with the v2 diff. Select `transform()` and ask "why did you change this?".
* **Run preview.** A synthetic plate with a hole. Change the parameters, press Propose this configuration, read the exact configurations and estimates in the decision, then choose Run full, Run smaller trial, Adjust or Cancel. While a run goes you can scroll back in the conversation or inspect an earlier increment without stopping it.

A strip above the message box shows any decision waiting in either tab, with a Review link. If the agent changes a proposal, the decision says what changed and asks you to confirm you have read it before Run full turns on.

Keys (outside text fields): `/` message, `[` and `]` read back or forward, `c` return to current, `p` play or pause the explanation, `Esc` clear the selection. Arrow keys move a focused flow node. On the tabs, arrow keys, Home and End move between them. The same list is under Keys beside the message box.

## Build and test

```sh
python -I -B build.py                       # writes dist/ only
python -I -B tests/run_browser_tests.py     # headless Chrome or Edge, stdlib only
python -I -B tests/run_browser_tests.py --against checkpoints/v0.2.0/dist   # the same suite on v0.2.0
```

`dist/unit-tests.html` can also be opened by hand to see the 39 unit tests run in the page.

## Files

| Path | Role |
| --- | --- |
| `src/clarity-core.js` | Store, command contract, component registry, versioned passages, decisions and the gate |
| `src/clarity-mock.js` | The labelled MOCK adapter (scripted replies, synthetic timed runs, gate enforced) |
| `src/clarity-components.js` | `code`, `flow`, `history`, `runpreview`, `decision` |
| `src/clarity-shell.js` | Composer, conversation, canvas, keyboard, DOM morphing |
| `src/clarity.css` | Styles, all scoped under `.clarity-root` |
| `examples/` | The two example workspaces and the demo page |
| `tests/` | Unit tests (in browser) and the DevTools protocol runner, plus screenshots in `tests/artifacts/` |
| `legacy_v0_1/` | The original v0.1.0 prototype, unchanged |
| `checkpoints/v0.2.0/` | The v0.2.0 dist output as reviewed, kept for comparison |

See `CONTRACT.md` for the interface, `EXTENDING.md` to add a component, `AUDIT.md` for the review of v0.1, and `REPORT.md` for what was verified.

## Embed

```html
<link rel="stylesheet" href="dist/clarity-library.css">
<div id="ws"></div>
<script src="dist/clarity-library.js"></script>
<script>
  const store = Clarity.createStore({ name: 'mine' });
  const adapter = Clarity.createMockAdapter(store, { fallback: () => [{ op: 'say', text: 'MOCK reply' }] });
  store.dispatch({ op: 'show', id: 'code:f', type: 'code', props: { path: 'f.py', lines: ['x = 1'] } }, 'script');
  Clarity.mountWorkspace('#ws', { store, adapter, title: 'My workspace' });
</script>
```
