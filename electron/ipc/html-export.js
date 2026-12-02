import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { createHash, randomUUID } from 'node:crypto'
import { sanitizeCaptionHtml } from '../../src/lib/richCaption.js'

const HIGHLIGHT_COLOR = '#F79646'
const MOVE_MS = 900
const ARRIVE_HOLD_MS = 1300

// Blur is privacy-sensitive -- unlike the highlight box, it must be baked into the actual
// pixels (same technique as the docx export), not left as a removable CSS overlay someone
// could strip via devtools once the file is out in the wild.
async function bakeBlur(srcPath, annotations) {
  const meta = await sharp(srcPath).metadata()
  const w = meta.width, h = meta.height
  const composites = []
  for (const b of annotations.filter((a) => a.type === 'blur')) {
    const x = Math.max(0, Math.round(Math.min(b.x1, b.x2) * w))
    const y = Math.max(0, Math.round(Math.min(b.y1, b.y2) * h))
    const bw = Math.min(w - x, Math.round(Math.abs(b.x2 - b.x1) * w))
    const bh = Math.min(h - y, Math.round(Math.abs(b.y2 - b.y1) * h))
    if (bw < 1 || bh < 1) continue
    const region = await sharp(srcPath).extract({ left: x, top: y, width: bw, height: bh }).blur(15).toBuffer()
    composites.push({ input: region, left: x, top: y })
  }
  let pipeline = sharp(srcPath)
  if (composites.length) pipeline = pipeline.composite(composites)
  return pipeline.png().toBuffer()
}

// Classic arrow-pointer glyph -- NOT a literal mouse-device icon. Hotspot (the point real
// clicks land on) is the tip near the path's top-left, which is what the CSS below aligns to
// the click coordinate.
const CURSOR_SVG =
  '<svg width="26" height="26" viewBox="0 0 26 26">' +
  '<path d="M4 2 L4 21 L9 16.5 L12.5 24 L16 22.5 L12.5 15 L20 15 Z" ' +
  'fill="#ffffff" stroke="#1c1f26" stroke-width="1.4" stroke-linejoin="round"/></svg>'

function pageCss() {
  return [
    ':root{--bg:#16181d;--panel:#1c1f26;--panel2:#232732;--border:#2c313d;--accent:#007aff;',
    '--accent-h:#0a63c9;--text-hi:#f2f4f8;--text-mid:#aab0bd;--text-dim:#6b7280;--highlight:#F79646;}',
    '*{box-sizing:border-box;}',
    'html,body{height:100%;margin:0;background:var(--bg);color:var(--text-hi);',
    "font-family:'Segoe UI',system-ui,sans-serif;overflow:hidden;}",
    '#app{display:flex;flex-direction:column;height:100%;}',
    'header{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;border-bottom:1px solid var(--border);flex-shrink:0;}',
    '#hdr-title{font-weight:600;}',
    '#hdr-counter{color:var(--text-mid);font-size:13px;}',
    '#stage-container{position:relative;flex:1;min-height:0;margin:16px;margin-bottom:8px;border-radius:16px;',
    'background:#0d0f13;border:1px solid var(--border);overflow:hidden;display:flex;align-items:center;justify-content:center;}',
    '.stage{position:absolute;left:0;top:0;transform-origin:0 0;}',
    '.stage img{display:block;width:100%;height:100%;user-select:none;}',
    '.border-overlay{position:absolute;inset:0;border:2px solid #9aa0ab;pointer-events:none;}',
    '.ann-box{position:absolute;box-sizing:border-box;}',
    '.ann-blur{position:absolute;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);background:rgba(255,255,255,0.01);}',
    '.cursor{position:absolute;width:26px;height:26px;pointer-events:none;z-index:5;',
    'filter:drop-shadow(0 2px 4px rgba(0,0,0,.5));}',
    '.cursor .halo{position:absolute;left:6px;top:6px;width:34px;height:34px;margin-left:-17px;margin-top:-17px;',
    'border-radius:50%;background:radial-gradient(circle, rgba(247,150,70,0.55) 0%, rgba(247,150,70,0.15) 60%, rgba(247,150,70,0) 75%);',
    'animation:sop-pulse 1.4s ease-in-out infinite;}',
    '.cursor .ripple{position:absolute;left:6px;top:6px;width:10px;height:10px;margin-left:-5px;margin-top:-5px;',
    'border-radius:50%;border:2px solid var(--highlight);animation:sop-ripple 0.7s ease-out;}',
    '@keyframes sop-pulse{0%,100%{transform:scale(0.85);opacity:0.85;}50%{transform:scale(1.15);opacity:1;}}',
    '@keyframes sop-ripple{from{opacity:1;transform:scale(0.5);}to{opacity:0;transform:scale(3);}}',
    '#caption{padding:0 24px 8px;text-align:center;font-size:13px;color:var(--text-mid);',
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0;}',
    '#controls{display:flex;align-items:center;justify-content:center;gap:12px;padding:16px 20px;flex-shrink:0;}',
    'button{font-family:inherit;font-size:13px;border:none;border-radius:999px;padding:9px 16px;cursor:pointer;',
    'background:var(--panel2);color:var(--text-hi);transition:background .15s;}',
    'button:hover{background:var(--border);}',
    'button:disabled{opacity:.3;cursor:default;}',
    '#btn-play{background:var(--accent);color:#fff;font-weight:600;padding:10px 20px;}',
    '#btn-play:hover{background:var(--accent-h);}',
  ].join('')
}

