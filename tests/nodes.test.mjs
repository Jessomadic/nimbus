// Several computers with a model of their own work at the same time (runtime/nodes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {serverModelRows} from '../public/runtime.js';
import {localService} from '../runtime/service-status.js';
import {validateNodes} from '../runtime/node-config.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-nodes-'));process.env.NIMBUS_DATA=dir;test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const N=await import('../runtime/nodes.js');
const {defaults}=await import('../runtime/config.js');
const node=(id,change={})=>({id,name:id.toUpperCase(),enabled:true,start:'there',url:'http://127.0.0.1:1',model:'big-model',contextTokens:65536,...change});
const conf=(nodes=[],local={})=>({...structuredClone(defaults),local:{...structuredClone(defaults.local),serverName:'SERVER',model:'main-model',nodes,...local}});
const later=()=>{let open;const gate=new Promise(r=>{open=r;});return{gate,open};};
// A stand-in for localChat: it holds the slot of its node like the real one.
const bench=()=>{const running=new Map(),log=[];return{log,running,chat:(messages,o)=>o.slots.use(o.signal,async()=>{const place=o.c.local.serverName;log.push(place+':'+o.session);running.set(place,(running.get(place)||0)+1);assert.equal(running.get(place),1,'one answer at a time on '+place);
  try{await messages.wait;if(messages.fail)throw messages.fail;return{message:{content:'ok'},model:o.c.local.model};}finally{running.set(place,running.get(place)-1);}},o.session,o.priority)};};
test.beforeEach(()=>N.forgetNodes());

