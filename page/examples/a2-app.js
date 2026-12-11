/* A2 MOCK demo page: one store, the labelled MOCK adapter (never called Claude), the sample fixture, the board.
 * ?fast shortens the sample timeline; ?quiet starts without timed changes; ?bare has no sample questions or proposal;
 * ?rearm=N is for tests only. */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const store = Clarity.createStore({ name: 'a2-mock' });
  const adapter = Clarity.createMockAdapter(store, { fallback: () => [] }, q.has('fast') ? { replyMs: 20 } : {});
  const sample = ClarityA2Sample.start(store, { fast: q.has('fast'), quiet: q.has('quiet'), noQuestions: q.has('bare'), noDecision: q.has('bare') });
  const opts = { store, adapter };
  if (q.has('rearm')) opts.rearmMs = Number(q.get('rearm'));
  const board = Clarity.mountBoard('#a2', opts);
  window.clarityA2 = { store, adapter, board, sample };
})();
