'use strict';
const $=id=>document.getElementById(id),canvas=$('terminal'),ctx=canvas.getContext('2d',{alpha:false});
let worker,ready=false,media=0,frame=null,zoom=1,downloadURL=null,cartridgeName='cartridge',hasFrame=false;
let logs=[],lastCount=0,lastTime=performance.now(),busy=false;
function status(text){$('status').textContent=text;}
function error(text){$('error').textContent=text;}
function controls(){ $('insert').disabled=!ready||media!==0||busy;$('eject').disabled=!ready||media!==1||busy;$('capture').disabled=$('paste').disabled=!ready; }
function send(events){if(ready&&events.length)worker.postMessage({type:'keys',events});}
function view(){canvas.style.width=Math.round(canvas.width*zoom)+'px';canvas.style.height=Math.round(canvas.height*zoom)+'px';$('zoom').textContent=Math.round(zoom*100)+'%';}
function render(){
 if(!frame)return;
 ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels),640,480),0,0);
 $('geometry').textContent='640 × 480 · 256-color GDI';
}
function start(){
 releaseInput();if(document.pointerLockElement===canvas)document.exitPointerLock();if(worker)worker.terminate();ready=false;hasFrame=false;media=0;frame=null;busy=false;logs=[];lastCount=0;lastTime=performance.now();controls();error('');$('logs').textContent='';$('debugline').disabled=$('debugsend').disabled=true;
 ctx.fillStyle='#000';ctx.fillRect(0,0,canvas.width,canvas.height);$('light').style.background='#e1be72';
 worker=new Worker('worker.js');
 worker.onerror=e=>{ready=false;controls();error(e.message||'Worker failed to load. Serve this directory over HTTP(S).');};
 worker.onmessage=({data:d})=>{
  if(d.type==='status')status(d.message);
  else if(d.type==='ready'){ready=true;controls();}
  else if(d.type==='frame'){
   frame={pixels:d.pixels};render();
   if(!hasFrame){hasFrame=true;$('light').style.background='#71d6ba';status(canLock?'NT is running. Click the display to capture the mouse and type. Esc releases it.':'NT is running. Touch the display to point, tap to click, and drag to drag.');canvas.focus();}
  }else if(d.type==='media'){media=d.state;busy=media===2;controls();}
  else if(d.type==='error'){busy=false;controls();error(d.message);}
  else if(d.type==='stopped'){releaseInput();ready=false;$('debugline').disabled=$('debugsend').disabled=true;controls();$('light').style.background='#ff8a75';status('Emulator stopped. See diagnostics.');}
  else if(d.type==='prompt'){$('debugline').disabled=$('debugsend').disabled=!d.waiting;$('promptlabel').textContent=d.waiting?d.text:'Guest prompt (not waiting)';}
  else if(d.type==='log'){logs.push(d.text);if(logs.length>250)logs.shift();$('logs').textContent=logs.join('\n');}
  else if(d.type==='stats'){
   const now=performance.now(),rate=(d.instructions-lastCount)/(now-lastTime)/1000;lastCount=d.instructions;lastTime=now;
   $('stats').textContent=`· ${rate.toFixed(1)} MIPS · ${d.modules} modules · ${Math.round(d.instructions/1e6)}M instructions`;
  }else if(d.type==='download'){
   if(downloadURL)URL.revokeObjectURL(downloadURL);
   downloadURL=URL.createObjectURL(new Blob([d.bytes],{type:'application/zip'}));
   const a=$('save');a.href=downloadURL;a.download=cartridgeName+'-ejected.zip';a.style.display='inline-block';a.click();
  }
 };
 worker.postMessage({type:'boot'});
}
const held=new Map();let mouseButtons=0;
// iPadOS and other touch browsers don't implement pointer lock; without it, touches (and any
// attached mouse or trackpad) position the guest cursor directly under the pointer instead.
const canLock=!!canvas.requestPointerLock;
function releaseInput(){
 const events=[];for(const [code,key] of held)events.push(key[0],key[1]*2);
 held.clear();send(events);mouseButtons=0;touchID=null;if(ready)worker.postMessage({type:'mouse',dx:0,dy:0,buttons:0});
}
canvas.addEventListener('keydown',e=>{
 if(e.metaKey||(e.altKey&&e.key==='Tab'))return;
 const key=AprilKeyboard.physical[e.code];if(!key)return;
 e.preventDefault();if(!held.has(e.code)){held.set(e.code,key);send([key[0],1|key[1]*2]);}
});
canvas.addEventListener('keyup',e=>{
 const key=held.get(e.code);if(key){e.preventDefault();held.delete(e.code);send([key[0],key[1]*2]);}
});
canvas.addEventListener('blur',releaseInput);
window.addEventListener('blur',releaseInput);
canvas.addEventListener('contextmenu',e=>e.preventDefault());
function captureMouse(){
 if(!canLock||!ready||document.pointerLockElement===canvas)return;
 canvas.focus();
 try{const p=canvas.requestPointerLock();if(p&&p.catch)p.catch(e=>error(e.message));}
 catch(e){error(e.message);}
}
// Direct pointing. The guest mouse is relative, and NT doubles (per axis) any movement of more than
// 6 units, so the cursor is first "homed" to the top left corner, by a move larger than the screen,
// and then moved by deltas chosen to land on the exact target pixel.
let cursorX=0,cursorY=0,homed=false,touchID=null,target=null,moveTimer=0;
const direct=e=>e.pointerType!=='mouse'||!canLock;
function postMouse(dx,dy){worker.postMessage({type:'mouse',dx,dy,buttons:mouseButtons});}
function delta(n){return Math.abs(n)>=14?Math.trunc(n/2):Math.max(-6,Math.min(6,n));}
function moved(d){return Math.abs(d)>6?d*2:d;}
function flushMove(){
 if(moveTimer){cancelAnimationFrame(moveTimer);moveTimer=0;}
 if(!target||!ready)return;
 if(!homed){postMouse(-2048,-2048);cursorX=cursorY=0;homed=true;}
 while(cursorX!==target.x||cursorY!==target.y){
  const dx=delta(target.x-cursorX),dy=delta(target.y-cursorY);
  postMouse(dx,dy);cursorX+=moved(dx);cursorY+=moved(dy);
 }
 target=null;
}
function pointAt(e){
 const r=canvas.getBoundingClientRect();
 const clamp=(v,max)=>Math.max(0,Math.min(max,Math.floor(v)));
 target={x:clamp((e.clientX-r.left)*canvas.width/r.width,canvas.width-1),y:clamp((e.clientY-r.top)*canvas.height/r.height,canvas.height-1)};
}
canvas.addEventListener('pointerdown',e=>{
 if(!direct(e))return;
 e.preventDefault();canvas.focus();
 if(!ready||touchID!==null)return;                // additional fingers are ignored
 touchID=e.pointerId;
 try{canvas.setPointerCapture(e.pointerId);}catch{}
 homed=false;pointAt(e);flushMove();               // re-home each time, in case the guest moved its cursor
 mouseButtons=e.pointerType==='mouse'?e.buttons&7:1;postMouse(0,0);
});
canvas.addEventListener('pointermove',e=>{
 if(!direct(e)||!ready)return;
 if(touchID===null?e.pointerType==='touch':e.pointerId!==touchID)return;
 pointAt(e);if(!moveTimer)moveTimer=requestAnimationFrame(()=>{moveTimer=0;flushMove();});
});
function pointerEnd(e){
 if(e.pointerId!==touchID)return;
 touchID=null;if(!ready)return;
 if(e.type==='pointerup')pointAt(e);
 flushMove();mouseButtons=0;postMouse(0,0);
}
canvas.addEventListener('pointerup',pointerEnd);
canvas.addEventListener('pointercancel',pointerEnd);
canvas.addEventListener('pointerleave',()=>{if(touchID===null)homed=false;});
// Suppress the scrolling, zooming, text selection and emulated mouse events that touches would otherwise cause.
for(const type of ['touchstart','touchmove','touchend'])canvas.addEventListener(type,e=>{if(e.cancelable)e.preventDefault();},{passive:false});
canvas.addEventListener('mousedown',e=>{
 if(!canLock)return;
 canvas.focus();if(!ready)return;
 if(document.pointerLockElement!==canvas){
  // The first left click captures only; it must not activate a guest control.
  if(e.button===0){e.preventDefault();captureMouse();}
  return;
 }
 e.preventDefault();mouseButtons=e.buttons&7;
 worker.postMessage({type:'mouse',dx:0,dy:0,buttons:mouseButtons});
});
document.addEventListener('mouseup',e=>{if(document.pointerLockElement!==canvas||!ready)return;mouseButtons=e.buttons&7;worker.postMessage({type:'mouse',dx:0,dy:0,buttons:mouseButtons});});
document.addEventListener('mousemove',e=>{if(document.pointerLockElement!==canvas||!ready)return;worker.postMessage({type:'mouse',dx:Math.max(-2048,Math.min(2048,Math.round(e.movementX/zoom))),dy:Math.max(-2048,Math.min(2048,Math.round(e.movementY/zoom))),buttons:mouseButtons});});
document.addEventListener('pointerlockchange',()=>{releaseInput();$('capture').textContent=document.pointerLockElement===canvas?'Release mouse':'Capture mouse';});
document.addEventListener('pointerlockerror',()=>error('Mouse capture was denied. Click Capture mouse to retry.'));
if(!canLock){
 $('capture').style.display='none';
 $('hint').textContent='Touch the display to point, tap to click, and drag to drag. Close files on E: before ejecting.';
 canvas.setAttribute('aria-label','Windows NT graphical display, 640 by 480. Touch to point, tap to click, and drag to drag.');
}
$('capture').onclick=()=>{if(document.pointerLockElement===canvas)document.exitPointerLock();else captureMouse();};
$('debugform').onsubmit=e=>{e.preventDefault();worker.postMessage({type:'debug-line',line:$('debugline').value});$('debugline').value='';};
$('insert').onclick=()=>$('file').click();
$('file').onchange=async()=>{
 const file=$('file').files[0];$('file').value='';if(!file)return;
 if(file.size>32*1024*1024){error('ZIP limit is 32 MiB; contents must fit the 5 MiB cartridge.');return;}
 error('');busy=true;controls();
 try{const bytes=await file.arrayBuffer();cartridgeName=file.name.replace(/\.zip$/i,'');worker.postMessage({type:'insert',bytes},[bytes]);}
 catch(e){busy=false;controls();error(e.message);}
 canvas.focus();
};
$('eject').onclick=()=>{error('');busy=true;controls();worker.postMessage({type:'eject'});canvas.focus();};
$('restart').onclick=()=>{if(confirm('Restart NT? The fixed disk and any unejected cartridge will be discarded.'))start();};
$('paste').onclick=()=>{
 const text=$('pastebox').value.replace(/\r\n?/g,'\n');
 if(/[^\x09\x0a\x20-\x7e]/.test(text)){error('Paste supports ASCII text, tabs and newlines.');return;}
 const events=[...text].flatMap(c=>AprilKeyboard.encode(c));send(events);canvas.focus();
};
$('smaller').onclick=()=>{zoom=Math.max(.4,Math.round((zoom-.1)*10)/10);view();};
$('larger').onclick=()=>{zoom=Math.min(2,Math.round((zoom+.1)*10)/10);view();};
window.addEventListener('beforeunload',e=>{if(media){e.preventDefault();e.returnValue='';}});
if(location.protocol==='file:'){error('Serve the dist directory over HTTP(S); browsers cannot load this worker from file://.');status('A web server is required.');}else{
 // Touches on the display don't scroll, so on a touch device make sure that all of it is initially visible.
 if(!canLock||matchMedia('(pointer:coarse)').matches)zoom=Math.max(.4,Math.min(1,($('terminal-wrap').clientWidth-16)/canvas.width));
 view();start();
}