// Everything below runs standalone in a plain browser (no bundler, no modules) -- string
// concatenation throughout, deliberately, so nothing here ever needs a template-literal
// backtick that could collide with the outer Node template this gets embedded into.
function pageJs() {
  return [
    "(function(){",
    "var dataEl = document.getElementById('sop-data');",
    "var DATA = JSON.parse(dataEl.textContent);",
    "var META = DATA.meta || {}; var STEPS = DATA.steps || [];",
    "var MOVE_MS = " + MOVE_MS + ", ARRIVE_HOLD_MS = " + ARRIVE_HOLD_MS + ";",
    "var HIGHLIGHT = '" + HIGHLIGHT_COLOR + "';",
    "var CURSOR_SVG = " + JSON.stringify(CURSOR_SVG) + ";",
    "var index = 0, playing = false, arrived = false;",
    "var nat = {w:0,h:0}; var view = {scale:1,tx:0,ty:0};",
    "var lastTarget = {nx:0.5, ny:0.5}; var timers = []; var cursorEl = null;",
    "var container = document.getElementById('stage-container');",
    "var stage = document.getElementById('stage');",
    "var captionEl = document.getElementById('caption');",
    "var counterEl = document.getElementById('hdr-counter');",
    "var titleEl = document.getElementById('hdr-title');",
    "var btnPrev = document.getElementById('btn-prev');",
    "var btnNext = document.getElementById('btn-next');",
    "var btnPlay = document.getElementById('btn-play');",
    "titleEl.textContent = ((META.less||'') + ' ' + (META.demo||'')).trim() + (META.title ? ' — ' + META.title : '');",

    "function clearTimers(){ timers.forEach(clearTimeout); timers = []; }",
    "function after(ms, fn){ var t = setTimeout(fn, ms); timers.push(t); return t; }",

    "function targetFor(step){",
    "  var box = null;",
    "  (step.annotations||[]).some(function(a){ if(a.type==='box'){ box=a; return true; } return false; });",
    "  if (!box) return {nx:0.5, ny:0.5};",
    "  return { nx: (box.x1+box.x2)/2, ny: (box.y1+box.y2)/2 };",
    "}",

    "function fit(){",
    "  var w = nat.w, h = nat.h; if (!w || !h) return;",
    "  var cw = container.clientWidth, ch = container.clientHeight; if (cw<10||ch<10) return;",
    "  var scale = Math.min((cw-48)/w, (ch-48)/h, 4);",
    "  view = { scale: scale, tx: (cw - w*scale)/2, ty: (ch - h*scale)/2 };",
    "  stage.style.transform = 'translate(' + view.tx + 'px,' + view.ty + 'px) scale(' + view.scale + ')';",
    "}",
    "window.addEventListener('resize', fit);",

    "function pctStyle(a){",
    "  var x1 = Math.min(a.x1,a.x2), y1 = Math.min(a.y1,a.y2);",
    "  var w = Math.abs(a.x2-a.x1), h = Math.abs(a.y2-a.y1);",
    "  return 'left:'+(x1*100)+'%;top:'+(y1*100)+'%;width:'+(w*100)+'%;height:'+(h*100)+'%;';",
    "}",

    "function setCursorPos(t, animate){",
    "  if (!cursorEl) return;",
    "  cursorEl.style.transition = animate ? ('left '+MOVE_MS+'ms ease-in-out, top '+MOVE_MS+'ms ease-in-out') : 'none';",
    "  cursorEl.style.left = (t.nx*100)+'%'; cursorEl.style.top = (t.ny*100)+'%';",
    "}",

    "function showRipple(){",
    "  var r = document.createElement('span'); r.className = 'ripple';",
    "  cursorEl.appendChild(r); setTimeout(function(){ r.remove(); }, 700);",
    "}",

    "function renderStep(){",
    "  clearTimers(); arrived = false; stage.innerHTML = '';",
    "  var step = STEPS[index];",
    "  counterEl.textContent = (index+1) + ' / ' + STEPS.length;",
    "  btnPrev.disabled = index===0; btnNext.disabled = index>=STEPS.length-1;",
    "  if (!step) return;",
    "  stage.className = 'stage';",
    "  captionEl.innerHTML = step.caption || '';", // caption is our own controlled <b>/<u>/<i>/<span> markup, safe to render directly
    "  var img = document.createElement('img'); img.draggable = false; img.src = step.imgData;",
    "  img.onload = function(){ nat = { w: img.naturalWidth, h: img.naturalHeight }; stage.style.width = nat.w+'px'; stage.style.height = nat.h+'px'; fit(); };",
    "  stage.appendChild(img);",
    "  if (step.border){ var b = document.createElement('div'); b.className = 'border-overlay'; stage.appendChild(b); }",
    "  (step.annotations||[]).forEach(function(a){",
    "    var el = document.createElement('div');",
    "    el.setAttribute('style', 'position:absolute;box-sizing:border-box;' + pctStyle(a));",
    "    if (a.type==='box'){ el.className = 'ann-box'; el.style.border = '3px solid ' + (a.color||HIGHLIGHT); }",
    "    else { el.className = 'ann-blur'; }",
    "    stage.appendChild(el);",
    "  });",
    "  cursorEl = document.createElement('div'); cursorEl.className = 'cursor';",
    "  cursorEl.innerHTML = CURSOR_SVG + '<span class=\"halo\"></span>';",
    "  stage.appendChild(cursorEl);",
    "  var target = targetFor(step);",
    "  setCursorPos(step.pointerFrom || lastTarget, false);",
    "  after(150, function(){ setCursorPos(target, true); });",
    "  after(150+MOVE_MS, function(){ arrived = true; lastTarget = target; showRipple(); if (playing) after(ARRIVE_HOLD_MS, goNext); });",
    "}",

    "function goNext(){ if (index+1 < STEPS.length){ index+=1; renderStep(); } else { playing=false; updatePlayBtn(); } }",
    "function goPrev(){ clearTimers(); index = Math.max(0, index-1); renderStep(); }",
    "function updatePlayBtn(){ btnPlay.textContent = playing ? '⏸ Pause' : '▶ Play'; }",
    "function togglePlay(){",
    "  if (playing){ clearTimers(); playing=false; updatePlayBtn(); return; }",
    "  playing = true; updatePlayBtn();",
    "  if (index >= STEPS.length-1){ index=0; renderStep(); return; }",
    "  if (arrived) after(ARRIVE_HOLD_MS, goNext);",
    "}",
    "btnPrev.onclick = goPrev; btnNext.onclick = goNext; btnPlay.onclick = togglePlay;",

    "renderStep();",
    "})();",
  ].join('\n')
}

