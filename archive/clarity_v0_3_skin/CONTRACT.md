# Clarity v0.3 contract: components, state and commands

This is the interface that the shell, the MOCK adapter, and any future Claude bridge must share. Everything listed here is implemented in `src/` and exercised by the tests. Nothing else is promised. v0.3 keeps every v0.2.1 rule and adds the dialogue slices and commands of section 9; the scene engine is documented in ENGINE.md.

## 1. Objects and references

An object is `{ id, type, props, version }`.

* `id` looks like `kind:name`, for example `code:handler` or `sim:plate`, and matches `^[a-z][\w.-]*:[\w./-]+$`, so a path such as `file:src/x.py` is a valid id (bridge 0.4). It never changes.
* `type` names a registered component (`code`, `flow`, `history`, `runpreview`, `decision`).
* `version` starts at 1 and increases on every **content** change (`show` again, or a `patch` that touches anything other than the component's declared `runtime` props). Parameters (`set`), runtime data (for example values carried at flow nodes) and layout or inspection (`view`) do not change it.
* `rev` increases on every change of any kind. Renderers use it. It is not shown to people.
* A **part** is addressed as `id#part`, for example `code:handler#transform` or `history:handler#v2`. A component lists its parts with `parts(obj)`. An unknown part is rejected. A reference with a second `#` or longer than 200 characters is refused (review N4), at most 8 references can be attached and at most 20 suggested.

When the user asks about a selection, the store resolves each reference to a compact handle:

```json
{ "ref": "code:handler#transform", "type": "code.part", "version": 1,
  "label": "transform() in request_handler.py, lines 12-15" }
```

The outgoing message is the text plus these handles, about 230 bytes in the example. It contains no screen markup.

## 2. The shared state

One store per workspace holds everything. Human controls, agent commands and adapter events all go through `store.dispatch(command, source)`.

| Slice | Meaning | Who moves it |
| --- | --- | --- |
| `objects`, `order` | Canvas content | human, agent, script |
| `selection`, `focus` | What the user pointed at and will attach | human (agent may `focus`) |
| `suggestions` | References the agent offers to attach | agent (`select` or `suggest`), human (accept or dismiss) |
| `conversation.passages` | Versioned explanation passages | agent, adapter, human (questions) |
| `playback` `{position, playing}` | Where the explanation is | human, agent |
| `reading` `{follow, passage}` | Where the user is reading | human only |
| `execution.runs` | What actually ran, frame by frame | adapter only |
| `view[id]` | Inspection and layout (an inspected increment, node positions), checked against the component's `view` schema | human, agent |
| `decisions` | Proposals, answers and their history | agent proposes, human answers |
| `outbox` | Messages sent to the adapter | human |

Three positions are kept apart on purpose. Pausing the explanation (`playback`) never touches `execution`. Scrolling back (`reading`) never moves `playback`. Inspecting an old increment (`view`) never changes the run's frames.

## 3. Commands

Each command is a plain JSON object with an `op`. `dispatch` first makes a JSON copy of the command and then checks, applies and logs **only that copy**, so a getter or a `toJSON` method cannot show the source check one operation and the reducer another. Sub-commands returned by an action are copied the same way before their own check. A command is applied atomically. If it fails, the state is unchanged, the failure is logged, and the error is thrown. Once a change is committed, a listener that throws is logged as a `listener` entry and does not make `dispatch` throw, so a caller never retries a change that already happened.

| op | Fields | Effect | Allowed sources |
| --- | --- | --- | --- |
| `show` | `id, type, props` | Create or replace an object. Replacing it with a different type closes its decisions (review N5) | human, agent, script |
| `patch` | `id, props` | Deep merge into props (arrays replace, `null` deletes). Refuses `params` | human, agent, script, adapter |
| `set` | `id, param, value` | Set one declared parameter, validated. A string becomes a number only from the human and only when it is a plain decimal (review N8). String props over 4000 characters are refused | human, agent, script |
| `remove` | `id` | Remove an object | human, agent, script |
| `select` | `ids, mode` (`replace`, `add`, `toggle`) | Selection. From an agent or adapter it changes `suggestions` instead, never what the human attaches | human, agent, script |
| `suggest` | `ids` | Replace the suggestions (an empty list dismisses them) | human, agent, script |
| `focus` | `id` or `null` | Focused object | human, agent, script, adapter |
| `invoke` | `id, action, args` | Run a declared component action, which returns commands | human, agent, script |
| `event` | `target, name, payload` | Data event handled by the component, no model call | human, agent, script, adapter |
| `view` | `id, props` | Inspection and layout state. Refused unless every field matches the component's `view` schema | human, agent, script |
| `say` | `text, refs, cue, alternatives, dependsOn, in_reply_to`, `id` (script only) | Append a passage. Its role and source come from the dispatch source, never from fields in the command. Passage ids are allocated by the store; only `script` may name one (review N3) | human, agent, script, adapter |
| `narrate` | see ENGINE.md section 2 | Append a passage of beats with scene verbs | agent, script, adapter |
| `reword` | `passage, kind` (`plain`, `expand`, `own`), `text` | Add a version, keep the original. Only the human rewords the human's own message, and only the human writes `own` (review N2) | human, agent, script, adapter |
| `showVersion` | `passage, index` | Choose which wording is shown | human, script |
| `seek`, `play`, `pause`, `advance` | `position` for seek | Explanation playback | seek, play, pause also agent |
| `read`, `unfollow`, `follow` | `passage` for read | The reader's position | human, script |
| `ask` | `text`, optional `refs` (defaults to selection) | Queue a message with resolved references, and move playback and reading to the new question, so replies arrive in view | human, script |
| `propose` | `target, action, summary` | Create a pending decision bound to the target's configuration. If the same configuration and wording is already open, it returns that decision and changes nothing | human, agent, script |
| `acknowledge` | `decision, configHash` | Record that the human has read a proposal the agent changed | **human only** |
| `decide` | `decision, choice, configHash` | Answer `full`, `trial`, `adjust` or `cancel` | **human only** |
| `runStarted`, `runFrame`, `runEnded`, `runCancelling`, `runRefused` | run fields | Execution reports | **adapter only** |

An agent can never answer a decision, and nobody but an adapter can report execution. Both rules are checked in the store, against the `source` argument of `dispatch`.

### Trust boundary

The `source` argument is an honour system inside the page. **Any script running in the page is trusted as the human.** It can call `store.dispatch(cmd, 'human')` and `adapter.requestRun(id)` and approve and start a run without a click. The store's rules therefore protect against commands that arrive as data, not against code in the page. A bridge to a live agent must keep it that way.

* Agent traffic arrives as JSON data and is always dispatched with the fixed source `'agent'` (adapter reports with `'adapter'`). The bridge never takes the source from the message.
* No agent supplied text is ever run as code. Components escape every value they put into markup, renderers coerce numbers before interpolating them, and `view` props are checked against a schema.
* The built pages carry a Content Security Policy with `default-src 'none'` and one `sha256` hash per inline script, without `'unsafe-inline'`, so an injected script element or inline event handler does not run even if markup gets through.
* Lookups by a key that came from a command use own properties only (`Object.hasOwn` or `Map`), so names such as `constructor` or `__proto__` never resolve.

## 4. Component specification

```js
Clarity.define('type', {
  title,                       // card title
  parts(obj) -> [string],      // addressable parts
  describe(obj, part) -> text, // label used in prompt references
  validate(props) -> error|null,
  params: { name: { kind: 'int'|'number'|'enum'|'bool', min, max, step, options, default, label, material, display } },
  actions: { name: { label, run({obj, args, state}) -> [commands] } },
  events: { name: (obj, payload) -> propsPatch },
  runtime: ['propName'],       // props that hold runtime data; patching only these does not change version
  view: { field: { kind: 'int'|'number'|'string'|'record'|'map', min, max, nullable, pattern, maxLength, fields, keys: 'parts', of } },
  decision: { configOf(obj), variants: { full, trial }, estimate(config, evidence) -> [{label, value|null, basis}] },
  render(ctx) -> html
});
```

`ctx` holds `obj`, `uid`, `selection` (only this object's refs), `cue` (from the current playback passage), `view`, `runs` for this object, `decision` (for the decision component), the read-only `state`, `spec`, `armed` (false for about a second after a shown decision changes) and `live` (the mounted adapter's `live` flag).

A component without a `view` schema has no view state, and `view` commands for it are refused. A `map` field's keys must be the object's own parts.

A parameter marked `material: true` is part of a gated configuration. Changing it invalidates approvals for that object.

## 5. Decisions and the gate

1. `propose` copies the target's configuration (`decision.configOf`), serializes it canonically (sorted keys), fingerprints it, and computes each variant (`full`, `trial`) with its estimates. An estimate whose value is `null` is shown as "unknown" with its reason.
2. The decision stays `pending` until a human answers. There is no timeout and no default.
3. `decide` must carry the `configHash` the human saw. A stale hash is refused. The shell records the decision id and hash of a decide or acknowledge button when it is pressed (pointer down, or Enter or Space down) and sends those, so a change that lands between press and release answers nothing (review M17). After a proposal that an agent or adapter caused, Run full, Run smaller trial and the acknowledgement stay off for about one second, keyed by proposal id and configuration hash, not by card, counted from when the card can be seen (review N1, N6). The person's own changes do not re-arm, and the proposal re-arm never holds Adjust and Cancel (design R5). Separately, every button of a decision card (Run full, Run smaller trial, Adjust, Cancel, the acknowledgement and "I checked, it still holds") is off for the same time after the card changes position on screen for any reason, counted from when a camera flight lands, and no answer counts while a flight is running (review K1, skin review). A pointer on a decision card (its buttons included) holds the story at once, with no dwell; a pointer resting on a map part (`data-ref`) holds it after 600 ms; map tools, place titles and HUD buttons never hold it. While it holds, the waiting pill says so ("1 scene change waiting while your pointer rests on the map") (final review F5). The waiting state is written on the buttons themselves ("Run full, available in a moment") so nothing above them moves (design R3). A waiting button is `aria-disabled`, not `disabled`, so keyboard focus stays on it (final design review F3). The press handler refuses a decision button, the acknowledgement and "I checked, it still holds" whenever it is shown unavailable or the state says it is, for any reason: the camera flying, the card moved less than the re-arm time ago, the proposal re-arm, confirm first, needs review, state unknown or a closed proposal. A press whose pointer down, Enter or Space came while the button was unavailable never counts, even if it is released after the re-arm (final review F3, a05). A key's auto repeat (`keydown` with `repeat`) on a decision button, the acknowledgement or "I checked, it still holds" has its default prevented and keeps the record of the press that began it on that button, so a held Enter begun while waiting never approves, even after the re-arm, and a held Space begun when available approves once on release. A repeat with no record on that button is recorded as unavailable (review V1 and W1, trial gate). A button off for any other reason (confirm first, needs review, state unknown, closed) is `disabled`. When a decision has a prior, the card shows only the changed rows (or "The configuration is the same as before") and the full table behind "Exact configurations"; Estimates and Decision history are folded (final design review F1).
4. `full` or `trial` sets `approved` and binds it to that variant's exact canonical configuration. `adjust` keeps it open (`adjusting`). `cancel` closes it.
5. Any material change to the target turns an `approved` decision into `invalidated` and a `pending` or `adjusting` one into `superseded`, and creates a new pending decision for the new configuration. Every new decision finds `prior`, the latest earlier decision on the same target in any status and under any action (so a remove and re-show still counts, review N1, and a new action word hides nothing, review H2). When the target has no earlier decision, an earlier decision on an object of the same type, model and title counts as the prior, so the same thing under a new id is not a first proposal (review M1, ruled by the main session). Failing that, an earlier decision on an object of the same type and model counts, whatever its title, so a look-alike title cannot hide it (final review G5). When a decision card is shown or changed to point at another target, the open decision for the new target takes the last decision that card showed as its prior, unless it already has one (review M1). The card remembers that decision in `state.cardPrior[cardId]`, so a proposal made after the retarget links it too, in either order (review K2). Identity text (title and model) is compared after NFKC, removing invisible format characters, collapsing white space, dropping trailing punctuation and lower casing (review K2). `action` is a short lower case name matching `^[a-z][\w-]{0,30}$` and `summary` is at most 200 characters. The decision keeps `summaryBy`, who wrote its headline, across successors (review L1). A new decision takes `rests_on` from the proposal when given, otherwise from the prior; a correction mark on the prior is carried to the successor, and a proposal resting on something already corrected starts marked, so only a `revisit` verdict clears it (review M2). The human form of `revisit` is `{ op: 'revisit', correction, decision, configHash, verdict: 'kept', why? }` from the person only ("I checked, it still holds", design gate (a) ruled by the reviewer). It needs the decision open, the hash it shows, and the mark from that correction. It logs `verdicts[decision] = { verdict: 'kept', by: 'human', correction, configHash, why }`, removes that correction from the marks on the decision and on successors with the same canonical configuration, and leaves a mark from any other correction. It neither acknowledges nor approves. A successor keeps his verdict (`kept`) only on the exact same configuration. A proposal's `rests_on` may name a correction id the store holds (every correction is the person's); that correction then does not mark it (`uses`), and the card says "The MOCK agent says this uses your correction" with the quote from the store. Other corrected items still mark it. A `propose` with the same configuration and summary but a different `rests_on` is a new proposal. An `ask` may carry `decision`, binding "Ask Claude to recheck" to the decision without changing the gate, and `correction`, a correction id the store holds, naming the correction it is about, so the adapter can quote the right one when several mark a decision (final review G7, skin side). A decision marked by several corrections shows one quoted block, "I checked, it still holds" and "Ask Claude to recheck" per correction (final review G2). The decision records its `cause`: the source, a note, and the list of keys changed since `prior` with old and new values. When there is a prior and the cause is an agent or an adapter, `needsAck` is set and `full` or `trial` is refused until the human sends `acknowledge`, and `ackWhy` says why in his words ("You cancelled this exact configuration.", "This undoes your change of Elements per edge to 60."). The one exception (design gate (b), narrow form ruled by the reviewer): no acknowledgement (`ackSkipped`) when the canonical full text equals the immediate prior's, that prior was approved by him as `full` and consumed by a run, the action and the headline are the same, the run it started `completed` (not cancelled, failed or still running), the target's non parameter content (`content`) and `rests_on` are unchanged, neither is marked, and the connection is `live` (final review G3). Each failing condition has its own `ackWhy`, for example "The request is now delete-results." or "The run you approved was stopped at 14:02." The re-arm still applies. `adjust` and `cancel` need no acknowledgement. A decision whose `rests_on` was marked by a correction refuses `full` and `trial` until it is revisited, and while the connection is `replaying` or `disconnected` nothing can be approved.
6. `remove` of a target marks its open decisions `superseded` and an approved one `invalidated`. A later object with the same id does not revive them.
With the shell option `approvals: 'elsewhere'` (the default on the phone view) the decision card is read only and the press handler refuses every decision button, the acknowledgement, "I checked, it still holds" and run cancel; approval happens on another screen. With a fine pointer (a narrow desktop window) the card says "Widen this window to at least 600 px to approve" instead (review V3). The store and the gate are unchanged.
7. `store.checkGate(decisionId)` never throws; it passes only if the decision is `approved` and the target's current canonical configuration equals the approved text exactly. The fingerprint is for display. The comparison uses the full text.
8. Run reports are data, never markup (review H1). `runStarted` needs a short run id (`^[\w:.-]{1,60}$`) and `total`, a whole number from 1 to 100000. A `runFrame` frame is an object of at most 32 fields, each a finite number or a list of at most 4096 finite numbers, never named `__proto__`, `constructor` or `prototype`, stored as an object with no prototype; a run holds at most 4000000 numbers in all and no more frames than its total (review L5). `runEnded` `measured` is an object of at most 16 numbers or short texts. Renderers escape or bound every run value, and the shell honours a `data-decide` or `data-ack` button only inside the choices row of the decision card that shows that decision. Object props are capped at 200000 characters in total, and `say` checks `title` (at most 160 characters), `pace` (brisk, normal, slow), `alternatives` and `cue` like `narrate` (review L2). After `replaying` or `disconnected`, open decisions wait out the re-arm again when the connection returns (review L4).

