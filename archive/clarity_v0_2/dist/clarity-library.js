/* Clarity core v0.2.1
 * Shared state, component registry, command contract, versioned conversation,
 * configuration-bound decisions, and the execution gate.
 * Pure logic: no DOM access, no network, no eval. Runs in any modern browser.
 */
(function (global) {
  'use strict';
  const VERSION = '0.2.1';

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

  function coerceParam(p, name, value) {
    if (p.kind === 'bool') { if (typeof value !== 'boolean') throw Error(name + ' must be true or false'); return value; }
    if (p.kind === 'enum') { if (!p.options.includes(value)) throw Error(`${name} must be one of ${p.options.join(', ')}`); return value; }
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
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
    agent: ['show', 'patch', 'set', 'remove', 'select', 'suggest', 'focus', 'invoke', 'say', 'reword', 'seek', 'play', 'pause', 'propose', 'event', 'view'],
    adapter: ['say', 'reword', 'event', 'runStarted', 'runFrame', 'runEnded', 'runRefused', 'runCancelling', 'patch', 'focus']
  };
  const ADAPTER_ONLY = ['runStarted', 'runFrame', 'runEnded', 'runRefused', 'runCancelling'];
  const HUMAN_ONLY = ['decide', 'acknowledge'];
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
      playback: { position: -1, playing: false },
      reading: { follow: true, passage: null },
      execution: { runs: {}, order: [] },
      view: {},
      decisions: {}, decisionOrder: [],
      outbox: []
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
      const [id, part] = ref.split('#');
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
      const prev = supersedes ? own(state.decisions, supersedes) : null;
      const changes = prev ? Object.keys({ ...prev.config, ...config }).filter((k) => canonical(own(prev.config, k) ?? null) !== canonical(own(config, k) ?? null))
        .map((k) => { const p = own(spec(obj.type).params, k); return { key: k, label: (p && p.label) || k, from: own(prev.config, k) ?? null, to: own(config, k) ?? null }; }) : [];
      const id = nextId('decision');
      state.decisions[id] = {
        id, target, action, summary: summary || dspec.summary || `Run ${action}?`,
        status: 'pending', choice: null, config, configText: text, configHash: fingerprint(text),
        targetVersion: obj.version, variants, approved: null, supersedes: supersedes || null,
        cause: { source: source || 'script', note: note || null, changes },
        needsAck: !!prev && UNTRUSTED.includes(source), acknowledged: null,
        createdRev: state.rev + 1, history: [{ rev: state.rev + 1, status: 'pending', source: source || 'script', note: note || null }]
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
      if (now.text !== d.configText) return { ok: false, reason: 'Configuration changed after approval' };
      const v = own(d.variants, d.approved.variant);
      if (!v || v.text !== d.approved.text) return { ok: false, reason: 'Approved variant does not match' };
      return { ok: true, decision: d.id, variant: d.approved.variant, config: clone(v.config), hash: v.hash };
    }

    // Conversation -----------------------------------------------------
    /** Role and source come from the dispatch source only. Fields in the command cannot claim to be the human. */
    function addPassage(c, source) {
      if (typeof c.text !== 'string' || !c.text.trim()) throw Error('say needs text');
      const id = c.id || nextId('passage');
      if (typeof id !== 'string' || passageIndex(id) >= 0) throw Error('Duplicate or bad passage id ' + id);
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
      const cue = c.cue || null;
      if (cue) { if (!isPlain(cue)) throw Error('cue must map object ids'); for (const oid of Object.keys(cue)) get(oid); }
      const caughtUp = state.playback.position === state.conversation.passages.length - 1;
      const role = source === 'human' ? 'you' : 'assistant';
      state.conversation.passages.push({
        id, role, source,
        versions: [{ text: c.text, kind: 'original', source, rev: state.rev + 1 }],
        shown: 0, refs, refLabels, about, cue, alternatives: isPlain(c.alternatives) ? c.alternatives : null, rev: state.rev + 1
      });
      // Live behavior: if playback was caught up and not deliberately rewound, it advances to the new passage.
      if (caughtUp) state.playback.position = state.conversation.passages.length - 1;
      if (state.reading.follow) state.reading.passage = passageAt(state.playback.position)?.id ?? null;
      return id;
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
          const prev = own(state.objects, c.id);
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
          // Runtime data (declared by the component) changes rev only; anything else is a content change.
          const runtimeOnly = Object.keys(c.props).every((k) => spec(obj.type).runtime.includes(k));
          state.objects[c.id] = { ...obj, props, version: obj.version + (runtimeOnly ? 0 : 1), rev: obj.rev + 1 };
          invalidateFor(c.id, 'object data changed by ' + source, source); pruneSelection(c.id);
          return;
        }
        case 'set': {
          const obj = get(c.id); const p = own(spec(obj.type).params, c.param);
          if (!p) throw Error(`${obj.type} has no parameter ${c.param}`);
          const value = coerceParam(p, c.param, c.value);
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
          if (UNTRUSTED.includes(source)) { state.suggestions = combine(state.suggestions, ids, c.mode); return; }
          state.selection = combine(state.selection, ids, c.mode);
          state.suggestions = state.suggestions.filter((r) => !state.selection.includes(r));
          return;
        }
        case 'suggest': state.suggestions = [...new Set(checkRefs(c.ids || []))]; return;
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
        case 'say': return addPassage(c, source);
        case 'reword': {
          const i = passageIndex(c.passage); if (i < 0) throw Error('Unknown passage ' + c.passage);
          if (!['plain', 'expand', 'own'].includes(c.kind)) throw Error('kind must be plain, expand or own');
          if (typeof c.text !== 'string' || !c.text.trim()) throw Error('reword needs text');
          const p = state.conversation.passages[i];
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
          state.playback.position = c.position;
          if (state.reading.follow) state.reading.passage = passageAt(c.position).id;
          return;
        }
        case 'play': state.playback.playing = true; return;
        case 'pause': state.playback.playing = false; return;
        case 'advance': {
          if (!state.playback.playing) return 'unchanged';
          const n = state.conversation.passages.length;
          if (state.playback.position < n - 1) state.playback.position += 1;
          if (state.playback.position >= n - 1) state.playback.playing = false;
          if (state.reading.follow) state.reading.passage = passageAt(state.playback.position)?.id ?? null;
          return;
        }
        case 'read': if (passageIndex(c.passage) < 0) throw Error('Unknown passage ' + c.passage);
          state.reading = { follow: false, passage: c.passage }; return;
        case 'unfollow': state.reading.follow = false; return;
        case 'follow': state.reading = { follow: true, passage: passageAt(state.playback.position)?.id ?? null }; return;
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
          return makeDecision(c.target, action, c.summary, last, source, last ? 'new proposal by ' + (source === 'agent' ? 'the agent' : source) : null);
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
          if (d.needsAck && !d.acknowledged) throw Error('The agent changed this proposal. Confirm you have read the change before approving');
          d.choice = c.choice; d.approved = { variant, hash: d.variants[variant].hash, text: d.variants[variant].text, rev: state.rev + 1 };
          setDecisionStatus(d, 'approved', variant, source); return;
        }
        case 'runStarted': {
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
          r.status = c.status; r.measured = c.measured || null;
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
          const msg = { id: nextId('msg'), text: c.text.trim(), refs, workspace: state.workspace, stateRev: state.rev + 1 };
          state.outbox.push(msg);
          addPassage({ text: c.text.trim(), refs: refs.map((r) => r.ref) }, 'human');
          // Asking is an explicit move to now: playback and reading jump to the question, so replies arrive in view.
          const last = state.conversation.passages.length - 1;
          state.playback.position = last;
          state.reading = { follow: true, passage: state.conversation.passages[last].id };
          return msg.id;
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

/* Clarity MOCK adapter v0.2.1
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

    function destroy() { for (const stop of active.values()) stop(); active.clear(); }

    return { kind: 'MOCK', label: 'Local MOCK adapter', live: false, deliver, reword, requestRun, cancel, destroy, refusals: () => refusals.slice() };
  }

  C.createMockAdapter = createMockAdapter;
  C.realClock = realClock;
})(typeof window !== 'undefined' ? window : globalThis);

/* Clarity components v0.2.1: code, flow, history, runpreview, decision.
 * Each is registered through Clarity.define() and renders from a context object.
 * Markup conventions used by the shell (see EXTENDING.md):
 *   data-ref="id#part"   selectable object or part (click, Enter, Space)
 *   data-param="name"    parameter control, dispatches {op:'set'}
 *   data-act="action"    declared action, dispatches {op:'invoke'}; data-args holds JSON args
 *   data-key="..."       stable key so keyboard focus survives a re-render
 */
(function (global) {
  'use strict';
  const C = global.Clarity; const esc = C.util.esc; const own = C.util.own;
  /** A finite number or the fallback. Renderers never interpolate an unchecked value into markup. */
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

  const selAttr = (ctx, part) => {
    const ref = part ? `${ctx.obj.id}#${part}` : ctx.obj.id;
    const on = ctx.selection.includes(ref);
    return `data-ref="${esc(ref)}" data-key="${esc(ref)}" aria-pressed="${on}" tabindex="0" role="button"`;
  };

  // -------------------------------------------------------------- code
  C.define('code', {
    title: 'Code',
    parts: (o) => Object.keys(o.props.symbols || {}),
    describe: (o, part) => part ? `${o.props.symbols[part].label} in ${o.props.path}, lines ${o.props.symbols[part].from}-${o.props.symbols[part].to}` : `${o.props.path}`,
    validate(p) {
      if (typeof p.path !== 'string' || !Array.isArray(p.lines) || !p.lines.every((l) => typeof l === 'string')) return 'code needs path and lines of text';
      for (const [k, s] of Object.entries(p.symbols || {})) if (!(s.from >= 1 && s.to >= s.from && s.to <= p.lines.length)) return 'symbol ' + k + ' has a bad line range';
      return null;
    },
    render(ctx) {
      const { props } = ctx.obj; const cue = ctx.cue || {};
      const startOf = {}; for (const [k, s] of Object.entries(props.symbols || {})) startOf[s.from] = k;
      const inSelected = (n) => Object.entries(props.symbols || {}).some(([k, s]) => ctx.selection.includes(`${ctx.obj.id}#${k}`) && n >= s.from && n <= s.to);
      const rows = props.lines.map((line, i) => {
        const n = i + 1; const sym = startOf[n];
        const cls = ['cl-line', n === cue.line ? 'is-cued' : '', inSelected(n) ? 'is-selected' : '', (props.added || []).includes(n) ? 'is-added' : ''].join(' ');
        const text = sym ? `<span class="cl-sym" ${selAttr(ctx, sym)} aria-label="Select ${esc(props.symbols[sym].label)}">${esc(line)}</span>` : esc(line);
        return `<div class="${cls}"><span class="cl-ln" aria-hidden="true">${n}</span><code>${text || ' '}</code>${n === cue.line && cue.note ? `<span class="cl-callout">${esc(cue.note)}</span>` : ''}</div>`;
      }).join('');
      return `<div class="cl-code" role="group" aria-label="Source of ${esc(props.path)}">${rows}</div>
        <p class="cl-note">${esc(props.note || '')}</p>`;
    }
  });

  // -------------------------------------------------------------- flow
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
        // Layout is view state, not content: moving a node never bumps the object's version,
        // so explanations that describe this flow do not become outdated.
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
    // Layout is view state. Every coordinate is a checked number within the drawing.
    view: { positions: { kind: 'map', keys: 'parts', of: { kind: 'record', fields: { x: { kind: 'number', min: 0, max: 560 }, y: { kind: 'number', min: 0, max: 160 } } } } },
    // Values carried at nodes are runtime data: they change rev, not the content version.
    runtime: ['values'],
    events: {
      // Data event from a trace adapter: show the value carried at a node without any model call.
      value: (obj, payload) => ({ values: { [payload.node]: payload.value } })
    },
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
      const vals = new Map(Object.entries(props.values || {})); if (cue.node && cue.value) vals.set(cue.node, cue.value);
      const shown = cue.node && byId.has(cue.node) && vals.get(cue.node) ? cue.node : null;
      const card = shown ? `<div class="cl-valuecard"><div class="cl-eyebrow">Record at ${esc(byId.get(shown).label)}</div><pre>${esc(Object.entries(vals.get(shown)).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n'))}</pre></div>` : '';
      return `<svg class="cl-flow" viewBox="0 0 690 210" role="group" aria-label="${esc(props.caption || 'Data flow')}"><defs><marker id="${ctx.uid}-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8" fill="none" stroke="currentColor"/></marker></defs>${edges}${nodes}</svg>${card}
        <p class="cl-note">Drag a step or focus it and use the arrow keys. Positions are layout only; they do not change the program.</p>`;
    }
  });

  // ----------------------------------------------------------- history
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
      const chosen = props.versions.find((v) => ctx.selection.includes(`${ctx.obj.id}#${v.v}`)) || props.versions[props.versions.length - 1];
      const list = props.versions.map((v) => `<li><span class="cl-hist ${v === chosen ? 'is-current' : ''}" ${selAttr(ctx, v.v)}><strong>${esc(v.v)}</strong> <span class="cl-tag cl-tag-${esc(v.status)}">${esc(v.status)}</span> ${esc(v.summary)}<span class="cl-muted"> by ${esc(v.by || 'unknown')}</span></span></li>`).join('');
      const diff = (chosen.diff || []).map(([m, t]) => `<div class="cl-diff ${m === '+' ? 'is-add' : m === '-' ? 'is-del' : ''}"><span aria-hidden="true">${esc(m)}</span><code>${esc(t)}</code><span class="cl-sr">${m === '+' ? 'added' : m === '-' ? 'removed' : ''}</span></div>`).join('');
      return `<ol class="cl-histlist">${list}</ol><div class="cl-eyebrow">Diff of ${esc(chosen.v)}</div><div class="cl-diffbox">${diff || '<p class="cl-muted">No diff recorded.</p>'}</div>`;
    }
  });

  // -------------------------------------------------------- run preview
  // Synthetic stress field: Kirsch's elastic solution for a plate with a circular hole under remote stress,
  // scaled by the load factor k/total. It is an analytic illustration, never a finite element result.
  function kirsch(x, y, a, s) {
    const r2 = x * x + y * y; if (r2 < a * a) return null;
    const th = Math.atan2(y, x); const q = (a * a) / r2;
    return s * (1 - q * (1.5 * Math.cos(2 * th) + Math.cos(4 * th)) + 1.5 * q * q * Math.cos(4 * th));
  }
  const GRID = { nx: 28, ny: 12, a: 0.22 };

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
      const runs = ctx.runs; const view = ctx.view || {};
      const active = runs.filter((r) => ['running', 'cancelling'].includes(r.status)).slice(-1)[0] || null;
      const controls = Object.entries(s.params).map(([name, p]) => {
        const id = `${ctx.uid}-${name}`; const v = P[name];
        const ran = active && Object.hasOwn(active.config, name) ? active.config[name] : undefined;
        const differs = ran !== undefined && ran !== v;
        const input = p.kind === 'enum'
          ? `<select id="${id}" data-param="${name}" data-key="param-${name}">${p.options.map((o) => `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc((p.labels || {})[o] || o)}</option>`).join('')}</select>`
          : `<input id="${id}" type="range" min="${p.min}" max="${p.max}" step="${p.step || 1}" value="${num(v, p.default)}" data-param="${name}" data-key="param-${name}"${differs ? ` aria-describedby="${id}-differs"` : ''}>`;
        return `<div class="cl-param${differs ? ' is-differs' : ''}"><label for="${id}">${esc(p.label)}${p.material ? '<span class="cl-mat" title="Changing this withdraws any approval"> material</span>' : ''}</label>${input}<output for="${id}">${esc(p.kind === 'enum' ? '' : v)}</output>${differs ? `<span class="cl-differs" id="${id}-differs">Differs from the running run, which uses ${esc(ran)}</span>` : ''}</div>`;
      }).join('');
      const run = runs.find((r) => r.id === view.run) || runs[runs.length - 1];
      let fieldHtml = '<p class="cl-muted cl-empty">No run yet. Nothing starts until you approve a configuration.</p>';
      if (run) {
        const latest = run.frames.length; const live = view.frame == null;
        const shownK = live ? latest : Math.min(num(view.frame, latest), latest);
        const frame = run.frames[shownK - 1];
        const ratio = P.shown === 'ratio';
        let cells = '';
        if (frame) {
          const { nx, ny } = GRID;
          for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
            const v = frame.field[j * nx + i]; if (typeof v !== 'number') continue;
            const t = Math.max(0, Math.min(1, v / (3 * run.config.load)));
            const col = `hsl(${185 - 150 * t} ${25 + 45 * t}% ${94 - 42 * t}%)`;
            cells += `<rect x="${i * 20}" y="${j * 20}" width="20" height="20" fill="${col}"><title>${ratio ? (v / run.config.load).toFixed(2) : v.toFixed(0) + ' MPa'}</title></rect>`;
          }
        }
        const status = run.status === 'running' ? `computing increment ${Math.min(latest + 1, run.total)} of ${run.total}` : run.status;
        const cfg = Object.entries(run.config).filter(([k]) => k !== 'model').map(([k, v]) => `${k} ${v}`).join(', ');
        fieldHtml = `<div class="cl-runhead"><span class="cl-tag cl-tag-mock">MOCK</span> <strong>${esc(run.id)}</strong> ${esc(run.variant)} · ${esc(status)} · ${live ? 'showing the latest increment' : `showing increment ${shownK}`}</div>
          <div class="cl-runcfg">This run uses ${esc(cfg)} <code title="Fingerprint of the run's exact configuration">#${esc(String(run.hash).slice(0, 10))}</code></div>
          <svg class="cl-field" viewBox="0 0 560 240" role="img" aria-label="Synthetic stress field at increment ${shownK} of run ${esc(run.id)}">${cells}<circle cx="280" cy="120" r="${GRID.a * 240 + 4}" fill="var(--cl-surface)" stroke="var(--cl-rule)"/></svg>
          <p class="cl-note">${frame ? `Peak ${ratio ? (frame.peak / run.config.load).toFixed(2) + ' times the remote stress' : frame.peak.toFixed(0) + ' MPa'} at load factor ${frame.factor.toFixed(2)}.` : 'Waiting for the first increment.'} Synthetic analytic field (Kirsch solution), not a finite element result.</p>
          <div class="cl-scrub"><label for="${ctx.uid}-frame">Inspect increment</label>
            <input id="${ctx.uid}-frame" type="range" min="1" max="${Math.max(1, latest)}" value="${Math.max(1, shownK)}" data-view-frame="${esc(run.id)}" data-key="frame" ${latest ? '' : 'disabled'}>
            <button data-view-live="${esc(run.id)}" data-key="live" ${live ? 'aria-pressed="true"' : ''}>${live ? 'Following latest' : 'Return to latest'}</button>
            ${['running', 'cancelling'].includes(run.status) ? `<button data-cancel-run="${esc(run.id)}" data-key="cancel" ${run.status === 'cancelling' ? 'disabled' : ''}>${run.status === 'cancelling' ? 'Stopping at next increment' : 'Stop run'}</button>` : ''}</div>`;
      }
      // Proposing an identical configuration again would only add noise to the decision history.
      const current = C.util.canonical(s.decision.configOf(obj));
      const waiting = ctx.state.decisionOrder.map((id) => ctx.state.decisions[id])
        .some((d) => d.target === obj.id && ['pending', 'adjusting'].includes(d.status) && d.configText === current);
      return `<div class="cl-runpreview"><div class="cl-params" role="group" aria-label="Run configuration">${controls}</div>
        <div class="cl-actions"><button class="cl-primary" data-act="review" data-key="review" ${waiting ? 'disabled aria-describedby="' + ctx.uid + '-same"' : ''}>Propose this configuration</button>${waiting ? ` <span class="cl-muted cl-small" id="${ctx.uid}-same">This configuration is already waiting in the decision.</span>` : ''}</div>
        <div class="cl-runview">${fieldHtml}</div></div>`;
    }
  });

  // Mock frame generator used by the run preview example's MOCK adapter.
  C.syntheticPlateFrame = function (config, k, total) {
    const { nx, ny, a } = GRID; const factor = k / total; const s = config.load * factor;
    const field = []; let peak = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = (i + 0.5 - nx / 2) / ny, y = (j + 0.5 - ny / 2) / ny;
      const v = kirsch(x, y, a, s); field.push(v === null ? null : Math.round(v * 10) / 10); if (v !== null) peak = Math.max(peak, v);
    }
    return { k, factor, field, peak: Math.round(peak * 10) / 10 };
  };

  // ------------------------------------------------------------ decision
  const WHO = { agent: 'The agent', adapter: 'The adapter', human: 'You', script: 'The page' };
  /** Plain words for why this proposal replaced an earlier one. */
  function causeText(d) {
    if (!d.supersedes || !d.cause) return '';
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
      const prev = d.supersedes ? own(ctx.state.decisions, d.supersedes) : null;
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
      const tobj = own(ctx.state.objects, d.target);
      const drifted = !open && tobj && C.util.canonical(C.getSpec(tobj.type).decision.configOf(tobj)) !== d.configText;
      const cause = open ? causeText(d) : '';
      const banner = {
        pending: needsAck ? 'Read the new configuration, then confirm you have read the change. Nothing has started.' : 'Waiting for your answer. Nothing has started.',
        adjusting: 'Adjust the parameters above. A changed configuration comes back here for a new answer. Nothing has started.',
        approved: `Approved (${d.approved && d.approved.variant}). Starting is checked again by the adapter.`,
        consumed: 'Approved and started. This approval has been used and cannot start another run.',
        cancelled: 'Cancelled. Nothing was started.',
        superseded: 'Replaced by a newer proposal.',
        invalidated: 'Approval withdrawn because the configuration changed.'
      }[d.status];
      const btn = (choice, label, cls = '') => {
        const off = !open || !armed || (needsAck && (choice === 'full' || choice === 'trial'));
        return `<button class="${cls}" data-decide="${choice}" data-decision="${esc(d.id)}" data-hash="${esc(d.configHash)}" data-key="decide-${choice}" ${off ? 'disabled' : ''}>${label}</button>`;
      };
      const history = ctx.state.decisionOrder.map((id) => ctx.state.decisions[id]).filter((x) => x.target === d.target)
        .map((x) => { const h = x.history[x.history.length - 1]; return `<li><code>${esc(x.id)}</code> ${esc(x.status)}${h.note ? ` · ${esc(h.note)}` : ''}</li>`; }).join('');
      const mock = ctx.live ? '' : '<span class="cl-tag cl-tag-mock" title="This decision gates a MOCK run, not a real computation">MOCK</span> ';
      return `<div class="cl-decision is-${esc(d.status)}${needsAck ? ' needs-ack' : ''}" role="group" aria-labelledby="${ctx.uid}-q">
        <h3 id="${ctx.uid}-q">${mock}${esc(d.summary)}</h3>
        <p class="cl-status" data-status="${esc(d.status)}" data-key="status" tabindex="-1"><strong>${esc(d.status)}</strong>. ${cause ? `<span class="cl-cause">${esc(cause)}</span> ` : ''}${esc(banner)}</p>
        ${needsAck ? `<p class="cl-ackrow"><button data-ack="${esc(d.id)}" data-hash="${esc(d.configHash)}" data-key="ack">I have read the change</button> <span class="cl-muted cl-small">Run full and Run smaller trial turn on after this.</span></p>` : ''}
        ${open && !armed ? '<p class="cl-rearm" data-key="rearm">The proposal just changed. Review it. The buttons turn on in a moment.</p>' : ''}
        ${drifted ? '<p class="cl-drift">The model has changed since this decision, so the table below is history. Use Propose this configuration to propose the current one.</p>' : ''}
        <table class="cl-config"><caption>Exact configurations</caption><thead><tr><td></td><th scope="col">Full run <code title="Fingerprint of the canonical configuration">#${esc((full ? full.hash : d.configHash).slice(0, 10))}</code></th>${trial ? `<th scope="col">Smaller trial <code>#${esc(trial.hash.slice(0, 10))}</code></th>` : ''}</tr></thead><tbody>${rows}</tbody></table>
        <div class="cl-variants">${variant('full', 'Full run')}${variant('trial', 'Smaller trial')}</div>
        <div class="cl-choices">${btn('full', 'Run full', 'cl-primary')}${btn('trial', 'Run smaller trial')}${btn('adjust', 'Adjust')}${btn('cancel', 'Cancel')}</div>
        <details><summary>Decision history</summary><ul class="cl-dhist">${history}</ul></details></div>`;
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);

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
