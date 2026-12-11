/* Clarity shell v0.2.1
 * Composes a stable composer, a karaoke-style navigable explanation, and a canvas of components
 * over ONE store. Every human control dispatches the same commands an agent would.
 * Only objects whose inputs changed are re-rendered; focus and scroll survive updates.
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  const OPEN = ['pending', 'adjusting'];
  let uidCounter = 0;
  const reduced = () => !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const typing = (el) => el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['range', 'button', 'checkbox'].includes(el.type)) || el.isContentEditable);
  const nowMs = () => (global.performance ? global.performance.now() : Date.now());
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const cssKey = (k) => (global.CSS && global.CSS.escape ? global.CSS.escape(k) : String(k).replace(/["\\]/g, '\\$&'));

  /**
   * A page hub joins several workspaces: one page-level live region, so a hidden workspace can still speak,
   * and a shared list of open decisions and active runs for the decision strip and tab labels.
   */
  function createHub() {
    const live = document.createElement('div');
    live.className = 'clarity-live'; live.setAttribute('aria-live', 'polite'); live.setAttribute('data-page-announce', '');
    document.body.appendChild(live);
    const spaces = []; const subs = new Set();
    let pending = null;
    const notify = () => { if (pending) return; pending = Promise.resolve().then(() => { pending = null; subs.forEach((fn) => fn()); }); };
    return {
      el: live,
      register(ws) { spaces.push(ws); ws.store.subscribe(notify); notify(); },
      list: () => spaces.slice(),
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      announce(text) { live.textContent = ''; setTimeout(() => { live.textContent = text; }, 30); },
      /** Open decisions and active runs of every workspace, for strips and tab labels. */
      status() {
        return spaces.map((ws) => {
          const s = ws.store.peek();
          const open = s.decisionOrder.map((id) => s.decisions[id]).filter((d) => OPEN.includes(d.status));
          const runs = s.execution.order.map((id) => s.execution.runs[id]).filter((r) => ['running', 'cancelling'].includes(r.status));
          return { ws, open, runs, live: ws.adapter.live === true };
        });
      }
    };
  }

  /**
   * Mount a workspace. options: { store, adapter, title, subtitle, kicker, label, playbackMs, rearmMs, hub, reveal }
   * Returns { store, adapter, el, label, reveal(), revealDecision(id), destroy() }.
   */
  function mountWorkspace(target, options) {
    const root = typeof target === 'string' ? document.querySelector(target) : target;
    if (!root) throw Error('Mount target not found');
    const { store, adapter, hub } = options;
    const uid = 'cl' + (++uidCounter);
    const playbackMs = options.playbackMs || 2600;
    const rearmMs = options.rearmMs ?? 1000; // decide buttons stay off this long after the shown proposal changes
    const isLive = adapter.live === true;
    const label = options.label || options.title || 'Workspace';

    root.classList.add('clarity-root');
    root.innerHTML = `
      <header class="cl-mast">
        <div><div class="cl-eyebrow">${esc(options.kicker || 'Workspace')}</div><h2 class="cl-title">${esc(options.title)}</h2><p class="cl-subtitle">${esc(options.subtitle || '')}</p></div>
        <p class="cl-adapter" role="note"><span class="cl-tag cl-tag-mock">${esc(adapter.kind)}</span> ${esc(adapter.label)}. Scripted replies, not a Claude session. No real computation runs.</p>
      </header>
      <div class="cl-main">
        <section class="cl-convo is-following" aria-label="Explanation">
          <div class="cl-bar" role="toolbar" aria-label="Explanation playback">
            <button data-pb="prev" data-key="pb-prev" aria-label="Previous passage">&#8592;</button>
            <button data-pb="toggle" data-key="pb-toggle" class="cl-primary">Play</button>
            <button data-pb="next" data-key="pb-next" aria-label="Next passage">&#8594;</button>
            <span class="cl-pos" aria-live="off"></span>
          </div>
          <div class="cl-lyrics" tabindex="0" role="region" aria-label="Explanation passages. Scrolls on its own."><ol class="cl-plist"></ol></div>
          <div class="cl-followbar"></div>
          <aside class="cl-detail" aria-label="Passage detail"></aside>
        </section>
        <section class="cl-canvas" aria-label="Canvas"></section>
      </div>
      <form class="cl-composer" autocomplete="off">
        <div class="cl-notices"></div>
        <div class="cl-compose-row">
          <label class="cl-sr" for="${uid}-msg">Message</label>
          <textarea id="${uid}-msg" rows="1" placeholder="Ask about the selection. Enter sends, Shift and Enter adds a line."></textarea>
          <button type="submit" class="cl-primary">Send</button>
        </div>
        <div class="cl-meta">
          <div class="cl-attach" aria-label="Attached references"></div>
          <details class="cl-outbox"><summary>Exactly what was sent</summary><pre aria-label="Last message sent to the adapter"></pre></details>
          <details class="cl-keyhelp"><summary>Keys</summary><p><kbd>/</kbd> message, <kbd>[</kbd> <kbd>]</kbd> read back or forward, <kbd>c</kbd> return to current, <kbd>p</kbd> play or pause, <kbd>Esc</kbd> clear selection</p></details>
        </div>
      </form>
      <div class="cl-sr" aria-live="polite" data-announce></div>`;

    const $ = (s) => root.querySelector(s);
    const lyrics = $('.cl-lyrics'), plist = $('.cl-plist'), canvas = $('.cl-canvas'), detail = $('.cl-detail'), convo = $('.cl-convo');
    const followbar = $('.cl-followbar'), pos = $('.cl-pos'), toggle = $('[data-pb="toggle"]');
    const form = $('.cl-composer'), textarea = form.querySelector('textarea'), attach = $('.cl-attach'), outPre = $('.cl-outbox pre');
    const notices = $('.cl-notices');
    const announcer = $('[data-announce]');
    const cards = new Map(); const pitems = new Map();
    const armed = new Map(); const armTimers = new Map();
    let timer = null; let lastScrollKey = ''; let pointerInCanvas = false;
    let seen = null; // what has already been announced
    let pressed = null; // the decision button as it was when the human pressed it
    let errorState = null; const errorEl = document.createElement('p');
    errorEl.className = 'cl-error'; errorEl.setAttribute('role', 'alert'); errorEl.setAttribute('data-err', '');

    const visible = () => !!root.offsetParent || getComputedStyle(root).position === 'fixed';

    // ------------------------------------------------------- dispatch, errors, speech
    /** Dispatch a human command. Errors are shown beside the control that caused them. */
    const dispatch = (cmd, originEl) => {
      try { const r = store.dispatch(cmd, 'human'); clearError(); return r; } catch (e) { showError(e.message, originEl); return null; }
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
      placeError();
      announce(text);
    }
    function clearError() { if (!errorState) return; errorState = null; errorEl.remove(); }
    /** Put the error after the block holding the control that failed. Re-run after every render. */
    function placeError() {
      errorEl.remove(); if (!errorState) return;
      let scope = form; let anchor = null;
      if (errorState.card && cards.get(errorState.card)) scope = cards.get(errorState.card).el;
      else if (errorState.inDetail) scope = detail;
      if (errorState.key) anchor = scope.querySelector(`[data-key="${cssKey(errorState.key)}"]`);
      const block = anchor ? anchor.closest('.cl-choices, .cl-ackrow, .cl-param, .cl-scrub, .cl-actions, .cl-rewords, .cl-versions, .cl-cardhead') || anchor : null;
      if (block && scope !== form) block.insertAdjacentElement('afterend', errorEl);
      else if (scope !== form) scope.appendChild(errorEl);
      else notices.insertAdjacentElement('afterend', errorEl);
    }

    // ------------------------------------------------------------ render
    function armedFor(cardId, d) {
      const key = d ? d.id + '|' + d.configHash : '';
      const prev = armed.get(cardId);
      if (!prev) { armed.set(cardId, { key, at: -Infinity }); return true; }
      if (prev.key !== key) { prev.key = key; prev.at = nowMs(); }
      const left = prev.at + rearmMs - nowMs();
      if (left <= 0) return true;
      if (!armTimers.has(cardId)) armTimers.set(cardId, setTimeout(() => { armTimers.delete(cardId); render(); }, left + 5));
      return false;
    }

    function ctxFor(s, obj) {
      const sp = C.getSpec(obj.type);
      const cur = s.conversation.passages[s.playback.position];
      const selection = s.selection.filter((r) => r.split('#')[0] === obj.id);
      const runs = s.execution.order.map((r) => s.execution.runs[r]).filter((r) => r.target === obj.id);
      let decision = null;
      if (obj.type === 'decision') { const ids = s.decisionOrder.filter((id) => s.decisions[id].target === obj.props.target); decision = ids.length ? s.decisions[ids[ids.length - 1]] : null; }
      const isArmed = obj.type === 'decision' ? armedFor(obj.id, decision && OPEN.includes(decision.status) ? decision : null) : true;
      const ctx = { obj, uid: `${uid}-${obj.id.replace(/[^\w-]/g, '_')}`, selection, cue: cur && cur.cue ? own(cur.cue, obj.id) || null : null, view: own(s.view, obj.id) || null,
        runs, decision, state: s, spec: sp, armed: isArmed, live: isLive };
      const gatedBy = (id) => s.decisionOrder.filter((x) => s.decisions[x].target === id).map((x) => [x, s.decisions[x].status, s.decisions[x].configHash, !!s.decisions[x].acknowledged]);
      const sig = JSON.stringify([obj.rev, obj.version, selection, ctx.cue, ctx.view, s.focus === obj.id, runs.map((r) => [r.id, r.status, r.frames.length]), decision, isArmed,
        sp.decision ? gatedBy(obj.id) : null,
        decision ? gatedBy(obj.props.target) : null,
        obj.type === 'decision' && own(s.objects, obj.props.target) ? s.objects[obj.props.target].rev : null]);
      return { ctx, sig };
    }

    /** Minimal DOM morph: elements persist across updates, so focus, pointer capture and scroll survive.
     *  Nodes are matched by position, tag and data-key. A control the user is changing keeps its value. */
    function morph(from, to) {
      const fc = [...from.childNodes], tc = [...to.childNodes];
      tc.forEach((t, i) => {
        const f = fc[i];
        if (!f) { from.appendChild(t); return; }
        if (f.nodeType !== t.nodeType || f.nodeName !== t.nodeName || (f.nodeType === 1 && f.getAttribute('data-key') !== t.getAttribute('data-key'))) { from.replaceChild(t, f); return; }
        if (f.nodeType !== 1) { if (f.nodeValue !== t.nodeValue) f.nodeValue = t.nodeValue; return; }
        const holding = f === document.activeElement && f.getAttribute('data-dirty') === '1';
        if (holding) t.setAttribute('data-dirty', '1');
        for (const a of [...f.attributes]) if (!t.hasAttribute(a.name)) f.removeAttribute(a.name);
        for (const a of [...t.attributes]) if (f.getAttribute(a.name) !== a.value) f.setAttribute(a.name, a.value);
        morph(f, t);
        if ((f.tagName === 'INPUT' || f.tagName === 'SELECT') && !holding && f.value !== t.value) f.value = t.value;
      });
      for (let i = fc.length - 1; i >= tc.length; i--) fc[i].remove();
    }
    function swapBody(body, html) { const tpl = document.createElement('div'); tpl.innerHTML = html; morph(body, tpl); }

    function renderCanvas(s) {
      for (const [id, c] of cards) if (!own(s.objects, id)) { c.el.remove(); cards.delete(id); }
      s.order.forEach((id, index) => {
        const obj = s.objects[id]; const { ctx, sig } = ctxFor(s, obj);
        let c = cards.get(id);
        if (!c) {
          const el = document.createElement('article');
          el.className = 'cl-card'; el.dataset.obj = id;
          el.innerHTML = `<header class="cl-cardhead"><span class="cl-cardtitle" data-ref="${esc(id)}" data-key="${esc(id)}" tabindex="0" role="button" aria-pressed="false"></span><span class="cl-id"></span></header><div class="cl-body"></div>`;
          c = { el, sig: null }; cards.set(id, c);
        }
        if (canvas.children[index] !== c.el) canvas.insertBefore(c.el, canvas.children[index] || null);
        if (c.sig === sig) return;
        c.sig = sig;
        c.el.className = `cl-card cl-type-${obj.type} ${obj.props.wide ? 'is-wide' : ''} ${s.focus === id ? 'is-focused' : ''} ${s.selection.includes(id) ? 'is-selected' : ''}`;
        const title = c.el.querySelector('.cl-cardtitle');
        title.textContent = obj.props.title || ctx.spec.title; title.setAttribute('aria-pressed', String(s.selection.includes(id)));
        title.setAttribute('aria-label', `${obj.props.title || ctx.spec.title}. Select to attach to your next message.`);
        c.el.querySelector('.cl-id').textContent = `${id} · v${obj.version}`;
        try { swapBody(c.el.querySelector('.cl-body'), ctx.spec.render(ctx)); }
        catch (e) { c.el.querySelector('.cl-body').innerHTML = `<p class="cl-error">Render error: ${esc(e.message)}</p>`; }
      });
    }

    function passageText(p) { return p.versions[p.shown].text; }
    const fromOutside = (src) => src === 'agent' || src === 'adapter';
    const replyWord = isLive ? 'reply' : 'MOCK reply';
    /** Where the reader's eyes are: the current passage when following, otherwise the passage being read. */
    function viewIndex(s) {
      const ps = s.conversation.passages;
      return s.reading.follow ? s.playback.position : ps.findIndex((p) => p.id === s.reading.passage);
    }

    function renderConversation(s) {
      const ps = s.conversation.passages; const cur = s.playback.position;
      const readId = s.reading.follow ? (ps[cur] && ps[cur].id) : s.reading.passage;
      ps.forEach((p, i) => {
        const v = p.versions[p.shown];
        const cls = ['cl-p', `is-${p.role}`, i === cur ? 'is-current' : i < cur ? 'is-past' : 'is-ahead', p.id === readId && !s.reading.follow ? 'is-reading' : ''].join(' ');
        // MOCK comes from the mounted adapter, never from a field the sender controls.
        const mock = !isLive && (fromOutside(p.source) || fromOutside(v.source));
        const sig = JSON.stringify([cls, p.shown, p.versions.length, mock]);
        let it = pitems.get(p.id);
        if (!it) { const li = document.createElement('li'); plist.appendChild(li); it = { li, sig: null }; pitems.set(p.id, it); }
        if (it.sig === sig) return; it.sig = sig;
        it.li.className = cls; it.li.dataset.passageId = p.id;
        const tags = `${mock ? '<span class="cl-tag cl-tag-mock">MOCK</span>' : ''}${p.role === 'you' ? '<span class="cl-tag">You</span>' : ''}${v.kind !== 'original' ? `<span class="cl-tag">${esc(v.kind === 'plain' ? 'reworded' : v.kind === 'expand' ? 'expanded' : 'edited')}</span>` : ''}`;
        swapBody(it.li, `<button class="cl-pbtn" data-passage="${esc(p.id)}" data-key="p-${esc(p.id)}" ${i === cur ? 'aria-current="step"' : ''}>${tags ? `<span class="cl-ptags">${tags}</span>` : ''}${esc(v.text)}</button>`);
      });
      pos.textContent = ps.length ? `Passage ${cur + 1} of ${ps.length}` : 'No passages yet';
      toggle.textContent = s.playback.playing ? 'Pause' : 'Play'; toggle.setAttribute('aria-pressed', String(s.playback.playing));
      root.querySelector('[data-pb="prev"]').disabled = cur <= 0; root.querySelector('[data-pb="next"]').disabled = cur >= ps.length - 1;
      convo.classList.toggle('is-following', s.reading.follow);
      // Reading position vs current passage, and one quiet note for passages written about earlier versions
      const readIdx = ps.findIndex((p) => p.id === readId);
      const stale = ps.filter((p) => C.staleOf(s, p).length);
      const staleNote = stale.length ? ` <span class="cl-quiet">${plural(stale.length, 'passage was', 'passages were')} written about an earlier version.</span> <button data-read-stale="${esc(stale[0].id)}" data-key="read-stale" class="cl-linkish">Show</button>` : '';
      let fb;
      if (s.reading.follow) fb = `<span class="cl-muted">Following the current passage.</span>${staleNote}`;
      else {
        const ahead = Math.max(0, ps.length - 1 - Math.max(readIdx, 0));
        fb = `<button data-follow data-key="follow" class="cl-primary">Return to current${ahead ? ` · ${ahead} later` : ''}</button> <span class="cl-muted">You are reading passage ${readIdx + 1}. Playback and any run continue.</span>${staleNote}`;
      }
      if (followbar.dataset.sig !== fb) { followbar.dataset.sig = fb; swapBody(followbar, fb); }
      const scrollKey = `${cur}|${ps.length}|${s.reading.follow}`;
      const moved = scrollKey !== lastScrollKey && s.reading.follow;
      if (moved) {
        const el = plist.children[cur];
        if (el) {
          // Measure against the list itself; offsetTop depends on which ancestor is positioned at this screen width.
          // The current passage sits a third of the way down, or higher if it is tall, so all of it shows.
          const er = el.getBoundingClientRect();
          const offset = Math.max(0, Math.min(lyrics.clientHeight * 0.35, lyrics.clientHeight - er.height - 12));
          const top = er.top - lyrics.getBoundingClientRect().top + lyrics.scrollTop - offset;
          lyrics.scrollTo({ top: Math.max(0, top), behavior: reduced() ? 'auto' : 'smooth' });
        }
      }
      const positionMoved = moved && lastScrollKey.split('|')[0] !== String(cur);
      lastScrollKey = scrollKey;
      renderDetail(s, ps[readIdx]);
      return positionMoved;
    }

    function staleWords(x) {
      if (x.kind === 'removed') return `${x.title} has been removed since.`;
      if (x.kind === 'content') return `Written about an earlier version of ${x.title}. It has changed since.`;
      return `Written when ${x.label} was ${x.then ?? 'not set'}. It is now ${x.now ?? 'not set'}.`;
    }

    function renderDetail(s, p) {
      if (!p) { if (detail.dataset.sig !== 'none') { detail.dataset.sig = 'none'; detail.innerHTML = '<p class="cl-muted">Passages appear here as the explanation unfolds.</p>'; } return; }
      const versions = p.versions.map((v, i) => `<button data-version="${i}" data-passage-of="${esc(p.id)}" data-key="ver-${i}" aria-pressed="${i === p.shown}">${esc(v.kind === 'original' ? 'Original' : v.kind === 'plain' ? 'Plainer' : v.kind === 'expand' ? 'Expanded' : 'Edited')}</button>`).join('');
      // Linked chips show what the passage was written about, with the current state beside it when that differs.
      const refs = p.refs.map((r, i) => {
        const then = (p.refLabels || [])[i] || r; let now = null;
        try { now = store.resolveRef(r).label; } catch (e) { now = 'removed'; }
        const text = now === then ? then : `${then} (now ${now})`;
        return `<button class="cl-chip" data-goto-ref="${esc(r)}" data-key="goto-${esc(r)}">${esc(text)}</button>`;
      }).join('');
      const stale = C.staleOf(s, p).map((x) => `<li>${esc(staleWords(x))}</li>`).join('');
      const sig = JSON.stringify([p.id, p.shown, p.versions.length, stale, refs]);
      if (detail.dataset.sig === sig) return; detail.dataset.sig = sig;
      swapBody(detail, `<div class="cl-eyebrow">${p.role === 'you' ? 'Your message' : 'Passage'} <code>${esc(p.id)}</code></div>
        <blockquote>${esc(passageText(p))}</blockquote>
        ${p.versions.length > 1 ? `<div class="cl-versions" role="group" aria-label="Wordings of this passage">${versions}</div><p class="cl-muted cl-small">The original wording is kept. Rewording never changes what was executed.</p>` : ''}
        ${stale ? `<ul class="cl-stalelist">${stale}</ul>` : ''}
        ${refs ? `<div class="cl-refs"><span class="cl-muted cl-small">Linked</span> ${refs}</div>` : ''}
        ${p.role !== 'you' ? `<div class="cl-rewords"><button data-reword="plain" data-passage-of="${esc(p.id)}" data-key="rw-plain">Say it more plainly</button><button data-reword="expand" data-passage-of="${esc(p.id)}" data-key="rw-expand">Expand</button></div>` : ''}`);
    }

    const labelOf = (r) => { try { return store.resolveRef(r).label; } catch (e) { return r; } };
    function renderComposer(s) {
      const chips = s.selection.map((r) => { const l = labelOf(r); return `<span class="cl-chip">${esc(l)} <button type="button" data-unselect="${esc(r)}" data-key="un-${esc(r)}" aria-label="Remove ${esc(l)}">&#215;</button></span>`; }).join('');
      const sugg = s.suggestions.map((r) => { const l = labelOf(r); return `<span class="cl-chip cl-suggest">${esc(l)} <button type="button" data-accept="${esc(r)}" data-key="acc-${esc(r)}">Attach</button><button type="button" data-dismiss-suggest="${esc(r)}" data-key="dis-${esc(r)}" aria-label="Dismiss the suggestion ${esc(l)}">&#215;</button></span>`; }).join('');
      const sig = JSON.stringify([s.selection, s.suggestions]);
      if (attach.dataset.sig !== sig) {
        attach.dataset.sig = sig;
        swapBody(attach, `${chips ? `<span class="cl-muted cl-small">Attached</span> ${chips}` : '<span class="cl-muted cl-small">Select something on the canvas to attach it.</span>'}${sugg ? ` <span class="cl-muted cl-small">${isLive ? 'Suggested by the agent' : 'Suggested by the MOCK agent'}</span> ${sugg}` : ''}`);
      }
      const last = s.outbox[s.outbox.length - 1]; outPre.textContent = last ? JSON.stringify(last, null, 2) : 'Nothing sent yet.';
    }

    /** The strip near the composer: open decisions in any workspace (Review only, never approve), and new replies. */
    function renderNotices() {
      const s = store.peek();
      const rows = [];
      const all = hub ? hub.status() : [{ ws: api, open: s.decisionOrder.map((id) => s.decisions[id]).filter((d) => OPEN.includes(d.status)), live: isLive }];
      for (const st of all) {
        for (const d of st.open) {
          const cfg = Object.entries(d.config).filter(([k]) => k !== 'model').map(([k, v]) => `${k} ${v}`).join(', ');
          const where = st.ws === api ? '' : ` in ${st.ws.label}`;
          const changed = d.needsAck && !d.acknowledged ? ' The agent changed it.' : '';
          rows.push(`<div class="cl-strip" role="group" aria-label="Decision waiting${esc(where)}">${st.live ? '' : '<span class="cl-tag cl-tag-mock">MOCK</span>'}<span class="cl-striptext"><strong>Decision waiting${esc(where)}.</strong> ${esc(d.summary)} ${esc(cfg)}.${esc(changed)}</span> <button type="button" data-review="${esc(d.id)}" data-review-ws="${esc(st.ws.label)}" data-key="review-${esc(st.ws.label)}-${esc(d.id)}">Review</button></div>`);
        }
      }
      const ps = s.conversation.passages; const vi = viewIndex(s);
      const unseen = ps.filter((p, i) => i > vi && fromOutside(p.source)).length;
      if (unseen) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-jump-now data-key="jump-now" class="cl-primary">${plural(unseen, 'new ' + replyWord, 'new ' + replyWord.replace('reply', 'replies'))}, show</button></div>`);
      const html = rows.join('');
      if (notices.dataset.sig !== html) { notices.dataset.sig = html; swapBody(notices, html); }
    }

    function describeRun(r) { return `${isLive ? 'Run' : 'MOCK run'} ${r.id.replace(/^run:/, '')}`; }
    /** Say what changed, in words: replies, decisions (and why a new one appeared), and runs. */
    function announceChanges(s) {
      const ps = s.conversation.passages;
      const now = { passages: ps.length, decisions: Object.fromEntries(s.decisionOrder.map((id) => [id, s.decisions[id].status])),
        runs: Object.fromEntries(s.execution.order.map((id) => [id, s.execution.runs[id].status])) };
      if (!seen) { seen = now; return; }
      const parts = [];
      const replies = ps.slice(seen.passages).filter((p) => fromOutside(p.source)).length;
      if (replies) parts.push(replies === 1 ? `${replyWord[0].toUpperCase() + replyWord.slice(1)} received.` : `${replies} ${replyWord.replace('reply', 'replies')} received.`);
      for (const id of s.decisionOrder) {
        const d = s.decisions[id]; const was = seen.decisions[id];
        if (was === d.status) continue;
        if (d.status === 'pending' && !was) {
          parts.push(d.supersedes ? `The proposal changed. ${C.decisionCauseText(d)} Read it before answering.` : `Decision waiting. ${d.summary}`);
        } else if (d.status === 'consumed') {
          const run = s.execution.runs[s.execution.order.find((r) => s.execution.runs[r].decision === id)];
          parts.push(`Approved the ${d.approved.variant === 'trial' ? 'smaller trial' : 'full run'}. ${run ? `${describeRun(run)} started, ${run.total} increments.` : ''}`);
        } else if (d.status === 'approved' && was !== 'approved') { /* reported when it starts, or by the refusal */ }
        else if (d.status === 'cancelled') parts.push('Decision cancelled. Nothing was started.');
        else if (d.status === 'adjusting') parts.push('Adjusting. Change the parameters, then answer again.');
        else if (d.status === 'invalidated') parts.push('Approval withdrawn because the configuration changed.');
      }
      for (const id of s.execution.order) {
        const r = s.execution.runs[id]; const was = seen.runs[id];
        if (was === r.status || !was) continue; // a start is announced with its decision
        if (r.status === 'completed') parts.push(`${describeRun(r)} completed, ${r.frames.length} increments.`);
        else if (r.status === 'cancelled') parts.push(`${describeRun(r)} stopped after ${r.frames.length} increments.`);
        else if (r.status === 'failed') parts.push(`${describeRun(r)} failed.`);
      }
      seen = now;
      if (parts.length) announce((hub && !visible() ? `${label}. ` : '') + parts.join(' '));
    }

    // ------------------------------------------------------------ keeping things in view
    /** The part of the viewport not covered by the sticky composer, or by the sticky conversation above this element. */
    function band(rect) {
      let top = 0;
      const cs = getComputedStyle(convo); const cv = convo.getBoundingClientRect();
      // A sticky conversation above this element ends up at its sticky offset once the page scrolls, so use that position.
      if (cs.position === 'sticky' && cv.left < rect.right && cv.right > rect.left) top = Math.max(top, (parseFloat(cs.top) || 0) + cv.height);
      const bottom = Math.min(global.innerHeight, form.getBoundingClientRect().top);
      return { top: top + 8, bottom: bottom - 8 };
    }
    /** Scroll the page so rect is inside the free band. If it is too tall, keep its end (alignEnd) or its start in view. */
    function revealRect(rect, alignEnd) {
      const b = band(rect);
      if (rect.top >= b.top && rect.bottom <= b.bottom) return;
      let delta;
      if (rect.height <= b.bottom - b.top) delta = (rect.top + rect.bottom) / 2 - (b.top + b.bottom) / 2;
      else delta = alignEnd ? rect.bottom - b.bottom : rect.top - b.top;
      global.scrollBy({ top: delta, behavior: reduced() ? 'auto' : 'smooth' });
    }
    const unionRect = (els) => {
      const rs = els.map((e) => e.getBoundingClientRect());
      const top = Math.min(...rs.map((r) => r.top)), bottom = Math.max(...rs.map((r) => r.bottom));
      const left = Math.min(...rs.map((r) => r.left)), right = Math.max(...rs.map((r) => r.right));
      return { top, bottom, left, right, height: bottom - top };
    };
    /** While the reader follows playback, bring the cued object into view, unless they are working in the canvas. */
    function revealCue(s) {
      if (!visible() || pointerInCanvas || canvas.contains(document.activeElement) || drag) return;
      const p = s.conversation.passages[s.playback.position]; if (!p || !p.cue) return;
      const els = Object.keys(p.cue).map((id) => cards.get(id)).filter(Boolean).map((c) => c.el.querySelector('.is-cued')).filter(Boolean);
      if (!els.length) return;
      const all = unionRect(els); const b = band(all);
      revealRect(all.height <= b.bottom - b.top ? all : els[0].getBoundingClientRect(), false);
    }

    function decisionCardFor(decisionId) {
      const d = own(store.peek().decisions, decisionId); if (!d) return null;
      for (const [id, c] of cards) { const o = own(store.peek().objects, id); if (o && o.type === 'decision' && o.props.target === d.target) return c.el; }
      return null;
    }
    /** Show this workspace (through the page), scroll the decision so its question and buttons are in view, focus its status. */
    function revealDecision(decisionId) {
      if (options.reveal) options.reveal(api);
      const card = decisionCardFor(decisionId); if (!card) return false;
      const status = card.querySelector('.cl-status'); const choices = card.querySelector('.cl-choices');
      const parts = [card.querySelector('h3'), status, choices].filter(Boolean);
      const u = unionRect(parts);
      revealRect(u, true);
      if (status) status.focus({ preventScroll: true });
      return true;
    }

    function render() {
      const s = store.peek();
      errorEl.remove();
      renderCanvas(s); const positionMoved = renderConversation(s); renderComposer(s); renderNotices(); announceChanges(s);
      placeError();
      if (positionMoved && s.reading.follow) revealCue(s);
      if (s.playback.playing && !timer) timer = setInterval(() => { try { store.dispatch({ op: 'advance' }, 'human'); } catch (e) { /* end */ } }, playbackMs);
      if (!s.playback.playing && timer) { clearInterval(timer); timer = null; }
    }

    // ------------------------------------------------------------ events
    function readStep(delta) {
      const s = store.peek(); const ps = s.conversation.passages; if (!ps.length) return;
      const from = s.reading.follow ? s.playback.position : ps.findIndex((p) => p.id === s.reading.passage);
      const to = Math.max(0, Math.min(ps.length - 1, from + delta));
      dispatch({ op: 'read', passage: ps[to].id });
      const el = plist.children[to]; if (el) { el.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); const b = el.querySelector('button'); if (b) b.focus({ preventScroll: true }); }
    }

    function selectRef(ref, additive, el) { dispatch({ op: 'select', ids: [ref], mode: additive ? 'toggle' : 'replace' }, el); }

    /** Record what a decision button meant at the moment it was pressed, so a change under the pointer cannot redirect the answer. */
    function notePress(e) {
      const b = e.target.closest && e.target.closest('[data-decide],[data-ack]');
      if (!b || !root.contains(b)) return;
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      pressed = { el: b, decision: b.dataset.decision || b.dataset.ack, hash: b.dataset.hash, choice: b.dataset.decide || 'ack', disabled: b.disabled };
    }

    function answer(t) {
      const p = pressed && pressed.el === t ? pressed : { decision: t.dataset.decision || t.dataset.ack, hash: t.dataset.hash, choice: t.dataset.decide || 'ack' };
      pressed = null;
      if (p.choice === 'ack') { dispatch({ op: 'acknowledge', decision: p.decision, configHash: p.hash }, t); return; }
      const before = store.peek().decisions;
      const known = own(before, p.decision);
      const res = dispatch({ op: 'decide', decision: p.decision, choice: p.choice, configHash: p.hash }, t);
      if (res === null) {
        if (known && !OPEN.includes(known.status)) showError('The proposal changed while you pressed. Nothing was approved. Read the new configuration.', t);
        return;
      }
      if (['full', 'trial'].includes(p.choice)) {
        const out = adapter.requestRun(p.decision);
        if (!out.ok) showError('Not started. ' + out.reason, t);
      }
      const card = decisionCardFor(p.decision);
      if (p.choice === 'adjust') { const first = root.querySelector('[data-param]'); if (first) first.focus(); return; }
      const status = card && card.querySelector('.cl-status');
      if (status) { status.focus({ preventScroll: true }); revealRect(status.getBoundingClientRect(), false); }
    }

    function onClick(e) {
      const t = e.target.closest('[data-decide],[data-ack],[data-review],[data-jump-now],[data-read-stale],[data-dismiss-error],[data-accept],[data-dismiss-suggest],[data-view-live],[data-cancel-run],[data-act],[data-pb],[data-follow],[data-passage],[data-version],[data-reword],[data-goto-ref],[data-unselect],[data-ref]');
      if (!t || !root.contains(t)) return;
      if (t.dataset.decide || t.dataset.ack) return answer(t);
      if (t.dataset.review) {
        const ws = hub ? hub.list().find((w) => w.label === t.dataset.reviewWs) : api;
        if (ws) ws.revealDecision(t.dataset.review);
        return;
      }
      if (t.hasAttribute('data-jump-now')) {
        const n = store.peek().conversation.passages.length;
        if (n) { dispatch({ op: 'seek', position: n - 1 }, t); dispatch({ op: 'follow' }, t); }
        return;
      }
      if (t.dataset.readStale) return void dispatch({ op: 'read', passage: t.dataset.readStale }, t);
      if (t.hasAttribute('data-dismiss-error')) { clearError(); return; }
      if (t.dataset.accept) return void dispatch({ op: 'select', ids: [t.dataset.accept], mode: 'add' }, t);
      if (t.dataset.dismissSuggest) return void dispatch({ op: 'suggest', ids: store.peek().suggestions.filter((r) => r !== t.dataset.dismissSuggest) }, t);
      if (t.dataset.viewLive) return void dispatch({ op: 'view', id: t.closest('[data-obj]').dataset.obj, props: { run: t.dataset.viewLive, frame: null } }, t);
      if (t.dataset.cancelRun) { const r = adapter.cancel(t.dataset.cancelRun); if (!r.ok) showError(r.reason, t); return; }
      if (t.dataset.act) { let args = {}; try { args = t.dataset.args ? JSON.parse(t.dataset.args) : {}; } catch (err) { return showError('Bad action arguments', t); } return void dispatch({ op: 'invoke', id: t.closest('[data-obj]').dataset.obj, action: t.dataset.act, args }, t); }
      if (t.dataset.pb) {
        const s = store.peek();
        if (t.dataset.pb === 'toggle') return void dispatch({ op: s.playback.playing ? 'pause' : 'play' }, t);
        const to = s.playback.position + (t.dataset.pb === 'next' ? 1 : -1);
        if (to >= 0 && to < s.conversation.passages.length) dispatch({ op: 'seek', position: to }, t);
        return;
      }
      if (t.hasAttribute('data-follow')) { dispatch({ op: 'follow' }, t); return; }
      if (t.dataset.passage) return void dispatch({ op: 'read', passage: t.dataset.passage }, t);
      if (t.dataset.version) return void dispatch({ op: 'showVersion', passage: t.dataset.passageOf, index: Number(t.dataset.version) }, t);
      if (t.dataset.reword) {
        try { const text = adapter.reword(t.dataset.passageOf, t.dataset.reword); if (!text) showError(isLive ? 'No other wording came back for this passage.' : 'The MOCK adapter has no prepared wording for this passage. A live session would write one.', t); }
        catch (err) { showError(err.message, t); }
        return;
      }
      if (t.dataset.gotoRef) { dispatch({ op: 'select', ids: [t.dataset.gotoRef] }, t); const card = cards.get(t.dataset.gotoRef.split('#')[0]); if (card) revealRect(card.el.getBoundingClientRect(), false); return; }
      if (t.dataset.unselect) return void dispatch({ op: 'select', ids: [t.dataset.unselect], mode: 'toggle' }, t);
      if (t.dataset.ref) { if (drag && drag.moved) return; selectRef(t.dataset.ref, e.shiftKey || e.ctrlKey || e.metaKey, t); }
    }

    function onChange(e) {
      const t = e.target;
      if (t.dataset.param) { delete t.dataset.dirty; const p = C.getSpec(store.peek().objects[t.closest('[data-obj]').dataset.obj].type).params[t.dataset.param];
        dispatch({ op: 'set', id: t.closest('[data-obj]').dataset.obj, param: t.dataset.param, value: p.kind === 'enum' ? t.value : Number(t.value) }, t); }
    }
    function onInput(e) {
      const t = e.target;
      if (t.dataset.param) { t.dataset.dirty = '1'; const o = t.parentElement.querySelector('output'); if (o && t.type === 'range') o.textContent = t.value; }
      if (t.dataset.viewFrame) dispatch({ op: 'view', id: t.closest('[data-obj]').dataset.obj, props: { run: t.dataset.viewFrame, frame: Number(t.value) } }, t);
    }

    function onKey(e) {
      const t = e.target;
      const node = t.closest && t.closest('[data-node]');
      if (node && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault(); const step = e.shiftKey ? 40 : 10;
        const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        dispatch({ op: 'invoke', id: node.closest('[data-obj]').dataset.obj, action: 'move', args: { node: node.dataset.node, dx, dy } }, node); return;
      }
      if (t.matches && t.matches('[data-ref][role="button"]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectRef(t.dataset.ref, e.shiftKey, t); return; }
      if (t === textarea && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); return; }
      if (t === lyrics && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) dispatch({ op: 'unfollow' }, t);
      shortcut(e);
    }

    /** Workspace shortcuts. Listened for on the document, applied only by the visible workspace. */
    function shortcut(e) {
      if (e.__clarity) return; e.__clarity = true;
      const t = e.target;
      if (!visible()) return; // hidden workspace
      if (t !== document.body && t !== document.documentElement && !root.contains(t)) return;
      if (e.key === 'Escape') { if (store.peek().selection.length) { e.preventDefault(); dispatch({ op: 'select', ids: [] }); } return; }
      if (typing(t) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); textarea.focus(); }
      else if (e.key === '[') { e.preventDefault(); readStep(-1); }
      else if (e.key === ']') { e.preventDefault(); readStep(1); }
      else if (e.key === 'c') { e.preventDefault(); dispatch({ op: 'follow' }); }
      else if (e.key === 'p') { e.preventDefault(); dispatch({ op: store.peek().playback.playing ? 'pause' : 'play' }); }
    }

    function onSubmit(e) {
      e.preventDefault(); const text = textarea.value.trim(); if (!text) return;
      const id = dispatch({ op: 'ask', text }, textarea);
      if (id !== null) { textarea.value = ''; adapter.deliver(); }
    }

    // Wheel or touch on the passages detaches reading from playback. Programmatic scrolling does not.
    const detach = () => { if (store.peek().reading.follow) dispatch({ op: 'unfollow' }); };

    // Pointer drag for flow nodes: the DOM moves during the drag; one 'move' command is dispatched at the end.
    let drag = null;
    function onDown(e) {
      const node = e.target.closest('[data-node]'); if (!node || e.button !== 0) return;
      const svg = node.ownerSVGElement; const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(node.getAttribute('transform'));
      if (!m) return;
      drag = { node, id: node.closest('[data-obj]').dataset.obj, x0: e.clientX, y0: e.clientY, nx: +m[1], ny: +m[2], scale: 690 / svg.getBoundingClientRect().width, moved: false, pid: e.pointerId };
    }
    function onMove(e) {
      if (!drag || e.pointerId !== drag.pid) return;
      const dx = (e.clientX - drag.x0) * drag.scale, dy = (e.clientY - drag.y0) * drag.scale;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; try { drag.node.setPointerCapture(e.pointerId); } catch (err) { /* ok */ } }
      if (drag.moved) { drag.dx = dx; drag.dy = dy; drag.node.setAttribute('transform', `translate(${drag.nx + dx} ${drag.ny + dy})`); }
    }
    function onUp(e) {
      if (!drag || e.pointerId !== drag.pid) return;
      const d = drag;
      if (d.moved) dispatch({ op: 'invoke', id: d.id, action: 'move', args: { node: d.node.dataset.node, dx: d.dx, dy: d.dy } }, d.node);
      setTimeout(() => { drag = null; }, 0);
    }
    const enterCanvas = () => { pointerInCanvas = true; }; const leaveCanvas = () => { pointerInCanvas = false; };

    const handlers = [[root, 'click', onClick], [root, 'change', onChange], [root, 'input', onInput], [root, 'keydown', onKey], [document, 'keydown', shortcut], [form, 'submit', onSubmit],
      [lyrics, 'wheel', detach], [lyrics, 'touchmove', detach], [root, 'pointerdown', onDown], [root, 'pointermove', onMove], [root, 'pointerup', onUp], [root, 'pointercancel', onUp],
      [canvas, 'pointerenter', enterCanvas], [canvas, 'pointerleave', leaveCanvas]];
    // Presses are recorded in the capture phase, before any other listener (or a change it triggers) can react.
    root.addEventListener('pointerdown', notePress, true); root.addEventListener('keydown', notePress, true);
    handlers.forEach(([el, ev, fn]) => el.addEventListener(ev, fn, ev === 'wheel' || ev === 'touchmove' ? { passive: true } : undefined));
    const api = {
      store, adapter, el: root, label,
      reveal() { if (options.reveal) options.reveal(api); },
      revealDecision,
      destroy() {
        unsub(); if (unhub) unhub(); if (timer) clearInterval(timer); armTimers.forEach((t) => clearTimeout(t)); adapter.destroy();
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
