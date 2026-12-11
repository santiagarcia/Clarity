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
