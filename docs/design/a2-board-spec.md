# Clarity A2, the blackboard first. Design spec

Design spec for Clarity A2, 11 Dec 2026. This is a design, not a tested build. The rulings of the design review that followed are summarised in section 9 and are binding on the build. Project names in the examples are samples.

## 0. Diagnosis

In the trial sessions the user kept asking, in different words, for three things: what is running, what state each project is in, and what needs them. The earlier page is built around passages, so state only shows up while a passage mentions it. A2 reverses that. **State is the board, and narration is chalk drawn on that state.** Explanations arrive, draw, and then settle into the drawing. The board never scrolls.

## 1. What the board shows at a glance

### 1.1 Two levels, one camera
* **Overview board.** One tile per project, in the priority order of the user's task list. Positions are fixed and never reshuffled. Paused projects are drawn small and faint at the bottom.
* **Project board.** One per project. Clicking a tile dives the camera in. Pulling back returns to the overview.

### 1.2 What every tile and board draws
1. **Pipeline.** Steps form a horizontal chalk line of stations.
   * Done stations are solid dots.
   * The current station glows with a slow pulse, the only animation on an idle board.
   * Next stations are dotted outlines.
   * Blocked stations get a coral bar.
   * A station waiting on the user carries a purple hourglass.
2. **Workers at their station.** Each glyph is shaped by activity: a lens for reading, a turning dashed ring for planning, a nib for editing or building, a ticking dial for testing or reviewing, an hourglass for waiting for you. The label is a role and never a name: builder, reviewer, researcher, writer, checker, fresh reader, planner. The main session has its own glyph labelled Claude.
3. **Runs as rings.** Each run is a ring that fills clockwise with "60 of 100" inside. Remote runs get a small cloud or terminal mark with "on the cluster" or "in another session". When nothing runs, the board says "No simulation running".
4. **Changed since you last looked.** Each changed item gets a chalk circle with a purple dot. A tile shows "2 changed". The top line says what changed in plain words. Marks clear after 3 s in view with the window focused, or on Mark seen.
5. **Freshness.** Every item shows how long since there was news of it. At 30 min or more it turns grey with "Last heard 40 min ago". A grey board is never drawn as live.

### 1.3 Fixed needs-you place
* **Where.** The top right corner, fixed to the screen. No camera flight moves it, which removes the K1 hazard (a control moving under a resting pointer) from the board.
* **Collapsed.** A purple tab reading "5 need you" plus the first item's line, about 56 px tall. The board keeps at least 75 percent of a 1366x768 screen.
* **Open.** A 340 px panel showing one item at a time ("1 of 5") and answering one by one by default.
* **Order of items.**
  1. Open decisions (propose).
  2. Open questions (ask).
  3. Things only the user can do, from the board's needs list.
* **Approve buttons.** Never anywhere except this panel's decision card.

### 1.4 Bottom line
One full-width line at 22 to 26 px saying what Claude is doing now. A small note, "Claude says this, not observed", appears whenever the state was declared rather than observed. It shows once per board.

## 2. Transform, do not scroll

### 2.1 Chalk lifecycle
1. **Write.** Beats draw at their targets. The cue word is chalked at 22 px or more beside the thing it names, in that thing's colour. The active sentence sits in the bottom line with the previous one dimmed above it.
2. **Settle.** 2 s after the last beat the sentences leave. What stays is the change to the drawing. The cue word stays as a 13 px label on its target, one label per target, newest wins.
3. **Fade.** At most three passages of chalk are visible: 100, 60 and 30 percent.
4. **Erase into the tray.** Older chalk is wiped (a cut under reduced motion) into a single numbered thumbnail strip along the bottom edge. Pressing a thumbnail replays it, then offers Return to live. The tray replaces the scrubber, the position line and the history column. Page height never grows.

### 2.2 The user's voice on the board
The user's question is written in purple at 24 px at the place, above the target's title. The answer is chalked under it. When it settles, the question shrinks to a purple speech mark, and pressing it replays the exchange.

