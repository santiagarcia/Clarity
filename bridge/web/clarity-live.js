/* Start script of the live Clarity v0.3 page served by the clarity bridge (SETUP.md section 11).
 * External file only: the page runs under script-src 'self', with no inline script.
 * Order: take the pairing code from the fragment, create the store as replaying, attach the bridge adapter
 * (which restores the journal and keeps the store's connection state), then mount the v0.3 workspace.
 * Everything this file writes into the page is text (textContent), never markup.
 */
(function () {
  'use strict';
  const C = window.Clarity;
  // review G6 (0.4.1): the re-arm delay before Run can be pressed is fixed. Nothing in the address (no ?rearm=, no other
  // query word) can shorten it, because a link Claude hands out must not be able to weaken the gate.
  const rearmMs = 1000;
  // The one-time pairing code arrives in the fragment (never sent to a server). Take it and remove it from the address bar.
  const pairCode = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  // A new link opened in this same tab changes only the fragment, which does not reload the page. Reload so it pairs.
  window.addEventListener('hashchange', () => { if (new URLSearchParams(location.hash.slice(1)).get('pair')) location.reload(); });

  const store = C.createStore({ name: 'live', connection: 'replaying' });
  const adapter = C.createBridgeAdapter({ pairCode });
  const hub = C.createHub();
  window.clarityBridge = { store, adapter, ws: null };
  const $ = (id) => document.getElementById(id);

  function strip() {
    const b = C.adapterBanner(adapter); const s = adapter.status();
    $('bridge').dataset.tone = b.tone; $('bridge-tag').textContent = b.tag; $('bridge-text').textContent = b.text;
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
    $('bridge-notes').textContent = notes.join(' ');
  }
  adapter.onStatus(strip);
  strip();

  // Decision cards belong to the page (CONTRACT section 5, review N1): the session can propose, never show a card. When a
  // proposal names a target that has no card yet, this page shows one beside the target, as the page's own script.
  let carding = false;
  function cardFor(s, target) { return s.order.find((id) => s.objects[id].type === 'decision' && s.objects[id].props.target === target) || null; }
  function ensureCards() {
    carding = false;
    const s = store.getState();
    for (const did of s.decisionOrder) {
      const d = s.decisions[did];
      if (!['pending', 'adjusting'].includes(d.status) || !Object.prototype.hasOwnProperty.call(s.objects, d.target) || cardFor(s, d.target)) continue;
      let id = 'gate:' + d.target.replace(/[^\w.-]/g, '-');
      while (Object.prototype.hasOwnProperty.call(s.objects, id)) id += '-card';
      const slot = s.objects[d.target].props.slot || 'left';
      try { store.dispatch({ op: 'show', id, type: 'decision', props: { title: 'Your decision', slot, target: d.target } }, 'script'); }
      catch (e) { if (window.console) window.console.warn(e); }
    }
  }
  store.subscribe((s, c) => { if (c.op === 'propose' && !carding) { carding = true; queueMicrotask(ensureCards); } });

  function mount() {
    if (window.clarityBridge.ws) return;
    window.clarityBridge.ws = C.mountWorkspace('#ws', { store, adapter, hub, rearmMs, kicker: 'Clarity, live',
      title: 'Claude Code session', subtitle: 'What Claude explains and does, and what you send back' });
  }
  adapter.attach(store).then(() => { mount(); strip(); }, (err) => {
    $('bridge-text').textContent = 'Could not reach the bridge: ' + err.message;
    mount();
  });
})();
