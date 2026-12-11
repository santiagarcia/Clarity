# Extending Clarity

A new kind of explanation is a new **component**. You register it once with `Clarity.define`, and the store, the shell, the composer and any adapter can use it at once. You do not touch the shell.

The worked example below adds a convergence plot that a solver adapter can feed with residuals. The same code is run by the unit test "the EXTENDING.md example works as documented" in `tests/unit-tests.js`.

## 1. Add a component

Create a file, for example `src/components/residuals.js`, and load it after `clarity-core.js` (add it to `LIBRARY` in `build.py`).

```js
Clarity.define('residuals', {
  title: 'Convergence',

  // Data contract: reject bad props before they reach the state.
  validate(p) {
    if (!Array.isArray(p.history) || !p.history.every(Number.isFinite)) return 'history must be a list of numbers';
    return null;
  },

  // Addressable parts, so "why did this jump?" can point at one iteration.
  parts: (o) => o.props.history.map((_, i) => 'it' + (i + 1)),
  describe: (o, part) => part ? `iteration ${part.slice(2)} of ${o.props.label}` : o.props.label,

  // Parameters get validation, a source in the log, and invalidation if material.
  params: {
    tolerance: { kind: 'number', min: 1e-12, max: 1e-2, default: 1e-8, label: 'Tolerance', material: false },
    scale: { kind: 'enum', options: ['log', 'linear'], default: 'log', label: 'Scale' }
  },

  // Actions return commands. They never touch the DOM or the state directly.
  actions: {
    clear: { label: 'Clear history', run: ({ obj }) => [{ op: 'patch', id: obj.id, props: { history: [] } }] }
  },

  // Events turn data from an adapter into a props change. No model call is involved.
  events: {
    residual: (obj, payload) => ({ history: [...obj.props.history, payload.value] })
  },

  // Render from the context. Mark selectable things with data-ref and controls with data-param or data-act.
  render(ctx) {
    const { history, params } = ctx.obj.props;
    const esc = Clarity.util.esc;
    const items = history.map((r, i) =>
      `<li><span data-ref="${ctx.obj.id}#it${i + 1}" data-key="it${i + 1}" role="button" tabindex="0"
        aria-pressed="${ctx.selection.includes(ctx.obj.id + '#it' + (i + 1))}">${esc(r.toExponential(2))}</span>
        ${r < params.tolerance ? 'converged' : ''}</li>`).join('');
    return `<ol>${items}</ol><button data-act="clear" data-key="clear">Clear history</button>`;
  }
});
```

Rules that keep the library coherent:

* Escape every piece of text you put into HTML with `Clarity.util.esc`.
* Give every focusable or input element a stable `data-key`. The shell morphs the DOM between updates and uses these keys to keep focus, pointer capture and the value of a control the user is still moving.
* Put layout and inspection (positions, which increment is shown) in `view`, not in `props`, so they do not bump the object's version and do not make explanations look outdated. Declare the shape with a `view` schema, for example the flow component's `view: { positions: { kind: 'map', keys: 'parts', of: { kind: 'record', fields: { x: { kind: 'number', min: 0, max: 560 }, y: { kind: 'number', min: 0, max: 160 } } } } }`. Without a schema, `view` commands for your component are refused.
* Coerce every number before you interpolate it into markup or an SVG attribute, even if the store already checked it.
* List props that carry runtime data (values arriving from a running program) in `runtime: ['values']`. Patching only those changes `rev`, not `version`, so passages do not look outdated.
* Mark a parameter `display: true` when it only changes how something looks. A passage cannot declare a dependency on it.
* Declare only actions that really do something.

## 2. Declare parameters and actions

`params` entries need `kind` (`int`, `number`, `enum`, `bool`) and a `default`. Optional `min`, `max`, `step`, `options`, `label`. `define` rejects anything else. Every `set` is validated against this schema whether it comes from a slider or from an agent.

