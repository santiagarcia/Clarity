(function(){
  'use strict';
  const byId=id=>document.getElementById(id);
  const examples={
    walkthrough:{op:'seek',step:2},compare:{op:'seek',step:1},
    conversation:{op:'seek',step:2},equation:{op:'patch',data:{x:4}},
    pipeline:{op:'seek',step:2},field:{op:'seek',step:6}
  };
  let latest=null;
  const catalog=Clarity.catalog;
  byId('catalog').innerHTML='<div class="eyebrow">Six building blocks</div>'+catalog.map((item,i)=>`<button class="template-button" data-template="${item.id}" aria-pressed="${i===0}"><span class="number">${String(i+1).padStart(2,'0')}</span><span><strong>${item.name}</strong><small>${item.caption}</small></span></button>`).join('')+'<div class="catalog-note">One visual vocabulary.<br>Small commands.<br>Local interaction.<br><br>All examples run offline.</div>';
  function update(state){
    latest=state;const item=catalog.find(x=>x.id===state.template);
    byId('template-name').textContent=item.name;
    byId('template-id').textContent='template / '+state.template;
    byId('play').textContent=state.playing?'Pause':'Play';
    byId('play').setAttribute('aria-pressed',String(state.playing));
    byId('scrub').max=state.steps-1;byId('scrub').value=state.step;
    byId('count').textContent=`Step ${state.step+1} / ${state.steps}`;
    byId('previous').disabled=state.step===0;byId('next').disabled=state.step===state.steps-1;
    document.querySelectorAll('[data-template]').forEach(b=>{if(b.tagName==='BUTTON')b.setAttribute('aria-pressed',String(b.dataset.template===state.template));});
    byId('command-preview').textContent=JSON.stringify(examples[state.template]);
  }
  const scene=Clarity.mount('#scene',{template:'walkthrough',onChange:update});window.scene=scene;
  byId('catalog').addEventListener('click',e=>{const b=e.target.closest('[data-template]');if(!b)return;scene.show(b.dataset.template);byId('command-input').value=JSON.stringify(examples[b.dataset.template],null,2);byId('command-output').textContent='';});
  byId('play').onclick=()=>latest.playing?scene.pause():scene.play();
  byId('previous').onclick=()=>{scene.pause();scene.seek(latest.step-1);};
  byId('next').onclick=()=>{scene.pause();scene.seek(latest.step+1);};
  byId('scrub').oninput=e=>{scene.pause();scene.seek(Number(e.target.value));};
  byId('reset').onclick=()=>scene.show(latest.template);
  byId('run-example').onclick=()=>{scene.pause();scene.command(examples[latest.template]);};
  byId('command-input').value=JSON.stringify(examples.walkthrough,null,2);
  byId('execute-command').onclick=()=>{try{const state=scene.command(JSON.parse(byId('command-input').value));byId('command-output').textContent=`Applied · ${state.template} · step ${state.step+1}`;byId('command-output').className='';}catch(error){byId('command-output').textContent=error.message;byId('command-output').className='error-message';}};
  function download(name,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
  byId('export-data').onclick=()=>download('clarity-scene.json',JSON.stringify(scene.getState(),null,2),'application/json');
  byId('export-template').onclick=()=>{
    const state=scene.getState();
    const css=document.getElementById('clarity-style').textContent;
    const js=document.getElementById('clarity-engine').textContent;
    // Escape script terminators in embedded user-provided data.
    const safe=JSON.stringify({template:state.template,data:state.data,step:state.step}).replace(/</g,'\\u003c');
    const boot=`const saved=${safe};const scene=Clarity.mount('#scene',{template:saved.template,data:saved.data,onChange:s=>{document.getElementById('status').textContent='Step '+(s.step+1)+' / '+s.steps;document.getElementById('play').textContent=s.playing?'Pause':'Play';}});window.scene=scene;scene.seek(saved.step);document.getElementById('play').onclick=()=>scene.getState().playing?scene.pause():scene.play();document.getElementById('restart').onclick=()=>scene.reset();`;
    const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clarity — '+state.template+'</title><style>'+css+'</style></head><body><main class="template-page"><header><a href="#">Clarity / '+state.template+'</a><span class="pill">Standalone HTML</span></header><div class="template-frame"><div id="scene"></div><div class="playback"><button id="play">Play</button><button id="restart">Restart</button><span id="status" class="standalone-status"></span></div></div><p class="small muted">Illustrative local data. No AI, debugger, or solver is connected.</p></main><script>'+js+'<\/script><script>'+boot+'<\/script></body></html>';
    download('clarity-'+state.template+'.html',html,'text/html');
  };
})();