### 2.3 Decisions drawn
* **Claude's own decisions.**
  * Drawn as a fork in the pipeline, with a one-line consequence per branch.
  * The chosen branch is solid in Claude's colour. Rejected branches stay faint with a one-line reason, then go to the tray.
  * A small branch stub remains. Pressing it replays why.
* **The user's decisions.**
  * An ask is a purple fork with dashed branches and the user's hourglass on the stem.
  * A propose is a closed gate across the pipeline at the target station, with the summary on the gate.

### 2.4 How the user's answer changes the drawing
1. **Answer.** The chosen branch goes solid and is labelled in purple ("You chose keep out"). The others fade to the tray and the hourglass leaves. The glow moves on if the next station was waiting. Answering approves nothing.
2. **Approval.** The gate is drawn half open with "You approved the full run" only after the store records approval. The run ring appears only on runStarted. Until then the gate reads "Approved, not started". Cancel draws the gate closed with a coral cross.
3. **Correction of an assumption.** Everything resting on it gets a coral dashed outline. Revisit then redraws each item:
   * kept erases the outline,
   * changed morphs it,
   * redo brings the glow back,
   * dropped sends it to the tray.

## 3. Mapping tools and verbs

### 3.1 Scoping by id, no schema change
Ids follow the form `kind:project/name`, for example `step:sample-paper/table`. The page groups anything prefixed with a project onto that board. Items with no prefix go to the last focused project, marked "Not tied to a project".

### 3.2 Tools
| Tool | Board change |
| --- | --- |
| narrate | Draws on the board of the project in `about`. Title is the heading while current. Beats follow the lifecycle. `in_reply_to` writes the user's question in purple. `next` draws up to 4 dotted future stations, and a matching observed edit turns one solid. `rests_on` links to assumptions. `certainty` sets the line: guess dotted, likely dashed, checked solid. |
| show | Places an object. Code is line bars at distance and real text close up. |
| status | Sets Claude's glyph by phase. `refs` moves it to a station. `detail` goes in the bottom line. |
| assume | Dashed note in the margin with a "This is wrong" control. |
| ask | Purple hourglass at the station, with a thread to its card in the panel. Meanwhile text sits beside the working glyph. |
| propose | Closed gate glyph. The engine card sits in the panel unchanged. |
| revisit | Redraws as in 2.4, item 3. |
| reply | Bottom line only, then the tray. |
| report_run | Fills the ring, and ended closes it. Marked REPORTED. |
| inbox, canvas_url | Nothing drawn. |

### 3.3 Verbs
* **focus.** The camera frames the target and dims the rest.
* **unfold.** The camera dives into the target and draws its internals.
* **transform.** A morph in place, with the old form leaving as a "was" ghost in the tray.
* **compare.** Side by side with differences in coral. Combined with annotate, it also draws Claude's fork.
* **annotate.** A chalk note: warning is coral, question carries a question mark, value is written on the part.
* **flow.** A labelled token travels along the path.
* **assemble.** The pieces fly into place.
* **explain.** A sub-drawing at the chosen depth.
* **show_evidence.** Pins attach and the line turns solid. Only ids the bridge observed are accepted.

### 3.4 New things, kept minimal
1. **A new `board` tool, bridge 0.5.0.** Closed schema, one line per field, no angle brackets. Section 9 lists the schema fixes the review added.
   * `project` matches `^project:[a-z0-9-]{1,40}$`.
   * `title`: at most 40 characters. `order`: an integer. `paused`: a boolean.
   * `steps`: at most 12, each with id, label (at most 40) and state (done, now, next, waiting_you or blocked).
   * `workers`: at most 6, each with role (builder, reviewer, researcher, writer, checker, fresh_reader or planner), at (a step id), doing (at most 60) and phase.
   * `runs`: at most 4, each with id, label (at most 40), done, total, unit (at most 12), state (queued, running, ended or failed), where (here, cluster or other_session) and heard_min.
   * `needs`: at most 8, each with id, text (at most 120) and step. The user answers through the composer using the existing ask event, with refs to `board:slug#need-id`. No new event kind.
   * The bridge stamps `as_of`, and board state is always shown as declared.