9. The adapter calls `checkGate` before starting. The store calls it again inside `runStarted`. A passing start marks the decision `consumed`, so one approval starts one run. A run id can be started once; `runEnded` is accepted only from `running` or `cancelling`, with status `completed`, `cancelled` or `failed`, and only a completed run carries a measurement (review F6).
10. Completed runs become evidence. Open decisions on the same target get their estimates recomputed from it.

Decision statuses: `pending`, `adjusting`, `approved`, `consumed`, `cancelled`, `superseded`, `invalidated`.

## 6. Passages

A passage is `{ id, role, source, versions[], shown, refs[], refLabels[], about[], cue, alternatives }`.

* `role` is `you` only for a passage dispatched with source `human` (that is, an `ask`). `source` and every version's `source` are the dispatch source. The shell labels a passage MOCK when it came from an agent or adapter and the mounted adapter does not have `live: true`.

* `versions[0]` is the original and is never modified. `reword` appends. `shown` selects.
* `about` records the content version of every referenced object when the passage was written, and the values of any parameters the passage declared with `dependsOn: { 'sim:plate': ['params.mesh'] }`. A passage cannot depend on a parameter marked `display: true`. `Clarity.staleOf(state, passage)` lists what no longer matches: a content change, a declared parameter that changed (with old and new value), or a removed object. Nothing else marks a passage. The shell shows one quiet note in the follow bar and plain words in the passage detail ("Written when Elements per edge was 40. It is now 80.").
* `refLabels` keeps the label of each reference at the time of writing, so linked chips show what the passage was about, with the current state beside it.
* `cue` maps object ids to what that object should highlight while the passage is current (a line, a node, a value).
* New passages advance playback only when playback was caught up and not in the middle of a passage. If the user rewound it, it stays.
* After an `ask`, the first reply that is not the person's becomes current and later replies queue behind it (design R2). A reply with `in_reply_to` marks that outbox message seen.

