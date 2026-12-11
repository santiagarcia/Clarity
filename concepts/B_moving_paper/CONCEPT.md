# Concept B, the paper that moves

Open `concept.html` in a browser. It is one offline file and makes no network requests. It plays the
shared scenario in two minutes. Everything on it is scripted to show the idea. No live Claude session is
behind it, and the page says so in its header, under its title and on every reply.

## The idea

The conversation is a typeset scientific paper that Claude writes while it works, in the spirit of Distill
articles, Bret Victor's explorable explanations and a good Beamer handout. There are no dashboard cards.
The page has three columns.

* **The paper** in the middle. Sentences appear word by word with a karaoke wash behind the words just
  written. Space for each paragraph is reserved when it starts, so the text never jumps as it fills in.
* **Claude's state** on the left, fixed. One of Reading, Planning, Editing, Testing or Waiting is lit,
  with a short line saying what exactly, for example *Reading assemble in fem.py, line by line*. Under it are
  the explanations Claude holds, each with a five tick confidence meter. Ruled out explanations are
  struck through, with the reason in red.
* **Margin notes** on the right, Tufte style. They hold evidence, what is not checked yet, what kind of
  picture a figure is, and an invitation to try something.

The eight sections follow the scenario. A bar is drawn as the sentence names it. Element blocks fly from
the bar onto the diagonal of K as the words *first, second, third, fourth* are written. The code's node
displacements climb in red beside the blue hand formula, and a brace reads *four times, the element
count*. The code listing is scanned line by line, line 5 turns red, and the token `L` unfolds into a drawing
of the whole bar against one element `Le`. The one letter fix is an inline marked passage with Approve,
Not yet and Ask. A scripted pointer for Santiago approves it, the letter `e` drops into line 5 of the
listing above, and the rerun slides the tip back along a ruler until it lands on 0.050 mm. Then Santiago's
own question appears with his circle around K, and Claude answers with springs in a row.

## What makes it communicate

* **Words and pictures are one object.** Every underlined noun has the same colour as the thing it
  names. Hovering lights that thing in every figure. If the figure has scrolled away, a live copy of it
  peeks up next to the word. Clicking opens a small ask box with scripted questions and answers.
* **Numbers are arguments you can test.** The element count and the load are draggable in the text.
  Drag *four* to *six* and figure 1 redraws with six elements, figure 3 rescales, the brace reads *six
  times*, and every value in the prose updates. Claude reacts, for example that one element hides the bug
  and that refining the mesh makes it worse. This turns the key insight, error equals element count, into
  something the reader finds with a hand.
* **Uncertainty has a typography.** A dotted amber underline is a guess, a solid teal one with a tick has
  been checked. The guess in section 1 turns solid at the moment the rerun lands. The last section lists
  what was checked and what was not, and one open item stays dotted.
* **Provenance in every caption.** Each caption says where the picture comes from. Figures 1 to 5 come
  from inputs or the solver, figure 6 is marked as an illustration.
* **Approval is part of the prose.** The proposal states what changes, what does not and what Claude
  expects. Nothing in the listing changes until approval. Not yet holds it, and the margin note changes
  from *Nothing changed yet* to *Changed* when it is approved.
* **Your place is kept.** Scrolling back detaches the page from the writing head. A pill says
  *You are reading section 2. Claude is writing section 5. Return to live.* The transport has play, pause,
  scrub, numbered section ticks and speed, and the keyboard works (space, arrows, Enter on a word, Escape).
* **Reduced motion** shows each sentence at once, jumps figures to their states and removes transitions.

## Weaknesses

* **It is linear.** A paper suits one investigation with a clear story. Parallel work, such as several runs
  or agents at once, has no natural place here except more margin notes.
* **Writing as prose is slow to scan.** A reader who wants only the status must read the left column.
  The words cost tokens and attention that a diagram view would not.
* **Bespoke figures.** Each figure here is hand built. For real use they would have to come from a library
  of reusable figure types driven by short commands, and only the karaoke text, the noun links and the
  hedge marks are generic now.
* **Earlier text stays historical.** Section 1 still says the code reports 0.200 mm after the fix, which is
  right for a record but can confuse a skimmer. Only the uncertainty marks update in place.
* **Width.** The three column layout needs about 1240 px. Below that the left column moves into the top bar
  and margin notes drop inline, which loses some of the effect.
* **Interaction is scripted.** Free text questions are matched to the closest scripted answer, and the page
  says so.

## Files

* `concept.html`, the concept.
* `keyframe_1.png` to `keyframe_6.png`, at 1440 by 900. They show the bar being drawn, a block flying onto K,
  the factor four with two explanations struck, the unfolded line 5, the proposal waiting with the pointer
  moving to approve, and the answer at K with a question asked by clicking K.
* `shoot_keyframes.py` makes the key frames with installed Chrome through the DevTools protocol, using
  only the standard library (`python -I -B shoot_keyframes.py`). It also checks with real input that
  dragging the element count works, that Not yet holds and Approve applies, that scrolling back shows the
  return pill, that reduced motion is honoured, and that there are no page errors or outside requests.
