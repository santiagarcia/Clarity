/* Clarity core v0.3.0 (logic unchanged from v0.2.1)
 * Shared state, component registry, command contract, versioned conversation,
 * configuration-bound decisions, and the execution gate.
 * Pure logic: no DOM access, no network, no eval. Runs in any modern browser.
 */
(function (global) {
  'use strict';
  const VERSION = '0.3.0';

  // ---------------------------------------------------------------- helpers
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** Own-property lookup. Inherited names such as constructor or __proto__ are never found. */
  const own = (obj, key) => (obj != null && typeof key === 'string' && Object.hasOwn(obj, key) ? obj[key] : undefined);

  /** Stable JSON: object keys sorted recursively, so equal configurations serialize equally. */
  function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (isPlain(value)) return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Non-finite number in configuration');
    return JSON.stringify(value);
  }

  /** 53-bit cyrb53 fingerprint of a string, as 14 hex digits. Display and indexing only; it is NOT cryptographic.
   *  The gate also compares the full canonical configuration text, so a collision cannot authorize a run. */
  function fingerprint(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
  }

  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  /** Merge plain objects recursively. Arrays and scalars replace. A null value deletes the key. */
  function deepMerge(base, change) {
    const out = isPlain(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(change)) {
      if (FORBIDDEN.includes(k)) throw Error('Forbidden key ' + k);
      if (v === null) delete out[k];
      else if (isPlain(v) && isPlain(out[k])) out[k] = deepMerge(out[k], v);
      else out[k] = clone(v);
    }
    return out;
  }

  // --------------------------------------------------------------- registry
  const registry = new Map();
  const PARAM_KINDS = ['int', 'number', 'enum', 'bool'];
  const VIEW_KINDS = ['int', 'number', 'string', 'record', 'map'];

  function checkViewSchema(type, path, f) {
    if (!isPlain(f) || !VIEW_KINDS.includes(f.kind)) throw Error(`${type}.view.${path}: kind must be one of ${VIEW_KINDS}`);
    if (f.kind === 'record') { if (!isPlain(f.fields)) throw Error(`${type}.view.${path}: record needs fields`); for (const [k, g] of Object.entries(f.fields)) checkViewSchema(type, path + '.' + k, g); }
    if (f.kind === 'map') { if (f.keys !== 'parts') throw Error(`${type}.view.${path}: map keys must be 'parts'`); checkViewSchema(type, path + '.*', f.of); }
  }

  /**
   * Register a component type. See EXTENDING.md for the full contract.
   * spec: { title, describe(obj), parts(obj), params, actions, events, runtime, view, decision, validate(props), render(ctx) }
   */
  function define(type, spec) {
    if (typeof type !== 'string' || !/^[a-z][a-z0-9-]*$/.test(type)) throw Error('Component type must be lowercase letters, digits, dashes');
    if (registry.has(type)) throw Error('Component already defined: ' + type);
    if (!isPlain(spec)) throw Error('spec must be an object');
    const params = spec.params || {};
    for (const [name, p] of Object.entries(params)) {
      if (!PARAM_KINDS.includes(p.kind)) throw Error(`${type}.${name}: kind must be one of ${PARAM_KINDS}`);
      if (p.kind === 'enum' && (!Array.isArray(p.options) || !p.options.length)) throw Error(`${type}.${name}: enum needs options`);
      if (!('default' in p)) throw Error(`${type}.${name}: default required`);
    }
    for (const [name, a] of Object.entries(spec.actions || {})) {
      if (typeof a.run !== 'function') throw Error(`${type}.${name}: action needs run(ctx)`);
    }
    for (const [name, f] of Object.entries(spec.view || {})) checkViewSchema(type, name, f);
    if (spec.runtime && (!Array.isArray(spec.runtime) || !spec.runtime.every((k) => typeof k === 'string'))) throw Error(`${type}: runtime must list prop names`);
    if (spec.decision && typeof spec.decision.configOf !== 'function') throw Error(`${type}: decision.configOf required`);
    registry.set(type, Object.freeze({ ...spec, type, params, actions: spec.actions || {}, events: spec.events || {}, view: spec.view || null, runtime: spec.runtime || [] }));
    return registry.get(type);
  }
  const spec = (type) => { const s = typeof type === 'string' ? registry.get(type) : undefined; if (!s) throw Error('Unknown component type: ' + type); return s; };

  function coerceParam(p, name, value, source) {
    if (p.kind === 'bool') { if (typeof value !== 'boolean') throw Error(name + ' must be true or false'); return value; }
    if (p.kind === 'enum') { if (!p.options.includes(value)) throw Error(`${name} must be one of ${p.options.join(', ')}`); return value; }
    if (typeof value === 'string' && (source !== 'human' || !/^-?\d+(\.\d+)?$/.test(value))) throw Error(name + ' must be a finite number');
    const n = typeof value === 'string' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw Error(name + ' must be a finite number');
    if (p.kind === 'int' && !Number.isInteger(n)) throw Error(name + ' must be an integer');
    if (p.min !== undefined && n < p.min) throw Error(`${name} must be at least ${p.min}`);
    if (p.max !== undefined && n > p.max) throw Error(`${name} must be at most ${p.max}`);
    return n;
  }

  /** Validate view props against a component's declared view schema. Returns a fresh, checked copy. */
  function cleanView(fields, value, obj, path) {
    if (!isPlain(value)) throw Error(`view ${path || 'props'} must be an object`);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const f = own(fields, k);
      if (!f) throw Error(`view has no field ${path ? path + '.' : ''}${k}`);
      out[k] = cleanField(f, v, obj, (path ? path + '.' : '') + k);
    }
    return out;
  }
  function cleanField(f, v, obj, path) {
    if (v === null) { if (f.nullable || f.kind === 'record') return null; throw Error(`view ${path} may not be null`); }
    if (f.kind === 'int' || f.kind === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw Error(`view ${path} must be a finite number`);
      if (f.kind === 'int' && !Number.isInteger(v)) throw Error(`view ${path} must be an integer`);
      if (f.min !== undefined && v < f.min) throw Error(`view ${path} must be at least ${f.min}`);
      if (f.max !== undefined && v > f.max) throw Error(`view ${path} must be at most ${f.max}`);
      return v;
    }
    if (f.kind === 'string') {
      if (typeof v !== 'string' || v.length > (f.maxLength || 200)) throw Error(`view ${path} must be a short string`);
      if (f.pattern && !f.pattern.test(v)) throw Error(`view ${path} has an unexpected form`);
      return v;
    }
    if (f.kind === 'record') return cleanView(f.fields, v, obj, path);
    // map keyed by the object's own parts
    if (!isPlain(v)) throw Error(`view ${path} must be an object`);
    const parts = spec(obj.type).parts ? spec(obj.type).parts(obj) : [];
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (FORBIDDEN.includes(k) || !parts.includes(k)) throw Error(`view ${path} has no part ${k}`);
      out[k] = x === null ? null : cleanField(f.of, x, obj, path + '.' + k);
    }
    return out;
  }

  /** Read a dotted path such as params.mesh from an object's props, own keys only. */
  function valueAt(obj, path) {
    let cur = obj.props;
    for (const k of path.split('.')) { cur = own(cur, k); if (cur === undefined) return undefined; }
    return cur;
  }

  /**
   * What a passage's words no longer match. Only content changes and declared dependencies count.
   * Returns [{ id, kind: 'removed'|'content'|'param', title, path, label, then, now }].
   */
  function staleOf(state, p) {
    const out = [];
    for (const a of p.about || []) {
      const obj = own(state.objects, a.id);
      if (!obj) { out.push({ id: a.id, kind: 'removed', title: a.id }); continue; }
      const title = obj.props.title || a.id;
      if (obj.version > a.version) out.push({ id: a.id, kind: 'content', title });
      for (const [path, then] of Object.entries(a.deps || {})) {
        const now = valueAt(obj, path);
        if (canonical(now ?? null) === canonical(then ?? null)) continue;
        const pname = path.startsWith('params.') ? path.slice(7) : null;
        const p2 = pname ? own(spec(obj.type).params, pname) : null;
        out.push({ id: a.id, kind: 'param', title, path, label: (p2 && p2.label) || path, then, now });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ the store
  const SOURCES = ['human', 'agent', 'adapter', 'script'];
  /** Operations each source may issue. Only a human decides; only an adapter reports execution. */
  const ALLOWED = {
    human: null, // everything except adapter-only ops
    script: null,
    agent: ['show', 'patch', 'set', 'remove', 'select', 'suggest', 'focus', 'invoke', 'say', 'narrate', 'reword', 'seek', 'play', 'pause', 'propose', 'event', 'view', 'status', 'assume', 'question', 'revisit'],
    adapter: ['say', 'narrate', 'reword', 'event', 'runStarted', 'runFrame', 'runEnded', 'runRefused', 'runCancelling', 'patch', 'focus', 'observe', 'connection']
  };
  const ADAPTER_ONLY = ['runStarted', 'runFrame', 'runEnded', 'runRefused', 'runCancelling', 'observe', 'connection'];
  // v0.3: answering a question, correcting a step, and view preferences belong to the human, like decide.
  const HUMAN_ONLY = ['decide', 'acknowledge', 'answer', 'correct', 'prefs'];
  /** Scene verbs a beat may carry, with the argument names each accepts and the renderer's base duration. */
  const VERBS = {
    focus: { args: ['target', 'zoom', 'dim_others'], moves: true },
    unfold: { args: ['target', 'into'], moves: true },
    transform: { args: ['target', 'to', 'mode'], moves: true },
    compare: { args: ['left', 'right', 'align', 'highlight'], moves: true },
    annotate: { args: ['target', 'text', 'kind'], moves: false },
    flow: { args: ['path', 'carry'], moves: true },
    assemble: { args: ['target', 'order', 'from'], moves: true },
    explain: { args: ['target', 'depth'], moves: true },
    show_evidence: { args: ['claim', 'evidence'], moves: false }
  };
  const NARRATE_KEYS = ['id', 'in_reply_to', 'title', 'about', 'rests_on', 'beats', 'next', 'pace', 'cue', 'alternatives'];
  const BEAT_KEYS = ['text', 'do', 'cue_word', 'certainty', 'evidence'];
  const OBSERVED_PHASES = ['editing', 'running', 'idle'];
  const MSG_KINDS = ['ask', 'reword', 'correct', 'answer', 'adjusted', 'interrupt', 'note'];
  const MAX_ATTACH = 8;
  const MAX_SUGGEST = 20;
  const MAX_STRING = 4000;
  /** Refuse oversized strings anywhere in object props (review N8). */
  function capStrings(v, path) {
    if (typeof v === 'string') { if (v.length > MAX_STRING) throw Error(`${path} is longer than ${MAX_STRING} characters`); return; }
    if (Array.isArray(v)) v.forEach((x, i) => capStrings(x, path + '[' + i + ']'));
    else if (isPlain(v)) for (const [k, x] of Object.entries(v)) capStrings(x, path + '.' + k);
  }
  const OPEN = ['pending', 'adjusting'];
  const UNTRUSTED = ['agent', 'adapter'];

  /**
   * Create one shared state for one workspace.
   * Human controls, agent commands, and adapter events all go through dispatch().
   */
  function createStore(options = {}) {
    let state = {
      workspace: options.name || 'workspace',
      rev: 0,
      objects: {}, order: [],
      selection: [], suggestions: [], focus: null,
      conversation: { passages: [] },
      playback: { position: -1, beat: 0, playing: false, answer: null },
      reading: { follow: true, passage: null },
      execution: { runs: {}, order: [] },
      view: {},
      decisions: {}, decisionOrder: [],
      outbox: [],
      // v0.3 dialogue slices (see CONTRACT.md section 9)
      intentions: [], activity: [], declared: null, waiting: null, assumptions: {}, questions: {}, questionOrder: [],
      corrections: {}, marks: {}, verdicts: {}, archive: {}, prefs: { hold: false, quiet: false, speed: 1 },
      connection: { state: options.connection || 'mock', at: null }
    };
    const log = [];
    const listeners = new Set();
    let counter = 0;
    const nextId = (prefix) => `${prefix}:${++counter}`;

    const get = (id) => { const o = own(state.objects, id); if (!o) throw Error('Unknown object: ' + id); return o; };
    const decisionOf = (id) => { const d = own(state.decisions, id); if (!d) throw Error('Unknown decision ' + id); return d; };
    const runOf = (id) => { const r = own(state.execution.runs, id); if (!r) throw Error('Unknown run ' + id); return r; };
    const passageIndex = (id) => state.conversation.passages.findIndex((p) => p.id === id);
    const passageAt = (i) => state.conversation.passages[i] || null;

    function splitRef(ref) {
      if (typeof ref !== 'string') throw Error('Reference must be a string');
      const bits = ref.split('#');
      if (bits.length > 2 || ref.length > 200) throw Error('Bad reference');
      const [id, part] = bits;
      const obj = get(id);
      if (part !== undefined) {
        const parts = spec(obj.type).parts ? spec(obj.type).parts(obj) : [];
        if (!parts.includes(part)) throw Error(`Unknown part ${part} of ${id}`);
      }
      return { id, part, obj };
    }

    /** Resolve a reference to a compact, versioned handle for a prompt. */
    function resolveRef(ref) {
      const { id, part, obj } = splitRef(ref);
      const s = spec(obj.type);
      const label = s.describe ? s.describe(obj, part) : id;
      return { ref, type: obj.type + (part ? '.part' : ''), version: obj.version, label };
    }

    function paramsWithDefaults(type, props) {
      const s = spec(type);
      const given = isPlain(props.params) ? props.params : {};
      for (const name of Object.keys(given)) if (!own(s.params, name)) throw Error(`${type} has no parameter ${name}`);
      const out = { ...props, params: {} };
      for (const [name, p] of Object.entries(s.params)) {
        out.params[name] = Object.hasOwn(given, name) ? coerceParam(p, name, given[name]) : p.default;
      }
      if (s.validate) { const err = s.validate(out); if (err) throw Error(err); }
      return out;
    }

    function configHashOf(obj) {
      const d = spec(obj.type).decision;
      if (!d) return null;
      const text = canonical(d.configOf(obj));
      return { text, hash: fingerprint(text) };
    }

    /** Drop selected or suggested parts that no longer exist after a content change. */
    function pruneSelection(id) {
      const obj = own(state.objects, id); if (!obj) return;
      const parts = spec(obj.type).parts ? spec(obj.type).parts(obj) : [];
      const keep = (r) => { const [oid, part] = r.split('#'); return oid !== id || part === undefined || parts.includes(part); };
      state.selection = state.selection.filter(keep); state.suggestions = state.suggestions.filter(keep);
    }

    // Decisions --------------------------------------------------------
    /** source and note say who caused a replacement; an agent or adapter replacement needs an acknowledgement. */
    let pendingRestsOn = null;
    function makeDecision(target, action, summary, supersedes, source, note) {
      const obj = get(target); const dspec = spec(obj.type).decision;
      if (!dspec) throw Error(`${obj.type} declares no decision`);
      const config = clone(dspec.configOf(obj));
      const text = canonical(config);
      const variants = {};
      for (const [name, fn] of Object.entries(dspec.variants || { full: (c) => c })) {
        const vc = clone(fn(clone(config)));
        const vtext = canonical(vc);
        variants[name] = { config: vc, text: vtext, hash: fingerprint(vtext), estimates: dspec.estimate ? dspec.estimate(vc, evidenceFor(target)) : [] };
      }
      // review N1: compare with the latest earlier decision on this target and action in ANY status, so a remove and
      // re-show (which closes the open one first) still records what changed and still needs an acknowledgement.
      let prev = supersedes ? own(state.decisions, supersedes) : null;
      if (!prev) for (let i = state.decisionOrder.length - 1; i >= 0; i--) { const x = state.decisions[state.decisionOrder[i]]; if (x.target === target && x.action === action) { prev = x; break; } }
      const changes = prev ? Object.keys({ ...prev.config, ...config }).filter((k) => canonical(own(prev.config, k) ?? null) !== canonical(own(config, k) ?? null))
        .map((k) => { const p = own(spec(obj.type).params, k); return { key: k, label: (p && p.label) || k, from: own(prev.config, k) ?? null, to: own(config, k) ?? null }; }) : [];
      const id = nextId('decision');
      state.decisions[id] = {
        id, target, action, summary: summary || dspec.summary || `Run ${action}?`,
        status: 'pending', choice: null, config, configText: text, configHash: fingerprint(text),
        targetVersion: obj.version, variants, approved: null, supersedes: supersedes || null,
        cause: { source: source || 'script', note: note || null, changes }, prior: prev ? prev.id : null,
        needsAck: !!prev && UNTRUSTED.includes(source), acknowledged: null,
        createdRev: state.rev + 1, history: [{ rev: state.rev + 1, status: 'pending', source: source || 'script', note: note || null }],
        rests_on: prev ? (prev.rests_on || []) : (pendingRestsOn || [])
      };
      state.decisionOrder.push(id);
      return id;
    }

    function setDecisionStatus(d, status, note, source) {
      d.status = status; d.history.push({ rev: state.rev + 1, status, note: note || null, source: source || null });
    }

    /** A material change invalidates approvals and supersedes open decisions for the same target. */
    function invalidateFor(target, note, source) {
      const obj = own(state.objects, target); if (!obj || !spec(obj.type).decision) return;
      const now = configHashOf(obj);
      for (const id of [...state.decisionOrder]) {
        const d = state.decisions[id];
        if (d.target !== target || d.configHash === now.hash) continue;
        if (d.status === 'approved') { setDecisionStatus(d, 'invalidated', note, source); makeDecision(target, d.action, d.summary, d.id, source, note); }
        else if (OPEN.includes(d.status)) { setDecisionStatus(d, 'superseded', note, source); makeDecision(target, d.action, d.summary, d.id, source, note); }
      }
    }

    function evidenceFor(target) {
      return state.execution.order.map((r) => state.execution.runs[r])
        .filter((r) => r.target === target && r.status === 'completed' && r.measured)
        .map((r) => ({ run: r.id, variant: r.variant, config: r.config, measured: r.measured }));
    }

    /**
     * The execution gate. Adapters MUST call this before starting gated work.
     * Returns { ok, reason, decision, variant, config }.
     */
    function checkGate(decisionId) {
      const d = own(state.decisions, decisionId);
      if (!d) return { ok: false, reason: 'No such decision' };
      if (d.status !== 'approved') return { ok: false, reason: `Decision is ${d.status}, not approved` };
      const obj = own(state.objects, d.target);
      if (!obj) return { ok: false, reason: 'Target object no longer exists' };
      const now = configHashOf(obj);
      if (!now) return { ok: false, reason: 'Target declares no decision' };
      if (now.text !== d.configText) return { ok: false, reason: 'Configuration changed after approval' };
      const v = own(d.variants, d.approved.variant);
      if (!v || v.text !== d.approved.text) return { ok: false, reason: 'Approved variant does not match' };
      return { ok: true, decision: d.id, variant: d.approved.variant, config: clone(v.config), hash: v.hash };
    }

    // Conversation -----------------------------------------------------
    /** Role and source come from the dispatch source only. Fields in the command cannot claim to be the human. */
    function addPassage(c, source) {
      if (typeof c.text !== 'string' || !c.text.trim()) throw Error('say needs text');
      // review N3: only the page's own script may name a passage; everyone else gets a store allocated id.
      if (c.id !== undefined && source !== 'script') throw Error('Passage ids are allocated by the store');
      let id = c.id;
      if (id === undefined) { do id = nextId('passage'); while (passageIndex(id) >= 0); }
      if (typeof id !== 'string' || !/^passage:[\w.-]{1,64}$/.test(id) || passageIndex(id) >= 0) throw Error('Duplicate or bad passage id ' + id);
      const refs = (c.refs || []).map((r) => { splitRef(r); return r; });
      const refLabels = refs.map((r) => resolveRef(r).label);
      const deps = {};
      if (c.dependsOn !== undefined) {
        if (!isPlain(c.dependsOn)) throw Error('dependsOn maps object ids to lists of params.NAME');
        for (const [oid, paths] of Object.entries(c.dependsOn)) {
          const obj = get(oid);
          if (!Array.isArray(paths)) throw Error('dependsOn maps object ids to lists of params.NAME');
          deps[oid] = {};
          for (const path of paths) {
            const m = /^params\.([\w-]+)$/.exec(path); const p = m ? own(spec(obj.type).params, m[1]) : null;
            if (!p) throw Error(`${oid} has no parameter for dependency ${path}`);
            if (p.display) throw Error(`${path} is a display setting; a passage cannot depend on it`);
            deps[oid][path] = clone(valueAt(obj, path));
          }
        }
      }
      const aboutIds = [...new Set([...refs.map((r) => r.split('#')[0]), ...Object.keys(deps)])];
      const about = aboutIds.map((oid) => ({ id: oid, version: get(oid).version, ...(deps[oid] ? { deps: deps[oid] } : {}) }));
      const role = source === 'human' ? 'you' : 'assistant';
      const cue = c.cue || null;
      if (cue) { if (!isPlain(cue)) throw Error('cue must map object ids'); for (const oid of Object.keys(cue)) get(oid); }
      const cur = passageAt(state.playback.position);
      const midPassage = state.playback.playing && cur && state.playback.beat < beatCount(cur) - 1;
      const caughtUp = state.playback.position === state.conversation.passages.length - 1 && !midPassage;
      const inReply = typeof c.in_reply_to === 'string' ? c.in_reply_to : null;
      if (inReply && role !== 'you') { const m = state.outbox.find((x) => x.id === inReply); if (m && !m.seen) m.seen = state.rev + 1; }
      state.conversation.passages.push({
        id, role, source,
        versions: [{ text: c.text, kind: 'original', source, rev: state.rev + 1, beats: c.beats || null }],
        shown: 0, refs, refLabels, about, cue, alternatives: isPlain(c.alternatives) ? c.alternatives : null, rev: state.rev + 1,
        beats: c.beats || null, rests_on: c.rests_on || [], in_reply_to: inReply, title: c.title || null, pace: c.pace || 'normal',
        msg: c.msg || null, anchor: c.anchor || null, corrected: null
      });
      // Live behavior: if playback was caught up and not deliberately rewound, it advances to the new passage.
      // v0.3 (design R2): after a question, playback stops at the FIRST reply, so the answer itself is current;
      // later replies of the same batch wait ahead until the reader moves on.
      const held = state.playback.answer === 'held' && role !== 'you';
      if (caughtUp && !held) { state.playback.position = state.conversation.passages.length - 1; state.playback.beat = 0; }
      if (role !== 'you' && state.playback.answer === 'awaiting') state.playback.answer = 'held';
      if (state.reading.follow) state.reading.passage = passageAt(state.playback.position)?.id ?? null;
      return id;
    }

    /** Keep the props of each earlier content version, so a replayed passage can show what it described. */
    function archiveOf(obj) {
      const a = state.archive[obj.id] || (state.archive[obj.id] = {});
      a[obj.version] = clone(obj.props);
      const keys = Object.keys(a).map(Number).sort((x, y) => x - y);
      while (keys.length > 20) delete a[keys.shift()];
    }
    const beatCount = (p) => (p && Array.isArray(p.beats) && p.beats.length ? p.beats.length : 1);

    /** Check a narrate call against its strict schema. Throws a plain reason; nothing is applied on failure. */
    function checkNarrate(c) {
      for (const k of Object.keys(c)) if (k !== 'op' && !NARRATE_KEYS.includes(k)) throw Error(`narrate has no field ${k}`);
      if (!Array.isArray(c.beats) || c.beats.length < 1 || c.beats.length > 8) throw Error('narrate needs 1 to 8 beats');
      const beats = c.beats.map((b, i) => {
        if (!isPlain(b)) throw Error(`beat ${i + 1} must be an object`);
        for (const k of Object.keys(b)) if (!BEAT_KEYS.includes(k)) throw Error(`beat ${i + 1} has no field ${k}`);
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        if (b.do !== undefined) {
          if (!isPlain(b.do) || typeof b.do.verb !== 'string' || !Object.hasOwn(VERBS, b.do.verb)) throw Error(`beat ${i + 1}: unknown verb ${isPlain(b.do) ? b.do.verb : ''}`);
          if (VERBS[b.do.verb].moves && !text) throw Error(`beat ${i + 1}: no motion without words. A ${b.do.verb} beat needs text`);
          for (const k of Object.keys(b.do)) if (k !== 'verb' && !VERBS[b.do.verb].args.includes(k)) throw Error(`beat ${i + 1}: ${b.do.verb} takes no argument ${k}`);
          for (const k of ['target', 'left', 'right']) if (b.do[k] !== undefined) splitRef(b.do[k]);
          if (b.do.verb === 'flow') {
            if (!Array.isArray(b.do.path) || b.do.path.length < 1 || b.do.path.length > 8) throw Error(`beat ${i + 1}: flow needs a path of 1 to 8 targets`);
            b.do.path.forEach(splitRef);
            if (b.do.carry !== undefined) {
              if (!isPlain(b.do.carry) || (b.do.carry.value !== undefined && (!isPlain(b.do.carry.value) || Object.keys(b.do.carry.value).length > 6 || !Object.values(b.do.carry.value).every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))))) throw Error(`beat ${i + 1}: carry value holds at most 6 scalar fields`);
            }
          }
          if (b.do.verb === 'annotate' && (typeof b.do.text !== 'string' || b.do.text.length > 60)) throw Error(`beat ${i + 1}: annotate needs text of at most 60 characters`);
          if (['focus', 'unfold', 'transform', 'annotate', 'assemble', 'explain'].includes(b.do.verb) && b.do.target === undefined) throw Error(`beat ${i + 1}: ${b.do.verb} needs a target`);
        }
        if (!text || text.length > 140) throw Error(`beat ${i + 1}: text must be 1 to 140 characters`);
        if (b.cue_word !== undefined && (typeof b.cue_word !== 'string' || !text.includes(b.cue_word))) throw Error(`beat ${i + 1}: cue_word must be part of the text`);
        const certainty = b.certainty === undefined ? null : b.certainty;
        if (certainty !== null && !['checked', 'likely', 'guess'].includes(certainty)) throw Error(`beat ${i + 1}: certainty is checked, likely or guess`);
        const ev = b.evidence === undefined ? [] : b.evidence;
        if (!Array.isArray(ev) || !ev.every((e) => typeof e === 'string')) throw Error(`beat ${i + 1}: evidence lists event ids`);
        for (const e of ev) if (!state.activity.some((a) => a.id === e)) throw Error(`beat ${i + 1}: evidence ${e} was never observed`);
        if (certainty === 'checked' && !ev.length) throw Error(`beat ${i + 1}: checked needs observed evidence`);
        return { text, ...(b.do ? { do: clone(b.do) } : {}), ...(b.cue_word ? { cue_word: b.cue_word } : {}), ...(certainty ? { certainty } : {}), ...(ev.length ? { evidence: ev } : {}) };
      });
      if (c.next !== undefined && (!Array.isArray(c.next) || c.next.length > 4 || !c.next.every((n) => isPlain(n) && typeof n.text === 'string' && n.text.length > 0 && n.text.length <= 80 && (n.expect === undefined || isPlain(n.expect))))) throw Error('next holds at most 4 items of at most 80 characters');
      for (const r of c.rests_on || []) if (!own(state.assumptions, r) && passageIndex(r) < 0) throw Error('rests_on names an unknown assumption or passage ' + r);
      if (c.pace !== undefined && !['brisk', 'normal', 'slow'].includes(c.pace)) throw Error('pace is brisk, normal or slow');
      if (c.title !== undefined && (typeof c.title !== 'string' || c.title.length > 70)) throw Error('title is at most 70 characters');
      return beats;
    }

    /** Replace the planned intentions. A plan item that disappears is kept, marked dropped, never erased. */
    function updateIntentions(next, passage) {
      const texts = next.map((n) => n.text);
      for (const it of state.intentions) if (it.status === 'planned' && !texts.includes(it.text)) { it.status = 'dropped'; it.at = state.rev + 1; }
      for (const n of next) if (!state.intentions.some((it) => it.status === 'planned' && it.text === n.text)) state.intentions.push({ id: nextId('plan'), text: n.text, expect: isPlain(n.expect) ? clone(n.expect) : null, status: 'planned', passage, event: null, at: null });
    }
    const matches = (exp, ev) => exp && exp.tool === ev.tool && (exp.path === undefined || exp.path === ev.path) && (exp.match === undefined || String(ev.command || '').includes(exp.match));

    /** Walk the declared dependency graph downstream from a corrected item. Returns the ids marked. */
    function markDependents(target, corr) {
      const marked = new Set([target]); let grew = true;
      while (grew) {
        grew = false;
        for (const p of state.conversation.passages) if (!marked.has(p.id) && (p.rests_on || []).some((r) => marked.has(r))) { marked.add(p.id); grew = true; }
      }
      for (const id of state.decisionOrder) { const d = state.decisions[id]; if ((d.rests_on || []).some((r) => marked.has(r))) marked.add(d.id); }
      marked.delete(target);
      for (const m of marked) state.marks[m] = corr;
      return [...marked];
    }

    function closeDecisionsOn(target, note, source) {
      for (const id of state.decisionOrder) {
        const d = state.decisions[id];
        if (d.target !== target) continue;
        if (OPEN.includes(d.status)) setDecisionStatus(d, 'superseded', note, source);
        else if (d.status === 'approved') setDecisionStatus(d, 'invalidated', note, source);
      }
    }

    function checkRefs(ids) { if (!Array.isArray(ids)) throw Error('ids must be a list'); ids.forEach(splitRef); return ids; }
    function combine(current, ids, mode) {
      if (mode === 'toggle') { const s = new Set(current); ids.forEach((r) => (s.has(r) ? s.delete(r) : s.add(r))); return [...s]; }
      if (mode === 'add') return [...new Set([...current, ...ids])];
      return [...ids];
    }

    // Reducer ------------------------------------------------------------
    function apply(c, source) {
      switch (c.op) {
        case 'show': {
          if (typeof c.id !== 'string' || !/^[a-z][\w.-]*:[\w.-]+$/.test(c.id)) throw Error('Object id must look like kind:name');
          const props = paramsWithDefaults(c.type, clone(c.props || {}));
          capStrings(props, 'props');
          const prev = own(state.objects, c.id);
          // review N5: a target re-shown as another type closes its decisions, which no longer have a configuration.
          if (prev && prev.type !== c.type) closeDecisionsOn(c.id, 'target replaced by ' + source, source);
          if (prev) archiveOf(prev);
          state.objects[c.id] = { id: c.id, type: c.type, props, version: prev ? prev.version + 1 : 1, rev: prev ? prev.rev + 1 : 1 };
          if (!prev) state.order.push(c.id);
          if (prev) { invalidateFor(c.id, 'object replaced by ' + source, source); pruneSelection(c.id); }
          return;
        }
        case 'patch': {
          const obj = get(c.id);
          if (!isPlain(c.props)) throw Error('patch needs props object');
          if (Object.hasOwn(c.props, 'params')) throw Error('Use set for parameters, so validation and invalidation apply');
          const props = paramsWithDefaults(obj.type, deepMerge(obj.props, c.props));
          capStrings(props, 'props');
          // Runtime data (declared by the component) changes rev only; anything else is a content change.
          const runtimeOnly = Object.keys(c.props).every((k) => spec(obj.type).runtime.includes(k));
          if (!runtimeOnly) archiveOf(obj);
          state.objects[c.id] = { ...obj, props, version: obj.version + (runtimeOnly ? 0 : 1), rev: obj.rev + 1 };
          invalidateFor(c.id, 'object data changed by ' + source, source); pruneSelection(c.id);
          return;
        }
        case 'set': {
          const obj = get(c.id); const p = own(spec(obj.type).params, c.param);
          if (!p) throw Error(`${obj.type} has no parameter ${c.param}`);
          const value = coerceParam(p, c.param, c.value, source);
          if (obj.props.params[c.param] === value) return 'unchanged';
          const props = { ...obj.props, params: { ...obj.props.params, [c.param]: value } };
          if (spec(obj.type).validate) { const err = spec(obj.type).validate(props); if (err) throw Error(err); }
          // A parameter is not content: rev moves, version does not. Passages declare parameter dependencies instead.
          state.objects[c.id] = { ...obj, props, rev: obj.rev + 1 };
          if (p.material) invalidateFor(c.id, `${p.label || c.param} changed to ${value} by ${source === 'agent' ? 'the agent' : source}`, source);
          return;
        }
        case 'remove': get(c.id); closeDecisionsOn(c.id, 'target removed by ' + source, source);
          delete state.objects[c.id]; state.order = state.order.filter((x) => x !== c.id);
          state.selection = state.selection.filter((r) => r.split('#')[0] !== c.id);
          state.suggestions = state.suggestions.filter((r) => r.split('#')[0] !== c.id); return;
        case 'select': {
          const ids = checkRefs(c.ids || []);
          // An agent cannot change what the human attaches. Its selection becomes a suggestion the human may accept.
          if (UNTRUSTED.includes(source)) { state.suggestions = combine(state.suggestions, ids, c.mode); if (state.suggestions.length > MAX_SUGGEST) throw Error(`At most ${MAX_SUGGEST} suggestions`); return; }
          const next = combine(state.selection, ids, c.mode);
          if (next.length > MAX_ATTACH) throw Error(`At most ${MAX_ATTACH} things can be attached to one message`);
          state.selection = next;
          state.suggestions = state.suggestions.filter((r) => !state.selection.includes(r));
          return;
        }
        case 'suggest': state.suggestions = [...new Set(checkRefs(c.ids || []))]; if (state.suggestions.length > MAX_SUGGEST) throw Error(`At most ${MAX_SUGGEST} suggestions`); return;
        case 'focus': if (c.id !== null) get(c.id); state.focus = c.id; return;
        case 'invoke': {
          const obj = get(c.id); const a = own(spec(obj.type).actions, c.action);
          if (!a) throw Error(`${obj.type} has no action ${c.action}`);
          const out = a.run({ obj: clone(obj), args: isPlain(c.args) ? clone(c.args) : {}, state: clone(state) }) || [];
          if (!Array.isArray(out)) throw Error('Action must return a list of commands');
          // Each sub-command is copied first; only the checked copy is applied.
          for (const sub of out) { const c2 = clone(sub); check(c2, source); apply(c2, source); }
          return;
        }
        case 'say': {
          for (const k of ['beats', 'rests_on', 'msg', 'anchor']) if (c[k] !== undefined) throw Error(`say has no field ${k}; use narrate`);
          if (c.in_reply_to !== undefined && typeof c.in_reply_to !== 'string') throw Error('in_reply_to names a message');
          return addPassage(c, source);
        }
        case 'reword': {
          const i = passageIndex(c.passage); if (i < 0) throw Error('Unknown passage ' + c.passage);
          if (!['plain', 'expand', 'own'].includes(c.kind)) throw Error('kind must be plain, expand or own');
          if (typeof c.text !== 'string' || !c.text.trim()) throw Error('reword needs text');
          const p = state.conversation.passages[i];
          if (p.role === 'you' && source !== 'human') throw Error('Only you can reword your own message');
          if (c.kind === 'own' && source !== 'human') throw Error('Only you can write a wording in your own words');
          p.versions.push({ text: c.text, kind: c.kind, source, rev: state.rev + 1 });
          p.shown = p.versions.length - 1; // the original stays at index 0, unchanged
          return;
        }
        case 'showVersion': {
          const p = passageAt(passageIndex(c.passage)); if (!p) throw Error('Unknown passage ' + c.passage);
          if (!Number.isInteger(c.index) || c.index < 0 || c.index >= p.versions.length) throw Error('Version out of range');
          p.shown = c.index; return;
        }
        case 'seek': {
          const n = state.conversation.passages.length;
          if (!Number.isInteger(c.position) || c.position < 0 || c.position >= n) throw Error('Playback position out of range');
          state.playback.position = c.position; state.playback.answer = null;
          if (c.beat !== undefined) { const nb = beatCount(passageAt(c.position)); if (!Number.isInteger(c.beat) || c.beat < 0 || c.beat >= nb) throw Error('Beat out of range'); }
          state.playback.beat = c.beat || 0;
          if (state.reading.follow) state.reading.passage = passageAt(c.position).id;
          return;
        }
        case 'play': state.playback.playing = true; state.playback.answer = null; return;
        case 'pause': state.playback.playing = false; return;
        case 'advance': {
          if (!state.playback.playing) return 'unchanged';
          const n = state.conversation.passages.length;
          const curP = passageAt(state.playback.position);
          if (curP && state.playback.beat < beatCount(curP) - 1) state.playback.beat += 1;
          else if (state.playback.position < n - 1) { state.playback.position += 1; state.playback.beat = 0; }
          if (state.playback.position >= n - 1 && state.playback.beat >= beatCount(passageAt(n - 1)) - 1) state.playback.playing = false;
          if (state.reading.follow) state.reading.passage = passageAt(state.playback.position)?.id ?? null;
          return;
        }
        case 'read': if (passageIndex(c.passage) < 0) throw Error('Unknown passage ' + c.passage);
          state.reading = { follow: false, passage: c.passage }; return;
        case 'unfollow': state.reading.follow = false; return;
        case 'follow': if (state.playback.answer === 'held') state.playback.answer = null; state.reading = { follow: true, passage: passageAt(state.playback.position)?.id ?? null }; return;
        case 'propose': {
          get(c.target);
          const action = c.action || 'run';
          const now = configHashOf(get(c.target)); if (!now) throw Error(`${get(c.target).type} declares no decision`);
          let last = null;
          for (const id of state.decisionOrder) {
            const d = state.decisions[id];
            if (d.target !== c.target || d.action !== action || !OPEN.includes(d.status)) continue;
            // The same configuration and wording is already waiting: nothing to replace.
            if (d.configText === now.text && (c.summary === undefined || c.summary === d.summary)) return { unchanged: true, value: d.id };
            setDecisionStatus(d, 'superseded', 'new proposal by ' + source, source); last = d.id;
          }
          if (c.rests_on !== undefined) { if (!Array.isArray(c.rests_on)) throw Error('rests_on must be a list'); for (const r of c.rests_on) if (!own(state.assumptions, r) && passageIndex(r) < 0) throw Error('rests_on names an unknown item ' + r); }
          pendingRestsOn = c.rests_on || null;
          try { return makeDecision(c.target, action, c.summary, last, source, last ? 'new proposal by ' + (source === 'agent' ? 'the agent' : source) : null); } finally { pendingRestsOn = null; }
        }
        case 'acknowledge': {
          const d = decisionOf(c.decision);
          if (!OPEN.includes(d.status)) throw Error(`Decision is ${d.status}; it cannot be acknowledged`);
          if (c.configHash !== d.configHash) throw Error('The configuration you saw is not the one pending');
          d.acknowledged = { rev: state.rev + 1 }; return;
        }
        case 'decide': {
          const d = decisionOf(c.decision);
          if (!OPEN.includes(d.status)) throw Error(`Decision is ${d.status}; it cannot be answered`);
          if (c.configHash !== d.configHash) throw Error('The configuration you saw is not the one pending');
          if (c.choice === 'adjust') { d.choice = 'adjust'; setDecisionStatus(d, 'adjusting', 'adjust parameters, then review again', source); return; }
          if (c.choice === 'cancel') { d.choice = 'cancel'; setDecisionStatus(d, 'cancelled', null, source); return; }
          const variant = c.choice === 'full' ? 'full' : c.choice === 'trial' ? 'trial' : null;
          if (!variant || !own(d.variants, variant)) throw Error('choice must be full, trial, adjust or cancel');
          if (own(state.marks, d.id)) throw Error('This decision rests on something you corrected. It needs review before approval');
          if (d.needsAck && !d.acknowledged) throw Error('The agent changed this proposal. Confirm you have read the change before approving');
          if (['replaying', 'disconnected'].includes(state.connection.state)) throw Error('State unknown until the bridge reports. Nothing can be approved now');
          d.choice = c.choice; d.approved = { variant, hash: d.variants[variant].hash, text: d.variants[variant].text, rev: state.rev + 1 };
          setDecisionStatus(d, 'approved', variant, source); return;
        }
        case 'runStarted': {
          if (typeof c.run !== 'string' || own(state.execution.runs, c.run)) throw Error('Run id is missing or already used');
          const gate = checkGate(c.decision);
          if (!gate.ok) throw Error('Gate refused: ' + gate.reason);
          const d = state.decisions[c.decision]; setDecisionStatus(d, 'consumed', 'run ' + c.run, source);
          state.execution.runs[c.run] = { id: c.run, target: d.target, decision: d.id, variant: gate.variant, config: gate.config, hash: gate.hash,
            status: 'running', total: c.total, frames: [], startedAt: c.at ?? null, measured: null, adapter: c.adapter || 'unknown' };
          state.execution.order.push(c.run); return;
        }
        case 'runFrame': {
          const r = runOf(c.run);
          if (!['running', 'cancelling'].includes(r.status)) throw Error('Run is not active');
          r.frames.push(c.frame); return;
        }
        case 'runEnded': {
          const r = runOf(c.run);
          if (!['running', 'cancelling'].includes(r.status)) throw Error('Run has already ended');
          if (!['completed', 'cancelled', 'failed'].includes(c.status)) throw Error('A run ends completed, cancelled or failed');
          r.status = c.status; r.measured = c.status === 'completed' ? (c.measured || null) : null;
          if (c.status === 'completed') {
            // New evidence: refresh estimates of open decisions on the same target.
            for (const id of state.decisionOrder) {
              const d = state.decisions[id];
              const tobj = own(state.objects, d.target);
              if (d.target === r.target && OPEN.includes(d.status) && tobj) {
                const dspec = spec(tobj.type).decision;
                for (const v of Object.values(d.variants)) v.estimates = dspec.estimate ? dspec.estimate(v.config, evidenceFor(d.target)) : [];
              }
            }
          }
          return;
        }
        case 'runCancelling': { const r = runOf(c.run); if (r.status === 'running') r.status = 'cancelling'; return; }
        case 'runRefused': return;
        case 'view': {
          const obj = get(c.id); const fields = spec(obj.type).view;
          if (!fields) throw Error(`${obj.type} has no view state`);
          const props = cleanView(fields, c.props, obj, '');
          state.view[c.id] = deepMerge(own(state.view, c.id) || {}, props); return;
        }
        case 'event': {
          const obj = get(c.target); const h = own(spec(obj.type).events, c.name);
          if (!h) throw Error(`${obj.type} does not handle event ${c.name}`);
          const change = h(clone(obj), clone(c.payload));
          if (change) apply({ op: 'patch', id: c.target, props: change }, source);
          return;
        }
        case 'ask': {
          if (typeof c.text !== 'string' || !c.text.trim()) throw Error('ask needs text');
          const refs = (c.refs || state.selection).map(resolveRef);
          const kind = c.kind === undefined ? 'ask' : c.kind;
          if (!MSG_KINDS.includes(kind)) throw Error('kind must be one of ' + MSG_KINDS.join(', '));
          if (c.anchor !== undefined && c.anchor !== null && (!isPlain(c.anchor) || passageIndex(c.anchor.passage) < 0)) throw Error('anchor must name a passage');
          const msg = { id: nextId('msg'), text: c.text.trim(), refs, workspace: state.workspace, stateRev: state.rev + 1, kind,
            ...(typeof c.intent === 'string' ? { intent: c.intent.slice(0, 20) } : {}), ...(typeof c.style === 'string' ? { style: c.style.slice(0, 20) } : {}),
            ...(c.anchor ? { anchor: { passage: c.anchor.passage, beat: Number.isInteger(c.anchor.beat) ? c.anchor.beat : 0 } } : {}),
            ...(typeof c.about === 'string' ? { about: c.about.slice(0, 80) } : {}),
            at: typeof c.at === 'number' && Number.isFinite(c.at) ? c.at : null, seen: null };
          state.outbox.push(msg);
          addPassage({ text: c.text.trim(), refs: refs.map((r) => r.ref), msg: msg.id, anchor: msg.anchor || null }, 'human');
          // Asking is an explicit move to now: playback and reading jump to the question, so replies arrive in view.
          const last = state.conversation.passages.length - 1;
          state.playback.position = last; state.playback.answer = 'awaiting';
          state.reading = { follow: true, passage: state.conversation.passages[last].id };
          return msg.id;
        }
        case 'narrate': {
          const beats = checkNarrate(c);
          const id = addPassage({ id: c.id, text: beats.map((b) => b.text).join(' '), refs: c.about || [], cue: c.cue, alternatives: c.alternatives,
            beats, rests_on: c.rests_on || [], in_reply_to: c.in_reply_to, title: c.title, pace: c.pace }, source);
          if (c.next !== undefined) updateIntentions(c.next, id);
          return id;
        }
        case 'status': {
          if (typeof c.phase !== 'string' || !/^[a-z]{3,20}$/.test(c.phase)) throw Error('status needs a phase');
          if (OBSERVED_PHASES.includes(c.phase)) throw Error(`The phase ${c.phase} comes only from observed hooks, not from a status call`);
          if (c.detail !== undefined && (typeof c.detail !== 'string' || c.detail.length > 80)) throw Error('detail is at most 80 characters');
          state.declared = { phase: c.phase, detail: c.detail || '', rev: state.rev + 1 }; return;
        }
        case 'observe': {
          const kinds = ['read', 'edit', 'bash', 'result', 'permission', 'resolved', 'idle', 'yield', 'note'];
          if (!kinds.includes(c.kind)) throw Error('observe kind must be one of ' + kinds.join(', '));
          const ev = { id: typeof c.id === 'string' && /^ev:[\w.-]+$/.test(c.id) ? c.id : nextId('ev'), kind: c.kind,
            tool: typeof c.tool === 'string' ? c.tool.slice(0, 40) : null, path: typeof c.path === 'string' ? c.path.slice(0, 200) : null,
            command: typeof c.command === 'string' ? c.command.slice(0, 200) : null, detail: typeof c.detail === 'string' ? c.detail.slice(0, 160) : null,
            at: typeof c.at === 'number' ? c.at : null, increment: Number.isInteger(c.increment) ? c.increment : null, matched: null, unannounced: false };
          if (state.activity.some((a) => a.id === ev.id)) throw Error('Duplicate event id ' + ev.id);
          if (ev.kind === 'edit' || ev.kind === 'bash') {
            const it = state.intentions.find((x) => x.status === 'planned' && matches(x.expect, ev));
            if (it) { it.status = 'done'; it.event = ev.id; it.at = ev.at; ev.matched = it.id; } else ev.unannounced = true;
          }
          if (ev.kind === 'permission') state.waiting = { tool: ev.tool, detail: ev.detail, event: ev.id };
          else if (ev.kind !== 'note' && ev.kind !== 'yield') state.waiting = null;
          state.activity.push(ev); if (state.activity.length > 500) state.activity.shift();
          return ev.id;
        }
        case 'connection': {
          if (!['live', 'disconnected', 'replaying', 'mock'].includes(c.state)) throw Error('connection state is live, disconnected, replaying or mock');
          state.connection = { state: c.state, at: typeof c.at === 'number' ? c.at : null, session: typeof c.session === 'string' ? c.session.slice(0, 40) : null }; return;
        }
        case 'assume': {
          if (typeof c.id !== 'string' || !/^as:[\w.-]{1,64}$/.test(c.id)) throw Error('assumption id must look like as:name');
          if (typeof c.text !== 'string' || !c.text.trim() || c.text.length > 140) throw Error('assumption text is 1 to 140 characters');
          if (c.certainty !== undefined && !['checked', 'likely', 'guess'].includes(c.certainty)) throw Error('certainty is checked, likely or guess');
          state.assumptions[c.id] = { id: c.id, text: c.text, certainty: c.certainty || 'likely', status: 'open', corrected: null }; return;
        }
        case 'question': {
          if (typeof c.id !== 'string' || !/^q[\w.-]{0,40}$/.test(c.id) || own(state.questions, c.id)) throw Error('question needs a new id like q4');
          if (typeof c.question !== 'string' || !c.question.trim() || c.question.length > 200) throw Error('question text is required');
          if (typeof c.meanwhile !== 'string' || !c.meanwhile.trim() || c.meanwhile.length > 100) throw Error('meanwhile is required: say what you keep doing while waiting, at most 100 characters');
          if (!Array.isArray(c.options) || c.options.length < 2 || c.options.length > 4) throw Error('a question offers 2 to 4 options');
          const options = c.options.map((o) => { if (!isPlain(o) || typeof o.key !== 'string' || typeof o.label !== 'string') throw Error('each option needs key and label'); return { key: o.key.slice(0, 30), label: o.label.slice(0, 60), consequence: typeof o.consequence === 'string' ? o.consequence.slice(0, 120) : '' }; });
          const refs = (c.refs || []).map((r) => { splitRef(r); return r; });
          state.questions[c.id] = { id: c.id, question: c.question, why: typeof c.why === 'string' ? c.why.slice(0, 200) : '', options, free_text: c.free_text === true, refs, meanwhile: c.meanwhile, status: 'open', answer: null };
          state.questionOrder.push(c.id); return c.id;
        }
        case 'answer': {
          const q = own(state.questions, c.question); if (!q) throw Error('Unknown question ' + c.question);
          if (q.status !== 'open') throw Error('This question is already answered');
          const opt = c.key === undefined ? null : q.options.find((o) => o.key === c.key);
          if (c.key !== undefined && !opt) throw Error('Unknown option ' + c.key);
          const text = typeof c.text === 'string' ? c.text.trim().slice(0, 500) : '';
          if (!opt && !(q.free_text && text)) throw Error('Choose an option or write an answer');
          q.status = 'answered'; q.answer = { key: opt ? opt.key : null, label: opt ? opt.label : null, text, rev: state.rev + 1 };
          state.outbox.push({ id: nextId('msg'), text: (opt ? opt.label : '') + (text ? (opt ? '. ' : '') + text : ''), refs: [], workspace: state.workspace, stateRev: state.rev + 1, kind: 'answer', question: q.id, at: typeof c.at === 'number' ? c.at : null, seen: null });
          return;
        }
        case 'correct': {
          if (typeof c.text !== 'string' || !c.text.trim()) throw Error('Say what is actually true');
          const target = c.target; const p = passageIndex(target) >= 0 ? passageAt(passageIndex(target)) : null; const a = own(state.assumptions, target);
          if (!p && !a) throw Error('Only a passage or an assumption can be corrected');
          const id = nextId('corr');
          const marked = markDependents(target, id);
          if (p) p.corrected = id; if (a) { a.status = 'corrected'; a.corrected = id; }
          state.corrections[id] = { id, target, text: c.text.trim().slice(0, 500), marked, rev: state.rev + 1 };
          state.outbox.push({ id: nextId('msg'), text: c.text.trim().slice(0, 500), refs: [], workspace: state.workspace, stateRev: state.rev + 1, kind: 'correct', target, correction: id, at: typeof c.at === 'number' ? c.at : null, seen: null });
          return id;
        }
        case 'revisit': {
          const corr = own(state.corrections, c.correction); if (!corr) throw Error('Unknown correction ' + c.correction);
          if (!Array.isArray(c.items)) throw Error('revisit needs items');
          for (const it of c.items) {
            if (!isPlain(it) || !['kept', 'changed', 'redo', 'dropped'].includes(it.verdict)) throw Error('verdict is kept, changed, redo or dropped');
            if (own(state.marks, it.id) !== corr.id) throw Error(`${it.id} is not marked by ${corr.id}`);
            delete state.marks[it.id]; state.verdicts[it.id] = { verdict: it.verdict, why: typeof it.why === 'string' ? it.why.slice(0, 160) : '', correction: corr.id };
          }
          return;
        }
        case 'prefs': {
          const out = { ...state.prefs };
          for (const [k, v] of Object.entries(c)) {
            if (k === 'op') continue;
            if (k === 'hold' || k === 'quiet') { if (typeof v !== 'boolean') throw Error(k + ' must be true or false'); out[k] = v; }
            else if (k === 'speed') { if (![0.75, 1, 1.25].includes(v)) throw Error('speed is 0.75, 1 or 1.25'); out.speed = v; }
            else throw Error('prefs has no field ' + k);
          }
          state.prefs = out; return;
        }
        default: throw Error('Unknown operation: ' + c.op);
      }
    }

    function check(c, source) {
      if (!isPlain(c)) throw Error('Command must be an object');
      if (!SOURCES.includes(source)) throw Error('Unknown source ' + source);
      if (typeof c.op !== 'string') throw Error('Command needs an op');
      if (HUMAN_ONLY.includes(c.op) && source !== 'human') throw Error(`${c.op} is reserved for the human`);
      if (ADAPTER_ONLY.includes(c.op) && source !== 'adapter') throw Error(`${c.op} is reserved for an execution adapter`);
      const allowed = ALLOWED[source];
      if (allowed && !allowed.includes(c.op)) throw Error(`${source} may not issue ${c.op}`);
    }

    /**
     * Apply one command atomically. On error the state is unchanged and the error is thrown.
     * The command is copied first and only the copy is checked and applied, so a getter or toJSON
     * cannot show the check one operation and the reducer another.
     */
    function dispatch(cmd, source = 'human') {
      const before = state; const counterBefore = counter;
      let result; let c = null;
      try {
        c = clone(cmd);
        check(c, source);
        state = clone(state);
        result = apply(c, source);
      } catch (err) {
        state = before; counter = counterBefore;
        log.push({ rev: state.rev, source, cmd: c, ok: false, error: err.message });
        throw err;
      }
      if (result === 'unchanged' || (isPlain(result) && result.unchanged)) {
        state = before; counter = counterBefore;
        return isPlain(result) ? result.value : state.rev;
      }
      state.rev += 1;
      log.push({ rev: state.rev, source, cmd: c, ok: true });
      // The change is committed. A failing listener is reported, never turned into a dispatch error.
      for (const fn of listeners) {
        try { fn(state, c, source); } catch (err) {
          log.push({ rev: state.rev, source: 'listener', cmd: null, ok: false, error: 'listener failed: ' + err.message });
          if (global.console) global.console.warn('Clarity listener failed', err);
        }
      }
      return result === undefined ? state.rev : result;
    }

    return {
      dispatch,
      getState: () => clone(state),
      peek: () => state, // read-only by convention; used by renderers to avoid copying on every frame
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      log: () => clone(log),
      checkGate, resolveRef, configHashOf: (id) => configHashOf(get(id)),
      spec: (id) => spec(get(id).type)
    };
  }

  global.Clarity = Object.assign(global.Clarity || {}, {
    version: VERSION, define, createStore, registry: () => [...registry.keys()],
    getSpec: spec, staleOf, util: { canonical, fingerprint, deepMerge, clone, esc, own }
  });
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity MOCK adapter v0.3.0 (v0.2.1 plus a scripted event timeline)
 * A local, scripted stand-in for an agent and an execution backend.
 * It is NOT a Claude session and it does NOT run any simulation.
 * Replies come from a prepared script; "runs" emit synthetic frames on a timer.
 * It enforces the decision gate itself: requestRun() refuses unless store.checkGate() passes.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;

  /** Default clock uses real timers. Tests may inject a manual clock. */
  const realClock = {
    now: () => (global.performance ? global.performance.now() : Date.now()),
    every: (ms, fn) => { const t = setInterval(fn, ms); return () => clearInterval(t); },
    later: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }
  };

  /**
   * @param store  a Clarity store
   * @param script { replies:[{when(msg,state)->bool, commands(msg,state)->[cmd]}], fallback(msg)->[cmd],
   *                 reword(passage,kind)->text|null, frame(config,k,total)->frame, total(config)->int, tickMs }
   */
  function createMockAdapter(store, script = {}, options = {}) {
    const clock = options.clock || realClock;
    const tickMs = options.tickMs ?? script.tickMs ?? 400;
    const replyMs = options.replyMs ?? 250;
    const active = new Map();
    let runCounter = 0;
    let sentUpTo = 0;
    const refusals = [];

    const agent = (cmds) => cmds.forEach((c) => store.dispatch(c, 'agent'));

    /** Deliver queued outbox messages to the scripted responder. */
    function deliver() {
      const s = store.getState();
      const pending = s.outbox.slice(sentUpTo); sentUpTo = s.outbox.length;
      for (const msg of pending) {
        clock.later(replyMs, () => {
          const st = store.getState();
          const rule = (script.replies || []).find((r) => r.when(msg, st));
          const cmds = rule ? rule.commands(msg, st) : (script.fallback ? script.fallback(msg, st) : []);
          // Replies go in as agent commands. The shell labels them MOCK because this adapter has live: false.
          agent(cmds);
        });
      }
      return pending.length;
    }

    /** Ask the mock for another wording. Returns the new text, or null when none was prepared. */
    function reword(passageId, kind) {
      const p = store.getState().conversation.passages.find((x) => x.id === passageId);
      if (!p) throw Error('Unknown passage ' + passageId);
      const text = (p.alternatives && p.alternatives[kind]) || (script.reword ? script.reword(p, kind) : null);
      if (!text) return null;
      store.dispatch({ op: 'reword', passage: passageId, kind, text }, 'adapter');
      return text;
    }

    /** Start gated work. The gate is checked HERE, not only in the UI. */
    function requestRun(decisionId) {
      const gate = store.checkGate(decisionId);
      if (!gate.ok) {
        refusals.push({ decision: decisionId, reason: gate.reason });
        store.dispatch({ op: 'runRefused', decision: decisionId, reason: gate.reason }, 'adapter');
        return { ok: false, reason: gate.reason };
      }
      const run = `run:mock-${++runCounter}`;
      const total = script.total ? script.total(gate.config) : 10;
      const started = clock.now();
      store.dispatch({ op: 'runStarted', run, decision: decisionId, total, at: started, adapter: 'MOCK' }, 'adapter');
      let k = 0;
      const stop = clock.every(tickMs, () => {
        const r = store.getState().execution.runs[run];
        if (r.status === 'cancelling') { stop(); active.delete(run); store.dispatch({ op: 'runEnded', run, status: 'cancelled' }, 'adapter'); return; }
        k += 1;
        store.dispatch({ op: 'runFrame', run, frame: script.frame ? script.frame(gate.config, k, total) : { k } }, 'adapter');
        if (k >= total) {
          stop(); active.delete(run);
          const elapsed = clock.now() - started;
          store.dispatch({ op: 'runEnded', run, status: 'completed', measured: { wallMs: Math.round(elapsed), increments: total, note: 'MOCK wall time of a synthetic timer, not solver cost' } }, 'adapter');
        }
      });
      active.set(run, stop);
      return { ok: true, run };
    }

    /** Request cancellation. The mock, like many solvers, stops at the next increment boundary. */
    function cancel(runId) {
      if (!active.has(runId)) return { ok: false, reason: 'Run is not active' };
      store.dispatch({ op: 'runCancelling', run: runId }, 'adapter');
      return { ok: true, note: 'Stops at the next increment boundary' };
    }

    /** Play prepared events: [{after: ms since the previous step, as: 'agent'|'adapter'|'script', cmd}] .
     *  A step whose command is refused is skipped and recorded, so a prepared script never breaks the page. */
    const timers = [];
    function play(steps) {
      let at = 0;
      for (const st of steps) {
        at += st.after || 0;
        timers.push(clock.later(at, () => { try { store.dispatch(typeof st.cmd === 'function' ? st.cmd(store.getState()) : st.cmd, st.as || 'agent'); } catch (e) { refusals.push({ step: st.cmd && st.cmd.op, reason: e.message }); } }));
      }
    }

    function destroy() { for (const stop of active.values()) stop(); active.clear(); timers.forEach((t) => t()); timers.length = 0; }

    return { kind: 'MOCK', label: 'Local MOCK adapter', live: false, deliver, reword, requestRun, cancel, play, destroy, refusals: () => refusals.slice() };
  }

  C.createMockAdapter = createMockAdapter;
  C.realClock = realClock;
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity render skin v0.3.0, the replaceable half of the theme layer.
 * The engine and the scenes ask the skin for anything that is a matter of look: tone names, the field colour
 * ramp, easing, glyphs and the plain words on labels. Colours themselves live in CSS variables (theme-default.css).
 * A concept is applied by replacing this file and the theme CSS. Nothing here may change behaviour or labels' meaning.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;
  const skin = {
    name: 'default',
    /** Tone names used in data-tone attributes. CSS maps each to --tone and --tone-soft. */
    tones: ['teal', 'amber', 'coral', 'ink'],
    /** Manim-like smooth in and out (design A2). */
    easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
    /** Sequential ramp for scalar fields, low to high, as RGB triples at stops. */
    ramp: [[0, [244, 241, 232]], [0.25, [191, 220, 213]], [0.5, [95, 163, 154]], [0.75, [233, 180, 76]], [1, [217, 104, 90]]],
    /** Glyphs that say which class a gesture is in (design B1). The words are always beside them for screen readers. */
    glyph: { local: '○', sent: '↗', gated: '▣', observed: '●', declared: '○' },
    /** Words on labels. The meaning is fixed by the engine; a skin may only rephrase. */
    words: {
      mockHeader: 'MOCK adapter. Scripted replies, not a Claude session. No real computation runs.',
      liveHeader: (session, since) => `Connected to Claude Code session ${session || ''}${since ? ', started ' + since : ''}.`,
      disconnected: (since) => `Disconnected since ${since}. Nothing after this time is live.`,
      replaying: 'Reconnecting. Run and decision state unknown until the bridge reports.',
      local: 'local, nothing is sent', sent: 'sent to Claude', gated: 'needs your approval'
    }
  };
  function rampAt(t) {
    t = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
    const R = skin.ramp;
    for (let i = 1; i < R.length; i++) if (t <= R[i][0]) {
      const [t0, a] = R[i - 1], [t1, b] = R[i]; const u = (t - t0) / (t1 - t0 || 1);
      return `rgb(${a.map((c, j) => Math.round(c + u * (b[j] - c))).join(',')})`;
    }
    const last = R[R.length - 1][1]; return `rgb(${last.join(',')})`;
  }
  skin.rampAt = rampAt;
  skin.tone = (t) => (skin.tones.includes(t) ? t : 'amber');
  C.skin = skin;
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity engine v0.3.0: timing, scene state, identity-keeping morphs, and the motion queue.
 * No DOM is created here except through morph() and reconcile(); the shell owns layout.
 * See ENGINE.md for the API.
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const own = C.util.own; const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  // ------------------------------------------------------------------ timing (design A3)
  /** Base duration of each verb at 1x, in ms. flow and assemble depend on their arguments. */
  const VERB_MS = { focus: 600, unfold: 900, transform: 700, compare: 1300, annotate: 350, explain: 400, show_evidence: 400 };
  function verbMs(d) {
    if (!d) return 0;
    if (d.verb === 'flow') return 500 * Math.max(1, (d.path || []).length) + 250 * (d.path || []).length;
    if (d.verb === 'assemble') return 2000;
    return VERB_MS[d.verb] || 600;
  }
  const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
  const PACE = { brisk: 0.8, normal: 1, slow: 1.35 };
  /** Reading time of a phrase: 330 ms per word, at least 1400 ms. */
  const readMs = (text) => Math.max(1400, 330 * words(text));
  /** Beat duration: reading time, or the verb plus half a second of stillness, whichever is longer; then pace and speed. */
  function beatMs(beat, pace, speed) {
    const base = Math.max(readMs(beat.text), beat.do ? verbMs(beat.do) + 500 : 0);
    return (base * (PACE[pace] || 1)) / (speed || 1);
  }
  const GAP_BEAT = 250, GAP_PASSAGE = 700;
  /** The beats of a passage as shown: real beats, or the whole text as one beat. */
  function beatsOf(p) {
    const v = p.versions[p.shown];
    if (v.kind === 'original' && Array.isArray(p.beats) && p.beats.length) return p.beats;
    if (Array.isArray(v.beats) && v.beats.length) return v.beats;
    return [{ text: v.text }];
  }
  /** Time from beat start until the reading sweep reaches the cue word (0 when there is none). */
  function cueDelay(beat, ms) {
    if (!beat.cue_word) return 0;
    const i = beat.text.indexOf(beat.cue_word); if (i <= 0) return 0;
    return ms * (i / beat.text.length);
  }

  // ------------------------------------------------------------------ scene state
  /** Which object a beat's verb acts on, and which part. */
  function verbTarget(d) {
    let ref = d.target;
    if (d.verb === 'flow') ref = (d.path || [])[d.path.length - 1];
    if (d.verb === 'compare') ref = d.left;
    if (typeof ref !== 'string') return null;
    const [id, part] = ref.split('#');
    return { id, part: part || null };
  }
  /** Default reducer for objects without their own verb(): keeps generic scene state. */
  function defaultVerb(cue, d, part) {
    switch (d.verb) {
      case 'focus': return { ...cue, focus: part };
      case 'annotate': return { ...cue, notes: [...(cue.notes || []), { part, text: d.text, kind: d.kind || 'note' }] };
      case 'unfold': case 'explain': return { ...cue, unfold: part, into: d.into || d.depth || 'internals' };
      case 'assemble': return { ...cue, assembled: [...new Set([...(cue.assembled || []), part || '*'])] };
      case 'transform': return { ...cue, transformed: { ...(cue.transformed || {}), ...((d.to && isPlain(d.to.props)) ? d.to.props : {}) } };
      case 'compare': return { ...cue, compare: { left: d.left, right: d.right } };
      case 'flow': return { ...cue, carry: { at: part, path: d.path, label: d.carry && d.carry.label, value: d.carry && d.carry.value } };
      default: return cue;
    }
  }
  /**
   * Fold every beat's verb up to (pos, beat) into one cue per object. Deterministic, so Go back and replay
   * reproduce exactly the scene of that beat. Passage-level cues (v0.2 style) apply on top for their passage.
   * Returns { cues, last } where last is the verb of the final beat applied.
   */
  function fold(state, pos, beat) {
    const cues = {}; let last = null;
    const ps = state.conversation.passages;
    for (let i = 0; i <= pos && i < ps.length; i++) {
      const p = ps[i];
      for (const id of Object.keys(cues)) { const o = own(state.objects, id); const sp = o ? C.getSpec(o.type) : null; cues[id] = sp && sp.onPassage ? sp.onPassage(cues[id]) : { ...cues[id], notes: [] }; }
      const bs = beatsOf(p); const upto = i < pos ? bs.length - 1 : Math.min(beat, bs.length - 1);
      for (let b = 0; b <= upto; b++) {
        const d = bs[b].do; if (!d) continue;
        const t = verbTarget(d); const o = t ? own(state.objects, t.id) : null; if (!o) continue;
        const sp = C.getSpec(o.type);
        cues[t.id] = (sp.verb || defaultVerb)(cues[t.id] || {}, d, t.part, o);
        if (i === pos && b === upto) last = d;
      }
      if (i === pos && p.cue) for (const [id, c] of Object.entries(p.cue)) if (isPlain(c)) cues[id] = { ...(cues[id] || {}), ...c };
    }
    return { cues, last };
  }

  // ------------------------------------------------------------------ DOM morph
  /** Minimal DOM morph: elements persist across updates, so focus, pointer capture and scroll survive.
   *  Nodes are matched by position, tag and data-key. A control the user is changing keeps its value.
   *  An element with data-layer is handed to onLayer(old, new) instead of being morphed child by child. */
  function morph(from, to, onLayer) {
    const fc = [...from.childNodes], tc = [...to.childNodes];
    tc.forEach((t, i) => {
      const f = fc[i];
      if (!f) { from.appendChild(t); if (t.nodeType === 1 && onLayer) t.querySelectorAll('[data-layer]').forEach((l) => onLayer(null, l)); return; }
      if (f.nodeType !== t.nodeType || f.nodeName !== t.nodeName || (f.nodeType === 1 && f.getAttribute('data-key') !== t.getAttribute('data-key'))) { from.replaceChild(t, f); return; }
      if (f.nodeType !== 1) { if (f.nodeValue !== t.nodeValue) f.nodeValue = t.nodeValue; return; }
      if (onLayer && f.hasAttribute('data-layer')) { onLayer(f, t); return; }
      const holding = f === document.activeElement && f.getAttribute('data-dirty') === '1';
      if (holding) t.setAttribute('data-dirty', '1');
      syncAttrs(f, t);
      morph(f, t, onLayer);
      if ((f.tagName === 'INPUT' || f.tagName === 'SELECT') && !holding && f.value !== t.value) f.value = t.value;
    });
    for (let i = fc.length - 1; i >= tc.length; i--) fc[i].remove();
  }
  function syncAttrs(f, t) {
    for (const a of [...f.attributes]) if (!t.hasAttribute(a.name)) f.removeAttribute(a.name);
    for (const a of [...t.attributes]) if (f.getAttribute(a.name) !== a.value) f.setAttribute(a.name, a.value);
  }

  // ------------------------------------------------------------------ camera (for concept C's map and A's board)
  /**
   * A camera is { x, y, s }: the layer transform translate(x px, y px) scale(s) inside a viewBox of width W.
   * view() turns it into the world rectangle on screen: centre cx, cy and width w = W / s.
   * path() samples van Wijk and Nuij's smooth zoom and pan (zoom out, travel, zoom in), so a long jump
   * keeps the person oriented. rho 1.42 is their recommended value. Short moves come out as plain eases.
   */
  const camera = {
    parse(style) {
      const mx = /matrix\(\s*(-?[\d.e-]+),\s*-?[\d.e-]+,\s*-?[\d.e-]+,\s*-?[\d.e-]+,\s*(-?[\d.e-]+),\s*(-?[\d.e-]+)\)/.exec(style || '');
      if (mx) return { x: Number(mx[2]), y: Number(mx[3]), s: Number(mx[1]) };
      const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)(?:\s*scale\((-?[\d.]+)\))?/.exec(style || '');
      return m ? { x: Number(m[1]), y: Number(m[2]), s: m[3] === undefined ? 1 : Number(m[3]) } : null;
    },
    format: (c) => `translate(${Math.round(c.x * 10) / 10}px,${Math.round(c.y * 10) / 10}px) scale(${Math.round(c.s * 1000) / 1000})`,
    view: (c, W, H) => ({ cx: (W / 2 - c.x) / c.s, cy: (H / 2 - c.y) / c.s, w: W / c.s }),
    fromView: (v, W, H) => { const s = W / v.w; return { x: W / 2 - s * v.cx, y: H / 2 - s * v.cy, s }; },
    path(from, to, W, H, n = 16, rho = 1.42) {
      const a = camera.view(from, W, H), b = camera.view(to, W, H);
      const dx = b.cx - a.cx, dy = b.cy - a.cy, d = Math.hypot(dx, dy); const w0 = a.w, w1 = b.w; const r2 = rho * rho;
      const out = [];
      if (d < 1e-6 || d / Math.max(w0, w1) < 0.15) { // nearly in place: zoom only
        for (let i = 0; i <= n; i++) { const t = i / n; out.push(camera.fromView({ cx: a.cx + dx * t, cy: a.cy + dy * t, w: w0 * Math.pow(w1 / w0, t) }, W, H)); }
        return out;
      }
      const bb = (i) => { const wi = i ? w1 : w0; return (w1 * w1 - w0 * w0 + (i ? -1 : 1) * r2 * r2 * d * d) / (2 * wi * r2 * d); };
      const r = (i) => Math.log(Math.sqrt(bb(i) * bb(i) + 1) - bb(i));
      const r0 = r(0), S = (r(1) - r0) / rho;
      for (let i = 0; i <= n; i++) {
        const sArc = S * i / n; const u = (w0 / (r2 * d)) * (Math.cosh(r0) * Math.tanh(rho * sArc + r0) - Math.sinh(r0));
        const w = w0 * Math.cosh(r0) / Math.cosh(rho * sArc + r0);
        out.push(camera.fromView({ cx: a.cx + dx * u, cy: a.cy + dy * u, w }, W, H));
      }
      return out;
    },
    /** Semantic zoom: the level for a camera scale, given ascending thresholds. lod(2.1, [0.6, 1.5]) is 2. */
    lod: (s, levels) => levels.filter((t) => s >= t).length
  };

  /**
   * The trail: every place a verb visited up to (pos, beat), in order, numbered. Concept C draws it as the
   * amber path with stops; any skin can use it as the history. Pure, like fold().
   */
  function trail(state, pos, beat) {
    const out = []; const ps = state.conversation.passages;
    for (let i = 0; i <= pos && i < ps.length; i++) {
      const bs = beatsOf(ps[i]); const upto = i < pos ? bs.length - 1 : Math.min(beat, bs.length - 1);
      for (let b = 0; b <= upto; b++) {
        const d = bs[b].do; if (!d) continue; const t = verbTarget(d); if (!t) continue;
        const prev = out[out.length - 1];
        if (prev && prev.id === t.id && prev.part === t.part) continue;
        out.push({ n: out.length + 1, passage: ps[i].id, position: i, beat: b, id: t.id, part: t.part, verb: d.verb });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ motion
  const reducedMotion = () => !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const parseXY = (s) => { const m = /(-?[\d.]+)\s*,\s*(-?[\d.]+)/.exec(s || ''); return m ? [Number(m[1]), Number(m[2])] : null; };
  const translateOf = (s) => { const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(s || ''); return m ? [Number(m[1]), Number(m[2])] : null; };

  /**
   * Keyed reconciliation of one layer. Every direct child with data-el keeps its DOM identity; only its
   * attributes and content change, and the difference is animated when opts.animate is true.
   * Returns the list of Animation objects started.
   */
  function reconcile(oldLayer, newLayer, opts) {
    const anims = []; const ms = opts.ms || 700; const easing = C.skin.easing; const tag = opts.tag || 'scene';
    const go = (el, frames, o = {}) => {
      if (!opts.animate) return null;
      const a = el.animate(frames, { duration: o.duration ?? ms, delay: o.delay || 0, easing: o.easing || easing, fill: o.fill || 'backwards' });
      a.id = tag; anims.push(a); return a;
    };
    // Camera: the layer's own transform
    // A data-only render (animate false) never cancels a motion that is still running unless the target moved.
    const camWas = oldLayer.getAttribute('style');
    if (camWas !== newLayer.getAttribute('style')) {
      const camFrom = oldLayer.getAnimations().length ? getComputedStyle(oldLayer).transform : oldLayer.style.transform;
      oldLayer.getAnimations().forEach((a) => a.cancel());
      syncAttrs(oldLayer, newLayer);
      // Long moves follow the van Wijk and Nuij path when both ends are readable cameras; otherwise a plain ease.
      const A = camera.parse(camFrom), B = camera.parse(oldLayer.style.transform); const vb = (oldLayer.ownerSVGElement && oldLayer.ownerSVGElement.viewBox && oldLayer.ownerSVGElement.viewBox.baseVal) || null;
      if (A && B && vb && vb.width) {
        const pts = camera.path(A, B, vb.width, vb.height);
        go(oldLayer, pts.map((c) => ({ transform: camera.format(c) })), { duration: Math.max(ms, 600) });
      } else if (camFrom && camFrom !== 'none') go(oldLayer, [{ transform: camFrom }, { transform: oldLayer.style.transform || 'none' }], { duration: Math.max(ms, 600) });
    } else syncAttrs(oldLayer, newLayer);

    const old = new Map();
    for (const c of [...oldLayer.children]) if (c.dataset.el && !c.dataset.leaving) old.set(c.dataset.el, c);
    let prev = null;
    for (const nc of [...newLayer.children]) {
      const key = nc.dataset.el; let cur = key ? old.get(key) : null;
      if (cur) {
        old.delete(key);
        const moved = cur.getAttribute('style') !== nc.getAttribute('style');
        const running = moved ? cur.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target === cur) : [];
        const fromT = running.length ? getComputedStyle(cur).transform : cur.style.transform;
        const was = { style: cur.getAttribute('style'), sig: cur.getAttribute('data-sig'), kind: (cur.querySelector('.cl-unfold') || {}).dataset?.kind };
        const fields = new Map([...cur.querySelectorAll('[data-f]')].map((f) => [f.getAttribute('data-f'), f.textContent]));
        const wasOn = new Set([...cur.querySelectorAll('[data-pulse="on"]')].map((x) => x.getAttribute('data-part')));
        running.forEach((a) => a.cancel());
        syncAttrs(cur, nc); morph(cur, nc);
        if (was.style !== cur.getAttribute('style') && fromT && fromT !== 'none') {
          const to = cur.style.transform; const via = parseXY(cur.dataset.via); const a = translateOf(fromT.startsWith('matrix') ? '' : fromT);
          const frames = [{ transform: fromT }];
          if (via && a) frames.push({ transform: `translate(${via[0]}px,${via[1] - 30}px)`, offset: 0.5 });
          frames.push({ transform: to });
          go(cur, frames);
        }
        const u = cur.querySelector('.cl-unfold');
        if (u && u.dataset.kind !== was.kind) go(u, [{ transform: 'scale(0.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: Math.max(ms, 500) });
        if (cur.dataset.onchange === 'draw' && was.sig !== cur.getAttribute('data-sig')) cur.querySelectorAll('[pathLength]').forEach((pth) => go(pth, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: Math.max(400, ms * 0.8) }));
        // A sub-step that just became the active one (data-pulse="on") eases in, so stepping inside a card is seen.
        for (const x of cur.querySelectorAll('[data-pulse="on"]')) if (!wasOn.has(x.getAttribute('data-part'))) go(x, [{ opacity: 0.15, transform: 'translate(-10px,0px)' }, { opacity: 1, transform: 'translate(0px,0px)' }], { duration: Math.max(450, ms * 0.8) });
        for (const f of cur.querySelectorAll('[data-f]')) {
          const k = f.getAttribute('data-f');
          if (!fields.has(k)) go(f, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 450, delay: ms * 0.5 });
          else if (fields.get(k) !== f.textContent) go(f, [{ opacity: 0.1, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 450, delay: ms * 0.4 });
        }
      } else {
        cur = nc;
        if (prev && prev.nextSibling !== cur) prev.after(cur); else if (!prev) oldLayer.prepend(cur);
        enter(cur, go, ms);
      }
      if (prev && prev.nextSibling !== cur) prev.after(cur); else if (!prev && oldLayer.firstChild !== cur) oldLayer.prepend(cur);
      prev = cur;
    }
    for (const [, c] of old) {
      c.dataset.leaving = '1';
      const a = go(c, [{ opacity: 1 }, { opacity: 0 }], { duration: 350, fill: 'forwards' });
      if (a) a.onfinish = () => c.remove(); else c.remove();
    }
    return anims;
  }

  /** Entry animations, chosen by data-enter. */
  function enter(el, go, ms) {
    const kind = el.dataset.enter || 'fade'; const from = parseXY(el.dataset.from); const to = el.style.transform;
    if (from && to) { go(el, [{ transform: `translate(${from[0]}px,${from[1]}px)`, opacity: 0 }, { transform: to, opacity: 1 }]); return; }
    if (kind === 'assemble') {
      const kids = [...el.children]; const n = kids.length;
      const maxD = Math.max(...kids.map((k) => Number(k.dataset.d) || 0), 1); const scale = Math.min(1, 1700 / maxD);
      // Manim Create: pieces appear in order, total capped at about 2 s (design A2).
      kids.forEach((k) => go(k, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: (Number(k.dataset.d) || 0) * scale }));
      if (!n) go(el, [{ opacity: 0 }, { opacity: 1 }]);
      return;
    }
    if (kind === 'draw') { const ps = el.querySelectorAll('[pathLength]'); ps.forEach((p) => go(p, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: Math.max(450, ms) })); go(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 250 }); return; }
    const inner = el.querySelector('.cl-unfold');
    if (kind === 'grow' || inner) { go(inner || el, [{ transform: inner ? 'scale(0.3)' : `${to} scale(0.2)`, opacity: 0 }, { transform: inner ? 'scale(1)' : `${to} scale(1)`, opacity: 1 }], { duration: Math.max(ms, 500) }); if (inner) go(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 }); return; }
    if (kind === 'slide-l' || kind === 'slide-r') { const dx = kind === 'slide-l' ? -60 : 60; go(el, [{ transform: `translate(${dx}px,0px)`, opacity: 0 }, { transform: to || 'none', opacity: 1 }]); return; }
    if (kind === 'drop') { go(el, [{ transform: 'translate(0px,-40px)', opacity: 0 }, { transform: to || 'none', opacity: 1 }]); return; }
    go(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 400 });
  }

  /**
   * The motion queue (design A8). One level 2 or 3 motion at a time, in arrival order; a level 3 job jumps
   * ahead of waiting ones but never cuts the running one. Hold pins the view. Camera jobs wait while the
   * person's pointer or focus is in the scene. Quiet and reduced motion make every job an instant end state.
   * job: { level, camera, label, run(animate) -> Animation[] }
   */
  function createQueue(opts) {
    const q = []; let running = null; let seq = 0; const log = [];
    const blocked = (job) => opts.held() || (job.camera && !job.forced && opts.attending());
    async function pump() {
      if (running) return;
      const i = q.findIndex((j) => !blocked(j));
      if (i < 0) { opts.changed(); return; }
      const job = q.splice(i, 1)[0]; running = job; job.id = ++seq;
      const animate = !opts.instant();
      const started = performance.now();
      let anims = [];
      try { anims = job.run(animate, 'verb:' + job.id) || []; } catch (e) { if (global.console) console.warn('Clarity scene job failed', e); }
      log.push({ id: job.id, label: job.label, level: job.level, at: started, animations: anims.length, animate });
      if (log.length > 200) log.shift();
      opts.changed();
      if (anims.length) await Promise.race([Promise.all(anims.map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 4000))]);
      log[log.length - 1].done = performance.now();
      running = null; opts.changed(); pump();
    }
    return {
      push(job) {
        // A newer job for the same slot replaces a waiting older one; the scene never replays stale steps.
        if (job.slot) { const k = q.findIndex((j) => j.slot === job.slot); if (k >= 0) q.splice(k, 1); }
        if (job.level >= 3) { const k = q.findIndex((j) => j.level < 3); if (k >= 0) q.splice(k, 0, job); else q.push(job); } else q.push(job);
        pump();
      },
      /** Apply everything waiting now (the person asked to see it). */
      flush(force) { if (force) q.forEach((j) => { j.forced = true; }); pump(); },
      /** Keep only the last waiting job per slot (after Hold is released). */
      coalesce() { const seen = new Set(); for (let i = q.length - 1; i >= 0; i--) { const s = q[i].slot || ('#' + i); if (seen.has(s)) q.splice(i, 1); else seen.add(s); } },
      waiting: () => q.filter(blocked).length,
      size: () => q.length + (running ? 1 : 0),
      busy: () => !!running,
      log: () => log.slice(),
      kick: pump
    };
  }

  C.engine = { VERB_MS, verbMs, readMs, beatMs, beatsOf, cueDelay, GAP_BEAT, GAP_PASSAGE, PACE, fold, trail, camera, defaultVerb, verbTarget, morph, syncAttrs, reconcile, createQueue, reducedMotion };
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity components v0.3.0: code, flow, history, runpreview, decision, and the plate geometry.
 * Each is registered through Clarity.define() and renders from a context object.
 * Markup conventions used by the shell (see EXTENDING.md):
 *   data-ref="id#part"   selectable object or part (click, Enter, Space)
 *   data-param="name"    parameter control, dispatches {op:'set'}
 *   data-act="action"    declared action, dispatches {op:'invoke'}; data-args holds JSON args
 *   data-key="..."       stable key so keyboard focus survives a re-render
 *   data-mt="key"        mark target: a karaoke phrase with this key lights this element
 *   data-view-target + data-setview   a button that sends a schema-checked {op:'view'} to another object
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  /** A finite number or the fallback. Renderers never interpolate an unchecked value into markup. */
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const TONES = ['teal', 'amber', 'coral', 'ink'];
  const tone = (t) => (TONES.includes(t) ? t : 'amber');

  const selAttr = (ctx, part) => {
    const ref = part ? `${ctx.obj.id}#${part}` : ctx.obj.id;
    const on = ctx.selection.includes(ref);
    return `data-ref="${esc(ref)}" data-key="${esc(ref)}" aria-pressed="${on}" tabindex="0" role="button"`;
  };

  // ---------------------------------------------------- python colouring
  const KW = new Set(['def', 'return', 'if', 'not', 'raise', 'class', 'for', 'in', 'import', 'from', 'None', 'True', 'False', 'and', 'or', 'else', 'elif', 'with', 'as', 'pass', 'is']);
  /** Colour one line of Python. Every token is escaped; the result contains only span markup made here. */
  function colourPy(line) {
    const re = /("""[^"]*"""|"[^"]*"|'[^']*'|#.*$|[A-Za-z_]\w*|\d+(?:\.\d+)?|\s+|.)/g;
    let out = ''; let m; let afterDef = false;
    while ((m = re.exec(line))) {
      const t = m[0]; let cls = '';
      if (/^("""|"|')/.test(t)) cls = 'tk-str';
      else if (t[0] === '#') cls = 'tk-com';
      else if (/^[A-Za-z_]/.test(t)) {
        if (KW.has(t)) cls = 'tk-kw';
        else if (afterDef) cls = 'tk-fn';
        else if (/^[A-Z]/.test(t)) cls = 'tk-type';
      } else if (/^\d/.test(t)) cls = 'tk-num';
      if (/\S/.test(t)) afterDef = t === 'def';
      out += cls ? `<span class="${cls}">${esc(t)}</span>` : esc(t);
    }
    return out;
  }
  C.colourPy = colourPy;

  // -------------------------------------------------------------- code
  C.define('code', {
    title: 'Code',
    // Symbols (functions) and single lines L1..Ln are addressable, so a beat can focus or annotate a line.
    parts: (o) => [...Object.keys(o.props.symbols || {}), ...o.props.lines.map((_, i) => 'L' + (i + 1))],
    describe: (o, part) => !part ? `${o.props.path}` : /^L\d+$/.test(part) ? `line ${part.slice(1)} of ${o.props.path}` : `${o.props.symbols[part].label} in ${o.props.path}, lines ${o.props.symbols[part].from}-${o.props.symbols[part].to}`,
    verb(cue, d, part, o) {
      const lineOf = (pt) => (/^L\d+$/.test(pt || '') ? Number(pt.slice(1)) : (o.props.symbols || {})[pt] ? o.props.symbols[pt].from : null);
      if (d.verb === 'focus') return { ...cue, line: lineOf(part), note: null };
      if (d.verb === 'annotate') return { ...cue, notes: [...(cue.notes || []), { line: lineOf(part), text: String(d.text || '').slice(0, 60), kind: d.kind || 'note' }] };
      if (d.verb === 'transform' && d.to && d.to.props && d.to.props.ghost) return { ...cue, ghost: d.to.props.ghost };
      return cue;
    },
    validate(p) {
      if (typeof p.path !== 'string' || !Array.isArray(p.lines) || !p.lines.every((l) => typeof l === 'string')) return 'code needs path and lines of text';
      for (const [k, s] of Object.entries(p.symbols || {})) if (!(s.from >= 1 && s.to >= s.from && s.to <= p.lines.length)) return 'symbol ' + k + ' has a bad line range';
      return null;
    },
    render(ctx) {
      const { props } = ctx.obj; const cue = ctx.cue || {};
      const startOf = {}; for (const [k, s] of Object.entries(props.symbols || {})) startOf[s.from] = k;
      const inSelected = (n) => Object.entries(props.symbols || {}).some(([k, s]) => ctx.selection.includes(`${ctx.obj.id}#${k}`) && n >= s.from && n <= s.to);
      const cueLine = num(cue.line, null); const t = tone(cue.tone);
      const ghost = cue.ghost && typeof cue.ghost.text === 'string' ? { after: num(cue.ghost.after, -1), text: cue.ghost.text } : null;
      const rows = [];
      props.lines.forEach((line, i) => {
        const n = i + 1; const sym = startOf[n];
        const cls = ['cl-line', n === cueLine ? 'is-cued' : '', inSelected(n) ? 'is-selected' : '', (props.added || []).includes(n) ? 'is-added' : ''].join(' ');
        const body = colourPy(line);
        const text = sym ? `<span class="cl-sym" ${selAttr(ctx, sym)} aria-label="Select ${esc(props.symbols[sym].label)}">${body}</span>` : body;
        const notes = (Array.isArray(cue.notes) ? cue.notes : []).filter((x) => x && x.line === n).map((x) => `<span class="cl-callout cl-note-${esc(x.kind)}" data-tone="${x.kind === 'warning' ? 'coral' : 'teal'}"><i aria-hidden="true"></i>${esc(x.text)}</span>`).join('');
        const callout = (n === cueLine && cue.note ? `<span class="cl-callout" data-tone="${t}"><i aria-hidden="true"></i>${esc(cue.note)}</span>` : '') + notes;
        rows.push(`<div class="${cls}" data-mt="line-${n}" data-tone="${t}"${n === cueLine ? ' data-key="cued-line"' : ''}><span class="cl-ln" aria-hidden="true">${n}</span><code>${text || ' '}</code>${callout}</div>`);
        if (ghost && ghost.after === n) rows.push(`<div class="cl-line is-ghost" data-mt="line-ghost"><span class="cl-ln" aria-hidden="true">+</span><code>${colourPy(ghost.text)}</code><span class="cl-callout" data-tone="coral"><i aria-hidden="true"></i>preview, not applied</span></div>`);
      });
      return `<div class="cl-code" role="group" aria-label="Source of ${esc(props.path)}">${rows.join('')}</div>${props.note ? `<p class="cl-note">${esc(props.note)}</p>` : ''}`;
    }
  });

  // -------------------------------------------------------------- flow
  // Kept from v0.2.1 as part of the contract (and its tests). The v0.3 demo page draws pipelines with codescene instead.
  C.define('flow', {
    title: 'Data flow',
    parts: (o) => o.props.nodes.map((n) => n.id),
    describe: (o, part) => part ? `step "${o.props.nodes.find((n) => n.id === part).label}" of ${o.props.caption || o.id}` : (o.props.caption || o.id),
    validate(p) {
      if (!Array.isArray(p.nodes) || !p.nodes.every((n) => n && typeof n.id === 'string' && typeof n.label === 'string' && Number.isFinite(n.x) && Number.isFinite(n.y))) return 'flow nodes need id, label, x, y';
      const ids = new Set(p.nodes.map((n) => n.id)); if (ids.size !== p.nodes.length) return 'flow node ids must be unique';
      if (!Array.isArray(p.edges) || !p.edges.every((e) => ids.has(e[0]) && ids.has(e[1]))) return 'flow edges must join known nodes';
      return null;
    },
    actions: {
      move: {
        label: 'Move node', keys: 'Arrow keys on a focused node',
        run({ obj, args, state }) {
          const n = obj.props.nodes.find((x) => x.id === args.node);
          if (!n) throw Error('Unknown node ' + args.node);
          const cur = ((state.view[obj.id] || {}).positions || {})[n.id] || { x: n.x, y: n.y };
          const x = Math.max(0, Math.min(560, Math.round(cur.x + (Number(args.dx) || 0))));
          const y = Math.max(0, Math.min(160, Math.round(cur.y + (Number(args.dy) || 0))));
          return [{ op: 'view', id: obj.id, props: { positions: { [n.id]: { x, y } } } }];
        }
      }
    },
    view: { positions: { kind: 'map', keys: 'parts', of: { kind: 'record', fields: { x: { kind: 'number', min: 0, max: 560 }, y: { kind: 'number', min: 0, max: 160 } } } } },
    runtime: ['values'],
    events: { value: (obj, payload) => ({ values: { [payload.node]: payload.value } }) },
    render(ctx) {
      const cue = ctx.cue || {}; const W = 125, H = 50;
      const pos = (ctx.view && ctx.view.positions) || {};
      const props = { ...ctx.obj.props, nodes: ctx.obj.props.nodes.map((n) => { const q = own(pos, n.id) || {}; return { ...n, x: num(q.x, num(n.x, 0)), y: num(q.y, num(n.y, 0)) }; }) };
      const byId = new Map(props.nodes.map((n) => [n.id, n]));
      const edges = props.edges.map(([a, b]) => {
        const p = byId.get(a), q = byId.get(b); if (!p || !q) return ''; const on = cue.edge && cue.edge[0] === a && cue.edge[1] === b;
        return `<path class="cl-edge ${on ? 'is-cued' : ''}" d="M${p.x + W},${p.y + H / 2} C${p.x + W + 30},${p.y + H / 2} ${q.x - 30},${q.y + H / 2} ${q.x},${q.y + H / 2}" marker-end="url(#${ctx.uid}-arrow)"/>`;
      }).join('');
      const nodes = props.nodes.map((n) => {
        const sel = ctx.selection.includes(`${ctx.obj.id}#${n.id}`);
        return `<g class="cl-node ${n.id === cue.node ? 'is-cued' : ''} ${sel ? 'is-selected' : ''}" transform="translate(${n.x} ${n.y})" data-node="${esc(n.id)}" ${selAttr(ctx, n.id)} aria-label="${esc(n.label)}. Enter selects, arrow keys move."><rect width="${W}" height="${H}" rx="7"/><text x="${W / 2}" y="${H / 2 + 5}" text-anchor="middle">${esc(n.label)}</text></g>`;
      }).join('');
      return `<svg class="cl-flow" viewBox="0 0 690 210" role="group" aria-label="${esc(props.caption || 'Data flow')}"><defs><marker id="${ctx.uid}-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8" fill="none" stroke="currentColor"/></marker></defs>${edges}${nodes}</svg>`;
    }
  });

  // ----------------------------------------------------------- history
  // Rendered as the "Proposed edit" panel: the newest proposed version, its diff, and a preview button.
  C.define('history', {
    title: 'Change history',
    parts: (o) => o.props.versions.map((v) => v.v),
    describe: (o, part) => { const v = o.props.versions.find((x) => x.v === part); return part ? `${part} of ${o.props.artifact} (${v.status}): ${v.summary}` : `history of ${o.props.artifact}`; },
    validate(p) {
      if (typeof p.artifact !== 'string' || !Array.isArray(p.versions) || !p.versions.length) return 'history needs artifact and versions';
      if (!p.versions.every((v) => typeof v.v === 'string' && ['applied', 'proposed', 'rejected'].includes(v.status))) return 'versions need v and status applied, proposed or rejected';
      return null;
    },
    events: { version: (obj, payload) => ({ versions: [...obj.props.versions, payload] }) },
    render(ctx) {
      const { props } = ctx.obj;
      const chosen = props.versions.find((v) => ctx.selection.includes(`${ctx.obj.id}#${v.v}`))
        || [...props.versions].reverse().find((v) => v.status === 'proposed') || props.versions[props.versions.length - 1];
      const diff = (chosen.diff || []).map(([m, t]) => `<div class="cl-diff ${m === '+' ? 'is-add' : m === '-' ? 'is-del' : ''}"${m === '+' ? ' data-mt="d-add" data-tone="coral"' : ''}><span aria-hidden="true">${esc(m)}</span><code>${colourPy(t)}</code><span class="cl-sr">${m === '+' ? 'added' : m === '-' ? 'removed' : ''}</span></div>`).join('');
      const list = props.versions.map((v) => `<li><span class="cl-hist ${v === chosen ? 'is-current' : ''}" ${selAttr(ctx, v.v)}><strong>${esc(v.v)}</strong> <span class="cl-tag cl-tag-${esc(v.status)}">${esc(v.status)}</span> <span class="cl-muted">${esc(v.by || '')}</span></span></li>`).join('');
      const pv = props.preview && typeof props.preview.target === 'string' ? props.preview : null;
      const on = pv && ctx.state && ((own(ctx.state.view, pv.target) || {}).preview === 1);
      const btn = pv && chosen.status === 'proposed' ? `<button class="cl-preview" data-view-target="${esc(pv.target)}" data-setview='${esc(JSON.stringify({ preview: on ? 0 : 1 }))}' data-key="preview" aria-pressed="${!!on}"><span aria-hidden="true" class="cl-ico">&#9883;</span> ${on ? 'Hide the preview' : 'Preview its effect'}</button>` : '';
      return `<p class="cl-editsum">${esc(chosen.summary)}${chosen.status !== 'applied' ? ` <span class="cl-tag cl-tag-${esc(chosen.status)}">${esc(chosen.status)}, not applied</span>` : ''}</p>
        <div class="cl-diffbox">${diff || '<p class="cl-muted">No diff recorded.</p>'}</div>
        <div class="cl-editrow">${btn}<ol class="cl-histlist" aria-label="Versions">${list}</ol></div>`;
    }
  });

  // --------------------------------------------------- plate geometry
  // Synthetic stress field: Kirsch's elastic solution for a plate with a circular hole under remote stress
  // along x, scaled by the load factor k/total. It is an analytic illustration, never a finite element result.
  function kirsch(x, y, a, s) {
    const r2 = x * x + y * y; if (r2 < a * a) return null;
    const th = Math.atan2(y, x); const q = (a * a) / r2;
    return s * (1 - q * (1.5 * Math.cos(2 * th) + Math.cos(4 * th)) + 1.5 * q * q * Math.cos(4 * th));
  }
  /** Plate half-width 1, half-height 0.5, hole radius 0.22, in model units. */
  const PLATE = { W: 1, H: 0.5, a: 0.22 };
  /** Drawn mesh density for a configured "elements per edge": an O-grid around the hole. A picture only; no solver uses it. */
  function meshSize(mesh) {
    const m = num(mesh, 40);
    return { nt: Math.max(16, Math.min(64, Math.round(m * 0.8 / 4) * 4)), nr: Math.max(4, Math.min(12, Math.round(m / 6))) };
  }
  const meshCache = new Map();
  /** Quadrilateral elements of the O-grid: corners in model units and the centroid. Graded toward the hole. */
  function plateMesh(nt, nr) {
    const key = nt + 'x' + nr; if (meshCache.has(key)) return meshCache.get(key);
    const { W, H, a } = PLATE; const pts = [];
    for (let i = 0; i <= nr; i++) {
      const g = Math.pow(i / nr, 1.6); const row = [];
      for (let k = 0; k < nt; k++) {
        const th = (2 * Math.PI * k) / nt + Math.PI / nt; const c = Math.cos(th), s = Math.sin(th);
        const t = Math.min(Math.abs(c) > 1e-9 ? W / Math.abs(c) : Infinity, Math.abs(s) > 1e-9 ? H / Math.abs(s) : Infinity);
        row.push([a * c + g * (t * c - a * c), a * s + g * (t * s - a * s)]);
      }
      pts.push(row);
    }
    const els = [];
    for (let i = 0; i < nr; i++) for (let k = 0; k < nt; k++) {
      const k2 = (k + 1) % nt; const q = [pts[i][k], pts[i + 1][k], pts[i + 1][k2], pts[i][k2]];
      els.push({ i, k, q, c: [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4] });
    }
    const out = { nt, nr, els }; meshCache.set(key, out); return out;
  }
  C.plate = { PLATE, kirsch, meshSize, plateMesh };

  // Mock frame generator used by the simulation example's MOCK adapter: analytic values at the drawn elements' centroids.
  C.syntheticPlateFrame = function (config, k, total) {
    const factor = k / total; const s = config.load * factor;
    const { nt, nr } = meshSize(config.mesh); const m = plateMesh(nt, nr);
    let peak = 0; let at = 0;
    const field = m.els.map((e, idx) => { const v = kirsch(e.c[0], e.c[1], PLATE.a, s); if (v > peak) { peak = v; at = idx; } return Math.round(v * 10) / 10; });
    return { k, factor, field, peak: Math.round(peak * 10) / 10, at, nt, nr };
  };

  // -------------------------------------------------------- run preview
  C.define('runpreview', {
    title: 'Run preview',
    describe: (o) => `${o.props.model} (mesh ${o.props.params.mesh}, ${o.props.params.increments} increments)`,
    params: {
      mesh: { kind: 'int', min: 10, max: 120, step: 10, default: 40, label: 'Elements per edge', material: true },
      increments: { kind: 'int', min: 5, max: 60, step: 5, default: 30, label: 'Load increments', material: true },
      load: { kind: 'number', min: 50, max: 400, step: 10, default: 200, label: 'Remote stress, MPa', material: true },
      ranks: { kind: 'int', min: 1, max: 16, step: 1, default: 4, label: 'Processes', material: true },
      shown: { kind: 'enum', options: ['stress', 'ratio'], default: 'stress', label: 'Colour shows', material: false, display: true, labels: { stress: 'Stress, MPa', ratio: 'Stress over remote stress' } }
    },
    validate(p) { return typeof p.model === 'string' ? null : 'runpreview needs a model name'; },
    actions: {
      review: { label: 'Propose this configuration', run: ({ obj }) => [{ op: 'propose', target: obj.id, action: 'run', summary: `Start the ${obj.props.model} run?` }] }
    },
    // Inspection state: which run and which increment are shown. null returns to the latest.
    view: { run: { kind: 'string', nullable: true, pattern: /^run:[\w.-]+$/, maxLength: 80 }, frame: { kind: 'int', min: 1, max: 100000, nullable: true } },
    decision: {
      configOf: (o) => ({ model: o.props.model, mesh: o.props.params.mesh, increments: o.props.params.increments, load: o.props.params.load, ranks: o.props.params.ranks }),
      variants: {
        full: (c) => c,
        trial: (c) => ({ ...c, mesh: Math.max(10, Math.round(c.mesh / 20) * 10), increments: Math.min(5, c.increments) })
      },
      estimate(c, evidence) {
        const dofs = 2 * (c.mesh + 1) ** 2; const band = 2 * (c.mesh + 1) + 2;
        const mb = (dofs * band * 8) / 1048576;
        const out = [
          { label: 'Unknowns', value: dofs.toLocaleString('en-US'), basis: 'Exact count, 2 displacements per node on a square grid' },
          { label: 'Matrix memory', value: mb < 1 ? '< 1 MB' : `about ${mb.toFixed(0)} MB`, basis: 'Formula for banded storage of 8 byte reals, not measured' }
        ];
        const last = evidence[evidence.length - 1];
        if (!last) out.push({ label: 'Wall time', value: null, basis: 'Unknown. No completed run of this model yet, so a trial would measure it' });
        else {
          const unit = last.measured.wallMs / (last.config.mesh ** 2 * last.config.increments);
          const ms = unit * c.mesh ** 2 * c.increments;
          out.push({ label: 'Wall time', value: ms < 1000 ? `about ${Math.round(ms)} ms` : `about ${(ms / 1000).toFixed(1)} s`,
            basis: `Extrapolated from ${last.run} assuming time grows with elements times increments. Measured on the MOCK timer, so it says nothing about a real solver` });
        }
        return out;
      }
    },
    render(ctx) {
      const { obj } = ctx; const P = obj.props.params; const s = C.getSpec('runpreview');
      const active = ctx.runs.filter((r) => ['running', 'cancelling'].includes(r.status)).slice(-1)[0] || null;
      const controls = Object.entries(s.params).map(([name, p]) => {
        const id = `${ctx.uid}-${name}`; const v = P[name];
        const ran = active && Object.hasOwn(active.config, name) ? active.config[name] : undefined;
        const differs = ran !== undefined && ran !== v;
        const input = p.kind === 'enum'
          ? `<select id="${id}" data-param="${name}" data-key="param-${name}">${p.options.map((o) => `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc((p.labels || {})[o] || o)}</option>`).join('')}</select>`
          : `<input id="${id}" type="range" min="${p.min}" max="${p.max}" step="${p.step || 1}" value="${num(v, p.default)}" data-param="${name}" data-key="param-${name}"${differs ? ` aria-describedby="${id}-differs"` : ''}>`;
        return `<div class="cl-param${differs ? ' is-differs' : ''}"><label for="${id}">${esc(p.label)}${p.material ? '<span class="cl-mat" title="Changing this withdraws any approval"> material</span>' : ''}</label>${input}<output for="${id}">${esc(p.kind === 'enum' ? '' : v)}</output>${differs ? `<span class="cl-differs" id="${id}-differs">Differs from the running run, which uses ${esc(ran)}</span>` : ''}</div>`;
      }).join('');
      const current = C.util.canonical(s.decision.configOf(obj));
      const waiting = ctx.state.decisionOrder.map((id) => ctx.state.decisions[id])
        .some((d) => d.target === obj.id && ['pending', 'adjusting'].includes(d.status) && d.configText === current);
      const ms = meshSize(P.mesh);
      return `<div class="cl-runpreview" data-mt="config" data-tone="teal"><div class="cl-params" role="group" aria-label="Run configuration">${controls}</div>
        <p class="cl-note">The drawn mesh has ${ms.nt * ms.nr} elements, a picture of this density. No solver uses it.</p>
        <div class="cl-actions"><button class="cl-primary" data-act="review" data-key="review" ${waiting ? 'disabled aria-describedby="' + ctx.uid + '-same"' : ''}>Propose this configuration</button>${waiting ? ` <span class="cl-muted cl-small" id="${ctx.uid}-same">This configuration is already waiting in the decision.</span>` : ''}</div></div>`;
    }
  });

  // ------------------------------------------------------------ decision
  const WHO = { agent: 'The agent', adapter: 'The adapter', human: 'You', script: 'The page' };
  /** Plain words for why this proposal replaced an earlier one. */
  function causeText(d) {
    if (!(d.prior || d.supersedes) || !d.cause) return '';
    const who = WHO[d.cause.source] || 'Something';
    if (!d.cause.changes.length) return `${who} replaced the earlier proposal with the same configuration.`;
    return `${who} changed ${d.cause.changes.map((c) => `${c.label} from ${c.from ?? 'nothing'} to ${c.to ?? 'nothing'}`).join(', ')}.`;
  }
  C.decisionCauseText = causeText;

  C.define('decision', {
    title: 'Decision',
    describe: (o) => `decision about ${o.props.target}`,
    validate(p) { return typeof p.target === 'string' ? null : 'decision needs a target'; },
    render(ctx) {
      const d = ctx.decision;
      if (!d) return `<p class="cl-muted">No proposal is waiting. When a costly action is proposed, its exact configuration appears here and nothing starts until you answer.</p>`;
      // review N1: "was" rows compare with the prior decision on this target in any status, not only the superseded one.
      const prev = d.prior || d.supersedes ? own(ctx.state.decisions, d.prior || d.supersedes) : null;
      const full = own(d.variants, 'full'); const trial = own(d.variants, 'trial');
      const keys = [...new Set([...Object.keys(d.config), ...(trial ? Object.keys(trial.config) : [])])];
      const show = (v) => esc(v ?? '');
      const rows = keys.map((k) => {
        const fv = full ? own(full.config, k) : own(d.config, k); const tv = trial ? own(trial.config, k) : undefined;
        const changed = prev && JSON.stringify(own(prev.config, k)) !== JSON.stringify(own(d.config, k));
        const tdiff = trial && JSON.stringify(tv) !== JSON.stringify(fv);
        return `<tr class="${changed ? 'is-changed' : ''}"><th scope="row">${esc(k)}</th><td>${show(fv)}${changed ? ` <span class="cl-muted">(was ${show(own(prev.config, k))})</span>` : ''}</td>${trial ? `<td class="${tdiff ? 'is-trialdiff' : ''}">${show(tv)}</td>` : ''}</tr>`;
      }).join('');
      const variant = (name, title) => {
        const v = own(d.variants, name); if (!v) return '';
        const est = v.estimates.map((e) => `<li><span>${esc(e.label)}</span> <strong class="${e.value == null ? 'is-unknown' : ''}">${esc(e.value ?? 'unknown')}</strong><br><small class="cl-muted">${esc(e.basis)}</small></li>`).join('');
        return `<div class="cl-variant"><div class="cl-eyebrow">${esc(title)}, estimates</div><ul class="cl-est">${est}</ul></div>`;
      };
      const open = ['pending', 'adjusting'].includes(d.status);
      const needsAck = open && d.needsAck && !d.acknowledged;
      const armed = ctx.armed !== false;
      const tobj = own(ctx.state.objects, d.target); const tspec = tobj ? C.getSpec(tobj.type) : null;
      // review N5: only a target that still declares a decision can drift; anything else is history.
      const drifted = !open && tobj && tspec && tspec.decision && C.util.canonical(tspec.decision.configOf(tobj)) !== d.configText;
      const gone = !open && (!tobj || !tspec || !tspec.decision);
      const cause = open ? causeText(d) : '';
      const marked = open && ctx.state.marks && own(ctx.state.marks, d.id);
      const replaying = ctx.state.connection && ['replaying', 'disconnected'].includes(ctx.state.connection.state);
      const banner = {
        pending: needsAck ? 'Read the new configuration, then confirm you have read the change. Nothing has started.' : 'Waiting for your answer. Nothing has started.',
        adjusting: 'Adjust the parameters. A changed configuration comes back here for a new answer. Nothing has started.',
        approved: `Approved (${d.approved && d.approved.variant}). Starting is checked again by the adapter.`,
        consumed: 'Approved and started. This approval has been used and cannot start another run.',
        cancelled: 'Cancelled. Nothing was started.',
        superseded: 'Replaced by a newer proposal.',
        invalidated: 'Approval withdrawn because the configuration changed.'
      }[d.status];
      // design R3, R5: the waiting state lives on the buttons themselves, so nothing above them moves.
      // Only Run full and Run smaller trial wait; Adjust and Cancel stay live.
      const btn = (choice, label, cls = '') => {
        const gated = choice === 'full' || choice === 'trial';
        let why = '';
        if (open && gated) why = marked ? 'needs review' : replaying ? 'state unknown' : needsAck ? 'confirm the change first' : !armed ? 'available in a moment' : '';
        const off = !open || (gated && why);
        return `<button class="${cls}" data-decide="${choice}" data-decision="${esc(d.id)}" data-hash="${esc(d.configHash)}" data-key="decide-${choice}" ${off ? 'disabled' : ''}>${label}${why ? `<span class="cl-why">, ${why}</span>` : ''}</button>`;
      };
      // review N6: the acknowledgement waits for the same delay as the run buttons.
      const ack = needsAck ? `<button class="cl-ack" data-ack="${esc(d.id)}" data-hash="${esc(d.configHash)}" data-key="ack" ${armed ? '' : 'disabled'}>I have read the change${armed ? '' : '<span class="cl-why">, in a moment</span>'}</button>` : '';
      const history = ctx.state.decisionOrder.map((id) => ctx.state.decisions[id]).filter((x) => x.target === d.target)
        .map((x) => { const h = x.history[x.history.length - 1]; return `<li><code>${esc(x.id)}</code> ${esc(x.status)}${h.note ? ` · ${esc(h.note)}` : ''}</li>`; }).join('');
      const mock = ctx.live ? '' : '<span class="cl-tag cl-tag-mock" title="This decision gates a MOCK run, not a real computation">MOCK</span> ';
      // review N9: a headline the agent or adapter wrote is attributed, never shown as the page's own words.
      const firstBy = d.history[0] && d.history[0].source;
      const by = ['agent', 'adapter'].includes(firstBy) ? `${WHO[firstBy]} asks: ` : '';
      return `<div class="cl-decision is-${esc(d.status)}${needsAck ? ' needs-ack' : ''}" role="group" aria-labelledby="${ctx.uid}-q" data-mt="decision" data-tone="amber">
        <h3 id="${ctx.uid}-q">${mock}${esc(by)}${esc(d.summary)}</h3>
        <p class="cl-status" data-status="${esc(d.status)}" data-key="status" tabindex="-1"><strong>${esc(d.status)}</strong>. ${cause ? `<span class="cl-cause">${esc(cause)}</span> ` : ''}${esc(banner)}</p>
        ${marked ? '<p class="cl-marknote">This proposal rests on something you corrected. Review it before running.</p>' : ''}
        ${open && replaying ? '<p class="cl-marknote">State unknown until the bridge reports. Nothing can start until then.</p>' : ''}
        ${drifted ? '<p class="cl-drift">The model has changed since this decision, so the table below is history. Use Propose this configuration to propose the current one.</p>' : ''}
        ${gone ? '<p class="cl-drift">The object this decision was about has been replaced or removed. The table below is history.</p>' : ''}
        <table class="cl-config"><caption>Exact configurations</caption><thead><tr><td></td><th scope="col">Full run <code title="Fingerprint of the canonical configuration">#${esc((full ? full.hash : d.configHash).slice(0, 10))}</code></th>${trial ? `<th scope="col">Smaller trial <code>#${esc(trial.hash.slice(0, 10))}</code></th>` : ''}</tr></thead><tbody>${rows}</tbody></table>
        <div class="cl-choices">${ack}${btn('full', 'Run full', 'cl-primary')}${btn('trial', 'Run smaller trial')}${btn('adjust', 'Adjust')}${btn('cancel', 'Cancel')}</div>
        <details class="cl-estimates"><summary>Estimates and their basis</summary><div class="cl-variants">${variant('full', 'Full run')}${variant('trial', 'Smaller trial')}</div></details>
        <details><summary>Decision history</summary><ul class="cl-dhist">${history}</ul></details></div>`;
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity scenes v0.3.0: codescene and platescene.
 * A scene renders keyed elements into two layers that the shell hands to the motion engine:
 *   <g data-layer="world">  moves with the camera (its own style transform)
 *   <g data-layer="hud">    fixed overlay in the same viewBox
 * Every direct child of a layer has data-el="key". The engine keeps each element's identity across
 * passages and animates the difference (position, entry, exit, changed fields) with the Web Animations API.
 * Scene props never carry markup; every number is coerced before it reaches an attribute.
 *
 * Extra spec hooks read by the shell (all optional):
 *   scene: true             body has layers for the motion engine
 *   watch(ctx)              more inputs for the re-render signature
 *   overlay(ctx)            { objectId: cue } replacing another object's cue (step into, example, preview)
 *   acts(ctx)               [{ key, label, props, disabled }] buttons shown beside the narration
 *   substeps(ctx)           { count, current } for automatic stepping inside an unfolded step
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const r1 = (v) => Math.round(num(v, 0) * 10) / 10;
  const tone = (t) => C.skin.tone(t);
  const T = (x, y, s) => `transform:translate(${r1(x)}px,${r1(y)}px)${s ? ` scale(${num(s, 1)})` : ''}`;
  const W = 900, H = 500;
  /** Camera: centre (cx, cy) in world units, scale s. */
  const cam = (cx, cy, s) => `transform:translate(${r1(W / 2 - s * cx)}px,${r1(H / 2 - s * cy)}px) scale(${num(s, 1)})`;
  const g = (key, x, y, inner, attrs = '') => `<g data-el="${esc(key)}" style="${T(x, y)}" ${attrs}>${inner}</g>`;
  const sel = (ctx, part) => { const ref = `${ctx.obj.id}#${part}`; return `data-ref="${esc(ref)}" data-key="${esc(ref)}" aria-pressed="${ctx.selection.includes(ref)}" tabindex="0" role="button"`; };
  /** A horizontal curly brace opening downward from x1 to x2 at height y. */
  function brace(x1, x2, y, h = 14) {
    const m = (x1 + x2) / 2; const k = h / 2;
    return `M${r1(x1)} ${r1(y)} q0 ${k} ${k} ${k} L${r1(m - k)} ${r1(y + k)} q${k} 0 ${k} ${k} q0 ${-k} ${k} ${-k} L${r1(x2 - k)} ${r1(y + k)} q${k} 0 ${k} ${-k}`;
  }
  const strval = (v) => (typeof v === 'number' ? String(r1(v)) : String(v ?? ''));
  /** One field line of a record: key in ink, value coloured like code (strings coral, words teal). */
  function field(k, v, x, y, extra = '') {
    const s = strval(v); const isStr = /^["']/.test(s) || /^</.test(s);
    return `<text class="cl-rf" data-f="${esc(k)}" x="${x}" y="${y}" ${extra}>${esc(k)}: <tspan class="${isStr ? 'tk-str' : /^\d/.test(s) ? 'tk-num' : 'tk-word'}">${esc(s)}</tspan></text>`;
  }
  const eqTerm = (key, html, on, t) => `<span class="cl-term${on ? ' is-on' : ''}" data-mt="${esc(key)}" data-tone="${tone(t)}">${html}</span>`;

  // ================================================================ code scene
  const N = {
    validate: { x: 40, y: 290, w: 150, h: 62, label: 'validate' },
    transform: { x: 395, y: 290, w: 160, h: 62, label: 'transform' },
    save: { x: 740, y: 290, w: 140, h: 62, label: 'save' }
  };
  const REQ = { x: 24, y: 20, w: 180, h: 104 };
  const CHIP = { w: 166, h: 78, at1: [205, 282], at2: [562, 282] };
  const BRACES = {
    validate: { x1: 40, x2: 355, lines: ['Check and create', 'a valid record'] },
    transform: { x1: 395, x2: 555, lines: ['Transform', 'the record'] },
    save: { x1: 740, x2: 880, lines: ['Persist', 'the result'] }
  };
  const ORDER = ['request', 'validate', 'transform', 'transformed', 'save'];
  const INNER = {
    transform: [
      { code: 'normalize(rec.data)', line: 13, note: 'normalize the data', change: 'data', caption: 'normalize(rec.data) cleans the data. "foo" is already clean, so it stays "foo".', term: 't-norm' },
      { code: 'rec.status = "transformed"', line: 14, note: 'mark it transformed', change: 'status', caption: 'The status field is overwritten in place: valid becomes transformed.', term: 't-status' },
      { code: 'return rec', line: 15, note: 'return the same object', change: null, caption: 'transform returns the same object it received, now changed. No copy is made.', term: 't-ret' }
    ]
  };

  function nodeEl(ctx, id, cls, mt) {
    const n = N[id];
    return g('n-' + id, n.x, n.y, `<rect class="cl-halo" x="-7" y="-7" width="${n.w + 14}" height="${n.h + 14}" rx="17"/><rect class="cl-box" width="${n.w}" height="${n.h}" rx="12"/><text class="cl-nlabel" x="${n.w / 2}" y="${n.h / 2 + 8}" text-anchor="middle">${esc(n.label)}</text>`,
      `class="cl-snode ${cls}" data-mt="${mt || 'n-' + id}" ${sel(ctx, id)} aria-label="${esc(n.label)} step, ${cls.includes('is-focus') ? 'active now' : cls.includes('is-done') ? 'done' : 'not reached yet'}. Enter attaches it to your next message."`);
  }

  function recordInner(title, fields, h, ghostTone) {
    const rows = fields.map(([k, v, t], i) => field(k, v, 12, 46 + i * 20, t ? `data-tone="${tone(t)}" class="cl-rf is-new"` : '')).join('');
    return `<rect class="cl-halo" x="-6" y="-6" width="${CHIP.w + 12}" height="${h + 12}" rx="13"/><rect class="cl-box" width="${CHIP.w}" height="${h}" rx="9"${ghostTone ? ' stroke-dasharray="5 4"' : ''}/><text class="cl-rtitle" x="12" y="21">${esc(title)}</text><line class="cl-rrule" x1="0" x2="${CHIP.w}" y1="29" y2="29"/>${rows}`;
  }

  function recordFields(stage, preview, compact) {
    const status = ['transformed', 'save'].includes(stage) ? '"transformed"' : '"valid"';
    const f = [['id', 42], ['status', status]];
    if (!compact) f.push(['data', '"foo"']);
    if (preview) f.push(['ts', 'now()', 'coral']);
    return f;
  }

  /** The person's own view choices win over the narration; undefined means follow the narration. */
  function codeMode(v, cue) {
    const inside = v.inside !== undefined ? v.inside === 'transform' : cue.unfold === 'transform';
    const sub = Math.min(2, Math.max(0, num(v.inside !== undefined ? v.sub : cue.sub, num(v.sub, 0))));
    return { inside, sub, example: !inside && v.example === 1, preview: v.preview === 1 || cue.preview === 1 };
  }

  C.define('codescene', {
    title: 'Scene',
    scene: true,
    parts: () => ['request', 'validate', 'transform', 'save', 'record', 'step1', 'step2', 'step3'],
    /** How beats move this scene. Pure: (cue, verb, part) -> cue. */
    verb(cue, d, part) {
      const addB = (b) => (own(BRACES, b) ? [...new Set([...(cue.braces || []), b])] : (cue.braces || []));
      const stepN = /^step([1-3])$/.exec(part || '');
      switch (d.verb) {
        case 'flow': {
          const val = d.carry && d.carry.value; const transformed = val && /transformed/.test(String(val.status));
          const at = part === 'transform' && transformed ? 'transformed' : ORDER.includes(part) ? part : cue.at;
          return { ...cue, at, focus: part === 'transform' && transformed ? 'transform' : part, card: true, braces: addB(part), eq: ['t-' + part], unfold: null, kind: null };
        }
        case 'focus':
          if (stepN) return { ...cue, unfold: 'transform', sub: Number(stepN[1]) - 1 };
          return { ...cue, focus: part === 'record' ? cue.focus : part, card: part !== 'request', braces: addB(part), eq: ['t-' + (part === 'request' ? 'handle' : part)], unfold: null };
        case 'unfold': case 'explain': return part === 'transform' ? { ...cue, unfold: 'transform', sub: 0 } : cue;
        case 'transform': return { ...cue, ...((d.to && d.to.props) || {}) };
        case 'compare': return { ...cue, kind: 'compare', focus: 'save', at: 'save', card: true, braces: addB('save') };
        case 'annotate': return { ...cue, braces: addB(part) };
        default: return cue;
      }
    },
    onPassage: (cue) => ({ ...cue, kind: null }),
    describe: (o, part) => /^step/.test(part || '') ? `inner step ${part.slice(4)} of transform()` : part === 'record' ? 'the record with id 42 moving through the pipeline' : part ? `step "${part}" of ${o.props.caption || 'the request pipeline'}` : (o.props.caption || 'request pipeline scene'),
    validate(p) { return typeof p.caption === 'string' ? null : 'codescene needs a caption'; },
    view: {
      inside: { kind: 'string', nullable: true, pattern: /^transform$/, maxLength: 20 },
      sub: { kind: 'int', min: 0, max: 5 },
      example: { kind: 'int', min: 0, max: 1 },
      preview: { kind: 'int', min: 0, max: 1 }
    },
    overlay(ctx) {
      const v = ctx.view || {}; const cue = ctx.cue || {}; const code = ctx.obj.props.code; if (!code) return null;
      const m = codeMode(v, cue);
      if (m.inside) { const s = INNER.transform[m.sub]; return { [code]: { line: s.line, note: s.note, tone: 'amber' } }; }
      if (m.example) return { [code]: { line: 9, note: 'raised here', tone: 'coral' } };
      if (m.preview) return { [code]: { line: 14, note: 'the edit goes after this line', tone: 'coral', ghost: { after: 14, text: '    rec.ts = now()' } } };
      const lines = ctx.obj.props.lines || {}; const ln = cue.focus && own(lines, cue.focus);
      return ln ? { [code]: { line: ln, note: 'Current call', tone: cue.focus === 'transform' ? 'amber' : 'teal' } } : null;
    },
    acts(ctx) {
      const v = ctx.view || {}; const m = codeMode(v, ctx.cue || {});
      if (m.inside) {
        const s = m.sub;
        return [
          { key: 'sub-back', label: 'Step back', props: { sub: Math.max(0, s - 1) }, disabled: s <= 0 },
          { key: 'sub-next', label: 'Next step', props: { sub: Math.min(2, s + 1) }, disabled: s >= 2 },
          { key: 'step-out', label: 'Step out', props: { inside: null, sub: 0 } }
        ];
      }
      return [
        { key: 'step', label: 'Step into transform()', icon: '&#9654;', props: { inside: 'transform', sub: 0, example: 0 } },
        { key: 'example', label: v.example === 1 ? 'Back to the trace' : 'Show example', icon: '&#8599;', props: { example: v.example === 1 ? 0 : 1, inside: null }, pressed: v.example === 1 }
      ];
    },
    substeps(ctx) { const v = ctx.view || {}; return v.inside === 'transform' ? { count: 3, current: num(v.sub, 0) } : null; },
    render(ctx) {
      const cue = ctx.cue || {}; const v0 = ctx.view || {}; const m = codeMode(v0, cue);
      const inside = m.inside; const example = m.example; const preview = m.preview; const v = { ...v0, sub: m.sub };
      const stage = ORDER.includes(cue.at) ? cue.at : 'request';
      const si = ORDER.indexOf(stage);
      const focus = inside ? 'transform' : example ? 'validate' : (own(N, cue.focus) || cue.focus === 'request' ? cue.focus : null);
      const W_ = [];
      // edges first, so boxes sit on top of them
      const done = (id) => ORDER.indexOf(id) <= si;
      const e1on = !example && si >= 1, e2on = !example && si >= 3, e3on = !example && si >= 3;
      const edge = (key, d, on, dim) => g(key, 0, 0, `<path d="${d}" pathLength="1" marker-end="url(#${ctx.uid}-arr)"/>`, `class="cl-sedge${on ? ' is-on' : ''}${dim ? ' is-dim' : ''}" data-sig="${on ? 1 : 0}" data-onchange="draw"`);
      W_.push(edge('e-1', 'M100 124 C70 196 24 262 37 318', e1on || example, false));
      W_.push(edge('e-2', 'M190 321 L391 321', si >= 2 && !example, example));
      W_.push(edge('e-3', 'M555 321 L736 321', e3on && si >= 3, example));
      // request card
      const reqFields = example ? [['id', 'None', 'coral'], ['data', '"foo"']] : [['id', 42], ['data', '"foo"']];
      W_.push(g('n-request', REQ.x, REQ.y, `<rect class="cl-halo" x="-7" y="-7" width="${REQ.w + 14}" height="${REQ.h + 14}" rx="15"/><rect class="cl-box" width="${REQ.w}" height="${REQ.h}" rx="10"/><path class="cl-reqhead" d="M0 10 a10 10 0 0 1 10 -10 h${REQ.w - 20} a10 10 0 0 1 10 10 v24 h${-REQ.w} z"/><text class="cl-rtitle cl-big" x="${REQ.w / 2}" y="24" text-anchor="middle">Request</text>${reqFields.map(([k, val, t], i) => field(k, val, 16, 60 + i * 24, t ? `data-tone="${tone(t)}" class="cl-rf is-err"` : '')).join('')}`,
        `class="cl-reqcard${focus === 'request' ? ' is-focus' : ''}" data-mt="n-request" ${sel(ctx, 'request')} aria-label="The incoming request${example ? ' without an id' : ', id 42'}"`));
      // nodes
      for (const id of ['validate', 'transform', 'save']) {
        let cls = id === focus ? 'is-focus' : done(id === 'transform' && stage === 'transformed' ? 'transform' : id) ? 'is-done' : 'is-ahead';
        if (example) cls = id === 'validate' ? 'is-error' : 'is-dim';
        if (inside && id !== 'transform') cls += ' is-dim';
        W_.push(nodeEl(ctx, id, cls));
      }
      // the record token: one object, moving
      if (!example && si >= 1) {
        const at = si >= 3 ? CHIP.at2 : CHIP.at1;
        const fields = recordFields(stage, preview, false); const h = 30 + fields.length * 20 + 8;
        const via = si >= 3 ? `data-via="${N.transform.x + 5},${N.transform.y - 4}"` : '';
        W_.push(g('rec', at[0], at[1] - (h - CHIP.h) / 2, recordInner('Record', fields, h), `class="cl-rec${inside ? ' is-dim' : ''}" data-mt="rec" data-from="${REQ.x},${REQ.y}" ${via} ${sel(ctx, 'record')} aria-label="The record, id 42, status ${stage === 'transformed' || stage === 'save' ? 'transformed' : 'valid'}"`));
        if (si < 3 && !inside) W_.push(g('ghost', CHIP.at2[0], CHIP.at2[1], recordInner('Record', [['id', 42], ['status', '"valid"']], CHIP.h, true), 'class="cl-rec is-ghost" aria-hidden="true"'));
      }
      // sparks and the unfolded card above the focused step
      const fn = focus && own(N, focus) ? N[focus] : null;
      if (fn && !example && !inside) W_.push(g('spark', fn.x + fn.w / 2, fn.y - 6, '<path class="cl-spark" d="M-16 -4 L-24 -18 M0 -6 L0 -24 M16 -4 L24 -18"/>', 'aria-hidden="true"'));
      if (inside) {
        const steps = INNER.transform; const sub = Math.min(num(v.sub, 0), steps.length - 1);
        const pw = 486, ph = 170, px = N.transform.x + N.transform.w / 2 - pw / 2, py = 70;
        const status = sub >= 1 ? '"transformed"' : '"valid"';
        const st = steps.map((s, i) => `<g class="cl-station${i === sub ? ' is-on' : i < sub ? ' is-done' : ''}" data-mt="${s.term}" data-tone="amber" data-part="step${i + 1}" data-pulse="${i === sub ? 'on' : 'off'}"><rect x="${16 + i * 156}" y="44" width="142" height="46" rx="8"/><text x="${16 + i * 156 + 71}" y="72" text-anchor="middle" class="cl-mono">${esc(s.code)}</text></g>`).join('');
        const conePts = `${pw / 2 - 60},${ph} ${pw / 2 + 60},${ph} ${pw / 2 + 50},${N.transform.y - py - 4} ${pw / 2 - 50},${N.transform.y - py - 4}`;
        W_.push(g('card', px, py, `<g class="cl-unfold" data-kind="inside"><polygon class="cl-cone" points="${conePts}"/><rect class="cl-cardbox" width="${pw}" height="${ph}" rx="12"/><text class="cl-rtitle cl-big" x="16" y="28">Inside <tspan class="cl-mono">transform(rec)</tspan> <tspan class="cl-ital">step ${sub + 1} of 3</tspan></text>${st}
          <g data-el-inner="dot" style="${T(16 + sub * 156 + 71, 104)}" class="cl-innerdot"><circle r="7"/></g>
          ${field('data', '"foo"', 16, 136)}${field('status', status, 190, 136, sub === 1 ? 'data-tone="amber" class="cl-rf is-new"' : '')}<text class="cl-cap" x="16" y="160">${esc(steps[sub].caption)}</text></g>`, 'class="cl-card is-inside" data-mt="card"'));
      } else if (fn && cue.card !== false && !example) {
        const compare = cue.kind === 'compare';
        const fields = recordFields(stage, preview, false);
        const cw = compare ? 330 : 250; const ch = compare ? 150 : 46 + fields.length * 22;
        const cx = Math.max(8, Math.min(W - cw - 8, fn.x + fn.w / 2 - cw / 2)); const cy = Math.max(6, fn.y - 52 - ch);
        const nx = fn.x + fn.w / 2 - cx;
        const conePts = `${r1(nx - 60)},${ch} ${r1(nx + 60)},${ch} ${r1(nx + 34)},${fn.y - cy - 6} ${r1(nx - 34)},${fn.y - cy - 6}`;
        let body;
        if (compare) {
          const today = recordFields('save', false, false); const edited = recordFields('save', true, false);
          body = `<text class="cl-rtitle cl-big" x="16" y="28">Record at save</text><text class="cl-colhead" x="16" y="54">today</text><text class="cl-colhead" data-tone="coral" x="176" y="54">with the edit</text><line class="cl-rrule" x1="166" x2="166" y1="42" y2="${ch - 10}"/>`
            + today.map(([k, val], i) => field(k, val, 16, 78 + i * 22)).join('') + edited.map(([k, val, t], i) => field(k, val, 176, 78 + i * 22, t ? `data-tone="${tone(t)}" class="cl-rf is-new" data-mt="f-ts"` : '')).join('');
        } else {
          body = `<text class="cl-rtitle cl-big" x="16" y="28">Record <tspan class="cl-ital">(at ${esc(focus)})</tspan></text><line class="cl-rrule" x1="0" x2="${cw}" y1="38" y2="38"/>`
            + fields.map(([k, val, t], i) => field(k, val, 18, 62 + i * 22, t ? `data-tone="${tone(t)}" class="cl-rf is-new" data-mt="f-ts"` : k === 'status' ? 'data-mt="f-status" data-tone="amber"' : '')).join('');
        }
        W_.push(g('card', cx, cy, `<g class="cl-unfold" data-kind="${compare ? 'compare' : 'state'}-${esc(focus)}"><polygon class="cl-cone" points="${conePts}"/><rect class="cl-cardbox" width="${cw}" height="${ch}" rx="12"/>${body}</g>`, 'class="cl-card" data-mt="card"'));
      }
      if (example) {
        W_.push(g('err', N.validate.x - 4, N.validate.y + 78, `<text class="cl-errtext" x="0" y="0">&#10007; raise ValueError("missing id")</text><text class="cl-cap" x="0" y="24">Nothing after validate runs.</text>`, 'class="cl-err" data-mt="err" data-tone="coral"'));
      }
      // braces: annotations of the steps reached so far
      const bl = inside || example ? [] : (Array.isArray(cue.braces) ? cue.braces : []).filter((b) => own(BRACES, b));
      for (const b of bl) {
        const B = BRACES[b]; const on = b === focus || (b === 'transform' && stage === 'transformed');
        W_.push(g('b-' + b, 0, 0, `<path pathLength="1" d="${brace(B.x1 + 6, B.x2 - 6, 372)}"/><text x="${(B.x1 + B.x2) / 2}" y="410" text-anchor="middle">${esc(B.lines[0])}</text><text x="${(B.x1 + B.x2) / 2}" y="432" text-anchor="middle">${esc(B.lines[1])}</text>`,
          `class="cl-brace${on ? ' is-on' : ''}" data-mt="b-${esc(b)}" data-enter="draw"`));
      }
      // camera: whole picture on wide screens; follow the action on narrow ones
      let camera = cam(W / 2, H / 2, 1);
      if (inside) camera = cam(N.transform.x + 80, 230, ctx.layout === 'narrow' ? 1.5 : 1.12);
      else if (ctx.layout === 'narrow') {
        const fx = fn ? fn.x + fn.w / 2 : example ? 120 : REQ.x + REQ.w / 2; camera = cam(Math.max(260, Math.min(640, fx)), fn ? 230 : example ? 260 : 180, 1.55);
      }
      // the equation strip transforms with the scene
      const on = new Set(Array.isArray(cue.eq) ? cue.eq : []);
      let eq;
      if (inside) {
        const sub = num(v.sub, 0);
        eq = `${eqTerm('t-transform', 'transform', false, 'amber')}(rec) <span class="cl-eqop">=</span> rec with ${eqTerm('t-norm', 'data &#8592; normalize(data)', sub === 0, 'amber')}, ${eqTerm('t-status', 'status &#8592; &#8220;transformed&#8221;', sub === 1, 'amber')}, ${eqTerm('t-ret', 'same object returned', sub === 2, 'amber')}`;
      } else if (example) {
        eq = `${eqTerm('t-handle', 'handle_request', false, 'teal')}(req) <span class="cl-eqop">=</span> ${eqTerm('t-validate', 'validate', true, 'coral')}(req) <span class="cl-eqop">&#8594;</span> <span class="cl-term is-on" data-tone="coral">ValueError</span>`;
      } else {
        eq = `${eqTerm('t-handle', 'handle_request', on.has('t-handle'), 'teal')}(req) <span class="cl-eqop">=</span> ${eqTerm('t-save', 'save', on.has('t-save'), 'teal')}( ${eqTerm('t-transform', 'transform', on.has('t-transform'), 'amber')}( ${eqTerm('t-validate', 'validate', on.has('t-validate'), 'teal')}(req) ) )${preview ? ` <span class="cl-eqop">+</span> ${eqTerm('t-ts', 'ts = now()', true, 'coral')}` : ''}`;
      }
      const summary = inside ? `Inside transform, step ${num(v.sub, 0) + 1} of 3. ${INNER.transform[Math.min(num(v.sub, 0), 2)].caption}`
        : example ? 'Example: a request without an id stops at validate, which raises ValueError.'
          : `The record is at ${stage === 'transformed' ? 'the output of transform' : stage}.${preview ? ' Preview of the proposed edit: the record also carries ts.' : ''}`;
      return `<div class="cl-scenebox${preview ? ' is-preview' : ''}">
        <svg class="cl-scene" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(ctx.obj.props.caption)}. ${esc(summary)}" data-key="scene-svg">
          <defs><marker id="${ctx.uid}-arr" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0 0 L9 5 L0 10" fill="none" stroke="context-stroke" stroke-width="1.6"/></marker></defs>
          <g data-layer="world" style="${camera}">${W_.join('')}</g>
          <g data-layer="hud">${preview ? g('pvtag', W - 200, 14, '<rect width="186" height="28" rx="14"/><text x="93" y="19" text-anchor="middle">Preview, not applied</text>', 'class="cl-pvtag" data-mt="f-ts" data-tone="coral"') : ''}</g>
        </svg>
        <p class="cl-sr" data-key="scene-sr">${esc(summary)}</p>
        <div class="cl-eqstrip" data-key="eq" role="note" aria-label="Equation">${eq}</div></div>`;
    }
  });

  // ================================================================ plate scene
  const PS = 360, CX = 450, CY = 250; // model unit in viewBox units, plate centre
  const sx = (x) => CX + PS * x, sy = (y) => CY - PS * y;
  const ramp = (t) => C.skin.rampAt(t);

  /** Illustrative 1D return mapping at the hot point, driven by the shown analytic stress history. Not a material model run. */
  const MAT = { E: 110000, sy: 450, Hh: 11000 };
  function returnMap(hotFinal, k, total) {
    // Strain-driven: the total strain follows the shown elastic stress history, eps_j = (hotFinal j / total) / E.
    let ep = 0, alpha = 0, sigN = 0, last = null;
    for (let j = 1; j <= k; j++) {
      const eps = (hotFinal * j / total) / MAT.E; const epsN = (hotFinal * (j - 1) / total) / MAT.E;
      const trial = MAT.E * (eps - ep); const sy = MAT.sy + MAT.Hh * alpha; const f = Math.abs(trial) - sy;
      let sig = trial, dg = 0;
      if (f > 0) { dg = f / (MAT.E + MAT.Hh); sig = trial - MAT.E * dg * Math.sign(trial); }
      last = { j, eps, epsN, sigN, trial, sy, f, dg, sig, ep: ep + dg };
      ep += dg; alpha += dg; sigN = sig;
    }
    return last;
  }
  C.returnMap = returnMap;

  function runOf(ctx) {
    const src = ctx.obj.props.source; const s = ctx.state;
    const runs = s.execution.order.map((r) => s.execution.runs[r]).filter((r) => r.target === src);
    const sv = own(s.view, src) || {};
    const run = runs.find((r) => r.id === sv.run) || runs[runs.length - 1] || null;
    if (!run) return { run: null, frame: null, latest: 0, k: 0, live: true };
    const latest = run.frames.length; const live = sv.frame == null;
    const k = live ? latest : Math.min(num(sv.frame, latest), latest);
    return { run, frame: run.frames[k - 1] || null, latest, k, live };
  }

  function plateMode(v, cue) {
    const inside = v.inside !== undefined ? v.inside === 'mp' : cue.unfold === 'hot';
    const sub = Math.min(3, Math.max(0, num(v.inside !== undefined ? v.sub : cue.sub, num(v.sub, 0))));
    return { inside, sub };
  }

  C.define('platescene', {
    title: 'Scene',
    scene: true,
    parts: () => ['hot', 'mesh', 'hole', 'supports', 'loads', 'eq', 'step1', 'step2', 'step3', 'step4'],
    verb(cue, d, part) {
      const show = new Set(cue.show || []); const stepN = /^step([1-4])$/.exec(part || '');
      switch (d.verb) {
        case 'assemble': if (part === 'mesh') { show.add('mesh'); show.add('hole'); } else if (part) show.add(part); return { ...cue, show: [...show] };
        case 'focus':
          if (stepN) return { ...cue, unfold: 'hot', sub: Number(stepN[1]) - 1, eq: 'update' };
          if (part === 'hot') { show.add('hot'); show.add('preview'); return { ...cue, show: [...show], zoom: 'hot' }; }
          return { ...cue, zoom: null, focus: part, unfold: null };
        case 'unfold': case 'explain': return part === 'hot' ? { ...cue, unfold: 'hot', sub: 0, eq: 'update' } : cue;
        case 'transform': { const pr = (d.to && d.to.props) || {}; if (pr.field === 'preview') show.add('preview'); return { ...cue, show: [...show], ...(typeof pr.eq === 'string' ? { eq: pr.eq } : {}), ...(Array.isArray(pr.on) ? { on: pr.on } : {}) }; }
        case 'annotate': if (part === 'hot') show.add('hot'); return { ...cue, show: [...show] };
        default: return cue;
      }
    },
    describe: (o, part) => part === 'hot' ? 'the most stressed point, at the top of the hole' : part === 'hole' ? 'the hole in the plate' : part === 'mesh' ? 'the drawn mesh of the plate' : (o.props.caption || 'plate scene'),
    validate(p) { return typeof p.source === 'string' && typeof p.caption === 'string' ? null : 'platescene needs source and caption'; },
    view: {
      inside: { kind: 'string', nullable: true, pattern: /^mp$/, maxLength: 4 },
      sub: { kind: 'int', min: 0, max: 3 },
      example: { kind: 'int', min: 0, max: 1 }
    },
    watch(ctx) {
      const src = ctx.obj.props.source; const s = ctx.state; const o = own(s.objects, src);
      const runs = s.execution.order.map((r) => s.execution.runs[r]).filter((r) => r.target === src).map((r) => [r.id, r.status, r.frames.length]);
      return [o ? o.rev : null, runs, own(s.view, src) || null];
    },
    acts(ctx) {
      const v = ctx.view || {}; const m = plateMode(v, ctx.cue || {});
      if (m.inside) {
        const s = m.sub;
        return [
          { key: 'sub-back', label: 'Step back', props: { sub: Math.max(0, s - 1) }, disabled: s <= 0 },
          { key: 'sub-next', label: 'Next step', props: { sub: Math.min(3, s + 1) }, disabled: s >= 3 },
          { key: 'step-out', label: 'Step out', props: { inside: null, sub: 0 } }
        ];
      }
      return [
        { key: 'step', label: 'Step into the hot point', icon: '&#9654;', props: { inside: 'mp', sub: 0, example: 0 } },
        { key: 'example', label: v.example === 1 ? 'Hide the example' : 'Show example', icon: '&#8599;', props: { example: v.example === 1 ? 0 : 1, inside: null }, pressed: v.example === 1 }
      ];
    },
    substeps(ctx) { const v = ctx.view || {}; return v.inside === 'mp' ? { count: 4, current: num(v.sub, 0) } : null; },
    render(ctx) {
      const cue = ctx.cue || {}; const v0 = ctx.view || {}; const pm = plateMode(v0, cue); const v = { ...v0, sub: pm.sub, inside: pm.inside ? 'mp' : null };
      const src = own(ctx.state.objects, ctx.obj.props.source);
      const P = src ? src.props.params : { mesh: 40, increments: 30, load: 200 };
      const show = new Set(Array.isArray(cue.show) ? cue.show : ['mesh']);
      const R = runOf(ctx); const run = R.run;
      const inside = v.inside === 'mp'; const example = !inside && v.example === 1;
      if (run || inside || example) { ['mesh', 'supports', 'loads', 'legend', 'hot'].forEach((x) => show.add(x)); }
      // what the field shows: the run's frame, an analytic preview, or nothing
      const cfg = run ? run.config : { mesh: P.mesh, increments: P.increments, load: P.load };
      let frame = R.frame; let source = run ? 'run' : null;
      if (!frame && !run && (show.has('preview') || inside || example)) { frame = C.syntheticPlateFrame(cfg, cfg.increments, cfg.increments); source = 'preview'; }
      const ms = frame ? { nt: frame.nt, nr: frame.nr } : C.plate.meshSize(cfg.mesh);
      const mesh = C.plate.plateMesh(ms.nt, ms.nr);
      const load = num(cfg.load, 200); const ratio = src && src.props.params.shown === 'ratio';
      const W_ = []; const HUD = [];
      if (show.has('mesh')) {
        const polys = mesh.els.map((e, i) => {
          const val = frame ? frame.field[i] : null;
          const fill = typeof val === 'number' ? ramp(val / (3 * load)) : '#fbf8f1';
          return `<polygon points="${e.q.map(([x, y]) => `${r1(sx(x))},${r1(sy(y))}`).join(' ')}" style="fill:${fill}" data-d="${e.i * 70 + (e.k % (ms.nt / 4)) * 9}"/>`;
        }).join('');
        W_.push(g('mesh', 0, 0, polys, `class="cl-mesh${frame ? ' has-field' : ''}" data-enter="assemble" data-mt="mesh" data-tone="teal" aria-hidden="true"`));
        W_.push(g('hole', 0, 0, `<circle cx="${CX}" cy="${CY}" r="${r1(PS * C.plate.PLATE.a)}"/>`, `class="cl-hole" data-mt="hole" data-tone="amber" data-enter="grow" ${sel(ctx, 'hole')} aria-label="The hole"`));
        W_.push(g('outline', 0, 0, `<rect x="${sx(-1)}" y="${sy(0.5)}" width="${PS * 2}" height="${PS}"/>`, 'class="cl-outline" aria-hidden="true"'));
      }
      if (show.has('supports')) {
        const x0 = sx(-1); let hatch = '';
        for (let y = sy(0.5); y < sy(-0.5); y += 18) hatch += `M${x0} ${r1(y + 6)} l-14 14 `;
        W_.push(g('supports', 0, 0, `<line x1="${x0}" x2="${x0}" y1="${sy(0.5) - 6}" y2="${sy(-0.5) + 6}"/><path d="${hatch}"/><text x="${x0 - 12}" y="${sy(-0.5) + 30}" text-anchor="middle">held</text>`,
          'class="cl-supports" data-enter="slide-l" data-mt="supports" data-tone="teal" aria-hidden="true"'));
      }
      const factor = run ? (frame ? num(frame.factor, 0) : 0) : 1;
      if (show.has('loads')) {
        const x0 = sx(1) + 8; const L = 18 + 52 * factor; let arrows = '';
        for (let j = 0; j < 5; j++) { const y = r1(sy(0.4 - j * 0.2)); arrows += `<line x1="${x0}" x2="${r1(x0 + L)}" y1="${y}" y2="${y}"/><path d="M${r1(x0 + L)} ${y - 6} l10 6 l-10 6 z"/>`; }
        W_.push(g('loads', 0, 0, `${arrows}<text x="${r1(x0 + L / 2 + 6)}" y="${sy(0.5) - 10}" text-anchor="middle">pull ${r1(load * factor)} MPa</text>`, `class="cl-loads" data-enter="slide-r" data-mt="loads" data-tone="coral" data-sig="${r1(factor)}" aria-hidden="true"`));
      }
      // the most stressed point
      let hot = null;
      if (frame && (show.has('hot') || inside)) {
        const e = mesh.els[num(frame.at, 0)] || mesh.els[0]; hot = { x: sx(e.c[0]), y: sy(e.c[1]), v: frame.field[num(frame.at, 0)] };
        const label = ratio ? `peak ${r1(hot.v / load)} &#215; remote` : `peak ${Math.round(hot.v)} MPa`;
        // the label sits left of the point when zoomed in, where the material card does not cover it
        const zoomed = inside || cue.zoom === 'hot';
        W_.push(g('hot', hot.x, hot.y, `<circle class="cl-halo" r="20"/><circle class="cl-hotring" r="11"/><circle class="cl-hotdot" r="3.5"/><text x="${zoomed ? -16 : 16}" y="-16" ${zoomed ? 'text-anchor="end" class="cl-hotlab is-zoomed"' : 'class="cl-hotlab"'}>${label}</text>`,
          `class="cl-hot${inside ? ' is-focus' : ''}" data-mt="hot" data-tone="amber" data-enter="grow" ${sel(ctx, 'hot')} aria-label="Most stressed point, ${esc(label.replace('&#215;', 'times'))}"`));
      }
      // camera
      let camera = cam(CX, CY, ctx.layout === 'narrow' ? 1.05 : 1);
      if (hot && (inside || cue.zoom === 'hot')) camera = cam(inside ? hot.x + 120 : hot.x, inside ? hot.y + 40 : hot.y + 30, inside ? 2.2 : 2.0);
      // HUD: status, progress, legend, labels, and the unfolded material point
      if (run) {
        const status = run.status === 'running' ? `computing increment ${Math.min(R.latest + 1, run.total)} of ${run.total}, showing ${R.latest || 'nothing yet'}` : run.status === 'cancelling' ? 'stopping at the next increment' : `${run.status}, ${R.latest} of ${run.total} increments`;
        HUD.push(g('status', 16, 12, `<rect width="${Math.max(280, status.length * 8.4 + 70)}" height="30" rx="6"/><text x="12" y="20"><tspan class="cl-mocktxt">MOCK</tspan>  ${esc(status)}</text>`, 'class="cl-hudstatus" data-mt="increment" data-tone="teal" aria-hidden="true"'));
        HUD.push(g('prog', 16, 48, `<rect class="cl-progbg" width="300" height="5" rx="2.5"/>`, 'class="cl-prog" aria-hidden="true"'));
        HUD.push(`<g data-el="progfill" class="cl-progfill" style="transform:translate(16px,48px) scaleX(${Math.round(R.k / run.total * 1000) / 1000})" aria-hidden="true"><rect width="300" height="5" rx="2.5"/></g>`);
      } else if (source === 'preview') {
        HUD.push(g('status', 16, 12, '<rect width="350" height="30" rx="6"/><text x="12" y="20"><tspan class="cl-mocktxt">PREVIEW</tspan>  analytic formula at full load, no run</text>', 'class="cl-hudstatus" aria-hidden="true"'));
      }
      if (frame && show.has('legend')) {
        let stops = ''; for (let i = 0; i <= 10; i++) stops += `<stop offset="${i * 10}%" stop-color="${ramp(i / 10)}"/>`;
        HUD.push(g('legend', W - 236, H - 46, `<defs><linearGradient id="${ctx.uid}-lg">${stops}</linearGradient></defs><rect width="210" height="10" rx="2" fill="url(#${ctx.uid}-lg)"/><text x="0" y="28">0</text><text x="210" y="28" text-anchor="end">${ratio ? '3 &#215; remote' : `${Math.round(3 * load)} MPa`}</text><text x="105" y="28" text-anchor="middle" class="cl-ital">stress along the pull</text>`, 'class="cl-legend" aria-hidden="true"'));
      }
      HUD.push(g('honest', 16, H - 22, `<text>${run ? 'MOCK run. ' : ''}Analytic Kirsch field, not a finite element result</text>`, 'class="cl-honest" aria-hidden="true"'));
      let summary;
      if (inside && hot) {
        const T_ = run ? run.total : cfg.increments; const k = run ? Math.max(1, R.k) : cfg.increments;
        const hotFinal = hot.v / Math.max(1e-9, (run ? factor : 1)) ; const rm = returnMap(hotFinal, k, T_);
        const sub = Math.min(num(v.sub, 0), 3); const plastic = rm.f > 0;
        // mini sigma-epsilon plot
        const pw = 230, ph = 170, ox = 34, oy = 230;
        const emax = Math.max(rm.eps, MAT.sy / MAT.E) * 1.25; const smax = Math.max(rm.trial, MAT.sy) * 1.2;
        const X = (e) => r1(ox + pw * e / emax), Y = (s) => r1(oy - ph * s / smax);
        const ey = MAT.sy / MAT.E; const eEnd = emax; const sEnd = MAT.sy + (MAT.E * MAT.Hh / (MAT.E + MAT.Hh)) * (eEnd - ey);
        const steps = ['trial stress', 'yield check', 'return', 'updated state'];
        const words = [
          `elastic guess &#963;tr = ${Math.round(rm.trial)} MPa`,
          plastic ? `f = ${Math.round(rm.f)} MPa &gt; 0, it yields` : `f = ${Math.round(rm.f)} MPa &#8804; 0, stays elastic`,
          plastic ? `&#916;&#947; = ${(rm.dg * 1e4).toFixed(2)} &#215; 10&#8315;&#8308; to the surface` : 'no return needed',
          `&#963; = ${Math.round(rm.sig)} MPa, plastic strain ${(rm.ep * 1e4).toFixed(2)} &#215; 10&#8315;&#8308;`
        ];
        const rows = steps.map((s, i) => `<g class="cl-mprow${i === sub ? ' is-on' : i < sub ? ' is-done' : ''}" data-mt="${['t-trial', 't-yield', 't-return', 't-update'][i]}" data-tone="${['coral', 'amber', 'amber', 'teal'][i]}" data-part="step${i + 1}" data-pulse="${i === sub ? 'on' : 'off'}"><text x="286" y="${72 + i * 46}" class="cl-mpstep">${i + 1}  ${s}</text><text x="286" y="${92 + i * 46}" class="cl-mpval">${i <= sub ? words[i] : ''}</text></g>`).join('');
        const plot = `<line class="cl-axis" x1="${ox}" y1="${oy}" x2="${ox + pw}" y2="${oy}"/><line class="cl-axis" x1="${ox}" y1="${oy}" x2="${ox}" y2="${oy - ph - 6}"/>
          <text x="${ox + pw}" y="${oy + 18}" text-anchor="end" class="cl-ital">strain &#949;</text><text x="${ox - 6}" y="${oy - ph - 10}" class="cl-ital">&#963;</text>
          <polyline class="cl-curve" points="${ox},${oy} ${X(ey)},${Y(MAT.sy)} ${X(eEnd)},${Y(sEnd)}"/>
          ${sub >= 1 ? `<line class="cl-yline" x1="${ox}" x2="${ox + pw}" y1="${Y(rm.sy)}" y2="${Y(rm.sy)}"/><text class="cl-ylab" x="${ox + 4}" y="${Y(rm.sy) - 5}">&#963;y = ${Math.round(rm.sy)}</text>` : ''}
          <circle class="cl-pt-n" cx="${X(rm.epsN)}" cy="${Y(rm.sigN)}" r="5"/>
          <line class="cl-predict" x1="${X(rm.epsN)}" y1="${Y(rm.sigN)}" x2="${X(rm.eps)}" y2="${Y(rm.trial)}"/>
          <circle class="cl-pt-tr" cx="${X(rm.eps)}" cy="${Y(rm.trial)}" r="6"/>
          ${sub >= 2 && plastic ? `<line class="cl-return" x1="${X(rm.eps)}" y1="${Y(rm.trial)}" x2="${X(rm.eps)}" y2="${Y(rm.sig) - 8}" marker-end="url(#${ctx.uid}-ret)"/>` : ''}
          ${sub >= 3 ? `<circle class="cl-pt-up" cx="${X(rm.eps)}" cy="${Y(rm.sig)}" r="6.5"/>` : ''}`;
        HUD.push(g('mp', 322, 14, `<g class="cl-unfold" data-kind="mp"><defs><marker id="${ctx.uid}-ret" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0 0 L9 5 L0 10 z" fill="#c98a1a"/></marker></defs><rect class="cl-cardbox" width="566" height="290" rx="12"/>
          <text class="cl-rtitle cl-big" x="18" y="30">Material point update <tspan class="cl-ital">illustrative, increment ${run ? R.k : cfg.increments}</tspan></text>${plot}${rows}
          <text class="cl-cap" x="18" y="276">Illustrative numbers, &#963;y 450 MPa, linear hardening. No material model runs.</text></g>`, 'class="cl-card cl-mpcard" data-mt="card" data-tone="amber"'));
        HUD.push(g('leader', 0, 0, `<line x1="${W / 2 - 92}" y1="${H / 2 - 12}" x2="322" y2="220"/>`, 'class="cl-leader" data-enter="draw" aria-hidden="true"'));
        summary = `Material point update at the hot point, step ${sub + 1} of 4, ${steps[sub]}. ${words[sub].replace(/&[^;]+;/g, ' ')}.`;
      } else if (example && frame) {
        const T_ = run ? run.total : cfg.increments; const hotFinal = (hot ? hot.v : frame.peak) / Math.max(1e-9, run ? factor || 1 : 1);
        const pw = 300, ph = 150, ox = 40, oy = 196;
        const pts = []; let maxS = MAT.sy; let maxE = 0;
        for (let j = 1; j <= T_; j++) { const rm = returnMap(hotFinal, j, T_); pts.push([rm.eps, rm.sig]); maxS = Math.max(maxS, rm.sig); maxE = Math.max(maxE, rm.eps); }
        const X = (e) => r1(ox + pw * e / (maxE * 1.1 || 1)), Y = (s) => r1(oy - ph * s / (maxS * 1.15));
        HUD.push(g('mp', 470, 24, `<g class="cl-unfold" data-kind="example"><rect class="cl-cardbox" width="410" height="236" rx="12"/><text class="cl-rtitle cl-big" x="18" y="30">Example <tspan class="cl-ital">the hot point over all ${T_} increments</tspan></text>
          <line class="cl-axis" x1="${ox}" y1="${oy}" x2="${ox + pw}" y2="${oy}"/><line class="cl-axis" x1="${ox}" y1="${oy}" x2="${ox}" y2="${oy - ph}"/>
          <polyline class="cl-curve cl-traj" pathLength="1" points="${ox},${oy} ${pts.map(([e, s]) => `${X(e)},${Y(s)}`).join(' ')}"/>
          <line class="cl-yline" x1="${ox}" x2="${ox + pw}" y1="${Y(MAT.sy)}" y2="${Y(MAT.sy)}"/><text class="cl-ylab" x="${ox + 4}" y="${Y(MAT.sy) - 5}">first yield</text>
          <text class="cl-cap" x="18" y="226">Straight while elastic, it bends where the yield check starts to fail. Illustrative.</text></g>`, 'class="cl-card cl-mpcard" data-mt="card" data-tone="teal"'));
        summary = 'Example: the stress at the hot point over all increments, straight while elastic and bending after first yield.';
      } else {
        summary = run ? `MOCK run ${run.id.replace(/^run:/, '')}, ${R.live ? 'showing the latest increment' : 'showing increment ' + R.k}.` : show.has('loads') ? 'The plate is held at the left edge and pulled at the right.' : 'A plate with a round hole, drawn as a mesh.';
      }
      // equation strip: the field formula, or the material update while stepping into it
      const on = new Set(Array.isArray(cue.on) ? cue.on : []);
      let eq;
      if (inside || cue.eq === 'update') {
        const sub = inside ? num(v.sub, 0) : -1;
        eq = `${eqTerm('t-trial', '&#963;<sub>tr</sub> = &#963;<sub>n</sub> + E&#8202;&#916;&#949;', sub === 0 || on.has('t-trial'), 'coral')} <span class="cl-eqsep">&#183;</span> ${eqTerm('t-yield', 'f = |&#963;<sub>tr</sub>| &#8722; &#963;<sub>y</sub>', sub === 1 || on.has('t-yield'), 'amber')} <span class="cl-eqsep">&#183;</span> ${eqTerm('t-return', '&#916;&#947; = f / (E + H)', sub === 2 || on.has('t-return'), 'amber')} <span class="cl-eqsep">&#183;</span> ${eqTerm('t-update', '&#963;<sub>n+1</sub> = &#963;<sub>tr</sub> &#8722; E&#8202;&#916;&#947;', sub === 3 || on.has('t-update'), 'teal')}`;
      } else {
        eq = `<span class="cl-ital">&#963;<sub>xx</sub></span>(r,&#952;) <span class="cl-eqop">=</span> ${eqTerm('t-remote', '&#963;<sub>&#8734;</sub>', on.has('t-remote'), 'coral')} [ 1 &#8722; ${eqTerm('t-hole', 'a&#178;/r&#178;', on.has('t-hole'), 'amber')} (&#8531;&#8202;3 cos2&#952; + cos4&#952;) + &#8531;&#8202;3 a&#8308;/r&#8308; cos4&#952; ]  <span class="cl-eqnote">${eqTerm('t-peak', 'peak 3&#963;<sub>&#8734;</sub> at &#952; = 90&#176;', on.has('t-peak'), 'amber')}</span>`;
      }
      // run bar: the run's own configuration and inspection controls
      let bar = '<p class="cl-muted cl-empty">No run yet. Nothing starts until you approve a configuration.</p>';
      if (run) {
        const status = run.status === 'running' ? `computing increment ${Math.min(R.latest + 1, run.total)} of ${run.total}, showing ${R.latest}` : run.status;
        const cfgText = Object.entries(run.config).filter(([k]) => k !== 'model').map(([k, val]) => `${k} ${val}`).join(', ');
        const rid = run.id.replace(/^run:/, '');
        const peak = frame ? (ratio ? `${r1(frame.peak / load)} times the remote stress` : `${Math.round(frame.peak)} MPa`) : null;
        const unknown = ctx.state.connection && ['replaying', 'disconnected'].includes(ctx.state.connection.state) && ['running', 'cancelling'].includes(run.status);
        bar = `${unknown ? '<p class="cl-marknote" data-key="run-unknown">State unknown until the bridge reports. The last increment shown may not be the latest.</p>' : ''}<div class="cl-runhead"><span class="cl-tag cl-tag-mock">MOCK</span> run <strong>${esc(rid)}</strong> ${esc(run.variant)} · ${esc(status)} · ${R.live ? 'showing the latest increment' : `showing increment ${R.k}`}${peak ? ` · peak ${esc(peak)}` : ''}</div>
          <div class="cl-runcfg">This run uses ${esc(cfgText)} <code title="Fingerprint of the run's exact configuration">#${esc(String(run.hash).slice(0, 10))}</code></div>
          <div class="cl-scrub"><label for="${ctx.uid}-frame">Inspect increment</label>
            <input id="${ctx.uid}-frame" type="range" min="1" max="${Math.max(1, R.latest)}" value="${Math.max(1, R.k)}" data-view-frame="${esc(run.id)}" data-view-target="${esc(ctx.obj.props.source)}" data-key="frame" ${R.latest ? '' : 'disabled'}>
            <button data-view-live="${esc(run.id)}" data-view-target="${esc(ctx.obj.props.source)}" data-key="live" ${R.live ? 'aria-pressed="true"' : ''}>${R.live ? 'Following latest' : 'Return to latest'}</button>
            ${['running', 'cancelling'].includes(run.status) ? `<button data-cancel-run="${esc(run.id)}" data-key="cancel" ${run.status === 'cancelling' ? 'disabled' : ''}>${run.status === 'cancelling' ? 'Stopping at next increment' : 'Stop run'}</button>` : ''}</div>`;
      }
      return `<div class="cl-scenebox">
        <svg class="cl-scene" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(ctx.obj.props.caption)}. ${esc(summary)}" data-key="scene-svg">
          <g data-layer="world" style="${camera}">${W_.join('')}</g>
          <g data-layer="hud">${HUD.join('')}</g>
        </svg>
        <p class="cl-sr" data-key="scene-sr">${esc(summary)}</p>
        <div class="cl-eqstrip" data-key="eq" role="note" aria-label="Equation">${eq}</div>
        <div class="cl-runbar" data-key="runbar">${bar}</div></div>`;
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);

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
          return { ws, open, runs, questions, waiting: s.waiting, live: ws.adapter.live === true };
        });
      }
    };
  }

  /**
   * Mount a workspace. options: { store, adapter, title, subtitle, kicker, label, hub, reveal, rearmMs, timeScale,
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
      <div class="cl-now" role="status" aria-live="off" aria-label="What Claude is doing now"></div></section>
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
          <button type="submit" class="cl-primary" title="${esc(skin.words.sent)}">Send <span aria-hidden="true">${skin.glyph.sent}</span></button>
          <button type="button" data-interrupt data-key="interrupt" aria-label="Interrupt Claude. Claude sees this when its current step ends. To stop it now, press Esc in the terminal.">Interrupt Claude</button>
        </div>
        <div class="cl-meta">
          <div class="cl-attach" aria-label="Attached references"></div>
          <details class="cl-outbox"><summary>Exactly what was sent</summary><pre aria-label="Last message sent to the adapter"></pre></details>
          <details class="cl-keyhelp"><summary>Keys</summary><p>With focus in this workspace. <kbd>/</kbd> message, <kbd>j</kbd> <kbd>k</kbd> beat, <kbd>[</kbd> <kbd>]</kbd> read back or forward, <kbd>l</kbd> live, <kbd>p</kbd> play or pause, <kbd>q</kbd> quiet, <kbd>h</kbd> hold, <kbd>Esc</kbd> clear selection.</p>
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
    let shown = null; // { key, cues, last } : the scene state actually on screen
    let lastBeatKey = ''; let userMoved = false; let lastPlaybackKey = '';
    const sceneLog = [];

    const visible = () => !!root.offsetParent || getComputedStyle(root).position === 'fixed';
    const quiet = () => store.peek().prefs.quiet || E.reducedMotion();
    const held = () => store.peek().prefs.hold;
    const attending = () => pointerInStage || stage.contains(document.activeElement) || !!drag;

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
        runs, decision, state: s, spec: sp, armed: isArmed, live: isLive, layout: local.layout, marks: s.marks };
      const gatedBy = (id) => s.decisionOrder.filter((x) => s.decisions[x].target === id).map((x) => [x, s.decisions[x].status, s.decisions[x].configHash, !!s.decisions[x].acknowledged]);
      const sig = JSON.stringify([obj.rev, obj.version, !!obj.old, selection, cue, ctx.view, runs.map((r) => [r.id, r.status, r.frames.length]), decision, isArmed, local.layout,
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
      const job = { level: 2, camera, slot: 'scene', label: d ? d.verb : 'scene', run(animate, tag) {
        shown = t; pendingKey = null;
        const anims = renderPanels(store.peek(), animate, tag, ms);
        sceneLog.push({ at: performance.now(), key: t.key, verb: d ? d.verb : null, animations: anims.length, animate });
        lightBeat(store.peek(), true);
        if (local.revealWanted === t.key) { local.revealWanted = null; setTimeout(revealCue, 30); }
        return anims;
      } };
      if (!shown) { shown = t; pendingKey = null; return; }
      if (delay > 0) setTimeout(() => { if (pendingKey === t.json) queue.push(job); }, delay);
      else queue.push(job);
    }
    let pendingKey = null;
    const isNextBeat = (a, b) => { const [p1, b1] = a.split('.').map(Number); const [p2, b2] = b.split('.').map(Number); return (p1 === p2 && b2 === b1 + 1) || (p2 === p1 + 1 && b2 === 0); };

    const queue = E.createQueue({ held, attending, instant: quiet, changed: () => renderStagePill() });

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
      if (at !== null && wall() - at > 60000) return 'Not seen yet. Claude may not have received it';
      return 'Sent';
    }
    function beatHtml(p, beats, i, cls, s) {
      const b = beats[i]; const cert = b.certainty ? ` c-${b.certainty}` : '';
      let text = esc(b.text);
      if (b.cue_word) { const k = b.text.indexOf(b.cue_word); if (k >= 0) text = esc(b.text.slice(0, k)) + `<span class="cl-cue">${esc(b.cue_word)}</span>` + esc(b.text.slice(k + b.cue_word.length)); }
      const chip = b.certainty === 'checked' ? ` <span class="cl-evchip" title="checked against observed events">checked, ${esc((b.evidence || []).join(', '))}</span>` : b.certainty === 'guess' ? ' <span class="cl-guess" aria-label="a guess">?</span>' : '';
      return `<span class="cl-beat ${cls}${cert}" data-beat="${i}">${text}${chip}${cls === 'is-active' ? '<span class="cl-sweep" aria-hidden="true"></span>' : ''}</span> `;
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
        const note = [anchorIdx >= 0 ? `<span class="cl-branchnote">answer to your question at passage ${anchorIdx + 1}</span>` : '',
          marked ? '<span class="cl-marknote">rests on what you corrected</span>' : '',
          verdict ? `<span class="cl-verdict">revisited, ${esc(verdict.verdict)}${verdict.why ? ', ' + esc(verdict.why) : ''}</span>` : '',
          corr ? `<span class="cl-corrnote">you corrected this, <a href="#" data-goto-correction="${esc(corr.id)}">see the correction</a></span>` : ''].join('');
        const sig = JSON.stringify([cls, beatsHtml, tags, note, p.title]);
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
      const offer = local.offer === p.id ? `<p class="cl-offer" data-key="offer">Ask Claude to break this into smaller steps? <button type="button" data-offer-send="${esc(p.id)}" data-key="offer-send">Ask <span aria-hidden="true">${skin.glyph.sent}</span></button></p>` : '';
      const kinds = [['plain', 'Plainer'], ['expand', 'Expand'], ['math', 'Show the math'], ['code', 'Connect to the code']];
      const has = (k) => p.versions.some((v) => v.kind === k) || (p.alternatives && typeof p.alternatives[k] === 'string');
      const rewords = p.role !== 'you' ? `<div class="cl-rewords" role="group" aria-label="Reword this passage">${kinds.map(([k, l]) => `<button type="button" data-reword="${k}" data-passage-of="${esc(p.id)}" data-key="rw-${k}" title="${esc(has(k) ? skin.words.local : skin.words.sent)}">${l} <span aria-hidden="true">${has(k) ? skin.glyph.local : skin.glyph.sent}</span></button>`).join('')}<button type="button" data-wrong="${esc(p.id)}" data-key="wrong-p" title="${esc(skin.words.sent)}">This is wrong <span aria-hidden="true">${skin.glyph.sent}</span></button></div>` : '';
      const sig = JSON.stringify([p.id, p.shown, p.versions.length, stale, refs, marked, local.correcting, local.offer, !!p.corrected]);
      if (detail.dataset.sig === sig) return; detail.dataset.sig = sig;
      const tpl = document.createElement('div');
      tpl.innerHTML = `<div class="cl-kicker">${p.role === 'you' ? 'Your message' : 'Passage'} ${s.conversation.passages.indexOf(p) + 1}</div>
        ${p.versions.length > 1 ? `<div class="cl-versions" role="group" aria-label="Wordings of this passage">${versions}</div><p class="cl-muted cl-small">The original wording is kept. Rewording never changes what was executed.</p>` : ''}
        ${stale ? `<ul class="cl-stalelist">${stale}</ul>` : ''}
        ${marked ? '<p class="cl-marknote">This rests on something you corrected. Marked from what Claude declared. Something it did not declare can also depend on it.</p>' : ''}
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
      if (run) items.push(`<span class="cl-nowitem is-observed">${isLive ? '' : '<span class="cl-tag cl-tag-mock">MOCK</span>'} run ${esc(run.id.replace(/^run:/, ''))}, increment ${Math.min(run.frames.length + 1, run.total)} of ${run.total}</span>`);
      if (s.waiting) items.push('<span class="cl-nowitem is-wait">Claude is waiting for your permission in the terminal</span>');
      const q = s.questionOrder.map((id) => s.questions[id]).find((x) => x.status === 'open');
      if (q) items.push('<span class="cl-nowitem is-wait">Claude asked you something</span>');
      const marks = Object.keys(s.marks).length;
      if (marks) items.push(`<span class="cl-nowitem is-marks">${plural(marks, 'later step rests', 'later steps rest')} on what you corrected</span>`);
      const extra = options.activity ? options.activity(s) : [];
      for (const a of extra) items.push(`<span class="cl-nowitem is-${esc(a.status)} is-${esc(a.mark)}"><span aria-hidden="true">${a.status === 'done' ? '&#10003;' : a.mark === 'observed' ? skin.glyph.observed : skin.glyph.declared}</span><span class="cl-sr">${esc(a.mark)}, ${esc(a.status)}.</span> ${esc(a.label)}</span>`);
      const html = `<span class="cl-nowhead">Now</span>${items.join('') || '<span class="cl-muted">Nothing reported yet.</span>'}<span class="cl-nowlabel">${isLive ? '' : 'Illustrative session'}</span>`;
      if (nowlane.dataset.sig !== html) { nowlane.dataset.sig = html; nowlane.innerHTML = html; }
    }

    function renderStagePill() {
      const s = store.peek(); const parts = [];
      const waiting = queue.waiting();
      if (held()) parts.push(`<span class="cl-pill">Held. ${waiting ? plural(waiting, 'scene change waits', 'scene changes wait') : 'Nothing in the scene moves'}. <button type="button" data-mode="hold" data-key="pill-hold">Release</button></span>`);
      else if (waiting) parts.push(`<span class="cl-pill">${plural(waiting, 'scene change', 'scene changes')} waiting, <button type="button" data-scene-show data-key="pill-show">show</button></span>`);
      if (local.attention) parts.push(`<span class="cl-pill is-alert">${esc(local.attention.text)}, <button type="button" data-attention data-key="pill-attn">show</button></span>`);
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
      if (attach.dataset.sig !== html) { attach.dataset.sig = html; const tpl = document.createElement('div'); tpl.innerHTML = html; E.morph(attach, tpl); }
      const last = s.outbox[s.outbox.length - 1]; outPre.textContent = last ? JSON.stringify(last, null, 2) : 'Nothing sent yet.';
      const q = s.selection.length ? `<span class="cl-muted cl-small">About the selection</span>
        <button type="button" data-quick="why" data-key="q-why" title="${esc(skin.words.sent)}">Why <span aria-hidden="true">${skin.glyph.sent}</span></button>
        <button type="button" data-quick="show" data-key="q-show" title="${esc(skin.words.sent)}">Show me <span aria-hidden="true">${skin.glyph.sent}</span></button>` : '';
      if (quick.dataset.sig !== q) { quick.dataset.sig = q; const tpl = document.createElement('div'); tpl.innerHTML = q; E.morph(quick, tpl); }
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
          rows.push(`<div class="cl-strip" role="group" aria-label="Decision waiting${esc(where)}">${st.live ? '' : '<span class="cl-tag cl-tag-mock">MOCK</span>'}<span class="cl-striptext"><strong>Decision waiting${esc(where)}.</strong> ${esc(cfg)}.${esc(changed)}</span> <button type="button" data-review="${esc(d.id)}" data-review-ws="${esc(st.ws.label)}" data-key="review-${esc(st.ws.label)}-${esc(d.id)}">Review</button></div>`);
        }
        for (const q of st.questions || []) {
          if (st.ws !== api) { rows.push(`<div class="cl-strip cl-qstrip" role="group" aria-label="Question waiting${esc(where)}"><span class="cl-striptext"><strong>Claude asks${esc(where)}.</strong> ${esc(q.question)}</span> <button type="button" data-review-q="${esc(st.ws.label)}" data-key="qrev-${esc(st.ws.label)}-${esc(q.id)}">Show</button></div>`); continue; }
          const opts = q.options.map((o) => `<label class="cl-qopt"><input type="radio" name="${uid}-${esc(q.id)}" value="${esc(o.key)}" data-qopt="${esc(q.id)}" data-key="qo-${esc(q.id)}-${esc(o.key)}"> <strong>${esc(o.label)}</strong> <span class="cl-muted">${esc(o.consequence)}</span></label>`).join('');
          rows.push(`<div class="cl-strip cl-qstrip is-open" role="group" aria-label="Claude asks">${st.live ? '' : '<span class="cl-tag cl-tag-mock">MOCK</span>'}<div class="cl-qbody"><strong>${esc(q.question)}</strong>${q.why ? ` <span class="cl-muted">Why it matters, ${esc(q.why)}</span>` : ''}<div class="cl-qopts">${opts}</div>${q.free_text ? `<input type="text" class="cl-qtext" data-qtext="${esc(q.id)}" data-key="qt-${esc(q.id)}" placeholder="Something else" aria-label="Something else">` : ''}<p class="cl-muted cl-small">Meanwhile, ${esc(q.meanwhile)}. Answering is not approving anything.</p></div><button type="button" data-answer="${esc(q.id)}" data-key="qa-${esc(q.id)}" title="${esc(skin.words.sent)}">Answer <span aria-hidden="true">${skin.glyph.sent}</span></button></div>`);
        }
        if (st.waiting) rows.push(`<div class="cl-strip cl-waitstrip" role="note">Claude is waiting for your answer in the terminal${where}. ${esc(st.waiting.tool || '')} ${esc(st.waiting.detail || '')}</div>`);
      }
      const ps = s.conversation.passages; const vi = viewIndex(s);
      const unseen = ps.filter((p, i) => i > vi && fromOutside(p.source)).length;
      if (unseen) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-jump-now data-key="jump-now" class="cl-primary">${plural(unseen, 'new ' + replyWord, 'new ' + replyWord.replace('reply', 'replies'))}, show</button></div>`);
      if (local.resume) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-resume data-key="resume">Resume where you interrupted</button></div>`);
      if (local.goBackFrom) rows.push(`<div class="cl-strip cl-newreplies"><button type="button" data-goback-return data-key="goback-return">Back to where you were</button></div>`);
      const html = rows.join('');
      if (notices.dataset.sig !== html) { notices.dataset.sig = html; const tpl = document.createElement('div'); tpl.innerHTML = html; E.morph(notices, tpl); }
    }

    function headerSentence(s) {
      const c = s.connection;
      let text;
      if (c.state === 'disconnected') text = skin.words.disconnected(c.at ? hhmm(c.at) : 'now');
      else if (c.state === 'replaying') text = skin.words.replaying;
      else if (isLive) text = skin.words.liveHeader(c.session, c.at ? hhmm(c.at) : null);
      else text = skin.words.mockHeader;
      const html = `${isLive ? (c.state === 'live' ? '<span class="cl-tag cl-tag-live">LIVE</span>' : '') : `<span class="cl-tag cl-tag-mock">${esc(adapter.kind)}</span>`} ${esc(text)}`;
      if (adapterEl.dataset.sig !== html) { adapterEl.dataset.sig = html; adapterEl.innerHTML = html; }
      root.classList.toggle('is-disconnected', c.state === 'disconnected');
      for (const m of ['quiet', 'hold']) { const b = root.querySelector(`.cl-modes [data-mode="${m}"]`); b.setAttribute('aria-pressed', String(!!s.prefs[m])); }
      document.documentElement.classList.toggle('cl-quiet-page', !!s.prefs.quiet);
      root.classList.toggle('is-quiet', quiet()); root.classList.toggle('is-held', !!s.prefs.hold);
      root.classList.toggle('is-narrow', local.layout === 'narrow');
      const sl = root.querySelector('[data-slower]'); sl.textContent = s.prefs.speed === 1 ? 'Slower' : `Speed ${s.prefs.speed}x`;
    }

    function describeRun(r) { return `${isLive ? 'Run' : 'MOCK run'} ${r.id.replace(/^run:/, '')}`; }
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
          parts.push(`Approved the ${d.approved.variant === 'trial' ? 'smaller trial' : 'full run'}. ${run ? `${describeRun(run)} started, ${run.total} increments.` : ''}`);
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
      if (s.questionOrder.length > seen.questions) parts.push(`Claude asks. ${s.questions[s.questionOrder[s.questionOrder.length - 1]].question}`);
      if (s.waiting && !seen.waiting) parts.push('Claude is waiting for your answer in the terminal.');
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
      if (!visible() || attending()) return;
      const sceneEl = stage.querySelector('.is-focus, .cl-card.is-inside, .cl-mpcard') || stage.querySelector('.cl-scene');
      const line = root.querySelector('.cl-line.is-cued');
      const els = [sceneEl, line].filter(Boolean); if (!els.length) return;
      const all = unionRect(els); const b = band(all);
      revealRect(all.height <= b.bottom - b.top ? all : (sceneEl || line).getBoundingClientRect(), false);
    }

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
      // keep decision choices still under the hand (design R3): remember where they were
      const choice = document.activeElement && root.contains(document.activeElement) ? document.activeElement.closest('.cl-choices') : null;
      const before = choice ? choice.getBoundingClientRect().top : null;
      // decision rows fully in view before this render (design R3 keeps them in view after it)
      const formTop0 = mounted && visible() ? form.getBoundingClientRect().top : null;
      const inView = formTop0 === null ? [] : [...root.querySelectorAll('.cl-decision .cl-choices')].filter((r) => { const b = r.getBoundingClientRect(); return b.height && b.top >= 0 && b.bottom <= formTop0; }).map((r) => r.closest('[data-obj]').dataset.obj);
      errorEl.remove();
      if (!shown) { shown = targetScene(s); local.lit = { key: shown.key, at: performance.now() }; }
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
      mounted = true;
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

    /** Record what a decision or acknowledge button meant at the moment it was pressed (review M17 covers ack too). */
    function notePress(e) {
      const b = e.target.closest && e.target.closest('[data-decide],[data-ack]');
      if (!b || !root.contains(b)) return;
      flushParams(); // a slider change still waiting is committed before an answer is recorded
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      pressed = { el: b, decision: b.dataset.decision || b.dataset.ack, hash: b.dataset.hash, choice: b.dataset.decide || 'ack' };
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

    function send(text, extra, el) {
      const s = store.peek();
      const cmd = { op: 'ask', text, at: wall(), ...extra };
      if (local.anchor && !cmd.anchor) cmd.anchor = local.anchor;
      const id = dispatch(cmd, el);
      if (id !== null) { if (cmd.anchor) local.resume = cmd.anchor; local.anchor = null; adapter.deliver(); }
      void s; return id;
    }

    function onClick(e) {
      const t = e.target.closest('[data-decide],[data-ack],[data-review],[data-review-q],[data-jump-now],[data-read-stale],[data-dismiss-error],[data-accept],[data-dismiss-suggest],[data-view-live],[data-cancel-run],[data-act],[data-pb],[data-follow],[data-passage],[data-version],[data-reword],[data-goto-ref],[data-unselect],[data-setview],[data-mode],[data-live],[data-goback],[data-goback-return],[data-slower],[data-offer-send],[data-interrupt],[data-quick],[data-wrong],[data-correct-send],[data-correct-cancel],[data-answer],[data-resume],[data-show-ahead],[data-show-current],[data-scene-show],[data-attention],[data-chips-open],[data-goto-correction],[data-ref]');
      if (!t || !root.contains(t)) return;
      if (t.tagName === 'A') e.preventDefault();
      if (t.dataset.decide || t.dataset.ack) return answer(t);
      if (t.dataset.review) { const ws = hub ? hub.list().find((w) => w.label === t.dataset.reviewWs) : api; if (ws) ws.revealDecision(t.dataset.review); return; }
      if (t.dataset.reviewQ) { const ws = hub ? hub.list().find((w) => w.label === t.dataset.reviewQ) : api; if (ws) ws.reveal(); return; }
      if (t.hasAttribute('data-jump-now') || t.hasAttribute('data-live')) {
        const n = store.peek().conversation.passages.length;
        if (n) { userMoved = true; dispatch({ op: 'seek', position: n - 1 }, t); dispatch({ op: 'follow' }, t); }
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
        if (t.dataset.pb === 'toggle') { local.beatStarted = nowMs(); return void dispatch({ op: s.playback.playing ? 'pause' : 'play' }, t); }
        return beatStep(t.dataset.pb === 'next' ? 1 : -1, t);
      }
      if (t.dataset.mode) { const m = t.dataset.mode; const v = !store.peek().prefs[m]; dispatch({ op: 'prefs', [m]: v }, t); if (m === 'hold' && !v) { queue.coalesce(); queue.kick(); } return; }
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
      if (t.hasAttribute('data-follow')) { userMoved = true; dispatch({ op: 'follow' }, t); convo.classList.remove('is-tucked'); return; }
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
      if (t.dataset.gotoRef) { dispatch({ op: 'select', ids: [t.dataset.gotoRef] }, t); const card = cards.get(t.dataset.gotoRef.split('#')[0]); if (card) revealRect(card.el.getBoundingClientRect(), false); return; }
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
      else if (k === 'c' || k === 'l') { e.preventDefault(); const n = store.peek().conversation.passages.length; if (k === 'l' && n) dispatch({ op: 'seek', position: n - 1 }); dispatch({ op: 'follow' }); }
      else if (k === 'p') { e.preventDefault(); local.beatStarted = nowMs(); dispatch({ op: store.peek().playback.playing ? 'pause' : 'play' }); }
      else if (k === 'j') { e.preventDefault(); beatStep(1, t); }
      else if (k === 'k') { e.preventDefault(); beatStep(-1, t); }
      else if (k === 'q') { e.preventDefault(); dispatch({ op: 'prefs', quiet: !store.peek().prefs.quiet }); }
      else if (k === 'h') { e.preventDefault(); const v = !store.peek().prefs.hold; dispatch({ op: 'prefs', hold: v }); if (!v) { queue.coalesce(); queue.kick(); } }
    }

    function onSubmit(e) {
      e.preventDefault(); const text = textarea.value.trim(); if (!text) return;
      if (send(text, {}, textarea) !== null) textarea.value = '';
    }

    const detach = () => { if (store.peek().reading.follow) dispatch({ op: 'unfollow' }); };
    function onDown(e) { drag = null; void e; }
    const enterStage = () => { pointerInStage = true; }; const leaveStage = () => { pointerInStage = false; queue.kick(); };
    const onFocusOut = () => setTimeout(() => { if (!stage.contains(document.activeElement)) queue.kick(); }, 0);

    const handlers = [[root, 'click', onClick], [root, 'change', onChange], [root, 'input', onInput], [root, 'keydown', onKey], [form, 'submit', onSubmit],
      [lyrics, 'wheel', detach], [lyrics, 'touchmove', detach], [root, 'pointerdown', onDown], [stage, 'pointerenter', enterStage], [stage, 'pointerleave', leaveStage], [stage, 'focusout', onFocusOut]];
    root.addEventListener('pointerdown', notePress, true); root.addEventListener('keydown', notePress, true);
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
