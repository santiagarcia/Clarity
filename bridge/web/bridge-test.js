/* Tiny test page for the clarity bridge adapter. Renders every value as text (textContent), never as markup. */
(function () {
  'use strict';
  const C = window.Clarity;
  // review G6 (0.4.1): the re-arm delay is fixed here too; the address cannot shorten it (this page is served by every bridge).
  const rearmMs = 1000;
  const store = C.createStore({ name: 'bridge-test' });
  // The one-time pairing code arrives in the fragment (never sent to a server). Take it and remove it from the address bar.
  const pairCode = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  // A new link opened in this same tab changes only the fragment, which does not reload the page. Reload so it pairs.
  window.addEventListener('hashchange', () => { if (new URLSearchParams(location.hash.slice(1)).get('pair')) location.reload(); });
  const adapter = C.createBridgeAdapter({ pairCode });
  window.clarityBridge = { store, adapter };
  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v; else if (k.startsWith('data-') || k.startsWith('aria-')) e.setAttribute(k, String(v));
      else if (k === 'disabled') e.disabled = true; else e[k] = v;
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return e;
  }
  const fmt = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  const shownAt = new Map(); // decision id + hash -> time first shown, for the re-arm delay
  let pressed = null;

  function objectBody(o, st) {
    const p = o.props;
    switch (o.type) {
      case 'runpreview': return [el('p', {}, `${p.model}: ${Object.entries(p.params).map(([k, v]) => `${k} ${v}`).join(', ')}`)];
      case 'bridge-code': return [el('p', { class: 'muted' }, `${p.path}, from line ${p.first_line}, version ${p.version_hash}`), el('pre', {}, p.text)];
      case 'bridge-assumption': return [el('p', {}, p.text, ` (${p.certainty})`)];
      case 'bridge-revisit': return [el('p', {}, `Revisit of ${p.correction}: `, p.items.map((i) => `${i.id} ${i.verdict}${i.why ? ' (' + i.why + ')' : ''}`).join(', '))];
      case 'bridge-object': return [el('pre', {}, JSON.stringify(p).slice(0, 600))];
      case 'bridge-note': return [el('p', {}, `${p.kind} on ${p.target}: `, p.text)];
      case 'bridge-compare': return [el('p', {}, `${p.left} beside ${p.right}`, p.aspect ? `, ${p.aspect}` : ''),
        ...(p.rows || []).map((r) => el('p', { class: 'muted' }, `${r.label}: ${r.left} | ${r.right}`))];
      case 'bridge-flow': return [el('p', {}, p.title || ''), el('p', {}, (p.nodes || []).map((n) => n.label).join(' then ')),
        ...(p.edges || []).map((e) => el('p', { class: 'muted' }, `${e.from} to ${e.to}${e.label ? ' (' + e.label + ')' : ''}`)), p.caption ? el('p', { class: 'muted' }, p.caption) : null];
      case 'bridge-assembly': return [el('p', {}, p.title || ''), el('p', {}, p.parts.join(' + ')), p.note ? el('p', { class: 'muted' }, p.note) : null];
      case 'bridge-evidence': return [el('p', {}, p.claim, ` (${p.status})`), ...(p.sources || []).map((s) => el('p', { class: 'muted' }, `${s.kind} ${s.ref}${s.note ? ': ' + s.note : ''}`))];
      case 'bridge-question': {
        const qid = o.id.slice('question:'.length);
        const out = [el('p', {}, p.question), p.why ? el('p', { class: 'muted' }, 'Why it matters: ', p.why) : null,
          el('p', { class: 'muted' }, 'Meanwhile: ', p.meanwhile || '')];
        if (p.answer) out.push(el('p', { class: 'muted' }, 'Your answer: ', p.answer.key || '', p.answer.text ? ' ' + p.answer.text : ''));
        else {
          out.push(el('div', {}, (p.options || []).map((opt) => el('button', { type: 'button', 'data-answer': qid, 'data-option': opt.key },
            opt.label, opt.consequence ? `, ${opt.consequence}` : ''))));
          if (p.free_text) out.push(el('div', {}, el('input', { type: 'text', id: 'answer-' + qid, 'aria-label': 'Your own answer', maxLength: 2000 }),
            el('button', { type: 'button', 'data-answer': qid }, 'Something else')));
        }
        return out;
      }
      default: return [el('pre', {}, JSON.stringify(p).slice(0, 600))];
    }
  }

  function render() {
    const st = store.getState();
    const b = C.adapterBanner(adapter); const s = adapter.status();
    $('banner').className = b.tone; $('banner-tag').textContent = b.tag; $('banner-text').textContent = b.text;
    const notes = [];
    if (s.lost) notes.push(s.lost);
    if (s.restore) notes.push(s.restore.failure ? `Restored ${s.restore.applied} of ${s.restore.total} steps. The rest was lost: ${s.restore.failure}.` : `Restored ${s.restore.applied} steps from this session after a reload.`);
    if (s.journalBroken) notes.push(`A reload will not restore this tab from this point on (${s.journalBroken}).`);
    if (s.pairNote) notes.push(s.pairNote);
    if (s.error) notes.push(s.error);
    notes.push(s.claudeSession ? `Hooks report from Claude session ${s.claudeSession}.` : 'No hook has reported a Claude session yet.');
    if (s.pairings) notes.push(`Paired ${s.pairings} time${s.pairings > 1 ? 's' : ''} in this session.` + (s.pairings > 1 ? ' If you did not open a new link yourself, tell Claude.' : ''));
    if (s.owner) notes.push(`Bridge owner ${s.owner}.`);
    if (s.hooks) notes.push(s.hooks.on ? 'Hooks on for this bridge.' : `Hooks off for this bridge: ${s.hooks.reason || 'not configured'}.`);
    if (s.hooks && s.hooks.pruned) notes.push(`${s.hooks.pruned} stale bridge file${s.hooks.pruned > 1 ? 's were' : ' was'} removed at start.`);
    if (s.dropped) notes.push(`${s.dropped} superseded updates were skipped while this page was closed; the lanes show the latest state.`);
    notes.push('Approvals here record your intent. Claude Code still asks its own permission for anything a run executes.');
    $('banner-notes').textContent = notes.join(' ');

    $('passages').replaceChildren(...st.conversation.passages.map((p, i) => {
      const v = p.versions[p.shown];
      const who = p.role === 'you' ? 'You' : p.source === 'agent' ? (adapter.live ? 'Claude' : 'MOCK') : p.source === 'adapter' ? 'Bridge' : 'Page';
      return el('li', { 'data-passage': p.id, class: i === st.playback.position ? 'current' : '' }, el('span', { class: 'ptag' }, who),
        v.kind !== 'original' ? el('span', { class: 'ptag' }, v.kind) : null, v.text,
        p.refs.length ? el('span', { class: 'muted' }, ` [${p.refs.join(', ')}]`) : null,
        adapter.narration(p.id) ? el('span', { class: 'muted' }, ' [' + adapter.narration(p.id).beats.map((b) => b.certainty || 'likely').join(', ') + ']') : null,
        p.role !== 'you' ? el('span', {}, ' ', el('button', { type: 'button', 'data-reword': p.id, 'data-kind': 'plain' }, 'Simpler'),
          el('button', { type: 'button', 'data-reword': p.id, 'data-kind': 'expand' }, 'More'),
          el('button', { type: 'button', 'data-correct': p.id }, 'This is wrong')) : null);
    }));

    $('objects').replaceChildren(...st.order.map((id) => {
      const o = st.objects[id];
      const sel = st.selection.includes(id);
      return el('div', { class: `card${st.focus === id ? ' focus' : ''}${sel ? ' selected' : ''}`, 'data-object': id },
        el('strong', {}, id), el('span', { class: 'muted' }, ` ${o.type}, version ${o.version}`), ...objectBody(o, st),
        el('button', { type: 'button', 'data-select': id, 'aria-pressed': String(sel) }, sel ? 'Detach' : 'Attach to my question'));
    }));

    const now = performance.now();
    $('decisions').replaceChildren(...st.decisionOrder.map((did) => {
      const d = st.decisions[did]; const key = did + ':' + d.configHash;
      if (!shownAt.has(key)) shownAt.set(key, now);
      const open = d.status === 'pending' || d.status === 'adjusting';
      const armed = now - shownAt.get(key) >= rearmMs;
      if (open && !armed) setTimeout(schedule, rearmMs + 20);
      const needAck = d.needsAck && !d.acknowledged;
      return el('div', { class: 'card', 'data-decision': did }, el('strong', {}, d.summary), el('span', { class: 'muted' }, ` ${did}, ${d.status}`),
        el('pre', {}, d.configText), el('p', { class: 'muted' }, `Configuration ${d.configHash}`),
        d.cause && d.cause.changes.length ? el('p', {}, 'Changed: ', d.cause.changes.map((c) => `${c.label} ${fmt(c.from)} to ${fmt(c.to)}`).join(', ')) : null,
        open && needAck ? el('button', { type: 'button', 'data-ack': did, 'data-hash': d.configHash }, 'I have read the change') : null,
        open ? ['full', 'trial', 'cancel'].map((ch) => el('button', { type: 'button', 'data-decide': ch, 'data-decision-id': did, 'data-hash': d.configHash,
          disabled: !armed || (needAck && ch !== 'cancel') }, ch === 'full' ? 'Run full' : ch === 'trial' ? 'Run trial' : 'Cancel')) : null,
        open && !armed ? el('p', { class: 'muted' }, 'The proposal just changed. Review it.') : null);
    }));

    $('runs').replaceChildren(...st.execution.order.map((rid) => {
      const r = st.execution.runs[rid];
      return el('div', { class: 'card', 'data-run': rid }, el('strong', {}, rid), el('span', { class: 'muted' }, ` ${r.status}, ${r.frames.length} frames`),
        el('p', { class: 'muted' }, r.adapter), r.frames.length ? el('pre', {}, JSON.stringify(r.frames[r.frames.length - 1])) : null,
        r.measured ? el('p', { class: 'muted' }, `${r.measured.wallMs} ms. ${r.measured.note}`) : null,
        r.status === 'running' ? el('button', { type: 'button', 'data-cancel': rid }, 'Stop') : null);
    }));

    const words = { queued: 'Waiting to send', sent: 'Sent. Claude has not read it yet', offered: 'Offered to Claude with your last prompt, not yet read',
      read: 'Claude has read it', seen: 'Seen, Claude answered', refused: 'Not sent' };
    $('events').replaceChildren(...adapter.messages().map((e) => el('li', { 'data-message': e.id || '', 'data-state': e.state },
      `${e.label}: ${words[e.state] || e.state}${e.error ? '. ' + e.error : ''}`)));
    const dec = adapter.declared();
    $('now').replaceChildren(
      ...adapter.activity().slice(-6).map((a) => el('li', { 'data-activity': a.id }, `observed ${a.id} ${a.event} ${a.tool_name || ''} ${a.path || a.command || ''}${a.summary ? ', ' + a.summary : ''}`)),
      ...adapter.intentions().map((i) => el('li', { 'data-intention': i.status }, `${i.status === 'planned' ? 'planned' : i.status} ${i.text}${i.event ? ' (' + i.event + ')' : ''}`)),
      ...(dec ? [el('li', { 'data-declared': dec.phase }, `declared ${dec.phase}: ${dec.detail}`)] : []));
    $('attached').textContent = st.selection.length ? 'Attached: ' + st.selection.join(', ') : 'Nothing attached.';
  }
  let queued = false;
  function schedule() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); }); } }
  store.subscribe(schedule); adapter.onStatus(schedule);

  const showError = (m) => { $('error').textContent = m || ''; };
  // Bind a decide button's meaning at press time, as v0.2.1 does.
  const press = (t) => { const b = t.closest('[data-decide]'); pressed = b ? { decision: b.dataset.decisionId, hash: b.dataset.hash, choice: b.dataset.decide, el: b } : null; };
  document.addEventListener('pointerdown', (ev) => press(ev.target));
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') press(ev.target); });
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('button'); if (!t) return; showError('');
    try {
      if (t.dataset.decide) {
        const p = pressed && pressed.el === t ? pressed : null; pressed = null;
        if (!p) return showError('Press the button again; the proposal changed under the pointer.');
        store.dispatch({ op: 'decide', decision: p.decision, choice: p.choice, configHash: p.hash }, 'human');
        if (p.choice === 'full' || p.choice === 'trial') { const out = adapter.requestRun(p.decision); if (!out.ok) showError('Not started. ' + out.reason); }
      } else if (t.dataset.ack) store.dispatch({ op: 'acknowledge', decision: t.dataset.ack, configHash: t.dataset.hash }, 'human');
      else if (t.dataset.cancel) { const r = adapter.cancel(t.dataset.cancel); if (!r.ok) showError(r.reason); }
      else if (t.dataset.select) store.dispatch({ op: 'select', ids: [t.dataset.select], mode: 'toggle' }, 'human');
      else if (t.dataset.reword) adapter.reword(t.dataset.reword, t.dataset.kind);
      else if (t.dataset.correct) {
        const text = $('ask').value.trim(); if (!text) return showError('Write what is actually true in the box first.');
        adapter.correct(t.dataset.correct, text); $('ask').value = '';
      } else if (t.dataset.answer) {
        const input = document.getElementById('answer-' + t.dataset.answer);
        adapter.answer(t.dataset.answer, t.dataset.option ? { key: t.dataset.option } : { text: (input && input.value.trim()) || '' });
      } else if (t.id === 'send') {
        const text = $('ask').value.trim(); if (!text) return showError('Write a question first.');
        store.dispatch({ op: 'ask', text }, 'human'); $('ask').value = ''; adapter.deliver();
      } else if (t.id === 'wait') adapter.interrupt('Santiago pressed Interrupt');
    } catch (err) { showError(err.message); }
  });

  adapter.attach(store, (s) => {
    s.dispatch({ op: 'show', id: 'sim:plate', type: 'runpreview', props: { title: 'Plate with a hole', model: 'plate-with-hole' } }, 'script');
    s.dispatch({ op: 'say', text: 'Bridge test page. Messages from the Claude session appear here; what you send goes back to it.' }, 'script');
  }).then(schedule, (err) => showError('Could not reach the bridge: ' + err.message));
})();