function htmlShell(meta) {
  const title = `${meta.less || ''} ${meta.demo || ''}`.trim() || 'SOP Studio Steps'
  const css = pageCss()
  const script = pageJs()
  const hash = (value) => createHash('sha256').update(value).digest('base64')
  const beforeData = [
    '<!DOCTYPE html>',
    '<html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'sha256-${hash(css)}'; script-src 'sha256-${hash(script)}'; object-src 'none'; base-uri 'none'">`,
    `<title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</title>`,
    `<style>${css}</style>`,
    '</head><body>',
    '<div id="app">',
    '<header><div id="hdr-title"></div><div id="hdr-counter"></div></header>',
    '<div id="stage-container"><div class="stage" id="stage"></div></div>',
    '<div id="caption"></div>',
    '<div id="controls">',
    '<button id="btn-prev">⏮ Prev</button>',
    '<button id="btn-play">▶ Play</button>',
    '<button id="btn-next">Next ⏭</button>',
    '</div></div>',
    '<script id="sop-data" type="application/json">',
  ].join('\n')
  const afterData = [
    '</' + 'script>',
    `<script>${script}</` + 'script>',
    '</body></html>',
  ].join('\n')
  return { beforeData, afterData }
}

export async function exportHtml(outPath, { meta, steps }) {
  let finalPath = outPath
  let counter = 1
  const { dir, name, ext } = path.parse(outPath)
  while (await fs.access(finalPath).then(() => true).catch(() => false)) {
    finalPath = path.join(dir, `${name} (${counter})${ext}`)
    counter += 1
  }

  const tempPath = path.join(dir, `.${name}-${randomUUID()}.tmp`)
  const file = await fs.open(tempPath, 'wx')
  try {
    const { beforeData, afterData } = htmlShell(meta)
    await file.writeFile(beforeData + JSON.stringify({ meta }).replace(/</g, '\\u003c').slice(0, -1) + ',"steps":[')
    let first = true
    // Process one screenshot at a time so long projects do not retain every base64 image.
    for (const s of steps) {
      if (s.type !== 'image' || !s.imgPath) continue
      const buffer = await bakeBlur(s.imgPath, s.annotations || [])
      const step = {
        type: 'image',
        caption: sanitizeCaptionHtml(s.caption || ''),
        imgData: `data:image/png;base64,${buffer.toString('base64')}`,
        annotations: (s.annotations || []).filter((a) => a.type === 'box'),
        border: !!s.border,
        pointerFrom: s.pointerFrom || null,
      }
      await file.writeFile((first ? '' : ',') + JSON.stringify(step).replace(/</g, '\\u003c'))
      first = false
    }
    await file.writeFile(']}' + afterData)
  } catch (error) {
    await file.close()
    await fs.unlink(tempPath).catch(() => {})
    throw error
  }
  await file.close()
  try { await fs.rename(tempPath, finalPath) }
  catch (error) { await fs.unlink(tempPath).catch(() => {}); throw error }
  return finalPath
}