Mark a parameter `material: true` when changing it changes what a costly action would do. If the component also declares `decision.configOf(obj)`, any material change withdraws approvals for that object and creates a new pending decision.

Actions are pure. `run({ obj, args, state })` receives copies and returns a list of commands, which are checked and applied atomically with the same source as the `invoke` that called them.

The shell wires markup for you:

| Markup | Dispatches |
| --- | --- |
| `data-ref="id#part"` | `select`. Shift, Ctrl or Cmd toggles. Enter and Space work on focusable elements |
| `data-param="name"` on an input or select | `set` on `change` |
| `data-act="name"` and optional `data-args='{"k":1}'` | `invoke` |
| `data-view-frame`, `data-view-live` | `view` for run inspection |

## 3. Update it from events

An adapter that watches a solver sends one small command per increment:

```js
store.dispatch({ op: 'event', target: 'plot:newton', name: 'residual', payload: { value: 3.2e-5 } }, 'adapter');
```

The component's `events.residual` handler turns it into a props change. The card re-renders. No text is generated and no model is asked anything. Execution itself is reported with `runStarted`, `runFrame` and `runEnded`, which only an adapter may send.

## 4. Address it from compact commands

An agent addresses the same object by id. These are the whole messages:

```json
{"op":"show","id":"plot:newton","type":"residuals","props":{"label":"Newton iterations","history":[]}}
{"op":"set","id":"plot:newton","param":"scale","value":"linear"}
{"op":"select","ids":["plot:newton#it3"]}   (from an agent this becomes a suggestion the user may attach)
{"op":"say","text":"Iteration 3 is where the residual stopped falling.","refs":["plot:newton#it3"],"cue":{"plot:newton":{"it":3}}}
{"op":"invoke","id":"plot:newton","action":"clear"}
```

A passage with `refs` and `cue` links words to the object. A passage whose words depend on a parameter declares it with `"dependsOn":{"plot:newton":["params.scale"]}`; only content changes and declared dependencies mark it as written about an earlier version. While it is the current passage, `ctx.cue` tells the component what to highlight. When the user selects `plot:newton#it3` and asks a question, the outgoing message carries `{ref, type, version, label}` for that part, never the rendered HTML.

## 5. Add a decision to a component

```js
decision: {
  configOf: (o) => ({ model: o.props.model, mesh: o.props.params.mesh }),   // exactly what would run
  variants: { full: (c) => c, trial: (c) => ({ ...c, mesh: Math.max(10, c.mesh / 4) }) },
  estimate: (c, evidence) => [{ label: 'Wall time', value: evidence.length ? '...' : null, basis: 'why, or why unknown' }]
}
```

Then an agent proposes with `{"op":"propose","target":"sim:x","action":"run"}`, the human answers through the `decision` component, and your adapter calls `store.checkGate(decisionId)` before it starts anything. Return `value: null` with an honest `basis` whenever you have no evidence. The UI prints "unknown".

## 6. Write a new adapter

Copy the shape of `src/clarity-mock.js`: `deliver`, `reword`, `requestRun`, `cancel`, `destroy`, plus `kind`, `label` and `live`. Replies are dispatched with source `agent`, execution reports with source `adapter`. Never take the source from the message itself, and never run text from the agent as code. See the trust boundary in `CONTRACT.md`. Keep `requestRun` refusing unless `checkGate` passes, even if your UI would never call it early.

## 7. Make it a scene (v0.3)

Set `scene: true` and render an `<svg>` whose `<g data-layer="world">` and `<g data-layer="hud">` children carry `data-el` keys. Add `verb(cue, d, part, obj)` so beats can move it, and optionally `onPassage`, `overlay`, `acts`, `watch` and a `view` schema for Step into. ENGINE.md lists the markup the engine animates and the hooks a skin uses (places, camera path, semantic zoom, trail). Keep colours out of the component: use `data-tone` and classes, and let the theme file colour them.
