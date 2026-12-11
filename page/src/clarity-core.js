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