2. **Last-looked state** is kept page-local in localStorage (section 9).

**Working rule for the main session.** Call `board` whenever an entry in the user's task list moves, a worker starts or ends, or a run's progress is checked.

## 4. Hard safety properties
1. **Approvals are explicit and never automatic.** Decide and acknowledge stay human only. There is no default and no preselected option. The decision card lives only in the panel, never on the overview, tiles or board. Page approvals are records of intent, not permissions. The phone keeps its approvals elsewhere.
2. **The gate is unchanged.** All of CONTRACT section 5 holds: the hash-bound decide with stale hash refusal, needsAck and the narrow ackSkipped, the corrected-assumption mark with "I checked, it still holds" and "Ask Claude to recheck", one approval for one run, and nothing approvable while replaying or disconnected.
3. **K1 and re-arm.**
   * Decision buttons, the acknowledgement and "I checked, it still holds" are unavailable for about 1 s after the card appears, changes or moves, and while any motion runs.
   * New in A2: the same re-arm covers question options when the stack brings the next card in.
   * The stack never slides a decision under the pointer. It shows "Next is a run that needs your approval, show" instead.
   * A held Enter never answers or approves.
   * Waiting buttons are aria-disabled.
   * The panel is fixed to the screen.
4. **The mock is never presented as live.** In MOCK mode every board carries a large faint "Sample board" watermark, the header says MOCK and never LIVE, the MOCK agent is never called Claude, and sample projects are visibly samples. Over the bridge, boards show the declared note, runs say REPORTED, stale items are grey, and Connected appears only when the connection is live.
5. **Text is rendered as text.** Use textContent or SVG text nodes, never innerHTML. Numbers are coerced and bounded. The CSP stays at default-src none with hashed scripts. The bridge refuses angle brackets and control characters. Lookups use own properties only.

## 5. Wireframes

### 5.1 Overview board, live, 1366x768
```
+-----------------------------------------------------------------------------------------+
| Clarity   All projects       3 running    5 need you    4 changed since 09:10   LIVE   |
+------------------------------------------------------------------+----------------------+
|                                                                  | 5 need you           |
|  Sample paper A                                   (o) 2 changed  | Keep the sample      |
|  @-----@-----@=====(*)- - - -[ ]- - - -[ ]                       | defect as a limit?   |
|  draft figs  tables check     send      revise                   |      Open            |
|                     [nib] builder                                +----------------------+
|                     (( 60 of 100 ))  sample rerun on the cluster |
|                                                                  |
|  Sample seminar B                                 ? 2            |
|  @-----@-----(*)- - - -[ ? ]- - - -[ ]                           |
|  S1    S2    S3        captures    S4                            |
|              [chalk] writer   [hourglass] waiting for you        |
|                                                                  |
|  Sample package C                                                |
|  @-----@-----@-----@=====(*)                                     |
|                          [dial] reviewer                         |
|  No simulation running                                           |
|                                                                  |
|  Sample tool D  @---(*)- -[ ]      [nib] builder                 |
|  paused  Sample idea E   Sample study F   (small, faint)         |
+------------------------------------------------------------------+----------------------+
| Claude is planning the Session 3 outline                  Claude says this, not observed |
+-----------------------------------------------------------------------------------------+
```
Legend: `@` done, `(*)` glowing current, `[ ]` next, `[ ? ]` waiting on the user, `(( ))` run ring, `(o)` changed.

