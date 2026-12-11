# Clarity bridge 0.5.0 (A2 Slice 1), what changed from 0.4.2

0.5.0 is 0.4.2 with the board tool added.

* `/` serves the A2 board (`web/clarity-a2-live.html`, `web/clarity-a2-live.js`) with the library from `<repo>/page/dist` by default. `/v03.html` serves the v0.3 page under the same policy; in Slice 1 decisions are approved there (review W1). A decision card on the board says "Approve it on the older page for now" and carries a link, "Open the older page", to `/v03.html`. It opens in the same tab; the tab keeps its pairing, and the newer page replaces the board (review F5).
* `/` serves the A2 board only when the page folder's library holds it (`C.mountBoard`). A folder built before A2, such as the archived v0.3 skin, gets the v0.3 page at `/` instead of a broken one (review F5).
* Fix pass after the Slice 1 review: the bridge also stamps `changed_at` (ms) per item, so a need re-declared with new words under the same id asks again (F6); a paused board cannot wait for the user (F7 c); plain session text refuses bidirectional controls (F9). On the page, a reply counts as answered only by the adapter's record that it reached the bridge (`adapter.delivery`, F1), and nothing can be sent while the page is not live.
* New tool `board` (closed schema, review S1 to S11). The bridge stamps `as_of` (ms), `rev` and per item `revs`; Claude cannot send them. It keeps only the latest board per project in its own slot (16 KB each, at most 64 boards), sends it as a `board` wire message that supersedes any older unacknowledged one for that project and does not count against the session queue, and refuses any board in the page journal. `/api/state` returns `boards`, and the page restores them before replaying the journal. `{"project": ..., "remove": true}` deletes one.
* `show` with type board is refused. A reply in the journal that named a need of a board since replaced is replayed without that board ref (counted as `boardRefsDropped`) instead of stopping the restore.
* Tests: `tests/test_board.py` (21), `tests/test_bridge.py` (91, one updated for the new `/`), `tests/e2e_a2.py` (14, real browser), `tests/e2e_v03.py` now opens `/v03.html` (27).

# Connecting Clarity to a Claude Code session

Clarity bridge 0.4.2, 10 Dec 2026. Version 0.2.0 was reviewed, and 0.3.0 fixed findings B1 to B11. A retest of 0.3.0 confirmed those and raised R1 to R6. 0.3.1 addressed R1 to R6, and a second retest cleared it for a supervised trial with one low finding, S1, which 0.3.2 fixed. 0.4.0 serves the Clarity v0.3 page at `/` and journals its new operations (section 11). A final review of 0.4.0 found the page and bridge ready for a supervised trial after a few fixes, and 0.4.1 makes the bridge side of them (section 12). 0.4.2 follows the final skin and fixes one race the tests found (section 13). Live steps that were not tried with a real Claude Code session are marked as untested.

The bridge is one Python file, `clarity_bridge.py`. Claude Code starts it and talks to it over stdio as an MCP server. The bridge serves the Clarity page on 127.0.0.1 and passes messages both ways.

Paths below use placeholders: `<python>` is a Python 3.11 or newer interpreter, `<repo>` is this repository's folder, and `<project root>` is the folder of the project the Claude Code session works in.

## 1. The first target, the VS Code panel

The first target was the Claude Code chat panel in VS Code on Windows, opened on a project folder.

### What the installed extension does, read from its own files

| Question | Answer | Evidence | Status |
| --- | --- | --- | --- |
| How does the panel start Claude? | It runs its bundled `claude.exe` with `--output-format stream-json --input-format stream-json`. This is the SDK style of launch, not an interactive terminal. | `extension.js` builds `["--output-format","stream-json","--verbose","--input-format","stream-json"]` | Read from the installed code |
| Where does it find project MCP servers? | In `.mcp.json` at the workspace root, and in any `.mcp.json` in folders above it. They are read before each session. | `extension.js` text "Claude Code reads the folder's .claude/settings.json and .mcp.json before each session, and any .mcp.json in the folders above it" | Read from the installed code |
| Does a new `.mcp.json` reach the open session? | No. It is read when a session starts. The session has to be reopened. | Same text. The panel can reconnect or switch off servers it already knows (`mcp_reconnect`, `mcp_toggle`) but has no control that adds a new one. | Inference from the code. Untested |
| Is there an approval step? | Yes. Project MCP servers wait for approval on first start. The choice can be kept with `enabledMcpjsonServers` in `~/.claude/settings.json`. | Binary strings "project MCP servers await approval" and "to persist, add them to enabledMcpjsonServers in ~/.claude/settings.json" | Read from the binary. The exact dialog is untested |
| Can this panel receive channel events from our server? | Most likely not. A custom server needs `--dangerously-load-development-channels server:clarity`. The docs say that flag is ignored under SDK style launches. The panel's own way of turning a channel on says "channel_enable requires a marketplace plugin". The extension's internal `channels` option only passes `--channels`, which accepts allowlisted plugins, and no setting exposes it. | Binary strings "server: entries need --dangerously-load-development-channels" and "channel_enable requires a marketplace plugin". `extension.js` pushes `--channels` only from an internal option. | Inference from docs and strings. Untested |
| Can the conversation be resumed afterwards? | Yes, by reopening it. The panel resumes a stored session with `--resume <id>` in a new process, and that process reads `.mcp.json` again. With `claudeCode.continueAfterReload` on, a window reload also continues an interrupted step. | `extension.js` pushes `--resume`, and the setting `claudeCode.continueAfterReload` exists | Inference from the code. Untested |

