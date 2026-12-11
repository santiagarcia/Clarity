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
  /** review L2: the whole of an object's data is capped too, not only each string. */
  const MAX_PROPS = 200000;
  function capTotal(v) { if (JSON.stringify(v).length > MAX_PROPS) throw Error(`props are larger than ${MAX_PROPS} characters`); }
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
      corrections: {}, marks: {}, cardTargets: {}, cardPrior: {}, verdicts: {}, archive: {}, prefs: { hold: false, quiet: false, speed: 1 },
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

    /** Same type, model and title is the same thing to the reader (review M1). No title and no model, no identity. */
    /** review K2 (skin review): text that looks the same to the reader compares the same. NFKC, no invisible format
     *  characters (zero width space and the like), one space between words, no trailing punctuation, lower case. */
    function identText(v) {
      if (typeof v !== 'string') return '';
      return v.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim().replace(/[\p{P}\s]+$/u, '').toLowerCase();
    }
    function identOf(obj) {
      const t = identText(obj.props.title);
      const m = identText(obj.props.model);
      return t || m ? canonical([obj.type, m, t]) : null;
    }
    /** review G5: the same type and model, whatever the title. A look-alike title cannot hide the earlier decision. */
    function modelOf(obj) { const m = identText(obj.props.model); return m ? canonical([obj.type, m]) : null; }
    /**
     * review M1, same card: when a decision card is shown or changed to point at another target, the open decision for
     * the new target gets the last decision the card showed as its prior, unless it already has one.
     */
    function linkCardPrior(cardId, target, source) {
      if (!state.cardTargets) state.cardTargets = {};
      if (!state.cardPrior) state.cardPrior = {};
      const before = own(state.cardTargets, cardId); state.cardTargets[cardId] = target;
      if (!before || before === target) return;
      let old = null, cur = null;
      for (let i = state.decisionOrder.length - 1; i >= 0; i--) { const x = state.decisions[state.decisionOrder[i]]; if (!old && x.target === before) old = x; if (!cur && x.target === target) cur = x; }
      // review K2: the card remembers the last decision it showed, so a proposal made AFTER the retarget links it too
      if (old) state.cardPrior[cardId] = old.id;
      if (!old || !cur || cur.prior || !OPEN.includes(cur.status)) return;
      const params = (own(state.objects, target) && spec(state.objects[target].type).params) || {};
      cur.prior = old.id;
      cur.cause.changes = Object.keys({ ...old.config, ...cur.config }).filter((k) => canonical(own(old.config, k) ?? null) !== canonical(own(cur.config, k) ?? null))
        .map((k) => { const p = own(params, k); return { key: k, label: (p && p.label) || k, from: own(old.config, k) ?? null, to: own(cur.config, k) ?? null }; });
      if (!cur.cause.note) cur.cause.note = 'new proposal on this card by ' + (source === 'agent' ? 'the agent' : source);
      cur.needsAck = cur.needsAck || UNTRUSTED.includes(cur.cause.source) || UNTRUSTED.includes(source);
      // review G2: marks are a set of correction ids; the successor gets each one the old decision still carried.
      const skipC = new Set([...(cur.kept || []), ...(cur.uses || [])]);
      for (const c of marksOf(old.id)) if (!skipC.has(c)) addMark(cur.id, c);
    }

    // Run data (review H1) -------------------------------------------------
    /** A frame is a plain object of finite numbers and lists of finite numbers. Nothing else reaches a renderer. */
    // review L5 (skin review): no prototype names, a frame object with no prototype, and a bounded size per frame and per run.
    const FRAME_FIELDS = 32, FRAME_LIST = 4096, RUN_NUMBERS = 4000000;
    const BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
    function cleanFrame(f) {
      if (!isPlain(f)) throw Error('A frame is an object of numbers');
      const keys = Object.keys(f); if (keys.length > FRAME_FIELDS) throw Error('A frame has at most 32 fields');
      const out = Object.create(null); let n = 0;
      for (const k of keys) {
        const v = f[k];
        if (!/^\w{1,30}$/.test(k) || BAD_KEYS.includes(k)) throw Error('Frame field names are short words');
        if (typeof v === 'number' && Number.isFinite(v)) { out[k] = v; n += 1; }
        else if (Array.isArray(v) && v.length <= FRAME_LIST && v.every((x) => typeof x === 'number' && Number.isFinite(x))) { out[k] = v.slice(); n += v.length; }
        else throw Error('Frame field ' + k + ' must be a number or a list of at most 4096 numbers');
      }
      return { frame: out, n };
    }
    /** Measured results are numbers or short text. */
    function cleanMeasured(m) {
      if (!isPlain(m) || Object.keys(m).length > 16) throw Error('measured is an object of at most 16 fields');
      const out = {};
      for (const [k, v] of Object.entries(m)) {
        if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
        else if (typeof v === 'string' && v.length <= 200) out[k] = v;
        else throw Error('measured field ' + k + ' must be a number or short text');
      }
      return out;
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
      // review H2 (v0.3 review): the action is the sender's free text, so it must not hide history. Prior is the latest
      // earlier decision on this target whatever its action or status.
      if (!prev) for (let i = state.decisionOrder.length - 1; i >= 0; i--) { const x = state.decisions[state.decisionOrder[i]]; if (x.target === target) { prev = x; break; } }
      // review M1, ruled by the main session: a near identical object under a new id (same type, model and title)
      // counts as the same thing, so a rebuilt canvas cannot drop the acknowledgement or the "was" marks.
      // review K2: a decision card now pointing at this target brings the last decision it showed on its earlier target,
      // whichever came first, the retarget or this proposal.
      if (!prev && state.cardPrior) for (const [cid, did] of Object.entries(state.cardPrior)) {
        const card = own(state.objects, cid); const d0 = own(state.decisions, did);
        if (card && card.type === 'decision' && card.props.target === target && d0 && d0.target !== target) { prev = d0; break; }
      }
      const ident = identOf(obj);
      if (!prev && ident) for (let i = state.decisionOrder.length - 1; i >= 0; i--) { const x = state.decisions[state.decisionOrder[i]]; if (x.ident === ident) { prev = x; break; } }
      const modelKey = modelOf(obj);
      if (!prev && modelKey) for (let i = state.decisionOrder.length - 1; i >= 0; i--) { const x = state.decisions[state.decisionOrder[i]]; if (x.modelKey === modelKey) { prev = x; break; } }
      const changes = prev ? Object.keys({ ...prev.config, ...config }).filter((k) => canonical(own(prev.config, k) ?? null) !== canonical(own(config, k) ?? null))
        .map((k) => { const p = own(spec(obj.type).params, k); return { key: k, label: (p && p.label) || k, from: own(prev.config, k) ?? null, to: own(config, k) ?? null }; }) : [];
      const id = nextId('decision');
      state.decisions[id] = {
        id, target, action, ident, modelKey, summary: summary || dspec.summary || `Run ${action}?`,
        status: 'pending', choice: null, config, configText: text, configHash: fingerprint(text),
        targetVersion: obj.version, variants, approved: null, supersedes: supersedes || null,
        cause: { source: source || 'script', note: note || null, changes }, prior: prev ? prev.id : null,
        needsAck: !!prev && UNTRUSTED.includes(source), acknowledged: null,
        createdRev: state.rev + 1, history: [{ rev: state.rev + 1, status: 'pending', source: source || 'script', note: note || null }],
        // review M2: rests_on given with a proposal wins; otherwise the successor inherits it.
        rests_on: pendingRestsOn ? pendingRestsOn.slice() : prev ? (prev.rests_on || []).slice() : [],
        // review L1: who wrote the headline travels with it.
        summaryBy: summary !== undefined && summary !== null && prev && summary === prev.summary ? (prev.summaryBy || (prev.history[0] && prev.history[0].source) || null) : (source || 'script')
      };
      const d = state.decisions[id];
      // design gate (a), ruled by the reviewer: his "I checked, it still holds" travels to a successor only on the exact same configuration.
      d.kept = prev && Array.isArray(prev.kept) && prev.configText === text ? prev.kept.slice() : [];
      // A correction id in rests_on is the agent saying it took that correction into account. Only a correction the
      // store holds counts, and every correction is made by the human (correct is human only).
      d.uses = d.rests_on.filter((r) => own(state.corrections, r));
      // review M2: a correction keeps blocking approval after a re-proposal, until a revisit verdict clears it.
      // A new proposal that rests on something already corrected starts marked too.
      for (const m of markOf(d, prev)) addMark(id, m);
      // design gate (b), the narrow skip the reviewer accepted: no acknowledgement only for exactly what he approved and ran.
      d.content = contentOf(obj);
      if (d.needsAck) { const why = ackReason(d, prev); if (why === null) { d.needsAck = false; d.ackSkipped = true; } else d.ackWhy = why; }
      state.decisionOrder.push(id);
      return id;
    }
    /** What the reader sees of the target besides its parameters (model, title and the rest), canonical. */
    function contentOf(obj) { const { params, ...rest } = obj.props || {}; void params; return canonical([obj.type, rest]); }
    /** null when the acknowledgement may be skipped, else the reason it is asked, in his words. All must hold to skip:
     *  the same canonical full text, action and headline as the immediate prior, which he approved (full) and whose run
     *  completed; the same
     *  target content, the same rests_on, no marks; and a live connection. The re-arm is not affected. */
    function ackReason(d, prev) {
      if (!prev) return 'This is a new proposal.';
      if (prev.status === 'cancelled' && prev.configText === d.configText) return 'You cancelled this exact configuration.';
      const changed = d.cause.changes || [];
      const show = (v) => (v === null || v === undefined ? 'nothing' : typeof v === 'string' ? v : canonical(v));
      if (prev.cause && prev.cause.source === 'human' && changed.length) return `This undoes your change of ${changed.map((c) => `${c.label} to ${show(c.from)}`).join(' and ')}.`;
      if (prev.configText !== d.configText) return 'The configuration differs from the one before.';
      // review G3: the same request and the same headline he approved
      if (prev.action !== d.action) return `The request is now ${String(d.action).slice(0, 60)}.`;
      if (prev.summary !== d.summary) return 'The headline changed since you approved it.';
      if (prev.status !== 'consumed' || !prev.approved || prev.approved.variant !== 'full') return 'You did not approve and run the one before.';
      // review G3: and the run it started completed, not stopped or failed
      const ran = state.execution.order.map((rid) => state.execution.runs[rid]).filter((r) => r.decision === prev.id).pop();
      const at = (r) => (r && Number.isFinite(r.endedAt) ? ' at ' + new Date(r.endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
      if (!ran || ['running', 'cancelling'].includes(ran.status)) return 'The run you approved has not finished.';
      if (ran.status === 'cancelled') return `The run you approved was stopped${at(ran)}.`;
      if (ran.status !== 'completed') return `The run you approved failed${at(ran)}.`;
      if (prev.content !== d.content) return 'The model changed since you approved it.';
      if (canonical(prev.rests_on || []) !== canonical(d.rests_on || [])) return 'What it rests on changed.';
      if (marksOf(prev.id).length || marksOf(d.id).length) return 'It rests on something you corrected.';
      if (!state.connection || state.connection.state !== 'live') return 'Not connected live, so every change is confirmed.';
      return null;
    }
    /** Every correction that still marks decision d: carried from its prior, or from anything it rests on, except the
     *  corrections he said still hold for this configuration and the ones the agent says it used. review G2: a list. */
    function markOf(d, prev) {
      const skip = new Set([...(d.kept || []), ...(d.uses || [])]); const found = [];
      if (prev) found.push(...marksOf(prev.id));
      for (const r of d.rests_on || []) {
        if (own(state.corrections, r)) continue;
        const ra = own(state.assumptions, r); const ri = passageIndex(r); const rp = ri >= 0 ? passageAt(ri) : null;
        found.push(...marksOf(r));
        if (ra && ra.corrected) found.push(ra.corrected);
        if (rp && rp.corrected) found.push(rp.corrected);
      }
      return [...new Set(found)].filter((c) => !skip.has(c));
    }
    /** review G2: state.marks[id] is a list of correction ids, never empty; an item with no marks has no entry. */
    function marksOf(id) { const m = own(state.marks, id); return Array.isArray(m) ? m.slice() : []; }
    function addMark(id, corr) { const m = marksOf(id); if (!m.includes(corr)) { m.push(corr); state.marks[id] = m; } }
    function dropMark(id, corr) { const m = marksOf(id).filter((c) => c !== corr); if (m.length) state.marks[id] = m; else delete state.marks[id]; }
    const hasMark = (id, corr) => marksOf(id).includes(corr);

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
      // review L2: say is validated like narrate.
      if (c.text.length > MAX_STRING) throw Error(`text is longer than ${MAX_STRING} characters`);
      if (c.title !== undefined && c.title !== null && (typeof c.title !== 'string' || c.title.length > 160)) throw Error('title must be text of at most 160 characters');
      if (c.pace !== undefined && c.pace !== null && !['brisk', 'normal', 'slow'].includes(c.pace)) throw Error('pace is brisk, normal or slow');
      if (c.alternatives !== undefined && c.alternatives !== null) {
        if (!isPlain(c.alternatives)) throw Error('alternatives map a kind to text');
        for (const [k, v] of Object.entries(c.alternatives)) if (!['plain', 'expand', 'math', 'code'].includes(k) || typeof v !== 'string' || v.length > MAX_STRING) throw Error('alternatives are plain, expand, math or code, each text');
      }
      if (c.cue !== undefined && c.cue !== null) { capStrings(c.cue, 'cue'); capTotal(c.cue); }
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
      // v0.3 skin (design F2): the answer is the first passage whose in_reply_to names the awaited message. An
      // unrelated passage arriving first waits ahead; the shell falls back to it only after a few seconds.
      const awaited = state.playback.answer === 'awaiting' ? state.playback.awaitMsg || null : null;
      const isAnswer = role !== 'you' && !!awaited && inReply === awaited;
      const held = role !== 'you' && (state.playback.answer === 'held' || (!!awaited && !isAnswer));
      if (isAnswer || (caughtUp && !held)) { state.playback.position = state.conversation.passages.length - 1; state.playback.beat = 0; }
      if (isAnswer) { state.playback.answer = 'held'; state.playback.awaitMsg = null; }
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
      for (const m of marked) addMark(m, corr);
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
          if (typeof c.id !== 'string' || !/^[a-z][\w.-]*:[\w./-]+$/.test(c.id)) throw Error('Object id must look like kind:name');
          const props = paramsWithDefaults(c.type, clone(c.props || {}));
          capStrings(props, 'props'); capTotal(props);
          const prev = own(state.objects, c.id);
          // review N5: a target re-shown as another type closes its decisions, which no longer have a configuration.
          if (prev && prev.type !== c.type) closeDecisionsOn(c.id, 'target replaced by ' + source, source);
          if (prev) archiveOf(prev);
          state.objects[c.id] = { id: c.id, type: c.type, props, version: prev ? prev.version + 1 : 1, rev: prev ? prev.rev + 1 : 1 };
          if (!prev) state.order.push(c.id);
          if (prev) { invalidateFor(c.id, 'object replaced by ' + source, source); pruneSelection(c.id); }
          if (c.type === 'decision' && typeof props.target === 'string') linkCardPrior(c.id, props.target, source);
          return;
        }
        case 'patch': {
          const obj = get(c.id);
          if (!isPlain(c.props)) throw Error('patch needs props object');
          if (Object.hasOwn(c.props, 'params')) throw Error('Use set for parameters, so validation and invalidation apply');
          const props = paramsWithDefaults(obj.type, deepMerge(obj.props, c.props));
          capStrings(props, 'props'); capTotal(props);
          // Runtime data (declared by the component) changes rev only; anything else is a content change.
          const runtimeOnly = Object.keys(c.props).every((k) => spec(obj.type).runtime.includes(k));
          if (!runtimeOnly) archiveOf(obj);
          state.objects[c.id] = { ...obj, props, version: obj.version + (runtimeOnly ? 0 : 1), rev: obj.rev + 1 };
          invalidateFor(c.id, 'object data changed by ' + source, source); pruneSelection(c.id);
          if (obj.type === 'decision' && typeof props.target === 'string') linkCardPrior(c.id, props.target, source);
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
          const action = c.action === undefined ? 'run' : c.action;
          // review H2: a short identifier, never free text.
          if (typeof action !== 'string' || !/^[a-z][\w-]{0,30}$/.test(action)) throw Error('action must be a short lower case name such as run');
          if (c.summary !== undefined && (typeof c.summary !== 'string' || c.summary.length > 200)) throw Error('summary must be text of at most 200 characters');
          const now = configHashOf(get(c.target)); if (!now) throw Error(`${get(c.target).type} declares no decision`);
          if (c.rests_on !== undefined) { if (!Array.isArray(c.rests_on)) throw Error('rests_on must be a list'); for (const r of c.rests_on) if (!own(state.assumptions, r) && passageIndex(r) < 0 && !own(state.corrections, r)) throw Error('rests_on names an unknown item ' + r); }
          let last = null;
          for (const id of state.decisionOrder) {
            const d = state.decisions[id];
            if (d.target !== c.target || d.action !== action || !OPEN.includes(d.status)) continue;
            // The same configuration and wording is already waiting: nothing to replace.
            if (d.configText === now.text && (c.summary === undefined || c.summary === d.summary) && (c.rests_on === undefined || canonical(c.rests_on) === canonical(d.rests_on || []))) return { unchanged: true, value: d.id };
            setDecisionStatus(d, 'superseded', 'new proposal by ' + source, source); last = d.id;
          }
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
          if (marksOf(d.id).length) throw Error('This decision rests on something you corrected. It needs review before approval');
          if (d.needsAck && !d.acknowledged) throw Error('The agent changed this proposal. Confirm you have read the change before approving');
          if (['replaying', 'disconnected'].includes(state.connection.state)) throw Error('State unknown until the bridge reports. Nothing can be approved now');
          d.choice = c.choice; d.approved = { variant, hash: d.variants[variant].hash, text: d.variants[variant].text, rev: state.rev + 1 };
          setDecisionStatus(d, 'approved', variant, source); return;
        }
        case 'runStarted': {
          if (typeof c.run !== 'string' || own(state.execution.runs, c.run)) throw Error('Run id is missing or already used');
          // review H1: every run field a renderer uses is a checked value, never markup.
          if (!/^[\w:.-]{1,60}$/.test(c.run)) throw Error('Run id must be a short name');
          if (!Number.isInteger(c.total) || c.total < 1 || c.total > 100000) throw Error('total must be a whole number from 1 to 100000');
          if (c.at !== undefined && c.at !== null && !Number.isFinite(c.at)) throw Error('at must be a number');
          if (c.adapter !== undefined && (typeof c.adapter !== 'string' || c.adapter.length > 40)) throw Error('adapter must be a short name');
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
          if (r.frames.length >= r.total) throw Error('Run already has all its increments');
          const fr = cleanFrame(c.frame);
          if ((r.numbers || 0) + fr.n > RUN_NUMBERS) throw Error('Run has reached its limit of 4000000 numbers');
          r.numbers = (r.numbers || 0) + fr.n; r.frames.push(fr.frame); return;
        }
        case 'runEnded': {
          const r = runOf(c.run);
          if (!['running', 'cancelling'].includes(r.status)) throw Error('Run has already ended');
          if (!['completed', 'cancelled', 'failed'].includes(c.status)) throw Error('A run ends completed, cancelled or failed');
          const measured = c.status === 'completed' && c.measured != null ? cleanMeasured(c.measured) : null;
          r.status = c.status; r.measured = measured; r.endedAt = Number.isFinite(c.at) ? c.at : null;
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
            // design gate (a): "Ask Claude to recheck" is an ask bound to the decision; it changes nothing in the gate
            ...(typeof c.decision === 'string' && own(state.decisions, c.decision) ? { decision: c.decision } : {}),
            // final review G7 (skin side): and to the correction it is about, a correction id the store holds
            ...(kind === 'ask' && typeof c.correction === 'string' && own(state.corrections, c.correction) ? { correction: c.correction } : {}),
            at: typeof c.at === 'number' && Number.isFinite(c.at) ? c.at : null, seen: null };
          state.outbox.push(msg);
          addPassage({ text: c.text.trim(), refs: refs.map((r) => r.ref), msg: msg.id, anchor: msg.anchor || null }, 'human');
          // Asking is an explicit move to now: playback and reading jump to the question, so replies arrive in view.
          const last = state.conversation.passages.length - 1;
          state.playback.position = last; state.playback.answer = 'awaiting'; state.playback.awaitMsg = msg.id;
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
          state.corrections[id] = { id, target, text: c.text.trim().slice(0, 500), marked, rev: state.rev + 1, at: typeof c.at === 'number' && Number.isFinite(c.at) ? c.at : null };
          state.outbox.push({ id: nextId('msg'), text: c.text.trim().slice(0, 500), refs: [], workspace: state.workspace, stateRev: state.rev + 1, kind: 'correct', target, correction: id, at: typeof c.at === 'number' ? c.at : null, seen: null });
          return id;
        }
        case 'revisit': {
          const corr = own(state.corrections, c.correction); if (!corr) throw Error('Unknown correction ' + c.correction);
          // design gate (a), ruled by the reviewer: his own "I checked, it still holds", bound to one open decision and its exact
          // configuration. It clears that correction's mark there and on successors with the same configuration, and
          // nothing else: it neither acknowledges nor approves, and another correction's mark stays.
          if (source === 'human') {
            if (c.items !== undefined) throw Error('Your revisit names one decision');
            if (c.verdict !== 'kept') throw Error('Your revisit says it still holds');
            const d = decisionOf(c.decision);
            if (!OPEN.includes(d.status)) throw Error('This proposal is no longer open');
            if (c.configHash !== d.configHash) throw Error('The proposal changed. Read it again before saying it still holds');
            if (!hasMark(d.id, corr.id)) throw Error(`${d.id} is not marked by ${corr.id}`);
            const why = typeof c.why === 'string' ? c.why.trim().slice(0, 160) : '';
            const descends = (x) => { let p = x.prior ? own(state.decisions, x.prior) : null; for (let n = 0; p && n < 10000; n++) { if (p.id === d.id) return true; p = p.prior ? own(state.decisions, p.prior) : null; } return false; };
            for (const id of state.decisionOrder) {
              const x = state.decisions[id];
              if (!(x === d || (descends(x) && x.configText === d.configText)) || !hasMark(x.id, corr.id)) continue;
              x.kept = [...new Set([...(x.kept || []), corr.id])];
              dropMark(x.id, corr.id); // review G2: only the named correction; any other mark stays
              state.verdicts[x.id] = { verdict: 'kept', why, correction: corr.id, by: 'human', configHash: x.configHash };
              x.history.push({ rev: state.rev + 1, status: x.status, note: 'you checked, it still holds (' + corr.id + ')', source: 'human' });
            }
            return;
          }
          if (!Array.isArray(c.items)) throw Error('revisit needs items');
          for (const it of c.items) {
            if (!isPlain(it) || !['kept', 'changed', 'redo', 'dropped'].includes(it.verdict)) throw Error('verdict is kept, changed, redo or dropped');
            if (!hasMark(it.id, corr.id)) throw Error(`${it.id} is not marked by ${corr.id}`);
            dropMark(it.id, corr.id); state.verdicts[it.id] = { verdict: it.verdict, why: typeof it.why === 'string' ? it.why.slice(0, 160) : '', correction: corr.id, by: source };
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
      notYetLive: 'Waiting for the Claude Code session to report. Nothing it says yet is confirmed.',
      liveHeader: (session, since) => `Connected to Claude Code session ${session || ''}${since ? ', started ' + since : ''}.`,
      disconnected: (since) => `Disconnected since ${since}. Nothing after this time is live.`,
      // review G4: a tab that never had a live link has no moment it was lost
      notConnected: 'Not connected. Nothing here is live.',
      reportedTitle: 'Claude reports this run. Clarity does not observe it, and it may execute commands on your machine after Claude Code asks you.',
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
  /** review G4: who stands behind a run. 'real' when the adapter observes real runs, 'reported' when a live session
   *  reports them (the bridge says runs 'reported'), else 'mock'. A live adapter may still say runs 'mock'. */
  skin.runKind = (adapter) => (!adapter ? 'mock' : adapter.runs === 'real' ? 'real' : adapter.runs === 'reported' || (adapter.live === true && adapter.runs !== 'mock') ? 'reported' : 'mock');
  /** The tag in front of a run or a decision, as HTML: nothing for real runs, REPORTED or MOCK otherwise. */
  const attr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  skin.runTag = (kind, mockTitle) => (kind === 'real' ? '' : kind === 'reported'
    ? `<span class="cl-tag cl-tag-reported" title="${attr(skin.words.reportedTitle)}">REPORTED</span>`
    : `<span class="cl-tag cl-tag-mock"${mockTitle ? ` title="${attr(mockTitle)}"` : ''}>MOCK</span>`);
  /** "MOCK run", "REPORTED run" or "Run". */
  skin.runWord = (kind) => (kind === 'real' ? 'Run' : kind === 'reported' ? 'REPORTED run' : 'MOCK run');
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
  /** For an answer to an anchored message (design F2): the passage and beat the person interrupted, or null. */
  function anchorOf(state, p) {
    if (!p || !p.in_reply_to || p.role === 'you') return null;
    const m = (state.outbox || []).find((x) => x.id === p.in_reply_to); if (!m || !m.anchor) return null;
    const i = state.conversation.passages.findIndex((x) => x.id === m.anchor.passage);
    return i >= 0 ? { i, beat: Number.isInteger(m.anchor.beat) ? m.anchor.beat : 0, passage: m.anchor.passage } : null;
  }
  function fold(state, pos, beat) {
    let cues = {}; let last = null;
    const ps = state.conversation.passages;
    for (let i = 0; i <= pos && i < ps.length; i++) {
      const p = ps[i];
      // An anchored answer is a side branch: it never changes the main line, and when it is the current passage
      // its scene starts from the scene at the anchor, so the picture stays where the person asked.
      const an = anchorOf(state, p);
      if (an && an.i < i) {
        if (i < pos) continue;
        cues = JSON.parse(JSON.stringify(fold(state, an.i, an.beat).cues));
      } else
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
      if (!f) { applyStyles(t); from.appendChild(t); if (t.nodeType === 1 && onLayer) t.querySelectorAll('[data-layer]').forEach((l) => onLayer(null, l)); return; }
      if (f.nodeType !== t.nodeType || f.nodeName !== t.nodeName || (f.nodeType === 1 && f.getAttribute('data-key') !== t.getAttribute('data-key'))) { applyStyles(t); from.replaceChild(t, f); return; }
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
  /**
   * Inline styles travel as data-style and are applied through the CSSOM (element.style), never as a style
   * attribute in markup or through setAttribute, so a page can forbid inline style attributes (style-src-attr
   * with no inline exception). applyStyles() sets them on an element and its descendants.
   */
  function applyStyles(el) {
    if (!el || el.nodeType !== 1) return el;
    const one = (e) => { const v = e.getAttribute('data-style'); if (v !== null && e.dataset.styled !== v) { e.style.cssText = v; e.dataset.styled = v; } };
    one(el); for (const e of el.querySelectorAll('[data-style]')) one(e);
    return el;
  }
  function syncAttrs(f, t) {
    for (const a of [...f.attributes]) if (a.name !== 'style' && a.name !== 'data-styled' && !t.hasAttribute(a.name)) f.removeAttribute(a.name);
    for (const a of [...t.attributes]) if (a.name !== 'style' && a.name !== 'data-styled' && f.getAttribute(a.name) !== a.value) f.setAttribute(a.name, a.value);
    const v = t.getAttribute('data-style');
    if (v === null) { if (f.dataset.styled !== undefined) { f.style.cssText = ''; delete f.dataset.styled; } }
    else if (f.dataset.styled !== v) { f.style.cssText = v; f.dataset.styled = v; }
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
    const camWas = oldLayer.getAttribute('data-style');
    if (camWas !== newLayer.getAttribute('data-style')) {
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
        const moved = cur.getAttribute('data-style') !== nc.getAttribute('data-style');
        const running = moved ? cur.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target === cur) : [];
        const fromT = running.length ? getComputedStyle(cur).transform : cur.style.transform;
        const was = { style: cur.getAttribute('data-style'), sig: cur.getAttribute('data-sig'), kind: (cur.querySelector('.cl-unfold') || {}).dataset?.kind };
        const fields = new Map([...cur.querySelectorAll('[data-f]')].map((f) => [f.getAttribute('data-f'), f.textContent]));
        const wasOn = new Set([...cur.querySelectorAll('[data-pulse="on"]')].map((x) => x.getAttribute('data-part')));
        running.forEach((a) => a.cancel());
        syncAttrs(cur, nc); morph(cur, nc);
        if (was.style !== cur.getAttribute('data-style') && fromT && fromT !== 'none') {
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
        cur = applyStyles(nc);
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
   * job: { level, camera, forced, person, slot, label, run(animate) -> Animation[] }
   */
  function createQueue(opts) {
    const q = []; let running = null; let seq = 0; const log = [];
    // The design's Hold note, ruled by review (skin review): Hold stops what the agent and the narration move. A camera move the
    // person made himself (job.person: his zoom, Whole map, a place click, Follow) still runs while held.
    const blocked = (job) => (opts.held() && !job.person) || (job.camera && !job.forced && opts.attending());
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

  C.engine = { VERB_MS, verbMs, readMs, beatMs, beatsOf, cueDelay, GAP_BEAT, GAP_PASSAGE, PACE, fold, trail, anchorOf, camera, defaultVerb, verbTarget, morph, syncAttrs, applyStyles, reconcile, createQueue, reducedMotion };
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
      // review V4: a running run can be stopped from its card when no scene shows its run bar (a reported run on the live page)
      const barElsewhere = Object.values(ctx.state.objects).some((o) => o && o.id !== obj.id && o.props && o.props.source === obj.id);
      const rk = ctx.runKind || (ctx.live ? 'reported' : 'mock');
      const stop = active && !barElsewhere ? `<div class="cl-runstop" data-key="runstop"><p>${C.skin.runTag(rk)} run <strong>${esc(active.id)}</strong> ${active.status === 'cancelling' ? 'is stopping at the next increment' : 'is running'}.</p>${ctx.approvals === 'elsewhere'
        ? '<p class="cl-muted">Stop it on your computer, or with Interrupt.</p>'
        : `<button data-cancel-run="${esc(active.id)}" data-key="cancel" ${active.status === 'cancelling' ? 'disabled' : ''}>${active.status === 'cancelling' ? 'Stopping at next increment' : 'Stop run'}</button>`}</div>` : '';
      return `<div class="cl-runpreview" data-mt="config" data-tone="teal">${stop}<div class="cl-params" role="group" aria-label="Run configuration">${controls}</div>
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
      const rowOf = (k) => {
        const fv = full ? own(full.config, k) : own(d.config, k); const tv = trial ? own(trial.config, k) : undefined;
        const changed = prev && JSON.stringify(own(prev.config, k)) !== JSON.stringify(own(d.config, k));
        const tdiff = trial && JSON.stringify(tv) !== JSON.stringify(fv);
        return `<tr class="${changed ? 'is-changed' : ''}"><th scope="row">${esc(k)}</th><td>${show(fv)}${changed ? ` <span class="cl-muted">(was ${show(own(prev.config, k))})</span>` : ''}</td>${trial ? `<td class="${tdiff ? 'is-trialdiff' : ''}">${show(tv)}</td>` : ''}</tr>`;
      };
      const rows = keys.map(rowOf).join('');
      // final design review F1: when something changed, the card shows only the changed rows, so the question, the reason
      // and the choices fit on screen together. The full table stays one press away.
      const changedKeys = prev ? keys.filter((k) => JSON.stringify(own(prev.config, k)) !== JSON.stringify(own(d.config, k))) : [];
      const variant = (name, title) => {
        const v = own(d.variants, name); if (!v) return '';
        const est = v.estimates.map((e) => `<li><span>${esc(e.label)}</span> <strong class="${e.value == null ? 'is-unknown' : ''}">${esc(e.value ?? 'unknown')}</strong><br><small class="cl-muted">${esc(e.basis)}</small></li>`).join('');
        return `<div class="cl-variant"><div class="cl-eyebrow">${esc(title)}, estimates</div><ul class="cl-est">${est}</ul></div>`;
      };
      const open = ['pending', 'adjusting'].includes(d.status);
      const needsAck = open && d.needsAck && !d.acknowledged;
      const armed = ctx.armed !== false;
      const still = ctx.still !== false; // review K1: the card moved on screen less than the re-arm time ago
      const tobj = own(ctx.state.objects, d.target); const tspec = tobj ? C.getSpec(tobj.type) : null;
      // review N5: only a target that still declares a decision can drift; anything else is history.
      const drifted = !open && tobj && tspec && tspec.decision && C.util.canonical(tspec.decision.configOf(tobj)) !== d.configText;
      const gone = !open && (!tobj || !tspec || !tspec.decision);
      const cause = open ? causeText(d) : '';
      // review G2: a decision may rest on several corrections; it needs review while any one remains.
      const markList = open && ctx.state.marks && Array.isArray(own(ctx.state.marks, d.id)) ? own(ctx.state.marks, d.id) : [];
      const marked = markList.length > 0;
      const replaying = ctx.state.connection && ['replaying', 'disconnected'].includes(ctx.state.connection.state);
      const banner = {
        pending: needsAck ? `${d.ackWhy ? d.ackWhy + ' ' : ''}Read the new configuration, then confirm you have read the change. Nothing has started.` : `${d.ackSkipped ? 'No confirmation asked, this is exactly the configuration you approved and ran last time, and nothing it rests on changed. ' : ''}Waiting for your answer. Nothing has started.`,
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
        if (open && !still && !why) why = 'in a moment';
        // final design review F3: a wait (the re-arm, or the card just moved) keeps the button focusable with aria-disabled,
        // so keyboard focus stays put; the shell refuses the press. Anything else is a real disabled button.
        const waitOnly = open && (why === 'in a moment' || why === 'available in a moment');
        const off = !open || (gated && why) || !still;
        const attr = !off ? '' : waitOnly ? 'aria-disabled="true"' : 'disabled';
        return `<button class="${cls}" data-decide="${choice}" data-decision="${esc(d.id)}" data-hash="${esc(d.configHash)}" data-key="decide-${choice}" ${attr}>${label}${why ? `<span class="cl-why">, ${why}</span>` : ''}</button>`;
      };
      // design gate (a), ruled by the reviewer: the correction is quoted from the store, never from the agent. "I checked, it still
      // holds" sits here with the quote, above the choices row, never in it, and waits like the acknowledgement.
      const who = ctx.live ? 'Claude' : 'the MOCK agent'; const Who = ctx.live ? 'Claude' : 'The MOCK agent';
      const corrs = markList.map((cid) => own(ctx.state.corrections || {}, cid)).filter(Boolean);
      const when = (x) => (x && typeof x.at === 'number' ? ` at ${new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '');
      const holdOn = armed && still;
      // One block per remaining correction. The first keeps the plain keys so a single correction looks as before.
      const held = open ? corrs.map((corr, i) => { const k = i ? '-' + i : ''; return `<div class="cl-held" data-key="held${k}"><p class="cl-heldquote">You said${esc(when(corr))}, <q>${esc(corr.text)}</q> <a href="#" data-goto-correction="${esc(corr.id)}" data-key="held-link${k}">see the correction</a></p>
          <button type="button" class="cl-stillholds" data-still-holds="${esc(d.id)}" data-correction="${esc(corr.id)}" data-hash="${esc(d.configHash)}" data-key="still-holds${k}" ${holdOn ? '' : 'aria-disabled="true"'}>I checked, it still holds${holdOn ? '' : '<span class="cl-why">, in a moment</span>'}</button>
          <button type="button" data-recheck="${esc(d.id)}" data-correction="${esc(corr.id)}" data-key="recheck${k}">Ask ${esc(who)} to recheck</button></div>`; }).join('') : '';
      const used = open ? (d.uses || []).map((cid) => own(ctx.state.corrections || {}, cid)).filter(Boolean) : [];
      const uses = used.length ? `<p class="cl-usesnote">${esc(Who)} says this uses your correction${used.length > 1 ? 's' : ''}, ${used.map((x) => `<q>${esc(x.text)}</q>`).join(' and ')}</p>` : '';
      // review N6: the acknowledgement waits for the same delay as the run buttons.
      const ack = needsAck ? `<button class="cl-ack" data-ack="${esc(d.id)}" data-hash="${esc(d.configHash)}" data-key="ack" ${armed && still ? '' : 'aria-disabled="true"'}>I have read the change${armed && still ? '' : '<span class="cl-why">, in a moment</span>'}</button>` : '';
      const history = ctx.state.decisionOrder.map((id) => ctx.state.decisions[id]).filter((x) => x.target === d.target)
        .map((x) => { const h = x.history[x.history.length - 1]; return `<li><code>${esc(x.id)}</code> ${esc(x.status)}${h.note ? ` · ${esc(h.note)}` : ''}</li>`; }).join('');
      // review G4: with the live adapter the run is reported by Claude, not observed, and not a MOCK run.
      const rk = ctx.runKind || (ctx.runsReal ? 'real' : 'mock');
      const mock = rk === 'real' ? '' : C.skin.runTag(rk, 'This decision gates a MOCK run, not a real computation') + ' ';
      // review N9: a headline the agent or adapter wrote is attributed, never shown as the page's own words.
      const firstBy = d.summaryBy || (d.history[0] && d.history[0].source); // review L1
      const by = ['agent', 'adapter'].includes(firstBy) ? `${WHO[firstBy]} asks: ` : '';
      // phone design view, variant R: where approvals are elsewhere the decision is shown read only. No Run full, Run smaller
      // trial, Adjust, Cancel, acknowledgement or still holds button is rendered, and the shell refuses such presses anyway.
      if (ctx.approvals === 'elsewhere') {
        const strike = (k) => { const ov = prev ? own(prev.config, k) : undefined; const nv = full ? own(full.config, k) : own(d.config, k);
          return `<tr><th scope="row">${esc(k)}</th><td>${prev && JSON.stringify(ov) !== JSON.stringify(own(d.config, k)) ? `<s aria-label="was ${show(ov)}">${show(ov)}</s> ` : ''}${show(nv)}</td></tr>`; };
        const shownKeys = changedKeys.length ? changedKeys : keys;
        const fv = own(d.variants, 'full');
        const est = fv && fv.estimates.length ? `<p class="cl-roest">Estimate, ${fv.estimates.map((e) => `${esc(e.label)} ${esc(e.value ?? 'unknown')}`).join(', ')}${rk === 'real' ? '' : rk === 'reported' ? ', REPORTED' : ', MOCK'}.</p>` : '';
        const quotes = corrs.map((corr) => `<p class="cl-roquote">You said${esc(when(corr))} <q>${esc(corr.text)}</q>. This proposal rests on something you corrected.</p>`).join('');
        return `<div class="cl-decision cl-readonly is-${esc(d.status)}" role="group" aria-labelledby="${ctx.uid}-q" data-mt="decision" data-tone="amber">
        <div class="cl-robox">${mock ? `<p class="cl-rotag">${mock}</p>` : ''}<h3 id="${ctx.uid}-q">${esc(by)}${esc(d.summary)}</h3>
        <p class="cl-status" data-status="${esc(d.status)}" data-key="status" tabindex="-1">${open ? 'Nothing has started.' : esc(banner)}</p>
        ${open ? `<p class="cl-ronote"><strong>${ctx.approvalsHint === 'widen' ? 'Widen this window to at least 600 px to approve.' : 'Approve on your computer. This phone view shows the decision but cannot approve it.'}</strong></p>` : ''}</div>
        ${open && replaying ? '<p class="cl-marknote">State unknown until the bridge reports. Nothing can start until then.</p>' : ''}
        <table class="cl-config cl-roconfig"><caption>${changedKeys.length ? 'What changed since you last saw it' : 'The exact configuration'}</caption><tbody>${shownKeys.map(strike).join('')}</tbody></table>
        ${open ? quotes : ''}${uses}${est}</div>`;
      }
      const head = `<thead><tr><td></td><th scope="col">Full run <code title="Fingerprint of the canonical configuration">#${esc((full ? full.hash : d.configHash).slice(0, 10))}</code></th>${trial ? `<th scope="col">Smaller trial <code>#${esc(trial.hash.slice(0, 10))}</code></th>` : ''}</tr></thead>`;
      return `<div class="cl-decision is-${esc(d.status)}${needsAck ? ' needs-ack' : ''}" role="group" aria-labelledby="${ctx.uid}-q" data-mt="decision" data-tone="amber">
        <h3 id="${ctx.uid}-q">${mock}${esc(by)}${esc(d.summary)}</h3>
        <p class="cl-status" data-status="${esc(d.status)}" data-key="status" tabindex="-1"><strong>${esc(d.status)}</strong>. ${cause ? `<span class="cl-cause">${esc(cause)}</span> ` : ''}${esc(banner)}</p>
        ${marked ? '<p class="cl-marknote">This proposal rests on something you corrected. Review it before running.</p>' : ''}
        ${held}${uses}
        ${open && replaying ? '<p class="cl-marknote">State unknown until the bridge reports. Nothing can start until then.</p>' : ''}
        ${drifted ? '<p class="cl-drift">The model has changed since this decision, so the table below is history. Use Propose this configuration to propose the current one.</p>' : ''}
        ${gone ? '<p class="cl-drift">The object this decision was about has been replaced or removed. The table below is history.</p>' : ''}
        ${changedKeys.length ? `<table class="cl-config cl-changedrows"><caption>What changed</caption>${head}<tbody>${changedKeys.map(rowOf).join('')}</tbody></table>
        <details class="cl-allconfig"><summary>Exact configurations, all ${keys.length} values</summary><table class="cl-config">${head}<tbody>${rows}</tbody></table></details>`
        : prev && open ? `<p class="cl-samecfg">The configuration is the same as before.</p>
        <details class="cl-allconfig"><summary>Exact configurations, all ${keys.length} values</summary><table class="cl-config">${head}<tbody>${rows}</tbody></table></details>`
        : `<table class="cl-config"><caption>Exact configurations</caption>${head}<tbody>${rows}</tbody></table>`}
        <div class="cl-choices">${ack}${btn('full', 'Run full', 'cl-primary')}${btn('trial', 'Run smaller trial')}${btn('adjust', 'Adjust')}${btn('cancel', 'Cancel')}</div>
        <details class="cl-estimates"><summary>Estimates and their basis</summary><div class="cl-variants">${variant('full', 'Full run')}${variant('trial', 'Smaller trial')}</div></details>
        <details><summary>Decision history</summary><ul class="cl-dhist">${history}</ul></details></div>`;
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);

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
  const g = (key, x, y, inner, attrs = '') => `<g data-el="${esc(key)}" data-style="${T(x, y)}" ${attrs}>${inner}</g>`;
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
    /** Sub places in viewBox units (ENGINE.md section 8): the map draws trail stops and follows a part with these. */
    places(ctx) {
      const id = ctx.obj.id; const out = [{ key: 'request', ref: id + '#request', x: REQ.x, y: REQ.y, w: REQ.w, h: REQ.h, label: 'the request' }];
      for (const k of ['validate', 'transform', 'save']) out.push({ key: k, ref: id + '#' + k, x: N[k].x, y: N[k].y, w: N[k].w, h: N[k].h, label: N[k].label });
      INNER.transform.forEach((st, i) => out.push({ key: 'step' + (i + 1), ref: id + '#step' + (i + 1), x: 175 + i * 196, y: 70, w: 186, h: 120, label: 'inner step ' + (i + 1) }));
      out.push({ key: 'record', ref: id + '#record', x: CHIP.at1[0], y: CHIP.at1[1], w: CHIP.w, h: CHIP.h, label: 'the record' });
      return out;
    },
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
        const pw = 604, ph = 170, px = N.transform.x + N.transform.w / 2 - pw / 2, py = 70;
        const status = sub >= 1 ? '"transformed"' : '"valid"';
        const st = steps.map((s, i) => `<g class="cl-station${i === sub ? ' is-on' : i < sub ? ' is-done' : ''}" data-mt="${s.term}" data-tone="amber" data-part="step${i + 1}" data-pulse="${i === sub ? 'on' : 'off'}"><rect x="${12 + i * 196}" y="44" width="186" height="46" rx="8"/><text x="${12 + i * 196 + 93}" y="72" text-anchor="middle" class="cl-mono">${esc(s.code)}</text></g>`).join('');
        const conePts = `${pw / 2 - 60},${ph} ${pw / 2 + 60},${ph} ${pw / 2 + 50},${N.transform.y - py - 4} ${pw / 2 - 50},${N.transform.y - py - 4}`;
        W_.push(g('card', px, py, `<g class="cl-unfold" data-kind="inside"><polygon class="cl-cone" points="${conePts}"/><rect class="cl-cardbox" width="${pw}" height="${ph}" rx="12"/><text class="cl-rtitle cl-big" x="16" y="28">Inside <tspan class="cl-mono">transform(rec)</tspan> <tspan class="cl-ital">step ${sub + 1} of 3</tspan></text>${st}
          <g data-el-inner="dot" data-style="${T(12 + sub * 196 + 93, 104)}" class="cl-innerdot"><circle r="7"/></g>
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
      if (inside) camera = cam(ctx.layout === 'narrow' ? N.transform.x + 80 : 440, 230, ctx.layout === 'narrow' ? 1.5 : 1.04);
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
          <g data-layer="world" data-style="${camera}">${W_.join('')}</g>
          <g data-layer="hud"></g>
        </svg>
        <div class="cl-badges" data-key="badges">${preview ? '<span class="cl-badge cl-pvtag" data-mt="f-ts" data-tone="coral">Preview, not applied</span>' : ''}</div>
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
    if (!run) return { run: null, frame: null, latest: 0, k: 0, live: true, total: 1 };
    const latest = run.frames.length; const live = sv.frame == null;
    const k = live ? latest : Math.min(num(sv.frame, latest), latest);
    // review H1: the renderer never trusts a run field as text or as a loop bound.
    const total = Math.max(1, Math.min(100000, Math.floor(num(run.total, 1))));
    return { run, frame: run.frames[k - 1] || null, latest, k, live, total };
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
    /** Sub places in viewBox units at the scene's resting camera (ENGINE.md section 8). */
    places(ctx) {
      const id = ctx.obj.id; const a = PS * C.plate.PLATE.a;
      return [
        { key: 'mesh', ref: id + '#mesh', x: sx(-1), y: sy(0.5), w: PS * 2, h: PS, label: 'the plate' },
        { key: 'hole', ref: id + '#hole', x: CX - a, y: CY - a, w: 2 * a, h: 2 * a, label: 'the hole' },
        { key: 'hot', ref: id + '#hot', x: CX - 20, y: CY - a - 30, w: 40, h: 40, label: 'the most stressed point' },
        { key: 'supports', ref: id + '#supports', x: sx(-1) - 20, y: sy(0.5), w: 30, h: PS, label: 'the held edge' },
        { key: 'loads', ref: id + '#loads', x: sx(1), y: sy(0.5), w: 80, h: PS, label: 'the pull' }
      ];
    },
    render(ctx) {
      const runK = ctx.runKind || (ctx.runsReal ? 'real' : 'mock'); // review G4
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
      // A frame that does not match a drawable mesh is not drawn (review H1: no unbounded mesh from adapter data).
      if (frame && !(Number.isInteger(frame.nt) && Number.isInteger(frame.nr) && frame.nt >= 4 && frame.nt <= 128 && frame.nr >= 2 && frame.nr <= 32 && Array.isArray(frame.field) && frame.field.length === frame.nt * frame.nr)) frame = null;
      if (!frame && !run && (show.has('preview') || inside || example)) { frame = C.syntheticPlateFrame(cfg, cfg.increments, cfg.increments); source = 'preview'; }
      const ms = frame ? { nt: frame.nt, nr: frame.nr } : C.plate.meshSize(cfg.mesh);
      const mesh = C.plate.plateMesh(ms.nt, ms.nr);
      const load = num(cfg.load, 200); const ratio = src && src.props.params.shown === 'ratio';
      const W_ = []; const HUD = [];
      if (show.has('mesh')) {
        const polys = mesh.els.map((e, i) => {
          const val = frame ? frame.field[i] : null;
          const fill = typeof val === 'number' ? ramp(val / (3 * load)) : '#fbf8f1';
          return `<polygon points="${e.q.map(([x, y]) => `${r1(sx(x))},${r1(sy(y))}`).join(' ')}" data-style="fill:${fill}" data-d="${e.i * 70 + (e.k % (ms.nt / 4)) * 9}"/>`;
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
      // HUD: status, progress, legend, labels, and the unfolded material point. The honesty labels (MOCK, PREVIEW,
      // not a finite element result) are HTML badges outside the SVG, so they keep their size at any camera (design F4).
      const badges = [];
      if (run) {
        const status = run.status === 'running' ? `computing increment ${Math.min(R.latest + 1, R.total)} of ${R.total}, showing ${R.latest || 'nothing yet'}` : run.status === 'cancelling' ? 'stopping at the next increment' : `${run.status}, ${R.latest} of ${R.total} increments`;
        badges.push(`<span class="cl-badge cl-hudstatus" data-mt="increment" data-tone="teal" aria-hidden="true"><b class="cl-mocktxt">${runK === 'reported' ? 'REPORTED' : 'MOCK'}</b> ${esc(status)}</span>`);
        HUD.push(g('prog', 16, 12, `<rect class="cl-progbg" width="300" height="6" rx="3"/>`, 'class="cl-prog" aria-hidden="true"'));
        HUD.push(`<g data-el="progfill" class="cl-progfill" data-style="transform:translate(16px,12px) scaleX(${Math.round(R.k / R.total * 1000) / 1000})" aria-hidden="true"><rect width="300" height="6" rx="3"/></g>`);
      } else if (source === 'preview') {
        badges.push('<span class="cl-badge cl-hudstatus" aria-hidden="true"><b class="cl-mocktxt">PREVIEW</b> analytic formula at full load, no run</span>');
      }
      if (frame && show.has('legend')) {
        let stops = ''; for (let i = 0; i <= 10; i++) stops += `<stop offset="${i * 10}%" stop-color="${ramp(i / 10)}"/>`;
        HUD.push(g('legend', W - 236, H - 46, `<defs><linearGradient id="${ctx.uid}-lg">${stops}</linearGradient></defs><rect width="210" height="10" rx="2" fill="url(#${ctx.uid}-lg)"/><text x="0" y="28">0</text><text x="210" y="28" text-anchor="end">${ratio ? '3 &#215; remote' : `${Math.round(3 * load)} MPa`}</text><text x="105" y="28" text-anchor="middle" class="cl-ital">stress along the pull</text>`, 'class="cl-legend" aria-hidden="true"'));
      }
      badges.push(`<span class="cl-badge cl-honest" aria-hidden="true">${run && runK !== 'real' ? C.skin.runWord(runK) + '. ' : ''}Analytic Kirsch field, not a finite element result</span>`);
      let summary;
      if (inside && hot) {
        const T_ = run ? R.total : cfg.increments; const k = run ? Math.max(1, R.k) : cfg.increments;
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
          ${sub >= 1 ? `<line class="cl-yline" x1="${ox}" x2="${ox + pw}" y1="${Y(rm.sy)}" y2="${Y(rm.sy)}"/><text class="cl-ylab" x="${ox + 4}" y="${Y(rm.sy) - 5}">${rm.sy > MAT.sy + 0.5 ? `current yield ${Math.round(rm.sy)}` : `&#963;y = ${Math.round(rm.sy)}`}</text>` : ''}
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
        const T_ = run ? R.total : cfg.increments; const hotFinal = (hot ? hot.v : frame.peak) / Math.max(1e-9, run ? factor || 1 : 1);
        const pw = 300, ph = 150, ox = 40, oy = 196;
        const pts = []; let maxS = MAT.sy; let maxE = 0;
        for (let j = 1, dj = Math.max(1, Math.ceil(T_ / 400)); j <= T_; j = j < T_ && j + dj > T_ ? T_ : j + dj) { const rm = returnMap(hotFinal, j, T_); pts.push([rm.eps, rm.sig]); maxS = Math.max(maxS, rm.sig); maxE = Math.max(maxE, rm.eps); }
        const X = (e) => r1(ox + pw * e / (maxE * 1.1 || 1)), Y = (s) => r1(oy - ph * s / (maxS * 1.15));
        HUD.push(g('mp', 470, 24, `<g class="cl-unfold" data-kind="example"><rect class="cl-cardbox" width="410" height="236" rx="12"/><text class="cl-rtitle cl-big" x="18" y="30">Example <tspan class="cl-ital">the hot point over all ${T_} increments</tspan></text>
          <line class="cl-axis" x1="${ox}" y1="${oy}" x2="${ox + pw}" y2="${oy}"/><line class="cl-axis" x1="${ox}" y1="${oy}" x2="${ox}" y2="${oy - ph}"/>
          <polyline class="cl-curve cl-traj" pathLength="1" points="${ox},${oy} ${pts.map(([e, s]) => `${X(e)},${Y(s)}`).join(' ')}"/>
          <line class="cl-yline" x1="${ox}" x2="${ox + pw}" y1="${Y(MAT.sy)}" y2="${Y(MAT.sy)}"/><text class="cl-ylab" x="${ox + 4}" y="${Y(MAT.sy) - 5}">first yield</text>
          <text class="cl-cap" x="18" y="226">Straight while elastic, it bends where the yield check starts to fail. Illustrative.</text></g>`, 'class="cl-card cl-mpcard" data-mt="card" data-tone="teal"'));
        summary = 'Example: the stress at the hot point over all increments, straight while elastic and bending after first yield.';
      } else {
        summary = run ? `${C.skin.runWord(runK)} ${run.id.replace(/^run:/, '')}, ${R.live ? 'showing the latest increment' : 'showing increment ' + R.k}.` : show.has('loads') ? 'The plate is held at the left edge and pulled at the right.' : 'A plate with a round hole, drawn as a mesh.';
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
        const status = run.status === 'running' ? `computing increment ${Math.min(R.latest + 1, R.total)} of ${R.total}, showing ${R.latest}` : run.status;
        const cfgText = Object.entries(run.config).filter(([k]) => k !== 'model').map(([k, val]) => `${k} ${val}`).join(', ');
        const rid = run.id.replace(/^run:/, '');
        const peak = frame ? (ratio ? `${r1(frame.peak / load)} times the remote stress` : `${Math.round(frame.peak)} MPa`) : null;
        const unknown = ctx.state.connection && ['replaying', 'disconnected'].includes(ctx.state.connection.state) && ['running', 'cancelling'].includes(run.status);
        bar = `${unknown ? '<p class="cl-marknote" data-key="run-unknown">State unknown until the bridge reports. The last increment shown may not be the latest.</p>' : ''}<div class="cl-runhead">${C.skin.runTag(runK)} run <strong>${esc(rid)}</strong> ${esc(run.variant)} · ${esc(status)} · ${R.live ? 'showing the latest increment' : `showing increment ${R.k}`}${peak ? ` · peak ${esc(peak)}` : ''}</div>
          <div class="cl-runcfg">This run uses ${esc(cfgText)} <code title="Fingerprint of the run's exact configuration">#${esc(String(run.hash).slice(0, 10))}</code></div>
          <div class="cl-scrub"><label for="${ctx.uid}-frame">Inspect increment</label>
            <input id="${ctx.uid}-frame" type="range" min="1" max="${Math.max(1, R.latest)}" value="${Math.max(1, R.k)}" data-view-frame="${esc(run.id)}" data-view-target="${esc(ctx.obj.props.source)}" data-key="frame" ${R.latest ? '' : 'disabled'}>
            <button data-view-live="${esc(run.id)}" data-view-target="${esc(ctx.obj.props.source)}" data-key="live" ${R.live ? 'aria-pressed="true"' : ''}>${R.live ? 'Following latest' : 'Return to latest'}</button>
            ${['running', 'cancelling'].includes(run.status) ? `<button data-cancel-run="${esc(run.id)}" data-key="cancel" ${run.status === 'cancelling' ? 'disabled' : ''}>${run.status === 'cancelling' ? 'Stopping at next increment' : 'Stop run'}</button>` : ''}</div>`;
      }
      return `<div class="cl-scenebox">
        <svg class="cl-scene" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(ctx.obj.props.caption)}. ${esc(summary)}" data-key="scene-svg">
          <g data-layer="world" data-style="${camera}">${W_.join('')}</g>
          <g data-layer="hud">${HUD.join('')}</g>
        </svg>
        <div class="cl-badges" data-key="badges">${badges.join('')}</div>
        <p class="cl-sr" data-key="scene-sr">${esc(summary)}</p>
        <div class="cl-eqstrip" data-key="eq" role="note" aria-label="Equation">${eq}</div>
        <div class="cl-runbar" data-key="runbar">${bar}</div></div>`;
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity figures v0.3 skin: small drawings that give one idea its own place on the map (design S1 change 2).
 * A figure is an object of type "figure" whose props name a drawing from the fixed library below. The agent picks a
 * drawing and a caption; it never sends markup. Every label is plain text escaped here, and every number is fixed
 * in this file, so a figure can show an idea but cannot claim a result. Labels are 14 units or more, so they stay
 * at 11 px or more on screen whenever the map draws text (clarity-space.js, MIN_CONTENT_HTML).
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  const W = 440, H = 250;

  const sel = (ctx, part) => {
    const ref = `${ctx.obj.id}#${part}`; const on = ctx.selection.includes(ref);
    return `data-ref="${esc(ref)}" data-key="${esc(ref)}" aria-pressed="${on}" tabindex="0" role="button"`;
  };
  const cueOn = (ctx, part) => (ctx.cue && ctx.cue.focus === part ? ' is-cued' : '');
  const arrowHead = (x, y, ang, cls) => { const a = 0.5, l = 11; const p = (t) => `${(x - l * Math.cos(ang + t)).toFixed(1)} ${(y - l * Math.sin(ang + t)).toFixed(1)}`; return `<path class="${cls}" d="M${p(a)} L${x} ${y} L${p(-a)}"/>`; };
  const t = (x, y, s, cls = 'fg-t', anchor = 'start') => `<text class="${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${esc(s)}</text>`;

  /** The drawing library. Each entry: parts it can point at, a label for screen readers, and the SVG body. */
  const DRAW = {
    request: {
      parts: ['req', 'entry'], label: 'A request card with id 42 and data foo, arriving at handle_request',
      svg: (c) => `<g class="fg-part${cueOn(c, 'req')}" ${sel(c, 'req')} aria-label="the request"><rect class="fg-card" x="34" y="46" width="178" height="132" rx="12"/><rect class="fg-head" x="34" y="46" width="178" height="36" rx="12"/><rect class="fg-head" x="34" y="66" width="178" height="16"/>
        ${t(123, 71, 'request', 'fg-t fg-b', 'middle')}${t(54, 116, 'id', 'fg-t fg-m')}${t(110, 116, '42', 'fg-t fg-mono')}${t(54, 152, 'data', 'fg-t fg-m')}${t(110, 152, 'foo', 'fg-t fg-mono')}</g>
        <path class="fg-arrow" d="M222 112 C252 112 262 112 290 112"/>${arrowHead(292, 112, 0, 'fg-arrow')}
        <g class="fg-part${cueOn(c, 'entry')}" ${sel(c, 'entry')} aria-label="handle_request"><rect class="fg-box fg-teal" x="296" y="84" width="122" height="56" rx="10"/>${t(357, 118, 'handle_request', 'fg-t fg-mono fg-s', 'middle')}</g>
        ${t(34, 222, 'one request comes in, nothing else', 'fg-t fg-cap')}`
    },
    inplace: {
      parts: ['record', 'status'], label: 'One record. transform changes its status from valid to transformed in place, so no copy is made',
      svg: (c) => `<g class="fg-part${cueOn(c, 'record')}" ${sel(c, 'record')} aria-label="the record"><rect class="fg-card" x="40" y="60" width="200" height="132" rx="12"/>
        ${t(140, 88, 'record', 'fg-t fg-b', 'middle')}${t(60, 124, 'id', 'fg-t fg-m')}${t(126, 124, '42', 'fg-t fg-mono')}</g>
        <g class="fg-part${cueOn(c, 'status')}" ${sel(c, 'status')} aria-label="the status field">${t(60, 166, 'status', 'fg-t fg-m')}<text class="fg-t fg-mono fg-old" x="126" y="152">valid</text><path class="fg-strike" d="M124 147 L176 147"/>${t(126, 178, 'transformed', 'fg-t fg-mono fg-new')}</g>
        <rect class="fg-box fg-amber" x="300" y="44" width="116" height="48" rx="10"/>${t(358, 74, 'transform', 'fg-t fg-mono fg-s', 'middle')}
        <path class="fg-arrow" d="M240 100 C268 96 280 84 298 74"/>${arrowHead(298, 74, -0.5, 'fg-arrow')}
        <path class="fg-arrow" d="M358 94 C356 150 300 168 246 160"/>${arrowHead(244, 160, Math.PI - 0.1, 'fg-arrow')}
        ${t(300, 208, 'the same record', 'fg-t fg-cap')}${t(300, 230, 'comes back', 'fg-t fg-cap')}`
    },
    saved: {
      parts: ['db', 'caller'], label: 'save writes the record to the database, then hands the same record back to the caller',
      svg: (c) => `<rect class="fg-card" x="28" y="80" width="150" height="92" rx="12"/>${t(103, 112, 'record', 'fg-t fg-b', 'middle')}${t(48, 146, 'id 42', 'fg-t fg-mono')}
        <path class="fg-arrow" d="M184 118 L272 118"/>${arrowHead(274, 118, 0, 'fg-arrow')}${t(228, 106, 'write', 'fg-t fg-s', 'middle')}
        <g class="fg-part${cueOn(c, 'db')}" ${sel(c, 'db')} aria-label="the database"><path class="fg-db" d="M290 78 L290 168 A56 16 0 0 0 402 168 L402 78"/><ellipse class="fg-db" cx="346" cy="78" rx="56" ry="16"/><path class="fg-dbline" d="M290 108 A56 16 0 0 0 402 108 M290 138 A56 16 0 0 0 402 138"/>${t(346, 212, 'database', 'fg-t', 'middle')}</g>
        <g class="fg-part${cueOn(c, 'caller')}" ${sel(c, 'caller')} aria-label="back to the caller"><path class="fg-arrow fg-teal-l" d="M100 178 C100 214 70 222 44 222"/>${arrowHead(42, 222, Math.PI, 'fg-arrow fg-teal-l')}${t(112, 228, 'back to the caller', 'fg-t fg-tealt')}</g>`
    },
    held: {
      parts: ['wall', 'pull'], label: 'A plate with a hole, held by a wall at the left edge and pulled to the right',
      svg: (c) => {
        let hatch = ''; for (let y = 56; y <= 196; y += 14) hatch += `M74 ${y} L58 ${y + 14} `;
        let arrows = ''; for (const y of [82, 126, 170]) arrows += `<path class="fg-arrow fg-coral-l" d="M334 ${y} L392 ${y}"/>${arrowHead(394, y, 0, 'fg-arrow fg-coral-l')}`;
        return `<g class="fg-part${cueOn(c, 'wall')}" ${sel(c, 'wall')} aria-label="the held edge"><path class="fg-wall" d="M74 50 L74 206"/><path class="fg-hatch" d="${hatch}"/>${t(40, 236, 'held', 'fg-t fg-tealt')}</g>
          <rect class="fg-plate" x="78" y="62" width="248" height="128" rx="3"/><circle class="fg-hole" cx="202" cy="126" r="30"/>
          <g class="fg-part${cueOn(c, 'pull')}" ${sel(c, 'pull')} aria-label="the pull">${arrows}${t(366, 230, 'pulled', 'fg-t fg-coralt', 'middle')}</g>`;
      }
    },
    kirsch: {
      parts: ['peak', 'far'], label: 'Stress along the line above the hole, divided by the pull. It is three at the edge of the hole and falls toward one far away. Analytic Kirsch formula',
      svg: (c) => {
        const x0 = 70, x1 = 410, y0 = 200, y1 = 34; const X = (r) => x0 + (r - 1) / 4 * (x1 - x0); const Y = (v) => y0 - v / 3.3 * (y0 - y1);
        let d = ''; for (let i = 0; i <= 80; i++) { const r = 1 + i / 20; const v = 1 + 0.5 / (r * r) + 1.5 / (r ** 4); d += `${i ? 'L' : 'M'}${X(r).toFixed(1)} ${Y(v).toFixed(1)} `; }
        return `<path class="fg-axis" d="M${x0} ${y1 - 6} L${x0} ${y0} L${x1 + 6} ${y0}"/>
          <path class="fg-guide" d="M${x0} ${Y(1).toFixed(1)} L${x1} ${Y(1).toFixed(1)}"/>
          <path class="fg-curve" d="${d}"/>
          <g class="fg-part${cueOn(c, 'peak')}" ${sel(c, 'peak')} aria-label="three times the pull, at the edge of the hole"><circle class="fg-dot fg-coral" cx="${X(1)}" cy="${Y(3).toFixed(1)}" r="7"/>${t(X(1) + 16, Y(3) + 6, 'three times the pull', 'fg-t fg-coralt')}</g>
          <g class="fg-part${cueOn(c, 'far')}" ${sel(c, 'far')} aria-label="the pull, far from the hole">${t(x1, Y(1) - 10, 'the pull', 'fg-t fg-m', 'end')}</g>
          ${t(x0 - 10, Y(3) + 6, '3', 'fg-t fg-m', 'end')}${t(x0 - 10, Y(1) + 6, '1', 'fg-t fg-m', 'end')}
          ${t(x0, 232, 'edge of the hole', 'fg-t fg-s')}${t(x1, 232, 'farther away', 'fg-t fg-s', 'end')}`;
      }
    },
    ret: {
      parts: ['trial', 'surface', 'back'], label: 'One material update. The trial stress lands outside the yield surface and returns to it, giving the updated state',
      svg: (c) => {
        const cx = 160, cy = 132, R = 74; const a = -0.62; const tx = cx + 150 * Math.cos(a), ty = cy + 150 * Math.sin(a), ux = cx + R * Math.cos(a), uy = cy + R * Math.sin(a);
        return `<g class="fg-part${cueOn(c, 'surface')}" ${sel(c, 'surface')} aria-label="the yield surface"><circle class="fg-surface" cx="${cx}" cy="${cy}" r="${R}"/>${t(cx, cy + R + 32, 'yield surface', 'fg-t fg-tealt', 'middle')}</g>
          <circle class="fg-dot fg-ink" cx="${cx - 26}" cy="${cy + 20}" r="5"/>${t(cx - 40, cy + 46, 'start', 'fg-t fg-s', 'middle')}
          <path class="fg-guide" d="M${cx - 26} ${cy + 20} L${(tx - 6).toFixed(1)} ${(ty + 5).toFixed(1)}"/>
          <g class="fg-part${cueOn(c, 'trial')}" ${sel(c, 'trial')} aria-label="the trial stress"><circle class="fg-dot fg-coral" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="7"/>${t(tx + 14, ty + 4, 'trial stress', 'fg-t fg-coralt')}</g>
          <g class="fg-part${cueOn(c, 'back')}" ${sel(c, 'back')} aria-label="the return to the surface"><path class="fg-arrow fg-amber-l" d="M${(tx - 6).toFixed(1)} ${(ty + 5).toFixed(1)} L${(ux + 6).toFixed(1)} ${(uy - 4).toFixed(1)}"/>${arrowHead(ux + 4, uy - 3, Math.atan2(uy - ty, ux - tx), 'fg-arrow fg-amber-l')}
          <circle class="fg-dot fg-teal" cx="${ux.toFixed(1)}" cy="${uy.toFixed(1)}" r="7"/>${t(ux + 40, uy + 40, 'updated state', 'fg-t fg-tealt')}</g>`;
      }
    },
    increments: {
      parts: ['now'], label: 'A run in small load steps. Each step is solved before the next one starts',
      svg: (c) => {
        let bars = ''; const n = 10;
        for (let i = 0; i < n; i++) { const h = 18 + i * 15; bars += `<rect class="fg-bar${i === 6 ? ' fg-barnow' : ''}" x="${60 + i * 34}" y="${200 - h}" width="24" height="${h}" rx="3"/>`; }
        return `<path class="fg-axis" d="M52 34 L52 200 L412 200"/>${bars}
          <g class="fg-part${cueOn(c, 'now')}" ${sel(c, 'now')} aria-label="the step being solved">${t(276, 60, 'one step at a time', 'fg-t fg-amber-t', 'middle')}</g>
          ${t(52, 232, 'load steps of a run', 'fg-t fg-s')}${t(412, 232, 'MOCK numbers', 'fg-t fg-s', 'end')}`;
      }
    }
  };

  C.define('figure', {
    title: 'Drawing',
    parts: (o) => (own(DRAW, o.props.drawing) ? DRAW[o.props.drawing].parts : []),
    describe: (o, part) => `${part ? part + ' in ' : ''}${o.props.place || o.props.title || 'a drawing'}`,
    validate(p) {
      if (typeof p.drawing !== 'string' || !own(DRAW, p.drawing)) return 'figure drawing must be one of ' + Object.keys(DRAW).join(', ');
      if (p.caption !== undefined && (typeof p.caption !== 'string' || p.caption.length > 160)) return 'figure caption is text of at most 160 characters';
      return null;
    },
    render(ctx) {
      const d = DRAW[ctx.obj.props.drawing]; const cap = ctx.obj.props.caption;
      return `<svg class="cl-figure fg-${esc(ctx.obj.props.drawing)}" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(d.label)}">${d.svg(ctx)}</svg>${cap ? `<p class="cl-figcap">${esc(cap)}</p>` : ''}`;
    }
  });
  C.figures = Object.freeze(Object.keys(DRAW));
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity space v0.3 skin: concept C's map as the workspace, concept A's writing at each place.
 * The shell mounts one space per workspace (clarity-shell.js) and owns Follow through it, so the motion queue,
 * Hold, Quiet, reduced motion and the attention rule apply to the camera exactly as to the scene.
 *
 * Every object card is a place on one sheet. Places are put down automatically, in the order the narration first
 * names them, next to the place they relate to, and never move afterwards. A place shows once the narration
 * reaches it (or an open decision or the person puts it there). The camera is the sheet's scroll position plus a
 * scale, so focus and scrollIntoView bring a place into view like any scrolled page. Flights follow the van Wijk
 * and Nuij path from Clarity.engine.camera and run as jobs in the workspace's motion queue.
 * Below 900 px there is no map: the current place is shown as one card with a list of places.
 * Nothing here changes the store, a decision, a gate or a label's meaning.
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  const OPEN = ['pending', 'adjusting'];
  /** Width of a place in world px (1 world px is 1 screen px at scale 1). */
  const WIDTH = { codescene: 860, platescene: 860, code: 540, history: 480, runpreview: 340, decision: 400, flow: 720, figure: 440 };
  /** Reading scale: body text at about 14 px on screen (readability review 3). */
  const READ = { codescene: 0.98, platescene: 0.98, code: 1.08, history: 1.0, runpreview: 1.0, decision: 1.0, figure: 1.0 };
  /** Below this scale the smallest text of a place would render under 11 px, so its content is not drawn (design 1).
   *  Scenes: the smallest SVG text is 13 units and the 900 unit drawing fills about 836 px of an 860 px card, so 13 x 0.93 x 0.91 is 11.0 px. */
  const MIN_CONTENT = { codescene: 0.91, platescene: 0.91 };
  const MIN_CONTENT_HTML = 0.93;
  const HANDLE = 34, GAP = 64, FAR = 0.45, MAX_FLY = 1200, MIN_FLY = 380, MAX_TITLES = 12, CHALK_MS = 400;
  const SVGNS = 'http://www.w3.org/2000/svg';
  /** The state words of concept C's panel. The word shown is derived from the store, never claimed by the agent. */
  const STATES = ['reading', 'planning', 'explaining', 'waiting for you', 'listening'];
  let ink = false;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  function mk(tag, cls, attrs) { const e = document.createElement(tag); if (cls) e.className = cls; if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }

  function mount(env) {
    const { root, store, queue, slots, stage, convo, form, stagepill, nowlane, cards, E, timeScale } = env;
    const main = root.querySelector('.cl-main');
    const who = env.isLive ? 'Claude' : 'the MOCK agent'; const Who = env.isLive ? 'Claude' : 'The MOCK agent';
    // ------------------------------------------------------------------ DOM
    const box = mk('div', 'sk-space');
    const map = mk('div', 'sk-map', { role: 'region', 'aria-label': 'Map of the work. Drag to move it, use the wheel to zoom.' });
    const sheet = mk('div', 'sk-sheet'); const world = mk('div', 'sk-world');
    const hud = mk('div', 'sk-hud');
    // the trail is drawn on the sheet, under the places, as a glow (design S1 change 8)
    const trailSvg = document.createElementNS(SVGNS, 'svg'); trailSvg.setAttribute('class', 'sk-trail'); trailSvg.setAttribute('aria-hidden', 'true');
    const top = mk('div', 'sk-top'); const topPill = mk('div', 'sk-toppill');
    const tools = mk('div', 'sk-tools', { role: 'group', 'aria-label': 'Map view, local' });
    tools.innerHTML = `<button type="button" data-space="in" aria-label="Zoom in" title="Zoom in, the plus key">+</button><button type="button" data-space="out" aria-label="Zoom out" title="Zoom out, the minus key">&#8722;</button><button type="button" data-space="whole" title="The whole map, the 0 key">Whole map</button><button type="button" data-space="tray" data-space-tray aria-expanded="false" hidden></button>`;
    top.append(tools, topPill);
    const stops = mk('div', 'sk-stops', { role: 'group', 'aria-label': 'Trail stops, each replays from there' });
    const handles = mk('nav', 'sk-handles', { 'aria-label': 'Places on the map, in visiting order' });
    const marks = document.createElementNS(SVGNS, 'svg'); marks.setAttribute('class', 'sk-marks'); marks.setAttribute('aria-hidden', 'true');
    const chalk = mk('div', 'sk-chalk', { 'aria-hidden': 'true' });
    const ask = mk('div', 'sk-ask', { hidden: '' });
    const pin = mk('div', 'sk-pin'); const edge = mk('button', 'sk-edge', { type: 'button', 'data-space': 'follow', hidden: '' });
    const tray = mk('div', 'sk-tray', { hidden: '', role: 'group', 'aria-label': 'Shown, not yet on the map' });
    const proxy = mk('div', 'sk-proxy', { 'aria-hidden': 'true' });
    // What Claude is doing now (concept C): one state word, the observed and declared items under it, then the history
    const panel = mk('aside', 'sk-panel', { 'aria-label': `What ${who} is doing now, and the explanation so far` });
    const doing = mk('div', 'sk-doing');
    doing.innerHTML = `<p class="sk-doinghead">What ${esc(who)} is doing now</p><p class="sk-state" aria-live="off"></p><p class="sk-words" aria-hidden="true">${STATES.map((w) => `<span data-w="${w}">${w}</span>`).join('')}</p>`;
    const histBtn = mk('button', 'sk-histbtn', { type: 'button', 'data-space': 'history', 'aria-expanded': 'false' });
    const mini = mk('div', 'sk-mini', { 'aria-hidden': 'true', title: 'The whole map. Click to look there.' });
    mini.innerHTML = '<span class="sk-minicap">Whole map</span><svg></svg><span class="sk-minikey"><i class="sk-k-solid"></i>checked <i class="sk-k-dash"></i>not checked</span>';
    // final design review F4: with the history closed, the route to correct an assumption stays one press away
    const fixLine = mk('button', 'sk-fixline', { type: 'button', 'data-space': 'hist-fix', hidden: '' });
    panel.append(doing, fixLine, mini, histBtn);
    // final review G9: the place titles live in the scrolled sheet, so any scroll (focus, scrollIntoView, the camera)
    // carries them in the same frame as the cards; hudFrame lays them out again in map coordinates
    hud.append(stops, marks, chalk, ask, pin, edge, top, tray, panel, proxy);
    // A's line and C's stop bar under the map, full width; the composer beside the stop bar
    const band = mk('div', 'sk-band');
    const subtitle = mk('div', 'sk-subtitle', { 'aria-hidden': 'true' });
    const bandrow = mk('div', 'sk-bandrow');
    const stopbar = mk('div', 'sk-stopbar', { role: 'slider', tabindex: '0', 'aria-label': 'Explanation stops. Arrow keys move between stops, each number replays from there.', 'aria-valuemin': '1', 'data-key': 'stopbar' });
    band.append(subtitle, bandrow);
    const narrowbar = mk('div', 'sk-narrowbar', { role: 'group', 'aria-label': 'Places, local' }); const nb = mk('div', 'sk-nb'); narrowbar.appendChild(nb);
    const placeholder = mk('span', 'sk-pillslot', { hidden: '' });
    world.append(trailSvg, slots.left, slots.stage, slots.aside);
    sheet.append(world, handles); map.appendChild(sheet); box.append(map, hud);
    main.insertBefore(box, main.firstChild);
    main.appendChild(band);
    const convoHome = convo.nextElementSibling;
    const head = convo.querySelector('.cl-blockhead'); main.insertBefore(narrowbar, box);
    // the playback row: Play, back, forward, the stop bar, Live. Go back and Slower move into the View menu.
    const timeline = convo.querySelector('.cl-timeline'); const timelineHome = timeline ? timeline.previousElementSibling : null;
    if (timeline) { const live = timeline.querySelector('[data-live]'); timeline.insertBefore(stopbar, live); }
    // ------------------------------------------------------------------ the one line masthead and the View menu
    const mast = root.querySelector('.cl-mast'); const headr = mast && mast.querySelector('.cl-headr');
    const adapterEl = root.querySelector('[data-adapter]'); if (adapterEl) adapterEl.setAttribute('tabindex', '0');
    const view = mk('details', 'sk-view');
    view.innerHTML = '<summary data-key="view-menu">View</summary><div class="sk-viewmenu" role="group" aria-label="View, local. Nothing here is sent."></div>';
    const vmenu = view.querySelector('.sk-viewmenu');
    const modes = root.querySelector('.cl-modes'); if (modes) vmenu.appendChild(modes);
    const look = mk('button', '', { type: 'button', 'data-space': 'look', 'data-key': 'look', title: 'Switch between light paper and the dark board' }); look.textContent = 'Dark board';
    const extra = mk('div', 'sk-viewrow');
    for (const sel of ['[data-goback]', '[data-slower]']) { const b = root.querySelector(sel); if (b) extra.appendChild(b); }
    extra.appendChild(look); vmenu.appendChild(extra);
    for (const sel of ['.cl-outbox', '.cl-keyhelp']) { const d = root.querySelector(sel); if (d) vmenu.appendChild(d); }
    if (headr) headr.appendChild(view);

    // ------------------------------------------------------------------ state (local, never sent, never in the store)
    const S = { on: null, follow: true, waiting: 0, cam: { cx: 0, cy: 0, s: 1 }, off: { x: 0, y: 0 }, wrote: { L: -1, T: -1 },
      order: [], boxes: new Map(), reached: new Set(), person: new Set(), stopAt: new Map(), flying: null, drag: null,
      pick: null, cur: null, seenChoices: new Set(), lit: '', litAt: '', chalkAt: null, mark: null, subKey: '', trayOpen: false, listOpen: false, framed: false, target: null,
      hist: null, typing: false, clusters: new Map(), barKey: '', phone: false };
    let ph = null; // the phone view (clarity-phone.js), created the first time the window is phone sized
    let st = store.peek();

    // ------------------------------------------------------------------ mode
    // the same threshold as the shell's layout, read from the size so the first render already knows (design S4)
    const wantMap = () => (root.clientWidth ? root.clientWidth >= 900 : !root.classList.contains('is-narrow'));
    /** phone design view: portrait under 600 px wide, or landscape under 500 px tall on a touch screen. Measured on the
     *  window, not on the root, because the phone view is fixed to the window and its own size cannot feed back. */
    const phoneNow = () => !!C.phone && ((global.innerWidth || 0) > 0) && (global.innerWidth < 600 ||
      (global.innerHeight < 500 && !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches)));
    /** The phone view uses the map internally (the camera, the flights, the chalk) inside its own bands. */
    function mode() {
      const p = phoneNow();
      if (!p && S.phone) setPhone(false);
      setMode(p || wantMap());
      if (p && !S.phone) setPhone(true);
    }
    function setPhone(on) {
      if (on === S.phone) return;
      if (on && !ph) ph = C.phone.mount(phoneApi());
      S.phone = on; root.classList.toggle('sk-phone', on);
      if (on) ph.enter(); else if (ph) { ph.leave(); main.insertBefore(box, narrowbar.nextSibling); band.insertBefore(subtitle, bandrow); bandrow.appendChild(form); }
      S.framed = false; S.subKey = ''; S.barKey = '';
      for (const [, c] of cards) c.sig = null;
    }
    function setMode(on) {
      if (on === S.on) return; S.on = on;
      root.classList.toggle('sk-map-on', on); root.classList.toggle('sk-map-off', !on);
      if (on) {
        if (timeline) bandrow.appendChild(timeline);
        band.insertBefore(subtitle, bandrow); bandrow.appendChild(form); topPill.appendChild(stagepill);
        doing.appendChild(nowlane); panel.appendChild(convo);
        if (stage.firstChild !== placeholder) stage.insertBefore(placeholder, stage.firstChild);
        for (const [, c] of cards) { c.el.removeAttribute('data-sk-hide'); c.el.removeAttribute('data-sk-current'); }
        // final design review F4: the history is closed by default below 1600 px wide and open at 1600 px and above
        if (S.hist === null) S.hist = (global.innerWidth || root.clientWidth) >= 1600;
        showHistory(S.hist);
      } else {
        root.insertBefore(form, main.nextSibling);
        // below 900 px the active line rides on top of the composer, under the place, always in view (design S4)
        form.insertBefore(subtitle, form.firstChild);
        main.insertBefore(convo, convoHome && convoHome.parentNode === main ? convoHome : null);
        if (timeline && timelineHome && timelineHome.parentNode === convo) timelineHome.after(timeline);
        if (placeholder.parentNode) placeholder.remove();
        narrowbar.appendChild(stagepill);
        stage.appendChild(nowlane); root.style.height = ''; S.framed = false; convo.hidden = false;
      }
    }
    /** The history (the passages so far, assumptions and detail) opens over the right of the map on request. */
    function showHistory(on) {
      S.hist = !!on;
      if (S.on) convo.hidden = !S.hist;
      panel.classList.toggle('is-open', S.hist);
      const n = st.conversation.passages.length;
      histBtn.textContent = S.hist ? 'Hide the history' : `History, ${n} ${n === 1 ? 'passage' : 'passages'}`;
      histBtn.setAttribute('aria-expanded', String(S.hist));
      drawFixLine();
    }
    function drawFixLine() {
      const n = Object.values(st.assumptions || {}).filter((a) => a.status !== 'corrected').length;
      const txt = n ? `${n} ${n === 1 ? 'assumption' : 'assumptions'} you can correct` : '';
      fixLine.hidden = !S.on || S.hist || !n; if (fixLine.textContent !== txt) fixLine.textContent = txt;
    }
    /** Open the history at the first assumption he can correct, with focus on its "This is wrong". */
    function openAtAssumption() {
      showHistory(true); env.render();
      const b = convo.querySelector('.cl-assume [data-wrong]');
      if (b) { b.scrollIntoView({ block: 'nearest' }); b.focus({ preventScroll: true }); }
    }
    function fitHeight() {
      if (!S.on || S.phone || !env.visible()) return;
      // the workspace fills the window below its header, and the page itself does not scroll (design R6 on the map)
      const rr = root.getBoundingClientRect(); const t = rr.top + global.scrollY;
      // the space the page keeps below the workspace: bottom margins, paddings and borders of its ancestors
      let below = 0;
      for (let e = root; e && e !== document.documentElement; e = e.parentElement) {
        const cs = getComputedStyle(e); below += parseFloat(cs.marginBottom) || 0;
        if (e !== root) below += (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      }
      const h = Math.max(440, Math.floor(global.innerHeight - t - below - 2));
      if (root.style.height !== h + 'px') root.style.height = h + 'px';
    }

    // ------------------------------------------------------------------ places
    /** A place is named in plain words: its place title, else its title, else its path or description, never the type name (design S1 change 2). */
    const titleOf = (id) => {
      const o = own(st.objects, id); if (!o) return id; const P = o.props;
      if (typeof P.place === 'string' && P.place) return P.place;
      if (typeof P.title === 'string' && P.title) return P.title;
      if (typeof P.path === 'string' && P.path) return P.path;
      try { const d = C.getSpec(o.type).describe; if (d) return String(d(o)).slice(0, 60); } catch (e) { /* no description */ }
      return id;
    };
    const widthOf = (o) => WIDTH[o.type] || (C.getSpec(o.type).scene ? 860 : 480);
    const readOf = (o) => READ[o.type] || 1;
    const minContent = (o) => MIN_CONTENT[o.type] || MIN_CONTENT_HTML;
    function refsOf(o) {
      const out = [];
      for (const v of Object.values(o.props || {})) {
        if (typeof v === 'string' && v !== o.id && own(st.objects, v)) out.push(v);
        else if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.target === 'string' && own(st.objects, v.target)) out.push(v.target);
      }
      return out;
    }
    /** The order the narration names objects in, then open decisions and their targets, then what the person placed. */
    function canonical() {
      const out = []; const add = (id) => { if (id && own(st.objects, id) && !out.includes(id)) out.push(id); };
      for (const p of st.conversation.passages) {
        for (const b of E.beatsOf(p)) if (b.do) { const t = E.verbTarget(b.do); if (t) add(t.id); if (b.do.verb === 'compare' && typeof b.do.right === 'string') add(b.do.right.split('#')[0]); }
        for (const a of p.about || []) add(a.id);
      }
      for (const oid of st.order) { const o = st.objects[oid]; if (o.type === 'decision' && openFor(o)) { add(oid); add(o.props.target); } }
      for (const id of S.person) add(id);
      return out;
    }
    const openFor = (o) => st.decisionOrder.some((d) => st.decisions[d].target === o.props.target && OPEN.includes(st.decisions[d].status));
    /** Places the narration has reached by the current beat, open decisions, and what the person put there. Never shrinks. */
    function updateReached() {
      const pos = st.playback.position; const ps = st.conversation.passages;
      for (let i = 0; i <= pos && i < ps.length; i++) {
        const bs = E.beatsOf(ps[i]); const upto = i < pos ? bs.length - 1 : Math.min(st.playback.beat || 0, bs.length - 1);
        for (let k = 0; k <= upto; k++) { const d = bs[k].do; const t = d ? E.verbTarget(d) : null; if (t && own(st.objects, t.id)) S.reached.add(t.id); }
        for (const a of ps[i].about || []) if (own(st.objects, a.id)) S.reached.add(a.id);
      }
      for (const oid of st.order) { const o = st.objects[oid]; if (o.type === 'decision' && openFor(o)) { S.reached.add(oid); S.reached.add(o.props.target); } }
      for (const id of S.person) S.reached.add(id);
      for (const id of [...S.reached]) if (!own(st.objects, id)) S.reached.delete(id);
    }
    function parentOf(id) {
      const o = st.objects[id]; const placed = (x) => S.boxes.has(x);
      const fwd = refsOf(o).filter(placed); if (fwd.length) return fwd[0];
      const rev = S.order.filter((x) => placed(x) && own(st.objects, x) && refsOf(st.objects[x]).includes(id));
      return rev.find((x) => st.objects[x].type === 'decision') || rev[0] || S.order.filter(placed).slice(-1)[0] || null;
    }
    const hits = (a, b, m) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
    /** Put a new place next to its parent: right, below, left, above, then an outward ring. Existing places never move. */
    function placeBox(id, w, h) {
      const res = { w, h: h + HANDLE + Math.max(60, Math.round(h * 0.2)) };
      const free = (c) => [...S.boxes.values()].every((b) => !hits(c, b, GAP / 2));
      const pid = parentOf(id); const P = pid ? S.boxes.get(pid) : null;
      if (!P) return { x: 0, y: 0, ...res };
      // beside the parent, on the side that keeps the whole map closest to the shape of a screen (concept C's sheet)
      const cands = [[P.x + P.w + GAP, P.y], [P.x, P.y + P.h + GAP], [P.x - GAP - w, P.y], [P.x, P.y - GAP - res.h], [P.x + P.w + GAP, P.y + P.h - res.h], [P.x + P.w - w, P.y + P.h + GAP]]
        .map(([x, y]) => ({ x, y, ...res })).filter(free);
      if (cands.length) {
        const all = [...S.boxes.values()];
        const score = (c) => { const bs = [...all, c]; const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y));
          const W = Math.max(...bs.map((b) => b.x + b.w)) - x0, H = Math.max(...bs.map((b) => b.y + b.h)) - y0; return W * H * (1 + Math.abs(Math.log((W / H) / 1.7))); };
        return cands.reduce((a, c) => (score(c) < score(a) - 1 ? c : a));
      }
      for (let r = 1; r < 40; r++) for (let k = 0; k < 8 * r; k++) {
        const a = (k / (8 * r)) * 2 * Math.PI; const c = { x: Math.round(P.x + Math.cos(a) * r * 260), y: Math.round(P.y + Math.sin(a) * r * 200), ...res };
        if (free(c)) return c;
      }
      return { x: 0, y: [...S.boxes.values()].reduce((m, b) => Math.max(m, b.y + b.h), 0) + GAP, ...res };
    }
    function layoutPlaces() {
      for (const id of canonical()) {
        if (S.boxes.has(id)) continue;
        const c = cards.get(id); if (!c) continue;
        const o = st.objects[id]; const w = widthOf(o);
        c.el.style.setProperty('--w', w + 'px'); c.el.setAttribute('data-sk-place', '');
        const h = c.el.offsetHeight || 300;
        const b = placeBox(id, w, h); b.card = h; S.boxes.set(id, b); S.order.push(id);
      }
      for (const [id, b] of S.boxes) {
        const c = cards.get(id);
        if (!c || !own(st.objects, id)) { S.boxes.delete(id); S.order = S.order.filter((x) => x !== id); continue; }
        c.el.style.setProperty('--w', b.w + 'px'); c.el.style.setProperty('--x', b.x + 'px'); c.el.style.setProperty('--y', (b.y + HANDLE) + 'px');
        const h = c.el.offsetHeight; if (h) { b.card = h; if (h + HANDLE > b.h) b.h = h + HANDLE + 20; }
        c.el.setAttribute('data-sk-place', ''); c.el.toggleAttribute('data-sk-unreached', !S.reached.has(id));
        c.el.toggleAttribute('data-sk-needs', st.objects[id].type === 'decision' && openFor(st.objects[id]));
      }
      for (const [id, c] of cards) if (!S.boxes.has(id)) { c.el.setAttribute('data-sk-place', ''); c.el.setAttribute('data-sk-unreached', ''); }
    }

    // ------------------------------------------------------------------ camera
    const vw = () => map.clientWidth, vh = () => map.clientHeight;
    /** The part of the map content is framed in: below the tools, left of the panel column (C's right column). */
    const safe = () => (S.phone ? ph.safe() : { l: 14, t: top.offsetTop + top.offsetHeight + 12, r: vw() - 22 - (panel.offsetWidth ? panel.offsetWidth + 12 : 0), b: vh() - 14 });
    /** The right column's free height: the panel stops above the composer's attach line and the decision strip. */
    function column() {
      const mr = map.getBoundingClientRect(); let low = 0;
      for (const el of [form.querySelector('.cl-meta'), form.querySelector('.cl-notices'), form.querySelector('.cl-quick')]) {
        const r = el && el.getBoundingClientRect(); if (r && r.height) low = Math.max(low, mr.bottom - r.top);
      }
      root.style.setProperty('--sk-low', Math.round(Math.max(0, low) + 8) + 'px');
      root.style.setProperty('--sk-colw', (panel.offsetWidth || 268) + 'px');
      // final design review F6: the new reply notice stacks above the attach line instead of a fixed offset that it can cover
      const meta = form.querySelector('.cl-meta'); root.style.setProperty('--sk-metah', Math.round(meta ? meta.getBoundingClientRect().height : 36) + 'px');
    }
    function bounds() {
      const bs = [...S.boxes.values()]; if (!bs.length) return { x: -600, y: -400, w: 1200, h: 800 };
      const x = Math.min(...bs.map((b) => b.x)) - 300, y = Math.min(...bs.map((b) => b.y)) - 300;
      return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) + 300 - x, h: Math.max(...bs.map((b) => b.y + b.h)) + 300 - y };
    }
    function apply(c) {
      S.cam = { cx: c.cx, cy: c.cy, s: c.s }; const W = vw(), H = vh(); if (!W || !H) return;
      const b = bounds(); const s = c.s;
      sheet.style.width = Math.ceil(b.w * s + 2 * W) + 'px'; sheet.style.height = Math.ceil(b.h * s + 2 * H) + 'px';
      S.off = { x: W - b.x * s, y: H - b.y * s };
      world.style.transform = `translate(${S.off.x}px,${S.off.y}px) scale(${s})`;
      map.scrollLeft = S.off.x + c.cx * s - W / 2; map.scrollTop = S.off.y + c.cy * s - H / 2;
      S.wrote = { L: map.scrollLeft, T: map.scrollTop };
      hudFrame();
      if (env.moved) env.moved(); // review K1: the shell re-arms any decision card whose buttons changed position
    }
    /** After a move ends: counter scaled honesty labels and the content level of each place. */
    function settle() { world.style.setProperty('--sk-s', String(clamp(S.cam.s, 0.85, 1.6))); hudFrame(); if (S.on) S.seenChoices = choicesInView(); if (S.phone) ph.settled(); }
    function clientToWorld(x, y) { const r = map.getBoundingClientRect(); return { x: (x - r.left + map.scrollLeft - S.off.x) / S.cam.s, y: (y - r.top + map.scrollTop - S.off.y) / S.cam.s }; }
    const toScreen = (x, y) => ({ x: S.off.x + x * S.cam.s - map.scrollLeft, y: S.off.y + y * S.cam.s - map.scrollTop });
    function rectWorld(r) { const a = clientToWorld(r.left, r.top); return { x: a.x, y: a.y, w: r.width / S.cam.s, h: r.height / S.cam.s }; }
    /** A part of a place in world units, from the scene's places(ctx) when it declares them, else from the DOM. */
    function partWorld(id, part) {
      const c = cards.get(id); const o = own(st.objects, id); if (!c || !o || !part || !S.on) return null;
      const sp = C.getSpec(o.type);
      const svg = c.el.querySelector('svg.cl-scene');
      if (sp.places && svg) {
        const pl = (sp.places({ obj: o, state: st, view: own(st.view, id) || null }) || []).find((x) => x.key === part);
        const layer = svg.querySelector('[data-layer="world"]'); const vb = svg.viewBox && svg.viewBox.baseVal;
        if (pl && layer && vb && vb.width) {
          const cm = E.camera.parse(layer.style.transform) || { x: 0, y: 0, s: 1 }; const r = svg.getBoundingClientRect(); const k = r.width / vb.width;
          if (r.width) return rectWorld({ left: r.left + (cm.x + pl.x * cm.s) * k, top: r.top + (cm.y + pl.y * cm.s) * k, width: pl.w * cm.s * k, height: pl.h * cm.s * k });
        }
      }
      const sel = `[data-ref="${CSS.escape(id + '#' + part)}"], [data-part="${CSS.escape(part)}"], [data-mt="n-${CSS.escape(part)}"], [data-mt="line-${CSS.escape(part.replace(/^L/, ''))}"]`;
      const el = c.el.querySelector(sel); const r = el && el.getBoundingClientRect();
      return r && r.width ? rectWorld(r) : null;
    }
    /** The camera that shows a place at reading scale, following a part inside it when the place is bigger than the view. */
    function frameFor(id, focus, scale) {
      if (S.phone && !scale) return fitFrame(id);
      const b = S.boxes.get(id); const o = own(st.objects, id); if (!b || !o) return null;
      const sf = safe(); const pw = b.w, ph = (b.card || 300) + HANDLE;
      // reading scale, or a little less so the whole width fits, never below the level where text stays readable
      let s = scale || Math.max(minContent(o), Math.min(readOf(o), (sf.r - sf.l) / pw));
      // final design review F1: a focus taller than the free area (Review frames the card top through its choices row) gets a
      // little less scale, never below readable, and when it still does not fit its top is kept in view
      if (!scale && focus && focus.h * s > sf.b - sf.t) s = Math.max(minContent(o), (sf.b - sf.t) / (focus.h + 16));
      const sw = (sf.r - sf.l) / s, sh = (sf.b - sf.t) / s;
      const fx = focus ? focus.x + focus.w / 2 : b.x + sw / 2, fy = focus ? focus.y + focus.h / 2 : b.y + sh / 2;
      const x0 = pw <= sw ? b.x + pw / 2 - sw / 2 : clamp(fx - sw / 2, b.x, b.x + pw - sw);
      const y0 = ph <= sh ? b.y + ph / 2 - sh / 2 : focus && focus.h + 16 / s > sh ? clamp(focus.y - 8 / s, b.y, b.y + ph - sh) : clamp(fy - sh / 2, b.y, b.y + ph - sh);
      return { cx: x0 + (vw() / 2 - sf.l) / s, cy: y0 + (vh() / 2 - sf.t) / s, s };
    }
    /** Phone: the whole place (its card, without the title row the phone does not draw) fitted inside the stage. */
    function fitFrame(id) {
      const b = S.boxes.get(id); if (!b) return null;
      const sf = safe();
      // a scene is fitted by its drawing (phone design mockups); any other place by its whole card
      const c = cards.get(id); const svg = c && c.el.querySelector('svg.cl-scene'); const r = svg && svg.getBoundingClientRect();
      // the drawn part of the scene: its world layer padded by 12 world px, inside the drawing's frame; all in world units so the fit does not depend on the zoom it is measured at
      const lay = svg && svg.querySelector('[data-layer="world"]'); const lr = lay && lay.getBoundingClientRect();
      // any other place by the card as drawn now, so a card that changed height since it was put down still fits
      const cr = !svg && c && S.cam.s ? c.el.getBoundingClientRect() : null;
      let a = r && r.width && S.cam.s ? rectWorld(r) : cr && cr.width > 4 && cr.height > 4 ? rectWorld(cr) : { x: b.x, y: b.y + HANDLE, w: b.w, h: b.card || 300 };
      if (r && r.width && lr && lr.width && S.cam.s) {
        const l = rectWorld(lr); const P = 12;
        const L = Math.max(a.x, l.x - P), T = Math.max(a.y, l.y - P), R = Math.min(a.x + a.w, l.x + l.w + P), B = Math.min(a.y + a.h, l.y + l.h + P);
        if (R - L > 40 && B - T > 40) a = { x: L, y: T, w: R - L, h: B - T };
      }
      const sw = sf.r - sf.l, sh = sf.b - sf.t;
      const contain = Math.min(sw / a.w, sh / a.h);
      if (!(r && r.width)) {
        const s = clamp(Math.min(contain, 1.25), 0.08, 1.25);
        return { cx: a.x + a.w / 2 + (vw() / 2 - (sf.l + sf.r) / 2) / s, cy: a.y + a.h / 2 + (vh() / 2 - (sf.t + sf.b) / 2) / s, s };
      }
      // phone design mockups: a drawing fills the stage. It is scaled to cover the free area, cropping at most 30 percent of its
      // width or height.
      const cover = Math.max(sw / a.w, sh / a.h);
      const s = clamp(Math.min(cover, contain / 0.7, 1.25), 0.08, 1.25);
      // centred on the drawing: a crop that followed the narrated part would move again once the scene's own camera settles
      const fx = a.x + a.w / 2, fy = a.y + a.h / 2;
      const hw = sw / s / 2, hh = sh / s / 2;
      const cxw = a.w > 2 * hw ? clamp(fx, a.x + hw, a.x + a.w - hw) : a.x + a.w / 2;
      const cyw = a.h > 2 * hh ? clamp(fy, a.y + hh, a.y + a.h - hh) : a.y + a.h / 2;
      return { cx: cxw + (vw() / 2 - (sf.l + sf.r) / 2) / s, cy: cyw + (vh() / 2 - (sf.t + sf.b) / 2) / s, s };
    }
    function wholeFrame(ids) {
      const bs = (ids || [...S.reached]).map((id) => S.boxes.get(id)).filter(Boolean); if (!bs.length) return null;
      const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
      const w = Math.max(...bs.map((b) => b.x + b.w)) - x, h = Math.max(...bs.map((b) => b.y + (b.card || 300) + HANDLE)) - y;
      const sf = safe(); const s = clamp(Math.min((sf.r - sf.l) / w, (sf.b - sf.t) / h) * 0.94, 0.12, 1);
      return { cx: x + w / 2 + ((vw() / 2) - (sf.l + sf.r) / 2) / s, cy: y + h / 2 + ((vh() / 2) - (sf.t + sf.b) / 2) / s, s };
    }
    function inView(id, part) {
      const b = S.boxes.get(id); const o = own(st.objects, id); if (!b || !o) return false;
      if (S.cam.s < minContent(o)) return false;
      const r = part ? partWorld(id, part) : null; const sf = safe();
      const a = r || { x: b.x, y: b.y + HANDLE, w: Math.min(b.w, 320), h: Math.min(b.card || 200, 160) };
      const p = toScreen(a.x, a.y), q = toScreen(a.x + a.w, a.y + a.h);
      return p.x >= sf.l - 2 && p.y >= sf.t - 2 && q.x <= sf.r + 2 && q.y <= sf.b + 2;
    }
    /** A camera move as a job in the workspace's motion queue. Quiet and reduced motion cut; Hold pins the camera. */
    function fly(to, forced, label) {
      if (!to) return;
      queue.push({ level: 2, camera: true, forced: !!forced, person: !!forced, slot: 'space', label: label || 'map', run(animate, tag) {
        if (!S.on) return [];
        if (S.flying) { S.flying.cancel(); S.flying = null; }
        const from = { ...S.cam }; const W = vw(), H = vh();
        if (!animate || !W) { apply(to); settle(); return []; }
        const A = E.camera.fromView({ cx: from.cx, cy: from.cy, w: W / from.s }, W, H), B = E.camera.fromView({ cx: to.cx, cy: to.cy, w: W / to.s }, W, H);
        const pts = E.camera.path(A, B, W, H, 32).map((c) => { const v = E.camera.view(c, W, H); return { cx: v.cx, cy: v.cy, s: W / v.w }; });
        const dist = Math.hypot((to.cx - from.cx) * to.s, (to.cy - from.cy) * to.s) + Math.abs(Math.log(to.s / from.s)) * 500;
        // phone design 5.1: on the phone a camera move lasts at most 600 ms
        const dur = S.phone && S.flyMs ? S.flyMs : Math.max(60, Math.min(S.phone ? 600 : MAX_FLY, Math.max(S.phone ? 240 : MIN_FLY, 420 + dist * 0.45)) * Math.min(1, timeScale));
        const a = proxy.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: 'linear' }); a.id = tag; S.flying = a;
        const step = () => {
          if (S.flying !== a) return;
          const t = clamp((a.currentTime || 0) / dur, 0, 1); const f = ease(t) * (pts.length - 1); const i = Math.min(pts.length - 2, Math.floor(f)); const u = f - i;
          const p0 = pts[i], p1 = pts[i + 1];
          apply({ cx: p0.cx + (p1.cx - p0.cx) * u, cy: p0.cy + (p1.cy - p0.cy) * u, s: p0.s * Math.pow(p1.s / p0.s, u) });
          if (t < 1) global.requestAnimationFrame(step);
        };
        global.requestAnimationFrame(step);
        const done = () => { if (S.flying === a) { S.flying = null; apply(to); settle(); } };
        a.finished.then(done, done);
        return [a];
      } });
    }
    /** The person's own camera wins over the narration until Follow (concept C, design engine item 2). */
    function personMove(to, animate) {
      if (S.follow) { S.follow = false; S.waiting = 0; env.renderStagePill(); }
      if (!to) return;
      if (animate && !env.quiet()) fly(to, true, 'map, yours'); else { apply(to); settle(); }
    }

    // ------------------------------------------------------------------ narration target
    function targetAt(p, b) {
      const ps = st.conversation.passages; const P = ps[p]; if (!P) return null;
      const beat = E.beatsOf(P)[b];
      if (beat && beat.do) { const t = E.verbTarget(beat.do); if (t && own(st.objects, t.id)) return t; }
      const an = E.anchorOf(st, P); if (an) return targetAt(an.i, an.beat);
      const tr = E.trail(st, p, b).filter((x) => own(st.objects, x.id)); const last = tr[tr.length - 1];
      if (last) return { id: last.id, part: last.part };
      const ab = (P.about || []).find((a) => own(st.objects, a.id)); return ab ? { id: ab.id, part: null } : null;
    }
    /** Called by the shell before it queues a scene job. Queues the flight first, so it is the reveal (design F1). */
    function beforeScene(s, p, b, revealFirst) {
      st = s; const t = targetAt(p, b); if (!t) return false;
      S.target = t; S.reached.add(t.id);
      if (S.phone) {
        // the phone shows the place of the current beat's verb target, fitted, the place the laptop would fly to
        if (!S.boxes.has(t.id) || !vw()) { if (S.follow) S.cur = t.id; return false; }
        if (!S.follow) { S.waiting += 1; env.renderStagePill(); return false; }
        if (S.cur === t.id && ph.atFit()) return false;
        ph.placeFrom(S.cur); S.cur = t.id;
        fly(fitFrame(t.id), false, revealFirst ? 'map, reveal' : 'map'); return true;
      }
      if (!S.on) { if (S.follow && S.cur !== t.id) { S.cur = t.id; applyNarrow(); } return false; }
      if (!S.boxes.has(t.id) || !vw()) return false;
      if (inView(t.id, t.part)) return false;
      if (!S.follow) { S.waiting += 1; env.renderStagePill(); return false; }
      fly(frameFor(t.id, partWorld(t.id, t.part)), false, revealFirst ? 'map, reveal' : 'map'); return true;
    }
    function follow(on) {
      S.follow = !!on; S.waiting = 0; S.pick = null;
      if (on) {
        const t = targetAt(st.playback.position, st.playback.beat || 0);
        if (S.phone && t) { if (S.cur !== t.id) ph.placeFrom(S.cur); S.cur = t.id; ph.wholeOff(); }
        if (S.on && t && S.boxes.has(t.id)) fly(frameFor(t.id, partWorld(t.id, t.part)), true, 'map, follow');
        if (!S.on) { S.cur = t ? t.id : S.cur; applyNarrow(); }
      }
      env.renderStagePill(); hudFrame();
    }
    /** Review, a linked chip, a place in the list: show it, as the person's choice. Review cuts (no flight). */
    function showPlace(id, o = {}) {
      if (!own(st.objects, id)) return;
      S.person.add(id); S.reached.add(id);
      if (S.phone) { if (S.cur !== id) ph.placeFrom(S.cur); S.cur = id; ph.wholeOff(); layoutPlaces(); personMove(fitFrame(id), !o.cut && !env.quiet()); return; }
      if (!S.on) { S.follow = false; S.pick = id; S.cur = id; applyNarrow(); env.renderStagePill(); return; }
      layoutPlaces();
      const focus = o.rect && o.rect.width ? rectWorld(o.rect) : o.el && o.el.getBoundingClientRect().width ? rectWorld(o.el.getBoundingClientRect()) : o.part ? partWorld(id, o.part) : null;
      personMove(frameFor(id, focus), !o.cut);
      if (o.cut) { const c = cards.get(id); if (c) c.el.removeAttribute('data-sk-unreached'); }
    }

    // ------------------------------------------------------------------ narrow: one current place
    function applyNarrow() {
      if (S.on !== false) return;
      const reach = S.order.filter((id) => S.reached.has(id));
      if (!S.cur || !own(st.objects, S.cur)) S.cur = (S.target && S.target.id) || reach[0] || st.order[0] || null;
      // An approval card that waits for the person is never hidden (the one gate stays in view).
      for (const [id, c] of cards) {
        const o = own(st.objects, id);
        c.el.toggleAttribute('data-sk-hide', id !== S.cur && !(o && o.type === 'decision' && openFor(o)));
        c.el.toggleAttribute('data-sk-current', id === S.cur);
      }
      const list = (reach.length ? reach : st.order).map((id) => `<li><button type="button" data-space="pick:${esc(id)}" aria-pressed="${id === S.cur}">${esc(titleOf(id))}${placeState(id)}</button></li>`).join('');
      const html = `<span class="sk-nshow">Showing <strong>${esc(S.cur ? titleOf(S.cur) : 'nothing yet')}</strong></span> <button type="button" data-space="list" aria-expanded="${S.listOpen}">Map</button>${S.follow ? '' : ' <button type="button" data-space="follow">Follow</button>'}${S.listOpen ? `<ol class="sk-nlist">${list}</ol>` : ''}`;
      if (nb.dataset.sig !== html) { nb.dataset.sig = html; nb.innerHTML = html; }
    }
    function placeState(id) {
      const o = own(st.objects, id); if (!o) return '';
      if (o.type === 'decision' && openFor(o)) return '<span class="sk-hstate"> waits for you</span>';
      return '';
    }

    // ------------------------------------------------------------------ HUD: handles, trail, stops, marks, chalk, question, edge, minimap
    // on the phone every place is drawn in full and the phone hides each text under 12 px on screen (phone design 5.1)
    function lodOf(o) { return S.phone ? 2 : S.cam.s >= minContent(o) ? 2 : S.cam.s >= FAR ? 1 : 0; }
    function hudFrame() {
      if (!S.on) return;
      const W = vw(), H = vh(); const sf = safe();
      // content level per place: text that would be under 11 px is not drawn; shapes, colours and lines always are (design rule 1, amended)
      for (const id of S.order) {
        const c = cards.get(id); const o = own(st.objects, id); if (!c || !o) continue;
        // the shell rewrites a card's class list on render, so the level is a data attribute set every frame
        c.el.dataset.lod = String(lodOf(o));
        // a control that zooming hid cannot keep focus: it moves to the place's title, never to the page (final design review F3)
        if (c.el.dataset.lod !== '2' && c.el.contains(document.activeElement)) S.refocus = id;
      }
      // handles: one readable title per place, at a constant screen size; at the far level at most 12, the rest folded
      handles.style.transform = `translate(${map.scrollLeft}px,${map.scrollTop}px)`; // final review G9
      const reached = S.order.filter((id) => S.reached.has(id) && own(st.objects, id));
      const far = S.cam.s < FAR;
      let shown = reached, folded = [];
      if (far && reached.length > MAX_TITLES) {
        const keep = new Set(reached.filter((id) => st.objects[id].type === 'decision' && openFor(st.objects[id])));
        if (S.target) keep.add(S.target.id);
        for (const id of reached.slice().reverse()) { if (keep.size >= MAX_TITLES - 1) break; keep.add(id); }
        shown = reached.filter((id) => keep.has(id)); folded = reached.filter((id) => !keep.has(id));
      }
      const mock = !env.isLive ? '<span class="cl-tag cl-tag-mock">MOCK</span>' : '';
      const want = shown.map((id) => ['p:' + id, id]); if (folded.length) want.push(['cluster', null]);
      const have = new Map([...handles.querySelectorAll('.sk-handle:not(.sk-here)')].map((h) => [h.dataset.hk, h]));
      let prev = null;
      for (const [k, id] of want) {
        let h = have.get(k); have.delete(k);
        if (!h) { h = mk('button', 'sk-handle', { type: 'button', 'data-hk': k }); }
        const b = id ? S.boxes.get(id) : null;
        let p, label;
        if (id) { p = toScreen(b.x, b.y); label = `${mock}<span class="sk-htitle">${esc(titleOf(id))}</span>${placeState(id)}`; h.setAttribute('data-space', 'place:' + id); h.setAttribute('aria-label', `${titleOf(id)}${placeState(id) ? ', waits for you' : ''}. Enter goes there, Space selects it.`); }
        else {
          const bs = folded.map((x) => S.boxes.get(x)); const cx = bs.reduce((a, q) => a + q.x + q.w / 2, 0) / bs.length, cy = bs.reduce((a, q) => a + q.y + q.h / 2, 0) / bs.length;
          p = toScreen(cx, cy); label = `${mock}<span class="sk-htitle">${folded.length} earlier places</span>`; h.setAttribute('data-space', 'cluster:' + folded.join(',')); h.setAttribute('aria-label', `${folded.length} earlier places. Enter shows them.`);
        }
        if (h.dataset.sig !== label) { h.dataset.sig = label; h.innerHTML = label; }
        h.classList.toggle('is-far', far); h.classList.toggle('is-mid', !far && S.cam.s < 0.93);
        h.classList.toggle('is-target', !!(S.target && S.target.id === id));
        h.classList.toggle('sk-needs', !!(id && placeState(id)));
        // the title sits on the place's top edge, so the drawing under it stays visible at every zoom (concept C)
        const x = id ? p.x : p.x; let y = id ? p.y + HANDLE * S.cam.s - 30 : p.y;
        // final design review F2: a place whose top is under the tools row keeps its title just below the row (sticky), so
        // the name of the idea is never covered while the place is in view
        if (id) { const yMin = top.offsetTop + top.offsetHeight + 4; const bottom = p.y + ((b.card || 300) + HANDLE) * S.cam.s; if (y < yMin && bottom > yMin + 48) y = yMin; }
        h.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)${id ? '' : ' translate(-50%,-50%)'}`;
        const off = x < -400 || y < -60 || x > W + 40 || y > H + 40; h.classList.toggle('is-off', off); h.classList.remove('is-joined');
        if (prev ? prev.nextSibling !== h : handles.firstChild !== h) { if (prev) prev.after(h); else handles.prepend(h); }
        prev = h;
      }
      for (const [, h] of have) h.remove();
      joinOverlaps();
      drawTrail(W, H);
      drawMarks();
      drawPin(sf);
      if (S.refocus) { const h = handles.querySelector(`.sk-handle[data-space="place:${CSS.escape(S.refocus)}"]`); S.refocus = null; if (h) h.focus({ preventScroll: true }); }
      drawChalk();
      if (S.phone) { ph.frame(); return; }
      drawAsk(sf);
      drawEdge(sf);
      drawMini();
    }
    /** design S6: a title that would cover another is never silently dropped. It joins a counted, focusable "N places here". */
    function joinOverlaps() {
      // review L7: an open decision's title strictly wins, then the narration's target, then the rest
      const rank = (h) => (h.classList.contains('sk-needs') ? 2 : h.classList.contains('is-target') ? 1 : 0);
      const hs = [...handles.querySelectorAll('.sk-handle:not(.sk-here)')].filter((h) => !h.classList.contains('is-off')).sort((a, b) => rank(b) - rank(a));
      const taken = []; const groups = new Map();
      for (const h of hs) {
        const r = h.getBoundingClientRect();
        const q = taken.find((t) => r.left < t.r.right + 4 && t.r.left < r.right + 4 && r.top < t.r.bottom + 2 && t.r.top < r.bottom + 2);
        if (!q) { taken.push({ h, r }); continue; }
        h.classList.add('is-joined');
        const g = groups.get(q.h) || []; g.push(h); groups.set(q.h, g);
      }
      const want = new Map();
      for (const [lead, g] of groups) {
        const ids = [lead, ...g].map((h) => (h.dataset.space || '').replace(/^place:/, '').replace(/^cluster:/, '')).filter(Boolean);
        want.set(lead.dataset.hk, { lead, ids, n: g.length + 1 });
      }
      const have = new Map([...handles.querySelectorAll('.sk-here')].map((h) => [h.dataset.hk, h]));
      for (const [k, w] of want) {
        let h = have.get(k); have.delete(k);
        if (!h) { h = mk('button', 'sk-handle sk-here', { type: 'button', 'data-hk': k }); handles.appendChild(h); }
        // review L8: a joined title keeps the MOCK tag the titles it stands for carried
        const html = `${!env.isLive ? '<span class="cl-tag cl-tag-mock">MOCK</span>' : ''}<span class="sk-htitle">${w.n} places here</span>`;
        if (h.dataset.sig !== html) { h.dataset.sig = html; h.innerHTML = html; }
        h.setAttribute('data-space', 'cluster:' + w.ids.join(','));
        h.setAttribute('aria-label', `${w.n} places here, ${w.ids.map(titleOf).join(', ')}. Enter shows them.`);
        const r = w.lead.getBoundingClientRect(); const mr = map.getBoundingClientRect();
        h.style.transform = `translate(${Math.round(r.left - mr.left)}px,${Math.round(r.bottom - mr.top + 4)}px)`;
      }
      for (const [, h] of have) h.remove();
    }
    /** A trail stop: where a beat's verb acted, in world units. Kept once found, so stops never drift (the place never moves). */
    function stopPoint(t) {
      const key = t.id + '#' + (t.part || '');
      if (S.stopAt.has(key)) return S.stopAt.get(key);
      const b = S.boxes.get(t.id); const c = cards.get(t.id); if (!b || !c || !S.reached.has(t.id) || !c.el.offsetHeight) return null;
      const r = t.part ? partWorld(t.id, t.part) : null;
      const pt = r ? { x: r.x - 4, y: r.y - 4 } : { x: b.x + b.w - 16, y: b.y + HANDLE + 16 };
      S.stopAt.set(key, pt); return pt;
    }
    /** C's trail: a glowing line on the sheet under the places, line style for checked, not checked and guess.
     *  One numbered stop per passage and place, numbered like the stop bar under the map. */
    function drawTrail(W, H) {
      const tr = E.trail(st, st.playback.position, st.playback.beat || 0).filter((t) => own(st.objects, t.id));
      const pts = [];
      for (const t of tr) {
        const p0 = stopPoint(t); if (!p0) continue;
        const beat = E.beatsOf(st.conversation.passages[t.position] || { versions: [{ kind: 'x', text: '' }], shown: 0 })[t.beat] || {};
        pts.push({ t, w: p0, cert: beat.certainty || 'likely' });
      }
      let d = '';
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1].w, b = pts[i].w; if (Math.hypot(a.x - b.x, a.y - b.y) < 2) continue;
        const mx = (a.x + b.x) / 2, my = Math.min(a.y, b.y) - Math.min(160, Math.abs(b.x - a.x) * 0.18 + 30);
        const path = `M${a.x.toFixed(1)} ${a.y.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
        d += `<path class="sk-glow" d="${path}"/><path class="sk-seg c-${esc(pts[i].cert)}" d="${path}"/>`;
      }
      if (trailSvg.dataset.d !== d) { trailSvg.dataset.d = d; trailSvg.innerHTML = d; }
      // numbered stops: one per passage at each place, side by side when two share a point
      const seen = new Map(); const marksAt = [];
      for (const p of pts) {
        const k = p.t.position + '|' + p.t.id; if (seen.has(k)) continue;
        const n = marksAt.filter((m) => Math.abs(m.p0.x - p.w.x) < 2 && Math.abs(m.p0.y - p.w.y) < 2).length;
        const m = { ...p, p0: p.w, w: { x: p.w.x + n * 26 / Math.max(0.3, S.cam.s), y: p.w.y } }; seen.set(k, m); marksAt.push(m);
      }
      const nowPos = st.playback.position;
      const html = marksAt.map((m) => { const q = toScreen(m.w.x, m.w.y); const off = q.x < -20 || q.y < 20 || q.x > W + 20 || q.y > H + 20;
        return `<button type="button" class="sk-stop${m.t.position === nowPos ? ' is-now' : ''}" data-space="stop:${m.t.position}:${m.t.beat}" data-style="transform:translate(${Math.round(q.x - 13)}px,${Math.round(q.y - 13)}px)" ${off ? 'hidden' : ''} aria-label="Stop ${m.t.position + 1}, ${esc(titleOf(m.t.id))}. Replays from passage ${m.t.position + 1}, beat ${m.t.beat + 1}">${m.t.position + 1}</button>`; }).join('');
      if (stops.dataset.sig !== html) { stops.dataset.sig = html; stops.innerHTML = html; E.applyStyles(stops); }
    }
    /** The purple pointer at what the person selected, with the same two questions as the bar (design ruling 2). */
    function drawPin(sf) {
      const ref = st.selection[0]; let html = '';
      if (ref) {
        const [id, part] = ref.split('#'); const c = cards.get(id);
        const el = c && (part ? c.el.querySelector(`[data-ref="${CSS.escape(ref)}"]`) : c.el.querySelector('.cl-cardtitle'));
        const r = el && el.getBoundingClientRect(); const mr = map.getBoundingClientRect();
        if (r && r.width && c.el.dataset.lod === '2') {
          const x = r.right - mr.left, y = r.top - mr.top;
          if (x > sf.l && x < sf.r - 40 && y > sf.t && y < sf.b) html = `<div class="sk-pinbox" data-style="transform:translate(${Math.round(Math.min(x + 6, sf.r - 210))}px,${Math.round(Math.max(sf.t, y - 44))}px)"><span class="sk-pindot" aria-hidden="true"></span><button type="button" data-quick="why" data-key="pin-why">Why <span aria-hidden="true">${env.skin.glyph.sent}</span></button><button type="button" data-quick="show" data-key="pin-show">Show me <span aria-hidden="true">${env.skin.glyph.sent}</span></button></div>`;
        }
      }
      if (pin.dataset.sig !== html) { pin.dataset.sig = html; pin.innerHTML = html; E.applyStyles(pin); }
    }
    // ------------------------------------------------------------------ concept A: the chalk word and the marks
    /** Text rects of a place, in world units, that the chalk must not cover. */
    function labelRects(card) {
      const out = []; if (!card) return out;
      const els = card.querySelectorAll('text, .cl-cardtitle, .cl-badge, .cl-cap, .cl-line code, .cl-small, h3, h4, p, td, th, label, output');
      let n = 0;
      for (const e of els) { if (++n > 400) break; const r = e.getBoundingClientRect(); if (r.width && r.height) out.push(rectWorld(r)); }
      return out;
    }
    /** Concept A: the cue word is written on the board beside the thing it names, in the same tone, at the same moment. */
    function drawChalk() {
      if (!S.chalkAt) { if (chalk.innerHTML) chalk.innerHTML = ''; return; }
      const q = toScreen(S.chalkAt.x, S.chalkAt.y); const W = vw(), H = vh();
      if (S.phone && S.chalkPlace && S.chalkPlace !== S.cur) { chalk.hidden = true; return; }
      if (S.phone) {
        // on the phone the word stays on the stage, inside its edges, whatever the zoom
        const wd = chalk.firstChild; const ww = wd ? wd.offsetWidth : 120, wh = wd ? wd.offsetHeight : 30; const sf = safe();
        q.x = clamp(q.x, sf.l, Math.max(sf.l, sf.r - ww)); q.y = clamp(q.y, sf.t, Math.max(sf.t, sf.b - wh));
      }
      const off = !S.phone && (q.x < 0 || q.y < 30 || q.x > W || q.y > H || S.cam.s < FAR);
      chalk.style.transform = `translate(${Math.round(q.x)}px,${Math.round(q.y)}px)`; chalk.hidden = off;
    }
    function onLit() {
      const cue = root.querySelector('.cl-lyrics .cl-cue.is-lit');
      const at = cue ? cue.dataset.litAt || '' : '';
      if (at === S.litAt) return; S.litAt = at;
      const sub = subtitle.querySelector('.sk-cue'); if (sub) { sub.classList.toggle('sk-lit', !!cue); if (cue) { sub.dataset.tone = cue.dataset.tone; sub.dataset.litAt = at; } }
      const lit = cue ? [...world.querySelectorAll('.is-lit')].filter((e) => e.getBoundingClientRect().width) : [];
      const tgt = lit[0];
      if (!cue || !tgt || !S.on) { S.chalkAt = null; S.mark = null; drawChalk(); drawMarks(); return; }
      const card = tgt.closest('[data-sk-place]'); S.chalkPlace = card ? card.dataset.obj : null;
      const w = rectWorld(tgt.getBoundingClientRect());
      chalk.dataset.tone = cue.dataset.tone || 'amber'; chalk.dataset.litAt = at;
      chalk.innerHTML = `<span class="sk-chalkword">${esc(cue.textContent)}</span>`;
      // the word goes where no label of the place is: above right, right, below right, above left, left, above, below
      const word = chalk.firstChild; const ww = (word.offsetWidth || 120) / S.cam.s, wh = (word.offsetHeight || 32) / S.cam.s;
      const labels = labelRects(card).filter((r) => !(r.x >= w.x - 1 && r.y >= w.y - 1 && r.x + r.w <= w.x + w.w + 1 && r.y + r.h <= w.y + w.h + 1));
      const cands = [{ x: w.x + w.w + 8, y: w.y - wh - 4 }, { x: w.x + w.w + 12, y: w.y + w.h / 2 - wh / 2 }, { x: w.x + w.w + 8, y: w.y + w.h + 4 },
        { x: w.x - ww - 8, y: w.y - wh - 4 }, { x: w.x - ww - 12, y: w.y + w.h / 2 - wh / 2 }, { x: w.x, y: w.y - wh - 8 }, { x: w.x, y: w.y + w.h + 8 }];
      const free = (c) => labels.every((r) => !(c.x < r.x + r.w && r.x < c.x + ww && c.y < r.y + r.h && r.y < c.y + wh));
      S.chalkAt = cands.find(free) || cands[0];
      // A's marks are drawn with lines, never by stroking text: a circle for focus, a bracket for annotate, an arrow for compare
      const ps = st.conversation.passages[st.playback.position]; const beat = ps ? E.beatsOf(ps)[st.playback.beat || 0] : null; const verb = beat && beat.do ? beat.do.verb : '';
      const kind = verb === 'annotate' ? 'bracket' : verb === 'compare' ? 'arrow' : ['focus', 'assemble', 'unfold'].includes(verb) ? 'circle' : null;
      const all = lit.map((e) => rectWorld(e.getBoundingClientRect())).filter((r) => r.w < 1400 && r.h < 900);
      S.mark = kind && all.length ? { kind, a: all[0], b: all[all.length - 1], tone: cue.dataset.tone || 'amber', at, fresh: true } : null;
      drawChalk(); drawMarks();
      if (!env.quiet()) word.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: Math.max(80, CHALK_MS * Math.min(1, timeScale * 2)), easing: 'cubic-bezier(.3,.7,.4,1)' });
    }
    function drawMarks() {
      const m = S.mark; const W = vw(), H = vh();
      marks.setAttribute('viewBox', `0 0 ${W} ${H}`); marks.setAttribute('width', W); marks.setAttribute('height', H);
      if (!m || S.cam.s < FAR) { if (marks.innerHTML) { marks.innerHTML = ''; marks.dataset.sig = ''; } return; }
      const A = toScreen(m.a.x, m.a.y), A2 = toScreen(m.a.x + m.a.w, m.a.y + m.a.h);
      let d = '';
      const f = (v) => v.toFixed(1);
      if (m.kind === 'circle') {
        const cx = (A.x + A2.x) / 2, cy = (A.y + A2.y) / 2, rx = Math.max(18, (A2.x - A.x) / 2 + 12), ry = Math.max(14, (A2.y - A.y) / 2 + 10);
        // a hand drawn loop: an ellipse that overshoots its start a little
        d = `M${f(cx + rx * 0.96)} ${f(cy - ry * 0.3)} C${f(cx + rx * 1.05)} ${f(cy + ry * 0.9)} ${f(cx - rx * 0.4)} ${f(cy + ry * 1.12)} ${f(cx - rx)} ${f(cy + ry * 0.2)} C${f(cx - rx * 1.08)} ${f(cy - ry * 0.9)} ${f(cx + rx * 0.5)} ${f(cy - ry * 1.15)} ${f(cx + rx * 1.02)} ${f(cy - ry * 0.05)}`;
      } else if (m.kind === 'bracket') {
        const x = A.x - 10, y0 = A.y - 2, y1 = A2.y + 2, ym = (y0 + y1) / 2;
        d = `M${f(x + 8)} ${f(y0)} Q${f(x)} ${f(y0)} ${f(x)} ${f(y0 + 8)} L${f(x)} ${f(ym - 6)} Q${f(x)} ${f(ym)} ${f(x - 7)} ${f(ym)} Q${f(x)} ${f(ym)} ${f(x)} ${f(ym + 6)} L${f(x)} ${f(y1 - 8)} Q${f(x)} ${f(y1)} ${f(x + 8)} ${f(y1)}`;
      } else if (m.kind === 'arrow') {
        const B = toScreen(m.b.x, m.b.y), B2 = toScreen(m.b.x + m.b.w, m.b.y + m.b.h);
        const ax = (A.x + A2.x) / 2, ay = A.y - 6, bx = (B.x + B2.x) / 2, by = B.y - 6;
        if (Math.hypot(bx - ax, by - ay) > 30) { const mx = (ax + bx) / 2, my = Math.min(ay, by) - 50; d = `M${f(ax)} ${f(ay)} Q${f(mx)} ${f(my)} ${f(bx)} ${f(by)} M${f(bx - 9)} ${f(by - 9)} L${f(bx)} ${f(by)} L${f(bx + 2)} ${f(by - 12)}`; }
      }
      const html = d ? `<path class="sk-markpath" data-tone="${esc(m.tone)}" pathLength="1" d="${d}"/>` : '';
      if (marks.dataset.sig !== html) {
        marks.dataset.sig = html; marks.innerHTML = html;
        const path = marks.firstChild;
        if (path && m.fresh && !env.quiet()) path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: Math.max(80, CHALK_MS * Math.min(1, timeScale * 2)), easing: 'ease-out' });
        m.fresh = false;
      }
    }
    // ------------------------------------------------------------------ his question on the board (design S1 change 7)
    /** The question the person asked, while it waits for its answer and while the answer is current. */
    function currentAsk() {
      const ps = st.conversation.passages; const cur = ps[st.playback.position]; if (!cur) return null;
      let q = null;
      if (cur.role === 'you' && cur.msg) q = cur;
      else if (cur.in_reply_to) q = ps.find((x) => x.role === 'you' && x.msg === cur.in_reply_to) || null;
      if (!q) return null;
      const msg = st.outbox.find((m) => m.id === q.msg) || {};
      // where he asked: the first thing he attached that is on the map, else the place being explained where he asked
      let id = null;
      for (const r of msg.refs || []) { const rid = String(r.ref || r).split('#')[0]; if (S.boxes.has(rid)) { id = rid; break; } }
      if (!id && msg.anchor) { const i = ps.findIndex((x) => x.id === msg.anchor.passage); const t = i >= 0 ? targetAt(i, msg.anchor.beat || 0) : null; if (t && S.boxes.has(t.id)) id = t.id; }
      if (!id && S.target && S.boxes.has(S.target.id)) id = S.target.id;
      return { text: q.versions[q.shown].text, id, answered: cur !== q };
    }
    function drawAsk(sf) {
      const a = currentAsk(); const b = a && a.id ? S.boxes.get(a.id) : null;
      if (!a || !b || S.cam.s < FAR) { ask.hidden = true; return; }
      const html = `<span class="sk-askwho">You ask</span><span class="sk-askq">${esc(a.text)}</span>`;
      if (ask.dataset.sig !== html) { ask.dataset.sig = html; ask.innerHTML = html; }
      ask.hidden = false;
      const p = toScreen(b.x + b.w, b.y); const w = ask.offsetWidth, h = ask.offsetHeight;
      // final design review F6: above the place's title (as in concept C frame 05); when there is no room above, beside it
      const hd = handles.querySelector(`.sk-handle[data-space="place:${CSS.escape(a.id)}"]`); const mr = map.getBoundingClientRect();
      const tr = hd && !hd.classList.contains('is-joined') ? hd.getBoundingClientRect() : null;
      const tt = tr ? { l: tr.left - mr.left, t: tr.top - mr.top, r: tr.right - mr.left, b: tr.bottom - mr.top } : null;
      let x = clamp(p.x - w, sf.l, Math.max(sf.l, sf.r - w)); let y = clamp((tt ? tt.t : p.y + 18) - h - 6, sf.t, Math.max(sf.t, sf.b - h));
      if (tt && y + h > tt.t - 2 && x < tt.r + 6 && x + w > tt.l - 6) x = clamp(tt.r + 8, sf.l, Math.max(sf.l, sf.r - w));
      if (tt && y + h > tt.t - 2 && x < tt.r + 6 && x + w > tt.l - 6) y = clamp(tt.b + 6, sf.t, Math.max(sf.t, sf.b - h));
      ask.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    }
    /** S8: the note that the narration is elsewhere sits at the map's bottom edge, never over a title. */
    function drawEdge(sf) {
      const t = S.target;
      const tb = t && S.boxes.get(t.id); const c = tb ? toScreen(tb.x + tb.w / 2, tb.y + HANDLE + 40) : null;
      const seenSmall = c && S.cam.s < minContent(st.objects[t.id] || {}) && c.x > sf.l && c.x < sf.r && c.y > sf.t && c.y < sf.b;
      if (S.follow || !t || !tb || inView(t.id, t.part) || seenSmall) { edge.hidden = true; return; }
      edge.hidden = false; const txt = `${Who} is at ${titleOf(t.id)}. Follow`; if (edge.textContent !== txt) edge.textContent = txt;
      edge.style.transform = `translate(${Math.round((sf.l + sf.r) / 2)}px,${Math.round(sf.b - 4)}px) translate(-50%,-100%)`;
    }
    function drawMini() {
      const svg = mini.querySelector('svg'); const b = bounds(); const W = vw(), H = vh();
      const v = { x: (map.scrollLeft - S.off.x) / S.cam.s, y: (map.scrollTop - S.off.y) / S.cam.s, w: W / S.cam.s, h: H / S.cam.s };
      const rects = S.order.filter((id) => S.reached.has(id) && own(st.objects, id)).map((id) => { const q = S.boxes.get(id); const o = st.objects[id];
        return `<rect class="sk-mm${o.type === 'decision' && openFor(o) ? ' is-need' : ''}${S.target && S.target.id === id ? ' is-target' : ''}" x="${q.x}" y="${q.y + HANDLE}" width="${q.w}" height="${q.card || 200}" rx="10"/>`; }).join('');
      const tr = E.trail(st, st.playback.position, st.playback.beat || 0).map((t) => S.stopAt.get(t.id + '#' + (t.part || ''))).filter(Boolean);
      const poly = tr.length > 1 ? `<polyline class="sk-mmtrail" points="${tr.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}"/>` : '';
      const html = `${rects}${poly}<rect class="sk-mmview" x="${v.x.toFixed(0)}" y="${v.y.toFixed(0)}" width="${v.w.toFixed(0)}" height="${v.h.toFixed(0)}"/>`;
      svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
      if (svg.dataset.sig !== html) { svg.dataset.sig = html; svg.innerHTML = html; }
    }
    // ------------------------------------------------------------------ the band: A's line and C's stop bar
    /** A's large subtitle as the active line, written word by word, the previous line dimmed above it (design S1 change 4). */
    function drawSubtitle() {
      const p = st.conversation.passages[st.playback.position]; const bi = st.playback.beat || 0;
      const key = p ? `${p.id}.${bi}.${p.shown}` : '';
      if (key === S.subKey) return; S.subKey = key; S.litAt = '';
      if (!p) { subtitle.innerHTML = ''; return; }
      const bs = E.beatsOf(p); const b = bs[bi] || bs[0];
      const li = root.querySelector(`.cl-lyrics [data-passage-id="${CSS.escape(p.id)}"] .cl-ptags`);
      const tags = li ? li.innerHTML : '';
      const words = (text, cue) => {
        let out = ''; let k = text.indexOf(cue || '\u0000'); if (!cue) k = -1;
        const parts = k >= 0 ? [[text.slice(0, k), 0], [cue, 1], [text.slice(k + cue.length), 0]] : [[text, 0]];
        for (const [t, isCue] of parts) { if (!t) continue; if (isCue) out += `<span class="sk-w sk-cue">${esc(t)}</span>`; else out += t.split(/(\s+)/).map((w) => (/\S/.test(w) ? `<span class="sk-w">${esc(w)}</span>` : w)).join(''); }
        return out;
      };
      const ps = st.conversation.passages; const pp = bi > 0 ? bs[bi - 1] : null; const pq = !pp && st.playback.position > 0 ? ps[st.playback.position - 1] : null;
      const prevText = pp ? pp.text : pq ? (E.beatsOf(pq).slice(-1)[0] || {}).text || '' : '';
      const prev = `<p class="sk-subprev${pq && pq.role === 'you' ? ' is-you' : ''}">${esc(prevText) || '&#160;'}</p>`;
      subtitle.innerHTML = `${prev}<p class="sk-subnow${p.role === 'you' ? ' is-you' : ''}">${tags ? `<span class="sk-subtags">${tags}</span>` : ''}${words(b.text, b.cue_word)}</p>`;
      if (env.quiet()) return;
      const ws = [...subtitle.querySelectorAll('.sk-subnow .sk-w')]; const total = E.readMs(b.text) * timeScale / (st.prefs.speed || 1);
      ws.forEach((w, i) => w.animate([{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], { duration: Math.max(60, total / ws.length), delay: (total * i) / ws.length * 0.85, easing: 'linear', fill: 'backwards' }));
    }
    /** C's numbered stop bar: one stop per passage, the same numbers as on the map. It replaces the slider and the position line. */
    function drawStopbar() {
      const ps = st.conversation.passages; const N = ps.length; const pos = st.playback.position; const bi = st.playback.beat || 0;
      const nb = ps[pos] ? E.beatsOf(ps[pos]).length : 1;
      const frac = N > 1 ? clamp((Math.max(0, pos) + (nb > 1 ? bi / (nb - 1) : 1) * 0.999) / Math.max(1, N - 1), 0, 1) : 1;
      const key = `${N}|${pos}|${bi}|${ps.map((p) => p.role).join(',')}`;
      if (key === S.barKey) return; S.barKey = key;
      const html = `<span class="sk-sbtrack" aria-hidden="true"><span class="sk-sbfill" data-style="width:${(frac * 100).toFixed(2)}%"></span></span>` + ps.map((p, i) =>
        `<span class="sk-sb${i < pos ? ' is-done' : i === pos ? ' is-now' : ''}${p.role === 'you' ? ' is-you' : ''}" data-sb="${i}" data-style="left:${N > 1 ? (i / (N - 1) * 100).toFixed(2) : 50}%" title="${esc(p.title || (E.beatsOf(p)[0] || {}).text || '')}">${i + 1}</span>`).join('');
      stopbar.innerHTML = html; E.applyStyles(stopbar);
      stopbar.setAttribute('aria-valuemax', String(Math.max(1, N))); stopbar.setAttribute('aria-valuenow', String(Math.max(1, pos + 1)));
      const cur = ps[pos];
      stopbar.setAttribute('aria-valuetext', cur ? `Stop ${pos + 1} of ${N}${cur.title ? ', ' + cur.title : ''}, beat ${bi + 1} of ${nb}` : 'No stops yet');
    }
    function seekStop(i) {
      const ps = st.conversation.passages; if (!ps.length) return;
      const k = clamp(i, 0, ps.length - 1);
      try { store.dispatch({ op: 'seek', position: k, beat: 0 }, 'human'); } catch (err) { /* refused */ }
      follow(true);
    }
    /** What Claude is doing now: one word, derived from the store and the composer, beside the observed and declared items. */
    function doingState() {
      if (S.typing || (S.phone && ph.composing())) return 'listening';
      const s = st;
      const open = s.decisionOrder.some((d) => OPEN.includes(s.decisions[d].status)) || s.questionOrder.some((q) => s.questions[q].status === 'open') || !!s.waiting;
      if (s.playback.answer === 'awaiting') return 'reading';
      if (s.declared && STATES.includes(s.declared.phase)) return s.declared.phase;
      if (s.playback.playing) return 'explaining';
      if (open) return 'waiting for you';
      return null;
    }
    function drawDoing() {
      const w = doingState();
      const why = { listening: 'to what you type. Nothing is sent until you press Send', 'waiting for you': 'a decision or a question is yours', reading: 'your question', explaining: 'the passage under the map', planning: '' };
      const line = w ? `<span class="sk-stateword">${esc(w)}</span>${why[w] ? `<span class="sk-statewhy">${esc(why[w])}</span>` : ''}`
        : '<span class="sk-stateword is-paused">paused</span><span class="sk-statewhy">Play or a stop goes on</span>';
      const el = doing.querySelector('.sk-state'); if (el.dataset.sig !== line) { el.dataset.sig = line; el.innerHTML = line; }
      for (const sp of doing.querySelectorAll('[data-w]')) sp.classList.toggle('is-on', sp.dataset.w === w);
      doing.dataset.state = w || 'paused';
    }
    function drawTray() {
      const not = st.order.filter((id) => !S.reached.has(id) && cards.get(id));
      const btn = tools.querySelector('[data-space-tray]');
      btn.hidden = !not.length; btn.textContent = `${not.length} ${not.length === 1 ? 'place' : 'places'} not visited yet`; btn.setAttribute('aria-expanded', String(S.trayOpen && !!not.length));
      const html = S.trayOpen && not.length ? `<p class="sk-traynote">Shown by ${env.isLive ? 'Claude' : 'the MOCK agent'}, not explained yet.</p>${not.map((id) => `<button type="button" data-space="put:${esc(id)}">Put ${esc(titleOf(id))} on the map</button>`).join('')}` : '';
      tray.hidden = !html; if (tray.dataset.sig !== html) { tray.dataset.sig = html; tray.innerHTML = html; }
      look.textContent = ink ? 'Light paper' : 'Dark board';
    }

    /** Start of each shell render: below 900 px the place being explained is the one shown, before the scene syncs. */
    function pre(s) {
      st = s; mode(); updateReached();
      if (S.phone) { const t = targetAt(st.playback.position, st.playback.beat || 0); if (S.follow && t && own(st.objects, t.id) && !S.boxes.has(t.id)) S.cur = t.id; return; }
      if (S.on) return;
      const t = targetAt(st.playback.position, st.playback.beat || 0);
      if (S.follow && t && own(st.objects, t.id)) { S.target = t; S.cur = t.id; }
      applyNarrow();
    }
    // ------------------------------------------------------------------ render (called at the end of each shell render)
    function render(s) {
      st = s; const seenBefore = S.seenChoices;
      mode();
      updateReached();
      drawStopbar(); drawDoing(); drawFixLine();
      if (!S.on) {
        const t = targetAt(st.playback.position, st.playback.beat || 0);
        if (S.follow && t && own(st.objects, t.id)) { S.target = t; S.cur = t.id; }
        applyNarrow(); drawSubtitle(); return;
      }
      showHistory(S.hist);
      fitHeight(); layoutPlaces();
      if (!vw()) return;
      if (!S.framed) {
        S.framed = true; const t = targetAt(st.playback.position, st.playback.beat || 0) || (S.order[0] ? { id: S.order[0], part: null } : null);
        S.target = t; if (S.phone && t && (S.follow || !S.cur)) S.cur = t.id;
        const at = S.phone ? (S.cur ? { id: S.cur, part: null } : t) : t;
        if (at) { apply(frameFor(at.id, partWorld(at.id, at.part)) || S.cam); settle(); }
      } else if (!S.flying && !S.drag) apply(S.cam);
      if (S.phone) { drawSubtitle(); hudFrame(); ph.render(st); return; }
      keepChoices(seenBefore);
      drawTray(); drawSubtitle(); column(); hudFrame(); S.seenChoices = choicesInView();
    }
    /** design R3 on the map: an approval row that was in view stays in view when its card grows or changes. */
    function choicesInView() {
      const sf = safe(); const mr = map.getBoundingClientRect(); const out = new Set();
      for (const [id, c] of cards) {
        const o = own(st.objects, id); if (!o || o.type !== 'decision') continue;
        const row = c.el.querySelector('.cl-choices'); const r = row && row.getBoundingClientRect(); if (!r || !r.height) continue;
        if (r.top - mr.top >= sf.t && r.bottom - mr.top <= sf.b) out.add(id);
      }
      return out;
    }
    function keepChoices(seenBefore) {
      const sf = safe(); const mr = map.getBoundingClientRect(); const seen = new Set();
      for (const [id, c] of cards) {
        const o = own(st.objects, id); if (!o || o.type !== 'decision' || !S.boxes.has(id)) continue;
        const row = c.el.querySelector('.cl-choices'); const r = row && row.getBoundingClientRect(); if (!r || !r.height) continue;
        const top = r.top - mr.top, bot = r.bottom - mr.top;
        const fully = top >= sf.t && bot <= sf.b && r.left - mr.left >= sf.l - 2 && r.right - mr.left <= sf.r + 2;
        if (fully) { seen.add(id); continue; }
        if (!seenBefore.has(id) || S.flying) continue;
        const dy = bot > sf.b ? bot - sf.b + 8 : top < sf.t ? top - sf.t - 8 : 0;
        if (dy) { apply({ ...S.cam, cy: S.cam.cy + dy / S.cam.s }); settle(); seen.add(id); }
      }
      S.seenChoices = seen;
    }

    // ------------------------------------------------------------------ input
    function onScroll() {
      if (!S.on || S.flying || S.phone) return;
      if (Math.abs(map.scrollLeft - S.wrote.L) > 1 || Math.abs(map.scrollTop - S.wrote.T) > 1) {
        // Focus or scrollIntoView moved the sheet: that is the person's view now.
        S.cam = { ...S.cam, cx: (map.scrollLeft + vw() / 2 - S.off.x) / S.cam.s, cy: (map.scrollTop + vh() / 2 - S.off.y) / S.cam.s };
        S.wrote = { L: map.scrollLeft, T: map.scrollTop };
        if (S.follow) { S.follow = false; S.waiting = 0; env.renderStagePill(); }
        hudFrame(); S.seenChoices = choicesInView();
      }
    }
    function zoomAt(f, px, py) {
      const s1 = clamp(S.cam.s * f, 0.12, 2.2); const mr = map.getBoundingClientRect();
      const x = px == null ? vw() / 2 : px - mr.left, y = py == null ? vh() / 2 : py - mr.top;
      const w = { x: S.cam.cx + (x - vw() / 2) / S.cam.s, y: S.cam.cy + (y - vh() / 2) / S.cam.s };
      return { cx: w.x - (x - vw() / 2) / s1, cy: w.y - (y - vh() / 2) / s1, s: s1 };
    }
    function onWheel(e) {
      if (!S.on) return;
      if (S.phone) { ph.wheel(e); return; }
      if (e.target.closest && e.target.closest('.sk-panel')) return; // the history scrolls as a page does
      e.preventDefault(); env.noteIntent();
      personMove(zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY), false);
    }
    const INTERACTIVE = 'button, a, input, select, textarea, summary, label, details, [contenteditable], .sk-panel';
    function onDown(e) {
      if (!S.on || S.phone || e.button !== 0 || (e.target.closest && e.target.closest(INTERACTIVE))) return;
      S.drag = { x: e.clientX, y: e.clientY, cx: S.cam.cx, cy: S.cam.cy, moved: false };
    }
    function onMove(e) {
      const d = S.drag; if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 5) return;
      if (!d.moved) { d.moved = true; map.classList.add('is-dragging'); }
      env.noteIntent(); personMove({ cx: d.cx - dx / S.cam.s, cy: d.cy - dy / S.cam.s, s: S.cam.s }, false);
    }
    function onUp() {
      const d = S.drag; S.drag = null; map.classList.remove('is-dragging');
      if (d && d.moved) { const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); }; global.addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => global.removeEventListener('click', stop, { capture: true }), 0); settle(); }
    }
    function onFocusIn(e) {
      // Keyboard focus at the far level brings the place close, so a control is never pressed unread.
      if (!S.on) return; const card = e.target.closest && e.target.closest('[data-sk-place]'); if (!card) return;
      if (card.dataset.lod !== '2') { const id = card.dataset.obj; personMove(frameFor(id, rectWorld(e.target.getBoundingClientRect())), false); }
    }
    /** S8: after Follow the button is gone, so focus goes to the Following pill instead of the page. */
    function focusPill(was) {
      if (!was || (document.activeElement && document.activeElement !== document.body && root.contains(document.activeElement))) return;
      const p = root.querySelector('.sk-followpill'); if (p) p.focus({ preventScroll: true });
    }
    function onClick(e) {
      // final design review F4: following a passage link, "answer below" or "see the correction" opens the history it lives in
      if (S.on && !S.hist && e.target.closest && e.target.closest('[data-passage], [data-jump-now], [data-goto-correction], [data-answer-below], [data-resume]')) showHistory(true);
      // A click on a place drawn below reading size goes there (its controls are not drawn, so nothing else is pressed).
      const far = S.on && e.target.closest && e.target.closest('[data-sk-place]');
      if (far && far.dataset.lod !== '2' && map.contains(far)) { showPlace(far.dataset.obj); return; }
      const sb = e.target.closest && e.target.closest('.sk-sb'); if (sb && stopbar.contains(sb)) { seekStop(Number(sb.dataset.sb)); return; }
      if (e.target === stopbar || (e.target.classList && e.target.classList.contains('sk-sbtrack')) || (e.target.classList && e.target.classList.contains('sk-sbfill'))) {
        const r = stopbar.getBoundingClientRect(); const N = st.conversation.passages.length;
        if (r.width && N) seekStop(Math.round(clamp((e.clientX - r.left - 14) / Math.max(1, r.width - 28), 0, 1) * (N - 1)));
        return;
      }
      const t = e.target.closest && e.target.closest('[data-space]'); if (!t || !root.contains(t)) return;
      const [k, ...rest] = t.dataset.space.split(':'); const arg = rest.join(':');
      if (k === 'follow') { const was = t.closest('.sk-followpill') || t === edge; follow(true); setTimeout(() => focusPill(was), 0); return; }
      if (k === 'in' || k === 'out') return personMove(zoomAt(k === 'in' ? 1.25 : 0.8), true);
      if (k === 'whole') return personMove(wholeFrame(), true);
      if (k === 'look') { setInk(!ink); drawTray(); return; }
      if (k === 'tray') { S.trayOpen = !S.trayOpen; drawTray(); return; }
      if (k === 'history') { showHistory(!S.hist); return; }
      if (k === 'hist-fix') { openAtAssumption(); return; }
      if (k === 'put') { S.trayOpen = false; showPlace(arg); env.render(); return; }
      if (k === 'place') return showPlace(arg);
      if (k === 'cluster') return personMove(wholeFrame(arg.split(',')), true);
      if (k === 'list') { S.listOpen = !S.listOpen; nb.dataset.sig = ''; applyNarrow(); return; }
      if (k === 'pick') { S.listOpen = false; showPlace(arg); return; }
      if (k === 'stop') { const [p, b] = arg.split(':').map(Number); try { store.dispatch({ op: 'seek', position: p, beat: b }, 'human'); } catch (err) { /* gone */ } follow(true); }
    }
    function onKey(e) {
      const h = e.target.closest && e.target.closest('.sk-handle'); if (!h) return;
      const all = [...handles.querySelectorAll('.sk-handle')]; const i = all.indexOf(h);
      if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) { e.preventDefault(); const n = all[(i + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : all.length - 1)) % all.length]; if (n) n.focus({ preventScroll: true }); }
      else if (e.key === ' ' && h.dataset.space.startsWith('place:')) { e.preventDefault(); try { store.dispatch({ op: 'select', ids: [h.dataset.space.slice(6)], mode: 'replace' }, 'human'); } catch (err) { /* refused */ } }
    }
    function onBarKey(e) {
      const N = st.conversation.passages.length; const pos = st.playback.position;
      const to = { ArrowRight: pos + 1, ArrowUp: pos + 1, ArrowLeft: pos - 1, ArrowDown: pos - 1, Home: 0, End: N - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault(); e.stopPropagation(); seekStop(to);
    }
    function key(k) {
      if (k === '+' || k === '=') personMove(zoomAt(1.25), true);
      else if (k === '-') personMove(zoomAt(0.8), true);
      else if (k === '0') personMove(wholeFrame(), true);
      else if (k === 'f') follow(true);
    }
    // "listening" while he types: the word says the composer has text, nothing more (nothing is sent before Send)
    const textarea = form.querySelector('textarea');
    const onType = () => { const t = !!(textarea && document.activeElement === textarea && textarea.value.trim()); if (t !== S.typing) { S.typing = t; drawDoing(); } };
    if (textarea) { textarea.addEventListener('input', onType); textarea.addEventListener('focus', onType); textarea.addEventListener('blur', onType); }
    form.addEventListener('submit', () => setTimeout(onType, 0));
    const mo = new MutationObserver(() => onLit());
    mo.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-lit-at'] });
    const ro = global.ResizeObserver ? new ResizeObserver(() => { if (S.on && vw()) { if (S.phone) { ph.resized(); return; } fitHeight(); if (!S.framed) env.render(); else { apply(S.cam); } } }) : null;
    if (ro) ro.observe(map);
    const ro2 = global.ResizeObserver ? new ResizeObserver(() => { if (S.on) column(); }) : null;
    if (ro2) for (const sel of ['.cl-meta', '.cl-notices', '.cl-quick']) { const el = form.querySelector(sel); if (el) ro2.observe(el); }
    if (ro2) ro2.observe(panel);
    // the window crossing the phone size switches the view at once, before the next store change
    const onResize = () => { if (phoneNow() !== S.phone) env.render(); else fitHeight(); };
    map.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('wheel', onWheel, { passive: false });
    map.addEventListener('pointerdown', onDown);
    global.addEventListener('pointermove', onMove); global.addEventListener('pointerup', onUp); global.addEventListener('resize', onResize);
    map.addEventListener('focusin', onFocusIn);
    root.addEventListener('click', onClick); hud.addEventListener('keydown', onKey); handles.addEventListener('keydown', onKey); stopbar.addEventListener('keydown', onBarKey);
    // a click anywhere else closes the View menu
    const closeView = (e) => { if (view.open && !view.contains(e.target)) view.open = false; };
    document.addEventListener('pointerdown', closeView);
    mini.addEventListener('click', (e) => {
      const svg = mini.querySelector('svg'); const r = svg.getBoundingClientRect(); const b = bounds(); if (!r.width) return;
      const k = Math.min(r.width / b.w, r.height / b.h); const ox = r.left + (r.width - b.w * k) / 2, oy = r.top + (r.height - b.h * k) / 2;
      personMove({ cx: b.x + (e.clientX - ox) / k, cy: b.y + (e.clientY - oy) / k, s: Math.max(S.cam.s, 0.5) }, true);
    });

    /** What the phone view may use of the map. It never reaches the store except through the shell's own paths. */
    function phoneApi() {
      return { root, box, map, hud, world, sheet, subtitle, form, textarea, env, store, queue, cards, E, S, HANDLE, who, Who,
        st: () => st, apply, settle, fly, personMove, follow, seekStop, showPlace, targetAt, partWorld, toScreen, clientToWorld, rectWorld,
        wholeFrame, fitFrame, zoomAt, titleOf, doingState, openFor, vw, vh, hudFrame, layoutPlaces, drawSubtitle, setInk: (on) => { setInk(on); drawTray(); }, ink: () => ink };
    }
    return {
      el: map,
      isMap: () => S.on === true,
      /** The phone view is showing (phone design view). Decisions are then read only unless the shell says otherwise. */
      isPhone: () => S.phone === true,
      /** The motion queue moved on: the phone re-checks its fit once the scene rests. */
      queueChanged: () => { if (S.phone && ph) ph.nudge(); },
      /** The phone composer is open: the story waits (phone design 5.2). */
      holding: () => !!(S.phone && ph && ph.holding()),
      /** Extra fields for the message the composer sends, such as the decision it is about. */
      askExtra: () => (S.phone && ph ? ph.askExtra() : {}),
      dragging: () => !!(S.drag && S.drag.moved),
      beforeScene, pre, render, follow, showPlace, key,
      /** The follow state, shown in the one fixed place (the stage pill). */
      status() {
        if (S.follow) return '<span class="cl-pill sk-followpill is-on" tabindex="-1">Following</span>';
        return `<span class="cl-pill sk-followpill" tabindex="-1">Not following${S.waiting ? `, ${S.waiting === 1 ? '1 move' : S.waiting + ' moves'} waiting` : ''}, <button type="button" data-space="follow" data-key="follow-map">Follow</button></span>`;
      },
      places() {
        return S.order.map((id) => { const b = S.boxes.get(id); const o = own(st.objects, id); const sp = o ? C.getSpec(o.type) : null;
          return { key: id, ref: id, x: b.x, y: b.y + HANDLE, w: b.w, h: b.card || 0, label: titleOf(id), reached: S.reached.has(id),
            parts: sp && sp.places ? sp.places({ obj: o, state: st, view: own(st.view, id) || null }).map((x) => x.key) : [] }; });
      },
      state: () => ({ on: S.on, follow: S.follow, waiting: S.waiting, cam: { ...S.cam }, flying: !!S.flying || !!(S.phone && ph && ph.gliding()), lod: S.cam.s < FAR ? 0 : S.cam.s < MIN_CONTENT_HTML ? 1 : 2, target: S.target, current: S.cur, history: S.on ? S.hist : null, doing: doing.dataset.state || null,
        phone: S.phone && ph ? ph.state() : null }),
      destroy() {
        mo.disconnect(); if (ro) ro.disconnect(); if (ro2) ro2.disconnect(); if (ph) ph.destroy();
        global.removeEventListener('pointermove', onMove); global.removeEventListener('pointerup', onUp); global.removeEventListener('resize', onResize);
        document.removeEventListener('pointerdown', closeView);
        root.removeEventListener('click', onClick);
      }
    };
  }
  /** Light paper is the default (readability review 6); the dark board is a reader option for the whole page. */
  function setInk(on) { ink = !!on; document.documentElement.classList.toggle('sk-ink', ink); }
  C.space = { mount, setInk, HANDLE };
})(typeof window !== 'undefined' ? window : globalThis);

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
