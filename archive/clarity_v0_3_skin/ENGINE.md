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
* `held()` (Hold mode) holds every job except the person's own camera moves (`person: true`, his zoom, Whole map, a place click, Follow), which run while held (the design's Hold note, ruled by the reviewer). `attending()` (a wheel, drag or press in the space within 2 s, the pointer resting on a selectable part, a decision card or any map button, or focus inside) holds camera jobs that are not forced. The shell shows a pill "N scene changes waiting, show". `flush(true)` applies them.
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

## 8a. The map skin (this copy, v0.3 skin)

`src/clarity-space.js` and `src/clarity-space.css` turn the workspace into concept C's map with concept A's writing at each place. The shell mounts one space per workspace (`C.space.mount`) and calls it at the start of each render (`pre`), before each scene job (`beforeScene`) and at the end of each render (`render`).

* Places. Every object card is a place on one sheet. A place is put down the first time the narration names it (verb targets and `about` ids in passage order, then open decisions and their targets, then what the person put there), next to the place it refers to (right, below, left, above, then an outward ring), and never moves. No coordinates are authored. A place shows once the narration has reached it; the rest wait in "Not on the map yet".
* Camera. The camera is the map's scroll position plus a scale, so focus and `scrollIntoView` move it like a page. Flights follow `Clarity.engine.camera.path` and run as jobs in the workspace's motion queue, capped at 1.2 s. Quiet and reduced motion cut. Hold pins. A flight queued before a scene job is the reveal (design F1).
* Follow. Wheel, drag, the zoom buttons, the minimap and moving focus make the camera the person's. Narration moves then wait and are counted in the stage pill. Follow, Play, Live and the f key follow again.
* Semantic zoom. A place draws its content only at a scale where its smallest text is at least 11 px (HTML 0.93, scenes 0.88); below that it shows ruled lines, and its title stays on a handle at a fixed screen size. Below 0.45 at most 12 titles are shown and the rest fold into one "earlier places" handle.
* Board. The current line is written word by word in the rail. The cue word and the lit object light together, and the cue word is written beside the object with a clip reveal (never stroked text). The trail joins numbered stops; a solid segment was checked, dashed was not, dotted was a guess.
* History panel and shelf (bridge e2e fix). With the history open the panel scrolls as a whole, the conversation keeps at least 220 px, and the assumption shelf is a sticky strip at the top of it, at most 9.6 lines tall with its own scroll, so every "This is wrong" button stays reachable for any number of assumptions at 1280x900 and 1366x768 with a decision waiting and a 122 px strip above the page.
* Trial gate fixes (review V4, V5). A `runpreview` card whose run bar no scene draws (no object has `props.source` equal to it) shows the running run with Stop run (`data-cancel-run`), or with approvals elsewhere "Stop it on your computer, or with Interrupt". The map is its own stacking context (`isolation: isolate`), so place titles stay under the side panel and the HUD.
* Below 900 px there is no map. The place being explained is shown as one card, open decisions stay visible, and a Map list shows every place.
* `api.places()`, `api.camera()` report the map; `places(ctx)` of a scene spec is called to frame a part of a scene.
* Visual pass (design S1, S3 to S6, S8). Pictures stay drawn at every zoom and only text below 11 px is hidden. Each example has six or seven titled places, including fixed `figure` drawings (`src/clarity-figures.js`, drawings from a fixed library, never code). A one line header holds a View menu (modes, Go back, Slower, Dark board, outbox, keys). The active line is full width under the map at 24 px with the previous line above it, and a numbered stop bar replaces the scrubber. The cue word is written at 22 px or more in about 400 ms, and `annotate` draws its marks. A panel says what the MOCK agent is doing now (reading, planning, explaining, waiting for you, listening while he types). His question is written large in purple at the place he asked about. A world space glow trail runs under the cards.
* Styles. No renderer writes a `style` attribute. Positions and transforms are `element.style` writes, and renderer markup uses `data-style`, which the engine applies through the CSSOM (`Clarity.engine.applyStyles`, and in `morph` and `reconcile`), so the library runs under a policy with no `'unsafe-inline'` for styles (bridge 0.4).
* Motion re-arm (review K1). The space reports each camera write to the shell (`moved`); the shell measures every decision card and turns its buttons off for the re-arm time after any move, counted from when a flight lands, and refuses answers while a flight runs.
* final design review check. Review frames the decision card from its top down to the choices row, reducing scale to no less than readable and keeping the top in view (F1). The camera's top inset is the tools row's bottom, and a place title whose place reaches under the row stays just below it (F2). A control that zooming hides passes focus to its place's title (F3). The history is closed by default below 1600 px wide; closed, a line "N assumptions you can correct" opens it at "This is wrong", and passage, answer and correction links open it (F4). His question sits above the place title, and the reply notice stacks above the attach line (F6).
* Title ranking (review L7, L8). When titles crowd, an open decision's title leads, then the narration's target. Folded and joined titles carry MOCK like every place title.
* Final review. Place titles live in the scrolled sheet (`.sk-handles` after the world), laid out in map coordinates and shifted by the scroll, so a scroll of any origin (focus, `scrollIntoView`, the camera) carries them in the same frame as the cards and a title never covers Run full after a scroll (G9). K15 (re-arm on the choices row moving inside the card) is not taken: it re-armed the buttons after his own slider change, against design R5. Attention is the 2 s intent window, focus inside the space, a drag, a pointer on a decision card (at once) or a pointer resting on a map part for 600 ms; map tools and place titles never hold the story (F5). Run words come from `Clarity.skin.runKind(adapter)`: real, reported or mock (G4).

