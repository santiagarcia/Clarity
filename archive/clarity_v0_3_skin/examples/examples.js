/* Two example workspaces for Clarity v0.3.0, both MOCK.
 * Everything an "agent" says here comes from this file through the MOCK adapter. Nothing is executed:
 * the code is never run, and the plate's stress is Kirsch's analytic formula, not a finite element solution.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;

  // ------------------------------------------------ pure code example
  const HANDLER_V1 = [
    'def handle_request(req):',
    '    """Process one request."""',
    '    record = validate(req)',
    '    record = transform(record)',
    '    return save(record)',
    '',
    'def validate(req):',
    '    if not req.id:',
    '        raise ValueError("missing id")',
    '    return Record(id=req.id, status="valid", data=req.data)',
    '',
    'def transform(rec):',
    '    rec.data = normalize(rec.data)',
    '    rec.status = "transformed"',
    '    return rec',
    '',
    'def save(rec):',
    '    db.write(rec)',
    '    return rec'
  ];
  const SC = 'scene:request';

  function codeExample(target, opts = {}) {
    const store = C.createStore({ name: 'code' });
    const script = {
      replies: [{
        when: (m) => (m.refs || []).some((r) => /^(code:handler#transform|history:handler#v2|scene:request#transform)$/.test(r.ref)),
        commands: (m) => [
          { op: 'narrate', in_reply_to: m.id, about: ['code:handler#transform', 'history:handler#v2'], title: 'About transform()', beats: [
            { text: 'The proposed edit adds one line to transform, right after line 14.', cue_word: 'one line', do: { verb: 'focus', target: 'code:handler#L14' } },
            { text: 'rec.ts = now() would stamp the time on every saved record.', cue_word: 'stamp the time', do: { verb: 'transform', target: SC, to: { props: { preview: 1 } } } },
            { text: 'It is a proposal. Nothing has been applied.' }
          ], alternatives: { plain: 'The change would add one line that writes the current time into the record.' } },
          { op: 'say', text: 'This answer comes from the example script. A live session would answer from its actual edit history.' },
          { op: 'select', ids: ['history:handler#v2'] }
        ]
      }],
      fallback: (m) => [{ op: 'narrate', in_reply_to: m.id, beats: [{ text: (m.refs || []).length
        ? `Your message arrived with ${m.refs.length} reference${m.refs.length > 1 ? 's' : ''}. This MOCK adapter only has a scripted answer about transform().`
        : 'Your message arrived with no reference attached. Select a step or a function, then ask.' }] }],
      reword: (p, kind) => (kind === 'plain' ? null : null)
    };
    const adapter = C.createMockAdapter(store, script, opts.adapter);
    const s = (c) => store.dispatch(c, 'script');
    s({ op: 'show', id: 'code:handler', type: 'code', props: { title: 'request_handler.py', place: 'The code that handles it', slot: 'left', path: 'request_handler.py', lines: HANDLER_V1,
      symbols: { handle_request: { label: 'handle_request()', from: 1, to: 5 }, validate: { label: 'validate()', from: 7, to: 10 }, transform: { label: 'transform()', from: 12, to: 15 }, save: { label: 'save()', from: 17, to: 19 } } } });
    s({ op: 'show', id: SC, type: 'codescene', props: { title: 'One request, step by step', place: 'The path of one request', slot: 'stage', caption: 'request pipeline', code: 'code:handler', lines: { request: 1, validate: 3, transform: 4, save: 5 } } });
    s({ op: 'show', id: 'history:handler', type: 'history', props: { title: 'Proposed edit', place: 'The edit, waiting for you', slot: 'aside', artifact: 'request_handler.py', preview: { target: SC }, versions: [
      { v: 'v1', status: 'applied', by: 'you', summary: 'Validate, transform and save a request', diff: [[' ', 'def transform(rec):'], [' ', '    rec.data = normalize(rec.data)'], [' ', '    rec.status = "transformed"'], [' ', '    return rec']] },
      { v: 'v2', status: 'proposed', by: 'agent (example script)', summary: 'Add a timestamp in transform()', diff: [[' ', 'def transform(rec):'], [' ', '    rec.data = normalize(rec.data)'], [' ', '    rec.status = "transformed"'], ['+', '    rec.ts = now()'], [' ', '    return rec']] }
    ] } });
    // One idea per place (design S1 change 2): small drawings from the figure library, each named in plain words.
    s({ op: 'show', id: 'fig:request', type: 'figure', props: { title: 'The request that arrives', slot: 'stage', drawing: 'request' } });
    s({ op: 'show', id: 'fig:inplace', type: 'figure', props: { title: 'Changed in place', slot: 'stage', drawing: 'inplace' } });
    s({ op: 'show', id: 'fig:saved', type: 'figure', props: { title: 'What save does', slot: 'stage', drawing: 'saved' } });
    // What the MOCK "agent" observed and assumed. Prepared, like everything else here.
    store.dispatch({ op: 'observe', id: 'ev:read-1', kind: 'read', tool: 'Read', path: 'src/request_handler.py' }, 'adapter');
    s({ op: 'assume', id: 'as:inplace', text: 'transform() is meant to change the record in place', certainty: 'likely' });
    const P = [
      { title: 'A request arrives', about: [SC + '#request', 'code:handler#handle_request', 'fig:request'], beats: [
        { text: 'A request with id 42 arrives at handle_request.', cue_word: 'request', do: { verb: 'focus', target: SC + '#request' } },
        { text: 'Its body carries the data foo.', cue_word: 'data foo', do: { verb: 'focus', target: 'fig:request#req' } }], alternatives: { plain: 'One request comes in. Its id is 42.' } },
      { title: 'validate', about: [SC + '#validate', 'code:handler#validate'], beats: [
        { text: 'validate checks the id and builds a record.', cue_word: 'validate', do: { verb: 'flow', path: [SC + '#validate'], carry: { label: 'record', value: { id: 42, status: 'valid' } } } },
        { text: 'The record starts with status valid.', cue_word: 'status valid', do: { verb: 'annotate', target: 'code:handler#L10', text: 'record built here' } }],
      alternatives: { plain: 'First the program makes sure the request has an id.', expand: 'If req.id were empty, line 9 would raise ValueError and nothing after it would run. Here the id is 42, so a record is built with status valid and the same data.' } },
      { title: 'transform', about: [SC + '#transform', 'code:handler#transform', 'fig:inplace'], rests_on: ['as:inplace'], beats: [
        { text: 'transform takes the record next.', cue_word: 'transform', do: { verb: 'flow', path: [SC + '#transform'], carry: { label: 'record', value: { id: 42, status: 'transformed' } } } },
        { text: 'Step inside to see its three lines.', cue_word: 'Step inside', do: { verb: 'unfold', target: SC + '#transform' } },
        { text: 'The status field is overwritten in place.', cue_word: 'overwritten', do: { verb: 'focus', target: SC + '#step2' } },
        { text: 'So the same record comes back, changed, not a copy.', cue_word: 'same record', do: { verb: 'focus', target: 'fig:inplace#status' } }],
      alternatives: { plain: 'Then the record is cleaned up and labelled as done.' } },
      { title: 'save', about: [SC + '#save', 'code:handler#save', 'fig:saved'], beats: [
        { text: 'save writes the same record to the database,', cue_word: 'save', do: { verb: 'flow', path: [SC + '#save'], carry: { label: 'record', value: { id: 42, status: 'transformed' } } } },
        { text: 'then returns it to the caller.', cue_word: 'returns it', do: { verb: 'focus', target: 'fig:saved#caller' } }] },
      { title: 'The proposed edit', about: ['history:handler#v2', SC + '#save'], beats: [
        { text: 'The proposed edit would add a time stamp, compared here at save.', cue_word: 'compared', do: { verb: 'compare', left: SC + '#save', right: 'history:handler#v2' } },
        { text: 'Preview it in the scene. Nothing is applied.', cue_word: 'Preview', do: { verb: 'transform', target: SC, to: { props: { preview: 1 } } } }],
      alternatives: { plain: 'The edit would also write the current time into the record.' } },
      { title: 'Prepared trace', beats: [{ text: 'Nothing here ran. This is a prepared trace of one request, written for this example.' }] }
    ];
    P.forEach((p, i) => s({ op: 'narrate', id: `passage:code-${i + 1}`, ...p, ...(i === 0 ? { next: [{ text: 'Answer questions about transform()' }, { text: 'Apply the timestamp edit if you approve it', expect: { tool: 'Edit', path: 'src/request_handler.py' } }] } : {}) }));
    s({ op: 'seek', position: 0 });
    s({ op: 'pause' });
    return C.mountWorkspace(target, { store, adapter, hub: opts.hub, reveal: opts.reveal, rearmMs: opts.rearmMs, timeScale: opts.timeScale, label: 'Pure code', kicker: 'Pure code example, MOCK',
      title: 'Following a request through the code', subtitle: 'A prepared trace of request_handler.py and one proposed edit' });
  }

  // ----------------------------------------------- simulation example
  const PS = 'scene:plate';
  function simExample(target, opts = {}) {
    const store = C.createStore({ name: 'sim' });
    const script = {
      tickMs: 350,
      total: (c) => c.increments,
      frame: (c, k, total) => C.syntheticPlateFrame(c, k, total),
      replies: [{
        when: (m) => (m.refs || []).some((r) => /^(sim:plate|scene:plate|gate:plate)/.test(r.ref)),
        commands: (m, st) => {
          const p = st.objects['sim:plate'].props.params;
          return [{ op: 'say', in_reply_to: m.id, text: `You asked about the plate at mesh ${p.mesh} and ${p.increments} increments. The decision shows that configuration exactly. Its wall time stays unknown until a run of this model completes.`, refs: ['sim:plate', 'gate:plate'],
            dependsOn: { 'sim:plate': ['params.mesh', 'params.increments'] } },
          { op: 'say', text: 'This answer is scripted. The MOCK adapter does not inspect a solver.' }];
        }
      }],
      fallback: (m) => [{ op: 'say', in_reply_to: m.id, text: 'This MOCK adapter only has a scripted answer about the plate configuration. A live session would answer here.' }]
    };
    const adapter = C.createMockAdapter(store, script, opts.adapter);
    const s = (c) => store.dispatch(c, 'script');
    s({ op: 'show', id: 'sim:plate', type: 'runpreview', props: { title: 'Plate with a hole, MOCK model', place: 'The run you would start', slot: 'left', model: 'plate-with-hole' } });
    s({ op: 'show', id: 'gate:plate', type: 'decision', props: { title: 'Your decision', slot: 'left', target: 'sim:plate' } });
    s({ op: 'show', id: PS, type: 'platescene', props: { title: 'The plate', slot: 'stage', source: 'sim:plate', caption: 'plate with a round hole' } });
    s({ op: 'show', id: 'fig:held', type: 'figure', props: { title: 'Held and pulled', slot: 'stage', drawing: 'held' } });
    s({ op: 'show', id: 'fig:kirsch', type: 'figure', props: { title: 'Three times the pull', slot: 'stage', drawing: 'kirsch', caption: 'From the analytic formula for a large plate, not a solver result.' } });
    s({ op: 'show', id: 'fig:ret', type: 'figure', props: { title: 'One material update', slot: 'stage', drawing: 'ret' } });
    s({ op: 'show', id: 'fig:incr', type: 'figure', props: { title: 'A run, step by step', slot: 'stage', drawing: 'increments' } });
    const P = [
      { title: 'The model', about: [PS + '#mesh'], beats: [
        { text: 'This is a plate with a round hole, drawn as a mesh.', cue_word: 'plate', do: { verb: 'assemble', target: PS + '#mesh' } }],
      alternatives: { plain: 'A flat plate with a hole in the middle.' } },
      { title: 'Loads', about: [PS + '#supports', PS + '#loads', 'fig:held'], beats: [
        { text: 'It is held at the left edge,', cue_word: 'held', do: { verb: 'assemble', target: PS + '#supports' } },
        { text: 'and pulled at the right.', cue_word: 'pulled', do: { verb: 'assemble', target: PS + '#loads' } },
        { text: 'Like a strap held on one side and pulled on the other.', cue_word: 'strap', do: { verb: 'focus', target: 'fig:held#pull' } }] },
      { title: 'Where stress gathers', about: [PS + '#hot', 'fig:kirsch'], beats: [
        { text: 'Stress gathers at the top of the hole.', cue_word: 'top of the hole', do: { verb: 'focus', target: PS + '#hot' } },
        { text: 'About three times the pull, from the analytic formula.', cue_word: 'three times', do: { verb: 'transform', target: PS, to: { props: { on: ['t-peak'] } } } },
        { text: 'At the edge of the hole it is three times, and it falls back to the pull farther away.', cue_word: 'edge of the hole', do: { verb: 'focus', target: 'fig:kirsch#peak' } }],
      alternatives: { expand: 'Kirsch\'s formula for an infinite plate gives three times the remote stress at the top and bottom of the hole. This drawing uses that formula, so it shows what a solver should find, not what one found.' } },
      { title: 'Before a run', about: ['gate:plate', 'sim:plate'], beats: [
        { text: 'Nothing runs until you approve the exact configuration.', cue_word: 'approve', do: { verb: 'focus', target: 'gate:plate' } }] },
      { title: 'Inside the hot point', about: [PS + '#hot', 'fig:ret'], beats: [
        { text: 'Step into the hot point to see one material update.', cue_word: 'Step into', do: { verb: 'unfold', target: PS + '#hot' } },
        { text: 'First an elastic guess, the trial stress.', cue_word: 'trial stress', do: { verb: 'focus', target: PS + '#step1' } },
        { text: 'Then the yield check compares it with the yield stress.', cue_word: 'yield check', do: { verb: 'focus', target: PS + '#step2' } },
        { text: 'If it is too high, it returns to the yield surface.', cue_word: 'returns', do: { verb: 'focus', target: PS + '#step3' } },
        { text: 'That gives the updated state.', cue_word: 'updated state', do: { verb: 'focus', target: PS + '#step4' } },
        { text: 'As a picture, the guess lands outside the yield surface and comes back to it.', cue_word: 'comes back', do: { verb: 'focus', target: 'fig:ret#back' } }],
      alternatives: { plain: 'At each step the material first guesses, then checks, then corrects.' } },
      { title: 'During a run', about: ['fig:incr'], beats: [
        { text: 'While a run goes you can scroll back here or inspect an earlier increment.', do: { verb: 'focus', target: PS + '#mesh' } },
        { text: 'Neither one pauses the run.', cue_word: 'pauses', do: { verb: 'focus', target: 'fig:incr#now' } }] }
    ];
    P.forEach((p, i) => s({ op: 'narrate', id: `passage:sim-${i + 1}`, ...p }));
    s({ op: 'seek', position: 0 });
    s({ op: 'pause' });
    // The MOCK agent proposes the costly action. It cannot approve it; only the human can.
    store.dispatch({ op: 'propose', target: 'sim:plate', action: 'run', summary: 'Start the plate with a hole run?' }, 'agent');
    const ws = C.mountWorkspace(target, { store, adapter, hub: opts.hub, reveal: opts.reveal, rearmMs: opts.rearmMs, timeScale: opts.timeScale, label: 'Simulation', kicker: 'Simulation example, MOCK computation',
      title: 'A plate with a hole, before and during a run', subtitle: 'An analytic stress field behind a configuration-bound gate. No solver runs' });
    // A level 3 renderer reaction without a model call: the first increment where the hot point passes the
    // illustrative yield stress (450 MPa) opens the material update at that point, or waits behind a pill.
    const yielded = new Set();
    store.subscribe(() => {
      const st = store.peek();
      for (const id of st.execution.order) {
        const r = st.execution.runs[id]; if (yielded.has(id) || !r.frames.length) continue;
        const f = r.frames[r.frames.length - 1]; if (!(f.peak > 450)) continue;
        yielded.add(id);
        setTimeout(() => {
          try { store.dispatch({ op: 'observe', kind: 'yield', detail: `hot point passes 450 MPa at increment ${f.k}`, increment: f.k }, 'adapter'); } catch (e) { /* closed */ }
          ws.attention(`MOCK run: the hot point starts to yield at increment ${f.k}`, () => store.dispatch({ op: 'view', id: PS, props: { inside: 'mp', sub: 1 } }, 'script'));
        }, 0);
      }
    });
    return ws;
  }

  global.ClarityExamples = { codeExample, simExample, runExample: simExample };
})(typeof window !== 'undefined' ? window : globalThis);