### So in the panel the bridge works through the inbox, not through channels

The bridge declares the channel capability and sends every message as a channel notification anyway. That costs nothing, and the notification is used if channels ever work. Each message also waits in an inbox, and it reaches Claude in three ways.

1. **Every tool result** carries unread messages from the page. They count as read only after the bridge has written that result to Claude Code. "Read" means exactly that: written to Claude Code's side of the stdio pipe. It does not prove that Claude saw the text. If Claude Code had already given up on the call, for example a client timeout during a long `inbox` wait, the message still counts as read (review R4). `inbox` with `recent` re-reads the user's last messages in that case.
2. **The `inbox` tool** returns unread messages. With `wait_s` up to 50 it waits for a new one. Claude can end a turn of explaining with `inbox` and `wait_s` 50 while the user reads. `recent` re-reads the user's last messages, read or not.
3. **The UserPromptSubmit hook** (optional, section 4) adds unread page messages to whatever the user types in the panel. Typing "go on" in the panel is enough. A message handed over this way is only "offered", because nothing confirms that the panel used it. It keeps riding along on tool results until one carries it or Claude answers it.

Each message starts with a line the bridge writes, `[mN kind]`, for example `[m3 decision]`. Every further line the user wrote is indented with `  | `, so text inside a message cannot imitate a bridge line. Claude is told to recognise a decision or run request only from that header.

What this cannot do, and the page says so. The page cannot start a Claude turn by itself. If Claude is idle and not waiting in `inbox`, a message from the page waits until the user types in the panel or Claude calls a tool. The page shows each message as "Sent. Claude has not read it yet", then "Offered to Claude with your last prompt" when the hook handed it over, then "Claude has read it", then "Seen" once Claude answers it with `in_reply_to`. If the page has been closed so long that 2,000 messages from Claude wait for it, the next tool call says so plainly and nothing is dropped silently.

Claude to the user works fully in the panel, because those are ordinary MCP tool calls.

## 2. Steps

The user does these steps. The bridge itself creates no `.mcp.json` and changes no Claude setting.

**Step 1. Approve adding a project MCP server.** This lets a Python program run whenever a Claude Code session opens in the project folder. The program uses only the standard library, binds only to 127.0.0.1, and installs nothing.

**Step 2. Create `<project root>/.mcp.json` with this content.**

```json
{
  "mcpServers": {
    "clarity": {
      "type": "stdio",
      "command": "<python>",
      "args": [
        "-I", "-B",
        "<repo>/bridge/clarity_bridge.py",
        "--port", "0",
        "--root", "<project root>",
        "--page", "<repo>/page/dist"
      ]
    }
  }
}
```

* Give the full path of the interpreter, so the entry does not depend on whichever `python` comes first on PATH.
* `--port 0` lets every bridge take its own free port, so two sessions open in the same folder never meet (review B1). The link changes every start anyway. The bridge binds exclusively (no address reuse, and `SO_EXCLUSIVEADDRUSE` on Windows). If a fixed port is given and another program holds it, the bridge prints "port N is used by another program, perhaps another Clarity bridge" and exits, and `/mcp` shows the server as failed. 8787 and 8788 are refused, so the official demos keep them.
* No `--run-dir` is needed. The file that tells the hook script where this bridge listens goes to `%LOCALAPPDATA%\clarity\run\bridge-<pid of claude.exe>.json` on Windows, outside every project, and `show` refuses anything under that folder (review B6).
* `--root` is the only folder `show` may read files from. Files go only to the local page, never to the network. Each read is capped at 64 KB, and paths with `..`, absolute paths and links or junctions that leave the folder are refused.
* `--page` names the page folder. Leaving it out picks `<repo>/page/dist`. A page folder whose library has no board (such as the archived v0.3 skin) still works, but then `/` shows the v0.3 page.
* `MCP_PROTOCOL_NEGOTIATION` is not set here. That variable is read by Claude Code, not by the server, so it would do nothing in this entry. The bridge never negotiates revision 2026-07-28. If Claude Code asks for it, the bridge answers 2025-11-25.

**Step 3. Reopen the session.** Close the conversation's tab and reopen it from the Sessions list, or run "Developer: Reload Window". Approve the `clarity` server when asked.