## 8b. The phone view (phone design view, variant R)

`src/clarity-phone.js` and `src/clarity-phone.css` show the map on a phone. The space switches to it when the window is under 600 px wide, or under 500 px high with a coarse pointer. It measures the window, not the workspace root, because the root's height collapses once the phone layout is fixed to the screen (a documented change from the spec's "root under 600 px"). Internally the phone is map mode plus `S.phone` and the root class `sk-phone`. `C.phone.mount(space)` is created the first time the phone shows and re-homes the space's box, the subtitle and the composer form into a fixed grid: top line, stage, stop strip, banner, active line band and thumb bar, with the composer and "The story so far" as bottom sheets.

* Fit. A scene place is fitted by its drawing (its world layer padded by 12 world px, inside the drawing's frame) and scaled to cover the stage, cropping at most 30 percent of its width or height, centred. Any other place is fitted by its card as drawn now. The scale is at most 1.25. The fit is measured in world units, so it does not depend on the zoom it is measured at. When a beat adds to the drawing the fit changes without a flight. Once the motion queue rests, the camera glides to the new fit in 220 ms unless he moved the view. A drift under 4 percent of scale and 12 px is left alone so the picture does not creep. `camera().flying` is true during that glide.
* Motion. A camera move lasts 240 to 600 ms. A swipe between stops flies in 240 ms. Text under 12 px on screen is hidden per element and returns when he zooms in.
* Gestures on the stage. Tap selects the painted part under the finger, or the nearest part within 22 px, and offers chips when two are within 8 px. Double tap zooms 2 times and shows Fit. Long press opens the composer about that part. Swipe left or right goes to the next or previous stop at fit and pans when zoomed. Pinch zooms from 0.3 to 4 times the fit, and releasing below 0.85 shows the whole map. A card title is a label on the phone (its button role is removed while the phone shows and put back when it leaves).
* Code excerpt. When the passage, up to the current beat, names code (a line `code:x#L13`, a symbol of a code object, or a scene part linked to code through the scene's `code` and `lines` props, with `stepN` counted from the last symbol named), the stage shows those lines at 15 px monospace, unwrapped, with up to 2 lines of context, and the rest folded into 44 px rows ("11 lines above") that unfold. The picture is fitted below it. Not built: pinch out to the whole file as coloured line bars.
* The story so far. Each stop's thumbnail is its place's drawing without text, framed on the part the stop is about, so stops at the same place differ. The whole map preview draws each place inside its shape, with the glowing trail and a dot per stop. Rows go to their stop; the lines of a stop are no longer expanded in the sheet.
* Decisions are read only. The shell option `approvals` is `'here'` or `'elsewhere'`; by default it is `'elsewhere'` on the phone and `'here'` otherwise. With `'elsewhere'` the decision component draws a read only block (MOCK tag, headline, status, "Approve on your computer", the changed or exact configuration, correction quotes, the estimate) with no buttons, and the shell's press handler refuses `data-decide`, `data-ack`, `data-still-holds` and `data-cancel-run` whatever the markup says. There is no Cancel for a running run on the phone. The store is unchanged.
* Holding. While the composer is open the story waits: `space.holding()` counts as attention and as Hold for the motion queue, and closing the composer releases it (`env.release`). A question sent from the phone carries the anchor of the passage and beat he was on (`space.askExtra()`), and the decision when he asked from one.
* API. `space.isPhone()`, `space.holding()`, `space.askExtra()`, `space.queueChanged()`, and `camera().phone` (whole, sheet, zoom relative to fit, fit, current place, review, about).

## 9. Shell options and API

`Clarity.mountWorkspace(target, { store, adapter, title, subtitle, kicker, label, hub, reveal, rearmMs, timeScale, activity, now, wall, approvals })` returns `{ store, adapter, el, label, reveal(), revealDecision(id), sceneLog(), queueLog(), snapshot(), timing.beatMs, attention(text, apply), destroy() }`.

* `approvals` is `'here'` or `'elsewhere'` (section 8b). Unset, it is `'elsewhere'` while the phone view shows and `'here'` otherwise.
* `snapshot()` is the scene as shown: position, beat, folded cues and object versions. Go back and the tests compare it.
* `attention(text, apply)` is a level 3 renderer reaction without a model call (the simulation uses it when the hot point first passes the illustrative yield stress). It applies now, or waits behind a pill while the person is working in the scene or Hold is on.
* `rearmMs` (default 1000) is the wait after an agent or adapter change before Run full, Run smaller trial and the acknowledgement turn on, and the wait for every decision button after the card moves on screen (review K1). It is keyed by proposal id and configuration hash, starts when the card can be seen, and does not apply to the person's own changes.

## 10. Not in the engine yet

* Automatic placement of places on a growing map, clustering and chapters (concept C's hardest open problem).
* A person-driven pan and zoom camera with Follow (the hooks are named in section 8, no control ships).
* Adapter replay after a reload (review 9, see README).
* Phrase-level selection inside a beat (`p23.b3[12:27]` in the design).
