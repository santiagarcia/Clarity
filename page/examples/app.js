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
  const opts = { hub, reveal: (ws) => { const t = tabFor(ws); if (t && t.getAttribute('aria-selected') !== 'true') select(t); } };
  if (fast) Object.assign(opts, { timeScale: 0.15, adapter: { tickMs: 60, replyMs: 20 } });
  if (q.has('rearm')) opts.rearmMs = Number(q.get('rearm')); // tests isolate one safeguard at a time
  if (q.get('tab') === 'run' || q.get('tab') === 'sim') select(tabs[1]);
  const app = { code: ClarityExamples.codeExample('#ws-code', opts), run: ClarityExamples.simExample('#ws-run', opts), hub };
  window.clarityApp = app;
  // Tab labels carry state: a waiting decision AND a running MOCK run are both visible (design R9).
  function labelTabs() {
    for (const st of hub.status()) {
      const t = tabFor(st.ws); if (!t) continue;
      const r = st.runs[0]; const bits = [];
      if (st.open.length) bits.push('decision waiting');
      if (st.questions.length) bits.push('question');
      if (r) bits.push(`${st.runsReal ? '' : 'MOCK '}run ${r.id.replace(/^run:/, '')}, ${Math.min(r.frames.length + 1, Number(r.total) || 1)} of ${Number(r.total) || 1}`);
      const text = base.get(t) + (bits.length ? ` (${bits.join(', ')})` : '');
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
})();