**Step 4. Check it.** In the panel, run `/mcp` and look for `clarity` connected with 12 tools, `board` included. Then ask Claude to call `canvas_url` and open the link in Chrome or Edge, in a window of at least about 1280 by 900. The link opens the A2 board. Its header should say LIVE and "Connected", the runs count should read "No run reported" until Claude declares a board, and the bottom line names what Claude says it is doing. When a decision waits, open the needs corner and press "Open the older page" on its card; the v0.3 page then takes this tab's place and the approval is made there.

The link is a one-time pairing link (review B2). Its code sits after `#pair=`, the part of a URL that browsers never send to a server, so it reaches no log, Referer or link prefetcher. The page reads the code, removes it from the address bar, and redeems it with a request to the bridge. The bridge answers with a secret that this browser tab keeps in its own session storage and sends with every request as a header. No cookie is used (review R1). Other servers on 127.0.0.1, which the same browser may visit, therefore never receive the secret and cannot overwrite it. The session never holds the secret either.

* A reload of the same tab keeps working. A new tab or a new browser needs a new link. Opening a new link in the tab that already shows the canvas also works.
* A link dies when it is used, when a paired page connects, or after 5 minutes (review R2). While a page is open, `canvas_url` makes no new link.
* The page shows how often it was paired in this session, also when it refuses a link. If a tab is cut off because another browser paired with a new link, it says "Another browser paired with a new link. If that was not you, tell Claude and do not trust approvals here." That is a different sentence from "opened in another tab".
* If the page says the link was already used and the user did not open it before, someone else did. The user should then tell Claude, ask for a new link, and not trust approvals shown on a page they did not pair themselves.
* The `canvas_url` result names the bridge's owner process and whether hooks are on, for example "Bridge owner: claude.exe (pid 4242). It should be claude.exe. Hooks: off (...)". In a first trial, check that it says claude.exe (review R6). The page shows the same.

**Step 5. Optional.** Allow the bridge tools without a prompt each time with a narrow rule such as `mcp__clarity__narrate`. This is the user's choice. Approving `propose` does not approve any run. Runs still need a press on the page and Claude Code's own permission prompts for the commands they use.

### What a page approval is, and what it is not

A press on the page is a record of the user's intent. It is not a permission. The bridge checks that each decision message matches a recorded press with the same decision id, choice and configuration hash, and that a run request names exactly the approved decision, variant and hash, and it allows one run per approval (review B4). That makes accidents and mix-ups visible. It does not make forgery impossible. The session could redeem a pairing link before the user does, and any program running as the same operating system user could act as the page. Anything a run executes therefore still goes through Claude Code's own permission prompts and the user's word in the chat panel. Do not allowlist Bash network calls such as `curl` or `python` for a trial, and do not run it in a mode that approves Bash by itself. Canvas text reaches Claude in tool results, and no tool message is the user's consent.

## 3. A terminal session

With the standalone Claude Code CLI, channels can be tried properly.

```
cd <project root>
claude --dangerously-load-development-channels server:clarity
```

The same `.mcp.json` entry is used. A confirmation dialog appears and must be answered in the terminal. Then a page message arrives in Claude's context as `<channel source="clarity" ...>` without waiting for a tool call. An organisation policy may block channels. Untested. Never add `--dangerously-skip-permissions`.

## 4. Optional hooks for observed activity

Leave this section out of a first supervised trial.

Hooks let the canvas show what Claude actually did (reading, editing, running, waiting for permission, done). Only those events count as evidence for a beat marked `checked`. `checked` means "a hook reported it". It is not proof against a misbehaving session, because the session can read the hook token file with its Read tool (only `show` refuses it). Without hooks the bridge still works, but only `show` file reads count as evidence and the "what Claude is doing" lane stays empty apart from declared status.

