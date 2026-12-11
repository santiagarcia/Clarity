# Clarity v0.3 engine

The engine turns narration into scene motion. It knows nothing about looks. Everything visual sits in the theme layer, which is two files: `src/theme-default.css` (CSS variables and every colour, font and radius) and `src/clarity-skin.js` (tone names, the field colour ramp, easing, glyphs and label wording). A visual concept replaces those two files. It does not edit the engine, the scenes' state logic, the store or the shell.

Santiago picked concepts A (living blackboard) and C (spatial map with a camera) to sit on this engine: C's zoomable map and camera trail as the overall space, A's blackboard narration as what happens at each place. Section 8 lists the hooks those skins need. Neither is skinned yet.

Files, in load order: `clarity-core.js` (store, commands, gate), `clarity-mock.js` (MOCK adapter), `clarity-skin.js`, `clarity-engine.js`, `clarity-components.js`, `clarity-scenes.js`, `clarity-shell.js`. The API below is `Clarity.engine` unless stated.

## 1. Model in one paragraph

Claude (or the MOCK script) sends `narrate` passages. A passage holds 1 to 8 beats. A beat is a short phrase plus at most one scene verb. The store validates the schema and keeps the passages; it never times anything. The renderer derives the scene for any position `(passage, beat)` by folding every verb up to that point, so replay, Go back and the scrubber always reproduce exactly the same scene. When the position changes, the shell renders the new scene into keyed layers and the engine animates the difference, one motion at a time, starting when the reading sweep reaches the beat's cue word. The cue word and the object the verb names light up together in the same tone.

## 2. Narration schema (store side)

```js
{ op: 'narrate', title?, about?: [ref], rests_on?: [assumption or passage id], in_reply_to?: msg id,
  pace?: 'brisk'|'normal'|'slow', next?: [{ text, expect?: { tool, path?, match? } }] (at most 4),
  alternatives?: { plain?, expand? }, cue?: { objectId: cue } (v0.2 style, merged on top),
  beats: [{ text (1 to 140 chars), do?: { verb, ...args }, cue_word?, certainty?: 'checked'|'likely'|'guess', evidence?: [event id] }] }
```

* Unknown fields at any level are refused, including inherited names such as `__proto__` and `constructor`.
* `do.verb` is one of the verbs in section 3 and takes only that verb's arguments. A moving verb needs words ("no motion without words").
* `cue_word` must be part of the beat text. `checked` needs evidence ids that an adapter actually observed.
* Passage ids are allocated by the store. Only the page's own `script` source may name one (review N3).
* `next` replaces the planned intentions. A plan item that disappears is kept and marked dropped. An observed `edit` or `bash` event that matches an item's `expect` marks it done; one that matches nothing is recorded as unannounced.

## 3. Verbs

| Verb | Arguments | Default reducer effect | Base ms at 1x |
| --- | --- | --- | --- |
| `focus` | target, zoom, dim_others | cue.focus = part | 600 |
| `unfold` | target, into | cue.unfold = part | 900 |
| `transform` | target, to: { props }, mode | merges `to.props` into the cue | 700 |
| `compare` | left, right, align, highlight | cue.compare | 1300 |
| `annotate` | target, text (at most 60), kind | appends to cue.notes (does not move) | 350 |
| `flow` | path (1 to 8 refs), carry: { label, value (at most 6 scalars) } | cue.carry | 500 a hop plus 250 a stop |
| `assemble` | target, order, from | cue.assembled | 2000 |
| `explain` | target, depth | like unfold | 400 |
| `show_evidence` | claim, evidence | none | 400 |

A component overrides the default with `verb(cue, d, part, obj) -> cue` (pure) and may reset per passage with `onPassage(cue) -> cue`. `verbTarget(d)` returns `{ id, part }`: the target, the last `flow` stop, or `compare.left`.

## 4. Timing

All durations are set by the renderer, never by Claude.

