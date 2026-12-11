/* Clarity A2 board model (Slice 1, "See it").
 * The board is declared state, one per project: steps, workers, runs and what needs Santiago. It arrives from the
 * bridge's board tool (0.5.0) or, in MOCK, from the sample fixture, always fully replacing that project's board.
 * This file holds only data rules: the strict page side check (review S1 to S11), the revision stamp that keys the
 * page-local look state, the needs list, ages and the look store. Nothing here renders or touches the DOM.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;
  const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
  const ID = /^[a-z0-9-]{1,30}$/;
  const PROJECT = /^project:[a-z0-9-]{1,40}$/;
  // One line. The page renders every label as text, so angle brackets are allowed here (the bridge refuses them).
  // review F9: no bidirectional controls either, so a label cannot reorder the words around it.
  const LINE = /^[^\u0000-\u001f\u007f\u0085\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]*$/;
  const ITEM_KEY = /^(step|run|need|worker):[a-z0-9_-]{1,40}$/;
  const ROLES = ['builder', 'reviewer', 'researcher', 'writer', 'checker', 'fresh_reader', 'planner'];
  const PHASES = ['reading', 'planning', 'editing', 'testing', 'waiting_you', 'waiting_run'];
  const STEP_STATES = ['done', 'now', 'next', 'waiting_you', 'blocked'];
  const RUN_STATES = ['queued', 'running', 'ended', 'failed'];
  const WHERE = ['here', 'cluster', 'other_session'];
  const ACTIVE = ['queued', 'running'];
  const STALE_MIN = 30;
  const MAX_BOARD_BYTES = 16384; // review S10: each board has its own byte cap
  const FIELDS = ['project', 'title', 'order', 'paused', 'steps', 'workers', 'runs', 'needs'];
  const STAMPS = ['as_of', 'rev', 'revs', 'changed_at'];
  const OPEN = ['pending', 'adjusting'];

  const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const text = (v, max, min = 1) => typeof v === 'string' && v.length >= min && v.length <= max && LINE.test(v);
  function closed(o, allowed, required, where) {
    if (!isPlain(o)) return `${where} must be an object`;
    for (const k of Object.keys(o)) if (!allowed.includes(k)) return `${where}.${k} is not an accepted field`;
    for (const k of required) if (!own(o, k)) return `${where}.${k} is required`;
    return null;
  }
  function uniqueIds(list, where) {
    const seen = new Set();
    for (const x of list) { if (seen.has(x.id)) return `${where} id ${x.id} is used twice`; seen.add(x.id); }
    return null;
  }

  /** The declared fields of a board call, checked as the bridge checks them, except that angle brackets are allowed
   *  (they are rendered as text). Returns an error in plain words, or null. */
  function argsError(a) {
    let e = closed(a, FIELDS, ['project', 'title', 'order', 'steps'], 'board'); if (e) return e;
    if (typeof a.project !== 'string' || !PROJECT.test(a.project)) return 'board.project must look like project:name';
    if (!text(a.title, 40)) return 'board.title is one line of 1 to 40 characters';
    if (!intIn(a.order, 0, 99)) return 'board.order is a whole number from 0 to 99';
    if (own(a, 'paused') && typeof a.paused !== 'boolean') return 'board.paused is true or false';
    const steps = a.steps; const workers = own(a, 'workers') ? a.workers : []; const runs = own(a, 'runs') ? a.runs : []; const needs = own(a, 'needs') ? a.needs : [];
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 12) return 'board.steps holds 1 to 12 steps';
    if (!Array.isArray(workers) || workers.length > 6) return 'board.workers holds at most 6 workers';
    if (!Array.isArray(runs) || runs.length > 4) return 'board.runs holds at most 4 runs';
    if (!Array.isArray(needs) || needs.length > 8) return 'board.needs holds at most 8 items';
    for (const [i, s] of steps.entries()) {
      e = closed(s, ['id', 'label', 'state'], ['id', 'label', 'state'], `board.steps[${i}]`); if (e) return e;
      if (typeof s.id !== 'string' || !ID.test(s.id)) return `board.steps[${i}].id must be lower case letters, digits or dashes`;
      if (!text(s.label, 40)) return `board.steps[${i}].label is one line of 1 to 40 characters`;
      if (!STEP_STATES.includes(s.state)) return `board.steps[${i}].state must be one of ${STEP_STATES.join(', ')}`;
    }
    for (const [i, r] of runs.entries()) {
      e = closed(r, ['id', 'label', 'done', 'total', 'unit', 'state', 'where', 'heard_min'], ['id', 'label', 'done', 'total', 'state', 'where', 'heard_min'], `board.runs[${i}]`); if (e) return e;
      if (typeof r.id !== 'string' || !ID.test(r.id)) return `board.runs[${i}].id must be lower case letters, digits or dashes`;
      if (!text(r.label, 40)) return `board.runs[${i}].label is one line of 1 to 40 characters`;
      if (own(r, 'unit') && !text(r.unit, 12, 0)) return `board.runs[${i}].unit is one line of at most 12 characters`;
      if (!intIn(r.total, 1, 100000)) return `board.runs[${i}].total is a whole number from 1 to 100000`;
      if (!intIn(r.done, 0, r.total)) return `board.runs[${i}].done is a whole number from 0 to total`;
      if (!RUN_STATES.includes(r.state)) return `board.runs[${i}].state must be one of ${RUN_STATES.join(', ')}`;
      if (r.state === 'queued' && r.done > 0) return `board.runs[${i}] is queued but reports progress`;
      if (!WHERE.includes(r.where)) return `board.runs[${i}].where must be one of ${WHERE.join(', ')}`;
      if (!intIn(r.heard_min, 0, 100000)) return `board.runs[${i}].heard_min is a whole number from 0 to 100000`;
    }
    for (const [i, n] of needs.entries()) {
      e = closed(n, ['id', 'text', 'step'], ['id', 'text', 'step'], `board.needs[${i}]`); if (e) return e;
      if (typeof n.id !== 'string' || !ID.test(n.id)) return `board.needs[${i}].id must be lower case letters, digits or dashes`;
      if (!text(n.text, 120)) return `board.needs[${i}].text is one line of 1 to 120 characters`;
    }
    for (const [i, w] of workers.entries()) {
      e = closed(w, ['role', 'at', 'doing', 'phase', 'heard_min'], ['role', 'at', 'doing', 'phase', 'heard_min'], `board.workers[${i}]`); if (e) return e;
      if (!ROLES.includes(w.role)) return `board.workers[${i}].role must be one of ${ROLES.join(', ')}`;
      if (!text(w.doing, 60)) return `board.workers[${i}].doing is one line of 1 to 60 characters`;
      if (!PHASES.includes(w.phase)) return `board.workers[${i}].phase must be one of ${PHASES.join(', ')}`;
      if (!intIn(w.heard_min, 0, 100000)) return `board.workers[${i}].heard_min is a whole number from 0 to 100000`;
    }
    // review S4: referential integrity on the same board, and no duplicate ids
    e = uniqueIds(steps, 'step') || uniqueIds(runs, 'run') || uniqueIds(needs, 'need'); if (e) return e;
    const stepOf = new Map(steps.map((s) => [s.id, s]));
    for (const [i, w] of workers.entries()) {
      if (!stepOf.has(w.at)) return `board.workers[${i}].at names a step that is not on this board`;
      // review S5: the hourglass on a worker agrees with the station and the panel
      if (w.phase === 'waiting_you' && stepOf.get(w.at).state !== 'waiting_you') return `board.workers[${i}] waits for you at a step that is not waiting for you`;
      if (w.phase === 'waiting_run' && !runs.some((r) => r.state === 'running')) return `board.workers[${i}] waits for a run but no run on this board is running`;
    }
    for (const [i, n] of needs.entries()) {
      if (!stepOf.has(n.step)) return `board.needs[${i}].step names a step that is not on this board`;
      if (stepOf.get(n.step).state === 'done') return `board.needs[${i}] sits on a done step`;
    }
    for (const s of steps) if (s.state === 'waiting_you' && !needs.some((n) => n.step === s.id)) return `step ${s.id} waits for you but no need is on it`;
    // review S9: a paused project cannot draw a live run
    if (a.paused === true && runs.some((r) => ACTIVE.includes(r.state))) return 'a paused board cannot have a queued or running run';
    // review F7 c: nor wait for him. A paused board's need would be hidden from the corner and its link would open another item.
    if (a.paused === true && (needs.length || steps.some((s) => s.state === 'waiting_you'))) return 'a paused board cannot wait for you';
    return null;
  }

  /** Item keys of a board and the part of each item that counts as a change. Progress (done) and ages (heard_min)
   *  are not news, so they never bump an item's revision. Workers are keyed by role and occurrence. */
  function itemsOf(a) {
    const out = new Map();
    for (const s of a.steps || []) out.set('step:' + s.id, JSON.stringify([s.label, s.state]));
    for (const r of a.runs || []) out.set('run:' + r.id, JSON.stringify([r.label, r.state, r.where, r.total, r.unit || '']));
    for (const n of a.needs || []) out.set('need:' + n.id, JSON.stringify([n.text, n.step]));
    const k = {};
    for (const w of a.workers || []) { k[w.role] = (k[w.role] || 0) + 1; out.set(`worker:${w.role}-${k[w.role]}`, JSON.stringify([w.at, w.doing, w.phase])); }
    return out;
  }

  /** Stamp a board call as the bridge does: as_of (ms), rev (the call's sequence), revs, the revision at which each
   *  item last changed, and changed_at, the time (ms) of that change. An item unchanged since prev keeps both. A reply
   *  of his counts for a need only if he sent it after the need's changed_at (review F6). The MOCK fixture uses this;
   *  the bridge has the same rule in Python. */
  function stamp(prev, a, seq, now) {
    const before = prev ? itemsOf(prev) : new Map();
    const revs = {}; const changedAt = {};
    for (const [k, sig] of itemsOf(a)) {
      const keep = prev && before.get(k) === sig && prev.revs && Number.isInteger(prev.revs[k]);
      revs[k] = keep ? prev.revs[k] : seq;
      changedAt[k] = keep && prev.changed_at && typeof prev.changed_at[k] === 'number' ? prev.changed_at[k] : now;
    }
    return { ...JSON.parse(JSON.stringify(a)), as_of: now, rev: seq, revs, changed_at: changedAt };
  }

  /** The full store check of a board object's props: the declared fields, the stamps and the byte cap. */
  function boardError(p) {
    if (!isPlain(p)) return 'board props must be an object';
    const decl = {};
    for (const k of Object.keys(p)) {
      if (k === 'params') { if (!isPlain(p.params) || Object.keys(p.params).length) return 'a board has no parameters'; continue; }
      if (STAMPS.includes(k)) continue;
      decl[k] = p[k];
    }
    const e = argsError(decl); if (e) return e;
    if (typeof p.as_of !== 'number' || !Number.isFinite(p.as_of) || p.as_of < 0) return 'board.as_of is stamped by the bridge, in ms';
    if (!intIn(p.rev, 1, Number.MAX_SAFE_INTEGER)) return 'board.rev is stamped by the bridge';
    if (!isPlain(p.revs)) return 'board.revs is stamped by the bridge';
    const keys = itemsOf(decl);
    for (const [k, v] of Object.entries(p.revs)) {
      if (!ITEM_KEY.test(k) || !keys.has(k)) return `board.revs names ${k.slice(0, 40)}, which is not an item of this board`;
      if (!intIn(v, 1, p.rev)) return `board.revs.${k} is not a revision of this board`;
    }
    for (const k of keys.keys()) if (!own(p.revs, k)) return `board.revs misses ${k}`;
    if (!isPlain(p.changed_at)) return 'board.changed_at is stamped by the bridge';
    for (const [k, v] of Object.entries(p.changed_at)) {
      if (!keys.has(k)) return `board.changed_at names ${k.slice(0, 40)}, which is not an item of this board`;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > p.as_of) return `board.changed_at.${k} is not a time of this board`;
    }
    for (const k of keys.keys()) if (!own(p.changed_at, k)) return `board.changed_at misses ${k}`;
    if (JSON.stringify(p).length > MAX_BOARD_BYTES) return `a board is at most ${MAX_BOARD_BYTES} characters`;
    return null;
  }

  const slugOf = (project) => project.slice('project:'.length);
  const boardIdOf = (project) => 'board:' + slugOf(project);
  /** review S1: board runs live in their own namespace, run:slug/name, and never merge into execution.runs. */
  const boardRunId = (p, r) => `run:${slugOf(p.project)}/${r.id}`;

  if (C && typeof C.define === 'function' && !C.registry().includes('board')) {
    // review S7: a store component whose parts are its need ids, so refs board:slug#need-id resolve under CONTRACT 1.
    C.define('board', {
      title: 'Board',
      parts: (o) => (o.props.needs || []).map((n) => n.id),
      describe: (o, part) => {
        const n = part ? (o.props.needs || []).find((x) => x.id === part) : null;
        return n ? `need ${part} on the ${o.props.title} board, ${n.text}`.slice(0, 160) : `the ${o.props.title} board`;
      },
      validate: boardError,
      // The v0.3 shell, if it ever shows a board, gets escaped text only. A2 draws boards itself (clarity-a2.js).
      render: (ctx) => `<p>${C.util.esc(ctx.obj.props.title)}</p>`
    });
  }

  // ------------------------------------------------------------ reading the store
  /** Boards in the store, by order, ties by first appearance (review S11). Paused boards are kept apart by the caller. */
  function boards(state) {
    const list = [];
    state.order.forEach((id, i) => { const o = state.objects[id]; if (o && o.type === 'board') list.push({ o, i }); });
    list.sort((x, y) => (x.o.props.order - y.o.props.order) || (x.i - y.i));
    return list.map((x) => x.o);
  }

  const minutes = (ms) => Math.max(0, Math.floor(ms / 60000));
  /** review S2, S3: a displayed age advances from as_of. */
  const boardAge = (p, now) => minutes(now - p.as_of);
  const itemAge = (p, heard, now) => heard + boardAge(p, now);
  const stale = (age) => age >= STALE_MIN;

  /** review S1: runs that are going on, from execution.runs plus every board's queued or running runs. Each has fresh:
   *  false when its board or the run itself was last heard 30 min or more before now (review F3). Without now, all are
   *  fresh. */
  function activeRuns(state, now) {
    const out = [];
    for (const id of state.execution.order) { const r = state.execution.runs[id]; if (r && ['running', 'cancelling'].includes(r.status)) out.push({ id, kind: 'store', run: r, fresh: true }); }
    for (const b of boards(state)) {
      for (const r of b.props.runs || []) {
        if (!ACTIVE.includes(r.state)) continue;
        const fresh = typeof now !== 'number' || !(stale(boardAge(b.props, now)) || stale(itemAge(b.props, r.heard_min, now)));
        out.push({ id: boardRunId(b.props, r), kind: 'board', board: b, run: r, fresh });
      }
    }
    return out;
  }

  /** review F3: the workers of active boards, each with fresh false when last heard 30 min or more ago. */
  function workersOf(state, now) {
    const out = [];
    for (const b of boards(state)) {
      if (b.props.paused) continue;
      for (const w of b.props.workers || []) {
        const fresh = typeof now !== 'number' || !(stale(boardAge(b.props, now)) || stale(itemAge(b.props, w.heard_min, now)));
        out.push({ board: b, worker: w, fresh });
      }
    }
    return out;
  }

  const DELIVERED = ['sent', 'offered', 'read', 'seen'];
  const allSent = () => ({ state: 'sent', error: null });
  /** What became of an outbox message: { state, error }. state is queued, sent, offered, read, seen, refused or unknown
   *  (the page holds no record of it reaching the bridge). The caller supplies the adapter's record; MOCK has none. */
  const deliveryOf = (delivery, m) => { const d = (delivery || allSent)(m); return d && typeof d.state === 'string' ? d : { state: 'unknown', error: null }; };

  /**
   * review S7, F1, F6: his latest reply to a need. { state, at, text, error } or null when he has not replied since the
   * need last changed. state is delivered (it reached the bridge), queued, or not_sent (refused, or no record that it
   * left this page). A reply older than the need's current wording does not count.
   */
  function replyTo(state, b, needId, delivery) {
    const ref = `${b.id}#${needId}`; const since = b.props.changed_at ? b.props.changed_at['need:' + needId] : null;
    let last = null;
    for (const m of state.outbox) {
      if (!(m.refs || []).some((r) => r.ref === ref)) continue;
      if (typeof since === 'number' && !(typeof m.at === 'number' && m.at >= since)) continue;
      last = m;
    }
    if (!last) return null;
    const d = deliveryOf(delivery, last);
    const st = DELIVERED.includes(d.state) ? 'delivered' : d.state === 'queued' ? 'queued' : 'not_sent';
    return { state: st, at: typeof last.at === 'number' ? last.at : null, text: last.text, error: d.error || null, msg: last.id };
  }
  /** review S7 after F1: when a reply that reached Claude was sent, else null. */
  function answeredAt(state, b, needId, delivery) {
    const r = replyTo(state, b, needId, delivery);
    return r && r.state === 'delivered' ? (r.at === null ? 0 : r.at) : null;
  }

  /** What needs him, in the design's order: open decisions, open questions, answers of his that did not reach Claude
   *  (review F1), then board needs without a reply that reached Claude. Each item has a stable key. Answered needs stay
   *  on the board with their note but leave the count. delivery(outboxMessage) gives the adapter's record. */
  function needs(state, delivery) {
    const out = [];
    for (const id of state.decisionOrder) { const d = state.decisions[id]; if (OPEN.includes(d.status)) out.push({ key: 'decision:' + id, kind: 'decision', decision: d }); }
    for (const id of state.questionOrder) { const q = state.questions[id]; if (q.status === 'open') out.push({ key: 'question:' + id, kind: 'question', question: q }); }
    for (const m of state.outbox) {
      if (m.kind !== 'answer' || !own(state.questions, m.question)) continue;
      const d = deliveryOf(delivery, m);
      if (d.state === 'refused' || d.state === 'unknown') out.push({ key: 'undelivered:' + m.id, kind: 'undelivered', msg: m, question: state.questions[m.question], error: d.error || null });
    }
    for (const b of boards(state)) {
      if (b.props.paused) continue;
      for (const n of b.props.needs || []) {
        const r = replyTo(state, b, n.id, delivery);
        if (r && r.state === 'delivered') continue;
        out.push({ key: `need:${b.id}#${n.id}`, kind: 'need', board: b, need: n, reply: r });
      }
    }
    return out;
  }

  /** The board a question is about: the first ref onto a board, else null ("Not tied to a project"). */
  function boardOfRefs(state, refs) {
    for (const r of refs || []) { const id = String(r).split('#')[0]; const o = own(state.objects, id) ? state.objects[id] : null; if (o && o.type === 'board') return o; }
    return null;
  }

  // ------------------------------------------------------------ look state (review ruling 2)
  /**
   * Page-local look state in localStorage. Keys are session id + board id + item key, valued by the bridge-assigned
   * revision, never by Claude's text (condition i). Missing, corrupt or cleared storage marks everything changed
   * (condition ii). The caller never writes seen while unfocused, replaying or disconnected (condition iii).
   */
  function createLook(storage, name = 'clarity-a2-look-v1', limit = 3000) {
    let data = null;
    function load() {
      if (data) return data;
      let raw = null; try { raw = storage ? storage.getItem(name) : null; } catch (e) { raw = null; }
      let parsed = null; try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { parsed = null; }
      data = isPlain(parsed) && parsed.v === 1 && isPlain(parsed.seen) ? { v: 1, seen: Object.assign(Object.create(null), parsed.seen), at: typeof parsed.at === 'number' ? parsed.at : null }
        : { v: 1, seen: Object.create(null), at: null };
      return data;
    }
    const keyOf = (session, boardId, item) => `${session}|${boardId}|${item}`;
    return {
      changed(session, boardId, item, rev) { const v = load().seen[keyOf(session, boardId, item)]; return !(Number.isInteger(v) && v >= rev); },
      lookedAt: () => load().at,
      /** Record items as seen: [[boardId, itemKey, rev]]. */
      markSeen(session, items, now) {
        if (!items.length) return;
        const d = load();
        for (const [b, k, rev] of items) { const key = keyOf(session, b, k); delete d.seen[key]; d.seen[key] = rev; }
        const keys = Object.keys(d.seen); for (const k of keys.slice(0, Math.max(0, keys.length - limit))) delete d.seen[k];
        d.at = now;
        try { if (storage) storage.setItem(name, JSON.stringify({ v: 1, seen: d.seen, at: d.at })); } catch (e) { /* storage full or off: the marks stay for this load */ }
      },
      reset() { data = null; }
    };
  }

  /** The changed items of one board for a session: [{key, rev, label}]. */
  function changedOf(look, session, b) {
    const p = b.props; const out = [];
    const title = p.title;
    const words = { done: 'is done', now: 'is now current', next: 'is next', waiting_you: 'waits for you', blocked: 'is blocked',
      queued: 'is queued', running: 'is running', ended: 'ended', failed: 'failed' };
    const role = (r) => r.replace('_', ' ');
    for (const s of p.steps) { const k = 'step:' + s.id; if (look.changed(session, b.id, k, p.revs[k])) out.push({ key: k, rev: p.revs[k], words: `${title}, ${s.label} ${words[s.state]}` }); }
    for (const r of p.runs || []) { const k = 'run:' + r.id; if (look.changed(session, b.id, k, p.revs[k])) out.push({ key: k, rev: p.revs[k], words: `${title}, run ${r.label} ${words[r.state]}` }); }
    for (const n of p.needs || []) { const k = 'need:' + n.id; if (look.changed(session, b.id, k, p.revs[k])) out.push({ key: k, rev: p.revs[k], words: `${title}, new for you, ${n.text}` }); }
    const cnt = {};
    for (const w of p.workers || []) { cnt[w.role] = (cnt[w.role] || 0) + 1; const k = `worker:${w.role}-${cnt[w.role]}`; if (look.changed(session, b.id, k, p.revs[k])) out.push({ key: k, rev: p.revs[k], words: `${title}, the ${role(w.role)} is ${w.doing}` }); }
    return out;
  }

  C.board = { argsError, boardError, stamp, itemsOf, boards, activeRuns, workersOf, needs, answeredAt, replyTo, deliveryOf, boardOfRefs, createLook, changedOf,
    boardAge, itemAge, stale, slugOf, boardIdOf, boardRunId,
    ROLES, PHASES, STEP_STATES, RUN_STATES, WHERE, STALE_MIN, MAX_BOARD_BYTES };
})(typeof window !== 'undefined' ? window : globalThis);