test('coordinator and worker work at the same time, each on its own computer, and stay there',async()=>{
  const c=conf([node('pc')]),b=bench(),a=later(),w=later();
  const first=N.nodeChat({wait:a.gate},{c,session:'run:1',main:true,priority:true},b),second=N.nodeChat({wait:w.gate},{c,session:'run:2'},b);
  await new Promise(r=>setTimeout(r,20));assert.deepEqual([b.running.get('SERVER'),b.running.get('PC')],[1,1],'both at once');
  a.open();w.open();assert.deepEqual([(await first).node,(await second).node],['SERVER','PC']);
  for(let i=0;i<3;i++){assert.equal((await N.nodeChat({},{c,session:'run:2'},b)).node,'PC');assert.equal((await N.nodeChat({},{c,session:'run:1',main:true,priority:true},b)).node,'SERVER');}
  for(const s of ['run:1','run:2'])N.releaseNode(s);
});
test('one more computer is one more entry: more tasks at once, and nobody waits while one is free',async()=>{
  const c=conf([node('pc'),node('laptop'),node('spare',{enabled:false})]),b=bench(),g=later(),runs=['run:1','run:2','run:3'].map(session=>N.nodeChat({wait:g.gate},{c,session},b));
  await new Promise(r=>setTimeout(r,20));assert.deepEqual([...b.running].filter(([,n])=>n).map(([p])=>p).sort(),['LAPTOP','PC','SERVER'],'a disabled computer is never used');
  const fourth=N.nodeChat({},{c,session:'run:4'},b);await new Promise(r=>setTimeout(r,10));assert.equal(b.log.length,3,'the fourth waits for its turn');
  g.open();await Promise.all(runs);for(const s of ['run:1','run:2','run:3'])N.releaseNode(s);await fourth;N.releaseNode('run:4');
  assert.deepEqual(N.nodeQueues(c).map(q=>[q.id,q.active,q.queued]),[['main',0,0],['pc',0,0],['laptop',0,0]]);
});
test('a task moves only when its computer is taken and another one is free; a coordinator with priority stays',async()=>{
  const c=conf([node('pc')]),b=bench(),g=later();
  await N.nodeChat({},{c,session:'run:1'},b);N.releaseNode('run:9');
  const other=N.nodeSlots('pc').use(null,()=>g.gate,'run:7');await new Promise(r=>setTimeout(r,5));
  // run:1 still has PC kept for it for some seconds, so run:7 waits; end that and let run:7 in.
  N.nodeSlots('pc').finish('run:1');await new Promise(r=>setTimeout(r,5));
  assert.equal(N.chooseNode(c,{session:'run:1'}).id,'main');assert.equal(N.chooseNode(c,{session:'run:1',priority:true}).id,'pc');
  g.open();await other;N.nodeSlots('pc').finish('run:7');assert.equal(N.chooseNode(c,{session:'run:1'}).id,'pc');N.releaseNode('run:1');
});
const rest=ms=>new Promise(r=>setTimeout(r,ms));
test('a task that waits for its turn moves as soon as another computer has nothing to do, and only one task moves',async()=>{
  const c=conf([node('pc')]),b={...bench(),every:10},server=later(),pc=later();
  const one=N.nodeChat({wait:server.gate},{c,session:'run:1',main:true},b),two=N.nodeChat({wait:pc.gate},{c,session:'run:2'},b);await rest(5);
  const seen=[],three=N.nodeChat({},{c,session:'run:3',main:true,onProgress:p=>seen.push(p.node)},b),four=N.nodeChat({},{c,session:'run:4',main:true},b);await rest(40);
  assert.deepEqual(b.log,['SERVER:run:1','PC:run:2'],'both computers are taken');
  pc.open();await two;N.releaseNode('run:2');
  const end=async(task,name)=>{const answer=await task;N.releaseNode(name);return answer.node;};
  assert.deepEqual(await Promise.all([end(three,'run:3'),end(four,'run:4')]),['PC','PC']);
  assert.equal(b.running.get('SERVER'),1,'the server is still busy with the first task');server.open();await one;N.releaseNode('run:1');
  assert.deepEqual(b.log.slice(2).sort(),['PC:run:3','PC:run:4']);
  assert.deepEqual(N.nodeQueues(c).map(q=>[q.active,q.queued]),[[0,0],[0,0]],'no place in a queue is left behind');
});
test('a waiting task does not move to a slower computer at once, never to one with too small a window, and a stop ends the wait',async()=>{
  const c=conf([node('pc',{contextTokens:98304})],{contextTokens:65536}),b=bench(),every=10;
  const answer=(speed,size)=>({every,chat:async(m,o)=>({message:{content:'ok'},tokensPerSecond:speed[o.c.local.serverName],usage:{prompt_tokens:size}})});
  await N.nodeChat([],{c,session:'run:1'},answer({PC:90,SERVER:22},20000));await N.nodeChat([],{c,session:'run:9',main:true},answer({PC:90,SERVER:22},20000));N.releaseNode('run:9');
  const g=later();N.nodeSlots('pc').finish('run:1');const other=N.nodeSlots('pc').use(null,()=>g.gate,'run:7');await rest(5);
  // While it waits at the fast computer the slow one is free: at the start it may go there, in the queue it stays.
  const block=later(),held=N.nodeSlots('main').use(null,()=>block.gate,'run:8');await rest(5);
  const waits=N.nodeChat({},{c,session:'run:1'},{...b,every});await rest(20);block.open();await held;N.nodeSlots('main').finish('run:8');await rest(50);
  assert.deepEqual(b.log,[],'it keeps its place');g.open();await other;N.nodeSlots('pc').finish('run:7');assert.equal((await waits).node,'PC');N.releaseNode('run:1');
  // 60,000 tokens do not fit into 65,536 together with an answer.
  await N.nodeChat([],{c,session:'run:2'},answer({PC:90,SERVER:22},60000));N.nodeSlots('pc').finish('run:2');
  const h=later(),busy=N.nodeSlots('pc').use(null,()=>h.gate,'run:7');await rest(5);assert.equal(N.chooseNode(c,{session:'run:2'}).id,'pc');assert.equal(N.chooseNode(c,{session:'run:3'}).id,'main');
  const stop=new AbortController(),stopped=N.nodeChat({},{c,session:'run:2',signal:stop.signal},{...b,every});await rest(20);stop.abort(new Error('Stopped by the user'));
  await assert.rejects(stopped,/Stopped by the user/);h.open();await busy;for(const n of [2,3,7])N.releaseNode('run:'+n);
});
// Both computers have been measured, with the numbers of 2026-12-25.
const SPEED={PC:[1739,88],SERVER:[139,24]};
const step=(size,cached=0)=>({chat:async(m,o)=>{const [read,write]=SPEED[o.c.local.serverName];return{message:{content:'ok'},tokensPerSecond:write,readTokensPerSecond:read,usage:{prompt_tokens:size,prompt_tokens_details:{cached_tokens:cached}}};}});
const measure=async c=>{for(const [session,main] of [['m:1',true],['m:2',false]]){await N.nodeChat([],{c,session,main},step(20000));N.releaseNode(session);}};
const take=async(id,session,options={})=>{const g=later();let done;const busy=new Promise(r=>{done=N.nodeChat({wait:g.gate},{c:options.c,session,main:id==='main'},{chat:(m,o)=>o.slots.use(null,async()=>{r();await m.wait;return{message:{}};},session)});});await busy;return async()=>{g.open();await done;N.releaseNode(session);};};
test('with measured computers the one where the next step ends sooner is chosen, whatever the role',async()=>{
  const c=conf([node('pc',{contextTokens:98304})],{contextTokens:65536}),at=(session,o={})=>N.chooseNode(c,{session,...o}).id,boss={main:true,priority:true};
  assert.equal(at('run:1',boss),'main','nothing is measured yet: the role decides');await measure(c);
  for(const o of [boss,{main:true},{}])assert.equal(at('run:1',o),'pc','20,000 tokens: 11 seconds there, more than two minutes here');
  // A worker keeps the fast one: the next worker and a reviewer start on the other at once, so both work.
  const free=await take('pc','run:7',{c});assert.equal(at('run:8'),'main');assert.equal(at('run:9',{main:true}),'main');
  // A coordinator gets the next turn there, sooner than the slow one could read its conversation.
  assert.equal(at('run:1',boss),'pc');await free();
  // Its conversation is remembered while it waits for its worker, and forgotten when the task ends.
  await N.nodeChat([],{c,session:'run:1',...boss},step(37000));N.restNode('run:1');assert.equal(at('run:1',boss),'pc');
  N.releaseNode('run:1');N.forgetNodes();
});
test('a worker waits for the short step of a coordinator, but not for another worker, and a node that sleeps is counted as such',async()=>{
  const c=conf([node('pc',{contextTokens:98304})],{contextTokens:65536}),at=(session,o={},now)=>N.chooseNode(c,{session,...o,now:now??Date.now()}).id;await measure(c);
  await N.nodeChat([],{c,session:'run:2'},step(40000));
  const g=later();let started;const running=new Promise(r=>{started=r;}),boss=N.nodeChat({},{c,session:'run:1',main:true,priority:true},{chat:(m,o)=>o.slots.use(null,async()=>{started();await g.gate;return{message:{}};},'run:1',true)});await running;
  assert.equal(at('run:2'),'pc','20 seconds of waiting, not five minutes of reading');g.open();await boss;N.releaseNode('run:1');
  const free=await take('pc','run:7',{c});assert.equal(at('run:2'),'main','a worker may keep it for long');await free();
  const late=Date.now()+6*60000;assert.equal(at('run:4',{},late),'pc','both sleep: the fast one');N.releaseNode('run:2');N.forgetNodes();
  // Its conversation was read on the server a moment ago, and the PC sleeps: loading and reading there would take longer.
  const real=Date.now;try{Date.now=()=>real()-10*60000;await measure(c);}finally{Date.now=real;}
  await N.nodeChat([],{c:conf([],{contextTokens:65536}),session:'run:3',main:true},step(40000,39000));assert.equal(at('run:3'),'main');assert.equal(at('run:5'),'pc','a new one has nothing to lose');N.releaseNode('run:3');
});
test('the measured speeds are kept for the next start, and a short prompt does not spoil them',async()=>{
  const c=conf([node('pc')]);await measure(c);await N.nodeChat([],{c,session:'run:1'},{chat:async()=>({message:{},tokensPerSecond:88,readTokensPerSecond:9,usage:{prompt_tokens:21000,prompt_tokens_details:{cached_tokens:20800}}})});N.releaseNode('run:1');
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'node-speeds.json'),'utf8'));assert.deepEqual(saved,{main:{read:139,write:24},pc:{read:1739,write:88}});
  const again=await import('../runtime/nodes.js?next-start');assert.equal(again.chooseNode(c,{session:'run:1',main:true,priority:true}).id,'pc');
  fs.writeFileSync(path.join(dir,'node-speeds.json'),'{broken');const third=await import('../runtime/nodes.js?broken-file');assert.equal(third.chooseNode(c,{session:'run:1',main:true}).id,'main','without them the role decides');
});
test('a computer that is off is skipped, rests, and is asked again later; other errors are not hidden',async()=>{
  const c=conf([node('pc')]),asked=[];const off=Object.assign(new Error('Unsloth: not reachable'),{code:'local_unreachable'});
  const chat=async(m,o)=>{asked.push(o.c.local.serverName);if(o.c.local.serverName==='PC'&&off.now!==false)throw off;return{message:{content:'ok'}};};
  assert.equal((await N.nodeChat([],{c,session:'run:1'},{chat})).node,'SERVER');assert.equal((await N.nodeChat([],{c,session:'run:2'},{chat})).node,'SERVER');
  assert.deepEqual(asked,['PC','SERVER','SERVER'],'the second task does not try it again');
  assert.equal(N.chooseNode(c,{session:'run:3',now:Date.now()+N.NODE_REST+1}).id,'pc');
  N.forgetNodes();for(const s of ['run:1','run:2'])N.releaseNode(s);
  const cut=Object.assign(new Error('planned too long'),{code:'local_truncated'});let calls=0;
  await assert.rejects(N.nodeChat([],{c,session:'run:4'},{chat:async()=>{calls++;throw cut;}}),e=>e===cut);assert.equal(calls,1);
  // With one computer only, its own error comes back as before.
  await assert.rejects(N.nodeChat([],{c:conf(),session:'run:5'},{chat:async()=>{throw off;}}),e=>e===off);
  await assert.rejects(N.nodeChat([],{c,session:'run:6'},{chat:async()=>{throw off;}}),e=>e===off);
  const stop=new AbortController();stop.abort(new Error('stopped'));let tries=0;await assert.rejects(N.nodeChat([],{c,session:'run:7',signal:stop.signal},{chat:async()=>{tries++;throw off;}}));assert.equal(tries,1,'a stopped task is not moved');
  for(let i=1;i<8;i++)N.releaseNode('run:'+i);
});
test('progress names the computer',async()=>{
  const seen=[];await N.nodeChat([],{c:conf([node('pc')]),session:'run:1',onProgress:v=>seen.push(v)},{chat:async(m,o)=>{o.onProgress({phase:'writing',tps:57});return{message:{}};}});
  assert.deepEqual(seen,[{phase:'writing',tps:57,node:'PC'}]);N.releaseNode('run:1');
});

