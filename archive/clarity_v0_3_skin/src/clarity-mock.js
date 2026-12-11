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