* `readMs(text)` = max(1400, 330 ms a word).
* `beatMs(beat, pace, speed)` = max(readMs, verbMs + 500) times `PACE[pace]` (brisk 0.8, normal 1, slow 1.35) divided by speed (0.75, 1, 1.25 from the person's Slower control).
* Gaps: `GAP_BEAT` 250 ms, `GAP_PASSAGE` 700 ms.
* `cueDelay(beat, ms)`: the time from beat start until the sweep reaches the cue word. When playback steps to the next beat in order, the scene job waits this long, so the motion starts as the word is read.
* The shell's `timeScale` option multiplies everything (the tests use 0.15 with `?fast`).

## 5. Scene state

* `fold(state, pos, beat) -> { cues, last }` is pure and deterministic. `cues[objectId]` is what a component renders from (`ctx.cue`). `last` is the verb of the final beat applied.
* `trail(state, pos, beat) -> [{ n, passage, position, beat, id, part, verb }]` lists the places the verbs visited, numbered, without immediate repeats. It is the history a map skin draws as its path.
* A scene component may return `overlay(ctx) -> { otherObjectId: cue }`, merged into another object's cue (the code scene puts "Current call" on the matching code line this way).
* The person's own view choices (`view` op: Step into, Next step, Show example, Preview) win over the narration and are schema-checked by the component's `view` declaration.

## 6. Morphs and layers

A scene component sets `scene: true` and renders an `<svg>` with two layers:

```html
<g data-layer="world" style="transform:translate(Xpx,Ypx) scale(S)"> ...keyed children... </g>
<g data-layer="hud"> ...keyed children, not moved by the camera... </g>
```

Every direct child of a layer has `data-el="key"`. `reconcile(oldLayer, newLayer, { animate, tag, ms })` keeps each keyed element's DOM node (object identity) and animates only the difference. It returns the started `Animation`s, each with `id = tag` (`verb:N`).

| Markup | Motion |
| --- | --- |
| changed `style` transform | moves from where it is now; `data-via="x,y"` adds a waypoint |
| new element, `data-enter` | `fade` (default), `grow`, `drop`, `slide-l`, `slide-r`, `draw` (stroke paths with `pathLength`), `assemble` (children appear in `data-d` order, total capped near 2 s); `data-from="x,y"` flies in from a point |
| removed element | fades out, then is removed |
| `.cl-unfold[data-kind]` whose kind changed | grows open |
| `data-onchange="draw"` with a changed `data-sig` | redraws its paths |
| `[data-f]` whose text changed | rolls the value |
| `[data-pulse="on"][data-part]` that just became on | eases in (a sub-step becoming active) |
| the world layer's transform | camera move, see section 8 |

`morph(from, to, onLayer)` is the minimal DOM morph used everywhere else; focus, scroll and a control the person is changing survive it.

## 7. The motion queue

`createQueue({ held, attending, instant, changed })` runs jobs `{ level, camera, slot, label, run(animate, tag) -> Animation[] }`.

* One job at a time, in arrival order. A level 3 job jumps ahead of waiting ones and never cuts the running one.
* A newer job for the same `slot` replaces a waiting older one, so the scene never replays stale steps.
* `held()` (Hold mode) pins the view; `attending()` (pointer or focus in the scene, or a drag) holds camera jobs. The shell shows a pill "N scene changes waiting, show". `flush(true)` applies them.
* `instant()` (Quiet, or `prefers-reduced-motion`) makes every job jump to its end state. Quiet also stops automatic advance; reduced motion does not.
* `log()` returns `{ id, label, level, at, animations, animate, done }` per job.

The shell keeps the beat highlight: when a job runs, the active beat's cue word and the verb's target get `.is-lit`, the same `data-tone` (the target's own tone when it has one) and the same `data-lit-at` time.

## 8. Hooks a skin needs (concepts A and C)

A skin is CSS plus `clarity-skin.js`, and, for a new spatial layout, a scene component (a file like `clarity-scenes.js`). It may use these engine hooks. None of them changes the store or the safety core.

**Places.** A place is a keyed `data-el` group in the world layer, with `data-ref="objectId#part"` so it is selectable and with `data-part` / `data-mt` so the beat highlight finds it. Places keep their keys, so the engine moves and morphs them instead of redrawing. Optional spec hook for a map: `places(ctx) -> [{ key, ref, x, y, w, h, label }]` in world units; the shell does not call it yet, it is the agreed name for a minimap, a trail renderer or plain lists of places.

**Camera.** The camera is the world layer's transform. A scene sets it per render from its cue (for example `zoom: 'hot'`). `Clarity.engine.camera` gives the maths:
* `parse(style)` reads `translate(..px, ..px) scale(..)` or a computed `matrix(...)` into `{ x, y, s }`; `format(c)` writes it back.
* `view(c, W, H) -> { cx, cy, w }` and `fromView(v, W, H)` convert between the transform and the world rectangle on screen.
* `path(from, to, W, H, n, rho = 1.42)` samples van Wijk and Nuij's smooth zoom and pan. `reconcile` uses it for every camera change, so a long jump zooms out, travels and zooms in; a short one is a plain ease. With Quiet or reduced motion the camera cuts.
* Follow versus manual: camera jobs already wait while the person points at or works in the scene. A map skin that adds drag to pan and wheel to zoom should write the person's camera with a `view` command (local, schema-checked) and treat it like Step into: it wins over the narration until a Follow control clears it.

**Semantic zoom levels.** `camera.lod(scale, thresholds) -> level` (for example `lod(s, [0.6, 1.5])` gives 0 far, 1 mid, 2 close). A scene renders a place differently per level (a code block as grey bars, then lines, then lines with values) and keeps the same `data-el` key, so the change morphs. Put the level in `data-sig` with `data-onchange` or in `.cl-unfold[data-kind]` to get the right transition.

**Trail.** `trail(state, pos, beat)` is the numbered path of visited places. A stop's `{ position, beat }` is a valid `seek`, so clicking a stop replays from there.

**Board narration (A).** Write-on and stroke-by-stroke drawing are `data-enter="draw"` on paths with `pathLength="1"`; "lift off and fly into" is a keyed element whose transform changes with a `data-via` waypoint; "zoom into a letter" is an `unfold` whose cue raises the camera scale and swaps the place's level. The board never resets because the fold never forgets earlier verbs within a passage chain unless the component's `onPassage` clears them.

**Theme variables.** Tones map through `[data-tone]` to `--tone` and `--tone-soft`. Every colour, font and radius is a `--cl-*` variable in the theme file. `skin.easing`, `skin.ramp` (field colours), `skin.glyph` (local, sent, gated, observed, declared) and `skin.words` (header sentences and gesture classes) are the only look decisions in JavaScript.

## 9. Shell options and API

`Clarity.mountWorkspace(target, { store, adapter, title, subtitle, kicker, label, hub, reveal, rearmMs, timeScale, activity, now, wall })` returns `{ store, adapter, el, label, reveal(), revealDecision(id), sceneLog(), queueLog(), snapshot(), timing.beatMs, attention(text, apply), destroy() }`.

* `snapshot()` is the scene as shown: position, beat, folded cues and object versions. Go back and the tests compare it.
* `attention(text, apply)` is a level 3 renderer reaction without a model call (the simulation uses it when the hot point first passes the illustrative yield stress). It applies now, or waits behind a pill while the person is working in the scene or Hold is on.
* `rearmMs` (default 1000) is the wait after an agent or adapter change before Run full, Run smaller trial and the acknowledgement turn on. It is keyed by proposal id and configuration hash, starts when the card can be seen, and does not apply to the person's own changes.

## 10. Not in the engine yet

* Automatic placement of places on a growing map, clustering and chapters (concept C's hardest open problem).
* A person-driven pan and zoom camera with Follow (the hooks are named in section 8, no control ships).
* Adapter replay after a reload (review 9, see README).
* Phrase-level selection inside a beat (`p23.b3[12:27]` in the design).
