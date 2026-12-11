/* Clarity bridge adapter v0.4.2
 * Implements CONTRACT.md section 7 (deliver, reword, requestRun, cancel, kind, label, live) with live: true,
 * against the clarity bridge process (clarity_bridge.py) on 127.0.0.1, for the dialogue design.
 *
 * Trust rules kept from CONTRACT section 3:
 *  - Session traffic arrives as JSON data. Session tools are dispatched with the fixed source 'agent',
 *    run reports and observed file versions with the fixed source 'adapter'. No message field picks the source.
 *  - Nothing from a message is evaluated or inserted as markup by this file.
 *  - decide and acknowledge are never produced here. A decision message is sent only after the store
 *    committed a human decide, and it carries that decide's decision id, choice and configHash.
 *  - Defence in depth for review N1 to N4: no remove, no re-creating a decision target or card, no passage ids
 *    from the session, no rewording of the user's passages, one '#' per reference, at most 8 refs.
 *
 * review 6: run reports are checked against the run's state before they reach the store.
 * review 9: every committed command is journaled to the bridge; a reload replays it, and a bridge that
 *         restarted is reported as lost state, never as "nothing started".
 * review 10: Clarity.adapterBanner(adapter) derives the header from adapter.live and the connection.
 * review B2, R1: no cookie and no token from the session. The page redeems the one-time pairing code (from its URL
 *          fragment) with a same-origin POST, keeps the secret in this tab's sessionStorage, and sends it as the
 *          X-Clarity-Secret header. Other servers on 127.0.0.1 never receive it and cannot overwrite it. The event
 *          stream opens with a one-time ticket, because EventSource cannot send headers.
 * review R2: a tab cut off by a later pairing says so in its own words ('unpaired'), with the pairing count.
 * review S1: a used or expired link in a tab that is already paired keeps that tab's secret, with a plain note.
 *          Only the unpaired state carries the warning that someone else paired.
 * review B3: a message the hook handed to Claude with a prompt shows "offered", not "read".
 * review B10: a message that cannot go because this tab was replaced is marked refused, never left "waiting".
 *
 * 0.4.0, the v0.3 store (clarity_v0_3 and its skin). The adapter notices a v0.3 store by its connection slice and then
 *  - maps the session tools onto the store's own commands (narrate, status, assume, question, revisit; v03Tools),
 *  - records observed hook events with the adapter op observe, under the bridge's own ev ids, so checked beats work,
 *  - sends each outbox message by its kind (ask, interrupt, correct, answer) with the store's message id (page_msg),
 *    so a later in_reply_to or revisit from the session maps back to the store's ids,
 *  - keeps the store's connection state in step with the link (connected is live, starting is replaying, anything
 *    else is disconnected). connection is never journaled: a replay must not restore an old live state.
 *
 * 0.4.1, after the final review: runs: 'reported' (G4); the connection time is null for a tab that never connected and
 * the moment of loss after a live link (G4); "Ask Claude to recheck" carries its decision and correction (G7).
 * 0.4.2: that correction is the one the ask itself names, when the store knows it, so two corrections stay apart.
 *        in_reply_to and revisit map back through the bridge's page_ids when Claude answers before this page read mN.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;
  if (!C || typeof C.createStore !== 'function') throw Error('Load the Clarity library before the bridge adapter');
  const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const pick = (a, keys) => { const o = {}; for (const k of keys) if (own(a, k) && a[k] !== undefined) o[k] = a[k]; return o; };
  const ACTIVE = ['running', 'cancelling'];
  const ENDED = ['completed', 'cancelled', 'failed'];
  const REPORTED = 'Claude session, reported not observed'; // v0.3 keeps adapter names to 40 characters
  const BEAT_REF = /^(passage:[0-9]{1,9}|p[0-9]{1,9})\.b[0-9]{1,2}$/;
  const JOURNAL_POST_BYTES = 96 * 1024;
  const utf8 = new TextEncoder();
  const MAX_TOTAL = 100000; // v0.3 runStarted needs a total; frames beyond it are refused by the store
  /** The session's declared phases, in the v0.3 store's form (lower case letters only). */
  const PHASE = { planning: 'planning', explaining: 'explaining', thinking: 'thinking', reading_docs: 'researching' };
  const TARGET = /^[a-z]+:[A-Za-z0-9_./-]{1,96}(#[A-Za-z0-9_.-]{1,64})?$/;
  const MAX_REFS = 8;

  // ------------------------------------------------------------ bridge components (data only, text rendering)
  function defineComponents() {
    const have = new Set(C.registry());
    const esc = C.util.esc;
    const def = (type, spec) => { if (!have.has(type)) C.define(type, spec); };
    const lineParts = (o) => { const n = String(o.props.text || '').split('\n').length; const f = o.props.first_line || 1; return Array.from({ length: n }, (_, i) => `L${f + i}`); };
    def('bridge-code', { title: 'Code', parts: lineParts, describe: (o, part) => `${part ? 'line ' + part.slice(1) + ' of ' : ''}${o.props.path}`,
      validate: (p) => (typeof p.text === 'string' && typeof p.path === 'string' ? null : 'code needs path and text'),
      runtime: [], render: (x) => `<pre>${esc(x.obj.props.text)}</pre>` });
    def('bridge-note', { title: 'Note', describe: (o) => `note: ${o.props.text}`,
      validate: (p) => (typeof p.text === 'string' ? null : 'note needs text'), render: (x) => `<p>${esc(x.obj.props.text)}</p>` });
    def('bridge-compare', { title: 'Comparison', describe: (o) => `${o.props.left} beside ${o.props.right}`,
      validate: (p) => (typeof p.left === 'string' && typeof p.right === 'string' ? null : 'compare needs left and right'),
      render: (x) => `<p>${esc(x.obj.props.left)} | ${esc(x.obj.props.right)}</p>` });
    def('bridge-assumption', { title: 'Assumption', describe: (o) => `assumption: ${o.props.text}`,
      validate: (p) => (typeof p.text === 'string' ? null : 'assumption needs text'), render: (x) => `<p>${esc(x.obj.props.text)}</p>` });
    def('bridge-question', { title: 'Question', describe: (o) => `question: ${o.props.question}`,
      validate: (p) => (typeof p.question === 'string' ? null : 'question needs text'), render: (x) => `<p>${esc(x.obj.props.question)}</p>` });
    def('bridge-revisit', { title: 'Revisit', describe: (o) => `revisit of ${o.props.correction}`,
      validate: (p) => (Array.isArray(p.items) ? null : 'revisit needs items'), render: (x) => `<p>${esc(x.obj.props.correction)}</p>` });
    // Unknown object types from the session: their data is shown as escaped text, never as markup.
    def('bridge-object', { title: 'Object', describe: (o) => o.props.title || o.id,
      render: (x) => `<p>${esc(x.obj.props.title || x.obj.id)}</p><pre>${esc(JSON.stringify(x.obj.props).slice(0, 600))}</pre>` });
  }

  // ------------------------------------------------------------ session tools -> store commands
  /** Default table for the v0.2.1 store plus the bridge components. A host (v0.3) may pass its own. */
  function defaultTools(x) {
    const ref = x.ref;
    return {
      narrate(a) {
        const refs = new Set();
        for (const id of a.about || []) refs.add(ref(id));
        const cmds = [];
        a.beats.forEach((b) => {
          const d = b.do;
          if (!d) return;
          if (d.verb === 'focus') { const t = ref(d.target); cmds.push({ op: 'focus', id: t.split('#')[0] }); if (t.includes('#')) cmds.push({ op: 'suggest', ids: [t] }); refs.add(t); }
          else if (d.verb === 'unfold') { const t = ref(d.target); cmds.push({ op: 'focus', id: t.split('#')[0] }, { op: 'suggest', ids: [t] }); refs.add(t); }
          else if (d.verb === 'transform') {
            x.notBound(d.target, true);
            if (own(d.to, 'version')) throw Error('this view cannot show an earlier version yet');
            cmds.push({ op: 'patch', id: ref(d.target), props: d.to.props });
          } else if (d.verb === 'annotate') cmds.push({ op: 'show', id: x.newId('note'), type: 'bridge-note', props: { target: ref(d.target), text: d.text, kind: d.kind || 'note' } });
          else if (d.verb === 'compare') cmds.push({ op: 'show', id: x.newId('compare'), type: 'bridge-compare', props: { left: ref(d.left), right: ref(d.right), ...pick(d, ['align', 'highlight']) } });
          else if (d.verb === 'flow') d.path.forEach(ref);
          else if (d.verb === 'assemble') ref(d.target);
          // explain and show_evidence open views in a renderer; their beats are kept in narration(passage).
        });
        const list = [...refs].slice(0, MAX_REFS);
        return [{ op: 'say', text: a.beats.map((b) => b.text).join(' '), refs: list }, ...cmds];
      },
      show(a) {
        x.notBound(a.id, false);
        const type = a.type === 'code' && typeof a.props.path === 'string' ? 'bridge-code' : C.registry().includes(a.type) ? a.type : 'bridge-object';
        if (type === 'decision') throw Error('decision cards belong to the page');
        return [{ op: 'show', id: a.id, type, props: a.props }];
      },
      assume: (a) => [{ op: 'show', id: a.id, type: 'bridge-assumption', props: pick(a, ['text', 'certainty', 'evidence', 'refs']) }],
      ask: (a) => [{ op: 'show', id: 'question:' + a.id, type: 'bridge-question',
        props: { ...pick(a, ['question', 'why', 'options', 'free_text', 'meanwhile']), refs: (a.refs || []).map(ref), answer: null } }],
      propose: (a) => [{ op: 'propose', target: a.target, action: a.action || 'run', summary: a.summary }],
      status: () => [], // the declared phase is kept by the adapter (declared()), the v0.2.1 store has no slice for it
      revisit: (a) => [{ op: 'show', id: 'revisit:' + a.correction, type: 'bridge-revisit', props: { correction: a.correction, items: a.items } }],
      reply(a) {
        if (!a.rewords) return [{ op: 'say', text: a.text }];
        x.ownPassage(a.rewords);
        return [{ op: 'reword', passage: a.rewords, kind: a.style, text: a.text }];
      }
    };
  }

  /**
   * The v0.3 table, narrate first. Every session tool becomes the store's own command, dispatched with the fixed source
   * 'agent'. The helpers keep review N1 to N4: references are checked, decision cards and their targets are not
   * re-created, passage ids are never taken from the message, and only the session's own passages are reworded.
   */
  function v03Tools(x) {
    const ref = x.ref;
    const refOrBeat = (t) => (typeof t === 'string' && BEAT_REF.test(t) ? t : ref(t));
    return {
      narrate(a) {
        (a.about || []).forEach(ref);
        a.beats.forEach((b) => {
          const d = b.do; if (!d) return;
          for (const k of ['target', 'left', 'right']) if (d[k] !== undefined) refOrBeat(d[k]);
          (d.path || []).forEach(ref);
          if (d.verb === 'transform') x.notBound(d.target, true);
        });
        const c = { op: 'narrate', beats: a.beats, ...pick(a, ['title', 'about', 'rests_on', 'pace', 'next', 'alternatives']) };
        const reply = x.pageMsg(a.in_reply_to, a.page_ids); if (reply) c.in_reply_to = reply;
        return [c];
      },
      show(a) {
        x.notBound(a.id, false);
        if (a.type === 'decision') throw Error('decision cards belong to the page');
        if (a.type === 'board' || String(a.id).startsWith('board:')) throw Error('boards come only from the board tool, which the bridge stamps');
        if (a.type === 'code' && typeof a.props.path === 'string' && typeof a.props.text === 'string') {
          const props = { path: a.props.path, lines: a.props.text.split('\n'), ...pick(a.props, ['title', 'first_line', 'version_hash', 'evidence']) };
          return [{ op: 'show', id: a.id, type: 'code', props }];
        }
        const type = C.registry().includes(a.type) ? a.type : 'bridge-object';
        return [{ op: 'show', id: a.id, type, props: a.props }];
      },
      status: (a) => [{ op: 'status', phase: own(PHASE, a.phase) ? PHASE[a.phase] : a.phase, detail: a.detail }],
      assume: (a) => [{ op: 'assume', id: a.id, text: a.text, certainty: a.certainty }],
      ask: (a) => [{ op: 'question', id: a.id, question: a.question, meanwhile: a.meanwhile,
        options: a.options.map((o) => pick(o, ['key', 'label', 'consequence'])), ...pick(a, ['why', 'free_text']), refs: (a.refs || []).map(ref) }],
      propose: (a) => [{ op: 'propose', target: a.target, action: a.action || 'run', summary: a.summary, ...pick(a, ['rests_on']) }],
      revisit(a) {
        const correction = x.correctionOf(a.correction, a.page_ids);
        if (!correction) throw Error(`${a.correction} is not a correction made on this page`);
        return [{ op: 'revisit', correction, items: a.items.map((i) => pick(i, ['id', 'verdict', 'why'])) }];
      },
      reply(a) {
        if (a.rewords) { x.ownPassage(a.rewords); return [{ op: 'reword', passage: a.rewords, kind: a.style, text: a.text }]; }
        const c = { op: 'say', text: a.text }; const reply = x.pageMsg(a.in_reply_to, a.page_ids); if (reply) c.in_reply_to = reply;
        return [c];
      }
    };
  }

  /** 0.5.0: a board message as store commands. The bridge stamped it; the store's board component checks it again.
   *  remove deletes that project's board. Nothing else of the store is touched. */
  const BOARD_FIELDS = ['project', 'title', 'order', 'paused', 'steps', 'workers', 'runs', 'needs', 'as_of', 'rev', 'revs', 'changed_at'];
  function boardCommands(a, state) {
    if (typeof a.project !== 'string' || !/^project:[a-z0-9-]{1,40}$/.test(a.project)) throw Error('a board needs project:slug');
    const id = 'board:' + a.project.slice('project:'.length);
    const have = own(state.objects, id) ? state.objects[id] : null;
    if (have && have.type !== 'board') throw Error(`${id} is not a board`);
    if (a.remove === true) { if (!have) throw Error(`${id} is not on this page`); return [{ op: 'remove', id }]; }
    return [{ op: 'show', id, type: 'board', props: pick(a, BOARD_FIELDS) }];
  }

  /** v0.3: one observed hook record as the store's observe command, under the bridge's own ev id. */
  function observeCommand(r) {
    const tool = typeof r.tool_name === 'string' ? r.tool_name : '';
    const line = (v, n) => String(v).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029<>]+/g, ' ').trim().slice(0, n);
    const READS = ['Read', 'Grep', 'Glob']; const EDITS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
    let kind = 'note'; let detail = '';
    if (r.event === 'PostToolUse') kind = READS.includes(tool) ? 'read' : EDITS.includes(tool) ? 'edit' : tool === 'Bash' ? 'bash' : 'result';
    else if (r.event === 'PreToolUse') detail = `starting ${tool || 'a tool'}`;
    else if (r.event === 'PermissionRequest' || r.event === 'Notification') kind = 'permission';
    else if (r.event === 'Stop') kind = 'idle';
    else if (r.event === 'UserPromptSubmit') detail = 'a prompt was sent in the terminal';
    else if (r.event === 'file_version') detail = `file version ${r.version_hash || ''}`;
    else if (r.event === 'file_unreadable') detail = 'file could not be read';
    const c = { op: 'observe', kind, id: r.id };
    if (tool) c.tool = line(tool, 40);
    const path = typeof r.rel === 'string' ? r.rel : typeof r.path === 'string' ? r.path : '';
    if (path) c.path = line(path.replace(/\\/g, '/'), 200);
    if (typeof r.command === 'string' && r.command) c.command = line(r.command, 200);
    const said = detail || r.summary || r.message || '';
    if (said) c.detail = line(said, 160);
    if (typeof r.at === 'number' && Number.isFinite(r.at) && r.at >= 0) c.at = Math.round(r.at * 1000);
    return c;
  }

  /** review 6: a report must fit the run's current state. Returns the store commands, or throws. */
  function reportCommands(a, state) {
    const r = own(state.execution.runs, a.run) ? state.execution.runs[a.run] : null;
    if (!r) throw Error(`${a.run} is not a run of this page`);
    if (!ACTIVE.includes(r.status)) throw Error(`${a.run} already ended as ${r.status}`);
    if (a.event === 'frame') {
      if (!isPlain(a.frame)) throw Error('a frame report needs a frame object');
      return [{ op: 'runFrame', run: a.run, frame: a.frame }];
    }
    if (a.event !== 'ended' || !ENDED.includes(a.status)) throw Error('ended needs status completed, cancelled or failed');
    const measured = a.status === 'completed' && Number.isInteger(a.wall_ms)
      ? { wallMs: a.wall_ms, increments: r.frames.length, note: 'Wall time reported by the Claude session, not measured by Clarity' } : null;
    return [{ op: 'runEnded', run: a.run, status: a.status, measured }];
  }

  // ------------------------------------------------------------ the adapter
  /**
   * @param options { base, pairCode, tools(x), attention(), fetch, EventSource, storage }  (a token option is ignored)
   * Call attach(store, fresh) once. fresh(store) builds the first canvas when nothing is restored.
   */
  function createBridgeAdapter(options = {}) {
    const base = options.base || global.location.origin;
    const doFetch = options.fetch || global.fetch.bind(global);
    const ES = options.EventSource || global.EventSource;
    const storage = options.storage || global.sessionStorage;
    const SECRET_KEY = 'clarity-bridge-secret';
    let secret = null;
    const hdr = (extra) => ({ ...(extra || {}), ...(secret ? { 'X-Clarity-Secret': secret } : {}) });
    defineComponents();

    let store = null; let pid = null; let session = null; let es = null;
    let v03 = false; let shownConnection = null; // v0.3 store: its connection state as last dispatched
    let lostAt = null; let wasLive = false; // review G4: when the link was lost, null for a tab that never connected
    let lastSeq = 0; let journalCount = 0; let sentUpTo = 0; let restoring = false; let currentSeq = null;
    let journalBroken = null;
    let boarding = false; // 0.5.0: board commands are kept in the bridge's own slot and never journaled (review S10)
    const pendingJournal = []; const pendingAcks = []; const pendingEvents = []; let flushing = false; let timer = null;
    const messages = []; // what Santiago sent, in order: { id, kind, label, state, error }
    const byId = new Map();
    const byPage = new Map(); // 0.5.0: store outbox id -> the message that carried it (review F1)
    const early = new Map(); // status that arrived before the bridge's reply named the message
    const RANK = { queued: 0, sent: 1, offered: 2, read: 3, seen: 4 };
    const REPLACED = 'This tab was replaced. Send it again in the open tab.';
    const raise = (e, st) => { if (e.state !== 'refused' && (RANK[st] || 0) > (RANK[e.state] || 0)) e.state = st; };
    const narration = new Map(); // passage id -> narrate arguments (beats, next, rests_on ...)
    const mine = new Set(); // passages created from session messages
    let activity = []; let intentions = []; let declared = null;
    const status = { connection: 'starting', session: null, restore: null, lost: null, error: null, journalBroken: null, since: null,
      claudeSession: null, pairings: 0, dropped: 0, hooks: null, owner: null, pairNote: null };
    const watchers = new Set();
    const changed = () => {
      syncConnection();
      for (const fn of watchers) { try { fn(api.status()); } catch (e) { if (global.console) global.console.warn(e); } }
    };
    /** v0.3: connected is live, starting is replaying, anything else is disconnected. Never journaled (onCommit skips it). */
    function syncConnection(force) {
      if (!v03 || !store) return;
      const want = force || (status.connection === 'connected' ? 'live' : status.connection === 'starting' ? 'replaying' : 'disconnected');
      if (want === shownConnection) return;
      shownConnection = want;
      // review G4. at is the moment a live link was lost; a tab that was never live has none, so the page can say
      // "Not connected" instead of "Disconnected since". The restore's synchronous 'live' does not count as live.
      if (want === 'live' && !force) wasLive = true;
      if (want === 'disconnected' && wasLive && lostAt === null) lostAt = Date.now();
      if (want === 'live' && !force) lostAt = null;
      const at = want === 'live' ? Date.now() : want === 'disconnected' ? lostAt : null;
      try { store.dispatch({ op: 'connection', state: want, at, ...(session ? { session: String(session).slice(0, 40) } : {}) }, 'adapter'); }
      catch (e) { if (global.console) global.console.warn(e); }
    }

    const url = (path, q = {}) => {
      const u = new URL(path, base);
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v));
      return u.toString();
    };

    async function post(body) {
      const res = await doFetch(new URL('/api/page', base).toString(), {
        method: 'POST', headers: hdr({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ pid, ...body }), credentials: 'omit', cache: 'no-store'
      });
      let out = null; try { out = await res.json(); } catch (e) { out = null; }
      if (res.status === 403 && out && out.unpaired) unpairedNow(out);
      return { status: res.status, out };
    }

    function schedule() { if (!timer) timer = setTimeout(() => { timer = null; flush(); }, 0); }

    /** review R2: a new pairing link cut this tab off. Not the same as being reloaded in another tab. */
    function unpairedNow(info) {
      if (info && Number.isInteger(info.pairings)) status.pairings = info.pairings;
      replacedNow([], 'unpaired');
    }

    /** review B10: this tab no longer talks to the session. Everything not yet sent is refused, visibly. */
    function replacedNow(spliced, why) {
      if (status.connection === 'unpaired') return;
      status.connection = why || 'replaced';
      for (const e of [...(spliced || []), ...pendingEvents.splice(0)]) { e.state = 'refused'; e.error = REPLACED; }
      pendingJournal.length = 0; pendingAcks.length = 0;
      if (es) es.close();
      changed();
    }

    /** Send journal first, then acks and one message per request, in order. */
    async function flush() {
      if (flushing || !pid) return;
      flushing = true;
      try {
        while (pendingJournal.length || pendingAcks.length || pendingEvents.length) {
          if (pendingJournal.length) {
            // 0.4.0: at most 100 entries and about 96 KB per post, below the bridge's 128 KB body limit.
            let n = 0; let bytes = 0;
            while (n < pendingJournal.length && n < 100) {
              const size = utf8.encode(JSON.stringify(pendingJournal[n])).length + 1;
              if (n > 0 && bytes + size > JOURNAL_POST_BYTES) break;
              bytes += size; n += 1;
            }
            const batch = pendingJournal.splice(0, n);
            const r = await post({ journal: batch });
            if (r.status === 409) { replacedNow(); return; }
            if (r.status !== 200) {
              journalBroken = journalBroken || `step ${batch[0].i}: ${(r.out && r.out.error) || 'HTTP ' + r.status}`;
              status.journalBroken = journalBroken; pendingJournal.length = 0; changed();
            }
            continue;
          }
          const acks = pendingAcks.splice(0, 200);
          const events = pendingEvents.splice(0, 1);
          const r = await post({ acks, events: events.map((e) => ({ kind: e.kind, body: e.body })) });
          if (r.status === 409) { replacedNow(events); return; }
          for (const e of events) {
            if (r.status === 200 && r.out && r.out.messages && r.out.messages[0]) {
              e.id = r.out.messages[0]; raise(e, 'sent'); byId.set(e.id, e);
              if (early.has(e.id)) { raise(e, early.get(e.id)); early.delete(e.id); }
            }
            else { e.state = 'refused'; e.error = (r.out && r.out.error) || 'HTTP ' + r.status; }
          }
          changed();
        }
      } catch (err) {
        status.error = 'The bridge did not answer: ' + err.message; changed();
      } finally { flushing = false; }
    }

    function send(kind, body, label) {
      const e = { kind, body, label: label || kind, state: 'queued', id: null };
      messages.push(e);
      if (status.connection === 'replaced' || status.connection === 'unpaired') { e.state = 'refused'; e.error = REPLACED; changed(); return e; }
      pendingEvents.push(e); schedule(); changed();
      return e;
    }

    function onCommit(state, c, source) {
      if (restoring || boarding || journalBroken || c.op === 'connection') return;
      const entry = { i: journalCount++, source, cmd: c };
      if (currentSeq !== null && (source === 'agent' || source === 'adapter')) entry.seq = currentSeq;
      pendingJournal.push(entry);
      if (source === 'human' && c.op === 'decide') {
        const d = state.decisions[c.decision];
        const body = { decision: c.decision, choice: c.choice, config_hash: c.configHash, target: d.target };
        if (d.approved) body.config = d.approved.text;
        send('decision', body, `Your decision: ${c.choice}`);
      }
      schedule();
    }

    function attention() {
      if (typeof options.attention === 'function') return options.attention(store.getState());
      const st = store.getState();
      return { following: !!st.reading.follow, reading: st.reading.passage || null, quiet: !!(st.prefs && st.prefs.quiet), hold: !!(st.prefs && st.prefs.hold),
        behind: Math.max(0, st.conversation.passages.length - 1 - st.playback.position) };
    }

    // -- incoming session messages
    function context(seq) {
      let k = 0;
      return {
        newId: (kind) => `${kind}:s${seq}${k++ ? '-' + k : ''}`,
        ref(r) {
          if (typeof r !== 'string' || !TARGET.test(r)) throw Error(`${r} is not a reference this page accepts`);
          store.resolveRef(r); return r;
        },
        /** review N1: the session cannot re-create a decision card or a target that carried a decision. */
        notBound(id, allowTarget) {
          const st = store.getState();
          for (const d of Object.values(st.decisions)) if (d.target === id && !allowTarget) throw Error(`${id} carries a decision and cannot be re-created`);
          const o = own(st.objects, id) ? st.objects[id] : null;
          if (o && o.type === 'decision') throw Error(`${id} is a decision card`);
        },
        /** v0.3: the store's id of the outbox message a bridge message id (mN) carried, or null. */
        // 0.4.2: ids is the bridge's record of what this page posted (page_ids), used when Claude answered before this
        // page read the bridge's reply that named mN. Each is used only if this store holds that id.
        pageMsg(mid, ids) {
          const e = typeof mid === 'string' ? byId.get(mid) : null; if (e && e.pageMsg) return e.pageMsg;
          const p = isPlain(ids) && typeof ids.reply === 'string' && /^msg:[0-9]{1,9}$/.test(ids.reply) ? ids.reply : null;
          return p && store.getState().outbox.some((o) => o.id === p) ? p : null;
        },
        /** v0.3: the store's correction id behind a bridge message id of kind correct, or null. */
        correctionOf(mid, ids) {
          const e = typeof mid === 'string' ? byId.get(mid) : null;
          if (!e) {
            const c = isPlain(ids) && typeof ids.correction === 'string' && /^corr:[0-9]{1,9}$/.test(ids.correction) ? ids.correction : null;
            return c && own(store.getState().corrections, c) ? c : null;
          }
          if (e.kind !== 'correct') return null;
          if (e.correction) return e.correction;
          const m = e.pageMsg ? store.getState().outbox.find((o) => o.id === e.pageMsg) : null;
          return m && m.correction ? m.correction : null;
        },
        /** review N2: only passages the session wrote can be reworded by it. */
        ownPassage(pid2) {
          const p = store.getState().conversation.passages.find((q) => q.id === pid2);
          if (!p) throw Error('Unknown passage ' + pid2);
          if (p.role === 'you' || p.source !== 'agent' || !mine.has(pid2)) throw Error('Only your own passages can be reworded');
        }
      };
    }
    const toolsFor = () => options.tools || (v03 ? v03Tools : defaultTools);

    /**
     * Apply one wire message. Exposed as receive() for tests; the page itself is trusted code.
     * probe: true applies the same rules without touching the sequence cursor or sending an ack.
     */
    function receive(msg, opts = {}) {
      if (!isPlain(msg) || !Number.isInteger(msg.seq) || msg.seq < 1) return { ok: false, error: 'malformed message' };
      const probe = opts.probe === true;
      if (!probe) {
        if (msg.seq <= lastSeq) return { ok: true, duplicate: true };
        lastSeq = msg.seq;
      }
      let ack;
      try {
        const args = isPlain(msg.args) ? clone(msg.args) : null;
        if (!args) throw Error('arguments must be an object');
        let cmds = []; let source = null;
        if (msg.type === 'status') {
          const e = byId.get(args.message);
          const st = msg.verb === 'seen' ? 'seen' : msg.verb === 'read' ? 'read' : msg.verb === 'offered' ? 'offered' : null;
          if (st && e) raise(e, st);
          else if (st && typeof args.message === 'string' && early.size < 1000) early.set(args.message, RANK[st] > (RANK[early.get(args.message)] || 0) ? st : early.get(args.message));
        } else if (msg.type === 'observed') {
          if (msg.verb === 'activity') {
            activity = [...activity, args].slice(-300);
            if (v03 && typeof args.id === 'string' && !store.getState().activity.some((a) => a.id === args.id)) { source = 'adapter'; cmds = [observeCommand(args)]; }
          } else if (msg.verb === 'intentions') intentions = Array.isArray(args.items) ? args.items : intentions;
          else if (msg.verb === 'status') declared = args;
          else if (msg.verb === 'session') { status.claudeSession = typeof args.session === 'string' ? args.session.slice(0, 100) : null; }
          else if (msg.verb === 'file_version') {
            source = 'adapter';
            const o = own(store.getState().objects, args.id) ? store.getState().objects[args.id] : null;
            const pr = isPlain(args.props) ? args.props : {};
            cmds = [{ op: 'patch', id: args.id, props: v03 && o && o.type === 'code' && typeof pr.text === 'string'
              ? { lines: pr.text.split('\n'), ...pick(pr, ['first_line', 'version_hash', 'evidence']) } : pr }];
          }
          else throw Error('unknown observation');
        } else if (msg.type === 'agent') {
          source = 'agent';
          const table = toolsFor()(context(msg.seq));
          if (typeof msg.verb !== 'string' || !own(table, msg.verb)) throw Error(`${msg.verb} is not something this page shows`);
          cmds = table[msg.verb](args);
          if (msg.verb === 'status') declared = args;
        } else if (msg.type === 'board') {
          if (msg.verb !== 'board') throw Error('unknown board message');
          source = 'agent'; cmds = boardCommands(args, store.getState());
        } else if (msg.type === 'report') {
          if (msg.verb !== 'report_run') throw Error('unknown report');
          source = 'adapter'; cmds = reportCommands(args, store.getState());
        } else throw Error('unknown message type');
        let result = null;
        currentSeq = probe ? null : msg.seq;
        boarding = msg.type === 'board';
        try {
          for (const c of cmds) {
            const out = store.dispatch(c, source); // fixed source, never from the message
            if (c.op === 'say' || c.op === 'narrate') {
              const ps = store.getState().conversation.passages;
              const id = typeof out === 'string' && out.startsWith('passage:') ? out : ps[ps.length - 1].id;
              result = result || id; mine.add(id);
            } else if (c.op === 'question' && typeof out === 'string' && !result) result = out;
            else if (c.op === 'propose' && typeof out === 'string') result = out;
            else if (c.op === 'show' && !result) result = c.id;
          }
        } finally { currentSeq = null; boarding = false; }
        if (msg.verb === 'narrate' && result) narration.set(result, args);
        ack = { seq: msg.seq, ok: true, result: result === null ? null : String(result).slice(0, 200) };
        if (msg.type === 'agent') ack.attention = attention();
        changed();
      } catch (err) {
        ack = { seq: msg.seq, ok: false, error: String((err && err.message) || err).slice(0, 600) };
      }
      if (!probe) { pendingAcks.push(ack); schedule(); }
      return ack;
    }

    const ended = () => ['replaced', 'unpaired', 'closed'].includes(status.connection);
    function lostLink() {
      if (ended()) return;
      status.connection = 'reconnecting';
      if (!status.since) status.since = new Date().toTimeString().slice(0, 5);
      changed();
      setTimeout(connect, 1500);
    }

    /** Open the event stream with a fresh one-time ticket; on any break, ask for a new ticket and try again. */
    async function connect() {
      if (!ES) { status.connection = 'no-eventsource'; changed(); return; }
      if (ended()) return;
      let r;
      try {
        const res = await doFetch(new URL('/api/ticket', base).toString(), { method: 'POST', headers: hdr({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ pid }), credentials: 'omit', cache: 'no-store' });
        let out = null; try { out = await res.json(); } catch (e) { out = null; }
        r = { status: res.status, out };
      } catch (err) { lostLink(); return; }
      if (r.status === 409) { replacedNow(); return; }
      if (r.status === 403 && r.out && r.out.unpaired) { unpairedNow(r.out); return; }
      if (r.status !== 200 || !r.out || typeof r.out.ticket !== 'string') { lostLink(); return; }
      es = new ES(url('/api/events', { ticket: r.out.ticket, since: lastSeq }));
      es.onopen = () => { status.connection = 'connected'; status.since = null; changed(); };
      es.onmessage = (ev) => { let m = null; try { m = JSON.parse(ev.data); } catch (e) { return; } receive(m); };
      es.addEventListener('replaced', () => replacedNow());
      es.addEventListener('unpaired', () => unpairedNow(null));
      es.addEventListener('closed', () => { es.close(); status.connection = 'closed'; status.since = new Date().toTimeString().slice(0, 5); changed(); });
      es.onerror = () => { es.close(); lostLink(); };  // a ticket works once, so the browser's own retry cannot be used
    }

    /** Pair this tab with the code from its link, or reuse the secret this tab already holds. */
    async function pairTab() {
      try { secret = storage.getItem(SECRET_KEY); } catch (e) { secret = null; }
      const code = options.pairCode;
      if (typeof code !== 'string' || !code) return { ok: !!secret };
      const res = await doFetch(new URL('/api/pair', base).toString(), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }), credentials: 'omit', cache: 'no-store' });
      let out = null; try { out = await res.json(); } catch (e) { out = null; }
      if (out && Number.isInteger(out.pairings)) status.pairings = out.pairings;
      if (res.status !== 200 || !out || typeof out.secret !== 'string') {
        if (secret) { status.pairNote = 'This link was already used. This tab is still paired.'; return { ok: true }; }
        return { ok: false, error: (out && out.error) || 'The bridge refused the pairing link (HTTP ' + res.status + ').' };
      }
      secret = out.secret;
      try { storage.setItem(SECRET_KEY, secret); } catch (e) { /* this tab then pairs for this load only */ }
      return { ok: true };
    }

    /** Join a store: restore the journal (review 9) or build a fresh canvas, then listen to the session. */
    async function attach(s, fresh) {
      if (store) throw Error('already attached');
      store = s;
      v03 = isPlain(store.getState().connection);
      store.subscribe(onCommit);
      syncConnection();
      const paired = await pairTab();
      if (!paired.ok) {
        status.connection = 'refused';
        status.error = paired.error || 'This tab is not paired. Ask Claude for a new one-time link (canvas_url) and open it here.';
        changed(); return api.status();
      }
      const res = await doFetch(url('/api/state'), { headers: hdr(), credentials: 'omit', cache: 'no-store' });
      if (res.status !== 200) {
        let out = null; try { out = await res.json(); } catch (e) { out = null; }
        if (out && Number.isInteger(out.pairings)) status.pairings = out.pairings;
        if (out && out.unpaired) { status.connection = 'unpaired'; changed(); return api.status(); }
        status.connection = 'refused'; status.error = (out && out.error) || 'The bridge refused this page (HTTP ' + res.status + ').';
        changed(); return api.status();
      }
      const snap = await res.json();
      status.hooks = snap.hooks && typeof snap.hooks === 'object' ? { on: !!snap.hooks.on, reason: String(snap.hooks.reason || '').slice(0, 300),
        pruned: Number.isInteger(snap.hooks.pruned) ? snap.hooks.pruned : 0 } : null;
      status.owner = typeof snap.owner === 'string' ? snap.owner.slice(0, 80) : null;
      pid = snap.pid; session = snap.session; status.session = session;
      status.claudeSession = typeof snap.claude_session === 'string' ? snap.claude_session : null;
      status.pairings = Number.isInteger(snap.pairings) ? snap.pairings : 0;
      status.dropped = Number.isInteger(snap.dropped) ? snap.dropped : 0;
      let prev = null; try { prev = storage.getItem('clarity-bridge-session'); storage.setItem('clarity-bridge-session', session); } catch (e) { prev = null; }
      if (prev && prev !== session) {
        status.lost = 'The bridge this tab was connected to has ended. Its passages, approvals and runs were not kept, and nothing here says whether its runs finished.';
      }
      const journal = Array.isArray(snap.journal) ? snap.journal : [];
      restoring = true;
      let applied = 0; let failure = null;
      // v0.3 refuses an approval while the state is replaying. A journaled decide is a record of a press already made and
      // reported, so the synchronous replay runs as live; nothing is mounted or pressed in between, and the state
      // returns to replaying before this function yields.
      if (journal.length) syncConnection('live');
      try {
        // 0.5.0: the latest board of each project first, from the bridge's slot, so his replies that name a need resolve.
        for (const b of Array.isArray(snap.boards) ? snap.boards : []) {
          try { for (const c of boardCommands(b, store.getState())) store.dispatch(c, 'agent'); } catch (err) { status.boardsLost = (status.boardsLost || 0) + 1; }
        }
        for (const e of journal) {
          if (e.cmd && e.cmd.op === 'connection') continue;
          try { store.dispatch(e.cmd, e.source); applied += 1; } catch (err) {
            // A reply that named a need of a board since replaced: replay it without the board refs, which only label it.
            const refs = e.cmd && e.cmd.op === 'ask' && Array.isArray(e.cmd.refs) ? e.cmd.refs : null;
            const kept = refs ? refs.filter((r) => !String(r).startsWith('board:')) : null;
            if (kept && kept.length < refs.length) {
              try { store.dispatch({ ...e.cmd, refs: kept }, e.source); applied += 1; status.boardRefsDropped = (status.boardRefsDropped || 0) + 1; continue; } catch (err2) { /* fall through */ }
            }
            failure = `step ${e.i} (${e.cmd && e.cmd.op}): ${err.message}`; break;
          }
        }
      } finally { restoring = false; syncConnection('replaying'); }
      journalCount = journal.length;
      if (journal.length) {
        status.restore = { applied, total: journal.length, failure };
        if (failure) { journalBroken = 'restore stopped at ' + failure; status.journalBroken = journalBroken; }
      }
      for (const [k, v] of Object.entries(snap.passages || {})) { mine.add(k); if (v && v.beats) narration.set(k, v); }
      for (const m of snap.messages || []) {
        const e = { id: m.id, kind: m.kind, label: m.kind, state: m.seen ? 'seen' : m.read ? 'read' : m.offered ? 'offered' : 'sent',
          pageMsg: typeof m.page_msg === 'string' ? m.page_msg : null, correction: typeof m.correction === 'string' ? m.correction : null };
        messages.push(e); byId.set(m.id, e); if (e.pageMsg) byPage.set(e.pageMsg, e);
      }
      activity = snap.observed || []; intentions = snap.intentions || []; declared = snap.status || null;
      if (v03 && !failure) {
        // Observations whose messages were compacted while no page was open: record them so checked beats still verify.
        const have = new Set(store.getState().activity.map((a) => a.id));
        for (const r of activity) {
          if (!isPlain(r) || typeof r.id !== 'string' || have.has(r.id)) continue;
          try { store.dispatch(observeCommand(r), 'adapter'); } catch (e) { /* an observation the store refuses is skipped */ }
        }
      }
      lastSeq = Number.isInteger(snap.acked) ? snap.acked : 0;
      sentUpTo = store.getState().outbox.length;
      if (!journal.length && typeof fresh === 'function') fresh(store);
      connect();
      schedule(); changed();
      return api.status();
    }

    // -- CONTRACT section 7
    /** Send new asks. extra: { intent, anchor, focus } from the renderer (design B3, B5). */
    function deliver(extra = {}) {
      const s = store.getState();
      const msgs = s.outbox.slice(sentUpTo); sentUpTo = s.outbox.length;
      for (const m of msgs) {
        if (v03) { deliverV03(m, s); continue; }
        const body = { text: m.text, refs: m.refs.slice(0, MAX_REFS).map((r) => ({ ref: r.ref, version: r.version, label: String(r.label).slice(0, 80) })),
          reading: { following: !!s.reading.follow, paused: !s.playback.playing }, ...pick(extra, ['intent', 'anchor', 'focus']) };
        send('ask', body, m.text);
      }
      return msgs.length;
    }

    /** v0.3: one outbox message, sent as its kind, with the store's message id so replies map back. */
    function deliverV03(m, s) {
      const beat = (a) => (a && typeof a.passage === 'string' && /^passage:[0-9]{1,9}$/.test(a.passage) ? `${a.passage}.b${Math.min(99, a.beat || 0)}` : null);
      const tag = { page_msg: m.id };
      let e;
      if (m.kind === 'answer') {
        const q = own(s.questions, m.question) ? s.questions[m.question] : null;
        const a = q && q.answer ? q.answer : {};
        e = send('answer', { question: m.question, ...(a.key ? { key: a.key } : {}), ...(a.text ? { text: a.text } : {}), ...tag }, 'Your answer');
      } else if (m.kind === 'correct') {
        e = send('correct', { target: m.target, text: m.text, ...(m.correction ? { correction: m.correction } : {}), ...tag }, 'This is wrong');
        e.correction = m.correction || null;
      } else if (m.kind === 'interrupt') {
        const at = beat(m.anchor);
        e = send('interrupt', { note: m.text.slice(0, 300), ...(at ? { anchor: at } : {}), ...tag }, 'Interrupt Claude');
      } else if (m.kind === 'note' || m.kind === 'adjusted') {
        e = send('note', { text: m.text.slice(0, 2000), ...tag }, 'Note');
      } else {
        const at = beat(m.anchor);
        const body = { text: m.text, refs: m.refs.slice(0, MAX_REFS).map((r) => ({ ref: r.ref, version: r.version, label: String(r.label).slice(0, 80) })),
          reading: { following: !!s.reading.follow, paused: !s.playback.playing, quiet: !!s.prefs.quiet },
          ...(m.intent === 'why' || m.intent === 'show' ? { intent: m.intent } : {}), ...(at ? { anchor: at } : {}), ...tag };
        // review G7. "Ask Claude to recheck" names its decision; the bridge quotes the correction that marked it.
        if (typeof m.decision === 'string' && /^decision:[0-9]{1,9}$/.test(m.decision)) {
          body.decision = m.decision;
          // The store marks a decision with a list of correction ids (review G2; one id in builds before that). The message
          // names the one his button was for when the store kept it, else the only one. With several and none named,
          // the bridge says no correction was named rather than guess.
          const raw = own(s.marks, m.decision) ? s.marks[m.decision] : null;
          const list = (Array.isArray(raw) ? raw : [raw]).filter((c) => typeof c === 'string' && /^corr:[0-9]{1,9}$/.test(c));
          // 0.4.2: the skin's ask names the correction its button was for; that is used whenever the store knows it.
          const named = typeof m.correction === 'string' && /^corr:[0-9]{1,9}$/.test(m.correction) && own(s.corrections, m.correction) ? m.correction : null;
          const corr = named || (list.length === 1 ? list[0] : null);
          if (corr) body.correction = corr;
        }
        e = send('ask', body, m.text);
      }
      e.pageMsg = m.id; byPage.set(m.id, e);
    }

    /** A live wording arrives later from the session; this returns null now (an existing wording is local). */
    function reword(passageId, kind) {
      const p = store.getState().conversation.passages.find((x) => x.id === passageId);
      if (!p) throw Error('Unknown passage ' + passageId);
      const style = kind === 'plain' || kind === 'expand' ? kind : null;
      if (!style) throw Error('Only plain and expand go to the session');
      send('reword', { passage: passageId, style }, `${style === 'plain' ? 'Simpler' : 'Longer'} wording`);
      return null;
    }

    function requestRun(decisionId) {
      const gate = store.checkGate(decisionId);
      if (!gate.ok) {
        store.dispatch({ op: 'runRefused', decision: decisionId, reason: gate.reason }, 'adapter');
        return { ok: false, reason: gate.reason };
      }
      if (status.connection !== 'connected') {
        const reason = 'The bridge is not connected, so nothing can be started';
        store.dispatch({ op: 'runRefused', decision: decisionId, reason }, 'adapter');
        return { ok: false, reason };
      }
      const s = store.getState();
      const run = `run:${session}-${s.execution.order.length + 1}`;
      if (own(s.execution.runs, run)) return { ok: false, reason: 'run id already used' }; // review 6
      const d = s.decisions[decisionId];
      const inc = gate.config && gate.config.increments;
      const total = Number.isInteger(inc) && inc >= 1 && inc <= MAX_TOTAL ? inc : MAX_TOTAL; // v0.3 needs a whole number
      store.dispatch({ op: 'runStarted', run, decision: decisionId, total, at: Date.now(), adapter: REPORTED }, 'adapter');
      send('run_request', { run, decision: decisionId, config_hash: d.configHash, variant: gate.variant, config: C.util.canonical(gate.config), target: d.target }, 'Start the run');
      return { ok: true, run };
    }

    function cancel(runId) {
      const r = own(store.getState().execution.runs, runId) ? store.getState().execution.runs[runId] : null;
      if (!r || r.status !== 'running') return { ok: false, reason: 'Run is not active' };
      store.dispatch({ op: 'runCancelling', run: runId }, 'adapter');
      send('cancel', { run: runId }, 'Stop the run');
      return { ok: true, note: 'Asked the session to stop. It reports when it has.' };
    }

    // -- beyond section 7, for the design's dialogue
    function interrupt(note, anchor) {
      send('interrupt', { ...(note ? { note: String(note).slice(0, 300) } : {}), ...(anchor ? { anchor } : {}) }, 'Interrupt Claude');
    }
    function correct(target, textIn) { send('correct', { target, text: String(textIn).slice(0, 2000) }, 'This is wrong'); }
    function note(textIn) { send('note', { text: String(textIn).slice(0, 2000) }, 'Note'); }
    function answer(questionId, choice) {
      const oid = 'question:' + questionId;
      const o = store.getState().objects[oid];
      if (!o || o.type !== 'bridge-question') throw Error('Unknown question ' + questionId);
      if (o.props.answer) throw Error('Already answered');
      const ans = pick(choice || {}, ['key', 'text']);
      if (!ans.key && !ans.text) throw Error('Choose an option or write an answer');
      store.dispatch({ op: 'patch', id: oid, props: { answer: ans } }, 'human');
      send('answer', { question: questionId, ...ans }, 'Your answer');
    }

    function destroy() { if (es) es.close(); watchers.clear(); }

    const api = {
      kind: 'CLAUDE', label: 'Claude Code session through the clarity bridge', live: true,
      runs: 'reported', // review G4: runs are reported by the session, never observed by this page (not 'real', not mock)
      deliver, reword, requestRun, cancel, destroy,
      attach, interrupt, correct, note, answer, receive,
      messages: () => messages.map((e) => ({ id: e.id, kind: e.kind, label: e.label, state: e.state, error: e.error || null, pageMsg: e.pageMsg || null })),
      /** 0.5.0 (review F1): what became of the store's outbox message pageMsgId. { state, error } or null when this tab
       *  holds no record of it leaving (a reload keeps only what reached the bridge). */
      delivery(pageMsgId) { const e = byPage.get(pageMsgId); return e ? { state: e.state, error: e.error || null } : null; },
      narration: (passageId) => (narration.has(passageId) ? clone(narration.get(passageId)) : null),
      activity: () => clone(activity), intentions: () => clone(intentions), declared: () => (declared ? clone(declared) : null),
      status: () => ({ ...status, lastSeq, journal: journalCount }),
      onStatus(fn) { watchers.add(fn); return () => watchers.delete(fn); }
    };
    return api;
  }

  /**
   * review 10. Header words from the mounted adapter's live flag and connection, never from a message.
   * Returns { tag, text, tone } with tone 'mock' | 'live' | 'warn'.
   */
  function adapterBanner(adapter) {
    if (!adapter || adapter.live !== true) {
      return { tag: (adapter && adapter.kind) || 'MOCK', tone: 'mock', text: 'MOCK adapter. Scripted replies, not a Claude session. No real computation runs.' };
    }
    const st = typeof adapter.status === 'function' ? adapter.status() : { connection: 'unknown' };
    const since = st.since ? ` since ${st.since}` : '';
    const words = {
      connected: 'Connected to a Claude Code session. Replies come from that session. Runs are reported by the session, not observed by this page.',
      starting: 'Connecting to the Claude Code session.',
      reconnecting: `Disconnected${since}. Nothing after this time is live. Trying again.`,
      closed: `Disconnected${since}. The session has ended or the bridge stopped. Nothing you send reaches Claude.`,
      replaced: 'This canvas was opened in another tab. This tab no longer talks to the session.',
      unpaired: 'Another browser paired with a new link. If that was not you, tell Claude and do not trust approvals here.',
      refused: 'The bridge refused this page. Ask Claude for a new one-time link (canvas_url) and open it.'
    };
    return { tag: 'LIVE', tone: st.connection === 'connected' ? 'live' : 'warn', text: words[st.connection] || 'Connection state unknown.' };
  }

  C.createBridgeAdapter = createBridgeAdapter;
  C.adapterBanner = adapterBanner;
})(typeof window !== 'undefined' ? window : globalThis);
