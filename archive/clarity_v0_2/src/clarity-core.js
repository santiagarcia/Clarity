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
