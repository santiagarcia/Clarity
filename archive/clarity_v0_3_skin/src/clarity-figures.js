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
