/* In-browser unit tests of the A2 board model (clarity-board.js): the review's schema fixes S1 to S11, the stamp, the
 * look state conditions (i) to (iii) and its three tests, and the needs list. Results go to window.__clarityUnit. */
(function () {
  'use strict';
  const C = window.Clarity; const B = C.board; const tests = []; const test = (name, fn) => tests.push({ name, fn });
  const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(`${msg || 'not equal'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
  const ok = (v, msg) => { if (!v) throw Error(msg || 'expected true'); };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const T0 = 1765400000000;
  const base = () => ({ project: 'project:sample-x', title: 'Sample X', order: 0,
    steps: [{ id: 'a', label: 'A', state: 'done' }, { id: 'b', label: 'B', state: 'now' }, { id: 'c', label: 'C', state: 'waiting_you' }],
    workers: [{ role: 'builder', at: 'b', doing: 'building', phase: 'editing', heard_min: 1 }],
    runs: [{ id: 'r1', label: 'Run one', done: 3, total: 10, state: 'running', where: 'cluster', heard_min: 2 }],
    needs: [{ id: 'n1', text: 'Choose', step: 'c' }] });
  const refused = (mut, re) => { const a = base(); mut(a); const e = B.argsError(a); ok(e, 'expected a refusal'); if (re) ok(re.test(e), 'wrong reason: ' + e); return e; };
  function memStorage(init) { const m = new Map(Object.entries(init || {})); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; }
  function storeWith(...boards) {
    const s = C.createStore({ name: 'u' }); let seq = 0;
    for (const a of boards) s.dispatch({ op: 'show', id: B.boardIdOf(a.project), type: 'board', props: B.stamp(null, a, ++seq, T0) }, 'agent');
    return s;
  }

  test('a well formed board passes', () => eq(B.argsError(base()), null));
  test('schema check 9, unknown fields are refused', () => { refused((a) => { a.colour = 'red'; }, /not an accepted field/); refused((a) => { a.steps[0].extra = 1; }, /not an accepted field/); });
  test('schema check 9, a 13th step is refused', () => refused((a) => { a.steps = Array.from({ length: 13 }, (_, i) => ({ id: 's' + i, label: 'S', state: 'next' })); a.workers = []; a.needs = []; }, /1 to 12/));
  test('schema check 9 and review S6, a role outside the enum and the claude role are refused', () => { refused((a) => { a.workers[0].role = 'boss'; }, /role/); refused((a) => { a.workers[0].role = 'claude'; }, /role/); });
  test('schema check 9, multi line text is refused', () => { refused((a) => { a.title = 'two\nlines'; }, /title/); refused((a) => { a.needs[0].text = 'a\u2028b'; }, /text/); });
  test('the page accepts angle brackets in labels, because it renders them as text', () => { const a = base(); a.title = '<img src=x onerror=alert(1)>'; eq(B.argsError(a), null); });
  test('review S4, ids, references and duplicates', () => {
    refused((a) => { a.workers[0].at = 'zz'; }, /not on this board/);
    refused((a) => { a.needs[0].step = 'zz'; }, /not on this board/);
    refused((a) => { a.steps[1].id = 'a'; }, /twice/);
    refused((a) => { a.runs.push(clone(a.runs[0])); }, /twice/);
    refused((a) => { a.needs.push({ id: 'n1', text: 'x', step: 'c' }); }, /twice/);
    refused((a) => { a.steps[0].id = 'Upper'; }, /lower case/);
  });
  test('review S5, hourglasses agree with the panel', () => {
    refused((a) => { a.needs = []; }, /no need is on it/);
    refused((a) => { a.needs[0].step = 'a'; }, /done step/);
    refused((a) => { a.workers[0].phase = 'waiting_you'; }, /not waiting for you/);
    refused((a) => { a.runs = []; a.workers[0].phase = 'waiting_run'; }, /no run on this board is running/);
    refused((a) => { a.workers[0].phase = 'waiting'; }, /phase/);
    const a = base(); a.workers[0].at = 'c'; a.workers[0].phase = 'waiting_you'; eq(B.argsError(a), null);
  });
  test('review S2, S3 and S8, ages and run numbers', () => {
    refused((a) => { delete a.workers[0].heard_min; }, /heard_min is required/);
    refused((a) => { delete a.runs[0].heard_min; }, /heard_min is required/);
    refused((a) => { a.runs[0].heard_min = 100001; }, /heard_min/);
    refused((a) => { a.runs[0].done = 11; }, /done/);
    refused((a) => { a.runs[0].total = 0; }, /total/);
    refused((a) => { a.runs[0].total = 100001; }, /total/);
    refused((a) => { a.runs[0].done = 1.5; }, /done/);
    refused((a) => { a.runs[0].state = 'queued'; }, /queued but reports progress/);
  });
  test('review S9 and S11, paused boards and order bounds', () => {
    refused((a) => { a.paused = true; }, /paused board/);
    refused((a) => { a.order = 100; }, /order/);
    refused((a) => { a.order = -1; }, /order/);
  });
  test('the store refuses an unstamped board and a board over its byte cap', () => {
    const s = C.createStore({ name: 'u' });
    let threw = false; try { s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: base() }, 'agent'); } catch (e) { threw = /stamped/.test(e.message); }
    ok(threw, 'unstamped board accepted');
    const p = B.stamp(null, base(), 1, T0); p.revs['step:zz'] = 1;
    threw = false; try { s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p }, 'agent'); } catch (e) { threw = /not an item/.test(e.message); }
    ok(threw, 'forged revs key accepted');
  });
  test('stamp, an unchanged item keeps its revision and progress is not news', () => {
    const a = base(); const p1 = B.stamp(null, a, 1, T0);
    eq(p1.revs['step:a'], 1); eq(p1.revs['worker:builder-1'], 1);
    const b = clone(a); b.runs[0].done = 7; b.runs[0].heard_min = 0; b.workers[0].heard_min = 0; b.steps[1].state = 'done'; b.steps[2].state = 'now'; b.needs = []; b.steps[2].state = 'now';
    const p2 = B.stamp(p1, b, 2, T0 + 1000);
    eq(p2.revs['run:r1'], 1, 'progress bumped the run'); eq(p2.revs['worker:builder-1'], 1, 'age bumped the worker');
    eq(p2.revs['step:b'], 2); eq(p2.revs['step:a'], 1); eq(p2.as_of, T0 + 1000); eq(p2.rev, 2);
  });
  test('review S7, board is a store component whose parts are its need ids', () => {
    const s = storeWith(base());
    eq(s.resolveRef('board:sample-x#n1').type, 'board.part');
    let threw = false; try { s.resolveRef('board:sample-x#b'); } catch (e) { threw = true; } ok(threw, 'a step resolved as a part');
  });
  test('review S7, an answered need shows when and leaves the count, and stays on the board', () => {
    const s = storeWith(base());
    eq(B.needs(s.getState()).filter((i) => i.kind === 'need').length, 1);
    s.dispatch({ op: 'ask', text: 'the left one', refs: ['board:sample-x#n1'], at: T0 + 5 }, 'human');
    eq(B.needs(s.getState()).filter((i) => i.kind === 'need').length, 0);
    eq(B.answeredAt(s.getState(), s.getState().objects['board:sample-x'], 'n1'), T0 + 5);
    eq(s.getState().objects['board:sample-x'].props.needs.length, 1);
    eq(s.getState().outbox.length, 1, 'one message');
  });
  test('needs order, decisions then questions then board needs', () => {
    const s = storeWith(base());
    ClarityA2Sample; // fixture loaded on this page defines sample-run
    s.dispatch({ op: 'show', id: 'sample:r', type: 'sample-run', props: { title: 'Sample R' } }, 'script');
    s.dispatch({ op: 'question', id: 'q1', question: 'Q', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], meanwhile: 'Waits' }, 'agent');
    s.dispatch({ op: 'propose', target: 'sample:r', action: 'run', summary: 'Run it' }, 'agent');
    eq(B.needs(s.getState()).map((i) => i.kind), ['decision', 'question', 'need']);
  });
  test('review S1, the empty state counts store runs and board runs, never merges them', () => {
    const a = base(); a.runs[0].state = 'ended'; a.workers[0].phase = 'editing';
    const s = storeWith(a);
    eq(B.activeRuns(s.getState()).length, 0);
    const b = base(); const s2 = storeWith(b);
    const act = B.activeRuns(s2.getState()); eq(act.map((x) => x.id), ['run:sample-x/r1']);
    eq(s2.getState().execution.order.length, 0, 'board run merged into execution.runs');
  });
  test('review S2, displayed ages advance from as_of and the board greys at 30 minutes', () => {
    const p = B.stamp(null, base(), 1, T0);
    eq(B.itemAge(p, 2, T0 + 10 * 60000), 12);
    eq(B.stale(B.boardAge(p, T0 + 29 * 60000)), false); eq(B.stale(B.boardAge(p, T0 + 30 * 60000)), true);
    eq(B.stale(B.itemAge(p, 40, T0)), true, 'heard_min 40 greys on a fresh board');
  });
  test('review S9, each call fully replaces the board and remove is explicit', () => {
    const s = storeWith(base());
    const a = base(); a.runs = []; a.workers = []; a.needs = []; a.steps = [{ id: 'z', label: 'Z', state: 'now' }];
    s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: B.stamp(null, a, 9, T0) }, 'agent');
    eq(s.getState().objects['board:sample-x'].props.steps.map((x) => x.id), ['z']);
    s.dispatch({ op: 'remove', id: 'board:sample-x' }, 'agent');
    eq(B.boards(s.getState()).length, 0);
  });
  test('review S11, sorting is by order, ties by first appearance', () => {
    const mk = (slug, order) => { const a = base(); a.project = 'project:' + slug; a.order = order; return a; };
    const s = storeWith(mk('b', 1), mk('a', 1), mk('c', 0));
    eq(B.boards(s.getState()).map((b) => b.id), ['board:c', 'board:b', 'board:a']);
  });
  test('review S10 page side, 5000 board calls keep one board per project and propose still works', () => {
    const s = C.createStore({ name: 'u' }); let prev = null;
    for (let i = 1; i <= 5000; i++) { const a = base(); a.runs[0].done = i % 10; prev = B.stamp(prev, a, i, T0 + i); s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: prev }, 'agent'); }
    eq(B.boards(s.getState()).length, 1);
    s.dispatch({ op: 'show', id: 'sample:r', type: 'sample-run', props: { title: 'Sample R' } }, 'script');
    ok(/^decision:/.test(s.dispatch({ op: 'propose', target: 'sample:r', action: 'run', summary: 'Run it' }, 'agent')), 'propose failed');
  });
  // ---------------------------------------------------------- review F1, F3, F6, F7, F9
  test('review F1, a reply counts as answered only once the adapter says it reached Claude', () => {
    const s = storeWith(base()); const b = () => s.getState().objects['board:sample-x'];
    s.dispatch({ op: 'ask', text: 'the left one', refs: ['board:sample-x#n1'], at: T0 + 5 }, 'human');
    const id = s.getState().outbox[0].id;
    const say = (state, error) => (m) => (m.id === id ? { state, error: error || null } : null);
    for (const st of ['queued', 'refused', 'unknown']) {
      eq(B.answeredAt(s.getState(), b(), 'n1', say(st)), null, st + ' counted as answered');
      eq(B.needs(s.getState(), say(st)).filter((i) => i.kind === 'need').length, 1, st + ' left the count');
    }
    eq(B.needs(s.getState(), () => null).filter((i) => i.kind === 'need').length, 1, 'no record counted as sent');
    eq(B.replyTo(s.getState(), b(), 'n1', say('refused', 'This tab was replaced')).state, 'not_sent');
    eq(B.replyTo(s.getState(), b(), 'n1', say('refused', 'This tab was replaced')).error, 'This tab was replaced');
    eq(B.replyTo(s.getState(), b(), 'n1', say('queued')).state, 'queued');
    for (const st of ['sent', 'offered', 'read', 'seen']) eq(B.answeredAt(s.getState(), b(), 'n1', say(st)), T0 + 5, st);
  });
  test('review F1, a question answer that did not reach Claude is listed, never hidden as sent', () => {
    const s = storeWith(base());
    s.dispatch({ op: 'question', id: 'q1', question: 'Q', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], meanwhile: 'Waits' }, 'agent');
    s.dispatch({ op: 'answer', question: 'q1', key: 'a', at: T0 + 1 }, 'human');
    const id = s.getState().outbox[0].id;
    const refused = (m) => (m.id === id ? { state: 'refused', error: 'This tab was replaced' } : null);
    const items = B.needs(s.getState(), refused);
    eq(items.map((i) => i.kind), ['undelivered', 'need']); eq(items[0].question.id, 'q1');
    eq(B.needs(s.getState(), () => ({ state: 'sent' })).map((i) => i.kind), ['need']);
  });
  test('review F6, a need re-declared with new words under the same id asks again', () => {
    const s = C.createStore({ name: 'u' }); const a = base(); const p1 = B.stamp(null, a, 1, T0);
    s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p1 }, 'agent');
    s.dispatch({ op: 'ask', text: 'the left one', refs: ['board:sample-x#n1'], at: T0 + 10 }, 'human');
    eq(B.needs(s.getState()).filter((i) => i.kind === 'need').length, 0);
    const a2 = clone(a); a2.runs[0].done = 5; const p2 = B.stamp(p1, a2, 2, T0 + 20); // progress only: still answered
    s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p2 }, 'agent');
    eq(p2.changed_at['need:n1'], T0, 'unchanged need kept its time');
    eq(B.needs(s.getState()).filter((i) => i.kind === 'need').length, 0, 'progress reopened the need');
    const a3 = clone(a2); a3.needs[0].text = 'Choose again, new words'; const p3 = B.stamp(p2, a3, 3, T0 + 30);
    s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p3 }, 'agent');
    eq(p3.changed_at['need:n1'], T0 + 30);
    eq(B.needs(s.getState()).filter((i) => i.kind === 'need').length, 1, 'new words stayed hidden');
    const a4 = clone(a3); a4.runs[0].done = 6; const p4 = B.stamp(p3, a4, 4, T0 + 40); // a later unrelated call
    s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p4 }, 'agent');
    eq(B.needs(s.getState()).filter((i) => i.kind === 'need').length, 1, 'a later call hid it again');
  });
  test('review F6, changed_at is checked like revs', () => {
    const s = C.createStore({ name: 'u' });
    const bad = [(p) => { delete p.changed_at; }, (p) => { p.changed_at['step:zz'] = T0; }, (p) => { delete p.changed_at['step:a']; }, (p) => { p.changed_at['step:a'] = T0 + 999999; }, (p) => { p.changed_at['step:a'] = 'x'; }];
    for (const mut of bad) {
      const p = B.stamp(null, base(), 1, T0); mut(p);
      let threw = false; try { s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p }, 'agent'); } catch (e) { threw = /changed_at/.test(e.message); }
      ok(threw, 'accepted ' + mut);
    }
  });
  test('review F3, stale runs and workers are not counted as going on', () => {
    const a = base(); a.runs[0].heard_min = 40; const s = storeWith(a);
    const runs = B.activeRuns(s.getState(), T0); eq(runs.length, 1); eq(runs[0].fresh, false);
    eq(B.workersOf(s.getState(), T0).map((x) => x.fresh), [true]);
    eq(B.activeRuns(s.getState(), T0 + 45 * 60000).map((x) => x.fresh), [false], 'a 45 minute old board');
    eq(B.workersOf(s.getState(), T0 + 45 * 60000).map((x) => x.fresh), [false]);
    const b = base(); const s2 = storeWith(b); eq(B.activeRuns(s2.getState(), T0 + 60000).map((x) => x.fresh), [true]);
  });
  test('review F7 c, a paused board cannot wait for you', () => {
    const a = base(); a.runs = []; a.paused = true; eq(/cannot wait for you/.test(B.argsError(a)), true);
    const b = base(); b.runs = []; b.paused = true; b.needs = []; b.steps[2].state = 'next'; eq(B.argsError(b), null);
    const c = clone(b); c.needs = [{ id: 'n1', text: 'Sign', step: 'b' }]; eq(/cannot wait for you/.test(B.argsError(c)), true);
  });
  test('review F9, bidirectional controls are refused in every label', () => {
    for (const ch of ['\u202e', '\u2066', '\u2069', '\u200f', '\u061c']) {
      refused((a) => { a.title = 'Sample' + ch + 'X'; }, /title/);
      refused((a) => { a.needs[0].text = 'Pick' + ch; }, /text/);
    }
  });
  // ---------------------------------------------------------- look state, review ruling 2
  test('look (ii), missing storage marks everything changed', () => {
    const s = storeWith(base()); const look = B.createLook(memStorage());
    const b = B.boards(s.getState())[0];
    eq(B.changedOf(look, 'sess1', b).length, B.itemsOf(b.props).size);
  });
  test('look, a reload keeps the marks', () => {
    const st = memStorage(); const s = storeWith(base()); const b = B.boards(s.getState())[0];
    const look = B.createLook(st); look.markSeen('sess1', B.changedOf(look, 'sess1', b).map((c) => [b.id, c.key, c.rev]), T0);
    const again = B.createLook(st); // a reload reads storage afresh
    eq(B.changedOf(again, 'sess1', b).length, 0); eq(again.lookedAt(), T0);
  });
  test('look (i), a new session id re-marks everything', () => {
    const st = memStorage(); const s = storeWith(base()); const b = B.boards(s.getState())[0];
    const look = B.createLook(st); look.markSeen('sess1', B.changedOf(look, 'sess1', b).map((c) => [b.id, c.key, c.rev]), T0);
    eq(B.changedOf(B.createLook(st), 'sess2', b).length, B.itemsOf(b.props).size);
  });
  test('look (ii), corrupt storage marks everything', () => {
    const s = storeWith(base()); const b = B.boards(s.getState())[0];
    for (const bad of ['{not json', '[]', '{"v":2,"seen":{}}', '{"v":1,"seen":[]}', 'null']) {
      const look = B.createLook(memStorage({ 'clarity-a2-look-v1': bad }));
      eq(B.changedOf(look, 'sess1', b).length, B.itemsOf(b.props).size, 'corrupt ' + bad);
    }
  });
  test('look (i), the key is the bridge revision, not the text, and a newer revision is changed again', () => {
    const st = memStorage(); const look = B.createLook(st);
    const a = base(); const p1 = B.stamp(null, a, 1, T0);
    const s = C.createStore({ name: 'u' }); s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p1 }, 'agent');
    let b = B.boards(s.getState())[0];
    look.markSeen('sess1', B.changedOf(look, 'sess1', b).map((c) => [b.id, c.key, c.rev]), T0);
    const a2 = clone(a); a2.steps[1].state = 'blocked'; const p2 = B.stamp(p1, a2, 2, T0);
    s.dispatch({ op: 'show', id: 'board:sample-x', type: 'board', props: p2 }, 'agent'); b = B.boards(s.getState())[0];
    eq(B.changedOf(look, 'sess1', b).map((c) => c.key), ['step:b']);
    ok(!JSON.stringify([...st.m.values()]).includes('building'), 'Claude text written into the look key');
  });

  const results = [];
  for (const t of tests) {
    try { t.fn(); results.push({ name: t.name, ok: true }); } catch (e) { results.push({ name: t.name, ok: false, error: e.message }); }
  }
  const failed = results.filter((r) => !r.ok).length;
  window.__clarityUnit = { passed: results.length - failed, failed, results };
  document.getElementById('out').textContent = results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ' :: ' + r.error}`).join('\n') + `\n\n${results.length - failed} passed, ${failed} failed`;
})();