This edits `<project root>/.claude/settings.local.json`, so it needs the user's approval. Each hook runs one short Python process (`clarity_hook.py`). It posts a trimmed event to the bridge with a separate hook token and always exits 0 within about 2 seconds, so a closed canvas never stalls Claude. The cost is one Python start per hook event, about 0.2 s on the development machine (five runs with no bridge running took 192 to 212 ms; reading the process table with creation times took about 32 ms once with 572 processes). With PreToolUse and PostToolUse that is about 0.4 s per tool call. That was not measured inside Claude Code. The hooks fire in every Claude Code session opened in that folder, including subagents. Remove them when the trial ends.

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "timeout": 5, "command": "\"<python>\" -I -B \"<repo>/bridge/clarity_hook.py\"" }] }],
    "PostToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "timeout": 5, "command": "SAME AS ABOVE" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "SAME AS ABOVE" }] }],
    "PermissionRequest": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "SAME AS ABOVE" }] }],
    "Notification": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "SAME AS ABOVE" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "timeout": 5, "command": "SAME AS ABOVE" }] }]
  }
}
```

Replace `SAME AS ABOVE` with the full command string from the first entry. If that file already has hooks, merge these in rather than replacing them. Hook settings are read at session start, so this also needs the reopen from step 3. Untested.

How a hook finds its own session's bridge (review B1). Each bridge records its owner, the nearest ancestor process that is not Python, a shell or uv, which is the `claude.exe` that started it. An editor host such as `code.exe` is never accepted as owner, because every session in that window would share it. Hooks are then off, and the page and `canvas_url` say why (review R6). The walk up the process tree checks each parent's creation time and stops at a parent created after its child, which would be an unrelated process that reused a dead parent's id (review R3). It writes `%LOCALAPPDATA%\clarity\run\bridge-<owner pid>.json` with its port and hook token (never the page secret) and removes it when it stops. At start it deletes files left by bridges that were killed, and if another live bridge already serves the same owner, hooks stay off for the new one. Both show on the page, not only on stderr (review R5). `clarity_hook.py` walks its own chain of parent processes with the Windows process table (ctypes, standard library) and posts only to the bridge whose owner is one of its ancestors. It never falls back to another bridge. The bridge checks the same from its side, with the pid the hook sends, and refuses a hook from any process outside its Claude session. It then pins the first session id it sees, never "unknown", and the page shows that id. A hook with no session id or with input over 1 MB posts nothing (review B9). Two sessions open in the same folder at once therefore keep their hooks apart. This was tested with two bridges and two owners in one test process, not with two real Claude Code sessions. On a system without a readable process table no hook is delivered.

## 5. Approvals the user gives

| What | Why | Needed for |
| --- | --- | --- |
| Create `<project root>/.mcp.json` with the entry in step 2 | Runs the bridge in every Claude Code session opened in that folder | Everything |
| Approve the `clarity` server in Claude Code on first start | Claude Code's own approval of project servers | Everything |
| Reopen the conversation | `.mcp.json` is read at session start | Everything |
| Optional. Merge the hooks in section 4 into `<project root>/.claude/settings.local.json` | Runs `clarity_hook.py` on each tool call, prompt and stop | Observed activity, checked evidence, messages riding along with panel prompts |
| Optional. Use the standalone Claude Code CLI | Channels need an interactive terminal session | Messages that reach Claude without a tool call or a panel prompt |

Nothing else is installed or downloaded. No login, API key or Claude setting is touched by the bridge.

## 6. What was tested, and how

All tests use `python -I -B`, write only to temp folders, and use no Claude CLI. `fake_claude.py` is a stand in for Claude Code. It is not Claude. It starts the bridge as a child process exactly as `.mcp.json` would and speaks MCP over stdio.

```
cd <repo>/bridge
python -I -B -X utf8 tests/test_board.py
python -I -B -X utf8 tests/test_bridge.py
python -I -B -X utf8 tests/e2e_a2.py
python -I -B -X utf8 tests/e2e_browser.py
python -I -B -X utf8 tests/e2e_browser.py --browser "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
python -I -B -X utf8 tests/e2e_v03.py
```

`-X utf8` is there because `-I` ignores `PYTHONUTF8`, and the v0.3 page prints characters that the Windows console code page cannot encode.

`test_bridge.py` has 91 unit and boundary tests, 90 pass and 1 is skipped. The skipped part is a symlink, which needs privilege on Windows. The junction case in the same test does run and is refused. Twenty are regression tests for the first review (class `ReviewFixTests`, plus two in `StdioTests`), eleven for its retest (class `RetestFixTests`, plus two in `StdioTests`), two for the second retest (`SecondRetestFixTests`, S1 and the refusal fix), thirteen for 0.4.0 (`V03PageTests`, plus one in `StdioTests`), seven for 0.4.1 (`Bridge041Tests`, section 12), and two for 0.4.2 (`Bridge042Tests`, section 13). `e2e_browser.py` drives the v0.2.1 test page at `/bridge-test.html` and passes 23 of 23 checks. `e2e_v03.py` drives the live v0.3 page at `/` and passes 26 of its 27 checks, including a real press on the v0.3 decision card that sends the decision and the run request, a press in a replaced tab that approves nothing, a reload that restores every v0.3 slice, and a whole run without a single content security policy violation. Both pass in headless Chrome 159.0.8154.59 and in headless Edge 158.0.4370.61. The 0.4.0 runs used the skin build of 10 Dec 13:33 (`clarity-library.js` sha256 73a907d0...408f), the 0.4.1 runs the build named in section 12, and the 0.4.2 runs the frozen trial page named in section 13. The skin was rebuilt several times during this work, and `e2e_v03.py` follows its visible controls, so a later skin may need the test's selectors updated. The decision press, the answer and the correction stay real clicks. The harness sets the viewport to 1280 by 900 through DevTools, because headless Edge ignores `--window-size` (review B11). It drives a real browser page through the DevTools protocol with real mouse and text input, and the fake client checks what comes back. The checks cover the following.

* The page link refuses requests without the tab's secret header (a cookie, even with the right secret, is refused), with a wrong Host (including rebinding style hosts), with a wrong, missing or `null` Origin, without a JSON content type, with a body over the size limit, or with malformed JSON, huge integers or deep nesting. A replaced tab is refused, and its unsent messages say "This tab was replaced. Send it again in the open tab" instead of waiting forever (review B10). It binds 127.0.0.1 only, exclusively, and a second bridge on the same port fails loudly (review B1).
* The pairing link works once, the link Claude received cannot be used as a page credential, and no log line carries the code (review B2). A real second server on another 127.0.0.1 port, visited by the same browser tab, received no credential, and its attempt to plant a cookie and a stored value left the canvas paired (review R1). A tab cut off by another browser's new link shows the unpaired sentence and the pairing count (review R2).
* A hostile page on another local port cannot post, pair, read state, post a hook, or replace the real page.
* No message can pick the source. Session tools are always dispatched as `agent`, and run reports and file versions as `adapter`. A crafted message naming `human` or `decide` is refused at the bridge and at the page.
* Markup in session text is refused by the schemas, and markup inside free props is shown as text. No element is created and no handler runs. Session text that is one line by nature refuses line breaks, and the user's line breaks are indented, so nothing can imitate a bridge line (review B5).
* Decision records follow a real press. The decision message must match a committed human `decide` with the same id, choice and hash, and each decide vouches for one message only. A run request must name the approved decision, variant and hash, and one approval starts one run (review B4). A real mouse press on the page produces the decision and run request messages with the decision id and configuration hash. These are records of intent, not permissions (see section 2).
* Messages are read only once delivered. A hook only offers them, a failed write to Claude Code leaves them unread, and a full queue is reported, never silent (review B3). Queues, logs and the journal are bounded (review B8).
* review 6. Run reports for unknown runs, a second end, or a frame after the end are refused, both by the bridge's ledger and by the page.
* review 9. A reload restores passages, decisions, runs and message states. A message sent while the page is closed arrives when it opens. A new bridge on the same address makes the page say that the old state was not kept. With `--port 0` a new bridge has a new address, so its page simply starts fresh, and the old tab says "Disconnected since HH:MM".
* review 10. The header tag and sentence come from `adapter.live` and the connection state. Closing the session shows "Disconnected since HH:MM".
* review N1 through the fake client. Re-showing a decision target, showing an agent decision card, and changing parameters through a transform are all refused, and no second run starts. No `remove` tool exists.
* review N2, N3, N4. Rewording is allowed only on Claude's own passages, never in `own` style. No passage id is accepted from Claude. A reference has at most one `#`, and a message has at most 8 references.
* design D-02, D-03, D-04, D-07 and D-08 on the bridge side, D-09, D-15, H-02, H-04, H-08 and S-01. Also MCP negotiation that avoids 2026-07-28 and declares `claude/channel`, unknown tools and methods, parse errors, oversized lines, batches, and the inbox with waiting.

