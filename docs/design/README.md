# Design documents

| Document | What it covers |
| --- | --- |
| [`a2-board-spec.md`](a2-board-spec.md) | The A2 design: state is the board, the chalk lifecycle, the needs corner, the `board` tool, safety properties, wireframes, the three build slices, and the review rulings adopted for the build. |
| [`../../page/CONTRACT.md`](../../page/CONTRACT.md) | The store, command and gate contract that the shell, the MOCK adapter and the bridge adapter share. Section 5 is the decision gate. |
| [`../../page/ENGINE.md`](../../page/ENGINE.md) | The scene engine API and skin hooks. |
| [`../../page/EXTENDING.md`](../../page/EXTENDING.md) | How to add a component or a scene. |
| [`../../bridge/SETUP.md`](../../bridge/SETUP.md) | How the bridge connects to a session, its security model, what was tested and what remains open. |
| [`../../phone_mirror/SCHEMA.md`](../../phone_mirror/SCHEMA.md) | The phone mirror's data schema and privacy rules. |
| [`../../concepts/`](../../concepts/) | The three scripted concepts that A2 grew from. |

CONTRACT.md stays beside the page source it describes, because the page's other documents and code comments refer to it by that path.

Finding codes such as B1, K1, S1 or W3 in code comments and test names refer to findings from the design and code reviews. The review notes themselves are not part of this repository; the rules they set are stated in these documents and enforced by the tests.
