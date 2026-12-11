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
