/* Clarity A2 shell, Slice 1 "See it" (the designer, docs/design/a2-board-spec.md section 6; the reviewer, the A2 design review).
 * State is the board. The overview draws one tile per project; a tile dives the camera into its project board.
 * The needs corner is fixed to the screen and answers one item at a time. The bottom line says what the session
 * says it is doing. Every visible string is set with textContent or an SVG text node, never as markup.
 * Slice 1 limits: Review shows a decision read only (review W1). No approve or acknowledge control exists in A2.
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const B = C.board;
  const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const SVG = 'http://www.w3.org/2000/svg';
  // Review ruling 1: question options re-arm when the stack brings a card in. Turning it off is this one line.
  const REARM_QUESTIONS = true;
  const SEEN_AFTER_MS = 3000;
  const FLIGHT_MS = 450;
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const roleWord = (r) => r.replace('_', ' ');

  // ------------------------------------------------------------ text only DOM helpers
  /** The one place visible text is written. textContent, never markup. */
  function setText(el, s) { el.textContent = String(s); }
  function h(tag, cls, s) { const el = document.createElement(tag); if (cls) el.className = cls; if (s !== undefined && s !== null) setText(el, s); return el; }
  function sv(tag, attrs, cls) { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v)); if (cls) el.setAttribute('class', cls); return el; }
  function svText(x, y, s, cls, anchor = 'middle') { const t = sv('text', { x, y, 'text-anchor': anchor }, cls); setText(t, s); return t; }
  const clip = (s, n) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s);
  /** Two lines of at most n characters each, broken at a space when one is near. */
  function wrap2(s, n) {
    if (s.length <= n) return [s, ''];
    let cut = s.lastIndexOf(' ', n); if (cut < n / 2) cut = n;
    return [s.slice(0, cut).trimEnd(), clip(s.slice(cut).trimStart(), n)];
  }

  // ------------------------------------------------------------ glyphs
  function glyph(phase, x, y, s = 1) {
    const g = sv('g', { transform: `translate(${x} ${y}) scale(${s})` }, 'a2-glyph a2-g-' + phase);
    if (phase === 'reading') { g.append(sv('circle', { cx: -2, cy: -2, r: 5.5 }), sv('line', { x1: 2, y1: 2, x2: 7, y2: 7 })); }
    else if (phase === 'planning') { g.append(sv('circle', { cx: 0, cy: 0, r: 7, 'stroke-dasharray': '3 3' }, 'a2-turn')); }
    else if (phase === 'editing') { g.append(sv('path', { d: 'M -5 7 L 0 -7 L 5 7 L 0 3 Z' }), sv('line', { x1: 0, y1: -1, x2: 0, y2: 3 })); }
    else if (phase === 'testing') { g.append(sv('circle', { cx: 0, cy: 0, r: 7 }), sv('line', { x1: 0, y1: 0, x2: 0, y2: -6 }, 'a2-tick')); }
    else if (phase === 'waiting_run') { g.append(sv('circle', { cx: 0, cy: 0, r: 6.5 }, 'a2-wr-bg'), sv('path', { d: 'M 0 -6.5 A 6.5 6.5 0 0 1 6.2 2' }, 'a2-wr-fg')); } // a small run ring (review F7 a)
    else if (phase === 'answered') { g.append(sv('circle', { cx: 0, cy: 0, r: 7 }), sv('path', { d: 'M -3.5 0 L -1 3 L 4 -3' }, 'a2-check')); } // he replied, waiting for Claude (F7 b)
    else { g.append(sv('path', { d: 'M -5 -7 L 5 -7 L 0 0 Z M -5 7 L 5 7 L 0 0 Z' })); } // hourglass, waiting for him
    return g;
  }

  /**
   * Mount the A2 board. options: { store, adapter, storage, session() -> id, now() wall ms, rearmMs, reducedMotion(),
   *   alert() -> a problem to show in the top line instead of the changes (the live page passes the bridge's) }
   */
  function mountBoard(target, options) {
    const root = typeof target === 'string' ? document.querySelector(target) : target;
    if (!root) throw Error('Mount target not found');
    const { store, adapter } = options;
    const isLive = adapter.live === true;
    const who = isLive ? 'Claude' : 'the sample agent'; const Who = isLive ? 'Claude' : 'The sample agent';
    const wall = options.now || (() => Date.now());
    const mono = () => (global.performance ? global.performance.now() : Date.now());
    const rearmMs = options.rearmMs ?? 1000;
    const look = B.createLook(options.storage === undefined ? safeStorage() : options.storage);
    const sessionOf = options.session || (() => (isLive ? null : 'mock-sample'));
    const reduced = options.reducedMotion || (() => !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches));
    // review F1: what became of each message he sent, from the adapter. MOCK has no link, so the sample agent gets it all.
    const delivery = typeof options.delivery === 'function' ? options.delivery : null;
    const approveHref = typeof options.approveHref === 'string' ? options.approveHref : null;
    function safeStorage() { try { return global.localStorage; } catch (e) { return null; } }

    // ---------------------------------------------------------- skeleton
    while (root.firstChild) root.removeChild(root.firstChild);
    root.classList.add('clarity-a2');
    root.toggleAttribute('data-mock', !isLive);
    const head = h('header', 'a2-head'); const row = h('div', 'a2-hrow');
    const brand = h('span', 'a2-brand', 'Clarity');
    const crumb = h('button', 'a2-crumb', 'All projects'); crumb.type = 'button';
    const where = h('span', 'a2-where', '');
    const cRun = h('span', 'a2-count a2-c-run'); const cWork = h('span', 'a2-count a2-c-work');
    const cNeed = h('span', 'a2-count a2-c-need'); const cChg = h('span', 'a2-count a2-c-chg');
    const seenBtn = h('button', 'a2-seen', 'Mark seen'); seenBtn.type = 'button';
    seenBtn.title = 'Changed marks are kept per device and per browser';
    const tag = h('span', 'a2-tag'); const conn = h('span', 'a2-conn');
    row.append(brand, crumb, where, cRun, cWork, cNeed, cChg, seenBtn, h('span', 'a2-gap'), tag, conn);
    const topline = h('p', 'a2-topline'); topline.setAttribute('aria-live', 'off');
    head.append(row, topline);
    const board = h('main', 'a2-board'); board.setAttribute('aria-label', 'Projects board');
    const cam = h('div', 'a2-cam');
    const over = h('section', 'a2-over'); over.setAttribute('aria-label', 'All projects');
    const proj = h('section', 'a2-proj'); proj.setAttribute('aria-label', 'Project board'); proj.hidden = true;
    cam.append(over, proj); board.append(cam);
    if (!isLive) { const wm = h('div', 'a2-watermark', 'Sample board'); wm.setAttribute('aria-hidden', 'true'); board.append(wm); }
    const bottom = h('footer', 'a2-bottom'); const bline = h('p', 'a2-bline'); const bnote = h('span', 'a2-bnote');
    bottom.append(bline, bnote);
    const needsEl = h('aside', 'a2-needs'); needsEl.setAttribute('aria-label', 'What needs you');
    const live = h('div', 'a2-sr'); live.setAttribute('aria-live', 'polite');
    root.append(head, board, bottom, needsEl, live);

    // ---------------------------------------------------------- view state (local, never sent)
    const view = { mode: 'overview', board: null, open: false, current: null, lastIndex: 0, interstitial: null, review: null, note: null, sent: null, pageStart: 0, pageNext: 0 };
    let flying = false; let cardAt = -Infinity; let cardSig = ''; let pressed = null; let armTimer = null;
    let boardSig = ''; let panelSig = ''; let lastConn = null;
    const viewSince = new Map();
    const announce = (s) => { setText(live, ''); setTimeout(() => setText(live, s), 30); };
    const state = () => store.getState();
    const connState = () => (state().connection ? state().connection.state : 'mock');
    const lookOk = () => ['mock', 'live'].includes(connState()) && !!sessionOf();
    // review F1: he can send only while the page is live (or MOCK). Anything else would look sent and never arrive.
    const online = () => !isLive || connState() === 'live';
    const needsNow = () => B.needs(state(), delivery);
    const notLiveRuns = () => isLive && connState() !== 'live';

    // ---------------------------------------------------------- the board drawing
    function tileFor(b, now, session, w) {
      const p = b.props; const age = B.boardAge(p, now); const grey = B.stale(age);
      const tile = h('article', 'a2-tile'); tile.dataset.board = b.id; tile.tabIndex = 0; tile.setAttribute('role', 'button');
      tile.setAttribute('aria-label', `Open the ${p.title} board`);
      if (grey) tile.classList.add('is-grey'); if (p.paused) tile.classList.add('is-paused');
      const th = h('div', 'a2-thead'); th.append(h('h3', 'a2-ttitle', p.title));
      const changed = session ? B.changedOf(look, session, b) : null;
      const nChanged = changed ? changed.length : itemsCount(p);
      if (nChanged) { const c = h('span', 'a2-chg', `${nChanged} changed`); c.prepend(dot()); th.append(c); }
      if (grey) th.append(h('span', 'a2-age', `Last heard ${age} min ago`));
      tile.append(th);
      if (p.paused) { tile.append(h('p', 'a2-pausednote', 'Paused')); return tile; }
      tile.append(pipeline(b, { w: Math.max(260, Math.round(w || 600)), big: false, now, changed, grey }));
      tile.append(runsRow(b, now, false, changed));
      tile.append(h('p', 'a2-declared', isLive ? 'Claude says this, not observed' : 'Sample, scripted'));
      return tile;
    }
    /** review F2: one line per project when the tiles would not fit. Title, changes, the steps as dots, where it is now,
     *  its runs and who works on it. */
    function rowFor(b, now, session, w) {
      const p = b.props; const age = B.boardAge(p, now); const grey = B.stale(age);
      const tile = h('article', 'a2-tile is-row'); tile.dataset.board = b.id; tile.tabIndex = 0; tile.setAttribute('role', 'button');
      tile.setAttribute('aria-label', `Open the ${p.title} board`);
      if (grey) tile.classList.add('is-grey');
      tile.append(h('h3', 'a2-ttitle', p.title));
      const changed = session ? B.changedOf(look, session, b) : null;
      const nChanged = changed ? changed.length : itemsCount(p);
      const chg = h('span', 'a2-chg', nChanged ? `${nChanged} changed` : ''); if (nChanged) chg.prepend(dot()); tile.append(chg);
      const n = p.steps.length; const W = Math.max(90, Math.min(220, Math.round(w * 0.18))); const pad = 9; const gap = n > 1 ? (W - 2 * pad) / (n - 1) : 0;
      const svg = sv('svg', { width: W, height: 22, viewBox: `0 0 ${W} 22`, role: 'img' }, 'a2-pipe a2-mini');
      svg.setAttribute('aria-label', `${p.title} steps, ` + p.steps.map((s) => `${s.label} ${s.state.replace('_', ' ')}`).join(', '));
      const xs = p.steps.map((s, i) => (n > 1 ? pad + i * gap : W / 2));
      for (let i = 0; i + 1 < n; i++) svg.append(sv('line', { x1: xs[i] + 5, y1: 11, x2: xs[i + 1] - 5, y2: 11 }, 'a2-link' + (p.steps[i + 1].state === 'next' ? ' is-next' : '')));
      p.steps.forEach((s, i) => {
        const g = sv('g', {}, `a2-st a2-st-${s.state}`); g.setAttribute('data-step', s.id);
        g.append(sv('circle', { cx: xs[i], cy: 11, r: 5 }, 'a2-dotst'));
        if (isChanged(changed, 'step:' + s.id)) g.append(sv('circle', { cx: xs[i] + 6, cy: 4, r: 2.5 }, 'a2-chdot'));
        svg.append(g);
      });
      tile.append(svg);
      const wait = p.steps.find((s) => s.state === 'waiting_you'); const cur = p.steps.find((s) => s.state === 'now') || p.steps.find((s) => s.state === 'blocked');
      tile.append(h('span', 'a2-rnow', wait ? (stepAnswered(b, wait.id) ? `You answered at ${wait.label}` : `Waits for you at ${wait.label}`) : cur ? `${cur.state === 'blocked' ? 'Blocked at' : 'Now at'} ${cur.label}` : 'No step is current'));
      const runs = (p.runs || []).filter((r) => ['queued', 'running'].includes(r.state));
      const rbox = h('span', 'a2-rrun');
      if (!runs.length) rbox.append(h('span', 'a2-norun', notLiveRuns() ? 'Unknown, not connected' : 'No run reported'));
      for (const r of runs.slice(0, 2)) {
        const rage = B.itemAge(p, r.heard_min, now); const rg = grey || B.stale(rage);
        const one = h('span', 'a2-run' + (rg ? ' is-grey' : '') + ` is-${r.state}`); one.dataset.run = B.boardRunId(p, r);
        const R = 8; const S = 22; const ring = sv('svg', { width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: 'img' }, 'a2-ring');
        const frac = r.state === 'queued' ? 0 : r.done / r.total; const circ = 2 * Math.PI * R;
        ring.setAttribute('aria-label', `${r.label}, ${r.done} of ${r.total}`);
        ring.append(sv('circle', { cx: 11, cy: 11, r: R }, 'a2-ringbg is-mini'), sv('circle', { cx: 11, cy: 11, r: R, 'stroke-dasharray': `${(frac * circ).toFixed(2)} ${circ.toFixed(2)}`, transform: 'rotate(-90 11 11)' }, 'a2-ringfg is-mini'));
        one.append(ring, h('span', 'a2-rmeta', (r.state === 'queued' ? `${r.label} queued` : `${r.label} ${r.done} of ${r.total}`) + (rg ? `, last heard ${rage} min ago` : '')));
        rbox.append(one);
      }
      if (runs.length > 2) rbox.append(h('span', 'a2-quiet', `and ${runs.length - 2} more`));
      tile.append(rbox);
      const ws = (p.workers || []).map((x) => roleWord(x.role));
      tile.append(h('span', 'a2-rwho', ws.length ? ws.join(', ') : 'Nobody at work'));
      if (grey) tile.append(h('span', 'a2-age', `Last heard ${age} min ago`));
      return tile;
    }
    /** True when every need on this step has a reply that reached Claude (review F7 b). */
    function stepAnswered(b, stepId) {
      const ns = (b.props.needs || []).filter((nd) => nd.step === stepId);
      return ns.length > 0 && ns.every((nd) => B.answeredAt(state(), b, nd.id, delivery) !== null);
    }
    const itemsCount = (p) => p.steps.length + (p.runs || []).length + (p.needs || []).length + (p.workers || []).length;
    function dot() { const s = sv('svg', { width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': 'true' }, 'a2-dot'); s.append(sv('circle', { cx: 5, cy: 5, r: 4 })); return s; }
    const isChanged = (changed, key) => !changed || changed.some((c) => c.key === key);

    /** Steps as a chalk line of stations, workers under their station. */
    function pipeline(b, o) {
      const p = b.props; const n = p.steps.length; const W = o.w; const pad = o.big ? 60 : 36;
      const gapX = n > 1 ? (W - 2 * pad) / (n - 1) : 0; const xs = p.steps.map((s, i) => (n > 1 ? pad + i * gapX : W / 2));
      const fs = o.big ? 15 : 12; const labelChars = Math.max(4, Math.floor((n > 1 ? gapX : W) / (fs * 0.58)));
      const rowsW = (p.workers || []).length; const H = o.big ? (rowsW ? 168 : 76) : (rowsW ? 104 : 56);
      const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img' }, 'a2-pipe');
      svg.setAttribute('aria-label', `${p.title} steps, ` + p.steps.map((s) => `${s.label} ${s.state.replace('_', ' ')}`).join(', '));
      const y = 20;
      for (let i = 0; i + 1 < n; i++) {
        const solid = p.steps[i + 1].state !== 'next';
        svg.append(sv('line', { x1: xs[i] + 9, y1: y, x2: xs[i + 1] - 9, y2: y }, 'a2-link' + (solid ? '' : ' is-next')));
      }
      p.steps.forEach((s, i) => {
        const x = xs[i]; const g = sv('g', {}, `a2-st a2-st-${s.state}`); g.setAttribute('data-step', s.id);
        if (s.state === 'now' && !o.grey) g.append(sv('circle', { cx: x, cy: y, r: 13 }, 'a2-glow'));
        g.append(sv('circle', { cx: x, cy: y, r: 8 }, 'a2-dotst'));
        if (s.state === 'blocked') g.append(sv('rect', { x: x - 12, y: y - 2.5, width: 24, height: 5 }, 'a2-bar'));
        if (s.state === 'waiting_you') g.append(glyph(stepAnswered(b, s.id) ? 'answered' : 'waiting_you', x, y - 1, 0.7));
        if (isChanged(o.changed, 'step:' + s.id)) g.append(sv('circle', { cx: x, cy: y, r: 16 }, 'a2-chalk'), sv('circle', { cx: x + 12, cy: y - 12, r: 3.5 }, 'a2-chdot'));
        g.append(svText(x, y + 28, clip(s.label, labelChars), 'a2-slabel' + (o.big ? ' is-big' : '')));
        svg.append(g);
      });
      const at = {}; const cnt = {};
      for (const w of p.workers || []) {
        const i = p.steps.findIndex((s) => s.id === w.at); const k = (at[w.at] = (at[w.at] || 0) + 1) - 1;
        cnt[w.role] = (cnt[w.role] || 0) + 1;
        const x = xs[i] + k * (o.big ? 130 : 70); const gy = o.big ? 72 : 66;
        const age = B.itemAge(p, w.heard_min, o.now); const grey = o.grey || B.stale(age);
        const g = sv('g', {}, 'a2-worker' + (grey ? ' is-grey' : '')); g.setAttribute('data-worker', `${w.role}-${cnt[w.role]}`);
        g.append(glyph(w.phase === 'waiting_you' && stepAnswered(b, w.at) ? 'answered' : w.phase, x, gy, o.big ? 1.3 : 1));
        if (isChanged(o.changed, `worker:${w.role}-${cnt[w.role]}`)) g.append(sv('circle', { cx: x + 12, cy: gy - 12, r: 3.5 }, 'a2-chdot'));
        g.append(svText(x, gy + (o.big ? 28 : 24), roleWord(w.role), 'a2-wrole' + (o.big ? ' is-big' : '')));
        if (o.big) {
          // the doing text wraps to two lines instead of being cut at one
          const [l1, l2] = wrap2(w.doing, 30);
          g.append(svText(x, gy + 48, l1, 'a2-wdoing'));
          if (l2) g.append(svText(x, gy + 64, l2, 'a2-wdoing'));
          g.append(svText(x, gy + (l2 ? 82 : 66), grey ? `Last heard ${age} min ago` : `Heard ${age} min ago`, 'a2-wage'));
        } else if (grey) g.append(svText(x, gy + 38, `Last heard ${age} min ago`, 'a2-wage'));
        svg.append(g);
      }
      return svg;
    }

    /** Runs as rings that fill clockwise, or the empty state (review S1). */
    function runsRow(b, now, big, changed) {
      const p = b.props; const box = h('div', 'a2-runs'); const runs = p.runs || [];
      const active = runs.filter((r) => ['queued', 'running'].includes(r.state));
      const age = B.boardAge(p, now);
      // review F4: never claim that nothing runs. The board says only what was reported, and nothing while not live.
      if (!active.length) {
        box.append(h('p', 'a2-norun', notLiveRuns() ? 'Unknown, not connected' : B.stale(age) ? `No run reported, last heard ${age} min ago` : 'No run reported'));
      }
      for (const r of runs) {
        const rage = B.itemAge(p, r.heard_min, now); const grey = B.stale(rage) || B.stale(age);
        const item = h('div', 'a2-run' + (grey ? ' is-grey' : '') + ` is-${r.state}`); item.dataset.run = B.boardRunId(p, r);
        const R = big ? 34 : 26; const S = 2 * R + 12;
        const svg = sv('svg', { width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: 'img' }, 'a2-ring');
        const frac = r.state === 'queued' ? 0 : r.done / r.total; const circ = 2 * Math.PI * R;
        svg.setAttribute('aria-label', `${r.label}, ${r.done} of ${r.total}`);
        svg.append(sv('circle', { cx: S / 2, cy: S / 2, r: R }, 'a2-ringbg'));
        svg.append(sv('circle', { cx: S / 2, cy: S / 2, r: R, 'stroke-dasharray': `${(frac * circ).toFixed(2)} ${circ.toFixed(2)}`, transform: `rotate(-90 ${S / 2} ${S / 2})` }, 'a2-ringfg'));
        svg.append(svText(S / 2, S / 2 - 1, String(r.done), 'a2-ringn' + (big ? ' is-big' : '')));
        svg.append(svText(S / 2, S / 2 + (big ? 16 : 13), `of ${r.total}`, 'a2-ringof'));
        if (isChanged(changed, 'run:' + r.id)) svg.append(sv('circle', { cx: S - 6, cy: 6, r: 4 }, 'a2-chdot'));
        const words = h('div', 'a2-rwords');
        const t = h('p', 'a2-rlabel', r.label); words.append(t);
        const st = r.state === 'running' && r.done === r.total ? 'finishing' : r.state === 'queued' ? 'queued' : r.state === 'ended' ? 'ended' : r.state === 'failed' ? 'failed' : `${r.done} of ${r.total}${r.unit ? ' ' + r.unit : ''}`;
        const placeWord = { here: 'here', cluster: 'on the cluster', other_session: 'in another session' }[r.where];
        const meta = h('p', 'a2-rmeta'); meta.append(h('span', 'a2-runtag', isLive ? 'REPORTED' : 'MOCK'), h('span', null, ` ${st}, ${placeWord}`));
        words.append(meta);
        if (grey) words.append(h('p', 'a2-age', `Last heard ${rage} min ago`));
        else if (big) words.append(h('p', 'a2-rage', `Heard ${rage} min ago`));
        item.append(svg, words); box.append(item);
      }
      return box;
    }

    function projectBoard(b, now, session) {
      const p = b.props; const age = B.boardAge(p, now); const grey = B.stale(age);
      const wrap = h('div', 'a2-pboard' + (grey ? ' is-grey' : '')); wrap.dataset.board = b.id;
      const ph = h('div', 'a2-phead2'); ph.append(h('h2', 'a2-ptitle', p.title));
      const changed = session ? B.changedOf(look, session, b) : null;
      const n = changed ? changed.length : itemsCount(p);
      if (n) { const c = h('span', 'a2-chg', `${n} changed`); c.prepend(dot()); ph.append(c); }
      ph.append(h('span', grey ? 'a2-age' : 'a2-fresh', grey ? `Last heard ${age} min ago` : `Heard ${age} min ago`));
      wrap.append(ph);
      if (p.paused) wrap.append(h('p', 'a2-pausednote', 'Paused'));
      const w = Math.max(600, Math.min(1100, (board.clientWidth || 1200) - 80));
      wrap.append(pipeline(b, { w, big: true, now, changed, grey }));
      const lower = h('div', 'a2-plower');
      const runsCol = h('div', 'a2-pcol'); runsCol.append(h('h3', 'a2-colhead', 'Runs'), runsRow(b, now, true, changed));
      const needCol = h('div', 'a2-pcol'); needCol.append(h('h3', 'a2-colhead', 'Waiting on you'));
      const st = state();
      if (!(p.needs || []).length) needCol.append(h('p', 'a2-quiet', 'Nothing on this board waits for you'));
      for (const nd of p.needs || []) {
        const r = B.replyTo(st, b, nd.id, delivery); const done = r && r.state === 'delivered';
        const li = h('div', 'a2-need' + (done ? ' is-answered' : '')); li.dataset.need = nd.id;
        const t = h('p', 'a2-ntext', nd.text); li.append(t);
        const stepLabel = (p.steps.find((s) => s.id === nd.step) || {}).label || nd.step;
        // review F1: "answered" only once his reply reached Claude; a queued or refused reply says so
        li.append(h('p', 'a2-nmeta', done ? `You answered at ${hhmm(r.at || 0)}, waiting for ${who}`
          : r && r.state === 'queued' ? 'Your reply is being sent' : r ? `Your reply did not reach ${who}. At ${stepLabel}` : `At ${stepLabel}`));
        if (isChanged(changed, 'need:' + nd.id)) li.classList.add('is-changed');
        if (!done && !p.paused) { const go = h('button', 'a2-linkish', 'Answer in the corner'); go.type = 'button'; go.dataset.openNeed = `need:${b.id}#${nd.id}`; li.append(go); }
        needCol.append(li);
      }
      lower.append(runsCol, needCol); wrap.append(lower);
      wrap.append(h('p', 'a2-declared', isLive ? 'Claude says this, not observed' : 'Sample, scripted'));
      return wrap;
    }

    /** review F3: only workers heard in the last 30 minutes count as working now. */
    function workingNow(now) {
      const box = h('div', 'a2-summary');
      const label = h('span', 'a2-sumhead', 'Working now'); box.append(label);
      const all = B.workersOf(state(), now); const chips = []; const staleN = all.filter((x) => !x.fresh).length;
      for (const { board: b, worker: w } of all.filter((x) => x.fresh)) {
        const stepLabel = (b.props.steps.find((s) => s.id === w.at) || {}).label || w.at;
        chips.push(`${roleWord(w.role)} on ${b.props.title}, ${stepLabel}`);
      }
      if (!chips.length) box.append(h('span', 'a2-quiet', 'Nobody reported at work'));
      for (const c of chips) box.append(h('span', 'a2-chip', c));
      const tail = h('span', 'a2-quiet a2-more', ''); box.append(tail);
      box.dataset.stale = String(staleN);
      return box;
    }
    /** Chips that would run under the needs tab become "and N more". Needs layout, so it runs once the summary is in
     *  the page. */
    function fitChips(box) {
      const tail = box.querySelector('.a2-more'); const staleN = Number(box.dataset.stale || 0);
      const chips = [...box.querySelectorAll('.a2-chip')]; let hidden = 0;
      const words = () => [hidden ? `and ${hidden} more` : '', staleN ? `${staleN} not heard lately` : ''].filter(Boolean).join(', ');
      setText(tail, words());
      const limit = () => box.getBoundingClientRect().right - 2;
      while (chips.length && tail.getBoundingClientRect().right > limit()) { chips.pop().remove(); hidden += 1; setText(tail, words()); }
    }

    // ---------------------------------------------------------- render boards and header
    function renderBoards(force) {
      const st = state(); const now = wall(); const session = lookOk() ? sessionOf() : null;
      const list = B.boards(st);
      const sig = JSON.stringify([st.order.length, list.map((b) => [b.id, b.rev]), view.mode, view.board, Math.floor(now / 30000), session,
        look.lookedAt(), st.outbox.length, board.clientWidth, board.clientHeight, connState(), view.pageStart, deliverySig()]);
      if (!force && sig === boardSig) return;
      boardSig = sig;
      while (over.firstChild) over.removeChild(over.firstChild);
      const summary = workingNow(now); over.append(summary); fitChips(summary);
      layoutOverview(list.filter((b) => !b.props.paused), list.filter((b) => b.props.paused), now, session);
      while (proj.firstChild) proj.removeChild(proj.firstChild);
      const pb = view.board && own(st.objects, view.board) ? st.objects[view.board] : null;
      if (view.mode === 'project' && !pb) { view.mode = 'overview'; view.board = null; }
      if (pb) proj.append(projectBoard(pb, now, session));
      over.classList.toggle('is-away', view.mode === 'project'); proj.hidden = view.mode !== 'project';
      crumb.hidden = view.mode !== 'project'; setText(where, view.mode === 'project' && pb ? pb.props.title : 'All projects');
    }

    /**
     * review F2: every active project is visible, or the page says how many are not. Tiles in two columns, then three,
     * then one line per project; if even the lines do not fit, a page of them with "Showing 1 to N of M". Paused
     * projects that do not fit become "and N more paused". Each try is measured in the page.
     */
    function layoutOverview(active, pausedList, now, session) {
      const avail = over.clientWidth - 28;
      const bottomOf = () => over.getBoundingClientRect().bottom - 8;
      const fits = (els) => els.every((el) => el.getBoundingClientRect().bottom <= bottomOf());
      const pausedRow = () => {
        if (!pausedList.length) return null;
        const row = h('div', 'a2-paused'); row.append(h('span', 'a2-sumhead', 'Paused'));
        for (const b of pausedList) row.append(tileFor(b, now, session, 200));
        row.append(h('span', 'a2-quiet a2-pmore', ''));
        return row;
      };
      const fitPaused = (row) => {
        if (!row) return;
        const tiles = [...row.querySelectorAll('.a2-tile')]; let hidden = 0; const more = row.querySelector('.a2-pmore');
        const lim = row.getBoundingClientRect().right - 2;
        while (tiles.length && (more.getBoundingClientRect().right > lim || tiles[tiles.length - 1].getBoundingClientRect().right > lim)) {
          tiles.pop().remove(); hidden += 1; setText(more, `and ${hidden} more paused`);
        }
      };
      const tries = [];
      if (active.length <= 4) tries.push({ cols: 2 });
      if (active.length <= 6) tries.push({ cols: 3 });
      tries.push({ rows: true });
      for (const t of tries) {
        for (const el of [...over.querySelectorAll('.a2-grid,.a2-paused,.a2-pager')]) el.remove();
        const grid = h('div', t.rows ? 'a2-grid is-rows' : `a2-grid is-cols-${t.cols}`); grid.dataset.layout = t.rows ? 'rows' : `tiles-${t.cols}`;
        over.append(grid);
        if (!active.length) grid.append(h('p', 'a2-empty', isLive ? 'No board yet. Claude draws one per project with the board tool.' : 'No sample board yet'));
        const colW = t.rows ? avail : (avail - 12 * (t.cols - 1)) / t.cols - 26;
        const start = t.rows ? Math.min(view.pageStart, Math.max(0, active.length - 1)) : 0;
        for (const b of active.slice(start)) grid.append(t.rows ? rowFor(b, now, session, colW) : tileFor(b, now, session, colW));
        const pr = pausedRow(); if (pr) over.append(pr);
        if (!t.rows) { if (fits([...grid.children, ...(pr ? [pr] : [])])) { fitPaused(pr); return; } continue; }
        // one line per project: keep what fits, say how many are not shown, and page through them
        fitPaused(pr);
        const pager = h('div', 'a2-pager'); const say = h('span', 'a2-quiet', ''); const btn = h('button', 'a2-nav', ''); btn.type = 'button'; btn.dataset.a2Page = '';
        pager.append(say, btn); grid.after(pager); pager.hidden = true;
        const rows = [...grid.querySelectorAll('.a2-tile')];
        const room = () => fits([...rows, pager, ...(pr ? [pr] : [])]);
        if (room() && start === 0) { view.pageNext = 0; return; }
        pager.hidden = false;
        const words = () => { setText(say, `Showing ${start + 1} to ${start + rows.length} of ${active.length} projects`); setText(btn, start + rows.length < active.length ? 'Show the next ones' : 'Show the first ones'); };
        words();
        while (rows.length > 1 && !room()) { rows.pop().remove(); words(); }
        view.pageNext = start + rows.length < active.length ? start + rows.length : 0;
        return;
      }
    }

    function changedAll() {
      const session = lookOk() ? sessionOf() : null; const out = [];
      for (const b of B.boards(state())) {
        const list = session ? B.changedOf(look, session, b) : null;
        if (list) for (const c of list) out.push({ board: b, ...c });
        else out.push({ board: b, key: '*', words: `${b.props.title}, not seen on this device yet`, n: itemsCount(b.props) });
      }
      return out;
    }

    function renderHead() {
      const st = state(); const now = wall();
      // review F3, F4: counts hold only what was heard in the last 30 minutes, and never claim that nothing runs
      const runs = B.activeRuns(st, now); const fresh = runs.filter((r) => r.fresh).length; const staleRuns = runs.length - fresh;
      setText(cRun, notLiveRuns() ? 'Runs unknown, not connected' : fresh ? plural(fresh, 'simulation running', 'simulations running') : staleRuns ? 'No run heard lately' : 'No run reported');
      cRun.classList.toggle('is-none', !fresh || notLiveRuns());
      const workers = B.workersOf(st, now).filter((x) => x.fresh).length;
      setText(cWork, workers ? plural(workers, 'worker at work', 'workers at work') : 'Nobody at work');
      const nItems = needsNow().length; setText(cNeed, nItems ? `${nItems} need you` : 'Nothing needs you');
      const ch = changedAll(); const nCh = ch.reduce((n, c) => n + (c.n || 1), 0); const at = look.lookedAt();
      setText(cChg, nCh ? `${nCh} changed ${at ? 'since ' + hhmm(at) : 'not yet seen on this device'}` : 'Nothing changed');
      seenBtn.hidden = !nCh;
      const alertText = typeof options.alert === 'function' ? String(options.alert() || '') : '';
      topline.classList.toggle('is-alert', !!alertText);
      setText(topline, alertText || (nCh ? ch.slice(0, 2).map((c) => c.words).join('. ') + (ch.length > 2 ? `. And ${ch.length - 2} more` : '') : 'Nothing changed since you last looked'));
      const cs = connState();
      if (!isLive) { setText(tag, 'MOCK'); tag.dataset.tone = 'mock'; setText(conn, 'Sample projects, scripted, no session'); }
      else if (cs === 'live') { setText(tag, 'LIVE'); tag.dataset.tone = 'live'; setText(conn, 'Connected'); }
      else { setText(tag, 'NOT LIVE'); tag.dataset.tone = 'warn'; setText(conn, cs === 'replaying' ? 'Reconnecting, state unknown' : 'Not connected'); }
      // the bottom line: what the session says it is doing (declared), or what a hook observed it waiting for
      if (st.waiting) { setText(bline, `${Who} is waiting for your permission in the terminal`); setText(bnote, isLive ? 'Observed by a hook' : 'Sample, scripted'); }
      else if (st.declared && st.declared.phase) {
        const verb = { planning: 'is planning', explaining: 'is explaining', thinking: 'is thinking', researching: 'is reading' }[st.declared.phase] || 'is ' + st.declared.phase;
        setText(bline, `${Who} ${verb}${st.declared.detail ? ', ' + st.declared.detail : ''}`);
        setText(bnote, isLive ? 'Claude says this, not observed' : 'Sample, scripted, not observed');
      } else { setText(bline, `${Who} has not said what it is doing yet`); setText(bnote, ''); }
    }

    // ---------------------------------------------------------- the needs corner
    const armedNow = () => !(REARM_QUESTIONS && (mono() - cardAt < rearmMs)) && !flying && view.open && document.visibilityState !== 'hidden';
    function itemSig(it) {
      if (!it) return '';
      if (it.kind === 'question') return JSON.stringify([it.key, it.question.question, it.question.options, it.question.free_text]);
      if (it.kind === 'need') return JSON.stringify([it.key, it.need.text, it.need.step]);
      if (it.kind === 'undelivered') return JSON.stringify([it.key, it.error]);
      return JSON.stringify([it.key, it.decision.configHash, it.decision.status]);
    }
    function chooseCurrent(items) {
      const keys = items.map((i) => i.key);
      if (view.current && keys.includes(view.current)) { view.lastIndex = keys.indexOf(view.current); return; }
      if (!items.length) { view.current = null; view.interstitial = null; return; }
      const next = items[Math.min(view.lastIndex, items.length - 1)];
      // design 4.3: the stack never slides a decision under the pointer. A move he did not choose stops before it.
      if (view.current !== null && next.kind === 'decision') view.interstitial = next.key;
      view.current = next.key; view.lastIndex = keys.indexOf(next.key); view.review = null;
    }

    /** The delivery state of every message he sent, so a change redraws what depends on it (review F1). */
    function deliverySig() {
      if (!delivery) return '';
      return state().outbox.map((m) => { const d = B.deliveryOf(delivery, m); return d.state.slice(0, 2) + (d.error ? '!' : ''); }).join('');
    }
    /** What became of the message he sent last from the panel, in words (review F1). */
    function sentWords() {
      if (!view.sent) return null;
      const m = state().outbox.find((x) => x.id === view.sent.msg); if (!m) return null;
      const tail = view.sent.kind === 'question' ? '. Answering approves nothing' : '';
      if (!isLive) return (view.sent.kind === 'question' ? `Answer sent to ${who}` : `Sent to ${who}`) + tail;
      const d = B.deliveryOf(delivery, m);
      if (d.state === 'queued') return `Sending to ${who}`;
      if (d.state === 'read' || d.state === 'seen') return `${Who} has read it` + tail;
      if (['sent', 'offered'].includes(d.state)) return `Sent to ${who}` + tail;
      return `Not delivered. ${d.error || 'This page has no record of it reaching ' + who}`;
    }
    function renderPanel(force) {
      const st = state(); const items = B.needs(st, delivery);
      chooseCurrent(items);
      const cur = items.find((i) => i.key === view.current) || null;
      const csig = itemSig(cur) + '|' + view.interstitial + '|' + view.open;
      if (csig !== cardSig) {
        cardSig = csig;
        if (view.open) cardAt = mono(); /*MUT-REARM-ADVANCE*/
      }
      // returning from replaying or disconnected counts as the card appearing again (review W4 c)
      const cs = connState(); if (lastConn && lastConn !== cs && ['replaying', 'disconnected'].includes(lastConn) && view.open) cardAt = mono(); lastConn = cs;
      const armed = armedNow();
      const sig = JSON.stringify([csig, items.length, items.map((i) => i.key).indexOf(view.current), view.review, view.note, sentWords(), online(),
        cur && cur.kind === 'need' ? cur.reply : null]);
      if (force || sig !== panelSig) { panelSig = sig; buildPanel(items, cur); }
      updateWaits(armed);
      if (!armed && view.open) { clearTimeout(armTimer); armTimer = setTimeout(() => renderPanel(), Math.max(20, cardAt + rearmMs - mono() + 5)); }
    }

    /** The wait is written on the buttons themselves, aria-disabled so focus stays (review ruling 1). */
    function updateWaits(armed) {
      const off = !online();
      for (const b of needsEl.querySelectorAll('[data-a2-send]')) {
        const wait = !armed || off; const cur = b.getAttribute('aria-disabled') === 'true';
        if (wait !== cur) { if (wait) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); }
        const why = b.querySelector('.a2-why'); if (why) setText(why, off ? ', not connected' : wait ? ', in a moment' : '');
      }
    }

    const drafts = new Map(); // what he typed, per item, kept across a rebuild of the panel
    function buildPanel(items, cur) {
      const ta0 = needsEl.querySelector('textarea'); const had = ta0 && ta0.dataset.item ? ta0.dataset.item : null;
      if (had) drafts.set(had, ta0.value);
      const refocus = ta0 && document.activeElement === ta0;
      while (needsEl.firstChild) needsEl.removeChild(needsEl.firstChild);
      needsEl.dataset.state = view.open ? 'open' : 'collapsed';
      // the open panel takes its own column, so it never covers board content; the panel itself does not move
      if (root.dataset.panel !== needsEl.dataset.state) { root.dataset.panel = needsEl.dataset.state; boardSig = ''; schedule(); }
      if (!view.open) {
        const tab = h('button', 'a2-tab'); tab.type = 'button'; tab.dataset.a2Open = '';
        tab.append(h('strong', 'a2-tabn', items.length ? `${items.length} need you` : 'Nothing needs you'));
        if (items.length) tab.append(h('span', 'a2-tabline', lineOf(items[0])));
        tab.setAttribute('aria-label', items.length ? `${items.length} need you. Open` : 'Nothing needs you');
        needsEl.append(tab); return;
      }
      const top = h('div', 'a2-ptop');
      top.append(h('strong', 'a2-ptitle2', 'Needs you'));
      const idx = cur ? items.findIndex((i) => i.key === cur.key) : -1;
      top.append(h('span', 'a2-of', items.length ? `${idx + 1} of ${items.length}` : 'None'));
      const prev = h('button', 'a2-nav', 'Previous'); prev.type = 'button'; prev.dataset.a2Nav = '-1'; prev.disabled = items.length < 2;
      const next = h('button', 'a2-nav', 'Next'); next.type = 'button'; next.dataset.a2Nav = '1'; next.disabled = items.length < 2;
      const close = h('button', 'a2-nav', 'Close'); close.type = 'button'; close.dataset.a2Close = '';
      top.append(prev, next, close);
      needsEl.append(top);
      const body = h('div', 'a2-pbody');
      if (!cur) body.append(h('p', 'a2-quiet', 'Nothing needs you now'));
      else if (view.interstitial === cur.key) {
        const card = h('div', 'a2-card'); card.dataset.kind = 'interstitial';
        const q = h('h3', 'a2-cq', 'Next is a run that needs your approval'); q.tabIndex = -1; card.append(q);
        const show = h('button', 'a2-show', 'Show'); show.type = 'button'; show.dataset.a2Showdecision = ''; card.append(show);
        body.append(card);
      } else body.append(cardFor(cur));
      // review F8: the note goes under the card, so it never pushes the controls he is about to press
      const sw = view.note || sentWords();
      if (sw) { const n = h('p', 'a2-sentnote', sw); if (/^Not /.test(sw)) n.classList.add('is-bad'); body.append(n); }
      needsEl.append(body);
      const ta = needsEl.querySelector('textarea');
      if (ta && cur) { ta.dataset.item = cur.key; if (drafts.has(cur.key)) ta.value = drafts.get(cur.key); if (refocus && had === cur.key) ta.focus({ preventScroll: true }); }
    }

    function lineOf(it) {
      if (it.kind === 'decision') return 'A run needs your approval';
      if (it.kind === 'undelivered') return `Your answer did not reach ${who}`;
      if (it.kind === 'question') return it.question.question;
      return `${it.board.props.title}, ${it.need.text}`;
    }
    function projOf(it) {
      if (it.kind === 'need') return it.board.props.title;
      const refs = it.kind === 'question' || it.kind === 'undelivered' ? it.question.refs : [];
      const b = B.boardOfRefs(state(), refs); return b ? b.props.title : 'Not tied to a project';
    }
    function sendButton(kind, label, extra) {
      const b = h('button', 'a2-opt'); b.type = 'button'; b.dataset.a2Send = kind;
      for (const [k, v] of Object.entries(extra || {})) b.dataset[k] = v;
      b.append(h('span', 'a2-olabel', label), h('span', 'a2-why', ''));
      return b;
    }

    function cardFor(it) {
      const card = h('div', 'a2-card'); card.dataset.kind = it.kind; card.dataset.item = it.key;
      card.append(h('p', 'a2-cproj', projOf(it)));
      if (it.kind === 'question') {
        const q = it.question;
        const t = h('h3', 'a2-cq', q.question); t.tabIndex = -1; card.append(t);
        if (q.why) { card.append(h('p', 'a2-clabel', 'Why I ask'), h('p', 'a2-cwhy', q.why)); }
        card.append(h('p', 'a2-cmean', `Meanwhile ${who} ${q.meanwhile.charAt(0).toLowerCase() + q.meanwhile.slice(1)}`));
        const opts = h('div', 'a2-opts'); opts.setAttribute('role', 'group'); opts.setAttribute('aria-label', 'Your answer, no option is chosen for you');
        for (const o of q.options) {
          const b = sendButton('option', o.label, { option: o.key });
          if (o.consequence) b.append(h('span', 'a2-ocons', o.consequence));
          opts.append(b);
        }
        card.append(opts);
        if (q.free_text) {
          const id = 'a2-free-' + q.id.replace(/[^\w-]/g, '_');
          const lab = h('label', 'a2-clabel', 'Write my own answer'); lab.htmlFor = id;
          const ta = h('textarea', 'a2-text'); ta.id = id; ta.rows = 2; ta.maxLength = 500;
          card.append(lab, ta, sendButton('free', 'Send my answer'));
        }
      } else if (it.kind === 'undelivered') {
        // review F1: an answer that never reached Claude is shown as such, never as sent
        const t = h('h3', 'a2-cq', it.question.question); t.tabIndex = -1; card.append(t);
        card.append(h('p', 'a2-cwhy', `Your answer did not reach ${who}`));
        card.append(h('p', 'a2-clabel', 'Your answer'), h('p', 'a2-cwhy', it.msg.text));
        if (it.error) card.append(h('p', 'a2-warn', it.error));
        card.append(h('p', 'a2-cmean', 'Answer it again on the page that is open now'));
      } else if (it.kind === 'need') {
        const t = h('h3', 'a2-cq', it.need.text); t.tabIndex = -1; card.append(t);
        const stepLabel = (it.board.props.steps.find((s) => s.id === it.need.step) || {}).label || it.need.step;
        card.append(h('p', 'a2-cwhy', `At ${stepLabel}. Only you can do this`));
        if (it.reply && it.reply.state === 'not_sent') card.append(h('p', 'a2-warn', `Your earlier reply did not reach ${who}${it.reply.error ? '. ' + it.reply.error : ''}`));
        if (it.reply && it.reply.state === 'queued') card.append(h('p', 'a2-cmean', 'Your reply is being sent'));
        const id = 'a2-need-' + it.key.replace(/[^\w-]/g, '_');
        const lab = h('label', 'a2-clabel', `Your reply, sent to ${who}`); lab.htmlFor = id;
        const ta = h('textarea', 'a2-text'); ta.id = id; ta.rows = 2; ta.maxLength = 2000;
        if (it.reply && it.reply.state === 'not_sent' && !drafts.has(it.key)) drafts.set(it.key, it.reply.text);
        card.append(lab, ta, sendButton('need', 'Send reply'));
      } else {
        const d = it.decision;
        card.append(h('p', 'a2-clabel', 'A run needs your approval'));
        const t = h('h3', 'a2-cq', d.summary || 'Proposal'); t.tabIndex = -1; card.append(t);
        const by = ['agent', 'adapter'].includes(d.summaryBy || (d.history[0] && d.history[0].source)) ? `Proposed by ${who}` : 'Proposed on this page';
        card.append(h('p', 'a2-cwhy', by));
        if (view.review === d.id) card.append(reviewOf(d));
        else { const r = h('button', 'a2-show', 'Review'); r.type = 'button'; r.dataset.a2Review = d.id; card.append(r); }
        // review W1, F5: approve on the older page for now, and say where it is
        card.append(h('p', 'a2-elsewhere', 'Approve it on the older page for now'));
        if (approveHref) {
          const a = h('a', 'a2-older', 'Open the older page'); a.href = approveHref; card.append(a);
          card.append(h('p', 'a2-cmean', `It opens ${approveHref} in this tab, in place of this board`));
        } else if (!isLive) card.append(h('p', 'a2-cmean', 'On the live board this is a link to that page'));
      }
      return card;
    }

    /** review W1: Slice 1 shows the decision read only. No approve, trial, adjust, cancel or acknowledge control. */
    function reviewOf(d) {
      const box = h('div', 'a2-review'); box.dataset.decision = d.id;
      const open = ['pending', 'adjusting'].includes(d.status);
      const s = open ? (d.needsAck && !d.acknowledged ? 'Changed since you last saw it. Nothing has started' : 'Waiting for your answer. Nothing has started') : `Status ${d.status}`;
      box.append(h('p', 'a2-rstatus', s));
      if (['replaying', 'disconnected'].includes(connState())) box.append(h('p', 'a2-warn', 'State unknown until the bridge reports'));
      if (Array.isArray(own(state().marks, d.id) ? state().marks[d.id] : null) && state().marks[d.id].length) box.append(h('p', 'a2-warn', 'This rests on something you corrected'));
      const table = h('table', 'a2-config'); table.append(h('caption', null, 'The exact configuration'));
      const full = own(d.variants, 'full') ? d.variants.full : null; const cfg = full ? full.config : d.config;
      const tb = h('tbody');
      for (const k of Object.keys(cfg)) { const tr = h('tr'); tr.append(h('th', null, k), h('td', null, cfg[k] === null || cfg[k] === undefined ? '' : typeof cfg[k] === 'object' ? JSON.stringify(cfg[k]) : String(cfg[k]))); tb.append(tr); }
      table.append(tb); box.append(table);
      if (full && full.estimates.length) {
        const ul = h('ul', 'a2-est');
        for (const e of full.estimates) ul.append(h('li', null, `${e.label} ${e.value === null || e.value === undefined ? 'unknown' : e.value}, ${e.basis}`));
        box.append(h('p', 'a2-clabel', isLive ? 'Estimates' : 'Estimates, MOCK'), ul);
      }
      return box;
    }

    // ---------------------------------------------------------- press guards (review ruling 1, W2)
    /** Record what a send button meant when it was pressed. A press that began during the wait never counts, and a
     *  held key's auto repeat never makes a press. */
    function notePress(e) {
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      const b = e.target.closest && e.target.closest('[data-a2-send]');
      if (!b || !needsEl.contains(b)) { if (e.type === 'pointerdown') pressed = null; return; }
      // review W1 (as in the v0.3 shell): a repeat keeps the record of the press that began it on this button, so a held
      // Space counts once if it began while armed and never if it began during the wait.
      if (e.type === 'keydown' && e.repeat) { if (!(pressed && pressed.el === b)) pressed = { el: b, off: true }; e.preventDefault(); return; }
      pressed = { el: b, off: !sendable(b) };
    }
    const sendable = (b) => armedNow() && b.getAttribute('aria-disabled') !== 'true' && needsEl.contains(b);

    function onPanelClick(e) {
      const t = e.target.closest && e.target.closest('[data-a2-send],[data-a2-open],[data-a2-close],[data-a2-nav],[data-a2-review],[data-a2-showdecision]');
      if (!t || !needsEl.contains(t)) return;
      if (t.dataset.a2Send !== undefined) {
        const p = pressed && pressed.el === t ? pressed : null; pressed = null;
        // review F1: while not live nothing is sent, and the panel says so instead of staying silent
        if (!online()) { e.preventDefault(); view.note = 'Not connected, nothing was sent'; view.sent = null; renderPanel(true); announce(view.note); return; }
        // The handler refuses whatever aria-disabled says (X06), and a press begun during the wait (a05).
        if (/*MUT-HANDLER-REFUSAL*/ (p && p.off) || !sendable(t)) { e.preventDefault(); announce('Wait a moment, this card just appeared'); return; }
        send(t); return;
      }
      if (t.dataset.a2Open !== undefined) { openPanel(); return; }
      if (t.dataset.a2Close !== undefined) { view.open = false; view.note = null; view.sent = null; renderPanel(true); const tb = needsEl.querySelector('.a2-tab'); if (tb) tb.focus({ preventScroll: true }); return; }
      if (t.dataset.a2Nav !== undefined) { move(Number(t.dataset.a2Nav)); return; }
      if (t.dataset.a2Review !== undefined) { view.review = t.dataset.a2Review; renderPanel(true); focusHead(); return; }
      if (t.dataset.a2Showdecision !== undefined) { view.interstitial = null; renderPanel(true); focusHead(); }
    }
    function onPanelKey(e) {
      if (e.key === 'Escape' && view.open) { view.open = false; renderPanel(true); }
    }

    function openPanel(key) {
      view.open = true; view.note = null; view.sent = null;
      if (key && needsNow().some((i) => i.key === key)) { view.current = key; view.interstitial = null; }
      else if (key) view.note = 'That item no longer needs you';
      cardSig = ''; renderPanel(true); focusHead();
    }
    function move(delta) {
      const items = needsNow(); if (!items.length) return;
      const i = Math.max(0, items.findIndex((x) => x.key === view.current));
      view.current = items[(i + delta + items.length) % items.length].key; view.interstitial = null; view.review = null; view.note = null; view.sent = null;
      renderPanel(true); focusHead();
    }
    function focusHead() { const hd = needsEl.querySelector('.a2-cq'); if (hd) hd.focus({ preventScroll: true }); }

    function send(b) {
      const st = state(); const cur = B.needs(st, delivery).find((i) => i.key === view.current);
      if (!cur) return;
      if (!online()) { view.note = 'Not connected, nothing was sent'; view.sent = null; renderPanel(true); return; }
      let ok = false; let msg = null;
      try {
        if (cur.kind === 'question' && b.dataset.a2Send === 'option') { store.dispatch({ op: 'answer', question: cur.question.id, key: b.dataset.option, at: wall() }, 'human'); ok = true; }
        else if (cur.kind === 'question' && b.dataset.a2Send === 'free') {
          const ta = needsEl.querySelector('textarea'); const text = ta ? ta.value.trim() : '';
          if (!text) { view.note = 'Write your answer first'; renderPanel(true); return; }
          store.dispatch({ op: 'answer', question: cur.question.id, text, at: wall() }, 'human'); ok = true;
        } else if (cur.kind === 'need' && b.dataset.a2Send === 'need') {
          const ta = needsEl.querySelector('textarea'); const text = ta ? ta.value.trim() : '';
          if (!text) { view.note = 'Write your reply first'; renderPanel(true); return; }
          store.dispatch({ op: 'ask', text, refs: [`${cur.board.id}#${cur.need.id}`], at: wall() }, 'human'); ok = true;
        }
        if (ok) { const ob = state().outbox; msg = ob.length ? ob[ob.length - 1].id : null; }
      } catch (err) { view.note = 'Not sent. ' + err.message; renderPanel(true); return; }
      if (!ok) return;
      drafts.delete(cur.key);
      try { adapter.deliver(); } catch (err) { /* the outbox keeps it; the adapter reports its own state */ }
      // review F1: the note follows the adapter's record of this message (sending, sent, read or not delivered)
      view.note = null; view.sent = { msg, kind: cur.kind };
      announce(sentWords() || '');
      renderPanel(true); focusHead();
    }

    // ---------------------------------------------------------- camera
    function tileEl(id) { return [...over.querySelectorAll('.a2-tile')].find((t) => t.dataset.board === id) || null; }
    function flight(el, from, to, done) {
      if (reduced() || !el.animate) { done(); return; }
      flying = true; renderPanelWaits();
      const a = el.animate([{ transformOrigin: '0 0', transform: from, opacity: 0.35 }, { transformOrigin: '0 0', transform: to, opacity: 1 }],
        { duration: FLIGHT_MS, easing: C.skin ? C.skin.easing : 'ease' });
      const end = () => { flying = false; done(); renderPanelWaits(); };
      a.onfinish = end; a.oncancel = end;
    }
    function rectMap(a, b) { return `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / Math.max(1, b.width)}, ${a.height / Math.max(1, b.height)})`; }
    function dive(id) {
      if (flying || !own(state().objects, id)) return false;
      const tile = tileEl(id); view.mode = 'project'; view.board = id; renderBoards(true);
      if (tile) { const r0 = tile.getBoundingClientRect(); const r1 = proj.getBoundingClientRect(); flight(proj, rectMap(r0, r1), 'none', () => {}); }
      const ttl = proj.querySelector('.a2-ptitle'); if (ttl) { ttl.tabIndex = -1; ttl.focus({ preventScroll: true }); }
      return true;
    }
    function back() {
      if (flying || view.mode !== 'project') return false;
      const id = view.board; const tile = tileEl(id);
      const finish = () => { view.mode = 'overview'; view.board = null; renderBoards(true); const t = tileEl(id); if (t) t.focus({ preventScroll: true }); };
      if (!tile) { finish(); return true; }
      const r0 = tile.getBoundingClientRect(); const r1 = proj.getBoundingClientRect();
      flight(proj, 'none', rectMap(r0, r1), finish);
      return true;
    }
    function renderPanelWaits() { updateWaits(armedNow()); if (!flying && view.open) renderPanel(); }

    // A tile may be redrawn between press and release (a mark clears, an age ticks), which loses the click. The dive
    // is keyed by the board id under the press and under the release instead.
    let tileDown = null;
    function onBoardDown(e) { const t = e.target.closest && e.target.closest('.a2-tile'); tileDown = t && over.contains(t) && e.button === 0 ? t.dataset.board : null; }
    function onBoardUp(e) {
      const t = e.target.closest && e.target.closest('.a2-tile'); const id = tileDown; tileDown = null;
      if (t && id && t.dataset.board === id && view.mode === 'overview' && !e.target.closest('[data-open-need]')) dive(id);
    }
    function onBoardClick(e) {
      const go = e.target.closest && e.target.closest('[data-open-need]');
      if (go) openPanel(go.dataset.openNeed);
      const pg = e.target.closest && e.target.closest('[data-a2-page]');
      if (pg) { view.pageStart = view.pageNext; renderBoards(true); }
    }
    function onBoardKey(e) {
      const t = e.target.closest && e.target.closest('.a2-tile');
      if (t && (e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); dive(t.dataset.board); }
      if (e.key === 'Escape' && view.mode === 'project') back();
    }

    // ---------------------------------------------------------- changed marks clear when looked at (review 2 iii)
    function inView(el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; }
    function tickSeen() {
      const session = sessionOf();
      const focused = document.hasFocus() && document.visibilityState === 'visible' && !flying;
      if (!focused || !lookOk() || !session) { viewSince.clear(); return; }
      const t = mono(); const due = [];
      for (const b of B.boards(state())) {
        const el = view.mode === 'project' ? (view.board === b.id ? proj : null) : tileEl(b.id);
        const visibleNow = el && !el.hidden && inView(el);
        for (const c of B.changedOf(look, session, b)) {
          const k = `${b.id}|${c.key}|${c.rev}`;
          if (!visibleNow) { viewSince.delete(k); continue; }
          if (!viewSince.has(k)) viewSince.set(k, t);
          else if (t - viewSince.get(k) >= SEEN_AFTER_MS) { due.push([b.id, c.key, c.rev]); viewSince.delete(k); }
        }
      }
      if (due.length) { look.markSeen(session, due, wall()); renderAll(); }
    }
    function markAllSeen() {
      const session = sessionOf();
      if (!lookOk() || !session || !document.hasFocus()) { announce('Marks can be cleared only while connected and focused'); return; }
      const due = [];
      for (const b of B.boards(state())) for (const c of B.changedOf(look, session, b)) due.push([b.id, c.key, c.rev]);
      look.markSeen(session, due, wall()); renderAll();
    }

    // ---------------------------------------------------------- wiring
    let raf = 0;
    function renderAll() { renderBoards(); renderHead(); renderPanel(); }
    const schedule = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderAll(); }); };
    const unsub = store.subscribe(schedule);
    crumb.addEventListener('click', back);
    seenBtn.addEventListener('click', markAllSeen);
    board.addEventListener('click', onBoardClick); board.addEventListener('keydown', onBoardKey);
    board.addEventListener('pointerdown', onBoardDown); board.addEventListener('pointerup', onBoardUp);
    needsEl.addEventListener('pointerdown', notePress, true); needsEl.addEventListener('keydown', notePress, true);
    needsEl.addEventListener('click', onPanelClick); needsEl.addEventListener('keydown', onPanelKey);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && view.mode === 'project' && !needsEl.contains(e.target)) back(); });
    const seenTimer = setInterval(tickSeen, 250);
    const ageTimer = setInterval(() => { renderBoards(); renderHead(); }, 15000);
    global.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', () => { viewSince.clear(); if (document.visibilityState === 'visible' && view.open) cardAt = mono(); schedule(); });
    renderAll();

    return {
      el: root, store, adapter, look,
      dive, back, openPanel, close: () => { view.open = false; renderPanel(true); },
      flying: () => flying, view: () => JSON.parse(JSON.stringify(view)), armed: armedNow,
      // a status change redraws the board and header; the panel keeps its buttons and his draft unless its content changed
      refresh: () => { boardSig = ''; renderAll(); },
      destroy() { unsub(); clearInterval(seenTimer); clearInterval(ageTimer); }
    };
  }

  C.mountBoard = mountBoard;
})(typeof window !== 'undefined' ? window : globalThis);