### 5.2 Project board mid-explanation
```
+-----------------------------------------------------------------------------------------+
| <  All projects    Sample paper A    2 steps done, run now 60 of 100   LIVE  | 5 need you |
+------------------------------------------------------------------------------+------------+
|  @-----@-----@=====(*)- - - -[ ]- - - -[ ]                                    |
|                     | why the table is rebuilt                                |
|                     v                                                         |
|     +-----------------------+            +-----------------------+            |
|     | sample table, v1      |  ======>   | sample table, rebuilt |  (dashed,  |
|     | cases    passed       |   rerun    | cases    passed       |   not yet  |
|     | 100      92           |   tighter  | 100      ?            |   checked) |
|     +-----------------------+            +-----------------------+            |
|            ^                                    TIGHTER TOLERANCE              |
|            | faint, previous passage           (cue word, 24 px, amber)        |
|        "only passed cases count"  (60 percent)                                 |
|                                                                                |
|     [nib] builder at "table"        (( 60 of 100 ))  on the cluster            |
|     assumption  as tolerance is final   (dashed note, This is wrong)           |
+--------------------------------------------------------------------------------+
|  The old numbers came from a looser tolerance                      (dimmed)     |
|  So the table is rebuilt once the TIGHTER TOLERANCE rerun ends     (24 px)      |
+--------------------------------------------------------------------------------+
| tray  [1] [2] [3] [4]  [5 now]                                 Return to live   |
+--------------------------------------------------------------------------------+
```

### 5.3 A question needs the user, answering one by one
```
+-----------------------------------------------------------------------------------------+
| <  All projects    Sample paper A                                     LIVE               |
+-------------------------------------------------------------+---------------------------+
|  @-----@-----@=====(*)- - - -[ ? ]- - - -[ ]                | Needs you      1 of 5     |
|                            .   |  purple hourglass           |                           |
|                   - - - - - - -+- - - - - - -                | Sample paper A            |
|                 /  dashed purple fork          \             | Keep the sample defect    |
|        keep as a limitation               leave it out       | as a limitation?          |
|        one paragraph in 5.2               no change to text  |                           |
|                                                              | Why I ask  It was found   |
|  ~~~~~~~~ thin purple thread to the panel card ~~~~~~~~~~~~~>| in 9 sample files         |
|                                                              | [ Keep as a limitation ]  |
|   [nib] builder keeps rebuilding the table meanwhile         | [ Leave it out ]          |
|                                                              | [ Write my own answer ]   |
|                                                              |                Skip  Next |
+-------------------------------------------------------------+---------------------------+
| Claude is waiting for you on one question                Claude says this, not observed |
+-----------------------------------------------------------------------------------------+
```
After the user presses Leave it out:
* That branch goes solid with "You chose leave it out".
* The other branch fades to the tray.
* The hourglass leaves the station.
* Card 2 of 5 slides in, with its options unavailable for about 1 s.
* If card 2 is a decision, the panel first shows "Next is a run that needs your approval, show".

## 6. Build order, three slices
Each slice is reviewed independently before the next starts. Each must run in Chrome and Edge at 1366x768 and 1280x800.

### Slice 1. See it
**Build.**
* Bridge 0.5.0 with the `board` tool: closed schema, journaled, as_of stamped by the bridge, unit tests and fake-client end-to-end tests.
* Overview and project boards: pipeline, worker glyphs, run rings, empty states, changed marks kept page-local, greying.
* The needs-you corner, collapsed and open, with one-by-one answering through the existing answer event. Decisions are listed with Review, which opens the existing card in the panel, read only in Slice 1.
* A MOCK fixture.

**Checks.**
1. **Glance test.** A cold reader, from the overview alone, names within 10 s:
   * what is running,
   * whether any simulation runs,
   * how many items need the user,
   * what changed.
2. **Space and fixed panel.** The board takes at least 75 percent of the screen with the panel collapsed. The panel stays in the same place through 20 camera flights, and nothing covers its controls.
3. **Empty state.** "No simulation running" shows when nothing runs.
4. **Greying.** heard_min 40 shows grey with "Last heard 40 min ago".
5. **Approve buttons.** None outside the panel (DOM check).
6. **One by one.**
   * One answer sends exactly one message, with no decide in the journal.
   * Card 2's options are unavailable for about 1 s.
   * A held Enter answers nothing.
   * The stack never auto-advances into a decision.
