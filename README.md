# Clarity

Clarity is a live canvas for following a Claude Code session. Instead of a scrolling transcript, the session explains its work by drawing on a board in the browser: what is running, what state each project is in, what changed since you last looked, and what needs you. You can point at anything on the board and ask about it, answer questions one by one, and record decisions. A decision on the page is a record of your intent, never a permission. Anything a run executes still goes through Claude Code's own permission prompts.

![Overview board with sample projects](docs/images/a2-overview-1366x768-mock.png)

## How it fits together

```
Claude Code session  --stdio (MCP)-->  bridge/clarity_bridge.py  --HTTP on 127.0.0.1-->  browser page
        ^                                     |                                               |
        |  tool results and the inbox         |  one-time pairing link (code in #fragment)    |
        +-------------------------------------+<--- your messages, answers and decisions -----+
```

* **The bridge** (`bridge/`) is one Python file using only the standard library. Claude Code starts it as a stdio MCP server. It offers tools such as `narrate`, `show`, `status`, `assume`, `ask`, `propose`, `revisit`, `reply`, `report_run`, `board`, `inbox` and `canvas_url`, validates every call against a closed schema, and forwards it to the page.
* **Loopback only.** The bridge serves the page on 127.0.0.1, on a free port by default, and binds exclusively. Host and Origin are checked on every request.
* **Pairing.** `canvas_url` gives a one-time link whose code sits in the URL fragment, which browsers never send to a server. The page redeems it once and keeps the returned secret in that tab's session storage, sent as a header. No cookie is used. Links expire after five minutes.
* **The page** (`page/`) is a plain HTML and JavaScript library with no dependencies and no build step needed to run it. It is served under a strict content security policy, renders all text as text, and keeps approvals behind a re-arm delay so a control never moves under a resting pointer.
* **Back to Claude.** Your messages wait in the bridge's inbox and ride along on the next tool result, or reach Claude through the optional `UserPromptSubmit` hook. Optional hooks also report what Claude actually did, so a beat can be marked "checked" only with evidence the bridge observed.

![A sample project board](docs/images/a2-project-1366x768-mock.png)

![The needs corner open on a sample decision](docs/images/a2-panel-open-1366x768-mock.png)

## Repository layout

| Path | What it holds |
| --- | --- |
| `bridge/` | The MCP bridge (0.5.0), its hook script, process helpers, the fake Claude client used by the tests, the live entry pages in `web/`, and the tests. `SETUP.md` explains how to connect it to a session and what was tested. |
| `page/` | The A2 board and the v0.3 scene engine: `src/`, `examples/`, `tests/`, `build.py`, and a prebuilt `dist/`. `CONTRACT.md`, `ENGINE.md` and `EXTENDING.md` document the store, the engine and how to add components. |
| `phone_mirror/` | A read-only phone view (`mirror.html`), its data schema with privacy rules (`SCHEMA.md`), and its test and document checker (`mirror_test.py`). |
| `concepts/` | Three scripted design concepts with invented content: A, the living blackboard; B, the paper that moves; C, the work as one spatial map. |
| `docs/design/` | The A2 design spec and an index of the design documents. |
| `docs/images/` | Screenshots of the MOCK sample board. |
| `archive/` | Earlier lines kept for reference: v0.2 (with the original v0.1 prototype), v0.3 and the v0.3 skin. The bridge's test page at `/bridge-test.html` uses the v0.2 library from here. |

## Run it

Requirements: Python 3.11 or newer, and Chrome or Edge. Nothing is installed.

**Look at the board without a session.** Open `page/dist/clarity-a2.html` in the browser. It runs in MOCK mode with sample projects, a "Sample board" watermark and the MOCK tag; nothing is live.

**Connect it to a Claude Code session.** Add the bridge as a project MCP server in `<project root>/.mcp.json`:

```json
{
  "mcpServers": {
    "clarity": {
      "type": "stdio",
      "command": "<python>",
      "args": ["-I", "-B", "<repo>/bridge/clarity_bridge.py", "--port", "0",
               "--root", "<project root>", "--page", "<repo>/page/dist"]
    }
  }
}
```

`<python>` is the full path of the interpreter, `<repo>` this repository, and `<project root>` the folder the session works in (the only folder `show` may read). Reopen the session, approve the `clarity` server, then ask Claude to call `canvas_url` and open the link it gives you. `bridge/SETUP.md` covers the optional hooks, channels in a terminal session, and the limits.

**Rebuild the page** after changing anything in `page/src` or `page/examples`:

```sh
cd page
python -I -B build.py
```

The build is deterministic and writes only `page/dist/`.

## Test it

All tests use the Python standard library only, write to temporary folders (screenshots aside), and drive a real headless Chrome or Edge through the DevTools protocol with their own temporary profile. On a Windows console add `-X utf8`, because `-I` ignores `PYTHONUTF8`.

```sh
# page
cd page
python -I -B build.py
python -I -B -X utf8 tests/run_a2_browser_tests.py --browser "<chrome or edge>"   # A2 unit tests in the page plus Slice 1 browser checks
python -I -B -X utf8 tests/run_browser_tests.py --browser "<chrome or edge>"      # v0.3 engine unit and browser checks

# bridge
cd bridge
python -I -B -X utf8 tests/test_board.py
python -I -B -X utf8 tests/test_bridge.py
python -I -B -X utf8 tests/e2e_a2.py --browser "<chrome or edge>"

# phone mirror
cd phone_mirror
python -I -B -X utf8 mirror_test.py
```

`--browser` may be left out when Chrome or Edge is in its usual Windows location.

## Status

* **A2 Slice 1, "See it"**: built and independently reviewed. Boards, run rings, changed marks, greying, the fixed needs corner with one-by-one answering, bridge 0.5.0 with the `board` tool. Decisions are still approved on the older v0.3 page at `/v03.html`.
* **A2 Slice 2, "Explain on it"**: in progress (chalk lifecycle, the tray, the user's question on the board, Claude's forks).
* **A2 Slice 3, "Decide on it"**: not started (the gate on the board, answers redrawing forks, corrections, run rings from `report_run`).
* The board state is declared by the session, not observed, and the page says so. Hooks are optional and off by default.

## Design

See [`docs/design/`](docs/design/README.md) for the A2 spec and the review rulings it carries, and `page/CONTRACT.md` for the store and gate rules every adapter must respect.

## Licence

Public domain under the Unlicense. Anyone may copy, change, sell or use it for any purpose. See LICENSE.