test('a real request to a plain llama-server: its key, token count and stream; nothing of Unsloth is asked',async t=>{
  const urls=[];const server=http.createServer(async(req,res)=>{urls.push(req.url);let raw='';for await(const x of req)raw+=x;
    if(req.url==='/health')return res.end('{"status":"ok"}');
    if(req.headers.authorization!=='Bearer node-key'){res.writeHead(401);return res.end('{}');}
    if(req.url==='/tokenize')return res.end(JSON.stringify({tokens:Array(9).fill(1)}));
    if(req.url==='/v1/chat/completions'){const b=JSON.parse(raw);assert.equal(b.model,'Qwen4-big');assert.equal(b.temperature,0.7);res.setHeader('content-type','text/event-stream');res.write('data: '+JSON.stringify({choices:[{delta:{content:'ready'}}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:1}})+'\n\n');return res.end('data: [DONE]\n\n');}
    res.writeHead(404);res.end('{}');}).listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));t.after(()=>server.close());
  if(process.platform!=='win32')return t.skip('keys are protected by Windows');
  await (await import('../runtime/credentials.js')).protectToFile('node-key',path.join(dir,'credentials','node-pc.token'));
  const c=conf([node('pc',{url:'http://127.0.0.1:'+server.address().port,model:'Qwen4-big'})],{agentTemperature:0.7,baseUrl:'http://127.0.0.1:1/v1'});
  const answer=await N.nodeChat([{role:'user',content:'hi'}],{c,getConfig:()=>c,session:'run:1',tools:[{type:'function',function:{name:'read_file',description:'x',parameters:{type:'object',properties:{}}}}],onProgress(){}});
  assert.deepEqual([answer.message.content,answer.node,answer.model,answer.contextTokens],['ready','PC','Qwen4-big',65536]);
  assert.ok(urls.every(u=>['/health','/tokenize','/v1/chat/completions'].includes(u)),urls.join());N.releaseNode('run:1');
});