## 7. What still needs a real Claude Code session

* Whether the panel loads the `clarity` server from `.mcp.json`, how its approval looks, and whether the reopened conversation keeps its history with the new server.
* Whether the panel silently drops the channel notifications, as expected, and whether a terminal session with the development flag shows them as `<channel>` tags.
* Whether Claude, given these tool descriptions, uses `narrate` beats and the inbox well. The design's open question on this applies, and it needs a trial of real tasks.
* Whether the hook payload fields match what `clarity_hook.py` reads (`tool_input.file_path`, `tool_input.command`, `tool_response.stdout` and an exit code field). They follow the hooks documentation. If the exit code field has another name, results show "exit code None" until it is fixed.
* MCP tool timeouts in Claude Code for `inbox` waits of 50 s.
* Whether the owner found from the process tree is really the panel's `claude.exe`, and whether hook processes descend from it. On the development machine a process started from a Claude Code session resolves to `claude.exe` through three `bash.exe` levels, which is what the design expects, but the panel's own MCP and hook launch chains were not observed.
* Whether a browser opened from a link in the VS Code panel keeps the `#pair=` part of the link. Chrome and Edge did when navigated directly. If it is lost, the page says the tab is not paired.

## 8. Where the bridge departs from the dialogue design

The design's five decisions are adopted. These points differ or add to them, with reasons.

