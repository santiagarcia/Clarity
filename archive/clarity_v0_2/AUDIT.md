# Audit of the Clarity v0.1.0 starter

Auditor: the builder. Date: 10 Dec 2026. Source: the read-only snapshot of the original handoff package (not included in this repository), read in full (CLAUDE_HANDOFF_PROMPT.md, CONVERSATION.md through User 19, START_HERE.md, MANIFEST.json, the prototype README, build.py, all of `src/`, one standalone template, and both concept images). A byte-identical copy of the prototype is kept in `legacy_v0_1/` (SHA-256 of every file matched).

Every statement below is marked as **observed** (read in the source or run here), **inferred**, or **unverified**.

## The experience, as I understand it

Santiago wants to keep his understanding in step with an agent that works faster than he can read. The answer is not a longer transcript. It is a calm, Beamer and Manim style canvas that changes with the work, a prompt that never moves, and a conversation he can follow like song lyrics, scroll back through without losing his place, and ask to reword. Objects on the canvas have identities, so pointing at one and asking "why did you change this?" sends a short question plus a reference instead of a description of the screen. Costly actions stop and wait for him, showing the exact configuration and honest estimates, and the thing that runs the work refuses to start without his answer. It must serve ordinary conversation, pure code, mathematics and simulations, and grow by adding components rather than screens.

## What exists in v0.1.0 (observed)

| Area | What is there |
| --- | --- |
| Rendering | `src/clarity.js`, 119 lines, one `mount()` returning `show, patch, seek, play, pause, reset, command, getState, destroy`. Each change rebuilds the whole scene with `innerHTML`. |
| Templates | Six fixed screens: walkthrough (exactly 5 code lines of `(input + 2) * 3`), compare (one mutation example), conversation, equation (`y = 3x + 2` only), pipeline (exactly 4 nodes), field (8 frames of an analytic function on an 18 by 8 grid). |
| Commands | An allowlisted switch over `show, patch, seek, play, pause, reset`. No `eval`. Data is HTML escaped. |
| Conversation | Active passage, a `follow` flag that detaches on wheel, touch, pointer and keys, a "Return to playback" button, and a toggle between `text` and a supplied `plain` alternative. |
| Events | `clarity:change` CustomEvent and an `onChange` callback. |
| Delivery | Gallery `index.html`, six standalone templates, a JSON command box, HTML export, a Python build script. |
| Look | Light paper palette, Georgia headings, teal and gold accents, reduced motion CSS. Already close to the wanted direction. |

## What is missing against the requirements

| Requirement (handoff and conversation) | v0.1 state |
| --- | --- |
| Stable object IDs that a prompt can reference | Missing. Only pipeline nodes have ids. Selection never reaches a prompt. |
| Components that declare data, parameters, actions, events and decisions | Missing. Each template hard codes its controls and validation. |
| One state shared by human controls and agent commands | Partly. Inputs call `patch`, but there is no record of who changed what and no parameter schema. |
| Execution state separate from explanation playback and from the reader's position | Missing. There is no execution state. Playback and reading share one `step` plus a `follow` flag. |
| Versioned history, rewording that keeps the original | Missing. Rewording flips a boolean between two supplied strings. Nothing records which artifact version a passage describes. |
| Stable prompt or composer | Missing. |
| Decision gate before a costly action, bound to configuration, enforced by the executor | Missing entirely. |
| Multiple activities at once | Missing. One scene per mount and one timer. |
| Rendering from data events without a model call | Possible only through `patch`, which re-renders the whole scene. |
| Embeddable CSS | Not yet. Global `body`, `button` and `*` rules. |
| Real Claude connection, real solver or debugger | Missing, and correctly declared missing by the handoff. |

## Defects found in v0.1 (observed)

1. **The build does not run on this PC.** `build.py` reads sources with `read_text()` and no encoding. On this machine Python 3.12 defaults to cp1252, so it stops with `UnicodeDecodeError: 'charmap' codec can't decode byte 0x90` on `gallery-body.html`. Reproduced on a scratch copy. Two other files would decode silently into the wrong characters.
2. **The build writes outside its own folder.** It writes `Clarity_HTML_Library.html` and `Clarity_HTML_Library.zip` into `ROOT.parent`. Run from a copy, that overwrites whatever sits next to it.
3. **Whole scene re-render.** Every change replaces the scene's DOM. Focus is restored only for `data-input` fields, so keyboard users lose their place after most interactions. Pointer drags work only because capture is set on the mount root, which is the one element that survives a re-render.
4. **144 tab stops in the field template.** Every cell is `tabindex="0"`, so a keyboard user must press Tab up to 144 times to pass the grid.
5. **Rigid validation.** Walkthrough requires exactly five lines and pipeline exactly four nodes, so neither can be reused for another example without code changes.
6. **The reworded text replaces what is shown** with no record of which wording the reader saw, and no versions beyond two supplied strings.

## Mistaken or unsafe assumptions in the handoff

1. **"Previous browser checks passed."** The conversation itself says the browser installation was incomplete and visual testing was blocked, then reports that all checks passed. No test files, logs or screenshots are in the package. I treat the claim as unverified and retested everything I changed.
2. **The suggested verbs (show, focus, compare, unfold, explain, follow, patch, seek, replay) read like an existing vocabulary.** Only `show, patch, seek, play, pause, reset` existed. v0.2 implements its own list and documents only what runs. `compare`, `unfold` and `explain` are not implemented.
3. **Templates as whole screens.** The conversation (User 18) moved toward components with contracts that the human and the agent both manipulate. Six fixed screens cannot be composed into one workspace, so v0.2 changes the unit from template to component.
4. **The Claude Code details are research notes, not facts.** The fakechat install command, the `--channels` flag, port 8787, the Bun requirement, two way channels with a reply tool, and what the VS Code extension URI can do all come from a ChatGPT conversation. None of it is verified here. A separate research pass checks them against the installed version and the official docs. No bridge was built.
5. **The prompt caching source is for another provider.** The token efficiency section cites OpenAI's prompt caching guide. Any caching or latency claim for this project needs Claude specific evidence and a measurement.
6. **"Routine updates require no additional LLM tokens"** holds only when data events reach the renderer without passing through the model. Whether a Claude Code session can feed such events to a browser (hooks, a channel, or a separate local process) is exactly what the connection milestone must establish.
7. **Concept image 02 shows controls such as "Step into" and "Preview its effect".** It is an illustration. Neither control exists, and v0.2 does not draw them.

## What v0.2 keeps from v0.1

The palette and typography, the escaping discipline, the allowlisted command style, the follow and detach idea for the conversation, the analytic field idea (now a Kirsch plate field, still labelled synthetic), and offline single-file delivery. The v0.1 code itself is preserved unchanged in `legacy_v0_1/` and is not loaded by v0.2.
