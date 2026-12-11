/* Demo page bootstrap: two independent workspaces, each with its own store and MOCK adapter,
 * joined by one hub for the page-level live region, the decision strip and the tab labels. */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const fast = q.has('fast'); // tests use ?fast for short timers
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const base = new Map(tabs.map((t) => [t, t.textContent]));
  function select(tab) {
    tabs.forEach((t) => { const on = t === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; document.getElementById(t.getAttribute('aria-controls')).hidden = !on; });
  }
  const tabFor = (ws) => tabs.find((t) => document.getElementById(t.getAttribute('aria-controls')) === ws.el);
  const hub = Clarity.createHub();
  const opts = { hub, reveal: (ws) => { const t = tabFor(ws); if (t) select(t); } };
  if (fast) Object.assign(opts, { playbackMs: 400, adapter: { tickMs: 60, replyMs: 20 } });
  if (q.has('rearm')) opts.rearmMs = Number(q.get('rearm')); // tests isolate one safeguard at a time
  const app = { code: ClarityExamples.codeExample('#ws-code', opts), run: ClarityExamples.runExample('#ws-run', opts), hub };
  window.clarityApp = app;
  // Tab labels carry state, so a waiting decision or a running MOCK run in the other tab is visible.
  function labelTabs() {
    for (const st of hub.status()) {
      const t = tabFor(st.ws); if (!t) continue;
      const r = st.runs[0];
      const extra = st.open.length ? ' (decision waiting)' : r ? ` (${st.live ? '' : 'MOCK '}run ${Math.min(r.frames.length + 1, r.total)} of ${r.total})` : '';
      const text = base.get(t) + extra;
      if (t.textContent !== text) t.textContent = text;
    }
  }
  hub.subscribe(labelTabs); labelTabs();
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault(); select(tabs[to]); tabs[to].focus();
    });
  });
  if (q.get('tab') === 'run') select(tabs[1]);
})();
