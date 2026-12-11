# Concept C, the work as one spatial map

Scripted concept. Nothing here is a live Claude session. Every word, reply and approval is prewritten.

## The idea

The whole session lives on one zoomable sheet of engineering paper. Each thing Claude touches becomes a place on it, the question, the possible causes, the bar, the stiffness matrix, the tip displacement, the code, the L versus Le unfolding, the proposed edit, the rerun and what is still unchecked. Places stay where they were put, so the map becomes a memory of the work. Threads join places that are related. Claude moves across the map as a small ring, and a cinematic camera flies to whatever it is talking about with a smooth zoom out and in (the van Wijk and Nuij path), so you always know where you came from. The path Claude took stays on the paper as an amber trail with numbered stops, and that trail is the history. Click a number or drag the scrubber to replay from there.

## How every visual carries meaning

A solid thread is checked. A soft, dotted and blurred thread is not checked yet. A green thread is confirmed by a test. A struck through cause with a cross is ruled out, a cause with a check is confirmed. The ring shows what Claude is doing now, and its colour matches the panel at the top right (reading, planning, explaining, testing, editing, waiting for you). Purple always means Santiago, his question, his pointer and his decisions. The four element colours are the same on the bar, on the blocks that fly into K and on the L versus Le drawing, so a word and its picture share a colour. Red is the bug and its consequences, green is the corrected value.

Zooming changes what a place shows, not only its size. Far away the code is a column of grey bars with line 5 in red. Closer it becomes its lines. Closer still the values flowing through the call appear beside them (Le equals 0.25 and is never used, k equals 2e7 N/m). The matrix goes from a coloured sparsity pattern, to numbers, to the sum behind each entry (k plus k). The bar gains element and node labels and the Le dimension.

## The scenario on the map

Claude reads bar_fe.py while a scan line moves down it, then lists three causes as soft nodes. It draws the bar, then each element drops its two by two block into K, where shared nodes add up to two. A token carries u equals K inverse F to the nodes and the 0.200 mm tip to the displacement axis, where the hand formula marks 0.050 mm and a bracket says exactly 4 times. Evidence threads then rule out the load and the units and point at the element stiffness. The L of line 5 lifts out and unfolds into the whole bar against one element. The one letter edit waits behind Approve and Not now while the ring turns purple for waiting for you. After approval the line turns green, the rerun lands on 0.050 mm and a green thread joins it to the hand formula. A soft place stays open for other callers of solve_bar. Santiago's pointer lands on K and his question appears beside it, Claude boxes the factor k, shows EA over L against EA over Le, ripples every entry and writes K code equals K true over 4, so u code equals 4 u true. The camera finally pulls back to the whole map with a legend.

## Trying it

It autoplays for 112 seconds. Space plays or pauses, the arrows jump 5 seconds, plus and minus zoom, 0 shows the whole map, F follows Claude again. Drag to pan and scroll to zoom. The camera then stops following until you press Follow or Play. Click any place to point at it and ask. A purple pin marks the spot, you get suggested questions or can type one, and a scripted reply is pinned to the map with a thread. Approve inside the gate jumps to the approval, Not now holds the script. With reduced motion the camera cuts instead of flying and nothing pulses or spins.

## Why it might communicate well

Location is cheap memory. Coming back to K later feels like returning to a room you have already been in. The soft and solid threads make uncertainty visible without words. The trail answers how did we get here at a glance, and the semantic zoom lets one picture serve both the overview and the detail.

## Weaknesses, stated plainly

The camera path, the layout and the waypoints are authored by hand. A live session needs automatic placement that stays stable as new places appear, which is the hardest part and is not shown here. The whole map view gets busy, and small text there is unreadable by design. A long session would need clustering or zoomable chapters. A camera that moves on its own can annoy or tire some viewers, so Follow, manual control and reduced motion are essential, and how much camera motion people tolerate is untested. The map is a single SVG, so screen reader access to its contents is weak beyond the focusable places, the narration and the activity panel. Narrow screens work but feel cramped. There is no pinch zoom. Nothing here has been reviewed by the designer, the reviewer or the cold reader, and nobody other than its builder has tested it.

## Files and checks

concept.html is one offline file of about 81 KB with inline SVG, CSS and JS and no external requests. The CSP allows only the hash of its own script. It was checked in headless Chrome over DevTools with a single file request and no console errors across a sweep of the timeline, a real click and typed question producing a pinned reply, wheel zoom releasing the camera and Follow taking it back, Approve jumping to the approval, and reduced motion giving camera cuts. The six key frames come from capture_keyframes.py, which reuses the DevTools helper in clarity_v0_2/tests/run_browser_tests.py. csp_hash.py writes the script hash into the CSP after an edit.