7. **Text as text.**
   * Labels containing an img onerror, an entity and a script tag render literally.
   * The bridge refuses angle brackets.
   * An innerHTML mutant is caught.
8. **MOCK honesty.**
   * MOCK shows the watermark, never LIVE, and never calls the agent Claude.
   * Over the bridge, the declared note and REPORTED show.
9. **Schema refusals.** The bridge refuses:
   * unknown fields,
   * a 13th step,
   * a role outside the enum,
   * multi-line text.

### Slice 2. Explain on it
**Build.**
* Narrate draws on the project board using the verb mapping in 3.3.
* Chalk lifecycle and the tray, with replay and Return to live.
* The user's question in purple.
* Claude's forks drawn through compare and annotate.
* No bridge change.

**Checks.**
1. **Chalk limit.** After 10 passages, at most 3 passages of chalk are visible. Scroll height equals viewport height at every beat.
2. **Verbs.** Each of the 9 verbs has a fixture and a screenshot check.
3. **Tray.** Each tray item replays, and Return to live restores the live board.
4. **Text sizes.** The cue word and the active line are at least 22 px. No visible text is under 11 px.
5. **The user's question.** Purple at 24 px, and it does not cover the target's title.
6. **Evidence.** A line turns solid only through show_evidence with observed ids. A fabricated id is refused.
7. **Reduced motion.** Under reduced motion every movement is a cut.
8. **CSP.** Zero content security policy violations; the SVG chalk uses no inline style attributes.
9. **Earlier checks.** All earlier browser checks pass, or each is ported with a note.

### Slice 3. Decide on it
**Build.**
* The gate glyph, with the engine card in the panel.
* Answers redraw forks.
* Corrections are drawn coral dashed, and revisit redraws them.
* report_run fills rings.
* The gate glyph follows the decision state.
* No bridge change.

**Checks.**
1. **Gate tests.** All existing gate tests pass with the card in the panel:
   * needsAck and the narrow ackSkipped,
   * the corrected mark with both actions,
   * stale hash,
   * replay and disconnected,
   * K1 and re-arm,
   * held Enter.
2. **Re-arm mutant.** A mutant that removes the re-arm on the panel's card slide is caught.
3. **Approved, not started.** The gate shows this until runStarted, and no ring appears before then.
4. **Answer redraw.** Within 1 s of an answer the chosen branch is solid with the user's words in purple.
5. **Corrections.** A correction marks every dependent item on the board and in the panel. Each revisit verdict redraws as specified.
6. **Final gate.**
   * An independent review of the whole A2 tree with bridge 0.5.0.
   * An isolated cold read by a reader with no project context.
   * A 15-minute think aloud with the user.
   * Success is zero "what is running" questions.

## 7. Assumptions and limitations
* **Declared, not observed.** The state is only as true as Claude's reports. With hooks off, nothing on the board is observed. Other sessions are visible only through files this session reads. The declared note, the last-heard age and the greying keep this honest.
* **Needs list.** The needs list is answered through the composer, not buttons. A Done button would need a new event kind, which would need its own review.
* **Inference.** The user's needs were inferred from one session's messages. This is a design, not a tested build.
* **Independence.** The designer does not certify the slices. Each slice gets an independent review and a cold read. The tray supersedes the earlier history column and rail.

## 8. Lessons behind the design
1. **Standing questions.** Standing questions (what is running, what needs me, what changed) must be answered by persistent drawn state before any narration. Evidence: 6 of 15 page messages in one session asked for running work or state. Limitation: one session.
2. **Answer stacks.** Advancing a one-by-one stack is a control moving under a resting pointer. Re-arm must cover question options, and a stack must never auto-advance into an approval. Evidence: the K1 mechanism. Limitation: design reasoning only.

## 9. Review rulings adopted for the build

