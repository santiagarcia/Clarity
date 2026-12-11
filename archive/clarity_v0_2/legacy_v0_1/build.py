"""Build dependency-free gallery and six independently runnable HTML templates."""
from pathlib import Path
import json
import zipfile

ROOT = Path(__file__).resolve().parent
SRC = ROOT / 'src'
css = (SRC / 'clarity.css').read_text()
engine = (SRC / 'clarity.js').read_text()
gallery = (SRC / 'gallery.js').read_text()
body = (SRC / 'gallery-body.html').read_text()

def page(title, body, script):
    return f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>{title}</title><style id="clarity-style">{css}</style></head><body>{body}<script id="clarity-engine">{engine}</script><script>{script}</script></body></html>'''

index = page('Clarity — HTML template library', body, gallery)
(ROOT / 'index.html').write_text(index)
(ROOT.parent / 'Clarity_HTML_Library.html').write_text(index)
(ROOT / 'templates').mkdir(exist_ok=True)
ids = ['walkthrough','compare','conversation','equation','pipeline','field']
for name in ids:
    template_body=f'''<main class="template-page"><header><a href="../index.html">Clarity / {name}</a><span class="pill">Standalone HTML</span></header><div class="template-frame"><div id="scene"></div><div class="playback"><button id="previous" aria-label="Previous step">←</button><button id="play" class="primary">Play</button><button id="next" aria-label="Next step">→</button><input id="scrub" type="range" min="0" value="0" aria-label="Playback step"><span id="status" class="standalone-status"></span><button id="restart">Reset</button></div></div><p class="small muted">Prepared local example. No AI, debugger, or solver is connected. See README for the command API.</p></main>'''
    boot='''const el=id=>document.getElementById(id);let latest;
const scene=Clarity.mount('#scene',{template:TEMPLATE,onChange:s=>{latest=s;el('status').textContent='Step '+(s.step+1)+' / '+s.steps;el('play').textContent=s.playing?'Pause':'Play';el('scrub').max=s.steps-1;el('scrub').value=s.step;el('previous').disabled=s.step===0;el('next').disabled=s.step===s.steps-1;}});window.scene=scene;
el('play').onclick=()=>latest.playing?scene.pause():scene.play();el('previous').onclick=()=>{scene.pause();scene.seek(latest.step-1);};el('next').onclick=()=>{scene.pause();scene.seek(latest.step+1);};el('scrub').oninput=e=>{scene.pause();scene.seek(Number(e.target.value));};el('restart').onclick=()=>scene.show(TEMPLATE);'''.replace('TEMPLATE',json.dumps(name))
    (ROOT/'templates'/f'{name}.html').write_text(page(f'Clarity — {name}',template_body,boot))

with zipfile.ZipFile(ROOT.parent/'Clarity_HTML_Library.zip','w',zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(ROOT.rglob('*')):
        if path.is_file() and '__pycache__' not in path.parts:
            archive.write(path,Path('clarity-html')/path.relative_to(ROOT))
print('Built gallery, six standalone templates, and source archive.')