1. **Gate messages are added to the design's list of message kinds.** B8 allows ask, reword, correct, answer, adjusted, interrupt and note "and nothing else". The bridge also sends decision, run_request and cancel. Without them Claude cannot learn that the user approved, because no run adapter exists that the bridge itself executes. The run is done by Claude, through its own tools and permission prompts, and reported with `report_run`.
2. **Run reports are not evidence.** design A6 lists run reports among evidence. In this bridge a run is reported by Claude, not observed, so `report_run` ids cannot be cited for `checked`. The page labels runs "reported by the session, not observed by Clarity". Only hook events and file reads count.
3. **Three tools beyond the design's eight.** `report_run`, `inbox` and `canvas_url`. The inbox is required in the VS Code panel, where channels most likely do not work. That makes its B1 "reaches Claude at its next turn boundary" true only when Claude calls a tool, waits in `inbox`, or the user types in the panel.
4. **Angle brackets in his text.** B8 says his text is passed as written, and S-01 says no `<` in content. Both cannot hold. The bridge replaces `<` and `>` with the full width forms `＜` and `＞`, so his words stay readable and nothing can close or open a tag.
5. **The bridge reading files.** Adopted as designed, with its limits. It adds one more thing the bridge must protect, so H-08 is tested, including Windows junctions.
6. **One narrate tool versus eight verbs.** Adopted. Per beat scene snapshots are left to the renderer (v0.3), not the bridge, so they cost the bridge nothing.

## 9. For the v0.3 builder

The plug in is built in 0.4.0 and described in section 11, with what the skin's build must output. One request remains for the skin, and it does not block the page.

* Accept `/` in object ids, as in the design (`file:src/request_handler.py`). Until then Claude must use ids without `/`.

## 10. Limits that remain after review

* Page approvals can still be forged by the session (by redeeming a link first, which the user sees as "already used" or as a higher pairing count) or by any program of the same operating system user. They are records of intent, see section 2.
* The tab secret lives in that tab's session storage, which scripts of the canvas page itself can read. The page loads only its own files under a strict content security policy, so this matters only if those files were changed. Any program of the same Windows user can still act as the page, as said above.
* Process creation times come from the Windows process table at the moment of each check. A process whose creation time cannot be read stops the walk, so hooks fail closed rather than reach another session.
* The journal is bounded at 8 MB and is still resent whole on each reload. A compact page snapshot, as the reviewer suggested, is not built. Past the bound the page says that a reload will not restore later steps.
* Evidence ids older than the last 2,000 observations expire, and a beat citing one is refused as never observed.
* The owner search skips `python.exe`, `uv.exe` and shells. If Claude Code ever started the bridge through another kind of launcher, hooks would go nowhere (never to another session), and `--owner-pid` would be needed.
* 0.4.0 on the v0.3 page. The journal replay runs with the store's state set to live for the length of one synchronous loop, before the workspace is mounted. A run's total comes from the approved `increments`, or 100000 when the configuration has none, so the progress of such a run reads as a fraction of 100000.

## 11. The Clarity v0.3 page on the bridge (0.4.0)

0.4.0 serves the v0.3 page at `/`. The v0.2.1 test page stays at `/bridge-test.html` for the bridge's own checks. Nothing in the v0.3 page or the concepts was edited.

### Where the page comes from

* `--page DIR` names the v0.3 page folder. Without it the bridge uses `<repo>/page/dist` when that folder exists, otherwise the archived v0.3 skin's or v0.3's `dist`. At start it prints the folder on stderr, and says so when the library is missing.
* The bridge serves only two files from that folder, `clarity-library.js` and `clarity-library.css`, as `/static/clarity-library.js` and `/static/clarity-library.css`. The page's own `clarity.html` is not used, because its inline scripts are the MOCK demo.
* The entry page is the bridge's own `web/clarity-live.html`. It is a fixed file, so nothing is generated and no script writes into the skin folder. It loads the library, then `/static/clarity-bridge-adapter.js`, then the start script `/static/clarity-live.js`, all as external files.
* If the folder lacks the library, `/` answers 503 with the folder name and the hint to use `--page`. The MCP tools keep working.

### What the skin's build must output for this to work

* `dist/clarity-library.js`, one external file holding core, components, scenes, skin, engine and shell, which defines `Clarity.createStore`, `Clarity.define`, `Clarity.registry`, `Clarity.util`, `Clarity.createHub` and `Clarity.mountWorkspace`. Today's build does. The MOCK adapter inside it is harmless, because the live page never calls it.
* `dist/clarity-library.css`, with every style the workspace needs. No style may depend on an inline `<style>` element.
* No `eval`, no `new Function`, no inline event handler attributes, and no `<style>` element created at run time, because the page runs under `script-src 'self'` and `style-src-elem 'self'`.
* Object ids without `/`. The v0.3 store refuses ids such as `file:src/request_handler.py`, which the bridge itself would accept. Claude is told the reason when it happens, but the skin could accept `/` in ids as the design has it.

### Content security policy of the live page

`default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'none'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`

Since 0.4.1 this is the strict policy of the test page, with inline style attributes named as refused. 0.4.0 allowed them because an earlier skin wrote positions as `style="..."` in its markup. The current skin writes none, and the reviewer counted no violation with `'none'`. The e2e run listens for violations during the whole run and finds none.

### What the start script does

