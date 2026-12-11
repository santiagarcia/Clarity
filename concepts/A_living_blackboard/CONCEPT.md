# Concept A, the living blackboard

Open `concept.html` in Chrome or Edge. It plays the scripted scenario in two minutes. Space pauses, the arrows jump five seconds, the bar at the bottom scrubs, and the word "paper" switches the deep ink board to a cream page. Everything is scripted. Nothing here is a live Claude session.

## The idea

There is one board and it never resets. Claude explains by drawing on it, and the camera is how Claude directs your attention. Each object is drawn stroke by stroke when it first appears and then keeps its identity. The four element stiffness blocks lift off the bar and fly into the global matrix. The numbers of the displacement vector fly across the board and become the points of the plot. The bar later turns into four springs in a row. Nothing pops in out of nowhere, so you can always see where a thing came from.

Zooming in is how things open. To show the bug the camera dives into the letter L on line 12. Inside the letter there is a small bar with a coral brace over the whole length and an amber brace over one element, and the two stiffness values. When the camera pulls back, the letter is just a letter again.

At the end the camera pulls back to the whole board. The investigation is now a map, with a faint trail through the places Claude worked, in the order it worked. The board is the history, so going back means moving there or scrubbing back.

## What makes it communicate

Colour is a vocabulary, not decoration. Teal is what the code computes, amber is the hand formula and the fix, coral is the error and its cause, and plum is Santiago. The karaoke subtitles use the same colours, so when the words "four times less" light up in coral, the coral brace on the plot glows at the same moment. Clicking a lit word points at its object.

Line style shows how sure Claude is. A dashed line is not checked yet and a solid line is checked. The three guesses start dashed. Two get struck out because their factors are 2 and 1000, not 4. The third stays dashed until the rerun passes and only then turns solid. The note saying that only one load case was tested stays dashed at the end, on purpose.

Claude's state has a body. A small pen glyph travels to wherever Claude is working and changes shape with the activity. It is a lens for reading, a turning dashed ring for planning, a nib for editing, a ticking dial for testing, and an hourglass for waiting on you. The same word sits quietly at the top right, with one line on what is still uncertain.

Santiago can reach in. Clicking any object (the bar, an element, the matrix, the tip value, the letter L, the proposed fix, the springs) pauses the story. A plum ring is drawn round the object and two or three questions are offered, or he can type his own. Claude answers in the subtitles while the camera frames the object, then he returns to the story. The fix is shown as a dashed amber "Le" that does nothing until "approve" is clicked. "Not yet" leaves the proposal dashed.

## Weaknesses

1. It is authored. Each beat, camera move and morph here was choreographed by hand. A live system needs a grammar of reusable moves such as assemble, fly to, unfold and morph that Claude can call with little data. Whether the result still looks this deliberate is the main open question.
2. One board grows crowded. After eight chapters the overview is dense and the small text cannot be read. A real session would need to fold finished regions into labelled thumbnails, or start a fresh board per question with links between them.
3. The camera takes control. Gliding and diving are vivid, but someone who wants to read the code at their own pace has to pause. A "hold this view" lock and free panning are not built yet.
4. Deep zoom is a trick that does not scale. It works for one letter. Unfolding a whole function or a mesh the same way needs a level of detail system.
5. Speed is not measured. The engine renders every frame from the scene time, which makes scrubbing exact, but no latency was measured against a live agent.
6. The replies to typed questions are matched on keywords from a small scripted set. They show the interaction, not understanding.
7. Accessibility is partial. Reduced motion turns the camera moves into cuts and the writing into instant appearance, and subtitles carry all the content. Colour carries meaning, so the dashed or solid line style and the plain words in the subtitles act as a second channel for anyone who cannot tell the colours apart. There is no screen reader pass yet.

## Key frames

`keyframe_01_assembly.png` element blocks flying into the matrix.
`keyframe_02_factor_four_and_guesses.png` the factor of four linked to the four elements, guesses being ruled out.
`keyframe_03_zoom_unfolds_L.png` inside the letter L.
`keyframe_04_fix_waits_for_approval.png` the dashed one letter fix and Santiago's pointer on approve.
`keyframe_05_rerun_lands.png` the tip lands on the hand formula and the guess turns solid.
`keyframe_06_santiago_points_and_asks.png` Santiago circles the matrix and asks.
Extras show the spring answer, the whole board, and a viewer pointing and asking.