test('how Nimbus starts the model on this PC: cache, one guessed token, sleep, and the key is never in the command line',()=>{
  const here={id:'pc',name:'Jesse-PC',enabled:true,start:'here',port:8891,file:'C:\\m\\big-00001-of-00002.gguf',images:'C:\\m\\mmproj.gguf',model:'Qwen4',contextTokens:65536},a=N.nodeArgs(here,{idleMinutes:5}),at=k=>a[a.indexOf(k)+1];
  assert.deepEqual([at('--moe-cache-mib'),at('--spec-type'),at('--spec-draft-n-max'),at('--sleep-idle-seconds'),at('--host'),at('-c'),at('--mmproj')],['auto','draft-mtp','1','300','127.0.0.1','65536','C:\\m\\mmproj.gguf']);
  for(const never of ['-ot','--n-cpu-moe','--api-key','--api-key-file'])assert.ok(!a.includes(never),never);
  assert.ok(!N.nodeArgs({...here,images:null}).includes('--mmproj'));
});
test('a start that fails says why, and several tasks share one start',async t=>{
  const file=path.join(dir,'big.gguf');fs.writeFileSync(file,'x');const port=await new Promise(r=>{const s=http.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const here={id:'pc',name:'Jesse-PC',enabled:true,start:'here',port,file,model:'Qwen4',contextTokens:65536};
  await assert.rejects(N.ensureNode(N.nodeConfig(conf(),{...here,file:file+'.missing.gguf'}),undefined),/is missing/);
  await assert.rejects(N.ensureNode(N.nodeConfig(conf(),node('far',{url:'http://127.0.0.1:'+port})),undefined),{code:'local_unreachable'});
  if(!fs.existsSync(N.nodeProgram()))return t.skip('no llama-server on this computer');
  let started=0;const launch=()=>{started++;const child=new EventEmitter();setTimeout(()=>child.emit('exit',3),30);return child;};
  const both=await Promise.allSettled([1,2].map(()=>N.ensureNode(N.nodeConfig(conf(),here),undefined,{launch})));
  assert.equal(started,1);for(const r of both)assert.match(r.reason.message,/could not start the model \(exit code 3\)/);
});
test('the settings accept only complete entries',()=>{
  const good={id:'jesse-pc',name:'Jesse-PC',enabled:true,start:'here',port:8891,file:'C:\\m\\a.gguf',model:'Q',contextTokens:65536},ok=n=>validateNodes({local:{baseUrl:'http://127.0.0.1:18888/v1',fast:{port:18890},nodes:n}});
  ok([good,{id:'laptop',name:'Laptop',enabled:false,start:'there',url:'http://192.168.1.9:8891',model:'Q',contextTokens:32768}]);ok(undefined);
  for(const bad of [{id:'main'},{id:'A b'},{port:18888},{port:18890},{port:80},{file:'a.gguf'},{file:'C:\\m\\a.exe'},{images:'x'},{contextTokens:10},{enabled:'yes'},{name:''},{start:'x'},{start:'there'},{start:'there',url:'file:///c'},{start:'there',url:'http://u:p@h'},{draftTokens:9}])assert.throws(()=>ok([{...good,...bad}]),/local\.nodes/,JSON.stringify(bad));
  assert.throws(()=>ok([good,good]),/own short id/);assert.throws(()=>ok([good,{...good,id:'b'}]),/already used/);
});
test('every computer can be switched off by itself: it gets no work, and the others go on',async()=>{
  N.forgetNodes();const off=conf([node('pc')],{mainEnabled:false}),used=[],chat=async(m,o)=>{used.push(o.c.local.serverName);return{message:{content:'ok'},tokensPerSecond:30};};
  assert.deepEqual(N.nodeList(off).map(n=>n.id),['pc']);assert.equal(N.anyNode(off),true);
  await N.nodeChat([],{c:off,session:'run:1',main:true},{chat});await N.nodeChat([],{c:off,session:'run:1',priority:true},{chat});assert.deepEqual([...new Set(used)],['PC'],'also what prefers the main computer');
  // Switched off in the middle of a task: the next step goes to another computer.
  N.forgetNodes();used.length=0;await N.nodeChat([],{c:conf([node('pc',{enabled:false})]),session:'run:2'},{chat});await N.nodeChat([],{c:off,session:'run:2'},{chat});assert.equal(used.length,2);assert.equal(used[1],'PC');assert.notEqual(used[0],'PC');
  const none=conf([node('pc',{enabled:false})],{mainEnabled:false});assert.equal(N.anyNode(none),false);await assert.rejects(N.nodeChat([],{c:none,session:'run:3'},{chat}),{code:'local_disabled'});
  const {localAvailability}=await import('../runtime/local.js'),on=x=>({...x,local:{enabled:true,...x.local}});
  assert.equal((await localAvailability(on(off))).available,true,'the other computer counts, the main one is not asked');assert.deepEqual([(await localAvailability(on(none))).available,(await localAvailability(on(none))).code],[false,'local_disabled']);
});
test('the settings window lists every computer with its state',()=>{
  const c=conf([node('pc')],{external:true,serverIdleMinutes:5,model:'Main-Q5'}),s=localService({c,key:{configured:true,valid:true},catalog:{ok:true,models:[{id:'Main-Q5',loaded:true}]},fast:true,nodes:[{id:'pc',role:'node',name:'Qwen4',place:'Jesse-PC',contextTokens:65536,state:'asleep'}]});
  assert.equal(s.state,'connected');const html=serverModelRows(s.models);assert.match(html,/Main model · /);assert.match(html,/Works at the same time on Jesse-PC · 64K context/);assert.match(html,/Asleep/);
  assert.match(serverModelRows([{role:'main',name:'M',state:'ready'}]),/Main model for all agents/);
  // Lent to Blender: the switch is on, and the state says paused, not off. Without switches (team overview) there is nothing to press.
  const lent={id:'pc',role:'node',name:'Q',place:'PC',enabled:true,state:'off',reason:'Paused: the graphics card is used for Blender'},row=serverModelRows([lent],String,{switches:true});assert.match(row,/>Paused</);assert.match(row,/data-model-switch="pc"[^>]* checked/);assert.doesNotMatch(serverModelRows([lent]),/<input/);
});
test('a fast computer may think longer before the thought is ended; a slow one keeps the limit',async()=>{
  const c=conf([node('pc')]),given=[];const chat=async(m,o)=>{given.push([o.c.local.serverName,o.thinkingTokens]);return{message:{},tokensPerSecond:o.c.local.serverName==='PC'?80:24};};
  const ask=(session,options)=>N.nodeChat([],{c,session,...options},{chat});
  await ask('run:1');await ask('run:1');await ask('run:1',{thinkingTokens:2000});await ask('run:2',{main:true});await ask('run:2',{main:true});await ask('run:1',{think:false,thinkingTokens:undefined});
  assert.deepEqual(given,[['PC',4000],['PC',7000],['PC',4000],['SERVER',4000],['SERVER',4000],['PC',7000]]);for(const s of ['run:1','run:2'])N.releaseNode(s);
});
