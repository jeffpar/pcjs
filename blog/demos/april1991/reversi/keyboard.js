/* Match console-text-r3/terminal_codec.py's set-2 make/break transport. */
(function(root){
const normal={}, letters=[0x1c,0x32,0x21,0x23,0x24,0x2b,0x34,0x33,0x43,0x3b,0x42,0x4b,0x3a,0x31,0x44,0x4d,0x15,0x2d,0x1b,0x2c,0x3c,0x2a,0x1d,0x22,0x35,0x1a];
[...'abcdefghijklmnopqrstuvwxyz'].forEach((c,i)=>normal[c]=letters[i]);
[...'1234567890'].forEach((c,i)=>normal[c]=[0x16,0x1e,0x26,0x25,0x2e,0x36,0x3d,0x3e,0x46,0x45][i]);
[..."`-=[]\\;',./ "].forEach((c,i)=>normal[c]=[0x0e,0x4e,0x55,0x54,0x5b,0x5d,0x4c,0x52,0x41,0x49,0x4a,0x29][i]);
const shifted={};[...'~!@#$%^&*()_+{}|:"<>?'].forEach((c,i)=>shifted[c]="`1234567890-=[]\\;',./"[i]);
const special={Enter:[0x5a,0],Tab:[0x0d,0],Escape:[0x76,0],Backspace:[0x66,0],ArrowUp:[0x75,1],ArrowDown:[0x72,1],ArrowLeft:[0x6b,1],ArrowRight:[0x74,1],Home:[0x6c,1],End:[0x69,1],PageUp:[0x7d,1],PageDown:[0x7a,1],Insert:[0x70,1],Delete:[0x71,1]};
[5,6,4,12,3,11,131,10,1,9,120,7].forEach((n,i)=>special['F'+(i+1)]=[n,0]);
function stroke(c,ex=0,mods=[]){return [...mods.flatMap(m=>[m,1]),c,1|ex*2,c,ex*2,...[...mods].reverse().flatMap(m=>[m,0])];}
function encode(key,mods={}){
 const m=[];if(mods.ctrlKey)m.push(0x14);if(mods.altKey)m.push(0x11);
 if(special[key]){if(mods.shiftKey)m.push(0x12);return stroke(...special[key],m);}
 if(key==='\n'||key==='\r')return stroke(0x5a);
 if(key==='\t')return stroke(0x0d);
 if(key.length!==1)return [];
 if(key>='A'&&key<='Z'){key=key.toLowerCase();m.push(0x12);}
 if(shifted[key]){key=shifted[key];m.push(0x12);}
 return normal[key]===undefined?[]:stroke(normal[key],0,m);
}
const physical={};
[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].forEach((c,i)=>physical['Key'+c]=[letters[i],0]);
[...'1234567890'].forEach(c=>physical['Digit'+c]=[normal[c],0]);
for(const [c,k] of Object.entries(special))physical[c]=k;
for(const [name,c] of Object.entries({Backquote:'`',Minus:'-',Equal:'=',BracketLeft:'[',BracketRight:']',Backslash:'\\',IntlBackslash:'\\',Semicolon:';',Quote:"'",Comma:',',Period:'.',Slash:'/',Space:' '}))physical[name]=[normal[c],0];
Object.assign(physical,{ShiftLeft:[0x12,0],ShiftRight:[0x59,0],ControlLeft:[0x14,0],ControlRight:[0x14,1],AltLeft:[0x11,0],AltRight:[0x11,1],CapsLock:[0x58,0],NumLock:[0x77,0],ScrollLock:[0x7e,0],NumpadEnter:[0x5a,1],NumpadDivide:[0x4a,1],NumpadMultiply:[0x7c,0],NumpadSubtract:[0x7b,0],NumpadAdd:[0x79,0],NumpadDecimal:[0x71,0]});
[0x70,0x69,0x72,0x7a,0x6b,0x73,0x74,0x6c,0x75,0x7d].forEach((c,i)=>physical['Numpad'+i]=[c,0]);
root.AprilKeyboard={encode,physical};if(typeof module!=='undefined')module.exports=root.AprilKeyboard;
})(globalThis);
