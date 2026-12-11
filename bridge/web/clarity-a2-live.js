/* Start script of the A2 board served by the clarity bridge 0.5.0 at /.
 * External file only (script-src 'self'). Order: take the pairing code from the fragment, create the store as
 * replaying, mount the board, attach the bridge adapter (which restores boards from the bridge's slot and the
 * journal, and keeps the connection state). Every word this file writes is text, never markup.
 * Slice 1 (review W1): decisions are read only here. They are approved on the v0.3 page at /v03.html.
 */
(function () {
  'use strict';
  const C = window.Clarity;
  // The re-arm delay is fixed (review G6). Nothing in the address can shorten it.
  const pairCode = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  window.addEventListener('hashchange', () => { if (new URLSearchParams(location.hash.slice(1)).get('pair')) location.reload(); });

  const store = C.createStore({ name: 'live-a2', connection: 'replaying' });
  const adapter = C.createBridgeAdapter({ pairCode });
  const board = C.mountBoard('#a2', { store, adapter, session: () => adapter.status().session || null,
    // review F1: a message counts as sent only by the adapter's record of it
    delivery: (m) => adapter.delivery(m.id) || { state: 'unknown', error: null },
    // review F5: decisions are approved on the older page for now, and the card links to it
    approveHref: '/v03.html',
    alert: () => {
      const s = adapter.status(); const out = [];
      if (s.error) out.push(s.error);
      if (s.lost) out.push(s.lost);
      if (s.journalBroken) out.push(`A reload will not restore this tab from this point on (${s.journalBroken})`);
      if (s.restore && s.restore.failure) out.push(`Restored ${s.restore.applied} of ${s.restore.total} steps`);
      return out.join('. ');
    } });
  window.clarityBridge = { store, adapter, board };
  adapter.onStatus(() => board.refresh());
  adapter.attach(store).then(() => board.refresh(), (err) => { window.clarityBridge.error = err.message; board.refresh(); });
})();
