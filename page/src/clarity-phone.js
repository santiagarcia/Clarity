/* Clarity phone view v0.3 skin: the design's phone view of 10 Dec, variant R (decisions read only on the phone).
 * The space (clarity-space.js) switches to it when the window is under 600 px wide, or under 500 px tall on a touch
 * screen, and hands it the map's camera. The phone keeps the map's places, flights, trail and chalk, and lays them out
 * in bands: a top bar, the stage, the stop strip, a banner when something waits, the narration band and the thumb bar.
 *
 * Nothing here writes the store except through the shell's own paths: play, pause and the line buttons (data-pb), the
 * selection, Why and Show me (data-quick), the composer, Interrupt, the run's inspection slider (data-view-frame) and
 * the recheck ask. A decision is shown read only and the shell refuses decision presses here (approvals elsewhere).
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  const OPEN = ['pending', 'adjusting'];
  const SMALL = 12; // no text under 12 px on screen (phone design 7)
  const NEAR = 22; // a tap selects the nearest part within 22 px (phone design 5.2)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function mk(tag, cls, attrs) { const e = document.createElement(tag); if (cls) e.className = cls; if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }
  const now = () => (global.performance ? global.performance.now() : Date.now());

  function mount(sp) {
    const { root, box, map, subtitle, form, textarea, env, store, cards, E, S } = sp;
    const isLive = env.isLive; const skin = env.skin; const runKind = env.runKind || 'mock';
    const whoShort = isLive ? 'Claude' : 'MOCK agent';
    const P = { whole: false, sheet: null, about: null, review: null, from: null, pointers: new Map(), g: null, lastTap: null,
      chips: null, longT: null, fitS: 1, wheelT: null, sigs: {}, grab: null, band: null, enterAt: 0 };

    // ------------------------------------------------------------------ DOM
    const ph = mk('div', 'ph', { 'data-ph-root': '' });
    ph.innerHTML = `
      <header class="ph-top"><span class="ph-title"></span><span class="ph-tag"></span><span class="ph-state" role="status" aria-live="off"><i class="ph-dot" aria-hidden="true"></i><span class="ph-word"></span></span></header>
      <div class="ph-stage"><div class="ph-over">
        <div class="ph-qcard" hidden></div>
        <p class="ph-runcap" hidden></p>
        <div class="ph-code" hidden></div>
        <p class="ph-holdnote" hidden>The story holds while you ask</p>
        <div class="ph-sel" hidden aria-hidden="true"></div><p class="ph-selname" hidden aria-hidden="true"></p>
        <div class="ph-chips" role="group" aria-label="Which part did you mean" hidden></div>
        <div class="ph-pills"></div>
        <div class="ph-run" hidden><p class="ph-runlabel"></p><div class="ph-runrow"><label class="cl-sr" for="${esc(root.id || 'ph')}-ph-frame">Inspect an earlier increment</label><input class="ph-range" type="range" min="1" max="1" value="1" data-key="ph-frame"><button type="button" class="ph-livepill" hidden>Live</button></div></div>
      </div></div>
      <nav class="ph-stops" aria-label="Stops of the explanation"></nav>
      <div class="ph-banner" hidden></div>
      <section class="ph-band" aria-label="The explanation">
        <button type="button" class="ph-nav" data-pb="prev" data-key="ph-prev" aria-label="Previous line">&#8249;</button>
        <div class="ph-text"><p class="ph-speaker"></p><p class="ph-agentq" hidden></p><p class="ph-pos"></p></div>
        <button type="button" class="ph-nav" data-pb="next" data-key="ph-next" aria-label="Next line">&#8250;</button>
      </section>
      <div class="ph-thumb" role="group" aria-label="Controls"></div>
      <section class="ph-sheet ph-compose" hidden aria-label="Ask">
        <div class="ph-sheethead" data-ph-grab><span class="ph-grabber" aria-hidden="true"></span></div>
        <div class="ph-about"></div><div class="ph-formslot"></div>
      </section>
      <section class="ph-sheet ph-places" hidden aria-label="The story so far">
        <div class="ph-sheethead" data-ph-grab><span class="ph-grabber" aria-hidden="true"></span><h2 class="ph-sheettitle">The story so far</h2></div>
        <div class="ph-sheetbody"></div>
        <div class="ph-sheetfoot"><button type="button" data-ph="close" data-key="ph-close-places">Close</button></div>
      </section>`;
    const q = (sel) => ph.querySelector(sel);
    const top = q('.ph-top'), stageEl = q('.ph-stage'), over = q('.ph-over'), stopsEl = q('.ph-stops'), banner = q('.ph-banner');
    const band = q('.ph-band'), textEl = q('.ph-text'), speaker = q('.ph-speaker'), agentq = q('.ph-agentq'), posEl = q('.ph-pos');
    const thumb = q('.ph-thumb'), compose = q('.ph-compose'), places = q('.ph-places'), aboutEl = q('.ph-about'), formslot = q('.ph-formslot');
    const qcard = q('.ph-qcard'), runcap = q('.ph-runcap'), holdnote = q('.ph-holdnote'), selbox = q('.ph-sel'), selname = q('.ph-selname');
    const codeEl = q('.ph-code'); const chipsEl = q('.ph-chips'), pills = q('.ph-pills'), runEl = q('.ph-run'), runlabel = q('.ph-runlabel'), range = q('.ph-range'), livepill = q('.ph-livepill');
    range.id = `${env.title ? 'ph' : 'ph'}-${Math.random().toString(36).slice(2, 8)}-frame`; runEl.querySelector('label').setAttribute('for', range.id);
    // two buttons the phone adds to the composer row: Close and "Interrupt and ask"; the row's own Interrupt is hidden
    const row = form.querySelector('.cl-compose-row');
    const closeBtn = mk('button', 'ph-close', { type: 'button', 'data-ph': 'close', 'data-key': 'ph-close' }); closeBtn.textContent = 'Close';
    const intBtn = mk('button', 'ph-interrupt', { type: 'button', 'data-interrupt': '', 'data-key': 'ph-interrupt', 'aria-label': `Interrupt and ask. ${isLive ? 'Claude' : 'The MOCK agent'} sees this when its current step ends.` }); intBtn.textContent = 'Interrupt and ask';

    // ------------------------------------------------------------------ enter and leave
    function enter() {
      root.appendChild(ph);
      stageEl.insertBefore(box, over);
      textEl.insertBefore(subtitle, speaker.nextSibling);
      formslot.appendChild(form);
      if (row) { row.insertBefore(closeBtn, row.firstChild); row.insertBefore(intBtn, closeBtn.nextSibling); }
      P.enterAt = now(); P.sigs = {};
      onViewport();
      // cards re-render and scenes move their own camera after a settle, so the 12 px rule is checked again while shown
      clearInterval(P.tick); P.tick = setInterval(() => { if (S.phone && !S.flying && !P.g && ph.isConnected && ph.offsetParent !== undefined && root.offsetParent !== null) { smallText(); driftCheck(); } }, 250);
    }
    function leave() {
      closeSheet(true); P.whole = false; clearInterval(P.tick);
      closeBtn.remove(); intBtn.remove();
      for (const [, c] of cards) { c.el.removeAttribute('data-ph-off'); clearSmall(c.el); }
      for (const t of root.querySelectorAll('.cl-cardtitle[data-ph-label]')) { t.removeAttribute('data-ph-label'); t.setAttribute('role', 'button'); t.setAttribute('tabindex', '0'); }
      ph.remove();
    }

    // ------------------------------------------------------------------ geometry
    /** The stage's free area: the whole stage with 8 px margins, below the question card when one shows. */
    function safe() {
      const W = sp.vw(), H = sp.vh(); let t = 8;
      if (!qcard.hidden && qcard.offsetHeight) t = Math.max(t, qcard.offsetTop + qcard.offsetHeight + 6);
      if (!runcap.hidden && runcap.offsetHeight) t = Math.max(t, runcap.offsetTop + runcap.offsetHeight + 4);
      if (!codeEl.hidden && codeEl.offsetHeight) t = Math.max(t, codeEl.offsetTop + codeEl.offsetHeight + 6);
      let b = H - 8; if (!runEl.hidden && runEl.offsetHeight) b = Math.min(b, runEl.offsetTop - 4);
      return { l: 8, t: Math.min(t, H * 0.62), r: W - 8, b: Math.max(b, H * 0.5) };
    }
    const fitNow = () => (S.cur ? sp.fitFrame(S.cur) : null);
    function atFit() {
      const f = fitNow(); if (!f || P.whole) return false;
      return Math.abs(S.cam.s - f.s) < f.s * 0.02 && Math.abs(S.cam.cx - f.cx) * f.s < 3 && Math.abs(S.cam.cy - f.cy) * f.s < 3;
    }
    const freshFit = () => { const f = S.phone && !P.whole ? fitNow() : null; if (f && f.s > 0) P.fitS = f.s; return P.fitS; };
    const zoomed = () => S.cam.s > freshFit() * 1.05;
    function stopFollow() { P.userZoom = true; if (S.follow) { S.follow = false; S.waiting = 0; env.renderStagePill(); } }
    function zoomTo(s1, px, py, c0) {
      const c = c0 || S.cam; const r = map.getBoundingClientRect(); const W = sp.vw(), H = sp.vh();
      const x = px == null ? W / 2 : px - r.left, y = py == null ? H / 2 : py - r.top;
      const w = { x: c.cx + (x - W / 2) / c.s, y: c.cy + (y - H / 2) / c.s };
      return { cx: w.x - (x - W / 2) / s1, cy: w.y - (y - H / 2) / s1, s: s1 };
    }

    // ------------------------------------------------------------------ the store, read only
    const st = () => sp.st();
    /** Stops: one per passage of the story; his question and the answer to it belong to the stop where he asked. */
    function stopsOf(s) {
      const ps = s.conversation.passages; const list = []; const of = new Array(ps.length);
      ps.forEach((p, i) => {
        if (p.role === 'you' || p.in_reply_to) {
          let k = -1;
          const msg = p.role === 'you' ? s.outbox.find((m) => m.id === p.msg) : null;
          const ai = msg && msg.anchor ? ps.findIndex((x) => x.id === msg.anchor.passage) : -1;
          if (ai >= 0 && of[ai] != null) k = of[ai];
          else if (p.in_reply_to) { const qi = ps.findIndex((x) => x.msg === p.in_reply_to); if (qi >= 0 && of[qi] != null) k = of[qi]; }
          if (k < 0) k = i > 0 && of[i - 1] != null ? of[i - 1] : -1;
          if (k < 0) { list.push({ first: i, items: [], asks: [] }); k = list.length - 1; }
          of[i] = k; list[k].items.push(i); if (p.role === 'you') list[k].asks.push(p.versions[p.shown].text);
          return;
        }
        of[i] = list.length; list.push({ first: i, items: [i], asks: [] });
      });
      for (const x of list) {
        const p = ps[x.first]; const t = sp.targetAt(x.first, 0);
        x.place = t ? t.id : null; x.title = p.title || (t ? sp.titleOf(t.id) : '') || (E.beatsOf(p)[0] || {}).text || '';
        const o = x.place ? own(s.objects, x.place) : null;
        x.decision = !!(o && o.type === 'decision' && decisionOf(s, o));
        // the part of its place the stop is about, for its own thumbnail
        x.part = null;
        for (const j of x.items) { const pj = ps[j]; if (x.part || pj.role === 'you') continue;
          for (const b of E.beatsOf(pj)) { const tg = b.do && typeof b.do.target === 'string' ? b.do.target : ''; if (x.place && tg.startsWith(x.place + '#')) { x.part = tg.slice(x.place.length + 1); break; } } }
      }
      return { list, of };
    }
    /** The latest decision on the target a decision place shows, open or not. */
    function decisionOf(s, o) {
      if (!o || o.type !== 'decision') return null;
      const ids = s.decisionOrder.filter((id) => s.decisions[id].target === o.props.target); return ids.length ? s.decisions[ids[ids.length - 1]] : null;
    }
    function openDecisionPlace(s) {
      for (const id of s.order) { const o = s.objects[id]; const d = decisionOf(s, o); if (d && OPEN.includes(d.status)) return { id, d }; }
      return null;
    }
    const openQuestion = (s) => { const id = s.questionOrder.find((x) => s.questions[x].status === 'open'); return id ? s.questions[id] : null; };
    function askNow(s) {
      const ps = s.conversation.passages; const cur = ps[s.playback.position]; if (!cur) return null;
      if (cur.role === 'you') return cur.versions[cur.shown].text;
      if (cur.in_reply_to) { const qp = ps.find((x) => x.role === 'you' && x.msg === cur.in_reply_to); return qp ? qp.versions[qp.shown].text : null; }
      return null;
    }
    function runHere(s) {
      const o = S.cur ? own(s.objects, S.cur) : null; if (!o) return null;
      const src = typeof o.props.source === 'string' ? o.props.source : o.id;
      const runs = s.execution.order.map((r) => s.execution.runs[r]).filter((r) => r.target === src); if (!runs.length) return null;
      const sv = own(s.view, src) || {}; const run = runs.find((r) => r.id === sv.run) || runs[runs.length - 1];
      const latest = run.frames.length; const live = sv.frame == null; const k = live ? latest : Math.min(Number(sv.frame) || latest, latest);
      const total = Math.max(1, Math.min(100000, Math.floor(Number(run.total) || 1)));
      return { run, src, latest, k, live, total };
    }
    function stateWord(s) {
      if (P.sheet === 'compose') return 'listening';
      if (openQuestion(s)) return 'waiting for you';
      const r = runHere(s); if (r && ['running', 'cancelling'].includes(r.run.status)) return `running, ${runKind === 'real' ? 'real' : runKind === 'reported' ? 'REPORTED' : 'MOCK'}`;
      const w = sp.doingState(); if (w) return w;
      return openDecisionPlace(s) ? 'waiting for you' : 'paused';
    }
    const labelOf = (ref) => { try { const l = store.resolveRef(ref).label; return l.split(' in ')[0]; } catch (e) { return ref.split('#').pop(); } };


    // ------------------------------------------------------------------ the code excerpt (phone design 5.1)
    /** The code lines the passage is about up to the current beat: a code part (L13 or a symbol), or a scene part linked to code. */
    function codeFocus(s) {
      const ps = s.conversation.passages; const p = ps[s.playback.position]; if (!p || p.role === 'you') return null;
      const bs = E.beatsOf(p); const upto = Math.min(s.playback.beat || 0, bs.length - 1); let found = null; let sym = null;
      for (let i = 0; i <= upto; i++) {
        const d = bs[i] && bs[i].do; const tg = d && typeof d.target === 'string' ? d.target : ''; if (!tg.includes('#')) continue;
        const [id, part] = tg.split('#'); const o = own(s.objects, id); if (!o) continue;
        const code = o.type === 'code' ? o : o.props && typeof o.props.code === 'string' ? own(s.objects, o.props.code) : null;
        if (!code || code.type !== 'code' || !Array.isArray(code.props.lines)) continue;
        const syms = code.props.symbols || {}; const n = code.props.lines.length; const ln = /^L(\d+)$/.exec(part); const stp = /^step(\d+)$/.exec(part);
        let r = null;
        if (ln) r = [Number(ln[1]), Number(ln[1])];
        else if (own(syms, part)) { sym = own(syms, part); r = [sym.from, sym.to]; }
        else if (stp && sym) r = [sym.from + Number(stp[1]), sym.from + Number(stp[1])];
        else if (o.props.lines && typeof own(o.props.lines, part) === 'number') r = [own(o.props.lines, part), own(o.props.lines, part)];
        if (r && r[0] >= 1 && r[0] <= n) found = { id: code.id, lines: code.props.lines, from: r[0], to: Math.min(n, Math.max(r[0], r[1])), path: code.props.path || '' };
      }
      return found;
    }
    function drawCode(s) {
      const f = P.sheet === 'places' || P.whole ? null : codeFocus(s);
      const key = f ? `${f.id}:${f.from}-${f.to}` : '';
      if (key !== P.codeKey) { P.codeKey = key; P.codeOpen = { above: false, below: false }; }
      codeEl.hidden = !f;
      codeEl.style.top = !qcard.hidden && qcard.offsetHeight ? `${qcard.offsetTop + qcard.offsetHeight + 6}px` : '8px';
      if (!f) { set(codeEl, 'code', ''); return; }
      const land = global.innerWidth > global.innerHeight;
      // the lines the beat is about plus up to 2 on either side, fewer when the stage is short
      const pad = land ? 0 : f.to - f.from >= 3 ? 0 : f.to - f.from >= 1 ? 1 : 2;
      let a = Math.max(1, f.from - pad), b = Math.min(f.lines.length, f.to + pad);
      if (P.codeOpen.above) a = 1; if (P.codeOpen.below) b = f.lines.length;
      const above = a - 1, below = f.lines.length - b;
      const row = (i) => `<div class="ph-cl${i >= f.from && i <= f.to ? ' is-on' : ''}"><span class="ph-ln" aria-hidden="true">${i}</span><code>${esc(f.lines[i - 1]) || ' '}</code></div>`;
      const rows = []; for (let i = a; i <= b; i++) rows.push(row(i));
      const fold = (n, which) => n > 0 ? `<button type="button" class="ph-fold" data-ph="fold:${which}" data-key="ph-fold-${which}">${n} ${n === 1 ? 'line' : 'lines'} ${which}</button>` : '';
      set(codeEl, 'code', `<p class="cl-sr">${esc(f.path)}, lines ${f.from} to ${f.to}</p>${fold(above, 'above')}<div class="ph-codebody">${rows.join('')}</div>${fold(below, 'below')}`);
    }

    // ------------------------------------------------------------------ render (after every shell render)
    function set(el, key, html) { if (P.sigs[key] !== html) { P.sigs[key] = html; el.innerHTML = html; } }
    // When a beat adds to the drawing, the fit changes without a flight. Once the scene rests, glide to it unless he moved the view.
    let driftT = 0; let glide = null;
    function driftCheck() {
      cancelAnimationFrame(driftT);
      driftT = requestAnimationFrame(() => {
        if (glide || P.sheet || !S.phone || S.flying || P.g || P.userZoom || P.whole || (sp.queue && sp.queue.busy())) return;
        const f = fitNow(); if (!f) return;
        // a few pixels of drift (a highlight's glow widening the drawing) is left alone, so the picture does not creep
        if (Math.abs(S.cam.s - f.s) < f.s * 0.04 && Math.abs(S.cam.cx - f.cx) * f.s < 12 && Math.abs(S.cam.cy - f.cy) * f.s < 12) return;
        P.refitAt = now();
        if (env.quiet()) { sp.apply(f); sp.settle(); return; }
        const a = { ...S.cam }; const t0 = now(); const D = 220;
        const g = { cancel: false }; glide = g;
        const step = () => {
          if (g.cancel || S.flying || P.g || P.userZoom || !S.phone) { if (glide === g) glide = null; return; }
          const t = clamp((now() - t0) / D, 0, 1); const e = t * (2 - t);
          sp.apply({ cx: a.cx + (f.cx - a.cx) * e, cy: a.cy + (f.cy - a.cy) * e, s: a.s * Math.pow(f.s / a.s, e) });
          if (t < 1) requestAnimationFrame(step); else { glide = null; sp.settle(); }
        };
        requestAnimationFrame(step);
      });
    }
    function render(s) {
      driftCheck();
      const info = stopsOf(s); const pos = s.playback.position; const k = info.of[pos] ?? -1;
      const dp = openDecisionPlace(s); const curObj = S.cur ? own(s.objects, S.cur) : null;
      const showingDecision = !!(curObj && curObj.type === 'decision' && decisionOf(s, curObj));
      const q0 = openQuestion(s); const sel = s.selection.filter((r) => cards.has(r.split('#')[0]));
      const land = global.innerWidth > global.innerHeight;
      ph.classList.toggle('is-land', land);
      ph.classList.toggle('is-listening', P.sheet === 'compose');
      ph.classList.toggle('is-decision', showingDecision && P.sheet !== 'compose');
      ph.classList.toggle('is-whole', P.whole);
      ph.classList.toggle('is-quiet', !!(s.prefs.quiet || E.reducedMotion()));
      // top bar: the title of the stop, the honesty tag, the state word (nothing here is pressable)
      const stop = info.list[k];
      const title = showingDecision ? sp.titleOf(S.cur) : stop ? stop.title : S.cur ? sp.titleOf(S.cur) : (env.title || '');
      set(q('.ph-title'), 'title', esc(title));
      set(q('.ph-tag'), 'tag', isLive ? (runKind === 'reported' ? '<span class="cl-tag cl-tag-reported">REPORTED runs</span>' : '') : '<span class="cl-tag cl-tag-mock">MOCK</span>');
      const word = stateWord(s);
      set(q('.ph-word'), 'word', esc(word));
      top.dataset.state = word.startsWith('running') ? 'running' : word;
      // stop strip
      const html = info.list.map((x, i) => {
        const cls = ['ph-stop', i < k ? 'is-done' : i === k ? 'is-now' : 'is-ahead'];
        const dOpen = x.decision && dp && x.place === dp.id; if (x.decision) cls.push('is-decision'); if (dOpen) cls.push('is-open');
        if (x.asks.length) cls.push('has-ask');
        return `<button type="button" class="${cls.join(' ')}" data-ph="stop:${i}" data-key="ph-stop-${i}" aria-label="Stop ${i + 1}, ${esc(x.title)}${x.asks.length ? ', you asked here' : ''}${dOpen ? ', a decision waits' : ''}"${i === k ? ' aria-current="step"' : ''}>${i + 1}</button>`;
      }).join('');
      if (P.sigs.stops !== html) { P.sigs.stops = html; stopsEl.innerHTML = html; const now0 = stopsEl.querySelector('.is-now'); if (now0) stopsEl.scrollLeft = Math.max(0, now0.offsetLeft - stopsEl.clientWidth / 2 + 22); }
      // banner: an open decision that is not on the stage
      const bOn = !!(dp && dp.id !== S.cur && P.sheet !== 'compose');
      banner.hidden = !bOn; ph.classList.toggle('has-banner', bOn);
      set(banner, 'banner', bOn ? `${skin.runTag(runKind)}<p class="ph-bannertext"><strong>A decision waits.</strong> Nothing has started.</p><button type="button" data-ph="see:${esc(dp.id)}" data-key="ph-see">See it</button>` : '');
      // narration band: speaker, the agent's question when one is open, the position
      const ps = s.conversation.passages; const cur = ps[pos]; const bs = cur ? E.beatsOf(cur) : []; const bi = s.playback.beat || 0;
      const reply = !!(cur && cur.in_reply_to);
      speaker.textContent = q0 ? `${isLive ? 'Claude' : 'The MOCK agent'} asks you` : !cur ? '' : cur.role === 'you' ? 'You asked' : reply ? `${whoShort}, answering you` : isLive ? 'Claude, explaining' : `${whoShort}, prepared`;
      speaker.classList.toggle('is-asking', !!q0);
      agentq.hidden = !q0; if (q0 && agentq.textContent !== q0.question) agentq.textContent = q0.question;
      band.classList.toggle('is-asking', !!q0);
      posEl.textContent = cur ? `${reply ? 'answer, ' : ''}line ${Math.min(bi + 1, bs.length || 1)} of ${bs.length || 1}${P.review && P.review.ahead(info) > 0 ? '' : ''}` : 'Nothing yet';
      // thumb bar
      set(thumb, 'thumb', thumbHtml(s, sel, showingDecision ? decisionOf(s, curObj) : null, q0));
      // the composer sheet
      if (P.sheet === 'compose') set(aboutEl, 'about', aboutHtml(s, sel));
      if (P.sheet === 'places') drawPlaces(s, info, k);
      // stage overlays
      const ask = askNow(s);
      qcard.hidden = !ask || P.whole || !S.follow;
      set(qcard, 'qcard', ask ? `<p class="ph-qwho">You asked here</p><p class="ph-qtext">${esc(ask)}</p>` : '');
      holdnote.hidden = P.sheet !== 'compose';
      drawRun(s);
      drawCode(s);
      drawPills(s, info, k);
      onViewportLate();
      if (!S.flying) smallText();
    }
    function thumbHtml(s, sel, d, q0) {
      const g = skin.glyph.sent;
      if (d && OPEN.includes(d.status) && !sel.length) {
        const marks = Array.isArray(own(s.marks || {}, d.id)) ? own(s.marks, d.id) : [];
        const rc = marks.length ? `<button type="button" class="ph-wide" data-ph="recheck:${esc(d.id)}" data-key="ph-recheck">Ask ${isLive ? 'Claude' : 'the MOCK agent'} to recheck <span aria-hidden="true">${g}</span></button>` : '';
        return `${rc}<button type="button" class="ph-ask" data-ph="ask-decision:${esc(d.id)}" data-key="ph-ask-decision">Ask about it</button>${rc ? '' : '<button type="button" class="ph-placesbtn" data-ph="places" data-key="ph-places">Places</button>'}`;
      }
      if (sel.length && P.sheet !== 'compose') {
        return `<button type="button" class="ph-small" data-quick="why" data-key="ph-why" title="${esc(skin.words.sent)}">Why <span aria-hidden="true">${g}</span></button><button type="button" class="ph-small" data-quick="show" data-key="ph-show" title="${esc(skin.words.sent)}">Show me <span aria-hidden="true">${g}</span></button><button type="button" class="ph-ask" data-ph="ask-about" data-key="ph-ask-about">Ask about it</button><button type="button" class="ph-clear" data-ph="clear" data-key="ph-clear" aria-label="Clear the selection">&#215;</button>`;
      }
      const playing = s.playback.playing;
      return `<button type="button" class="ph-play" data-pb="toggle" data-key="ph-play" aria-label="${playing ? 'Pause' : 'Play'}"><span aria-hidden="true">${playing ? '&#10074;&#10074;' : '&#9654;'}</span></button><button type="button" class="ph-ask" data-ph="${q0 ? 'answer' : 'ask'}" data-key="ph-ask">${q0 ? 'Answer' : 'Ask'}</button><button type="button" class="ph-placesbtn" data-ph="places" data-key="ph-places">Places</button>`;
    }
    function aboutHtml(s, sel) {
      const a = P.about;
      if (a && a.kind === 'decision') return `<span class="ph-aboutlabel">About</span><span class="ph-aboutchip">the decision <button type="button" data-ph="about-clear" data-key="ph-about-clear" aria-label="Not about the decision">&#215;</button></span>`;
      if (sel.length) return `<span class="ph-aboutlabel">About</span>${sel.map((r) => `<span class="ph-aboutchip">${esc(labelOf(r))} <button type="button" data-unselect="${esc(r)}" data-key="ph-un-${esc(r)}" aria-label="Remove ${esc(labelOf(r))}">&#215;</button></span>`).join('')}`;
      return `<span class="ph-aboutlabel">About what is on the stage</span>`;
    }
    function drawRun(s) {
      const r = runHere(s);
      if (!r || P.whole) { runEl.hidden = true; runcap.hidden = true; return; }
      const word = skin.runWord(runKind);
      const status = r.run.status === 'running' ? `computing increment ${Math.min(r.latest + 1, r.total)} of ${r.total}, showing ${r.latest || 'nothing yet'}` : r.run.status === 'cancelling' ? 'stopping at the next increment' : `${r.run.status}, ${r.latest} of ${r.total} increments`;
      runcap.hidden = false; const cap = `${word} ${status}`; if (runcap.textContent !== cap) runcap.textContent = cap;
      runEl.hidden = !r.latest;
      runlabel.textContent = r.live ? 'drag to see an earlier increment' : `showing ${r.k}, live is ${r.latest}`;
      range.max = String(Math.max(1, r.latest)); if (document.activeElement !== range || !P.g) range.value = String(Math.max(1, r.k));
      range.dataset.viewFrame = r.run.id; range.dataset.viewTarget = r.src;
      livepill.hidden = r.live; livepill.dataset.viewLive = r.run.id; livepill.dataset.viewTarget = r.src;
    }
    function drawPills(s, info, k) {
      const bits = [];
      if (zoomed() || P.whole) bits.push('<button type="button" class="ph-pill" data-ph="fit" data-key="ph-fit">Fit</button>');
      if (!S.follow && !P.whole) bits.push('<button type="button" class="ph-pill" data-ph="follow" data-key="ph-follow">Back to the story</button>');
      else if (P.review) { const n = P.review.ahead(info, k); if (n > 0) bits.push(`<button type="button" class="ph-pill" data-ph="live" data-key="ph-live">Back to live, ${n} ahead</button>`); else P.review = null; }
      set(pills, 'pills', bits.join(''));
    }

    // ------------------------------------------------------------------ the places sheet: the story so far
    function drawPlaces(s, info, k) {
      const views = env.workspaces();
      const mode = (m) => `aria-pressed="${!!s.prefs[m]}"`;
      const rows = info.list.map((x, i) => {
        const p = s.conversation.passages[x.first]; const bs = E.beatsOf(p);
        const asks = x.asks.map((a) => `<span class="ph-rowask">You asked ${esc(a)}</span>`).join('');
        const meta = `${bs.length} ${bs.length === 1 ? 'line' : 'lines'}${x.place ? ', ' + esc(sp.titleOf(x.place)) : ''}${i === k ? ', now' : ''}`;
        return `<li class="ph-row${i === k ? ' is-now' : ''}${x.decision ? ' is-decision' : ''}"><div class="ph-rowmain"><button type="button" class="ph-rowbtn" data-ph="row:${i}" data-key="ph-row-${i}"><span class="ph-num" aria-hidden="true">${i + 1}</span><span class="ph-draw" data-draw="${esc(x.place || '')}" data-draw-part="${esc(x.part || '')}" aria-hidden="true"></span><span class="ph-rowtext"><span class="ph-rowtitle">${esc(x.title)}</span>${asks}<span class="ph-rowmeta">${meta}</span></span></button></div></li>`;
      }).join('');
      const sw = views.map((w) => `<button type="button" data-ph="ws:${esc(w.label)}" data-key="ph-ws-${esc(w.label)}">Switch to ${esc(w.label)}${w.adapter && w.adapter.live === true ? '' : ', MOCK'}</button>`).join('');
      const speed = s.prefs.speed === 1 ? 'Slower' : `Speed ${s.prefs.speed}x`;
      const html = `<button type="button" class="ph-wholemap" data-ph="whole" data-key="ph-whole" aria-label="Show the whole map on the stage">${miniMap(s)}</button>
        <ol class="ph-rows">${rows}</ol>
        ${sw ? `<div class="ph-switch">${sw}</div>` : ''}
        <div class="ph-viewopts" role="group" aria-label="View, local. Nothing here is sent."><button type="button" data-mode="quiet" ${mode('quiet')}>Quiet</button><button type="button" data-space="look" aria-pressed="${sp.ink()}">Dark board</button><button type="button" data-slower>${speed}</button><button type="button" data-mode="hold" ${mode('hold')}>Hold</button></div>
        <p class="ph-mocknote">${env.adapterEl ? env.adapterEl.innerHTML : ''}</p>`;
      const body = places.querySelector('.ph-sheetbody');
      if (P.sigs.places !== html) {
        P.sigs.places = html; const y = body.scrollTop; body.innerHTML = html; body.scrollTop = y;
        for (const d of body.querySelectorAll('[data-draw]')) d.innerHTML = drawingOf(d.dataset.draw, d.dataset.drawPart || null);
        // the whole map preview: each place drawn inside its shape
        for (const m of body.querySelectorAll('svg[data-mmd]')) { const c = drawingClone(m.dataset.mmd, null); if (!c) continue; m.setAttribute('viewBox', c.getAttribute('viewBox')); m.innerHTML = c.innerHTML; m.setAttribute('class', `ph-mmd ${c.getAttribute('class') || ''}`); }
      }
    }
    /** The whole map in 150 px: a shape per place, the trail, the place shown now. */
    function miniMap(s) {
      const ids = S.order.filter((id) => S.reached.has(id) && S.boxes.has(id)); if (!ids.length) return '<svg viewBox="0 0 10 10"></svg>';
      const bs = ids.map((id) => S.boxes.get(id)); const x0 = Math.min(...bs.map((b) => b.x)) - 40, y0 = Math.min(...bs.map((b) => b.y)) - 40;
      const x1 = Math.max(...bs.map((b) => b.x + b.w)) + 40, y1 = Math.max(...bs.map((b) => b.y + (b.card || 300) + sp.HANDLE)) + 40;
      const rects = ids.map((id) => { const b = S.boxes.get(id); const o = s.objects[id]; const h = b.card || 300;
        const pic = drawingClone(id, null) ? `<svg data-mmd="${esc(id)}" x="${b.x + 16}" y="${b.y + sp.HANDLE + 16}" width="${b.w - 32}" height="${h - 32}" preserveAspectRatio="xMidYMid meet"></svg>` : '';
        return `<rect class="ph-mm${o.type === 'decision' ? ' is-decision' : ''}${id === S.cur ? ' is-cur' : ''}" x="${b.x}" y="${b.y + sp.HANDLE}" width="${b.w}" height="${h}" rx="14"/>${pic}`; }).join('');
      const tr = E.trail(s, s.playback.position, s.playback.beat || 0).map((t) => S.boxes.get(t.id)).filter(Boolean).map((b) => `${(b.x + b.w / 2).toFixed(0)},${(b.y + sp.HANDLE + (b.card || 300) / 2).toFixed(0)}`);
      const dots = tr.map((pt, i) => `<circle class="ph-mmstop${i === tr.length - 1 ? ' is-cur' : ''}" cx="${pt.split(',')[0]}" cy="${pt.split(',')[1]}" r="${i === tr.length - 1 ? 34 : 24}"/>`).join('');
      return `<svg viewBox="${x0} ${y0} ${x1 - x0} ${y1 - y0}" preserveAspectRatio="xMidYMid meet">${rects}${tr.length > 1 ? `<polyline class="ph-mmglow" points="${tr.join(' ')}"/><polyline class="ph-mmtrail" points="${tr.join(' ')}"/>` : ''}${dots}</svg>`;
    }
    /** A 76 by 56 drawing of a place: its own picture without any text, or a plain shape for its kind. */
    /** A copy of a place's drawing with no text and no hooks, the whole drawing (the scene's own zoom undone), and when a part
     * is named that part in full colour with the rest faded, so stops at the same place get their own picture. */
    function drawingClone(id, part) {
      const c = cards.get(id);
      const svg = c && c.el.querySelector('svg.cl-scene, svg.cl-fig, .cl-body svg');
      if (!(svg && svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width)) return null;
      const cl = svg.cloneNode(true);
      const layer = cl.querySelector('[data-layer="world"]');
      if (layer) { layer.removeAttribute('transform'); layer.style.transform = ''; }
      if (part) {
        const hit = [...cl.querySelectorAll(`[data-part="${CSS.escape(part)}"], [data-ref="${CSS.escape(id + '#' + part)}"], [data-mt="n-${CSS.escape(part)}"]`)];
        // the picture is framed on that part (from the live drawing, in the layer's own units), so each stop shows what it was about
        const live = svg.querySelector(`[data-part="${CSS.escape(part)}"], [data-ref="${CSS.escape(id + '#' + part)}"], [data-mt="n-${CSS.escape(part)}"]`);
        // its shapes (never its labels) on screen, back into the drawing's units with the scene's own zoom undone
        let bb = null; const vb = svg.viewBox.baseVal; const lay = svg.querySelector('[data-layer="world"]');
        const ctm = svg.getScreenCTM && svg.getScreenCTM();
        if (live && ctm) {
          const inv = ctm.inverse(); const cm = (lay && E.camera.parse(lay.style.transform)) || { x: 0, y: 0, s: 1 };
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const e of [live, ...live.querySelectorAll('*')]) {
            if (e.closest('text') || e.tagName === 'g') continue; const r = e.getBoundingClientRect(); if (!(r.width > 0.5 || r.height > 0.5)) continue;
            for (const [px, py] of [[r.left, r.top], [r.right, r.bottom]]) {
              const v = new DOMPoint(px, py).matrixTransform(inv); const lx = (v.x - cm.x) / cm.s, ly = (v.y - cm.y) / cm.s;
              x0 = Math.min(x0, lx); y0 = Math.min(y0, ly); x1 = Math.max(x1, lx); y1 = Math.max(y1, ly);
            }
          }
          if (x1 > x0 || y1 > y0) bb = { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
        }
        if (hit.length && bb && bb.width > 0 && bb.height > 0) {
          const A = 76 / 56; let w = Math.max(bb.width * 1.6, bb.height * 1.6 * A, vb.width * 0.3); w = Math.min(w, vb.width); const h = w / A;
          const cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
          cl.setAttribute('viewBox', `${(cx - w / 2).toFixed(1)} ${(cy - h / 2).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`);
        }
      }
      for (const t of cl.querySelectorAll('text, title, desc, foreignObject')) t.remove();
      for (const e of cl.querySelectorAll('[id]')) e.removeAttribute('id');
      for (const e of [cl, ...cl.querySelectorAll('*')]) { for (const a of [...e.attributes]) if (/^(on|data-|aria-|role|tabindex)/i.test(a.name)) e.removeAttribute(a.name); }
      cl.setAttribute('class', `${svg.getAttribute('class') || ''} ph-drawsvg`); cl.setAttribute('preserveAspectRatio', 'xMidYMid meet'); cl.setAttribute('aria-hidden', 'true'); cl.setAttribute('focusable', 'false');
      return cl;
    }
    function drawingOf(id, part) {
      const o = own(st().objects, id);
      const cl = drawingClone(id, part); if (cl) return cl.outerHTML;
      const t = o ? o.type : '';
      if (t === 'decision') return '<svg class="ph-drawsvg" viewBox="0 0 76 56"><rect class="ph-g-dec" x="6" y="6" width="64" height="44" rx="8"/></svg>';
      if (t === 'code' || t === 'history') return `<svg class="ph-drawsvg" viewBox="0 0 76 56"><rect class="ph-g-box" x="4" y="4" width="68" height="48" rx="6"/>${[12, 20, 28, 36, 44].map((y, i) => `<rect class="ph-g-line${i === 2 ? ' is-hot' : ''}" x="${10 + (i % 2) * 6}" y="${y - 2}" width="${44 - (i % 3) * 8}" height="4" rx="2"/>`).join('')}</svg>`;
      return '<svg class="ph-drawsvg" viewBox="0 0 76 56"><rect class="ph-g-box" x="4" y="4" width="68" height="48" rx="6"/><rect class="ph-g-line" x="12" y="18" width="40" height="5" rx="2"/><rect class="ph-g-line" x="12" y="30" width="28" height="5" rx="2"/></svg>';
    }

    // ------------------------------------------------------------------ each camera frame and each settle
    /** Which places are drawn: on the stage only the current one (and the one a flight leaves); every reached place in the whole map. */
    function shownPlace(id) { return P.whole ? S.reached.has(id) && S.boxes.has(id) : id === S.cur || (!!S.flying && id === P.from); }
    function frame() {
      for (const [id, c] of cards) c.el.toggleAttribute('data-ph-off', !shownPlace(id));
      if (!S.flying && P.from) P.from = null;
      drawSel();
    }
    function settled() {
      P.from = null; const f = fitNow(); P.fitS = f ? f.s : S.cam.s;
      // a flight aimed at a fit measured before the stage's overlays settled lands off fit; correct it once it rests, unless he moved the view
      if (f && !atFit()) driftCheck(); smallText(); frame(); drawPills(st(), stopsOf(st()), stopsOf(st()).of[st().playback.position] ?? -1); }
    /** phone design 5.1: text under 12 px on screen is not drawn, and comes back when he zooms in. Shapes always are. */
    function smallText() {
      const s = S.cam.s;
      // On the phone a card title is a label (a tap on the picture picks the card), so it is not offered as a tiny button.
      for (const t of root.querySelectorAll('.cl-cardtitle[role]')) { t.setAttribute('data-ph-label', ''); t.removeAttribute('role'); t.removeAttribute('tabindex'); }
      for (const [id, c] of cards) {
        if (!shownPlace(id)) continue;
        for (const t of c.el.querySelectorAll('svg text')) {
          const fs = parseFloat(getComputedStyle(t).fontSize) || 13; let k = 0;
          try { const bb = t.getBBox(); const r = t.getBoundingClientRect(); if (bb.height > 0 && r.height > 0) k = r.height / bb.height; } catch (e) { k = 0; }
          if (!k) { const svg = t.ownerSVGElement; const vb = svg && svg.viewBox && svg.viewBox.baseVal; const r = svg && svg.getBoundingClientRect(); k = vb && vb.width && r ? r.width / vb.width : s; }
          t.toggleAttribute('data-ph-small', fs * k < SMALL - 0.05);
        }
        const seen = new Set(); const walk = document.createTreeWalker(c.el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          if (!/\S/.test(n.nodeValue)) continue; const e = n.parentElement; if (!e || seen.has(e) || e.closest('svg')) continue; seen.add(e);
          // the scale this element is drawn at on screen (its layout width against its screen width), else the camera's
          const ow = e.offsetWidth; const k = ow > 0 ? e.getBoundingClientRect().width / ow : s;
          const small = (parseFloat(getComputedStyle(e).fontSize) || 14) * (k > 0 ? k : s) < SMALL - 0.05;
          e.toggleAttribute('data-ph-small', small); e.toggleAttribute('data-ph-ok', !small);
        }
      }
    }
    function clearSmall(el) { for (const e of el.querySelectorAll('[data-ph-small],[data-ph-ok]')) { e.removeAttribute('data-ph-small'); e.removeAttribute('data-ph-ok'); } }
    /** The selected part: a 3 px purple outline and its name, in stage coordinates. */
    function drawSel() {
      const s = st(); const ref = s.selection.find((r) => r.split('#')[0] === S.cur && r.includes('#'));
      const els = ref ? partEls(ref) : [];
      if (!els.length || P.whole) { selbox.hidden = true; selname.hidden = true; return; }
      const sr = stageEl.getBoundingClientRect(); const rs = els.map((e) => e.getBoundingClientRect()).filter((r) => r.width || r.height);
      if (!rs.length) { selbox.hidden = true; selname.hidden = true; return; }
      const l = Math.min(...rs.map((r) => r.left)) - sr.left - 5, t = Math.min(...rs.map((r) => r.top)) - sr.top - 5;
      const w = Math.max(...rs.map((r) => r.right)) - sr.left + 5 - l, h = Math.max(...rs.map((r) => r.bottom)) - sr.top + 5 - t;
      selbox.hidden = false; selbox.style.transform = `translate(${Math.round(l)}px,${Math.round(t)}px)`; selbox.style.width = Math.round(w) + 'px'; selbox.style.height = Math.round(h) + 'px';
      const name = `you picked ${labelOf(ref)}`; if (selname.textContent !== name) selname.textContent = name;
      selname.hidden = false; const nw = selname.offsetWidth, nh = selname.offsetHeight; const W = sr.width;
      let x = clamp(l + w + 6, 6, Math.max(6, W - nw - 6)); let y = clamp(t - nh - 4, 6, Math.max(6, sr.height - nh - 6));
      if (x < l + w && x + nw > l && y + nh > t && y < t + h) y = clamp(t + h + 6, 6, Math.max(6, sr.height - nh - 6));
      selname.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    }
    function partEls(ref) {
      const c = cards.get(ref.split('#')[0]); if (!c) return [];
      return [...c.el.querySelectorAll(`[data-ref="${CSS.escape(ref)}"]`)].filter((e) => !e.classList.contains('cl-cardtitle'));
    }

    // ------------------------------------------------------------------ pointing
    /** The parts near a point on the stage: within 22 px, a part that holds a nearer smaller part gives way to it. */
    function nearParts(x, y) {
      const c = S.cur && cards.get(S.cur); if (!c) return [];
      const best = new Map();
      for (const e of c.el.querySelectorAll('[data-ref]')) {
        const ref = e.getAttribute('data-ref'); if (!ref || !ref.includes('#') || e.classList.contains('cl-cardtitle') || e.closest('[data-ph-small]')) continue;
        const r = e.getBoundingClientRect(); if (!r.width && !r.height) continue;
        const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)); if (d > NEAR) continue;
        const area = r.width * r.height; const was = best.get(ref);
        if (!was || d < was.d || (d === was.d && area < was.area)) best.set(ref, { ref, d, area, r });
      }
      let list = [...best.values()];
      const holds = (a, b) => a.r.left <= b.r.left + 1 && a.r.top <= b.r.top + 1 && a.r.right >= b.r.right - 1 && a.r.bottom >= b.r.bottom - 1 && a.area > b.area * 1.5;
      list = list.filter((a) => !list.some((b) => b !== a && holds(a, b)));
      return list.sort((a, b) => a.d - b.d || a.area - b.area);
    }
    function select(ref) {
      hideChips();
      try { store.dispatch({ op: 'select', ids: [ref], mode: 'replace' }, 'human'); } catch (e) { /* refused */ }
    }
    function showChips(list, x, y) {
      const sr = stageEl.getBoundingClientRect();
      chipsEl.innerHTML = list.map((c) => `<button type="button" data-ph="pick:${esc(c.ref)}" data-key="ph-pick-${esc(c.ref)}">${esc(labelOf(c.ref))}</button>`).join('');
      chipsEl.hidden = false; P.chips = true;
      const w = chipsEl.offsetWidth, h = chipsEl.offsetHeight;
      chipsEl.style.transform = `translate(${Math.round(clamp(x - sr.left - w / 2, 6, sr.width - w - 6))}px,${Math.round(clamp(y - sr.top + 26, 6, sr.height - h - 6))}px)`;
    }
    function hideChips() { if (P.chips) { P.chips = null; chipsEl.hidden = true; chipsEl.innerHTML = ''; } }
    function placeAt(x, y) {
      for (const id of S.order) { if (!shownPlace(id)) continue; const c = cards.get(id); const r = c && c.el.getBoundingClientRect(); if (r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return id; }
      return null;
    }
    function tap(x, y) {
      if (P.chips) { hideChips(); return; }
      if (P.whole) { const id = placeAt(x, y); if (id) { P.whole = false; sp.showPlace(id); env.render(); } return; }
      const t = now();
      if (P.lastTap && t - P.lastTap.t < 330 && Math.hypot(x - P.lastTap.x, y - P.lastTap.y) < 40) { P.lastTap = null; doubleTap(x, y); return; }
      P.lastTap = { t, x, y };
      // the part drawn under the finger wins; otherwise the nearest within 22 px, and chips when two are as near
      const hit = document.elementsFromPoint(x, y).map((e) => e.closest && e.closest('[data-ref*="#"]')).find((e) => e && cards.get(S.cur) && cards.get(S.cur).el.contains(e) && !e.closest('[data-ph-small]'));
      if (hit) { select(hit.getAttribute('data-ref')); return; }
      const c = nearParts(x, y);
      if (!c.length) return; // a tap on empty paper keeps the selection (phone design 5.2)
      if (c.length > 1 && c[1].d - c[0].d < 8) { showChips(c.slice(0, 3), x, y); return; }
      select(c[0].ref);
    }
    function doubleTap(x, y) {
      stopFollow(); freshFit();
      const to = zoomed() ? fitNow() : zoomTo(clamp(P.fitS * 2, P.fitS, P.fitS * 4), x, y);
      sp.personMove(to, !env.quiet()); env.render();
    }
    function longPress(x, y) {
      if (!P.g || P.g.moved) return; P.g.long = true;
      const hit = document.elementsFromPoint(x, y).map((e) => e.closest && e.closest('[data-ref*="#"]')).find((e) => e && cards.get(S.cur) && cards.get(S.cur).el.contains(e));
      const c = nearParts(x, y); const ref = hit ? hit.getAttribute('data-ref') : c.length ? c[0].ref : null; if (ref) select(ref);
      openCompose(ref ? { kind: 'sel' } : null);
    }

    // ------------------------------------------------------------------ gestures on the stage
    const INTERACTIVE = 'button, a, input, select, textarea, summary, label, details, [contenteditable]';
    const pts = () => [...P.pointers.values()];
    function onDown(e) {
      if (!S.phone || (e.target.closest && e.target.closest(INTERACTIVE))) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      P.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { map.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
      clearTimeout(P.longT);
      if (P.pointers.size === 1) {
        P.g = { kind: 'one', x0: e.clientX, y0: e.clientY, t0: now(), cam0: { ...S.cam }, moved: false, axis: null, last: { x: e.clientX, t: now() }, v: 0 };
        const x = e.clientX, y = e.clientY; P.longT = setTimeout(() => longPress(x, y), 500);
      } else if (P.pointers.size === 2) {
        const [a, b] = pts(); env.noteIntent(); stopFollow(); if (P.whole) { P.whole = false; } freshFit();
        P.g = { kind: 'pinch', d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), cam0: { ...S.cam }, m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      }
    }
    function onMove(e) {
      if (!P.pointers.has(e.pointerId)) return;
      P.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = P.g; if (!g) return;
      if (g.kind === 'pinch') {
        if (P.pointers.size < 2) return;
        const [a, b] = pts(); const f = Math.hypot(a.x - b.x, a.y - b.y) / g.d0;
        const s1 = clamp(g.cam0.s * f, P.fitS * 0.3, P.fitS * 4);
        const c = zoomTo(s1, g.m0.x, g.m0.y, g.cam0); const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        sp.apply({ cx: c.cx - (m.x - g.m0.x) / s1, cy: c.cy - (m.y - g.m0.y) / s1, s: s1 }); return;
      }
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.moved && Math.hypot(dx, dy) < 8) return;
      if (!g.moved) {
        g.moved = true; clearTimeout(P.longT);
        g.axis = zoomed() || P.whole ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'none';
        if (g.axis === 'pan') { env.noteIntent(); stopFollow(); }
      }
      const t = now(); g.v = (e.clientX - g.last.x) / Math.max(1, t - g.last.t); g.last = { x: e.clientX, t };
      if (g.axis === 'pan') sp.apply({ cx: g.cam0.cx - dx / S.cam.s, cy: g.cam0.cy - dy / S.cam.s, s: S.cam.s });
      else if (g.axis === 'swipe' && !env.quiet()) sp.apply({ ...g.cam0, cx: g.cam0.cx - dx / g.cam0.s });
    }
    function onUp(e) {
      if (!P.pointers.has(e.pointerId)) return;
      const p = P.pointers.get(e.pointerId); P.pointers.delete(e.pointerId);
      try { map.releasePointerCapture(e.pointerId); } catch (err) { /* released */ }
      const g = P.g; if (!g) return;
      if (g.kind === 'pinch') { if (!P.pointers.size) { P.g = null; endZoom(); } return; }
      P.g = null; clearTimeout(P.longT);
      if (e.type === 'pointercancel' || g.long) { if (g.axis === 'swipe') snap(g.cam0); return; }
      if (!g.moved) { tap(p.x, p.y); return; }
      if (g.axis === 'pan') { sp.settle(); env.render(); return; }
      if (g.axis === 'swipe') {
        const dx = p.x - g.x0; const dt = Math.max(1, now() - g.t0);
        const commit = Math.abs(dx) > sp.vw() * 0.3 || (Math.abs(dx) > 24 && (Math.abs(dx) / dt > 0.5 || Math.abs(g.v) > 0.5));
        if (!commit || !step(dx < 0 ? 1 : -1)) snap(g.cam0);
      }
    }
    function snap(c) { sp.apply(c); sp.settle(); }
    function endZoom() {
      const s = S.cam.s;
      if (s < P.fitS * 0.85) { P.whole = true; const w = sp.wholeFrame(); sp.personMove(w, false); }
      else if (s < P.fitS * 1.02) { P.whole = false; sp.follow(true); }
      else sp.settle();
      env.render();
    }
    function onWheel(e) {
      e.preventDefault(); env.noteIntent(); stopFollow();
      const s1 = clamp(S.cam.s * Math.exp(-e.deltaY * 0.0015), P.fitS * 0.3, P.fitS * 4);
      sp.apply(zoomTo(s1, e.clientX, e.clientY)); clearTimeout(P.wheelT); P.wheelT = setTimeout(endZoom, 220);
    }
    /** Swipe: the next or previous stop, a 240 ms move, and the story waits there (review). */
    function step(dir) {
      const s = st(); const info = stopsOf(s); const k = info.of[s.playback.position] ?? -1; const to = info.list[k + dir];
      if (!to) return false;
      goStop(k + dir, info, 240);
      return true;
    }
    function goStop(i, info, ms) {
      const s = st(); const to = info.list[i]; if (!to) return;
      if (!P.review) { const live = { position: s.playback.position, beat: s.playback.beat || 0, playing: s.playback.playing };
        P.review = { live, ahead: (inf, kk) => { const lk = inf.of[live.position] ?? -1; const ck = kk ?? (inf.of[st().playback.position] ?? -1); return lk - ck; } }; }
      if (s.playback.playing) { try { store.dispatch({ op: 'pause' }, 'human'); } catch (e) { /* refused */ } }
      P.whole = false; hideChips(); S.flyMs = ms || 0;
      try { sp.seekStop(to.first); } finally { S.flyMs = 0; }
      env.render();
    }

    // band: a swipe sideways changes the line, a swipe up opens Places
    function onBandDown(e) { if (e.target.closest && e.target.closest('button')) return; P.band = { x: e.clientX, y: e.clientY, id: e.pointerId }; try { band.setPointerCapture(e.pointerId); } catch (err) { /* no */ } }
    function onBandUp(e) {
      const b = P.band; P.band = null; if (!b || b.id !== e.pointerId || e.type === 'pointercancel') return;
      const dx = e.clientX - b.x, dy = e.clientY - b.y;
      if (dy < -50 && Math.abs(dy) > Math.abs(dx)) { openPlaces(); return; }
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { const btn = band.querySelector(`[data-pb="${dx < 0 ? 'next' : 'prev'}"]`); if (btn) btn.click(); }
    }
    // sheets: a swipe down on the header closes them
    function onGrabDown(e) { const h = e.target.closest && e.target.closest('[data-ph-grab]'); if (!h) return; P.grab = { y: e.clientY, id: e.pointerId }; try { h.setPointerCapture(e.pointerId); } catch (err) { /* no */ } }
    function onGrabUp(e) { const g = P.grab; P.grab = null; if (!g || g.id !== e.pointerId) return; if (e.clientY - g.y > 50) closeSheet(); }

    // ------------------------------------------------------------------ sheets
    function openCompose(about) {
      const s = st(); const cur = s.conversation.passages[s.playback.position];
      // his question is anchored where he is, so it belongs to this stop and this place (phone design 5.2)
      P.anchor = cur && cur.role !== 'you' ? { passage: cur.id, beat: s.playback.beat || 0 } : null;
      P.about = about; P.sheet = 'compose'; hideChips(); P.sigs.about = null;
      compose.hidden = false; places.hidden = true;
      env.render();
      textarea.focus({ preventScroll: true });
    }
    function openPlaces() { P.sheet = 'places'; P.sigs.places = null; places.hidden = false; compose.hidden = true; env.render(); const b = places.querySelector('[data-ph="close"]'); if (b) b.focus({ preventScroll: true }); }
    function closeSheet(quietly) {
      const was = P.sheet; if (!was) return;
      P.sheet = null; compose.hidden = true; places.hidden = true; P.about = was === 'compose' ? P.about : P.about;
      if (was === 'compose') { P.about = null; if (document.activeElement === textarea) textarea.blur(); }
      if (quietly) return;
      if (was === 'compose') env.release(); else env.render();
    }

    // ------------------------------------------------------------------ clicks
    function onClick(e) {
      const t = e.target.closest && e.target.closest('[data-ph]'); if (!t || !ph.contains(t)) return;
      const [k, ...rest] = t.dataset.ph.split(':'); const arg = rest.join(':');
      const s = st();
      if (k === 'ask') return openCompose(null);
      if (k === 'answer') return openCompose(null);
      if (k === 'ask-about') return openCompose({ kind: 'sel' });
      if (k === 'ask-decision') return openCompose({ kind: 'decision', id: arg });
      if (k === 'about-clear') { P.about = null; P.sigs.about = null; env.render(); textarea.focus({ preventScroll: true }); return; }
      if (k === 'recheck') {
        const marks = own(s.marks || {}, arg); const cid = Array.isArray(marks) ? marks[0] : null;
        env.recheck(arg, cid, t); return;
      }
      if (k === 'clear') { hideChips(); try { store.dispatch({ op: 'select', ids: [] }, 'human'); } catch (err) { /* refused */ } return; }
      if (k === 'places') return openPlaces();
      if (k === 'close') return closeSheet();
      if (k === 'pick') return select(arg);
      if (k === 'see') { closeSheet(true); sp.showPlace(arg); env.render(); return; }
      if (k === 'stop') { const info = stopsOf(s); goStop(Number(arg), info, 0); return; }
      if (k === 'row') { const info = stopsOf(s); closeSheet(true); goStop(Number(arg), info, 0); return; }
      if (k === 'fold') { if (P.codeOpen) P.codeOpen[arg === 'above' ? 'above' : 'below'] = true; P.sigs.code = null; env.render(); return; }
      if (k === 'whole') { closeSheet(true); stopFollow(); P.whole = true; sp.personMove(sp.wholeFrame(), !env.quiet()); env.render(); return; }
      if (k === 'fit') { P.whole = false; sp.follow(true); env.render(); return; }
      if (k === 'follow') { P.whole = false; sp.follow(true); env.render(); return; }
      if (k === 'live') {
        const r = P.review; P.review = null; if (!r) return;
        try { store.dispatch({ op: 'seek', position: r.live.position, beat: r.live.beat }, 'human'); store.dispatch({ op: 'follow' }, 'human'); if (r.live.playing) store.dispatch({ op: 'play' }, 'human'); } catch (err) { /* gone */ }
        sp.follow(true); env.render(); return;
      }
      if (k === 'ws') { const w = env.workspaces().find((x) => x.label === arg); closeSheet(true); if (w) w.reveal(); return; }
    }
    /** A tap that is not on a control is handled by the phone's pointing, never by the shell's own part click. */
    function onStageClick(e) {
      if (!S.phone || (e.target.closest && e.target.closest(INTERACTIVE))) return;
      e.stopPropagation(); e.preventDefault();
    }
    function onKey(e) { if (e.key === 'Escape' && P.sheet) { e.preventDefault(); e.stopPropagation(); closeSheet(); } }
    function onSubmitted() {
      setTimeout(() => { if (P.sheet !== 'compose' || textarea.value.trim()) return;
        if (st().selection.length) { try { store.dispatch({ op: 'select', ids: [] }, 'human'); } catch (e) { /* refused */ } }
        closeSheet(); }, 0);
    }
    function onAfterClick(e) {
      const t = e.target.closest && e.target.closest('[data-interrupt], [data-answer], [data-quick]'); if (!t || !ph.contains(t)) return;
      // after Interrupt and ask or an answer was sent the sheet closes; Why and Show me keep the phone on the stage
      setTimeout(() => { if (t.hasAttribute('data-quick')) { if (document.activeElement === textarea) textarea.blur(); env.render(); return; }
        if (P.sheet === 'compose' && (!textarea.value.trim() || (t.dataset.answer && !openQuestion(st())))) closeSheet(); }, 0);
    }

    // ------------------------------------------------------------------ the keyboard: the visual viewport
    function onViewport() {
      const vv = global.visualViewport;
      const h = vv ? vv.height : global.innerHeight; const t = vv ? vv.offsetTop : 0;
      ph.style.setProperty('--ph-h', Math.round(h) + 'px'); ph.style.setProperty('--ph-top', Math.round(t) + 'px');
    }
    let lateFit = 0;
    function onViewportLate() {
      // a stage that changed size (the keyboard, the banner, the composer) fits its place again while following
      const W = sp.vw(), H = sp.vh(); const key = `${W}x${H}|${S.cur}|${P.sheet}|${qcard.hidden}|${runEl.hidden}|${runcap.hidden}`;
      if (key === P.sigs.size) return; P.sigs.size = key;
      cancelAnimationFrame(lateFit);
      lateFit = requestAnimationFrame(() => { if (!S.phone) return; if (S.flying || P.g) { P.sigs.size = null; setTimeout(onViewportLate, 120); return; } if (!P.userZoom && !P.whole) { const f = fitNow(); if (f) { sp.apply(f); sp.settle(); } } else sp.settle(); });
    }
    function resized() { onViewport(); P.sigs.size = null; onViewportLate(); }

    map.addEventListener('pointerdown', onDown); map.addEventListener('pointermove', onMove);
    map.addEventListener('pointerup', onUp); map.addEventListener('pointercancel', onUp);
    map.addEventListener('click', onStageClick, true);
    band.addEventListener('pointerdown', onBandDown); band.addEventListener('pointerup', onBandUp); band.addEventListener('pointercancel', onBandUp);
    ph.addEventListener('pointerdown', onGrabDown); ph.addEventListener('pointerup', onGrabUp);
    ph.addEventListener('click', onClick); ph.addEventListener('click', onAfterClick); ph.addEventListener('keydown', onKey);
    form.addEventListener('submit', onSubmitted);
    if (global.visualViewport) { global.visualViewport.addEventListener('resize', resized); global.visualViewport.addEventListener('scroll', onViewport); }

    return {
      enter, leave, safe, render, frame, settled, resized, atFit,
      wheel: onWheel,
      placeFrom(id) { if (id && id !== S.cur) P.from = id; P.userZoom = false; },
      wholeOff() { P.whole = false; P.userZoom = false; },
      composing: () => P.sheet === 'compose',
      holding: () => P.sheet === 'compose',
      askExtra: () => ({ ...(P.anchor && st().conversation.passages.some((x) => x.id === P.anchor.passage) ? { anchor: { ...P.anchor } } : {}),
        ...(P.about && P.about.kind === 'decision' && own(st().decisions, P.about.id) ? { decision: P.about.id } : {}) }),
      state: () => ({ whole: P.whole, sheet: P.sheet, zoom: freshFit() ? S.cam.s / P.fitS : 1, fit: P.fitS, current: S.cur, review: !!P.review, about: P.about ? { ...P.about } : null }),
      gliding: () => !!glide,
      nudge: () => driftCheck(),
      destroy() {
        clearTimeout(P.longT); clearTimeout(P.wheelT); cancelAnimationFrame(lateFit); cancelAnimationFrame(driftT); if (glide) glide.cancel = true; clearInterval(P.tick);
        form.removeEventListener('submit', onSubmitted);
        if (global.visualViewport) { global.visualViewport.removeEventListener('resize', resized); global.visualViewport.removeEventListener('scroll', onViewport); }
      }
    };
  }
  C.phone = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