1. It reads `pair` from the fragment, removes the fragment, and reloads on a later `hashchange` that carries `pair`.
2. It creates the store with `connection: 'replaying'`, so nothing can be approved before the bridge has restored the session.
3. It attaches the adapter, which restores the journal and then keeps the store's connection state in step with the link (connected is live, starting is replaying, everything else is disconnected).
4. It mounts the workspace with `rearmMs` 1000. Nothing in the address changes it. 0.4.0 accepted `?rearm=` down to 400 ms, and since 0.4.1 the page reads no query word at all (review G6). The v0.2.1 test page also keeps 1000 ms.
5. It shows a strip above the workspace with the adapter's banner sentence and notes (pairing count, owner, hooks, restore, unpaired warning).
6. When a proposal names a target with no decision card, it shows one as the page's own script. The session can propose but never show a card (review N1).

### What the adapter does on a v0.3 store

The adapter notices a v0.3 store by its `connection` slice. The v0.2.1 test page keeps the old behaviour.

* **Tools table, narrate first.** `narrate`, `status`, `assume`, `ask` and `revisit` become the store's own `narrate`, `status`, `assume`, `question` and `revisit` commands, always with the source `agent`. `show` of a file becomes the native `code` component. `reply` becomes `say`, or `reword` of Claude's own passage. References are checked, decision cards and their targets are never re-created, and no passage id is taken from the session. The declared phase `reading_docs` is shown as "Researching", because the store accepts lower case letters only.
* **Observed events.** Each hook event becomes the adapter op `observe` under the bridge's own `ev:N` id, so a beat marked `checked` with that id passes the store's own evidence check. The bridge now adds the project relative path of a hook event, so an observed edit matches a planned step's `expect.path`. Observations that were compacted while no page was open are taken from the snapshot after a reload.
* **Messages.** Each outbox message goes out as its kind (ask, interrupt, correct, answer or note) with the store's own message id (`page_msg`). The bridge keeps that id, and a correction id, beside its own `mN` and returns them after a reload, so an `in_reply_to` or a `revisit` from Claude maps back to the store. Claude never sees these ids.
* **Runs.** `runStarted` needs a whole number total in v0.3. The adapter uses the approved configuration's `increments` when it has one, otherwise 100000. The adapter name is "Claude session, reported not observed", within the store's 40 characters. Since 0.4.1 the adapter says `runs: 'reported'`, so a skin with the G4 change from review shows REPORTED runs, not MOCK and never real. Runs are reported by the session, not observed.
* **Connection time.** The `connection` op carries `at`. While live it is the time the link came up. After a live link is lost it is the moment of the loss, kept until the link is live again. A tab that was never live in this page load sends `at: null`, so the skin can say "Not connected" instead of "Disconnected since" (review G4).
* **Restore.** v0.3 refuses an approval while the state is replaying. A journaled decide records a press that was already made and reported, so the synchronous replay runs with the state set to live and returns to replaying before anything is mounted or can be pressed. The `connection` op is never journaled, by the adapter or by the bridge.

### What the bridge journals for v0.3

* Agent: `narrate`, `status`, `assume`, `question` and `revisit`. Adapter: `narrate` and `observe`. Human: `answer`, `correct`, `prefs` and, since 0.4.1, `revisit`. The page's own script may not record any of decide, acknowledge, answer, correct, prefs or revisit.
* Each of these commands is checked against a closed schema with the same size and one line limits as the tool that produces it, for example 140 characters per beat, 80 for a status detail and no line breaks or angle brackets in session text. The user's own correction and answer text may have line breaks.
* `connection` is refused from every source with "connection is not journaled, because a replay must never restore an old live state".
* An `answer` message is accepted after a recorded human `answer` with the same question and key (v0.3) or the old `patch` (v0.2.1), once.
* The `status` tool now travels as an agent message, so the page journals the declaration like any other session command.

### Two fixes found while testing 0.4.0

* A request body over the 128 KB limit was refused before it was read, so Windows could reset the connection and the client saw "connection aborted" instead of 413. It happened in 1 of 12 runs of the unit tests here, in a test that already existed in 0.3.2. The bridge now reads and drops a refused body up to 1 MB before it answers.
* The adapter posted up to 100 journal entries at once. Three large entries committed together came to more than 128 KB, the bridge refused the post, and the page stopped saving its journal. The adapter now also keeps each post under about 96 KB.

## 12. Bridge 0.4.1, after the final review

0.4.1 changes only the bridge side of the final review. The skin side (G2, G3, G5 and the labels of G4) belongs to the skin's builder.

