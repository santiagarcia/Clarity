/* Two example workspaces for Clarity v0.2.1.
 * Everything an "agent" says here comes from this file through the MOCK adapter. Nothing is executed.
 */
(function (global) {
  'use strict';
  const C = global.Clarity;

  // ------------------------------------------------ pure code example
  const HANDLER_V2 = [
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
    '    rec.ts = now()',
    '    return rec',
    '',
    'def save(rec):',
    '    db.write(rec)',
    '    return rec'
  ];

  function codeExample(target, opts = {}) {
    const store = C.createStore({ name: 'code' });
    const script = {
      replies: [{
        when: (m) => m.refs.some((r) => /^(code:handler#transform|history:handler#v2)$/.test(r.ref)),
        commands: (m) => [
          { op: 'say', text: `You asked about ${m.refs.map((r) => r.label).join(' and ')}. In v2 one line was added to transform(), rec.ts = now(), so every saved record shows when it was processed.`,
            refs: ['code:handler#transform', 'history:handler#v2'], cue: { 'code:handler': { line: 15, note: 'added in v2' } },
            alternatives: { plain: 'The change adds one line that writes the current time into the record.', expand: 'Before v2 a saved record had no time on it. Line 15 now sets rec.ts. Nothing else in transform() changed, and validate() and save() are untouched, as the diff of v2 shows.' } },
          { op: 'say', text: 'This answer comes from the example script. A live session would answer from its actual edit history.' },
          { op: 'select', ids: ['history:handler#v2'] }
        ]
      }],
      fallback: (m) => [{ op: 'say', text: m.refs.length
        ? `Your message arrived with ${m.refs.length} reference${m.refs.length > 1 ? 's' : ''}, ${m.refs.map((r) => r.ref).join(', ')}. This MOCK adapter only has a scripted answer for transform() and its v2 change. A live session would answer here.`
        : 'Your message arrived with no reference attached. Select a function or a step on the canvas first, then ask. This MOCK adapter only has scripted answers.' }]
    };
    const adapter = C.createMockAdapter(store, script, opts.adapter);
    const s = (c) => store.dispatch(c, 'script');
    s({ op: 'show', id: 'flow:request', type: 'flow', props: { title: 'One request, step by step', wide: true, caption: 'request pipeline',
      nodes: [{ id: 'request', label: 'request', x: 10, y: 80 }, { id: 'validate', label: 'validate', x: 190, y: 20 }, { id: 'transform', label: 'transform', x: 370, y: 80 }, { id: 'save', label: 'save', x: 555, y: 20 }],
      edges: [['request', 'validate'], ['validate', 'transform'], ['transform', 'save']] } });
    s({ op: 'show', id: 'code:handler', type: 'code', props: { title: 'request_handler.py', path: 'request_handler.py', lines: HANDLER_V2, added: [15],
      symbols: { handle_request: { label: 'handle_request()', from: 1, to: 5 }, validate: { label: 'validate()', from: 7, to: 10 }, transform: { label: 'transform()', from: 12, to: 16 }, save: { label: 'save()', from: 18, to: 20 } },
      note: 'Select a function name to attach it to your next message. Line 15 is the change made in v2.' } });
    s({ op: 'show', id: 'history:handler', type: 'history', props: { title: 'Change history', artifact: 'request_handler.py', versions: [
      { v: 'v1', status: 'applied', by: 'you', summary: 'Validate, transform and save a request', diff: [[' ', 'def transform(rec):'], [' ', '    rec.data = normalize(rec.data)'], [' ', '    rec.status = "transformed"'], [' ', '    return rec']] },
      { v: 'v2', status: 'applied', by: 'agent (example script)', summary: 'Add a timestamp in transform()', diff: [[' ', 'def transform(rec):'], [' ', '    rec.data = normalize(rec.data)'], [' ', '    rec.status = "transformed"'], ['+', '    rec.ts = now()'], [' ', '    return rec']] }
    ] } });
    const P = [
      ['A request with id 42 enters handle_request.', { 'code:handler': { line: 1 }, 'flow:request': { node: 'request', value: { id: 42, data: 'foo' } } }, ['code:handler#handle_request', 'flow:request#request'],
        { plain: 'One request comes in. Its id is 42.' }],
      ['validate checks the id and builds a Record marked valid.', { 'code:handler': { line: 10 }, 'flow:request': { node: 'validate', edge: ['request', 'validate'], value: { id: 42, status: 'valid', data: 'foo' } } }, ['code:handler#validate', 'flow:request#validate'],
        { plain: 'First the program makes sure the request has an id.', expand: 'If req.id were empty, line 9 would raise ValueError and nothing after it would run. Here the id is 42, so a Record is built with status valid and the same data.' }],
      ['transform normalizes the data and marks the record transformed.', { 'code:handler': { line: 14 }, 'flow:request': { node: 'transform', edge: ['validate', 'transform'], value: { id: 42, status: 'transformed', data: 'foo' } } }, ['code:handler#transform', 'flow:request#transform'],
        { plain: 'Then the record is cleaned up and labelled as done.' }],
      ['It now also stamps the time. That one line is the change made in v2.', { 'code:handler': { line: 15, note: 'added in v2' }, 'flow:request': { node: 'transform', value: { id: 42, status: 'transformed', data: 'foo', ts: '<now>' } } }, ['code:handler#transform', 'history:handler#v2'],
        { plain: 'New in v2, the record also gets the current time.', expand: 'transform() mutates the record it receives and returns the same object, so the time is visible to save() and to the caller. Whether mutating the input is intended is a question this trace cannot answer.' }],
      ['save writes the record to the database and returns it.', { 'code:handler': { line: 19 }, 'flow:request': { node: 'save', edge: ['transform', 'save'], value: { id: 42, status: 'transformed', data: 'foo', ts: '<now>' } } }, ['code:handler#save', 'flow:request#save'], null],
      ['Nothing here ran. This is a prepared trace of one request, written for this example.', null, [], null]
    ];
    P.forEach(([text, cue, refs, alternatives], i) => s({ op: 'say', id: `passage:code-${i + 1}`, text, cue, refs, alternatives }));
    s({ op: 'seek', position: 0 });
    const ws = C.mountWorkspace(target, { store, adapter, hub: opts.hub, reveal: opts.reveal, rearmMs: opts.rearmMs, label: 'Pure code', kicker: 'Pure code example', title: 'Following a request through the code', subtitle: 'A prepared trace and change history of request_handler.py', playbackMs: opts.playbackMs });
    return ws;
  }

  // ----------------------------------------------- run preview example
  function runExample(target, opts = {}) {
    const store = C.createStore({ name: 'run' });
    const script = {
      tickMs: 350,
      total: (c) => c.increments,
      frame: (c, k, total) => C.syntheticPlateFrame(c, k, total),
      replies: [{
        when: (m) => m.refs.some((r) => r.ref.startsWith('sim:plate')),
        commands: (m, st) => {
          const o = st.objects['sim:plate']; const p = o.props.params;
          return [{ op: 'say', text: `You asked about the plate at ${p.mesh} elements per edge and ${p.increments} increments. The decision shows that configuration exactly. Its wall time stays unknown until a run of this model completes.`, refs: ['sim:plate', 'gate:plate'],
            dependsOn: { 'sim:plate': ['params.mesh', 'params.increments'] } },
            { op: 'say', text: 'This answer is scripted. The MOCK adapter does not inspect a solver.' }];
        }
      }],
      fallback: (m) => [{ op: 'say', text: `Your message arrived with ${m.refs.length} reference${m.refs.length === 1 ? '' : 's'}. This MOCK adapter only has a scripted answer about the plate configuration. A live session would answer here.` }]
    };
    const adapter = C.createMockAdapter(store, script, opts.adapter);
    const s = (c) => store.dispatch(c, 'script');
    s({ op: 'show', id: 'sim:plate', type: 'runpreview', props: { title: 'Plate with a hole, pulled at both ends', model: 'plate-with-hole' } });
    s({ op: 'show', id: 'gate:plate', type: 'decision', props: { title: 'Your decision', target: 'sim:plate' } });
    const P = [
      ['This model is a plate with a round hole, pulled from both ends.', ['sim:plate'], { plain: 'A flat plate with a hole in the middle is stretched.' }],
      ['Before anything runs, the exact configuration and what it may cost are shown in the decision beside the model.', ['gate:plate'], null],
      ['Wall time is unknown until a run of this model has finished, so a smaller trial is offered first.', ['gate:plate'],
        { expand: 'A trial with fewer elements and five increments finishes quickly. Its measured time becomes the evidence for estimating the full run, under a stated scaling assumption. Here the "measurement" is the MOCK timer, so it only demonstrates the flow.' }],
      ['Nothing starts until you answer. Changing a material setting withdraws an approval and asks again.', ['sim:plate'], null],
      ['While a run is going you can scroll back here or inspect an earlier increment. Neither one pauses the run.', [], null]
    ];
    P.forEach(([text, refs, alternatives], i) => s({ op: 'say', id: `passage:run-${i + 1}`, text, refs, alternatives }));
    s({ op: 'seek', position: 0 });
    // The agent proposes the costly action. It cannot approve it; only the human can.
    store.dispatch({ op: 'propose', target: 'sim:plate', action: 'run', summary: 'Start the plate with a hole run?' }, 'agent');
    return C.mountWorkspace(target, { store, adapter, hub: opts.hub, reveal: opts.reveal, rearmMs: opts.rearmMs, label: 'Run preview', kicker: 'Run preview example, MOCK computation', title: 'Before a costly run, a decision', subtitle: 'A synthetic plate model behind a configuration-bound gate', playbackMs: opts.playbackMs });
  }

  global.ClarityExamples = { codeExample, runExample };
})(typeof window !== 'undefined' ? window : globalThis);
