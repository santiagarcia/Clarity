(function(global){
  'use strict';
  const VERSION='0.1.0';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clone=v=>JSON.parse(JSON.stringify(v));
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const catalog=[
    {id:'walkthrough',name:'Code walkthrough',caption:'Follow execution',steps:5},
    {id:'compare',name:'Before & after',caption:'Inspect a change',steps:3},
    {id:'conversation',name:'Living conversation',caption:'Read at your pace',steps:5},
    {id:'equation',name:'Equation explorer',caption:'Unfold the meaning',steps:3},
    {id:'pipeline',name:'Data flow',caption:'Move and investigate',steps:4},
    {id:'field',name:'Field history',caption:'Explore an evolving field',steps:8}
  ];
  const defaults={
    walkthrough:{title:'Follow the value, one line at a time.',subtitle:'A recorded example. Select a line or use the playback controls.',code:['def transform(value):','    shifted = value + 2','    result = shifted * 3','    return result','answer = transform(4)'],input:4},
    compare:{title:'What does this change actually do?',subtitle:'Compare the behavior of two small implementations.',before:['def update(items):','    items.append("new")','    return items'],after:['def update(items):','    return [*items, "new"]'],beforeLabel:'Mutates its input',afterLabel:'Returns a new list'},
    conversation:{title:'Keep your place in the explanation.',subtitle:'Scroll back while playback continues. Select a passage to inspect it.',passages:[{text:'We begin with a list shared by two parts of the program.',plain:'Two variables point to the same list.',detail:'Both references lead to the same object. Updating that object can be visible through either reference.'},{text:'The current function appends directly to that list.',plain:'The function changes the list you gave it.',detail:'append changes the existing list. It does not create a separate list.'},{text:'The second caller therefore sees the new item too.',plain:'The other part of the program sees the change.',detail:'This follows from the shared reference. No second call to update is needed.'},{text:'Creating a fresh list changes that behavior.',plain:'A new list keeps this edit separate.',detail:'The proposed implementation copies the outer list. Nested objects may still be shared.'},{text:'Now we can check whether that matches the intended contract.',plain:'We still need to decide which behavior we want.',detail:'A behavioral difference is not automatically a bug. Tests should express the intended contract.'}]},
    equation:{title:'An equation you can question.',subtitle:'Select a term. Adjust the input and inspect a concrete example.',x:2},
    pipeline:{title:'A request, moving through the program.',subtitle:'Select an object to focus it. Drag objects to arrange the explanation.',nodes:[{id:'request',label:'Request',detail:'A request enters the application.',x:20,y:82},{id:'validate',label:'Validate',detail:'Check that required fields are present.',x:195,y:82},{id:'transform',label:'Transform',detail:'Convert the validated record to the required form.',x:370,y:82},{id:'save',label:'Save',detail:'Persist the transformed record.',x:545,y:82}]},
    field:{title:'Inspect a field as it evolves.',subtitle:'A synthetic scalar field for demonstrating live updates and replay.',selected:[9,4]}
  };
  function heading(s,label){return `<div class="scene-heading"><div><div class="eyebrow">${esc(label)}</div><h2>${esc(s.data.title)}</h2><p>${esc(s.data.subtitle)}</p></div><span class="pill"><span class="dot"></span>Interactive template</span></div>`;}
  function lines(code,active){return `<div class="code-lines">${code.map((line,i)=>`<div class="code-line ${i===active?'active':''}"><span class="line-no">${i+1}</span><span>${esc(line)}</span></div>`).join('')}</div>`;}
  function walk(s){
    const n=Number(s.data.input),a=n+2,b=a*3;
    const notes=[['Enter the function',`The argument arrives with value ${n}.`],['Create an intermediate value',`Adding 2 produces ${a}. The input remains ${n}.`],['Apply the transformation',`Multiplying ${a} by 3 produces ${b}.`],['Return the result',`The function returns ${b} to its caller.`],['Store the returned value',`The caller binds answer to ${b}.`]];
    const active=[0,1,2,3,4][s.step];
    const code=[...s.data.code]; if(code.length===5&&code[4].startsWith('answer ='))code[4]=`answer = transform(${n})`;
    return heading(s,'01 / Code walkthrough')+`<div class="scene-body two-col"><div>${lines(code,active)}<div class="scene-note">Select an execution step below. This is a prepared trace, not a connected debugger.</div><div class="scene-actions">${notes.map((_,i)=>`<button data-action="seek" data-step="${i}" aria-pressed="${i===s.step}">${i+1}</button>`).join('')}</div></div><div><div class="annotation"><h3>${notes[s.step][0]}</h3><p>${notes[s.step][1]}</p></div><div class="values"><div class="value"><span class="name">value</span><strong>${n}</strong></div>${s.step>=1?`<div class="value"><span class="name">shifted</span><strong>${a}</strong></div>`:''}${s.step>=2?`<div class="value"><span class="name">${s.step===4?'answer':'result'}</span><strong>${b}</strong></div>`:''}</div><label class="small muted">Try another input <input aria-label="Input value" type="number" min="-100" max="100" value="${n}" data-input="input" style="width:65px;padding:5px;border:1px solid var(--rule);border-radius:5px;margin-left:8px"></label></div></div>`;
  }
  function compare(s){
    const notes=['Both functions return a list containing the new item.','The first implementation also changes the caller’s original list.','The second creates a new outer list; nested objects may still be shared.'];
    return heading(s,'02 / Before & after')+`<div class="scene-body"><div class="compare-cards"><section class="compare-card original"><div class="eyebrow" style="color:var(--red)">Current implementation</div><h3>${esc(s.data.beforeLabel)}</h3><pre>${esc(s.data.before.join('\n'))}</pre></section><section class="compare-card changed"><div class="eyebrow">Proposed implementation</div><h3>${esc(s.data.afterLabel)}</h3><pre>${esc(s.data.after.join('\n'))}</pre></section></div><div class="insight"><strong>${notes[s.step]}</strong><span class="pill">Observation ${s.step+1} / 3</span></div><div class="scene-note">Illustrative behavioral comparison. No tests have been executed by this template.</div></div>`;
  }
  function conversation(s){
    const p=s.data.passages;const selected=clamp(s.selected??s.step,0,p.length-1);const item=p[selected];
    return heading(s,'03 / Living conversation')+`<div class="scene-body lyric-layout"><div><div class="lyric-scroll" role="region" aria-label="Scrollable conversation" tabindex="0">${p.map((x,i)=>`<button class="lyric ${i===s.step?'current':''} ${i===selected?'selected':''}" data-action="passage" data-step="${i}" ${i===s.step?'aria-current="step"':''}>${esc(s.reworded[i]?(x.plain||x.text):x.text)}</button>`).join('')}</div><div class="scene-actions"><button data-action="follow" aria-pressed="${s.follow}">${s.follow?'Following playback':'Return to playback'}</button><span class="small muted" style="align-self:center">Passage ${s.step+1} / ${p.length}</span></div></div><aside class="lyric-context"><div class="eyebrow">Selected passage / ${selected+1}</div><blockquote>${esc(s.reworded[selected]?(item.plain||item.text):item.text)}</blockquote><p>${esc(item.detail||'')}</p><button data-action="reword">${s.reworded[selected]?'Original wording':'Simpler wording'}</button><div class="scene-note">Wording alternatives are supplied with the template data. No AI call is made.</div></aside></div>`;
  }
  function equation(s){
    const desc=['y is the output. Its value changes when x changes.','3 is the slope: increasing x by 1 increases y by 3.','2 is the intercept: when x is 0, y is 2.'];
    const x=Number(s.data.x);return heading(s,'04 / Equation explorer')+`<div class="scene-body"><div class="formula"><button data-action="seek" data-step="0" class="${s.step===0?'active':''}" aria-label="Explain the output">y</button><span>=</span><button data-action="seek" data-step="1" class="${s.step===1?'active':''}" aria-label="Explain the slope">3x</button><span>+</span><button data-action="seek" data-step="2" class="${s.step===2?'active':''}" aria-label="Explain the intercept">2</button></div><div class="equation-description">${desc[s.step]}</div><div class="equation-example"><label for="${s.uid}-x">x = <strong>${x}</strong></label><input id="${s.uid}-x" aria-label="Value of x" type="range" min="-5" max="5" value="${x}" data-input="x"><span>y = 3(${x}) + 2 = <strong style="color:var(--teal)">${3*x+2}</strong></span></div><div class="scene-note" style="text-align:center">Term selection, input changes, and playback all update the same scene.</div></div>`;
  }
  function pipeline(s){
    const nodes=s.data.nodes;const edges=nodes.slice(0,-1).map((a,i)=>{const b=nodes[i+1];return `<path class="flow-edge ${i===s.step-1?'active':''}" d="M${a.x+125},${a.y+30} C${a.x+150},${a.y+30} ${b.x-25},${b.y+30} ${b.x},${b.y+30}" marker-end="url(#${s.uid}-arrow)"/>`;}).join('');
    const current=nodes[s.step];
    return heading(s,'05 / Data flow')+`<div class="scene-body"><div class="graph-wrap"><svg class="flow-svg" viewBox="0 0 690 225" role="group" aria-label="Interactive request pipeline"><defs><marker id="${s.uid}-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7" fill="none" stroke="#94aaa0"/></marker></defs>${edges}${nodes.map((n,i)=>`<g class="flow-node ${i===s.step?'active':''}" transform="translate(${n.x} ${n.y})" data-node="${i}" tabindex="0" role="button" aria-label="${esc(n.label)}; use arrow keys to move"><rect width="125" height="60" rx="8"/><text x="62.5" y="35" text-anchor="middle" font-size="14">${esc(n.label)}</text><text x="62.5" y="85" text-anchor="middle" font-size="10" fill="#6a747b">${String(i+1).padStart(2,'0')}</text></g>`).join('')}</svg><div class="flow-hint">Drag to arrange · select to inspect · arrow keys move a focused object</div></div><div class="insight"><strong>${esc(current.detail)}</strong><span class="pill">${esc(current.id)}</span></div></div>`;
  }
  function field(s){
    const t=s.step/7;let cells='';const selected=s.data.selected||[9,4];let val=0;
    for(let y=0;y<8;y++)for(let x=0;x<18;x++){
      const distance=((x-9)/5)**2+((y-3.5)/3)**2;const value=clamp(.12+t*.82*Math.exp(-distance)+.06*Math.sin(x*.55+t*3),0,1);if(x===selected[0]&&y===selected[1])val=value;
      const color=value>.75?`hsl(${45-(value-.75)*60} 55% ${60-value*15}%)`:`hsl(${155+value*20} ${12+value*35}% ${91-value*56}%)`;
      cells+=`<rect class="field-cell" x="${x*24+2}" y="${y*24+2}" width="23" height="23" fill="${color}" stroke="${x===selected[0]&&y===selected[1]?'#172a3e':'#fffefa'}" stroke-width="${x===selected[0]&&y===selected[1]?2:0.5}" tabindex="0" role="button" aria-label="Inspect cell ${x}, ${y}" data-action="cell" data-cell="${x},${y}"/>`;
    }
    return heading(s,'06 / Field history')+`<div class="scene-body field-layout"><div><svg class="field-svg" viewBox="0 0 435 196" role="group" aria-label="Synthetic scalar field">${cells}</svg><div class="field-legend"></div><div class="field-labels"><span>0.00 / Low</span><span>Normalized scalar</span><span>1.00 / High</span></div></div><aside><div class="eyebrow">Selected cell (${selected.join(', ')})</div><div class="field-value">${val.toFixed(3)}</div><div class="field-values">Frame <strong>${s.step+1} / 8</strong><br>Source <strong>Local analytic function</strong><br>Click a cell to inspect its value.</div><div class="scene-note">Synthetic demonstration only. This is not a finite-element result or a connected simulation.</div></aside></div>`;
  }
  const renderers={walkthrough:walk,compare,conversation,equation,pipeline,field};let nextId=0;
  function validate(id,data){
    if(!Object.hasOwn(renderers,id))throw Error('Unknown template: '+id);
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('data must be an object');
    if(id==='walkthrough'&&(!Number.isFinite(Number(data.input))||!Array.isArray(data.code)||data.code.length!==5||!data.code.every(x=>typeof x==='string')))throw Error('walkthrough requires a finite input and five code lines');
    if(id==='compare'&&(!Array.isArray(data.before)||!Array.isArray(data.after)||!data.before.every(x=>typeof x==='string')||!data.after.every(x=>typeof x==='string')))throw Error('compare requires before/after arrays of strings');
    if(id==='conversation'&&(!Array.isArray(data.passages)||!data.passages.length||!data.passages.every(p=>p&&typeof p.text==='string')))throw Error('conversation requires nonempty passages with text');
    if(id==='equation'&&!Number.isFinite(Number(data.x)))throw Error('x must be finite');
    if(id==='pipeline'&&(!Array.isArray(data.nodes)||data.nodes.length!==4||!data.nodes.every(n=>n&&typeof n.label==='string'&&Number.isFinite(n.x)&&Number.isFinite(n.y))))throw Error('pipeline requires four nodes with label, x, y');
    if(id==='field'&&(!Array.isArray(data.selected)||data.selected.length!==2||!Number.isInteger(data.selected[0])||!Number.isInteger(data.selected[1])||data.selected[0]<0||data.selected[0]>17||data.selected[1]<0||data.selected[1]>7))throw Error('selected must be an in-range [column, row]');
  }
  function mount(target,options={}){
    const root=typeof target==='string'?document.querySelector(target):target;if(!root)throw Error('Mount target not found');
    let id=options.template||'walkthrough';let data={...clone(defaults[id]||{}),...clone(options.data||{})};validate(id,data);
    let s={uid:'clarity-'+(++nextId),template:id,data,step:0,selected:null,reworded:{},follow:true};let timer=null,destroyed=false,drag=null;let interval=1800;
    const stepCount=()=>s.template==='conversation'?s.data.passages.length:catalog.find(x=>x.id===s.template).steps;
    const getState=()=>({...clone(s),playing:timer!==null,steps:stepCount()});
    const emit=()=>{if(options.onChange)options.onChange(getState());root.dispatchEvent(new CustomEvent('clarity:change',{detail:getState()}));};
    function render(){
      if(destroyed)return;
      const old=root.querySelector('.lyric-scroll'),scroll=old?old.scrollTop:0;
      const active=document.activeElement;const inputKey=active&&root.contains(active)?active.dataset.input:null;
      root.innerHTML=`<section class="clarity-scene" data-template="${s.template}">${renderers[s.template](s)}</section>`;
      const lyrics=root.querySelector('.lyric-scroll');if(lyrics){if(s.follow){const item=lyrics.querySelector('.current');lyrics.scrollTop=Math.max(0,item.offsetTop-lyrics.offsetTop-65);}else lyrics.scrollTop=scroll;}
      if(inputKey){const replacement=root.querySelector(`[data-input="${inputKey}"]`);if(replacement)replacement.focus({preventScroll:true});}
      emit();
    }
    function stop(){if(timer!==null){clearInterval(timer);timer=null;}emit();}
    function seek(step){if(!Number.isInteger(step)||step<0||step>=stepCount())throw Error('Step out of range');s.step=step;render();}
    function play(ms=1800){
      if(!Number.isFinite(ms)||ms<80)throw Error('Playback interval must be at least 80 ms');
      stop();interval=ms;if(s.step===stepCount()-1)s.step=0;
      timer=setInterval(()=>{if(s.step<stepCount()-1){s.step++;render();if(s.step===stepCount()-1)stop();}else stop();},interval);render();
    }
    function patch(changes){if(!changes||typeof changes!=='object'||Array.isArray(changes))throw Error('Patch data must be an object');const candidate={...clone(s.data),...clone(changes)};validate(s.template,candidate);s.data=candidate;s.step=clamp(s.step,0,stepCount()-1);if(s.selected!==null)s.selected=clamp(s.selected,0,stepCount()-1);render();}
    function show(template,newData={}){const candidate={...clone(defaults[template]||{}),...clone(newData)};validate(template,candidate);stop();s={uid:s.uid,template,data:candidate,step:0,selected:null,reworded:{},follow:true};render();}
    function reset(){stop();s.step=0;s.selected=null;s.reworded={};s.follow=true;render();}
    function click(e){
      const action=e.target.closest('[data-action]');const node=e.target.closest('[data-node]');
      if(node){seek(Number(node.dataset.node));return;}if(!action)return;
      const a=action.dataset.action;if(a==='seek')seek(Number(action.dataset.step));
      if(a==='passage'){s.selected=Number(action.dataset.step);s.follow=false;render();}
      if(a==='follow'){s.follow=true;s.selected=null;render();}
      if(a==='reword'){const p=s.selected??s.step;s.reworded[p]=!s.reworded[p];render();}
      if(a==='cell')patch({selected:action.dataset.cell.split(',').map(Number)});
    }
    function input(e){const key=e.target.dataset.input;if(!key)return;if(e.target.value==='')return;patch({[key]:Number(e.target.value)});}
    function keydown(e){if(e.target.closest('.lyric-scroll')&&['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key))wheel();const node=e.target.closest('[data-node]');if(!node)return;const i=Number(node.dataset.node);if(e.key==='Enter'||e.key===' '){e.preventDefault();seek(i);return;}const delta={ArrowLeft:[-10,0],ArrowRight:[10,0],ArrowUp:[0,-10],ArrowDown:[0,10]}[e.key];if(!delta)return;e.preventDefault();const n=s.data.nodes[i];n.x=clamp(n.x+delta[0],2,560);n.y=clamp(n.y+delta[1],5,145);render();root.querySelector(`[data-node="${i}"]`).focus();}
    function down(e){if(e.target.closest('.lyric-scroll'))wheel();const node=e.target.closest('[data-node]');if(!node||e.button!==0)return;const svg=root.querySelector('svg');const n=s.data.nodes[Number(node.dataset.node)];drag={i:Number(node.dataset.node),startX:e.clientX,startY:e.clientY,x:n.x,y:n.y,scale:690/svg.getBoundingClientRect().width,moved:false};root.setPointerCapture(e.pointerId);}
    function move(e){if(!drag)return;const dx=(e.clientX-drag.startX)*drag.scale,dy=(e.clientY-drag.startY)*drag.scale;if(Math.abs(dx)+Math.abs(dy)>3)drag.moved=true;if(!drag.moved)return;const n=s.data.nodes[drag.i];n.x=clamp(drag.x+dx,2,560);n.y=clamp(drag.y+dy,5,145);s.step=drag.i;render();}
    function up(e){if(!drag)return;drag=null;if(root.hasPointerCapture(e.pointerId))root.releasePointerCapture(e.pointerId);}
    function wheel(){if(s.template==='conversation'&&s.follow){s.follow=false;const button=root.querySelector('[data-action="follow"]');if(button){button.textContent='Return to playback';button.setAttribute('aria-pressed','false');}emit();}}
    const listeners={click,input,keydown,pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,wheel,touchmove:wheel};Object.entries(listeners).forEach(([name,fn])=>root.addEventListener(name,fn));
    function command(cmd){
      if(!cmd||typeof cmd!=='object'||Array.isArray(cmd))throw Error('Command must be an object');
      switch(cmd.op){case 'show':show(cmd.template,cmd.data);break;case 'patch':patch(cmd.data||{});break;case 'seek':seek(cmd.step);break;case 'play':play(cmd.interval??interval);break;case 'pause':stop();break;case 'reset':reset();break;default:throw Error('Unknown operation: '+cmd.op);}return getState();
    }
    function destroy(){if(destroyed)return;stop();destroyed=true;Object.entries(listeners).forEach(([name,fn])=>root.removeEventListener(name,fn));root.innerHTML='';}
    render();return {show,patch,seek,play,pause:stop,reset,command,getState,destroy};
  }
  global.Clarity={version:VERSION,catalog:clone(catalog),defaults:clone(defaults),mount};
})(typeof window!=='undefined'?window:globalThis);
