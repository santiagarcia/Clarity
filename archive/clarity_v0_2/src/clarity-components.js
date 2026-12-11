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
