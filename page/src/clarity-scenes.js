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
