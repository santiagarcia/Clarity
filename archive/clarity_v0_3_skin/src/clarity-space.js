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