## 7. Adapter interface

The MOCK adapter (`src/clarity-mock.js`) implements what a real bridge must also implement:

| Method | Contract |
| --- | --- |
| `deliver()` | Send new outbox messages. Replies come back as `agent` commands. |
| `reword(passage, kind)` | Ask for a new wording. Returns the text or `null` when none is available. |
| `requestRun(decision)` | Check the gate, refuse with a reason, or start and report `runStarted`, `runFrame`, `runEnded`. |
| `cancel(run)` | Request a stop. Reports `runCancelling`, then `runEnded` with `cancelled` at the next boundary the backend supports. |
| `kind`, `label`, `live` | Shown in the header. The MOCK has `live: false`. The shell derives every MOCK tag on passages from `live`, never from a field in a message. In MOCK mode the words name the MOCK agent, never Claude (review L3). |
| `runs` | `'real'` when the adapter observes real computations: no tag. `'reported'` (the bridge), or absent on a `live` adapter, when a live session reports runs the page does not observe: decision cards, run lines, the strip and the scene say REPORTED, titled "Claude reports this run. Clarity does not observe it, and it may execute commands on your machine after Claude Code asks you.", and the header adds REPORTED runs (final review G4). `'mock'`, or absent on a MOCK adapter: MOCK as before (review M3). The header says Connected only when `connection.state` is `live`; `disconnected` with no `at` (never live in this tab) says Not connected. |