A design review followed this spec. Its rulings are binding on the build and are summarised here. Finding codes (S1 to S11, W1 to W7) are the ones used in code comments and test names.

### 9.1 Question re-arm, adopted
* The option buttons re-arm, and "Write my own answer" re-arms if it sends anything. Skip and Next send nothing, do not re-arm, and stay out of the options' positions.
* The same rules as for decisions: the wait is shown on the button, which is aria-disabled; the handler itself refuses the press; a press whose pointer down or Enter came during the wait never counts; auto-repeat Enter is refused; the wait counts from when the card becomes visible, and opening a collapsed panel counts as appearing.
* Tests: a click on card 2 at 0.3 s sends nothing and one at 1.2 s sends exactly one; pointer down at 0.9 s and up at 1.2 s sends nothing; holding Enter through the advance answers nothing; mutants that remove the re-arm or the handler refusal are caught.

### 9.2 Look state is page-local, not journaled
* Reasons: the journal is size-capped, a journaled human op can be forged by anyone holding the page token, and seeing something on one device should not clear it on another.
* The key is bridge session id plus item id plus a bridge-assigned revision, never Claude's text. Missing, corrupt or cleared storage marks everything changed. "Seen" is never written while the window is unfocused, replaying or disconnected. The tooltip says the marks are per device and per browser.

### 9.3 `board` schema fixes
* **S1.** "No simulation running" is built from the store's active runs plus the board's queued or running runs; a board 30 min old or more says "No run reported, last heard N min ago" instead. Board run ids have their own namespace (`run:slug/name`) and never merge into the store's runs. A board run id that collides with a store run id is refused.
* **S2, S3.** heard_min is a required integer from 0 to 100000. Displayed age is heard_min plus the time since as_of. A board greys at 30 min. Workers carry a required heard_min, and any item 30 min old or more greys.
* **S4.** workers[].at and needs[].step must name a step on the same board; ids are unique and match `^[a-z0-9-]{1,30}$`.
* **S5.** A waiting_you step needs a need on it, and a need cannot sit on a done step. The worker phase "waiting" is split into waiting_you (its step is waiting_you) and waiting_run (a run is running).
* **S6.** Role `claude` is refused in workers. Claude's glyph comes only from status and observed events, and in MOCK no worker says Claude.
* **S7.** An answered need shows "You answered at HH:MM, waiting for Claude" and leaves the count without being deleted. `board` is a store component whose parts are its need ids.
* **S8.** Run numbers are integers with 0 <= done <= total and total from 1 to 100000; queued with done > 0 is refused; a running run with done = total shows "finishing".
* **S9.** Each call fully replaces the project's board, a board can be removed explicitly, and a paused board cannot have a running or queued run.
* **S10.** Only the latest board per project is kept, in its own slot under its own byte cap.
* **S11.** The declared note is persistent and small, order runs from 0 to 99, and sorting is stable.

### 9.4 Gate rules kept at least as strong as CONTRACT section 5
* **W1.** In Slice 1 the decision card opened from the panel is read only; approvals are made on the older page until the Slice 3 gate tests exist.
* **W2.** Three press guards: the decision id and hash are recorded at pointer down or key down; a press that starts while the button is unavailable never counts; the handler refuses whenever the button is shown unavailable.
* **W3.** The card prior is keyed by the decision's target, or each decision gets its own card.
* **W4.** The re-arm is keyed by proposal id plus configuration hash, Adjust and Cancel are never held, the re-arm runs again after replaying or disconnected, opening the collapsed tab counts as appearing, and a row moving inside the card re-arms Run full. His own changes inside the card do not re-arm it.
* **W5.** Board motion moves the card by 1 px or less. Dropping the pointer hold is a stated design change.
* **W6.** Decision and acknowledgement attributes are honoured only inside the right card's choices row.
* **W7.** The CSP is `script-src 'self'` with `style-src-attr 'none'`, so the SVG chalk uses no inline style attributes. Slice 2 checks for 0 CSP violations.