* **G1, his "I checked, it still holds".** The skin records it as a human `revisit` with one correction, one decision, the configuration hash, the verdict `kept` and an optional reason of at most 160 characters. 0.4.0 refused it, so the journal stopped there and a reload lost his check and everything after it. The bridge now journals this form from the user only, with its own closed schema. Claude's `revisit` keeps its own form with items. The page's own script may not record either.
* **G6, no timing from the address.** The live page and the v0.2.1 test page fix the re-arm delay at 1000 ms. A link with `?rearm=400` still waits the full delay. The e2e run opens every link with `?rearm=400` and measures more than 900 ms from the button being drawn to it being pressable.
* **G7, "Ask Claude to recheck".** The ask from that button carries the decision id, and the adapter adds the correction that marked the decision. The skin marks a decision with a list of corrections. The adapter names the one the button was for when the store kept it, else the only one, and names none rather than guess. The bridge checks that a recorded human ask had that decision, then adds one bridge line to Claude's message, for example `recheck: decision:13 against his correction m6: The mesh at the hole is too coarse, say four elements`. The quote comes from the bridge's own record of his correction message, on one line, with angle brackets replaced like all his text. Claude sees the bridge's message id `m6`, not the store's correction id.
* **G7, what `propose` can rest on.** `rests_on` in `propose` names assumptions declared with `assume` (`as:name`), never correction ids. A correction id is refused by the schema. A correction marks what rests on the assumption it corrects, so a proposal that should follow a correction rests on that assumption. The tool description now says so.
* **Content security policy.** The `style-src-attr 'unsafe-inline'` exception is removed (section 11).
* **G4 support.** The adapter says `runs: 'reported'` and sends the connection time as described in section 11.
* **G9, the test.** `e2e_v03.py` presses as a person would. It brings the control into view, lets the page settle, checks that the control is on top and shown available, and only then presses where it is, without scrolling again. A control that stays covered still fails. Before "I checked, it still holds" it flies the map to the card with the map's own place button, as a person would.
* **Wording.** The strip note after a refused journal post now reads "A reload will not restore this tab from this point on (step N: reason)".

Tests. `test_bridge.py` has 89 tests, 88 pass and 1 is skipped as before. The class `Bridge041Tests` adds seven, and the CSP test in `V03PageTests` now refuses any `unsafe-inline`. With the 0.4.0 files these eight fail. One of them, the `propose` test, fails on 0.4.0 only because the description did not yet say that correction ids are refused, since the schema refused them already. `e2e_v03.py` has 25 checks and `e2e_browser.py` 23. Both pass in headless Chrome and Edge, twice each for `e2e_v03.py`, with the skin build of 10 Dec 15:57 (`clarity-library.js` sha256 fd6fca49...4696). A later skin build needs a rerun. With the 0.4.0 bridge the same `e2e_v03.py` passes 17 of 25 here.

Seen while testing, for the skin's builder. With some skin builds, a card that was not flown to kept "I checked, it still holds", Adjust and Cancel at "in a moment" for more than 8 seconds while it did not move on screen. Flying to the card with the map's place button made it pressable each time. This was seen on the page served by the bridge and not tried on the skin's own page.

## 13. Bridge 0.4.2, the final skin

For the 0.4.2 trial the reviewed skin build was frozen in a separate page folder (`clarity-library.js` sha256 3dc57d8c84c41a0965a1ebd4d08f64467345d2031fbf942447443d857db93e12, css f8f8c319...ac4c), because the skin folder kept changing for a phone view. That frozen copy is not part of this repository; `archive/clarity_v0_3_skin` holds the later skin source.

* **G7, two corrections.** The skin's recheck ask now names its correction. The adapter uses that correction whenever the store knows it, so each of two held blocks asks about its own correction. The bridge line then names that correction's message and text.
* **A race found by the tests.** Claude can answer before the page has read the bridge's reply that named `mN`. A `revisit` of `m3` was then refused with "m3 is not a correction made on this page", once in several runs. The bridge now forwards, with a `revisit` or an `in_reply_to`, the page's own ids for that message from its record of what the page posted (`page_ids`). The adapter uses them only when its store holds those ids. Claude never sees them.
* **Tests read availability as the page's guard does.** A button is waiting when it is `disabled` or `aria-disabled`, in `e2e_v03.py` and `e2e_browser.py`. The header check now wants the `reported-runs` tag and no `mock-runs` tag. In a replaced tab Run full must be shown unavailable, and it is still pressed, so the guard is what refuses it.
* **New checks.** One check corrects two assumptions under one proposal, presses each block's recheck and finds the right correction in each bridge line, then presses one block's "I checked, it still holds" and finds the other correction still holding the gate. It runs in a window of 1280 by 1300, for the reason in the next point. The other check is the one that fails.

One check fails, and it is a finding, not a test fault. With four assumptions and a proposal waiting, the open history panel at 1280 by 900 squeezes the conversation box that holds the assumption shelf to 0 px. The shelf's "This is wrong" buttons are then drawn but cannot be clicked, because the panel is hit instead. The check finds this in every run, in Chrome and Edge. With the bridge's strip hidden, as a probe, the buttons could be reached, so the strip's 70 px is part of it. A one-line strip did not fix it, so the strip was left as it was. The lasting fix belongs to the skin, which should keep the shelf reachable however many assumptions there are. Until then a taller window helps, and SETUP's step 4 window of 1280 by 900 is the edge.
