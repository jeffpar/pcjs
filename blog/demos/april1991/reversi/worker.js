'use strict';
importScripts('emulator.js');
let vm, running=false, busy=false, lastFrame=0, lastStats=0, ejectPending=false;
let lastPrompt=null;
const emit=(type,data={})=>postMessage({type,...data});
const failure=e=>emit('error',{message:String(e.message||e)});
const error=()=>vm.UTF8ToString(vm._web_error());
async function boot(){
 emit('status',{message:'Downloading kernel and compressed boot files…'});
 const [kernel,disk]=await Promise.all(['kernel.elf','gdi-boot.zip'].map(async path=>{
  const r=await fetch(path);if(!r.ok)throw new Error(`${path}: HTTP ${r.status}`);return new Uint8Array(await r.arrayBuffer());
 }));
 vm=await createAprilNT({locateFile:p=>new URL(p,self.location.href).href,print:s=>emit('log',{text:s}),printErr:s=>emit('log',{text:s})});
 vm.FS.writeFile('/kernel.elf',kernel);vm.FS.writeFile('/gdi-boot.zip',disk);
 emit('status',{message:'Building fresh 32 MiB C: disk in memory…'});
 if(vm.ccall('web_init_zip','number',['string','string'],['/kernel.elf','/gdi-boot.zip']))throw new Error(error());
 vm.FS.unlink('/kernel.elf');vm.FS.unlink('/gdi-boot.zip');running=true;emit('ready');emit('status',{message:'Booting April 1991 NT…'});pump();
}
function frame(now){
 if(!vm._web_video_ready() || now-lastFrame<33)return;
 lastFrame=now;
 const p=vm._web_video(),pixels=vm.HEAPU8.slice(p,p+640*480*4);
 postMessage({type:'frame',width:640,height:480,pixels:pixels.buffer},[pixels.buffer]);
}
function prompt(){
 const waiting=!!vm._web_debug_waiting(),text=vm.UTF8ToString(vm._web_debug_prompt());
 const state=waiting+':'+text;
 if(state!==lastPrompt){lastPrompt=state;emit('prompt',{waiting,text});}
}
function media(){
 const state=vm._web_media_state(),result=vm._web_media_result();
 emit('media',{state,result});
 if(ejectPending&&state!==2){
  ejectPending=false;
  if(state===0&&result===0){
   const bytes=vm.FS.readFile('/cartridge-out.zip');
   postMessage({type:'download',bytes:bytes.buffer},[bytes.buffer]);
   emit('status',{message:'Cartridge ejected. ZIP is ready to save.'});
  }else failure(new Error(`Eject refused (NT status 0x${result.toString(16).padStart(8,'0')}). Return to C: and close files on E:, then retry. Cartridge retained.`));
 }
}
function pump(){
 if(!running)return;
 try{
  const begin=performance.now();
  do{const rc=vm._web_run(25000);if(rc<0){running=false;throw new Error(error());}if(rc===1)break;}while(performance.now()-begin<10);
  const now=performance.now();frame(now);prompt();
  if(now-lastStats>500){lastStats=now;media();emit('stats',{instructions:vm._web_instructions(),pc:vm._web_pc(),modules:vm._web_module_count(),palettes:vm._web_palette_count(),keys:vm._web_key_pending()});}
  setTimeout(pump,vm._web_debug_waiting()?30:0);
 }catch(e){running=false;failure(e);emit('stopped');}
}
self.onmessage=async({data:d})=>{
 try{
  if(d.type==='boot'){if(busy)return;busy=true;await boot();return;}
  if(!vm||!running)throw new Error('The emulator is not running.');
  if(d.type==='keys'){
   if(!Array.isArray(d.events)||d.events.length%2||d.events.length>16384)throw new Error('Invalid keyboard batch.');
   if(!d.events.every((v,i)=>Number.isInteger(v)&&v>=0&&v<=(i%2?3:255)))throw new Error('Invalid keyboard event.');
   if(vm._web_key_pending()+d.events.length>16384)throw new Error('Keyboard queue full; wait for typing to finish.');
   for(let i=0;i<d.events.length;i+=2)if(vm._web_key(d.events[i],d.events[i+1]))throw new Error('Keyboard event rejected.');
  }else if(d.type==='mouse'){
   if(![d.dx,d.dy,d.buttons].every(Number.isInteger)||vm._web_mouse(d.dx,d.dy,d.buttons))throw new Error('Invalid mouse event.');
  }else if(d.type==='debug-line'){
   if(typeof d.line!=='string'||!/^[\x20-\x7e]{0,254}$/.test(d.line)||vm.ccall('web_debug_line','number',['string'],[d.line]))throw new Error('Guest is not awaiting a line, or the line is too long.');
   prompt();
  }else if(d.type==='insert'){
   const bytes=new Uint8Array(d.bytes);if(bytes.length>32*1024*1024)throw new Error('ZIP limit is 32 MiB; contents must fit the 5 MiB cartridge.');
   vm.FS.writeFile('/cartridge-in.zip',bytes);
   const rc=vm.ccall('web_insert','number',['string'],['/cartridge-in.zip']);vm.FS.unlink('/cartridge-in.zip');
   if(rc)throw new Error(error());media();emit('status',{message:'Cartridge inserted as E:. Files use DOS 8.3 names.'});
  }else if(d.type==='eject'){
   if(vm._web_eject())throw new Error(error());ejectPending=true;media();emit('status',{message:'Waiting for NT to flush and dismount E:…'});
  }
 }catch(e){failure(e);if(!running)emit('stopped');}
};
