# Clarity HTML library · v0.1.0

A dependency-free collection of interactive HTML templates with Beamer-inspired typography and Manim-inspired explanatory motion. Open `index.html` directly in a modern browser. No installation, server, network connection, AI account, or build tool is required to use the generated HTML.

## Contents

| Template | Purpose | Interaction |
| --- | --- | --- |
| `walkthrough` | Prepared Python execution trace | Step, replay, change the numeric input |
| `compare` | Mutating versus copying a list | Step through three observations |
| `conversation` | Lyrics-style explanation | Scroll independently, select passages, toggle supplied wording alternatives |
| `equation` | Explore `y = 3x + 2` | Select terms and change x |
| `pipeline` | Inspect a request pipeline | Select, drag, or move nodes with arrow keys |
| `field` | Demonstrate evolving field data | Scrub frames and inspect individual cells |

Each file in `templates/` is self-contained and can be opened separately. The gallery can also download the current template as a standalone HTML file, preserving its data and current step. Downloaded scene JSON includes additional interaction state for inspection; it is not a complete replay recording.

## Embed the library

Use `src/clarity.css` and `src/clarity.js` in an existing page:

```html
<link rel="stylesheet" href="src/clarity.css">
<div id="explanation"></div>
<script src="src/clarity.js"></script>
<script>
const scene = Clarity.mount('#explanation', {
  template: 'walkthrough',
  data: { input: 4 },
  onChange(state) { console.log(state.template, state.step); }
});
scene.seek(2);
</script>
```

`mount` accepts an element or selector. Multiple scenes can be mounted independently; each instance has unique SVG identifiers and its own timer. Call `destroy()` before removing an instance permanently. CSS is intended for a dedicated page or container; it includes base page styles, so isolate it or adapt its global selectors when integrating into an existing product.

## Compact command API

The API is designed so an agent can issue small structured commands without generating HTML or animation code. It does not include an agent integration.

```js
scene.command({ op: 'show', template: 'walkthrough', data: { input: 7 } });
scene.command({ op: 'patch', data: { input: 9 } });
scene.command({ op: 'seek', step: 2 });
scene.command({ op: 'play', interval: 1800 });
scene.command({ op: 'pause' });
scene.command({ op: 'reset' });
```

Equivalent direct methods: `show(template, data)`, `patch(data)`, `seek(step)`, `play(interval)`, `pause()`, `reset()`, `getState()`, and `destroy()`.

- Steps are zero-based. Invalid steps and unknown templates throw errors.
- Patches merge top-level data properties. Arrays are replaced as a whole.
- `show` loads defaults and resets playback and local selection. It validates the next scene before changing the current scene.
- `reset` preserves current data, resets playback to the beginning, and clears passage selection and rewording. Gallery **Reset example** reloads the template defaults.
- `play` accepts an interval in milliseconds, minimum 80. Playback stops at the last step. Playing again from the end restarts it.
- `getState` returns a JSON copy of data, playback position, and local interaction state.
- Each change also dispatches a `clarity:change` CustomEvent on the mount target. Its `detail` is the current state.
- JSON commands are dispatched by an allowlisted operation switch. No `eval`, generated scripts, external assets, or network calls are used. Text supplied in data is HTML-escaped.

### Data contracts

All templates support `title` and `subtitle`. See `Clarity.defaults` for complete example data and `Clarity.catalog` for identifiers.

```js
scene.show('conversation', {
  title: 'A new explanation',
  passages: [
    { text: 'A precise statement.', plain: 'A simpler version.', detail: 'Additional context.' },
    { text: 'The next statement.', detail: 'More context.' }
  ]
});
scene.patch({ passages: [...scene.getState().data.passages,
  { text: 'A newly arrived passage.', detail: 'An incremental update.' }
] });
scene.seek(2);
```

The conversation template follows playback until the user scrolls, interacts with the passage area, or selects a passage. **Return to playback** resumes following. Wheel, touch, pointer, and keyboard navigation detach the reading position from playback. Rewording toggles supplied text; it does not call an AI.

The `walkthrough` template is a prepared five-step example of `(input + 2) * 3`. Its labels and commentary are specific to this example. Replacing the displayed code does not execute it or generate a new trace. Similarly, `compare` illustrates one specific mutation-versus-copy difference, and `equation` has a fixed linear expression. These are initial templates to extend, not general interpreters.

`pipeline` currently accepts four nodes with `id`, `label`, `detail`, and numeric `x`, `y` in its SVG coordinate space. `field` currently exposes eight frames of a synthetic analytic scalar field and a `selected: [column, row]` pair (18 columns, 8 rows). It is explicitly not a numerical simulation. A real solver adapter would replace the sample field generation and connect data events to `patch`.

## Architecture and limits

The renderer, interactions, and playback run locally. No AI backend, VS Code extension, solver adapter, debugger, arbitrary equation parser, or persistent session database is included. Dragging a graph node rearranges the explanation; it does not change program execution. Rendering updates the selected scene's DOM; it is not yet an incremental virtual-DOM engine or a benchmarked large-data visualization library.

To connect a model later, give it the compact command definitions and send approved structured commands to `scene.command`. To connect a data stream, call `patch` from the relevant event handler. Bulk datasets should stay outside the model context. The demo gallery exposes `window.scene` for experimentation.

## Rebuild

```sh
python3 build.py
```

This regenerates the gallery, the six standalone templates, and the ZIP archive using only Python's standard library. Source files are in `src/`. The separate root-level `Clarity_HTML_Library.html` is the self-contained gallery for easy sharing.

The layouts respond to narrow screens, use native buttons and inputs, provide keyboard interaction for graph nodes, and honor `prefers-reduced-motion`. This is an initial library, not a completed accessibility audit or a performance guarantee.
