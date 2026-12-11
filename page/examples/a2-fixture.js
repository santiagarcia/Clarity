/* Clarity A2 MOCK fixture. Sample projects only, visibly samples, never real project names.
 * The sample agent declares boards, two questions, one proposal and a status, then moves a few items so the
 * changed marks have something to show. Every board call is stamped the way bridge 0.5.0 stamps it. */
(function (global) {
  'use strict';
  const C = global.Clarity;

  // A small sample target that declares a decision, so a proposal can be listed and reviewed read only.
  if (!C.registry().includes('sample-run')) {
    C.define('sample-run', {
      title: 'Sample run',
      describe: (o) => `the ${o.props.title}`,
      validate: (p) => (typeof p.title === 'string' ? null : 'sample-run needs a title'),
      params: {
        tolerance: { kind: 'enum', options: ['1e-2', '1e-3', '1e-4'], default: '1e-3', label: 'Tolerance', material: true },
        cases: { kind: 'int', min: 1, max: 500, default: 100, label: 'Cases', material: true }
      },
      decision: {
        configOf: (o) => ({ model: o.props.title, tolerance: o.props.params.tolerance, cases: o.props.params.cases }),
        variants: { full: (c) => c, trial: (c) => ({ ...c, cases: Math.min(5, c.cases) }) },
        estimate: (c) => [{ label: 'Cases', value: String(c.cases), basis: 'Exact count from the configuration' },
          { label: 'Wall time', value: null, basis: 'Unknown, sample only' }]
      },
      render: (ctx) => `<p>${C.util.esc(ctx.obj.props.title)}</p>`
    });
  }

  const SAMPLES = () => [
    { project: 'project:sample-paper-a', title: 'Sample paper A', order: 0,
      steps: [{ id: 'draft', label: 'Draft', state: 'done' }, { id: 'figures', label: 'Figures', state: 'done' }, { id: 'tables', label: 'Tables', state: 'now' },
        { id: 'check', label: 'Check', state: 'next' }, { id: 'send', label: 'Send', state: 'next' }],
      workers: [{ role: 'builder', at: 'tables', doing: 'rebuilding the sample table', phase: 'editing', heard_min: 2 }],
      runs: [{ id: 'rerun', label: 'Sample rerun', done: 60, total: 100, unit: 'cases', state: 'running', where: 'cluster', heard_min: 3 }] },
    { project: 'project:sample-seminar-b', title: 'Sample seminar B', order: 1,
      steps: [{ id: 's1', label: 'Session 1', state: 'done' }, { id: 's2', label: 'Session 2', state: 'done' }, { id: 's3', label: 'Session 3', state: 'now' },
        { id: 'captures', label: 'Captures', state: 'waiting_you' }, { id: 's4', label: 'Session 4', state: 'next' }],
      workers: [{ role: 'writer', at: 's3', doing: 'outlining sample session 3', phase: 'planning', heard_min: 1 }],
      needs: [{ id: 'pick', text: 'Pick two screen captures for sample session 3', step: 'captures' }] },
    { project: 'project:sample-package-c', title: 'Sample package C', order: 2,
      steps: [{ id: 'code', label: 'Code', state: 'done' }, { id: 'tests', label: 'Tests', state: 'done' }, { id: 'docs', label: 'Docs', state: 'done' },
        { id: 'tutorial', label: 'Tutorial', state: 'done' }, { id: 'review', label: 'Review', state: 'now' }],
      workers: [{ role: 'reviewer', at: 'review', doing: 'checking the sample tutorial', phase: 'testing', heard_min: 4 }] },
    { project: 'project:sample-tool-d', title: 'Sample tool D', order: 3,
      steps: [{ id: 'plan', label: 'Plan', state: 'done' }, { id: 'sweep', label: 'Sweep', state: 'now' }, { id: 'report', label: 'Report', state: 'next' }],
      workers: [{ role: 'checker', at: 'sweep', doing: 'waiting for the sample sweep', phase: 'waiting_run', heard_min: 40 }],
      runs: [{ id: 'sweep', label: 'Sample sweep', done: 12, total: 50, unit: 'points', state: 'running', where: 'other_session', heard_min: 40 }] },
    { project: 'project:sample-idea-e', title: 'Sample idea E', order: 8, paused: true, steps: [{ id: 'think', label: 'Think', state: 'next' }] },
    { project: 'project:sample-study-f', title: 'Sample study F', order: 9, paused: true, steps: [{ id: 'read', label: 'Read', state: 'done' }, { id: 'write', label: 'Write', state: 'next' }] }
  ];

  /** Start the sample timeline on a store. opts: { fast, quiet } (quiet: no timed changes, for tests). */
  function start(store, opts = {}) {
    let seq = 0; const now = opts.now || (() => Date.now());
    const prev = new Map();
    function board(a, source = 'agent') {
      seq += 1;
      const props = C.board.stamp(prev.get(a.project) || null, a, seq, now());
      prev.set(a.project, props);
      store.dispatch({ op: 'show', id: C.board.boardIdOf(a.project), type: 'board', props }, source);
      return props;
    }
    function remove(project) { prev.delete(project); store.dispatch({ op: 'remove', id: C.board.boardIdOf(project) }, 'agent'); }
    const samples = SAMPLES();
    for (const a of samples) board(a);
    store.dispatch({ op: 'show', id: 'sample:rerun', type: 'sample-run', props: { title: 'Sample rerun at tighter tolerance' } }, 'script');
    store.dispatch({ op: 'status', phase: 'planning', detail: 'the outline of sample session 3' }, 'agent');
    if (!opts.noQuestions) {
      store.dispatch({ op: 'question', id: 'q1', question: 'Keep the sample defect as a limitation?', why: 'It was found in 9 sample files',
        options: [{ key: 'keep', label: 'Keep as a limitation', consequence: 'One paragraph in section 5' }, { key: 'leave', label: 'Leave it out', consequence: 'No change to the text' }],
        free_text: true, refs: ['board:sample-paper-a'], meanwhile: 'Keeps rebuilding the sample table' }, 'agent');
      store.dispatch({ op: 'question', id: 'q2', question: 'Use the short or the long sample demo?', why: 'Session 3 has twenty minutes',
        options: [{ key: 'short', label: 'Short demo', consequence: 'Five minutes, one example' }, { key: 'long', label: 'Long demo', consequence: 'Twelve minutes, three examples' }],
        refs: ['board:sample-seminar-b'], meanwhile: 'Writes the rest of the outline' }, 'agent');
    }
    if (!opts.noDecision) store.dispatch({ op: 'propose', target: 'sample:rerun', action: 'run', summary: 'Run the full sample rerun at tighter tolerance' }, 'agent');
    const timers = [];
    if (!opts.quiet) {
      const at = (ms, fn) => timers.push(setTimeout(fn, opts.fast ? ms / 4 : ms));
      // progress ticks are not news; only state changes bump revisions
      at(1500, () => { samples[0].runs[0].done = 64; board(samples[0]); });
      at(4200, () => {
        samples[2].steps[4].state = 'done'; samples[2].steps.push({ id: 'release', label: 'Release', state: 'now' });
        samples[2].workers[0] = { role: 'builder', at: 'release', doing: 'packing the sample release', phase: 'editing', heard_min: 0 };
        board(samples[2]);
        samples[0].runs[0].done = 70; samples[0].steps[2].state = 'done'; samples[0].steps[3].state = 'now'; samples[0].workers[0].at = 'check';
        samples[0].workers[0].doing = 'checking the sample numbers'; samples[0].workers[0].phase = 'testing'; board(samples[0]);
      });
    }
    return { board, remove, samples, stop: () => timers.forEach(clearTimeout) };
  }

  global.ClarityA2Sample = { start, SAMPLES };
})(typeof window !== 'undefined' ? window : globalThis);
