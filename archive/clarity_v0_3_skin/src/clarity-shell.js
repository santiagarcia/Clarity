/* Clarity shell v0.3.0
 * Lays out one workspace over ONE store: scene panels, karaoke lyrics with beats, the NOW lane, the timeline,
 * strips above a stable composer. Every human control dispatches the same commands an agent would.
 * Scene motion goes through the engine's queue: one motion at a time, Quiet, Hold, and no camera move
 * while the person is working in the scene.
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const E = C.engine; const esc = C.util.esc; const own = C.util.own; const skin = C.skin;
  const OPEN = ['pending', 'adjusting'];
  let uidCounter = 0;
  const typing = (el) => el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['range', 'button', 'checkbox', 'radio'].includes(el.type)) || el.isContentEditable);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const cssKey = (k) => (global.CSS && global.CSS.escape ? global.CSS.escape(k) : String(k).replace(/["\\]/g, '\\$&'));
  const UNTRUSTED = ['agent', 'adapter'];
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  /**
   * A page hub joins several workspaces: one page-level live region with a queue (so two announcements in one
   * tick are both read), and a shared list of open decisions, questions and runs for strips and tab labels.
   */
  function createHub() {
    const live = document.createElement('div');
    live.className = 'clarity-live'; live.setAttribute('aria-live', 'polite'); live.setAttribute('data-page-announce', '');
    document.body.appendChild(live);
    const spaces = []; const subs = new Set(); const queue = []; let speaking = false;
    let pending = null;
    const notify = () => { if (pending) return; pending = Promise.resolve().then(() => { pending = null; subs.forEach((fn) => fn()); }); };
    function next() {
      if (!queue.length) { speaking = false; return; }
      speaking = true; const text = queue.shift();
      live.textContent = ''; setTimeout(() => { live.textContent = text; setTimeout(next, 700); }, 30);
    }
    return {
      el: live,
      register(ws) { spaces.push(ws); ws.store.subscribe(notify); notify(); },
      list: () => spaces.slice(),
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      /** Queue, never replace: review N10. */
      announce(text) { if (!text) return; queue.push(text); if (!speaking) next(); },
      status() {
        return spaces.map((ws) => {
          const s = ws.store.peek();
          const open = s.decisionOrder.map((id) => s.decisions[id]).filter((d) => OPEN.includes(d.status));
          const runs = s.execution.order.map((id) => s.execution.runs[id]).filter((r) => ['running', 'cancelling'].includes(r.status));
          const questions = s.questionOrder.map((id) => s.questions[id]).filter((q) => q.status === 'open');
          return { ws, open, runs, questions, waiting: s.waiting, live: ws.adapter.live === true, runsReal: ws.adapter.runs === 'real', runKind: skin.runKind(ws.adapter) };
        });
      }
    };
  }

  /**
   * Mount a workspace. options: { store, adapter, title, subtitle, kicker, label, hub, reveal, rearmMs, timeScale, approvals,
   *   activity(state) -> [{label, mark:'observed'|'declared', status:'done'|'now'|'next'}], now() }
   */
  function mountWorkspace(target, options) {
    const root = typeof target === 'string' ? document.querySelector(target) : target;
    if (!root) throw Error('Mount target not found');
    const { store, adapter, hub } = options;
    const uid = 'cl' + (++uidCounter);
    const rearmMs = options.rearmMs ?? 1000;
    const timeScale = options.timeScale || 1;
    const isLive = adapter.live === true;
    // review M3: the agent side and the execution side are labelled separately. Runs, decisions and estimates are MOCK
    // unless the adapter says its runs are real; a live agent with synthetic runs keeps every run labelled MOCK.
    const runsReal = adapter.runs === 'real';
    const runKind = skin.runKind(adapter); // review G4: real, reported (live bridge) or mock
    // review L3: in MOCK mode the words never say Claude did something; they name the MOCK agent.
    const who = isLive ? 'Claude' : 'the MOCK agent'; const Who = isLive ? 'Claude' : 'The MOCK agent';
    const whoOf = (live) => (live ? 'Claude' : 'The MOCK agent');
    const label = options.label || options.title || 'Workspace';
    const nowMs = options.now || (() => (global.performance ? global.performance.now() : Date.now()));
    const wall = options.wall || (() => Date.now());

    root.classList.add('clarity-root');
    root.innerHTML = `
      <header class="cl-mast">
        <div class="cl-headl"><div class="cl-kicker">${esc(options.kicker || 'Workspace')}</div><h2 class="cl-title">${esc(options.title)}</h2><p class="cl-subtitle">${esc(options.subtitle || '')}</p></div>
        <div class="cl-headr"><p class="cl-adapter" role="note" data-adapter></p>
          <div class="cl-modes" role="group" aria-label="View modes, local">
            <button type="button" data-mode="quiet" data-key="mode-quiet" aria-pressed="false" title="${esc(skin.words.local)}"><span aria-hidden="true">${skin.glyph.local}</span> Quiet</button>
            <button type="button" data-mode="hold" data-key="mode-hold" aria-pressed="false" title="${esc(skin.words.local)}"><span aria-hidden="true">${skin.glyph.local}</span> Hold</button>
          </div></div>
      </header>
      <div class="cl-main">
        <section class="cl-left" aria-label="Sources"></section>
        <section class="cl-stage" aria-label="Scene"><div class="cl-stagepill" data-stagepill></div>
      <div class="cl-now" role="status" aria-live="off" aria-label="What ${who} is doing now"></div></section>
        <section class="cl-convo is-following" aria-label="Explanation">
          <h3 class="cl-blockhead">What is happening</h3>
          <div class="cl-shelf" aria-label="Assumptions"></div>
          <div class="cl-lyrics" tabindex="0" role="region" aria-label="Explanation passages. Scrolls on its own."><ol class="cl-plist"></ol><ul class="cl-plan" aria-label="Planned and recorded steps"></ul></div>
          <div class="cl-followbar"></div>
      <div class="cl-timeline" role="group" aria-label="Explanation timeline, local">
        <button type="button" data-pb="toggle" data-key="pb-toggle" class="cl-primary">Play</button>
        <button type="button" data-pb="prev" data-key="pb-prev" aria-label="Previous beat">&#9664;&#9664;</button>
        <button type="button" data-pb="next" data-key="pb-next" aria-label="Next beat">&#9654;&#9654;</button>
        <button type="button" data-goback data-key="goback" title="${esc(skin.words.local)}">Go back</button>
        <button type="button" data-slower data-key="slower" title="${esc(skin.words.local)}">Slower</button>
        <span class="cl-tlabel">${isLive ? 'Recorded explanation' : 'Illustrative session, MOCK'}</span>
        <label class="cl-sr" for="${uid}-scrub">Explanation position</label>
        <input id="${uid}-scrub" class="cl-scrubber" type="range" min="0" max="0" value="0" data-scrub data-key="scrub">
        <span class="cl-pos" aria-live="off"></span>
        <button type="button" data-live data-key="live-now">Live</button>
      </div>
          <div class="cl-sceneacts" role="group" aria-label="Explore the scene, local"></div>
          <aside class="cl-detail" aria-label="Passage detail"></aside>
        </section>
        <section class="cl-aside" aria-label="Proposals"></section>
      </div>
      <form class="cl-composer" autocomplete="off">
        <div class="cl-notices"></div>
        <div class="cl-quick" role="group" aria-label="Quick actions for what you selected"></div>
        <div class="cl-compose-row">
          <label class="cl-sr" for="${uid}-msg">Message</label>
          <textarea id="${uid}-msg" rows="1" placeholder="Ask about the selection. Enter sends, Shift and Enter adds a line."></textarea>
          <button type="submit" class="cl-primary" title="${esc(isLive ? skin.words.sent : 'sent to the MOCK agent')}">Send <span aria-hidden="true">${skin.glyph.sent}</span></button>
          <button type="button" data-interrupt data-key="interrupt" aria-label="Interrupt ${who}. ${Who} sees this when its current step ends. To stop it now, press Esc in the terminal.">Interrupt ${who}</button>
        </div>
        <div class="cl-meta">
          <div class="cl-attach" aria-label="Attached references"></div>
          <details class="cl-outbox"><summary>Exactly what was sent</summary><pre aria-label="Last message sent to the adapter"></pre></details>
          <details class="cl-keyhelp"><summary>Keys</summary><p>With focus in this workspace. <kbd>/</kbd> message, <kbd>j</kbd> <kbd>k</kbd> beat, <kbd>[</kbd> <kbd>]</kbd> read back or forward, <kbd>l</kbd> live, <kbd>p</kbd> play or pause, <kbd>q</kbd> quiet, <kbd>h</kbd> hold, <kbd>Esc</kbd> clear selection. On the map <kbd>+</kbd> and <kbd>&#8722;</kbd> zoom, <kbd>0</kbd> shows the whole map, <kbd>f</kbd> follows the narration again.</p>
            <label class="cl-keytoggle"><input type="checkbox" data-keys-on checked> Single key shortcuts</label></details>
        </div>
      </form>
      <div class="cl-sr" aria-live="polite" data-announce></div>`;

    const $ = (s) => root.querySelector(s);
    const lyrics = $('.cl-lyrics'), plist = $('.cl-plist'), plan = $('.cl-plan'), detail = $('.cl-detail'), convo = $('.cl-convo');
    const slots = { left: $('.cl-left'), stage: $('.cl-stage'), aside: $('.cl-aside') };
    const stage = slots.stage, stagepill = $('[data-stagepill]'), shelf = $('.cl-shelf'), sceneacts = $('.cl-sceneacts'), nowlane = $('.cl-now');
    const followbar = $('.cl-followbar'), pos = $('.cl-pos'), toggle = $('[data-pb="toggle"]'), scrub = $('[data-scrub]');
    const form = $('.cl-composer'), textarea = form.querySelector('textarea'), attach = $('.cl-attach'), outPre = $('.cl-outbox pre');
    const notices = $('.cl-notices'), quick = $('.cl-quick'), adapterEl = $('[data-adapter]');
    const announcer = $('[data-announce]');
    const cards = new Map(); const pitems = new Map();
    const arm = new Map(); const armTimers = new Map();
    let mounted = false; let timer = null; let pointerInStage = false; let drag = null;
    let seen = null; let pressed = null;
    let errorState = null; const errorEl = document.createElement('p');
    errorEl.className = 'cl-error'; errorEl.setAttribute('role', 'alert'); errorEl.setAttribute('data-err', '');
    // Local (view) state: never sent, never in the store.
    const local = { layout: 'wide', showAhead: false, showCurrent: new Set(), slowerAt: null, offer: null, goBackFrom: null, anchor: null, resume: null,
      correcting: null, keysOn: true, chipsOpen: false, attention: null, announced: new Set(), sweep: null, beatStarted: 0 };
    let space = null; // the spatial map (clarity-space.js), created after the queue
    let shown = null; // { key, cues, last } : the scene state actually on screen
    let lastBeatKey = ''; let userMoved = false; let lastPlaybackKey = '';
    const sceneLog = [];

    const visible = () => !!root.offsetParent || getComputedStyle(root).position === 'fixed';
    const quiet = () => store.peek().prefs.quiet || E.reducedMotion();
    const held = () => store.peek().prefs.hold;
    // v0.3 skin (design engine item 1): attention is recent intent, not a pointer resting over a full screen map.
    // A wheel, drag or press in the space within 2 s, the pointer on a selectable part, or keyboard focus inside.
    // final review F5: the pointer on a decision card (its buttons included) holds the story at once, with no dwell.
    // The pointer resting on a map part holds it after 600 ms. Map tools and HUD buttons never hold it.
    const intent = { at: -Infinity, hoverRef: false, timer: null, card: false, partAt: null, dwell: null };
    const PART_DWELL = 600;
    const spaceEl = () => (space && space.el) || stage;
    // phone design view, variant R: where decisions are answered. 'here' renders the decision buttons; 'elsewhere' renders
    // the decision read only and the press handler refuses every decision, acknowledgement and still holds press.
    // The phone view is 'elsewhere' unless the page says otherwise; every other view is 'here'.
    /** review V3: on a computer (a fine pointer) the narrow view is a narrow window, so the read only card says to widen it. */
    const approvalsHint = () => (global.matchMedia && global.matchMedia('(pointer: fine)').matches ? 'widen' : 'computer');
    const approvals = () => (options.approvals === 'here' || options.approvals === 'elsewhere' ? options.approvals : space && space.isPhone && space.isPhone() ? 'elsewhere' : 'here');
    const pointerHolds = () => pointerInStage && (intent.card || (intent.partAt !== null && nowMs() - intent.partAt >= PART_DWELL));
    const attending = () => (nowMs() - intent.at < 2000) || !!(space && space.holding && space.holding()) || pointerHolds() || spaceEl().contains(document.activeElement) || stage.contains(document.activeElement) || !!drag || !!(space && space.dragging());
    function noteIntent() { intent.at = nowMs(); clearTimeout(intent.timer); intent.timer = setTimeout(() => queue.kick(), 2050); }

    // ------------------------------------------------------- dispatch, errors, speech
    const dispatch = (cmd, originEl, source = 'human') => {
      try { const r = store.dispatch(cmd, source); clearError(); return r; } catch (e) { showError(e.message, originEl); return null; }
    };
    function announce(text) {
      if (!text) return;
      if (hub) { hub.announce(text); return; }
      announcer.textContent = ''; setTimeout(() => { announcer.textContent = text; }, 30);
    }
    function showError(text, originEl) {
      const card = originEl && originEl.closest && originEl.closest('[data-obj]');
      const keyed = originEl && originEl.closest && originEl.closest('[data-key]');
      errorState = { text, card: card ? card.dataset.obj : null, key: keyed ? keyed.getAttribute('data-key') : null, inDetail: !!(originEl && detail.contains(originEl)) };
      errorEl.innerHTML = `${esc(text)} <button type="button" data-dismiss-error data-key="dismiss-error">Dismiss</button>`;
      placeError(); announce(text);
    }
    function clearError() { if (!errorState) return; errorState = null; errorEl.remove(); }
    function placeError() {
      errorEl.remove(); if (!errorState) return;
      let scope = form; let anchor = null;
      if (errorState.card && cards.get(errorState.card)) scope = cards.get(errorState.card).el;
      else if (errorState.inDetail) scope = detail;
      if (errorState.key) anchor = scope.querySelector(`[data-key="${cssKey(errorState.key)}"]`);
      const block = anchor ? anchor.closest('.cl-choices, .cl-param, .cl-scrub, .cl-actions, .cl-rewords, .cl-versions, .cl-cardhead, .cl-editrow') || anchor : null;
      if (block && scope !== form) block.insertAdjacentElement('afterend', errorEl);
      else if (scope !== form) scope.appendChild(errorEl);
      else notices.insertAdjacentElement('afterend', errorEl);
    }

    // ------------------------------------------------------- decision arming (review N1, N6; design R5)
    /** Run full and Run smaller trial wait about a second after a proposal the agent or adapter caused appears,
     *  keyed by the proposal itself (id and hash), not by the card. A card first seen after mount counts as new. */
    function armedFor(cardId, d) {
      if (!d) return true;
      const key = d.id + '|' + d.configHash;
      let a = arm.get(key);
      if (!a) { a = { at: mounted && UNTRUSTED.includes(d.cause && d.cause.source) ? nowMs() : -Infinity }; arm.set(key, a); }
      if (a.at === -Infinity) return true;
      // review N6: the delay starts when the card can be seen. A proposal that changed while its tab was hidden
      // starts waiting at the first render where the workspace is visible.
      if (!visible()) { a.hidden = true; return false; }
      if (a.hidden) { a.hidden = false; a.at = nowMs(); }
      const left = a.at + rearmMs - nowMs();
      if (left <= 0) { a.at = -Infinity; return true; }
      if (!armTimers.has(cardId)) armTimers.set(cardId, setTimeout(() => { armTimers.delete(cardId); render(); }, left + 5));
      return false;
    }

    // ------------------------------------------------------- motion re-arm (review K1, skin review)
    /** Every button of a decision card (Run full, Run smaller trial, Adjust, Cancel, acknowledge, the revisit) waits
     *  the re-arm time after the card changes position on screen, for any reason: a camera flight, a scroll, a layout
     *  change above it. A change inside the card is covered by the proposal re-arm. The first measurement of a card is
     *  its baseline, not a move. */
    const place0 = new Map(); const inFlight = new Set(); let moveTimer = null; let checking = false; let moveRaf = 0;
    const stillFor = (cardId) => { const m = place0.get(cardId); return !m || nowMs() - m.at >= rearmMs; };
    function checkMoves() {
      if (checking || !mounted || !visible()) return;
      const t = nowMs(); let woke = false; let until = 0; const fl = flying();
      for (const el of root.querySelectorAll('.cl-type-decision[data-obj]')) {
        // review K15 (optional) is not taken: measuring the choices row re-armed the buttons after his own slider change
        // (design R5), and a zoom centred on the row did not move it. The card's position is measured.
        const id = el.dataset.obj; const r = el.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        const m = place0.get(id);
        if (!m) { place0.set(id, { x: r.left, y: r.top, at: -Infinity }); continue; }
        if (Math.abs(r.left - m.x) > 1 || Math.abs(r.top - m.y) > 1) { if (t - m.at >= rearmMs) woke = true; m.x = r.left; m.y = r.top; m.at = t; if (fl) inFlight.add(id); }
        // a card the camera carried counts as moving until the flight lands, so the wait runs from the arrival
        // (the last eased frames move it by less than a pixel)
        if (inFlight.has(id)) { m.at = t; if (!fl) inFlight.delete(id); }
        if (t - m.at < rearmMs) until = Math.max(until, m.at + rearmMs);
      }
      if (until) { clearTimeout(moveTimer); moveTimer = setTimeout(() => { moveTimer = null; render(); }, until - t + 5); }
      if (woke) { checking = true; try { render(); } finally { checking = false; } }
    }
    const onAnyScroll = () => { if (moveRaf) return; moveRaf = requestAnimationFrame(() => { moveRaf = 0; checkMoves(); }); };
    const flying = () => !!(space && space.state().flying);

    // ------------------------------------------------------- scene state
    const posOf = (s) => ({ p: s.playback.position, b: s.playback.beat || 0 });
    function targetScene(s) { const { p, b } = posOf(s); const f = E.fold(s, p, b); return { key: p + '.' + b, cues: f.cues, last: f.last, json: JSON.stringify(f.cues) }; }
    /** The passage the playback is on describes an earlier version of this object: show that version, hatched. */
    function oldVersionOf(s, id) {
      if (local.showCurrent.has(id)) return null;
      const p = s.conversation.passages[s.playback.position]; if (!p) return null;
      const a = (p.about || []).find((x) => x.id === id); const o = own(s.objects, id);
      if (!a || !o || a.version >= o.version) return null;
      const props = own(own(s.archive, id) || {}, String(a.version));
      return props ? { ...o, props, version: a.version, old: true } : null;
    }

    function ctxFor(s, obj0, overlays) {
      const obj = oldVersionOf(s, obj0.id) || obj0;
      const sp = C.getSpec(obj.type);
      const selection = s.selection.filter((r) => r.split('#')[0] === obj.id);
      const runs = s.execution.order.map((r) => s.execution.runs[r]).filter((r) => r.target === obj.id);
      let decision = null;
      if (obj.type === 'decision') { const ids = s.decisionOrder.filter((id) => s.decisions[id].target === obj.props.target); decision = ids.length ? s.decisions[ids[ids.length - 1]] : null; }
      const isArmed = obj.type === 'decision' ? armedFor(obj.id, decision && OPEN.includes(decision.status) ? decision : null) : true;
      const baseCue = shown ? own(shown.cues, obj.id) || null : null;
      const ov = overlays && own(overlays, obj.id);
      const cue = ov ? { ...(baseCue || {}), ...ov } : baseCue;
      const ctx = { obj, uid: `${uid}-${obj.id.replace(/[^\w-]/g, '_')}`, selection, cue, view: own(s.view, obj.id) || null,
        runs, decision, state: s, spec: sp, armed: isArmed, still: obj.type === 'decision' ? stillFor(obj.id) : true, live: isLive, runsReal, runKind, layout: local.layout, marks: s.marks, approvals: approvals(), approvalsHint: approvals() === 'elsewhere' ? approvalsHint() : null };
      const gatedBy = (id) => s.decisionOrder.filter((x) => s.decisions[x].target === id).map((x) => [x, s.decisions[x].status, s.decisions[x].configHash, !!s.decisions[x].acknowledged]);
      const sig = JSON.stringify([obj.rev, obj.version, !!obj.old, selection, cue, ctx.view, runs.map((r) => [r.id, r.status, r.frames.length]), decision, isArmed, ctx.still, local.layout, ctx.approvals, ctx.approvalsHint,
        sp.decision ? gatedBy(obj.id) : null, decision ? gatedBy(obj.props.target) : null, decision ? own(s.marks, decision.id) || null : null, s.connection.state,
        obj.type === 'decision' && own(s.objects, obj.props.target) ? s.objects[obj.props.target].rev : null, sp.watch ? sp.watch(ctx) : null,
        obj.type === 'history' && obj.props.preview ? own(s.view, obj.props.preview.target) || null : null]);
      return { ctx, sig };
    }

    function overlaysOf(s) {
      const out = {};
      for (const id of s.order) {
        const o = s.objects[id]; const sp = C.getSpec(o.type); if (!sp.overlay) continue;
        const ctx = { obj: o, cue: shown ? own(shown.cues, id) || null : null, view: own(s.view, id) || null, state: s };
        const ov = sp.overlay(ctx); if (ov) for (const [k, v] of Object.entries(ov)) out[k] = { ...(out[k] || {}), ...v };
      }
      return out;
    }

    /** Render panels. animate: the scene's keyed elements animate (inside a queue job); otherwise they snap. */
    function renderPanels(s, animate, tag, ms) {
      const anims = [];
      for (const [id, c] of cards) if (!own(s.objects, id)) { c.el.remove(); cards.delete(id); }
      const overlays = overlaysOf(s);
      const counters = { left: 0, stage: 1, aside: 0 };
      for (const id of s.order) {
        const o = s.objects[id]; const { ctx, sig } = ctxFor(s, o, overlays);
        const slot = own(slots, o.props.slot) ? o.props.slot : 'stage';
        let c = cards.get(id);
        if (!c) {
          const el = document.createElement('article');
          el.className = 'cl-card'; el.dataset.obj = id;
          el.innerHTML = `<header class="cl-cardhead"><span class="cl-cardtitle" data-ref="${esc(id)}" data-key="${esc(id)}" tabindex="0" role="button" aria-pressed="false"></span><span class="cl-cardextra"></span></header><div class="cl-body"></div>`;
          c = { el, sig: null, slot: null }; cards.set(id, c);
        }
        const parent = slots[slot]; const index = counters[slot]++;
        if (parent.children[index] !== c.el) parent.insertBefore(c.el, parent.children[index] || null);
        if (c.sig === sig && !animate) continue;
        if (c.sig === sig) continue;
        c.sig = sig;
        const title = o.props.title || ctx.spec.title;
        c.el.className = `cl-card cl-type-${o.type} cl-slot-${slot} ${o.props.head ? 'cl-head-' + esc(o.props.head) : ''} ${s.focus === id ? 'is-focused' : ''} ${s.selection.includes(id) ? 'is-selected' : ''} ${ctx.obj.old ? 'is-old' : ''}`;
        const t = c.el.querySelector('.cl-cardtitle');
        t.textContent = title; t.setAttribute('aria-pressed', String(s.selection.includes(id)));
        t.setAttribute('aria-label', `${title}. Select to attach to your next message.`);
        c.el.querySelector('.cl-cardextra').innerHTML = ctx.obj.old ? `<span class="cl-oldtag">version ${Number(ctx.obj.version)}, as this passage described it</span> <button type="button" data-show-current="${esc(id)}" data-key="cur-${esc(id)}">Show current</button>` : '';
        const body = c.el.querySelector('.cl-body');
        try {
          const tpl = document.createElement('div'); tpl.innerHTML = ctx.spec.render(ctx);
          E.morph(body, tpl, (oldL, newL) => {
            if (!oldL) { if (animate) anims.push(...E.reconcile(newL, newL.cloneNode(false), { animate: false })); return; }
            anims.push(...E.reconcile(oldL, newL, { animate: animate && !quiet(), tag, ms }));
          });
        } catch (e) { body.innerHTML = `<p class="cl-error">Render error: ${esc(e.message)}</p>`; }
      }
      return anims;
    }

    /** Push a scene job when the folded scene differs from what is shown. */
    function syncScene(s) {
      const t = targetScene(s);
      if (shown && t.json === shown.json) return;
      if (shown && pendingKey === t.json) return;
      pendingKey = t.json;
      const { p, b } = posOf(s); const ps = s.conversation.passages; const beat = ps[p] ? E.beatsOf(ps[p])[b] : null;
      // the previous playback position (render updates it after this call) decides whether this is the next beat
      const sequential = shown && lastPlaybackKey && isNextBeat(lastPlaybackKey, t.key);
      const delay = sequential && beat && beat.do && !quiet() ? E.cueDelay(beat, E.readMs(beat.text) * timeScale / s.prefs.speed) : 0;
      const d = t.last; const camera = !!d && ['focus', 'unfold', 'compare', 'explain'].includes(d.verb);
      const ms = Math.max(350, Math.min(2000, (d ? E.verbMs(d) : 700) * timeScale));
      // design F1: when the person caused the move, the reveal comes first and the motion after it. On the map the
      // camera flight is the reveal (a queued job ahead of this one); on a page the scene panel scrolls into view first.
      const revealFirst = local.revealFirst === t.key; if (revealFirst) local.revealFirst = null;
      const flew = shown && space ? space.beforeScene(s, p, b, revealFirst) : false;
      let pageDelay = 0;
      if (revealFirst && !flew && !(space && space.isMap()) && shown) { pageDelay = revealScenePanel(targetCardOf(d)) && !quiet() ? 300 : 0; }
      const job = { level: 2, camera, slot: 'scene', label: d ? d.verb : 'scene', run(animate, tag) {
        // an older beat's job that runs while a newer one waits out its cue delay must not cancel the newer one
        shown = t; if (pendingKey === t.json) pendingKey = null;
        const anims = renderPanels(store.peek(), animate, tag, ms);
        // the place the motion is about: the target's card when it has one (below 900 px that is the card shown)
        const tc = targetCardOf(d); const sc = tc && tc.getBoundingClientRect().height ? tc : stage.querySelector('.cl-scene'); const sr = sc ? sc.getBoundingClientRect() : null;
        sceneLog.push({ at: performance.now(), key: t.key, verb: d ? d.verb : null, animations: anims.length, animate, view: sr ? [Math.round(sr.top), Math.round(sr.bottom), global.innerHeight] : null });
        lightBeat(store.peek(), true);
        if (local.revealWanted === t.key) { local.revealWanted = null; setTimeout(revealCue, 30); }
        return anims;
      } };
      if (!shown) { shown = t; pendingKey = null; return; }
      const wait = Math.max(delay, pageDelay);
      if (wait > 0) setTimeout(() => { if (pendingKey === t.json) queue.push(job); }, wait);
      else queue.push(job);
    }
    /** design F1: bring the scene panel into view before its motion. True when the page had to move. */
    const targetCardOf = (d) => { const t = d ? E.verbTarget(d) : null; const c = t && cards.get(t.id); return c ? c.el : null; };
    function revealScenePanel(card) {
      if (!visible() || attending()) return false;
      const sc = (card && card.getBoundingClientRect().height ? card.querySelector('.cl-scene') || card : null) || stage.querySelector('.cl-card .cl-scene') || stage.querySelector('.cl-card'); if (!sc) return false;
      const r = sc.getBoundingClientRect(); if (!r.height) return false;
      const b = band(r); if (r.top >= b.top && r.top + Math.min(r.height, b.bottom - b.top) <= b.bottom) return false;
      revealRect(r, false); return true;
    }
    let pendingKey = null;
    const isNextBeat = (a, b) => { const [p1, b1] = a.split('.').map(Number); const [p2, b2] = b.split('.').map(Number); return (p1 === p2 && b2 === b1 + 1) || (p2 === p1 + 1 && b2 === 0); };

    const queue = E.createQueue({ held: () => held() || !!(space && space.holding && space.holding()), attending, instant: quiet, changed: () => { renderStagePill(); if (space && space.queueChanged) space.queueChanged(); } });

    /** The cue word and the verb's target light together, in the same tone, at the moment the job runs. */
    function lightBeat(s, fresh) {
      root.querySelectorAll('.is-lit').forEach((el) => el.classList.remove('is-lit'));
      const p = s.conversation.passages[s.playback.position]; if (!p) return;
      const beat = E.beatsOf(p)[s.playback.beat || 0]; if (!beat) return;
      // The pair lights when the scene job for this beat runs, and stays lit through later re-renders of the same beat.
      const key = `${s.playback.position}.${s.playback.beat || 0}`;
      if (fresh) local.lit = { key, at: performance.now() };
      if (!local.lit || local.lit.key !== key || !shown || shown.key !== key) return;
      const li = pitems.get(p.id); const at = local.lit.at;
      const cueEl = li && li.li.querySelector(`[data-beat="${s.playback.beat || 0}"] .cl-cue`);
      const els = [];
      if (beat.do) {
        const t = E.verbTarget(beat.do);
        if (t) {
          const card = cards.get(t.id);
          if (card) {
            const found = t.part ? card.el.querySelectorAll(`[data-ref="${cssKey(t.id + '#' + t.part)}"], [data-part="${cssKey(t.part)}"], [data-mt="n-${cssKey(t.part)}"], [data-mt="line-${cssKey((t.part || '').replace(/^L/, ''))}"], [data-mt="${cssKey(t.part)}"]`) : [card.el];
            els.push(...found);
          }
        }
      }
      // The pair shares one tone: the target's own tone when it has one, so the word takes the colour of the thing it names.
      const own0 = els.map((e) => e.getAttribute('data-tone')).find((t) => skin.tones.includes(t));
      const tone = beat.do && beat.do.verb === 'annotate' && beat.do.kind === 'warning' ? 'coral' : own0 || 'amber';
      for (const el of [cueEl, ...els]) if (el) { el.classList.add('is-lit'); el.setAttribute('data-tone', tone); el.dataset.litAt = String(at); }
    }

    // ------------------------------------------------------- lyrics
    const fromOutside = (src) => src === 'agent' || src === 'adapter';
    const replyWord = isLive ? 'reply' : 'MOCK reply';
    function viewIndex(s) { const ps = s.conversation.passages; return s.reading.follow ? s.playback.position : ps.findIndex((p) => p.id === s.reading.passage); }
    function msgState(s, p) {
      if (p.role !== 'you' || !p.msg) return '';
      const m = s.outbox.find((x) => x.id === p.msg); if (!m) return '';
      if (m.seen) return 'Seen';
      const at = typeof m.at === 'number' ? m.at : null;
      if (at !== null && wall() - at > 60000) return `Not seen yet. ${Who} may not have received it`;
      return 'Sent';
    }
    function beatHtml(p, beats, i, cls, s) {
      const b = beats[i]; const cert = b.certainty ? ` c-${b.certainty}` : '';
      let text = esc(b.text);
      if (b.cue_word) { const k = b.text.indexOf(b.cue_word); if (k >= 0) text = esc(b.text.slice(0, k)) + `<span class="cl-cue">${esc(b.cue_word)}</span>` + esc(b.text.slice(k + b.cue_word.length)); }
      const chip = b.certainty === 'checked' ? ` <span class="cl-evchip" title="checked against observed events ${esc((b.evidence || []).join(', '))}">checked, ${esc((b.evidence || []).map((id) => evidenceWords(s, id)).join(', '))}</span>` : b.certainty === 'guess' ? ' <span class="cl-guess" aria-label="a guess">?</span>' : '';
      return `<span class="cl-beat ${cls}${cert}" data-beat="${i}">${text}${chip}${cls === 'is-active' ? '<span class="cl-sweep" aria-hidden="true"></span>' : ''}</span> `;
    }
    /** An observed event in plain words, "Read request_handler.py 14:02" (design F5), never a raw id. */
    function evidenceWords(s, id) {
      const a = s && s.activity.find((x) => x.id === id); if (!a) return 'an observed event';
      const what = a.kind === 'read' ? 'Read ' + (a.path || '').split('/').pop() : a.kind === 'edit' ? 'Edited ' + (a.path || '').split('/').pop() : a.kind === 'bash' ? 'Ran ' + (a.command || '').split(' ')[0] : a.kind === 'result' ? (a.tool || 'a result') : a.detail || a.kind;
      return what + (typeof a.at === 'number' ? ' ' + hhmm(a.at) : '');
    }
    function renderConversation(s) {
      const ps = s.conversation.passages; const cur = s.playback.position; const curBeat = s.playback.beat || 0;
      const readId = s.reading.follow ? (ps[cur] && ps[cur].id) : s.reading.passage;
      let aheadBudget = 2; // at most two ahead phrases are shown (design A3)
      const corrOf = (p) => p.corrected ? own(s.corrections, p.corrected) : null;
      ps.forEach((p, i) => {
        const v = p.versions[p.shown]; const beats = E.beatsOf(p);
        const mock = !isLive && (p.source !== 'human' || fromOutside(v.source));
        let beatsHtml = ''; let far = false;
        if (i < cur) beatsHtml = beats.map((_, k) => beatHtml(p, beats, k, 'is-done', s)).join('');
        else if (i === cur) beatsHtml = beats.map((_, k) => { const c = k < curBeat ? 'is-done' : k === curBeat ? 'is-active' : (aheadBudget-- > 0 ? 'is-ahead' : 'is-far'); return beatHtml(p, beats, k, c, s); }).join('');
        else { beatsHtml = beats.map((_, k) => beatHtml(p, beats, k, aheadBudget-- > 0 ? 'is-ahead' : 'is-far', s)).join(''); far = aheadBudget < 0 && !beatsHtml.includes('is-ahead'); }
        const marked = own(s.marks, p.id); const corr = corrOf(p); const verdict = own(s.verdicts, p.id);
        const replyTo = p.in_reply_to ? s.outbox.find((m) => m.id === p.in_reply_to) : null;
        const anchorIdx = replyTo && replyTo.anchor ? ps.findIndex((x) => x.id === replyTo.anchor.passage) : -1;
        const cls = ['cl-p', `is-${p.role}`, i === cur ? 'is-current' : i < cur ? 'is-past' : 'is-ahead', p.id === readId && !s.reading.follow ? 'is-reading' : '',
          far && !local.showAhead && p.id !== readId ? 'is-far' : '', marked ? 'is-marked' : '', corr ? 'is-corrected' : '', anchorIdx >= 0 ? 'is-branch' : ''].join(' ');
        const vtag = v.kind !== 'original' ? `<span class="cl-tag">${esc(v.kind === 'plain' ? 'reworded' : v.kind === 'expand' ? 'expanded' : v.kind === 'own' ? 'in your words' : 'reworded')}${fromOutside(v.source) && !isLive ? ', MOCK' : ''}</span>` : '';
        const tags = `${mock ? `<span class="cl-tag cl-tag-mock">${p.source === 'script' ? 'MOCK, prepared' : 'MOCK'}</span>` : p.source === 'script' ? '<span class="cl-tag cl-tag-prep">PREPARED</span>' : ''}${p.role === 'you' ? '<span class="cl-tag">You</span>' : ''}${vtag}${p.role === 'you' ? `<span class="cl-msgstate" data-msgstate>${esc(msgState(s, p))}</span>` : ''}`;
        // design F2 and ruling 3: the answer links to where he asked, the anchor beat links to the answer.
        const answers = ps.filter((x) => { const m = x.in_reply_to && x.role !== 'you' ? s.outbox.find((o) => o.id === x.in_reply_to) : null; return m && m.anchor && m.anchor.passage === p.id; });
        const asked = p.role === 'you' && p.anchor ? ps.findIndex((x) => x.id === p.anchor.passage) : -1;
        const note = [anchorIdx >= 0 ? `<button type="button" class="cl-linkish cl-branchnote" data-passage="${esc(replyTo.anchor.passage)}" data-key="branch-${esc(p.id)}">answer to your question at passage ${anchorIdx + 1}, beat ${(replyTo.anchor.beat || 0) + 1}</button>` : '',
          answers.length ? `<button type="button" class="cl-linkish cl-anchornote" data-passage="${esc(answers[0].id)}" data-key="anchor-${esc(p.id)}">you interrupted here at beat ${(s.outbox.find((o) => o.id === answers[0].in_reply_to).anchor.beat || 0) + 1}, answer below</button>` : '',
          asked >= 0 ? `<span class="cl-branchnote">asked at passage ${asked + 1}, beat ${(p.anchor.beat || 0) + 1}</span>` : '',
          marked ? '<span class="cl-marknote">rests on what you corrected</span>' : '',
          verdict ? `<span class="cl-verdict">revisited, ${esc(verdict.verdict)}${verdict.why ? ', ' + esc(verdict.why) : ''}</span>` : '',
          corr ? `<span class="cl-corrnote">you corrected this, <a href="#" data-goto-correction="${esc(corr.id)}">see the correction</a></span>` : ''].join('');
        const sig = JSON.stringify([cls, beatsHtml, tags, note, p.title, answers.length]);
        let it = pitems.get(p.id);
        if (!it) { const li = document.createElement('li'); plist.appendChild(li); it = { li, sig: null }; pitems.set(p.id, it); }
        if (it.sig === sig) return; it.sig = sig;
        it.li.className = cls; it.li.dataset.passageId = p.id;
        const tpl = document.createElement('div');
        tpl.innerHTML = `<button class="cl-pbtn" data-passage="${esc(p.id)}" data-key="p-${esc(p.id)}" ${i === cur ? 'aria-current="step"' : ''}>${tags ? `<span class="cl-ptags">${tags}</span>` : ''}${corr ? '<s>' : ''}${beatsHtml}${corr ? '</s>' : ''}</button>${note ? `<div class="cl-pnotes">${note}</div>` : ''}`;
        E.morph(it.li, tpl);
      });
      // far ahead toggle
      const farCount = ps.filter((p, i) => i > cur && pitems.get(p.id) && pitems.get(p.id).li.classList.contains('is-far')).length;
      let more = plist.querySelector('.cl-moreahead');
      if (farCount && !local.showAhead) { if (!more) { more = document.createElement('li'); more.className = 'cl-moreahead'; plist.appendChild(more); } more.innerHTML = `<button type="button" data-show-ahead data-key="show-ahead">${plural(farCount, 'more passage', 'more passages')} ahead, show</button>`; plist.appendChild(more); }
      else if (more) more.remove();
      renderPlan(s);
      pos.textContent = ps.length ? `passage ${cur + 1} of ${ps.length}, beat ${curBeat + 1} of ${ps[cur] ? E.beatsOf(ps[cur]).length : 1}` : 'No passages yet';
      toggle.textContent = s.playback.playing ? 'Pause' : 'Play'; toggle.setAttribute('aria-pressed', String(s.playback.playing));
      toggle.setAttribute('title', skin.words.local);
      root.querySelector('[data-pb="prev"]').disabled = cur <= 0 && curBeat <= 0;
      root.querySelector('[data-pb="next"]').disabled = cur >= ps.length - 1 && (!ps[cur] || curBeat >= E.beatsOf(ps[cur]).length - 1);
      scrub.max = String(Math.max(0, ps.length - 1)); if (document.activeElement !== scrub) scrub.value = String(Math.max(0, cur));
      const atLive = cur === ps.length - 1 && s.reading.follow;
      const live = root.querySelector('[data-live]'); live.textContent = atLive ? 'Live' : `Return to live${ps.length - 1 - cur > 0 ? ', ' + (ps.length - 1 - cur) + ' ahead' : ''}`; live.setAttribute('aria-pressed', String(atLive));
      convo.classList.toggle('is-following', s.reading.follow);
      const readIdx = ps.findIndex((p) => p.id === readId);
      const stale = ps.filter((p) => C.staleOf(s, p).length);
      const staleNote = stale.length ? ` <span class="cl-quiet">${plural(stale.length, 'passage describes', 'passages describe')} an earlier version.</span> <button type="button" data-read-stale="${esc(stale[0].id)}" data-key="read-stale" class="cl-linkish">Show</button>` : '';
      let fb;
      if (s.reading.follow) fb = `<span class="cl-muted">Following the current passage.</span>${staleNote}`;
      else {
        const ahead = Math.max(0, ps.length - 1 - Math.max(readIdx, 0));
        fb = `<button type="button" data-follow data-key="follow" class="cl-primary">Return to current${ahead ? ` · ${ahead} later` : ''}</button> <span class="cl-muted">You are reading passage ${readIdx + 1}. Playback and any run continue.</span>${staleNote}`;
      }
      if (followbar.dataset.sig !== fb) { followbar.dataset.sig = fb; const tpl = document.createElement('div'); tpl.innerHTML = fb; E.morph(followbar, tpl); }
      renderDetail(s, ps[readIdx]);
      renderShelf(s);
    }

    /** Keep the current passage in view inside the lyrics box when following. Only the box scrolls, never the page. */
    let lastLyricKey = '';
    function scrollLyrics(s) {
      const key = `${s.playback.position}|${s.conversation.passages.length}|${s.reading.follow}`;
      if (key === lastLyricKey || !s.reading.follow) { lastLyricKey = key; return; }
      lastLyricKey = key;
      const el = plist.children[s.playback.position]; if (!el) return;
      const er = el.getBoundingClientRect();
      const offset = Math.max(0, Math.min(lyrics.clientHeight * 0.3, lyrics.clientHeight - er.height - 12));
      const top = er.top - lyrics.getBoundingClientRect().top + lyrics.scrollTop - offset;
      lyrics.scrollTo({ top: Math.max(0, top), behavior: quiet() ? 'auto' : 'smooth' });
    }

    function renderPlan(s) {
      const rows = s.intentions.map((it) => {
        const ev = it.event ? s.activity.find((a) => a.id === it.event) : null;
        if (it.status === 'done') return `<li class="cl-plan-done"><span aria-hidden="true">${skin.glyph.observed}</span> <span class="cl-sr">done, observed.</span>${esc(it.text)} <span class="cl-muted">done${ev ? ', ' + esc(ev.id) : ''}</span></li>`;
        if (it.status === 'dropped') return `<li class="cl-plan-dropped"><s>${esc(it.text)}</s> <span class="cl-muted">dropped</span></li>`;
        return `<li class="cl-plan-planned"><span aria-hidden="true">${skin.glyph.declared}</span> <span class="cl-muted">planned</span> ${esc(it.text)}</li>`;
      });
      for (const a of s.activity) if (a.unannounced) rows.push(`<li class="cl-plan-unann"><span aria-hidden="true">${skin.glyph.observed}</span> ${esc(a.kind === 'edit' ? 'Edited ' + (a.path || '') : 'Ran ' + (a.command || ''))} <span class="cl-unann">unannounced</span></li>`);
      const html = rows.join('');
      if (plan.dataset.sig !== html) { plan.dataset.sig = html; plan.innerHTML = html; }
    }

    function renderShelf(s) {
      const as = Object.values(s.assumptions);
      const html = as.length ? `<span class="cl-shelfhead">Assumptions</span>${as.map((a) => `<span class="cl-assume c-${esc(a.certainty)}${a.status === 'corrected' ? ' is-corrected' : ''}">${a.status === 'corrected' ? '<s>' : ''}${esc(a.text)}${a.status === 'corrected' ? '</s> <span class="cl-muted">corrected by you</span>' : ` <button type="button" class="cl-linkish" data-wrong="${esc(a.id)}" data-key="wrong-${esc(a.id)}" title="${esc(skin.words.sent)}">This is wrong</button>`}</span>`).join('')}` : '';
      if (shelf.dataset.sig !== html) { shelf.dataset.sig = html; shelf.innerHTML = html; }
    }

    function staleWords(x) {
      if (x.kind === 'removed') return `${x.title} has been removed since.`;
      if (x.kind === 'content') return `Written about an earlier version of ${x.title}. It has changed since.`;
      return `Written when ${x.label} was ${x.then ?? 'not set'}. It is now ${x.now ?? 'not set'}.`;
    }
    /** "mesh 40, 30 increments" then and "mesh 80, ..." now reads "mesh 40, now 80, 30 increments" (design R9). */
    function thenNow(then, now) {
      if (then === now) return then;
      const a = then.split(' '), b = now.split(' ');
      if (a.length !== b.length) return `${then}, now ${now}`;
      return a.map((w, i) => { if (w === b[i]) return w; const m = /^(.*?)([,.)]*)$/.exec(w); const n = /^(.*?)([,.)]*)$/.exec(b[i]); return `${m[1]}, now ${n[1]}${m[2]}`; }).join(' ');
    }
    function renderDetail(s, p) {
      if (!p) { if (detail.dataset.sig !== 'none') { detail.dataset.sig = 'none'; detail.innerHTML = '<p class="cl-muted">Passages appear here as the explanation unfolds.</p>'; } return; }
      const versions = p.versions.map((v, i) => `<button type="button" data-version="${i}" data-passage-of="${esc(p.id)}" data-key="ver-${i}" aria-pressed="${i === p.shown}">${esc(v.kind === 'original' ? 'Original' : v.kind === 'plain' ? 'Plainer' : v.kind === 'expand' ? 'Expanded' : v.kind === 'math' ? 'The math' : v.kind === 'code' ? 'With the code' : 'In your words')}</button>`).join('');
      const refs = p.refs.map((r, i) => {
        const then = (p.refLabels || [])[i] || r; let now = null;
        try { now = store.resolveRef(r).label; } catch (e) { now = 'removed'; }
        return `<button type="button" class="cl-chip" data-goto-ref="${esc(r)}" data-key="goto-${esc(r)}">${esc(thenNow(then, now))}</button>`;
      }).join('');
      const stale = C.staleOf(s, p).map((x) => `<li>${esc(staleWords(x))}</li>`).join('');
      const marked = own(s.marks, p.id);
      const ct = local.correcting && (local.correcting === p.id || /^as:/.test(local.correcting)) ? local.correcting : null;
      const corrBox = ct ? `<div class="cl-correct" data-key="correct-row"><label for="${uid}-corr">What is actually true${/^as:/.test(ct) ? ' about this assumption' : ''}?</label><input id="${uid}-corr" type="text" data-correct-text data-key="correct-text"><button type="button" data-correct-send="${esc(ct)}" data-key="correct-send">Send correction <span aria-hidden="true">${skin.glyph.sent}</span></button><button type="button" data-correct-cancel data-key="correct-cancel">Cancel</button></div>` : '';
      const offer = local.offer === p.id ? `<p class="cl-offer" data-key="offer">Ask ${who} to break this into smaller steps? <button type="button" data-offer-send="${esc(p.id)}" data-key="offer-send">Ask <span aria-hidden="true">${skin.glyph.sent}</span></button></p>` : '';
      const kinds = [['plain', 'Plainer'], ['expand', 'Expand'], ['math', 'Show the math'], ['code', 'Connect to the code']];
      const has = (k) => p.versions.some((v) => v.kind === k) || (p.alternatives && typeof p.alternatives[k] === 'string');
      const rewords = p.role !== 'you' ? `<div class="cl-rewords" role="group" aria-label="Reword this passage">${kinds.map(([k, l]) => `<button type="button" data-reword="${k}" data-passage-of="${esc(p.id)}" data-key="rw-${k}" title="${esc(has(k) ? skin.words.local : skin.words.sent)}">${l} <span aria-hidden="true">${has(k) ? skin.glyph.local : skin.glyph.sent}</span></button>`).join('')}<button type="button" data-wrong="${esc(p.id)}" data-key="wrong-p" title="${esc(skin.words.sent)}">This is wrong <span aria-hidden="true">${skin.glyph.sent}</span></button></div>` : '';
      const sig = JSON.stringify([p.id, p.shown, p.versions.length, stale, refs, marked, local.correcting, local.offer, !!p.corrected]);
      if (detail.dataset.sig === sig) return; detail.dataset.sig = sig;
      const tpl = document.createElement('div');
      tpl.innerHTML = `<div class="cl-kicker">${p.role === 'you' ? 'Your message' : 'Passage'} ${s.conversation.passages.indexOf(p) + 1}</div>
        ${p.versions.length > 1 ? `<div class="cl-versions" role="group" aria-label="Wordings of this passage">${versions}</div><p class="cl-muted cl-small">The original wording is kept. Rewording never changes what was executed.</p>` : ''}
        ${stale ? `<ul class="cl-stalelist">${stale}</ul>` : ''}
        ${marked ? `<p class="cl-marknote">This rests on something you corrected. Marked from what ${esc(who)} declared. Something it did not declare can also depend on it.</p>` : ''}
        ${p.role !== 'you' ? `<p class="cl-muted cl-small cl-checknote">${(() => { const bs = E.beatsOf(p); const n = bs.filter((b) => b.certainty !== 'checked').length; return n === bs.length ? 'Not checked. Nothing in this passage was checked against an observed event.' : `${n} of ${bs.length} beats not checked.`; })()}</p>` : ''}
        ${refs ? `<div class="cl-refs"><span class="cl-muted cl-small">Linked</span> ${refs}</div>` : ''}
        ${rewords}${offer}${corrBox}`;
      E.morph(detail, tpl);
    }

    // ------------------------------------------------------- scene acts, NOW lane, timeline extras
    function renderActs(s) {
      const btns = [];
      for (const id of s.order) {
        const o = s.objects[id]; const sp = C.getSpec(o.type); if (!sp.acts) continue;
        const ctx = { obj: o, cue: shown ? own(shown.cues, id) || null : null, view: own(s.view, id) || null, state: s };
        for (const a of sp.acts(ctx)) btns.push(`<button type="button" data-view-target="${esc(id)}" data-setview='${esc(JSON.stringify(a.props))}' data-key="act-${esc(a.key)}" ${a.disabled ? 'disabled' : ''} ${a.pressed ? 'aria-pressed="true"' : ''} title="${esc(skin.words.local)}">${a.icon ? `<span aria-hidden="true">${a.icon}</span> ` : ''}${esc(a.label)}</button>`);
      }
      const html = btns.join('');
      if (sceneacts.dataset.sig !== html) { sceneacts.dataset.sig = html; const tpl = document.createElement('div'); tpl.innerHTML = html; E.morph(sceneacts, tpl); }
    }

    function renderNow(s) {
      const items = [];
      const last = (kinds) => [...s.activity].reverse().find((a) => kinds.includes(a.kind));
      const read = last(['read']); const work = last(['edit', 'bash', 'result', 'idle']);
      if (read) items.push(`<span class="cl-nowitem is-observed"><span aria-hidden="true">${skin.glyph.observed}</span><span class="cl-sr">observed</span> Read ${esc((read.path || '').split('/').pop())}</span>`);
      if (work) items.push(`<span class="cl-nowitem is-observed"><span aria-hidden="true">${skin.glyph.observed}</span><span class="cl-sr">observed</span> ${esc(work.kind === 'edit' ? 'Edited ' + (work.path || '').split('/').pop() : work.kind === 'bash' ? 'Ran ' + (work.command || '') : work.kind === 'idle' ? 'Done for now' : work.detail || 'Finished')}</span>`);
      if (s.declared) items.push(`<span class="cl-nowitem is-declared"><span aria-hidden="true">${skin.glyph.declared}</span><span class="cl-sr">declared</span> ${esc(s.declared.phase[0].toUpperCase() + s.declared.phase.slice(1))}${s.declared.detail ? ', ' + esc(s.declared.detail) : ''}</span>`);
      const nextPlan = s.intentions.find((i) => i.status === 'planned');
      if (nextPlan) items.push(`<span class="cl-nowitem is-declared"><span aria-hidden="true">${skin.glyph.declared}</span><span class="cl-sr">planned</span> next, ${esc(nextPlan.text)}</span>`);
      const run = s.execution.order.map((id) => s.execution.runs[id]).filter((r) => ['running', 'cancelling'].includes(r.status)).slice(-1)[0];
      if (run) items.push(`<span class="cl-nowitem is-observed">${skin.runTag(runKind)} run ${esc(run.id.replace(/^run:/, ''))}, increment ${Math.min(run.frames.length + 1, runTotal(run))} of ${runTotal(run)}</span>`);
      else { const done = s.execution.order.map((id) => s.execution.runs[id]).slice(-1)[0]; if (done) items.push(`<span class="cl-nowitem is-observed">${skin.runTag(runKind)} run ${esc(done.id.replace(/^run:/, ''))} ${esc(done.status)}, ${done.frames.length} of ${runTotal(done)} increments</span>`); }
      if (s.waiting) items.push(`<span class="cl-nowitem is-wait">${Who} is waiting for your permission in the terminal</span>`);
      const q = s.questionOrder.map((id) => s.questions[id]).find((x) => x.status === 'open');
      if (q) items.push(`<span class="cl-nowitem is-wait">${Who} asked you something</span>`);
      const marks = Object.keys(s.marks).length;
      if (marks) items.push(`<span class="cl-nowitem is-marks">${plural(marks, 'later step rests', 'later steps rest')} on what you corrected</span>`);
      const extra = options.activity ? options.activity(s) : [];
      for (const a of extra) items.push(`<span class="cl-nowitem is-${esc(a.status)} is-${esc(a.mark)}"><span aria-hidden="true">${a.status === 'done' ? '&#10003;' : a.mark === 'observed' ? skin.glyph.observed : skin.glyph.declared}</span><span class="cl-sr">${esc(a.mark)}, ${esc(a.status)}.</span> ${esc(a.label)}</span>`);
      const html = `<span class="cl-nowhead">Now</span>${items.join('') || '<span class="cl-muted">Nothing reported yet.</span>'}<span class="cl-nowlabel">${isLive ? '' : 'Illustrative session'}</span>`;
      if (nowlane.dataset.sig !== html) { nowlane.dataset.sig = html; nowlane.innerHTML = html; }
    }

    function renderStagePill() {
      const s = store.peek(); const parts = [];
      if (space && space.status) parts.push(space.status());
      const waiting = queue.waiting();
      if (held()) parts.push(`<span class="cl-pill">Held. ${waiting ? plural(waiting, 'scene change waits', 'scene changes wait') : 'Nothing in the scene moves'}. <button type="button" data-mode="hold" data-key="pill-hold">Release</button></span>`);
      else if (waiting) parts.push(`<span class="cl-pill">${plural(waiting, 'scene change', 'scene changes')} waiting${pointerHolds() && nowMs() - intent.at >= 2000 ? (intent.card ? ' while your pointer rests on the decision' : ' while your pointer rests on the map') : ''}, <button type="button" data-scene-show data-key="pill-show">show</button></span>`);
      if (local.attention) parts.push(`<span class="cl-pill is-alert">${esc(local.attention.text)}, <button type="button" data-attention data-key="pill-attn">show</button></span>`);
      // design S8: on the map, two or more waiting pills fold into one, "2 waiting, show", so they never wrap over the scene
      const lead = space && space.status ? 1 : 0; const waitingPills = parts.length - lead;
      if (space && space.isMap() && waitingPills > 1 && !held() && !local.pillsOpen) parts.splice(lead, waitingPills, `<span class="cl-pill">${waitingPills} waiting, <button type="button" data-pills-open data-key="pills-open">show</button></span>`);
      if (waitingPills < 2) local.pillsOpen = false;
      const html = parts.join('');
      if (stagepill.dataset.sig !== html) { stagepill.dataset.sig = html; stagepill.innerHTML = html; }
      void s;
    }

    const labelOf = (r) => { try { return store.resolveRef(r).label; } catch (e) { return r; } };
    const shortLabel = (l) => { const t = l.split(' in ')[0]; return t.length > 40 ? t.slice(0, 38) + '..' : t; };
    function renderComposer(s) {
      const narrow = local.layout === 'narrow';
      const chips = s.selection.map((r) => { const l = labelOf(r); return `<span class="cl-chip" title="${esc(l)}">${esc(narrow ? shortLabel(l) : l)} <button type="button" data-unselect="${esc(r)}" data-key="un-${esc(r)}" aria-label="Remove ${esc(l)}">&#215;</button></span>`; }).join('');
      const sugg = s.suggestions.map((r) => { const l = labelOf(r); return `<span class="cl-chip cl-suggest" title="${esc(l)}">${esc(narrow ? shortLabel(l) : l)} <button type="button" data-accept="${esc(r)}" data-key="acc-${esc(r)}">Attach</button><button type="button" data-dismiss-suggest="${esc(r)}" data-key="dis-${esc(r)}" aria-label="Dismiss the suggestion ${esc(l)}">&#215;</button></span>`; }).join('');
      let html;
      if (narrow && (s.selection.length + s.suggestions.length) && !local.chipsOpen) {
        // design R7: on small screens a summary line keeps the composer short.
        html = `<button type="button" class="cl-linkish" data-chips-open data-key="chips-open">${s.selection.length} attached${s.suggestions.length ? `, ${s.suggestions.length} suggested` : ''}, show</button>`;
      } else {
        html = `${chips ? `<span class="cl-muted cl-small">Attached</span> ${chips}` : '<span class="cl-muted cl-small">Select something to attach it.</span>'}${sugg ? ` <span class="cl-muted cl-small">${isLive ? 'Suggested by the agent' : 'Suggested by the MOCK agent'}</span> ${sugg}` : ''}${narrow && local.chipsOpen ? ' <button type="button" class="cl-linkish" data-chips-open data-key="chips-open">hide</button>' : ''}`;
      }
      // design F3 and ruling 2: Why and Show me sit beside the attached chip, in a line that always exists.
      if (s.selection.length) html += `<span class="cl-quickpair"><button type="button" data-quick="why" data-key="q-why" title="${esc(skin.words.sent)}">Why <span aria-hidden="true">${skin.glyph.sent}</span></button> <button type="button" data-quick="show" data-key="q-show" title="${esc(skin.words.sent)}">Show me <span aria-hidden="true">${skin.glyph.sent}</span></button></span>`;
      if (attach.dataset.sig !== html) { attach.dataset.sig = html; const tpl = document.createElement('div'); tpl.innerHTML = html; E.morph(attach, tpl); }
      const last = s.outbox[s.outbox.length - 1]; outPre.textContent = last ? JSON.stringify(last, null, 2) : 'Nothing sent yet.';
      if (quick.dataset.sig !== '') { quick.dataset.sig = ''; quick.innerHTML = ''; }
    }

    /** Strips above the composer: decisions and questions of every workspace, a terminal permission wait, pills. */
    function renderNotices() {
      const s = store.peek(); const rows = [];
      const all = hub ? hub.status() : [{ ws: api, open: s.decisionOrder.map((id) => s.decisions[id]).filter((d) => OPEN.includes(d.status)), questions: s.questionOrder.map((id) => s.questions[id]).filter((q) => q.status === 'open'), waiting: s.waiting, live: isLive }];
      for (const st of all) {
        const where = st.ws === api ? '' : ` in ${st.ws.label}`;
        for (const d of st.open) {
          const cfg = Object.entries(d.config).filter(([k]) => k !== 'model').map(([k, v]) => `${k} ${v}`).join(', ');
          const changed = d.needsAck && !d.acknowledged ? ' The agent changed it.' : '';
          rows.push(`<div class="cl-strip" role="group" aria-label="Decision waiting${esc(where)}">${skin.runTag(st.runKind)}<span class="cl-striptext"><strong>Decision waiting${esc(where)}.</strong> ${esc(cfg)}.${esc(changed)}</span> <button type="button" data-review="${esc(d.id)}" data-review-ws="${esc(st.ws.label)}" data-key="review-${esc(st.ws.label)}-${esc(d.id)}">Review</button></div>`);
        }
        for (const q of st.questions || []) {
          if (st.ws !== api) { rows.push(`<div class="cl-strip cl-qstrip" role="group" aria-label="Question waiting${esc(where)}"><span class="cl-striptext">${st.live ? '' : '<span class="cl-tag cl-tag-mock">MOCK</span>'}<strong>${whoOf(st.live)} asks${esc(where)}.</strong> ${esc(q.question)}</span> <button type="button" data-review-q="${esc(st.ws.label)}" data-key="qrev-${esc(st.ws.label)}-${esc(q.id)}">Show</button></div>`); continue; }
          const opts = q.options.map((o) => `<label class="cl-qopt"><input type="radio" name="${uid}-${esc(q.id)}" value="${esc(o.key)}" data-qopt="${esc(q.id)}" data-key="qo-${esc(q.id)}-${esc(o.key)}"> <strong>${esc(o.label)}</strong> <span class="cl-muted">${esc(o.consequence)}</span></label>`).join('');
          rows.push(`<div class="cl-strip cl-qstrip is-open" role="group" aria-label="${whoOf(st.live)} asks">${st.live ? '' : '<span class="cl-tag cl-tag-mock">MOCK</span>'}<div class="cl-qbody"><strong>${esc(q.question)}</strong>${q.why ? ` <span class="cl-muted">Why it matters, ${esc(q.why)}</span>` : ''}<div class="cl-qopts">${opts}</div>${q.free_text ? `<input type="text" class="cl-qtext" data-qtext="${esc(q.id)}" data-key="qt-${esc(q.id)}" placeholder="Something else" aria-label="Something else">` : ''}<p class="cl-muted cl-small">Meanwhile, ${esc(q.meanwhile)}. Answering is not approving anything.</p></div><button type="button" data-answer="${esc(q.id)}" data-key="qa-${esc(q.id)}" title="${esc(skin.words.sent)}">Answer <span aria-hidden="true">${skin.glyph.sent}</span></button></div>`);
        }
        if (st.waiting) rows.push(`<div class="cl-strip cl-waitstrip" role="note">${whoOf(st.live)} is waiting for your answer in the terminal${where}. ${esc(st.waiting.tool || '')} ${esc(st.waiting.detail || '')}</div>`);
      }
      const ps = s.conversation.passages; const vi = viewIndex(s);
      const unseen = ps.filter((p, i) => i > vi && fromOutside(p.source)).length;
      if (unseen) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-jump-now data-key="jump-now" class="cl-primary">${plural(unseen, 'new ' + replyWord, 'new ' + replyWord.replace('reply', 'replies'))}, show</button></div>`);
      if (local.resume) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-resume data-key="resume">Resume where you interrupted</button></div>`);
      if (local.goBackFrom) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-goback-return data-key="goback-return">Back to where you were</button></div>`);
      const html = rows.join('');
      if (notices.dataset.sig !== html) { notices.dataset.sig = html; const tpl = document.createElement('div'); tpl.innerHTML = html; E.morph(notices, tpl); }
    }

    let lastConn = null;
    /** review L4: after a replay or a disconnection, open decisions wait out the re-arm again before Run can be pressed.
     *  Called at the start of render, before the cards ask whether they are armed. */
    function rearmAfterReplay(s) {
      const c = s.connection;
      if (lastConn && ['replaying', 'disconnected'].includes(lastConn) && !['replaying', 'disconnected'].includes(c.state)) {
        for (const id of s.decisionOrder) { const d = s.decisions[id]; if (OPEN.includes(d.status)) arm.set(d.id + '|' + d.configHash, { at: nowMs() }); }
      }
      lastConn = c.state;
    }
    function headerSentence(s) {
      const c = s.connection;
      let text;
      // review G4: at is when a live link was lost; with none, this tab was never connected
      if (c.state === 'disconnected') text = c.at ? skin.words.disconnected(hhmm(c.at)) : skin.words.notConnected;
      else if (c.state === 'replaying') text = skin.words.replaying;
      else if (isLive && c.state === 'live') text = skin.words.liveHeader(c.session, c.at ? hhmm(c.at) : null);
      else if (isLive) text = skin.words.notYetLive; // review M3: Connected only when the bridge says live
      else text = skin.words.mockHeader;
      const html = `${isLive ? (c.state === 'live' ? '<span class="cl-tag cl-tag-live">LIVE</span>' : '') : `<span class="cl-tag cl-tag-mock">${esc(adapter.kind)}</span>`}${isLive && runKind !== 'real' ? (runKind === 'reported' ? ` <span class="cl-tag cl-tag-reported" data-key="reported-runs" title="${esc(skin.words.reportedTitle)}">REPORTED runs</span>` : ' <span class="cl-tag cl-tag-mock" data-key="mock-runs">MOCK runs</span>') : ''} ${esc(text)}`;
      if (adapterEl.dataset.sig !== html) { adapterEl.dataset.sig = html; adapterEl.innerHTML = html; }
      root.classList.toggle('is-disconnected', c.state === 'disconnected'); root.classList.toggle('is-replaying', c.state === 'replaying');
      for (const m of ['quiet', 'hold']) { const b = root.querySelector(`.cl-modes [data-mode="${m}"]`); b.setAttribute('aria-pressed', String(!!s.prefs[m])); }
      document.documentElement.classList.toggle('cl-quiet-page', !!s.prefs.quiet);
      root.classList.toggle('is-quiet', quiet()); root.classList.toggle('is-held', !!s.prefs.hold);
      root.classList.toggle('is-narrow', local.layout === 'narrow');
      const sl = root.querySelector('[data-slower]'); sl.textContent = s.prefs.speed === 1 ? 'Slower' : `Speed ${s.prefs.speed}x`;
    }

    function describeRun(r) { return `${skin.runWord(runKind)} ${r.id.replace(/^run:/, '')}`; }
    /** Say what changed, in words. One announcement per passage when it becomes current (design D-16). */
    function announceChanges(s) {
      const ps = s.conversation.passages;
      const now = { passages: ps.length, decisions: Object.fromEntries(s.decisionOrder.map((id) => [id, [s.decisions[id].status, !!s.decisions[id].acknowledged]])),
        runs: Object.fromEntries(s.execution.order.map((id) => [id, s.execution.runs[id].status])), questions: s.questionOrder.length, waiting: !!s.waiting };
      if (!seen) { seen = now; const p = ps[s.playback.position]; if (p) local.announced.add(p.id); return; }
      const parts = [];
      const cur = ps[s.playback.position];
      if (cur && !local.announced.has(cur.id) && s.reading.follow) {
        local.announced.add(cur.id);
        const who = fromOutside(cur.source) ? `${replyWord[0].toUpperCase() + replyWord.slice(1)}. ` : cur.source === 'script' && !isLive ? 'MOCK, prepared. ' : '';
        if (cur.role !== 'you') parts.push(`${who}${cur.versions[cur.shown].text}`);
      }
      const replies = ps.slice(seen.passages).filter((p) => fromOutside(p.source) && p !== cur).length;
      if (replies) parts.push(replies === 1 ? `${replyWord[0].toUpperCase() + replyWord.slice(1)} received.` : `${replies} ${replyWord.replace('reply', 'replies')} received.`);
      for (const id of s.decisionOrder) {
        const d = s.decisions[id]; const was = seen.decisions[id];
        if (was && was[0] === d.status && was[1] === !!d.acknowledged) continue;
        if (d.status === 'pending' && !was) parts.push(d.prior && d.needsAck ? `The proposal changed. ${C.decisionCauseText(d)} Read it before answering.` : `Decision waiting. ${d.summary}`);
        else if (was && !was[1] && d.acknowledged) parts.push(armedNow(d) ? 'Change confirmed. Run full and Run smaller trial are on.' : 'Change confirmed. Run full and Run smaller trial turn on in a moment.');
        else if (d.status === 'consumed') {
          const run = s.execution.runs[s.execution.order.find((r) => s.execution.runs[r].decision === id)];
          parts.push(`Approved the ${d.approved.variant === 'trial' ? 'smaller trial' : 'full run'}. ${run ? `${describeRun(run)} started, ${runTotal(run)} increments.` : ''}`);
        } else if (d.status === 'cancelled') parts.push('Decision cancelled. Nothing was started.');
        else if (d.status === 'adjusting') parts.push('Adjusting. Change the parameters, then answer again.');
        else if (d.status === 'invalidated') parts.push('Approval withdrawn because the configuration changed.');
      }
      for (const id of s.execution.order) {
        const r = s.execution.runs[id]; const was = seen.runs[id];
        if (was === r.status || !was) continue;
        if (r.status === 'completed') parts.push(`${describeRun(r)} completed, ${r.frames.length} increments.`);
        else if (r.status === 'cancelled') parts.push(`${describeRun(r)} stopped after ${r.frames.length} increments.`);
        else if (r.status === 'failed') parts.push(`${describeRun(r)} failed.`);
      }
      if (s.questionOrder.length > seen.questions) parts.push(`${Who} asks. ${s.questions[s.questionOrder[s.questionOrder.length - 1]].question}`);
      if (s.waiting && !seen.waiting) parts.push(`${Who} is waiting for your answer in the terminal.`);
      seen = now;
      if (parts.length) announce((hub && !visible() ? `${label}. ` : '') + parts.join(' '));
    }
    const armedNow = (d) => { const a = arm.get(d.id + '|' + d.configHash); return !a || a.at === -Infinity || a.at + rearmMs <= nowMs(); };

    // ------------------------------------------------------------ keeping things in view
    function band(rect) {
      let top = 0;
      const cs = getComputedStyle(convo); const cv = convo.getBoundingClientRect();
      if (cs.position === 'sticky' && cv.left < rect.right && cv.right > rect.left && !convo.classList.contains('is-tucked')) top = Math.max(top, (parseFloat(cs.top) || 0) + cv.height);
      const bottom = Math.min(global.innerHeight, form.getBoundingClientRect().top);
      return { top: top + 8, bottom: bottom - 8 };
    }
    function revealRect(rect, alignEnd) {
      const b = band(rect);
      if (rect.top >= b.top && rect.bottom <= b.bottom) return;
      let delta;
      if (rect.height <= b.bottom - b.top) delta = (rect.top + rect.bottom) / 2 - (b.top + b.bottom) / 2;
      else delta = alignEnd ? rect.bottom - b.bottom : rect.top - b.top;
      global.scrollBy({ top: delta, behavior: quiet() ? 'auto' : 'smooth' });
    }
    const unionRect = (els) => {
      const rs = els.map((e) => e.getBoundingClientRect());
      const top = Math.min(...rs.map((r) => r.top)), bottom = Math.max(...rs.map((r) => r.bottom));
      const left = Math.min(...rs.map((r) => r.left)), right = Math.max(...rs.map((r) => r.right));
      return { top, bottom, left, right, height: bottom - top };
    };
    /** design R1, R6: reveal only after a move the person caused, never on mount or during automatic playback.
     *  The scene's focus comes first; the code line joins it when both fit. */
    function revealCue() {
      if (!visible() || attending() || (space && space.isMap())) return;
      const sized = (el) => el && el.getBoundingClientRect().height > 0 ? el : null;
      const sceneEl = sized(stage.querySelector('.is-focus, .cl-card.is-inside, .cl-mpcard')) || sized(stage.querySelector('.cl-scene'));
      const line = sized(root.querySelector('.cl-line.is-cued'));
      const els = [sceneEl, line].filter(Boolean); if (!els.length) return;
      const all = unionRect(els); const b = band(all);
      revealRect(all.height <= b.bottom - b.top ? all : (sceneEl || line).getBoundingClientRect(), false);
    }

    function runTotal(r) { return Math.max(1, Math.min(100000, Math.floor(Number(r.total) || 1))); }
    function decisionCardFor(decisionId) {
      const d = own(store.peek().decisions, decisionId); if (!d) return null;
      for (const [id, c] of cards) { const o = own(store.peek().objects, id); if (o && o.type === 'decision' && o.props.target === d.target) return c.el; }
      return null;
    }
    /** A workspace mounted in a hidden tab learns its real width when it is shown. */
    function syncLayout() {
      if (!root.clientWidth) return;
      const l = root.clientWidth < 900 ? 'narrow' : 'wide';
      if (l !== local.layout) { local.layout = l; render(); }
    }
    function revealDecision(decisionId) {
      if (options.reveal) options.reveal(api);
      syncLayout();
      const card = decisionCardFor(decisionId); if (!card) return false;
      // final design review F1: Review frames the card from its top (title, question, reason) down to the choices row
      const row = card.querySelector('.cl-choices'); const ct = card.getBoundingClientRect(); const rb = (row || card).getBoundingClientRect();
      const rect = { left: ct.left, top: ct.top, right: ct.right, bottom: rb.bottom, width: ct.width, height: rb.bottom - ct.top };
      if (space) space.showPlace(card.dataset.obj, { cut: true, rect, el: row || card, why: 'review' });
      // design R8: on a narrow screen the sticky lyrics step aside while a decision is shown.
      if (local.layout === 'narrow') convo.classList.add('is-tucked');
      const status = card.querySelector('.cl-status'); const choices = card.querySelector('.cl-choices');
      revealRect(unionRect([card.querySelector('h3'), status, choices].filter(Boolean)), true);
      if (status) status.focus({ preventScroll: true });
      return true;
    }

    // ------------------------------------------------------------ render
    let clockTimer = null;
    function render() {
      const s = store.peek();
      rearmAfterReplay(s);
      if (space) space.pre(s); // the map decides which place is shown before the scene is synced
      // keep decision choices still under the hand (design R3): remember where they were
      const choice = document.activeElement && root.contains(document.activeElement) ? document.activeElement.closest('.cl-choices') : null;
      const before = choice ? choice.getBoundingClientRect().top : null;
      // decision rows fully in view before this render (design R3 keeps them in view after it)
      const formTop0 = mounted && visible() ? form.getBoundingClientRect().top : null;
      const inView = formTop0 === null ? [] : [...root.querySelectorAll('.cl-decision .cl-choices')].filter((r) => { const b = r.getBoundingClientRect(); return b.height && b.top >= 0 && b.bottom <= formTop0; }).map((r) => r.closest('[data-obj]').dataset.obj);
      errorEl.remove();
      if (!shown) { shown = targetScene(s); local.lit = { key: shown.key, at: performance.now() }; }
      // design F1: the reveal wish is set before the scene job is queued, so neither ordering misses it.
      const pk0 = `${s.playback.position}.${s.playback.beat}`;
      if (pk0 !== lastPlaybackKey && lastPlaybackKey !== '' && userMoved && s.reading.follow) local.revealFirst = `${s.playback.position}.${s.playback.beat || 0}`;
      syncScene(s);
      renderPanels(s, false);
      renderConversation(s); renderActs(s); renderNow(s); renderComposer(s); renderNotices(); headerSentence(s); renderStagePill();
      lightBeat(s, false);
      announceChanges(s);
      placeError();
      if (choice && before !== null && choice.isConnected) { const d = choice.getBoundingClientRect().top - before; if (Math.abs(d) > 1) global.scrollBy({ top: d, behavior: 'auto' }); }
      // design R3: when the sticky composer grows (a new strip, a changed notice), an open decision's buttons that
      // were in view stay in view instead of sliding under it.
      for (const id of inView) {
        const c = cards.get(id); const row = c && c.el.querySelector('.cl-decision .cl-choices'); if (!row) continue;
        const r = row.getBoundingClientRect(); const ft = form.getBoundingClientRect().top;
        if (r.bottom > ft - 4) global.scrollBy({ top: Math.min(Math.max(0, r.top - 8), r.bottom - ft + 8), behavior: 'auto' });
      }
      const pk = `${s.playback.position}.${s.playback.beat}`;
      if (pk !== lastPlaybackKey) {
        const moved = lastPlaybackKey !== '';
        lastBeatKey = lastPlaybackKey; lastPlaybackKey = pk; local.beatStarted = nowMs();
        if (moved) startSweep(s);
        // Reveal after the scene shows this beat: from the scene job when one is coming, else after a short pause.
        if (moved && userMoved && s.reading.follow) { local.revealWanted = pk; setTimeout(() => { if (local.revealWanted === pk && !queue.size()) { local.revealWanted = null; revealCue(); } }, quiet() ? 0 : 450); }
        userMoved = false;
      }
      scrollLyrics(s);
      schedule(s);
      if (space) space.render(s);
      mounted = true;
      checkMoves();
    }

    /** The reading sweep under the active phrase (design A3). */
    function startSweep(s) {
      const p = s.conversation.passages[s.playback.position]; if (!p) return;
      const beat = E.beatsOf(p)[s.playback.beat || 0]; const li = pitems.get(p.id);
      const sw = li && li.li.querySelector('.cl-beat.is-active .cl-sweep'); if (!sw || quiet()) return;
      sw.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: E.readMs(beat.text) * timeScale / s.prefs.speed, easing: 'linear', fill: 'forwards' });
    }

    /** Automatic advance: one beat at a time, at the renderer's pace. Quiet advances only when the person steps. */
    function schedule(s) {
      if (clockTimer) { clearTimeout(clockTimer); clockTimer = null; }
      if (!s.playback.playing || s.prefs.quiet) return;
      if (space && space.holding && space.holding()) return; // the phone composer is open: the story waits (phone design 5.2)
      const p = s.conversation.passages[s.playback.position]; if (!p) return;
      const bs = E.beatsOf(p); const b = bs[s.playback.beat || 0];
      const last = (s.playback.beat || 0) >= bs.length - 1;
      const ms = (E.beatMs(b, p.pace, s.prefs.speed) + (last ? E.GAP_PASSAGE : E.GAP_BEAT)) * timeScale;
      const left = Math.max(0, local.beatStarted + ms - nowMs());
      clockTimer = setTimeout(() => { clockTimer = null; try { store.dispatch({ op: 'advance' }, 'script'); } catch (e) { /* end */ } }, left);
    }

    // ------------------------------------------------------------ events
    function readStep(delta) {
      const s = store.peek(); const ps = s.conversation.passages; if (!ps.length) return;
      const from = s.reading.follow ? s.playback.position : ps.findIndex((p) => p.id === s.reading.passage);
      const to = Math.max(0, Math.min(ps.length - 1, from + delta));
      dispatch({ op: 'read', passage: ps[to].id });
      const el = plist.children[to]; if (el) { el.scrollIntoView({ block: 'nearest', behavior: quiet() ? 'auto' : 'smooth' }); const b = el.querySelector('button'); if (b) b.focus({ preventScroll: true }); }
    }
    /** Step one beat forward or back (local). */
    function beatStep(delta, el) {
      const s = store.peek(); const ps = s.conversation.passages; let p = s.playback.position; let b = (s.playback.beat || 0) + delta;
      if (b < 0) { p -= 1; if (p < 0) return; b = E.beatsOf(ps[p]).length - 1; }
      else if (ps[p] && b >= E.beatsOf(ps[p]).length) { p += 1; b = 0; if (p >= ps.length) return; }
      userMoved = true; dispatch({ op: 'seek', position: p, beat: b }, el);
    }
    function selectRef(ref, additive, el) { dispatch({ op: 'select', ids: [ref], mode: additive ? 'toggle' : 'replace' }, el); }

    /**
     * review H1 (v0.3), defence in depth: a decision or acknowledge button counts only when it is one this shell rendered,
     * inside the choices row of the decision card that shows that same decision. Any other element carrying
     * data-decide or data-ack (for example markup that slipped in from elsewhere) does nothing.
     */
    function genuineAnswer(b) {
      const row = b.parentElement; if (!row || !row.classList.contains('cl-choices')) return false;
      const box = row.parentElement; if (!box || !box.classList.contains('cl-decision')) return false;
      const did = b.dataset.decision || b.dataset.ack; const cardEl = box.closest('[data-obj]');
      return !!cardEl && decisionCardFor(did) === cardEl && root.contains(cardEl);
    }
    /** Record what a decision or acknowledge button meant at the moment it was pressed (review M17 covers ack too). */
    function notePress(e) {
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      const b = e.target.closest && e.target.closest('[data-decide],[data-ack],[data-still-holds]');
      // review V1 and W1: a held key's auto repeat never makes a new press. It keeps the record of the press that began it
      // on this button, so a press begun while waiting stays refused and one begun when available counts once.
      if (e.type === 'keydown' && e.repeat && b && root.contains(b)) {
        e.preventDefault();
        if (!(pressed && pressed.el === b)) pressed = { el: b, off: true };
        return;
      }
      pressed = null;
      if (!b || !root.contains(b)) return;
      // final review F3 (a05): a press that began while the button was unavailable never counts, even if it is
      // released after the re-arm. Enter and Space are recorded the same way.
      if (b.dataset.stillHolds) { pressed = { el: b, off: unavailable(b) !== null }; return; }
      if (!genuineAnswer(b)) return;
      flushParams(); // a slider change still waiting is committed before an answer is recorded
      pressed = { el: b, decision: b.dataset.decision || b.dataset.ack, hash: b.dataset.hash, choice: b.dataset.decide || 'ack', off: unavailable(b) !== null };
    }
    /**
     * final review F3: why a decision card button is shown unavailable, from state, or null when it may be pressed.
     * Any reason refuses the press in the handler: the camera flying, the card or its buttons moved less than the
     * re-arm time ago, the proposal re-arm, confirm the change first, needs review, state unknown, a closed proposal,
     * or the button itself showing disabled. Adjust and Cancel wait only for the motion and the closed proposal.
     */
    function unavailable(b) {
      const card = b.closest('[data-obj]');
      const did = b.dataset.decision || b.dataset.ack || b.dataset.stillHolds;
      const d = own(store.peek().decisions, did);
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'shown unavailable';
      checkMoves();
      if (flying()) return 'flying';
      if (!card || !stillFor(card.dataset.obj)) return 'moved';
      if (!d || !OPEN.includes(d.status)) return 'closed';
      const gated = b.dataset.decide === 'full' || b.dataset.decide === 'trial';
      const s = store.peek();
      if ((gated || b.dataset.ack || b.dataset.stillHolds) && !armedNow(d)) return 'proposal re-arm';
      if (gated && Array.isArray(own(s.marks, d.id)) && own(s.marks, d.id).length) return 'needs review';
      if (gated && ['replaying', 'disconnected'].includes(s.connection.state)) return 'state unknown';
      if (gated && d.needsAck && !d.acknowledged) return 'confirm first';
      return null;
    }
    function answer(t) {
      const p = pressed && pressed.el === t ? pressed : { decision: t.dataset.decision || t.dataset.ack, hash: t.dataset.hash, choice: t.dataset.decide || 'ack' };
      pressed = null;
      const card = () => decisionCardFor(p.decision);
      if (p.choice === 'ack') {
        if (dispatch({ op: 'acknowledge', decision: p.decision, configHash: p.hash }, t) !== null) {
          // design R4: focus to the status line (not to Run full, so a second Enter cannot approve).
          const st = card() && card().querySelector('.cl-status'); if (st) st.focus({ preventScroll: true });
        }
        return;
      }
      const known = own(store.peek().decisions, p.decision);
      const res = dispatch({ op: 'decide', decision: p.decision, choice: p.choice, configHash: p.hash }, t);
      if (res === null) {
        const now = own(store.peek().decisions, p.decision);
        if (known && (!OPEN.includes(now.status) || now.configHash !== p.hash)) showError('The proposal changed while you pressed. Nothing was approved. Read the new configuration.', t);
        return;
      }
      if (['full', 'trial'].includes(p.choice)) { const out = adapter.requestRun(p.decision); if (!out.ok) showError('Not started. ' + out.reason, t); }
      if (p.choice === 'adjust') { const first = root.querySelector('[data-param]'); if (first) first.focus(); return; }
      const st = card() && card().querySelector('.cl-status');
      if (st) { st.focus({ preventScroll: true }); revealRect(st.getBoundingClientRect(), false); }
    }

    /** design gate (a): an ask bound to the decision and to the correction it is about. It changes nothing in the gate. */
    function recheck(did, cid, el) {
      // the bridge adds a one line quote of the correction it names, so the text stays plain
      return send('Please recheck this proposal against my correction.', { decision: did, refs: [], ...(cid ? { correction: cid } : {}) }, el);
    }
    function send(text, extra, el) {
      const s = store.peek();
      const cmd = { op: 'ask', text, at: wall(), ...extra };
      if (local.anchor && !cmd.anchor) cmd.anchor = local.anchor;
      const id = dispatch(cmd, el);
      if (id !== null) {
        if (cmd.anchor) local.resume = cmd.anchor; local.anchor = null; adapter.deliver();
        clearTimeout(local.answerTimer);
        local.answerTimer = setTimeout(() => {
          const st = store.peek(); if (st.playback.answer !== 'awaiting' || st.playback.awaitMsg !== id) return;
          const qi = st.conversation.passages.findIndex((x) => x.msg === id);
          const next = st.conversation.passages.findIndex((x, i) => i > qi && x.role !== 'you');
          if (next > qi) { try { store.dispatch({ op: 'seek', position: next }, 'script'); } catch (e) { /* gone */ } }
        }, options.answerWaitMs ?? 4000);
      }
      void s; return id;
    }

    function onClick(e) {
      const t = e.target.closest('[data-decide],[data-ack],[data-review],[data-review-q],[data-jump-now],[data-read-stale],[data-dismiss-error],[data-accept],[data-dismiss-suggest],[data-view-live],[data-cancel-run],[data-act],[data-pb],[data-follow],[data-passage],[data-version],[data-reword],[data-goto-ref],[data-unselect],[data-setview],[data-mode],[data-live],[data-goback],[data-goback-return],[data-slower],[data-offer-send],[data-interrupt],[data-quick],[data-wrong],[data-correct-send],[data-correct-cancel],[data-answer],[data-resume],[data-show-ahead],[data-show-current],[data-scene-show],[data-attention],[data-chips-open],[data-goto-correction],[data-pills-open],[data-still-holds],[data-recheck],[data-ref]');
      if (!t || !root.contains(t)) return;
      if (t.tagName === 'A') e.preventDefault();
      // phone design view, variant R: with approvals elsewhere no decision, acknowledgement or still holds press counts,
      // whatever markup carries it, and a running run is not cancelled from here
      if (approvals() === 'elsewhere' && (t.dataset.decide || t.dataset.ack || t.dataset.stillHolds || t.dataset.cancelRun)) { pressed = null; return undefined; }
      if (t.dataset.stillHolds || t.dataset.recheck) {
        // design gate (a): only the block this shell rendered in the card that shows that decision counts, and only when
        // the card is still and the camera is not flying (review K1)
        const did = t.dataset.stillHolds || t.dataset.recheck;
        const box = t.parentElement; const card = box && box.closest('[data-obj]');
        if (!box || !box.classList.contains('cl-held') || !box.parentElement || !box.parentElement.classList.contains('cl-decision') || !card || decisionCardFor(did) !== card) return undefined;
        if (t.dataset.recheck) {
          const corr = own(store.peek().corrections || {}, t.dataset.correction);
          // the bridge adds a one line quote of the correction it names, so the text stays plain
          recheck(did, corr ? corr.id : null, t);
          return undefined;
        }
        // final review F3: the same state as the decision buttons, and a press that began unavailable never counts
        const early = pressed && pressed.el === t && pressed.off; pressed = null;
        if (early || unavailable(t) !== null) return undefined;
        if (dispatch({ op: 'revisit', correction: t.dataset.correction, decision: did, configHash: t.dataset.hash, verdict: 'kept' }, t) !== null) {
          announce('Noted. You checked it and it still holds. Nothing has started.');
          const st = card.querySelector('.cl-status'); if (st) st.focus({ preventScroll: true });
        }
        return undefined;
      }
      if (t.dataset.decide || t.dataset.ack) {
        // review K1: no answer counts while the camera is flying or in the re-arm time after the card moved.
        // final design review F3, final review F3: a waiting button stays focusable (aria-disabled), so this handler is the guard.
        // Every reason the button could be shown unavailable is checked here from state, and a press that began
        // while it was unavailable is refused even when released after the re-arm.
        if (!genuineAnswer(t)) { pressed = null; return undefined; }
        const p0 = pressed && pressed.el === t ? pressed : null;
        if (p0 && p0.off) { pressed = null; return undefined; }
        // The proposal under the button changed between press and release: answer() reports it, and the store refuses
        // the old one. If the pressed proposal is somehow still open with that hash, the press is refused here instead.
        const moved = p0 && (p0.decision !== (t.dataset.decision || t.dataset.ack) || p0.hash !== t.dataset.hash);
        const old = moved ? own(store.peek().decisions, p0.decision) : null;
        if (moved ? !!(old && OPEN.includes(old.status) && old.configHash === p0.hash) : unavailable(t) !== null) { pressed = null; return undefined; }
        return answer(t);
      }
      if (t.dataset.review) { const ws = hub ? hub.list().find((w) => w.label === t.dataset.reviewWs) : api; if (ws) ws.revealDecision(t.dataset.review); return; }
      if (t.dataset.reviewQ) { const ws = hub ? hub.list().find((w) => w.label === t.dataset.reviewQ) : api; if (ws) ws.reveal(); return; }
      if (t.hasAttribute('data-jump-now') || t.hasAttribute('data-live')) {
        const n = store.peek().conversation.passages.length;
        if (n) { userMoved = true; dispatch({ op: 'seek', position: n - 1 }, t); dispatch({ op: 'follow' }, t); }
        if (space) space.follow(true);
        convo.classList.remove('is-tucked'); return;
      }
      if (t.dataset.readStale) return void dispatch({ op: 'read', passage: t.dataset.readStale }, t);
      if (t.hasAttribute('data-dismiss-error')) { clearError(); return; }
      if (t.dataset.accept) return void dispatch({ op: 'select', ids: [t.dataset.accept], mode: 'add' }, t);
      if (t.dataset.dismissSuggest) return void dispatch({ op: 'suggest', ids: store.peek().suggestions.filter((r) => r !== t.dataset.dismissSuggest) }, t);
      if (t.dataset.viewLive) return void dispatch({ op: 'view', id: t.dataset.viewTarget || t.closest('[data-obj]').dataset.obj, props: { run: t.dataset.viewLive, frame: null } }, t);
      if (t.dataset.cancelRun) { const r = adapter.cancel(t.dataset.cancelRun); if (!r.ok) showError(r.reason, t); return; }
      if (t.dataset.setview && t.dataset.viewTarget) {
        let props; try { props = JSON.parse(t.dataset.setview); } catch (err) { return showError('Bad view arguments', t); }
        if (dispatch({ op: 'view', id: t.dataset.viewTarget, props }, t) !== null) { queue.flush(true); userMoved = true; setTimeout(revealCue, 50); }
        return;
      }
      if (t.dataset.act) { let args = {}; try { args = t.dataset.args ? JSON.parse(t.dataset.args) : {}; } catch (err) { return showError('Bad action arguments', t); } return void dispatch({ op: 'invoke', id: t.closest('[data-obj]').dataset.obj, action: t.dataset.act, args }, t); }
      if (t.dataset.pb) {
        const s = store.peek();
        if (t.dataset.pb === 'toggle') { local.beatStarted = nowMs(); if (!s.playback.playing && space) space.follow(true); return void dispatch({ op: s.playback.playing ? 'pause' : 'play' }, t); }
        return beatStep(t.dataset.pb === 'next' ? 1 : -1, t);
      }
      if (t.dataset.mode) { const m = t.dataset.mode; const v = !store.peek().prefs[m]; dispatch({ op: 'prefs', [m]: v }, t); if (m === 'hold' && !v) { queue.coalesce(); queue.kick(); } return; }
      if (t.hasAttribute('data-pills-open')) { local.pillsOpen = true; renderStagePill(); const b = stagepill.querySelector('button'); if (b) b.focus(); return; }
      if (t.hasAttribute('data-goback')) {
        const s = store.peek(); if (!local.goBackFrom) local.goBackFrom = { position: s.playback.position, beat: s.playback.beat || 0, follow: s.reading.follow };
        if (s.playback.playing) dispatch({ op: 'pause' }, t);
        beatStep(-1, t); render(); return;
      }
      if (t.hasAttribute('data-goback-return')) { const g = local.goBackFrom; local.goBackFrom = null; if (g) { userMoved = true; dispatch({ op: 'seek', position: g.position, beat: g.beat }, t); if (g.follow) dispatch({ op: 'follow' }, t); } render(); return; }
      if (t.hasAttribute('data-slower')) {
        const s = store.peek(); const pid = s.conversation.passages[s.playback.position] && s.conversation.passages[s.playback.position].id;
        if (s.prefs.speed > 0.75) { local.slowerAt = pid; dispatch({ op: 'prefs', speed: 0.75 }, t); local.beatStarted = nowMs(); }
        else if (local.slowerAt === pid) { local.offer = pid; dispatch({ op: 'read', passage: pid }, t); }
        else { local.slowerAt = pid; dispatch({ op: 'prefs', speed: 1 }, t); }
        render(); return;
      }
      if (t.dataset.offerSend) { local.offer = null; send('Please break this into smaller steps.', { kind: 'reword', style: 'smaller_steps', about: t.dataset.offerSend }, t); return; }
      if (t.hasAttribute('data-interrupt')) { const text = textarea.value.trim() || 'Interrupt. Please stop after your current step.'; if (send(text, { kind: 'interrupt' }, t) !== null) textarea.value = ''; return; }
      if (t.dataset.quick) { send(t.dataset.quick === 'why' ? 'Why?' : 'Show me.', { kind: 'ask', intent: t.dataset.quick }, t); textarea.focus(); return; }
      if (t.dataset.wrong) { local.correcting = t.dataset.wrong; const s = store.peek(); if (s.conversation.passages.some((p) => p.id === t.dataset.wrong)) dispatch({ op: 'read', passage: t.dataset.wrong }, t); render(); const inp = root.querySelector('[data-correct-text]'); if (inp) inp.focus(); return; }
      if (t.dataset.correctSend) { const inp = root.querySelector('[data-correct-text]'); const text = inp ? inp.value.trim() : ''; const r = dispatch({ op: 'correct', target: t.dataset.correctSend, text, at: wall() }, t); if (r !== null) { local.correcting = null; adapter.deliver(); render(); } return; }
      if (t.hasAttribute('data-correct-cancel')) { local.correcting = null; render(); return; }
      if (t.dataset.answer) {
        const qid = t.dataset.answer; const opt = root.querySelector(`[data-qopt="${cssKey(qid)}"]:checked`); const txt = root.querySelector(`[data-qtext="${cssKey(qid)}"]`);
        const cmd = { op: 'answer', question: qid, at: wall() }; if (opt) cmd.key = opt.value; if (txt && txt.value.trim()) cmd.text = txt.value.trim();
        if (dispatch(cmd, t) !== null) { adapter.deliver(); announce('Answer sent.'); textarea.focus(); }
        return;
      }
      if (t.hasAttribute('data-resume')) { const a = local.resume; local.resume = null; if (a) { userMoved = true; dispatch({ op: 'seek', position: Math.max(0, store.peek().conversation.passages.findIndex((p) => p.id === a.passage)), beat: a.beat }, t); dispatch({ op: 'follow' }, t); dispatch({ op: 'play' }, t); } render(); return; }
      if (t.hasAttribute('data-show-ahead')) { local.showAhead = true; render(); return; }
      if (t.dataset.showCurrent) { local.showCurrent.add(t.dataset.showCurrent); cards.forEach((c) => { c.sig = null; }); render(); return; }
      if (t.hasAttribute('data-scene-show')) { queue.flush(true); return; }
      if (t.hasAttribute('data-attention')) { const a = local.attention; local.attention = null; if (a) a.apply(); renderStagePill(); return; }
      if (t.hasAttribute('data-chips-open')) { local.chipsOpen = !local.chipsOpen; render(); return; }
      if (t.dataset.gotoCorrection) { const c = own(store.peek().corrections, t.dataset.gotoCorrection); if (c) showError(`You corrected this: ${c.text}`, t); return; }
      if (t.hasAttribute('data-follow')) { userMoved = true; dispatch({ op: 'follow' }, t); if (space) space.follow(true); convo.classList.remove('is-tucked'); return; }
      if (t.dataset.passage) return void dispatch({ op: 'read', passage: t.dataset.passage }, t);
      if (t.dataset.version) return void dispatch({ op: 'showVersion', passage: t.dataset.passageOf, index: Number(t.dataset.version) }, t);
      if (t.dataset.reword) {
        // design B3 and S-05: an existing wording shows at once and sends nothing; a new one is a sent request.
        const pid = t.dataset.passageOf; const kind = t.dataset.reword; const p = store.peek().conversation.passages.find((x) => x.id === pid);
        const idx = p ? p.versions.findIndex((v) => v.kind === kind) : -1;
        if (idx >= 0) return void dispatch({ op: 'showVersion', passage: pid, index: idx }, t);
        if (p && p.alternatives && typeof p.alternatives[kind] === 'string') { try { adapter.reword(pid, kind); } catch (err) { showError(err.message, t); } return; }
        send(`Please reword passage ${store.peek().conversation.passages.indexOf(p) + 1}: ${kind === 'plain' ? 'more plainly' : kind === 'expand' ? 'in more detail' : kind === 'math' ? 'with the math' : 'connected to the code'}.`, { kind: 'reword', style: kind, about: pid }, t);
        return;
      }
      if (t.dataset.gotoRef) { dispatch({ op: 'select', ids: [t.dataset.gotoRef] }, t); const card = cards.get(t.dataset.gotoRef.split('#')[0]); if (space) space.showPlace(t.dataset.gotoRef.split('#')[0], { part: t.dataset.gotoRef.split('#')[1] || null }); if (card) revealRect(card.el.getBoundingClientRect(), false); return; }
      if (t.dataset.unselect) return void dispatch({ op: 'select', ids: [t.dataset.unselect], mode: 'toggle' }, t);
      if (t.dataset.ref) { if (drag && drag.moved) return; selectRef(t.dataset.ref, e.shiftKey || e.ctrlKey || e.metaKey, t); }
    }
    // Parameter sliders: keyboard steps are coalesced into one change after a short pause (design R5).
    const paramTimers = new Map();
    function flushParams() { for (const [el, tm] of paramTimers) { clearTimeout(tm); paramTimers.delete(el); commitParam(el); } }
    function commitParam(t) {
      delete t.dataset.dirty; const objId = t.closest('[data-obj]').dataset.obj; const p = C.getSpec(store.peek().objects[objId].type).params[t.dataset.param];
      dispatch({ op: 'set', id: objId, param: t.dataset.param, value: p.kind === 'enum' ? t.value : Number(t.value) }, t);
    }
    function onChange(e) {
      const t = e.target;
      if (t.dataset.param) {
        if (t.type !== 'range') return commitParam(t);
        if (paramTimers.has(t)) clearTimeout(paramTimers.get(t));
        paramTimers.set(t, setTimeout(() => { paramTimers.delete(t); commitParam(t); }, 400));
      }
      if (t.dataset.keysOn !== undefined) local.keysOn = t.checked;
    }
    function onInput(e) {
      const t = e.target;
      if (t.dataset.param) { t.dataset.dirty = '1'; const o = t.parentElement.querySelector('output'); if (o && t.type === 'range') o.textContent = t.value; }
      if (t.dataset.viewFrame) dispatch({ op: 'view', id: t.dataset.viewTarget || t.closest('[data-obj]').dataset.obj, props: { run: t.dataset.viewFrame, frame: Number(t.value) } }, t);
      if (t === scrub) { userMoved = true; dispatch({ op: 'seek', position: Number(t.value) }, t); }
      if (t === textarea && textarea.value.length === 1) {
        // design B5: typing while a passage plays pauses it at the current beat and anchors the message there.
        const s = store.peek(); const p = s.conversation.passages[s.playback.position];
        if (s.playback.playing && p) { dispatch({ op: 'pause' }, t); local.anchor = { passage: p.id, beat: s.playback.beat || 0 }; }
      }
    }

    function onKey(e) {
      const t = e.target;
      if (t.matches && t.matches('[data-ref][role="button"]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectRef(t.dataset.ref, e.shiftKey, t); return; }
      if (t === textarea && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); return; }
      if (t === lyrics && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) dispatch({ op: 'unfollow' }, t);
      if (t.closest && t.closest('.cl-scene') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        // Arrow keys move across the scene's selectable parts.
        const all = [...stage.querySelectorAll('.cl-scene [data-ref][tabindex]')]; const i = all.indexOf(t.closest('[data-ref]'));
        if (i >= 0) { e.preventDefault(); const n = all[(i + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : all.length - 1)) % all.length]; n.focus(); }
        return;
      }
      shortcut(e);
    }
    /** Single key shortcuts act only with focus inside this workspace and the setting on (design finding 9). */
    function shortcut(e) {
      const t = e.target;
      if (!visible() || !root.contains(t)) return;
      if (e.key === 'Escape') { if (store.peek().selection.length) { e.preventDefault(); dispatch({ op: 'select', ids: [] }); } return; }
      if (typing(t) || e.ctrlKey || e.metaKey || e.altKey || !local.keysOn) return;
      const k = e.key;
      if (k === '/') { e.preventDefault(); textarea.focus(); }
      else if (k === '[') { e.preventDefault(); readStep(-1); }
      else if (k === ']') { e.preventDefault(); readStep(1); }
      else if (k === 'c' || k === 'l') { e.preventDefault(); const n = store.peek().conversation.passages.length; if (k === 'l' && n) dispatch({ op: 'seek', position: n - 1 }); dispatch({ op: 'follow' }); if (space) space.follow(true); }
      else if (k === 'p') { e.preventDefault(); local.beatStarted = nowMs(); if (!store.peek().playback.playing && space) space.follow(true); dispatch({ op: store.peek().playback.playing ? 'pause' : 'play' }); }
      else if (k === 'j') { e.preventDefault(); beatStep(1, t); }
      else if (k === 'k') { e.preventDefault(); beatStep(-1, t); }
      else if (k === 'q') { e.preventDefault(); dispatch({ op: 'prefs', quiet: !store.peek().prefs.quiet }); }
      else if (k === 'h') { e.preventDefault(); const v = !store.peek().prefs.hold; dispatch({ op: 'prefs', hold: v }); if (!v) { queue.coalesce(); queue.kick(); } }
      else if (space && space.isMap() && ['+', '=', '-', '0', 'f'].includes(k)) { e.preventDefault(); space.key(k); }
    }

    function onSubmit(e) {
      e.preventDefault(); const text = textarea.value.trim(); if (!text) return;
      if (send(text, space && space.askExtra ? space.askExtra() : {}, textarea) !== null) textarea.value = '';
    }

    const detach = () => { if (store.peek().reading.follow) dispatch({ op: 'unfollow' }); };
    function onDown(e) { drag = null; void e; }
    const enterStage = () => { pointerInStage = true; };
    const leaveStage = () => { pointerInStage = false; intent.card = false; intent.partAt = null; intent.hoverRef = false; clearTimeout(intent.dwell); queue.kick(); renderStagePill(); };
    const overSpace = (e) => {
      const was = pointerHolds(); const el = e.target.closest ? e.target : null;
      intent.card = !!(el && el.closest('.cl-type-decision'));
      const part = !intent.card && el && !el.closest('.sk-hud, .sk-tools, button, [role="slider"], summary, a[href], input, select, textarea') && el.closest('[data-ref]');
      if (!part) { intent.partAt = null; clearTimeout(intent.dwell); }
      else if (intent.partAt === null) { intent.partAt = nowMs(); clearTimeout(intent.dwell); intent.dwell = setTimeout(() => renderStagePill(), PART_DWELL + 5); }
      intent.hoverRef = intent.card || !!part; pointerInStage = true;
      if (was !== pointerHolds()) { if (was) queue.kick(); renderStagePill(); }
    };
    const intentEvent = () => noteIntent();
    const onFocusOut = () => setTimeout(() => { if (!spaceEl().contains(document.activeElement)) queue.kick(); }, 0);

    if (C.space) space = C.space.mount({ root, store, queue, slots, stage, convo, form, stagepill, nowlane, lyrics, cards, E, skin, timeScale, quiet, held, visible,
      attending: () => attending(), moved: () => onAnyScroll(), noteIntent, nowMs, announce, render: () => render(), renderStagePill: () => renderStagePill(), isLive,
      runKind, title: options.title || label, adapterEl, recheck, send: (text, extra, el) => send(text, extra || {}, el),
      /** The phone composer closed: the line he was on gets its full time again and the waiting scene changes go on. */
      release: () => { local.beatStarted = nowMs(); queue.kick(); render(); },
      /** The other workspaces on this page, for the phone's workspace switch. */
      workspaces: () => (hub ? hub.list().filter((w) => w.el !== root) : []) });
    const spaceRoot = space ? space.el : stage;
    // review K1: the map's buttons (the HUD over it) count for a resting pointer, so hover is watched on the whole space
    const hoverRoot = space ? space.el.closest('.sk-space') || spaceRoot : stage;
    const handlers = [[root, 'click', onClick], [root, 'change', onChange], [root, 'input', onInput], [root, 'keydown', onKey], [form, 'submit', onSubmit],
      [lyrics, 'wheel', detach], [lyrics, 'touchmove', detach], [root, 'pointerdown', onDown], [stage, 'pointerenter', enterStage], [stage, 'pointerleave', leaveStage], [stage, 'focusout', onFocusOut],
      [hoverRoot, 'pointermove', overSpace], [hoverRoot, 'pointerleave', leaveStage], [spaceRoot, 'wheel', intentEvent], [spaceRoot, 'pointerdown', intentEvent], [spaceRoot, 'focusout', onFocusOut]];
    root.addEventListener('pointerdown', notePress, true); root.addEventListener('keydown', notePress, true);
    document.addEventListener('scroll', onAnyScroll, { capture: true, passive: true }); global.addEventListener('resize', onAnyScroll);
    handlers.forEach(([el, ev, fn]) => el.addEventListener(ev, fn, ev === 'wheel' || ev === 'touchmove' ? { passive: true } : undefined));
    // Also fires when a hidden tab becomes visible (its size goes from 0), which starts any waiting re-arm.
    const ro = global.ResizeObserver ? new ResizeObserver(() => {
      const l = root.clientWidth < 900 ? 'narrow' : 'wide';
      const waiting = [...arm.values()].some((a) => a.hidden);
      if (root.clientWidth && (l !== local.layout || waiting)) { local.layout = l; render(); }
    }) : null;
    if (ro) ro.observe(root);
    local.layout = root.clientWidth && root.clientWidth < 900 ? 'narrow' : 'wide';

    const api = {
      store, adapter, el: root, label,
      reveal() { if (options.reveal) options.reveal(api); syncLayout(); for (const a of arm.values()) if (a.at !== -Infinity) a.at = nowMs(); render(); },
      revealDecision,
      sceneLog: () => sceneLog.slice(), queueLog: () => queue.log(),
      /** The places on the map, in visiting order: { key, ref, x, y, w, h, label, reached, parts } (ENGINE.md section 8). */
      places: () => (space ? space.places() : []),
      /** The map's camera and Follow state, for tests and an accessible summary. */
      camera: () => (space ? space.state() : null),
      attending: () => attending(),
      /** The scene as shown now: what Go back restores and what tests compare. */
      snapshot: () => { const s = store.peek(); return { position: s.playback.position, beat: s.playback.beat || 0, key: shown && shown.key, cues: shown ? JSON.parse(shown.json || JSON.stringify(shown.cues)) : null, versions: Object.fromEntries(s.order.map((id) => [id, s.objects[id].version])) }; },
      timing: { beatMs: (beat, pace, speed) => E.beatMs(beat, pace, speed) * timeScale },
      /** A level 3 event the renderer itself reacts to, without a model call. apply() runs now, or when the person asks. */
      attention(text, apply) {
        announce(text);
        if (attending() || held()) { local.attention = { text, apply }; renderStagePill(); } else apply();
      },
      destroy() {
        unsub(); if (unhub) unhub(); if (timer) clearInterval(timer); if (clockTimer) clearTimeout(clockTimer); armTimers.forEach((x) => clearTimeout(x)); adapter.destroy(); if (ro) ro.disconnect();
        clearTimeout(intent.timer); clearTimeout(intent.dwell); clearTimeout(local.answerTimer); if (space) space.destroy();
        document.removeEventListener('scroll', onAnyScroll, { capture: true }); global.removeEventListener('resize', onAnyScroll); clearTimeout(moveTimer); if (moveRaf) cancelAnimationFrame(moveRaf);
        root.removeEventListener('pointerdown', notePress, true); root.removeEventListener('keydown', notePress, true);
        handlers.forEach(([el, ev, fn]) => el.removeEventListener(ev, fn)); root.innerHTML = '';
      }
    };
    const unsub = store.subscribe(render);
    const unhub = hub ? hub.subscribe(renderNotices) : null;
    if (hub) hub.register(api);
    render();
    return api;
  }

  C.mountWorkspace = mountWorkspace;
  C.createHub = createHub;
})(typeof window !== 'undefined' ? window : globalThis);