## 8. Page hub

`Clarity.createHub()` joins the workspaces of one page. It owns one page-level polite live region outside every workspace, so a hidden workspace can still announce (for example a run that completes in the other tab). Each workspace mounted with `hub` shows a strip near its composer for every open decision in any workspace, with a Review link that shows that workspace and scrolls its decision into view. The strip never contains an approve button. `hub.status()` lists open decisions and active runs per workspace, which the demo page uses for its tab labels.

## 9. Dialogue (v0.3)

New slices: `intentions` (planned, done, dropped), `activity` (observed events), `declared` (Claude's declared phase), `waiting` (a terminal permission wait), `assumptions`, `questions` and `questionOrder`, `corrections`, `marks` (for each item, the list of correction ids it rests on, never empty; final review G2), `verdicts`, `archive` (earlier props of each object, at most 20 versions), `prefs` `{hold, quiet, speed}`, `connection` `{state: 'mock'|'live'|'disconnected'|'replaying', at, session}`. `playback` gains `beat` and `answer`.

| op | Fields | Effect | Allowed sources |
| --- | --- | --- | --- |
| `status` | `phase, detail` | Declared phase. `editing`, `running` and `idle` are refused: they come only from observed hooks | agent |
| `observe` | `kind` (read, edit, bash, result, permission, resolved, idle, yield, note), `tool, path, command, detail, increment` | Record an observed event, match it to a planned intention, set or clear `waiting` | **adapter only** |
| `connection` | `state, at, session` | Bridge connection state | **adapter only** |
| `assume` | `id` (`as:name`), `text, certainty` | Add an assumption to the shelf | agent, script |
| `question` | `id, question, why, options` (2 to 4), `free_text, refs, meanwhile` (required) | Ask the person something; the strip offers no preselected option | agent, script |
| `answer` | `question, key` or `text` | Answer it; sends an `answer` message. Answering approves nothing | **human only** |
| `correct` | `target` (passage or assumption), `text` | Mark the target corrected and everything that declared `rests_on` it, transitively, including decisions; sends a `correct` message | **human only** |
| `revisit` | `correction, items: [{ id, verdict: kept|changed|redo|dropped, why }]` | Remove that one correction from each item's marks, with a verdict; other corrections stay | agent, script |
| `revisit` (his form) | `correction, decision, configHash, verdict: 'kept', why` | "I checked, it still holds", see section 5 rule 5 | **human only** |
| `prefs` | `hold, quiet` (booleans), `speed` (0.75, 1, 1.25) | Local view preferences | **human only** |
| `ask` | adds `kind` (ask, reword, correct, answer, adjusted, interrupt, note), `intent, style, about, anchor {passage, beat}, at` | As before, with the gesture's kind and the beat it interrupts | human, script |
| `seek` | adds `beat` | Beat-level playback | human, agent, script |

Messages in the outbox carry `seen` (set by a reply with `in_reply_to`) and `at`. The shell shows Sent, Seen, or "Not seen yet" after 60 seconds.
