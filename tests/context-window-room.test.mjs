import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {defaults} from '../runtime/config.js';
import {localChat} from '../runtime/local.js';
import {localBrief} from '../runtime/prompts.js';
import {partialAnswer,cutoffMessages,isCutoffNotice,isCutThought} from '../runtime/local-cutoff.js';
import {fitInferenceMessages,compactConnectorTools,foldConnectorTools,inferenceView} from '../runtime/inference-context.js';

const read=(id,path,size)=>[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'read_file',arguments:JSON.stringify({path})}}]},
  {role:'tool',tool_call_id:id,content:JSON.stringify({path,content:(path+' ').repeat(Math.ceil(size/(path.length+1)))})}];

test('the newest tool result is shortened, never dropped, so the model does not ask for it again',()=>{
  const messages=[{role:'user',content:'Follow the instructions file.'},...read('a','instructions.md',3000),...read('b','lumos.js',80000)];
  const view=fitInferenceMessages(messages,{maxChars:9000,maxToolChars:24000});
  assert.ok(JSON.stringify(view).length<=9000);
  const last=view.at(-1);assert.equal(last.role,'tool');assert.equal(last.tool_call_id,'b');
  const shown=JSON.parse(last.content);assert.equal(shown.truncated,true);assert.match(shown.preview,/lumos\.js/);
  // Several results at once share the room.
  const pair=[{role:'user',content:'Go.'},{role:'assistant',content:null,tool_calls:['x','y'].map(id=>({id,type:'function',function:{name:'read_file',arguments:'{}'}}))},
    ...['x','y'].map(id=>({role:'tool',tool_call_id:id,content:JSON.stringify({content:id.repeat(20000)})}))];
  const both=fitInferenceMessages(pair,{maxChars:6000,maxToolChars:24000});
  assert.deepEqual(both.filter(m=>m.role==='tool').map(m=>m.tool_call_id),['x','y']);assert.ok(JSON.stringify(both).length<=6000);
});

test('connector tools are sent short; names, types, choices and required fields stay',()=>{
  const own={type:'function',function:{name:'read_file',description:'D'.repeat(900),parameters:{type:'object'}}};
  const connector={type:'function',function:{name:'mcp__github__issue_write',description:'Write an issue.\n'+'Long. '.repeat(300),parameters:{type:'object',required:['description'],
    properties:{description:{type:'string',description:'X'.repeat(900)},title:{type:'string'},state:{type:'string',enum:['open','closed'],description:'State'}}}}};
  const before=JSON.stringify(connector),[a,b]=compactConnectorTools([own,connector]);
  assert.equal(a,own);assert.equal(JSON.stringify(connector),before);assert.equal(b.function.description,'Write an issue.');
  const p=b.function.parameters;assert.deepEqual(p.required,['description']);assert.deepEqual(Object.keys(p.properties),['description','title','state']);
  assert.deepEqual(p.properties.state.enum,['open','closed']);assert.ok(p.properties.description.description.length<=80);
  assert.equal(compactConnectorTools(undefined),undefined);
});

test('a large connector the task does not mention keeps only names, and the list stays the same while the task runs',()=>{
  const tool=(name,size=300)=>({type:'function',function:{name,description:name+' does this. '+'d'.repeat(size),parameters:{type:'object',properties:{owner:{type:'string',description:'x'.repeat(size)}},required:['owner']}}});
  const own=[tool('tool_catalog'),tool('exec_command')],big=Array.from({length:40},(_,i)=>tool('mcp__github__tool_'+i)),small=[tool('mcp__context7__docs')],all=[...own,...big,...small],before=JSON.stringify(all);
  const task=[{role:'user',content:'Fix content.js in the folder'}],folded=foldConnectorTools(all,task);
  assert.equal(JSON.stringify(all),before);assert.deepEqual(folded.map(x=>x.function.name),all.map(x=>x.function.name),'every tool stays callable');
  assert.ok(JSON.stringify(folded).length<before.length/3);assert.deepEqual(folded[2].function.parameters,{type:'object',properties:{}});assert.equal(folded[1],all[1]);assert.equal(folded.at(-1),all.at(-1),'small connectors stay complete');
  assert.match(folded[0].function.description,/Tools of github are listed without their inputs/);
  const later=[...task,{role:'assistant',content:null,tool_calls:[{id:'a',type:'function',function:{name:'mcp__github__tool_1',arguments:'{}'}}]},{role:'tool',tool_call_id:'a',content:'github says no'}];
  assert.equal(JSON.stringify(foldConnectorTools(all,later)),JSON.stringify(folded),'the cached start of the prompt does not change');
  assert.equal(foldConnectorTools(all,[{role:'user',content:'Open a GitHub issue.'}]),all);assert.equal(foldConnectorTools(all.slice(1),task).length,42,'without the catalog nothing is left out');assert.equal(foldConnectorTools(all.slice(1),task)[1],big[0]);
});

test('the thinking before a call comes back to the local model: the newest whole, older ones by their end, others never',()=>{
  const step=(id,thought)=>[{role:'assistant',content:null,reasoning_content:thought,tool_calls:[{id,type:'function',function:{name:'read_file',arguments:'{}'}}]},{role:'tool',tool_call_id:id,content:'{"ok":true}'}];
  const messages=[{role:'user',content:'Fix it.'},...step('a','x'.repeat(9000)+' OLD CONCLUSION'),...step('b','short thought'),...step('c','NEW PLAN '+'y'.repeat(18000)+' DO IT')],before=JSON.stringify(messages);
  const settings={maxHistoryChars:240000,maxToolChars:12000,automaticCompression:true},local=inferenceView(messages,settings,{thinking:true});
  assert.equal(JSON.stringify(messages),before);const [a,b,c]=local.filter(m=>m.role==='assistant').map(m=>m.reasoning_content);
  assert.ok(a.length<4100&&a.endsWith('OLD CONCLUSION'));assert.equal(b,'short thought');assert.ok(c.startsWith('NEW PLAN')&&c.endsWith('DO IT'));
  assert.doesNotMatch(JSON.stringify(inferenceView(messages,settings)),/reasoning_content|CONCLUSION/,'cloud models do not get it');
  // It counts for the size, and it leaves together with its step.
  const small=inferenceView(messages,{...settings,maxHistoryChars:21000},{thinking:true});assert.ok(JSON.stringify(small).length<=21000);assert.match(JSON.stringify(small),/NEW PLAN/);assert.doesNotMatch(JSON.stringify(small),/OLD CONCLUSION/);
});

async function server(t,{context=65536,perToken=4,counts=true}={}){
  const seen={bodies:[],counted:0};
  const s=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');let raw='';for await(const c of req)raw+=c;
    if(req.url==='/api/health')return res.end('{"status":"healthy"}');
    if(req.url==='/v1/models')return res.end(JSON.stringify({object:'list',data:[{id:'fixture',object:'model',owned_by:'unsloth-studio',loaded:true,context_length:context}]}));
    if(req.url==='/v1/status')return res.end(JSON.stringify({active_model:'fixture',loaded:['fixture'],context_length:context,supports_tools:true,load_in_flight:false}));
    if(req.url==='/tokenize'&&counts){seen.counted++;return res.end(JSON.stringify({tokens:Array(Math.ceil(JSON.parse(raw).content.length/perToken)).fill(1)}));}
    if(req.url==='/v1/chat/completions'){seen.bodies.push(JSON.parse(raw));return res.end(JSON.stringify({model:'fixture',choices:[{finish_reason:'stop',message:{role:'assistant',content:'READY'}}]}));}
    res.statusCode=404;res.end('{}');
  });
  await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>{s.closeAllConnections();s.close();});
  const c=structuredClone(defaults);Object.assign(c.local,{baseUrl:`http://127.0.0.1:${s.address().port}/v1`,model:'fixture',approvedModels:['fixture'],contextTokens:context,tokenEnv:'NIMBUS_UNSET_CONTEXT_FIXTURE',tokenDpapiFile:'',managed:{...c.local.managed,autoStart:false}});
  c.context.maxToolChars=24000;
  return {seen,c,chat:(messages,tools)=>localChat(messages,{c,getConfig:()=>c,tools,guard:async()=>{}})};
}
// The sizes of the task that paused on 2026-12-22 (run 3115): 65,536 window, 26,000 characters of
// instructions, about 90,000 of tools, and a small instructions file followed by an 80 KB file.
const tools=Array.from({length:40},(_,i)=>({type:'function',function:{name:'tool_'+i,description:'T'.repeat(2100),parameters:{type:'object'}}}));
const paused=[{role:'system',content:'S'.repeat(26000)},{role:'user',content:'Follow slice1.md.'},...read('a','slice1.md',2700),...read('b','lumos.js',80000),...read('c','slice1.md',2700)];

test('a 65,536 window holds the work that paused a real task, with every result still visible',async t=>{
  const s=await server(t);await s.chat(paused,tools);
  const [body]=s.seen.bodies;assert.ok(s.seen.counted>0);
  assert.deepEqual(body.messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id),['a','b','c']);
  assert.ok((JSON.stringify(body.messages).length+JSON.stringify(tools).length)/4+body.max_tokens<65536);
});
test('dense text that needs more tokens gets a smaller history instead of an overflow',async t=>{
  const s=await server(t,{perToken:2.6});await s.chat([...paused.slice(0,2),...paused.slice(4)],tools.slice(0,10));
  const [body]=s.seen.bodies;assert.ok((JSON.stringify(body.messages).length*0.9+JSON.stringify(tools.slice(0,10)).length)/2.6+body.max_tokens<65536);
  assert.equal(body.messages.at(-1).tool_call_id,'c');
});
test('an answer says when the history before it was shortened, and only then',async t=>{
  const {c}=await server(t);const files=n=>[{role:'user',content:'Go.'},...Array.from({length:n},(_,i)=>read('r'+i,'file'+i+'.js',20000)).flat()];
  const ask=(messages,session)=>localChat(messages,{c,guard:async()=>{},session});
  assert.equal((await ask(files(2),'run:a')).shortened,false);
  assert.equal((await ask(files(40),'run:a')).shortened,true);
  assert.equal((await ask([...files(40),...read('new','last.js',400)],'run:a')).shortened,false,'the same shortened view goes on');
});

test('small prompts are not counted, and a server that cannot count keeps the careful guess',async t=>{
  const s=await server(t);await s.chat([{role:'user',content:'hi'}]);assert.equal(s.seen.counted,0);
  const blind=await server(t,{counts:false});const long=[{role:'user',content:'Go.'},...Array.from({length:30},(_,i)=>read('r'+i,'file'+i,20000)).flat()];
  await blind.chat(long);assert.ok(JSON.stringify(blind.seen.bodies[0].messages).length<(65536-10240)*2.5);assert.equal(blind.seen.bodies[0].max_tokens,10240,'what is reserved for the answer is missing for the work');
});
test('a full window is trimmed in large steps, so the prompt start stays cached for many steps',async t=>{
  const s=await server(t),messages=[{role:'system',content:'S'.repeat(26000)},{role:'user',content:'Go.'}];let cuts=0,last=null,steps=0;
  for(let i=0;i<90;i++){
    messages.push(...read('r'+i,'file'+i,4000));await s.chat(messages,tools.slice(0,29));
    const body=s.seen.bodies.at(-1),start=JSON.stringify(body.messages.slice(0,4));
    if(last!==null&&start!==last)cuts++;last=start;steps++;
    assert.ok((JSON.stringify(body.messages).length+JSON.stringify(tools.slice(0,29)).length)/4+body.max_tokens<65536);
    assert.equal(body.messages.at(-1).tool_call_id,'r'+i);
  }
  assert.ok(cuts>=1&&steps/cuts>=7,`${cuts} cuts in ${steps} steps`);
});

test('what was sent stays as it was: a long task is cut rarely, each cut leaves half the room, and nothing new is missing',async t=>{
  const s=await server(t,{perToken:3.5});const {fitWindow}=await import('../runtime/local.js'),c=s.c;
  const tools=[{type:'function',function:{name:'read_file',description:'z'.repeat(30000),parameters:{type:'object',properties:{}}}}],messages=[{role:'system',content:'i'.repeat(20000)},{role:'user',content:'THE TASK'}];
  let previous='',cuts=0,lowest=Infinity;const steps=120;
  for(let i=0;i<steps;i++){
    const view=await fitWindow(c,messages,tools,49152,undefined,0,'run:stable-view'),text=JSON.stringify(view);
    assert.ok((text.length+30000)/3.5<49152,'size at '+i+': '+text.length);assert.match(text,/THE TASK/);if(i)assert.match(text,new RegExp('RESULT-'+(i-1)+'\\b'),'the newest result is there');
    if(i&&!text.startsWith(previous.slice(0,-1))){cuts++;lowest=Math.min(lowest,49152-(text.length+30000)/3.5);}previous=text;
    if(i%6===5)messages.push({role:'user',content:'Nimbus host budget notice: '+i});
    messages.push({role:'assistant',content:null,reasoning_content:'thought '.repeat(i%5===0?900:60)+i,tool_calls:[{id:'c'+i,type:'function',function:{name:'read_file',arguments:'{"path":"'+i+'"}'}}]},{role:'tool',tool_call_id:'c'+i,content:JSON.stringify({text:('w'+i+' ').repeat(700)+'RESULT-'+i})});
  }
  assert.ok(s.seen.counted>50,'counted '+s.seen.counted);assert.ok(cuts>=2&&cuts<=12,'cuts: '+cuts);assert.ok(lowest>14000,'tokens free after a cut: '+lowest);
  // A changed past is noticed and never sent in its old form.
  messages[1]={role:'user',content:'ANOTHER TASK'};assert.match(JSON.stringify(await fitWindow(c,messages,tools,49152,undefined,0,'run:stable-view')),/ANOTHER TASK/);
});
test('a notice about a cut-off answer leaves the window once the model has acted on it, and recent work stays instead',()=>{
  const call=(n,name='read_file',result='R'+n+'-'+'r'.repeat(3000))=>[{role:'assistant',content:null,tool_calls:[{id:'c'+n,type:'function',function:{name,arguments:'{}'}}]},{role:'tool',tool_call_id:'c'+n,content:JSON.stringify({text:result})}];
  const cut=(plan,kind='thinking')=>cutoffMessages(partialAnswer({reasoning_content:plan+' '+'p'.repeat(6000)}),kind),options={maxChars:30000,maxToolChars:24000,cut:0.6};
  const has=(view,text)=>JSON.stringify(view).includes(text),task={role:'user',content:'THE TASK'};
  // Acted on, and cut off again later: only the newest plan is still needed.
  const again=[task,...cut('PLAN-ONE'),...[1,2,3,4,5,6].flatMap(n=>call(n)),{role:'user',content:'Nimbus: a note of the host stays'},...cut('PLAN-TWO')];
  const view=fitInferenceMessages(again,options);
  assert.ok(!has(view,'PLAN-ONE'));assert.ok(has(view,'PLAN-TWO'));assert.ok(has(view,'THE TASK'));assert.ok(has(view,'a note of the host stays'));
  assert.equal(view.filter(isCutoffNotice).length,1);assert.equal(view.filter(isCutThought).length,1);
  assert.ok(has(view,'R6-')&&has(view,'R5-'),'the files it has just read are still there');
  // Reading is not yet acting on the plan; a change that went through is, a refused one is not.
  const more=[1,2,3,4,5,6,7,8].flatMap(n=>call(n)),start=[task,...cut('PLAN-ONE')];
  assert.ok(has(fitInferenceMessages([...start,...more],options),'PLAN-ONE'));
  assert.ok(!has(fitInferenceMessages([...start,...call(0,'apply_patch','ok'),...more],options),'PLAN-ONE'));
  const refused=call(0,'apply_patch');refused[1].content=JSON.stringify({error:'oldText not found'});
  assert.ok(has(fitInferenceMessages([...start,...refused,...more],options),'PLAN-ONE'));
  // Two cuts in a row belong together, and nothing leaves while everything fits.
  const both=fitInferenceMessages([task,...cut('PLAN-ONE'),...cut('PLAN-TWO'),...[1,2,3,4,5,6].flatMap(n=>call(n))],options);assert.ok(has(both,'PLAN-ONE')&&has(both,'PLAN-TWO'));
  assert.deepEqual(fitInferenceMessages(again,{...options,maxChars:200000}),again);
  // Every kind of notice is recognised; a message of the owner never is.
  for(const kind of ['thinking','length','empty','arguments'])assert.ok(cut('X',kind).some(isCutoffNotice),kind);
  assert.ok(!isCutoffNotice({role:'user',content:'Take a smaller step now: one tool call, please'}));
});
test('after a cut a good part of the recent work is still there, also when instructions and notes fill most of the window',()=>{
  const messages=[{role:'system',content:'S'.repeat(26000)},{role:'user',content:'THE TASK '+'t'.repeat(16000)}];
  for(let i=0;i<120;i++)messages.push({role:'assistant',content:null,tool_calls:[{id:'c'+i,type:'function',function:{name:'read_file',arguments:'{}'}}]},{role:'tool',tool_call_id:'c'+i,content:JSON.stringify({text:'R'+i+'-'+'r'.repeat(2400)})});
  // 95,000 characters, of which about 47,000 are free: at least 40% of them hold the newest results.
  for(let n=60;n<=messages.length;n+=2){const view=fitInferenceMessages(messages.slice(0,n),{maxChars:95000,maxToolChars:24000,cut:0.6}),kept=view.filter(m=>m.role==='tool');
    assert.ok(kept.length>=6,n+': '+kept.length);assert.equal(kept.at(-1).tool_call_id,messages[n-1].tool_call_id??messages[n-2].tool_call_id);assert.ok(JSON.stringify(view).length<=95000);}
});
test('the index of what left the window says what each step did, with the text of the newest changes',()=>{
  let n=0;const step=(name,args,result)=>{const id='s'+n++;return[{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]},{role:'tool',tool_call_id:id,content:JSON.stringify(result)}];};
  const dir='F:/Nimbus/data/bots/2/artifacts/build/',filler=i=>step('read_file',{path:dir+'big'+i+'.js',startLine:i,endLine:i+90},{text:'x'.repeat(3000)});
  const patch=(text,result={files:[]})=>step('apply_patch',{edits:[{operation:'update',path:dir+'dev/test_pay.py',oldText:'old',newText:text}]},result);
  const messages=[{role:'user',content:'THE TASK'},{role:'user',content:'Nimbus coordinator task context (x): do not read any more files.'},
    ...patch('CHANGE-0'),...patch('CHANGE-1'),...patch('CHANGE-2 '+'z'.repeat(3000)),...patch('REFUSED',{error:'oldText not found'}),...patch('CHANGE-3'),...patch('self.ledger.send(text, run=self.ledger.run - 1)'),
    {role:'user',content:'Nimbus host continuation (update): go on with finding 2.'},
    ...step('exec_command',{command:'cd /d F:\\Nimbus\\data\\bots\\2\\artifacts\\build && F:\\Nimbus\\venv\\python.exe -m unittest dev.test_pay'},{status:'failed',exitCode:1,output:'y'.repeat(500)+' Ran 37 tests FAILED (failures=1)'}),
    ...step('code_search',{query:'list_was_last',path:dir+'affirm_pay.py'},{matches:[]}),...Array.from({length:12},(_,i)=>filler(i)).flat()];
  const before=JSON.stringify(messages),view=fitInferenceMessages(messages,{maxChars:24000,maxToolChars:24000,cut:0.6});assert.equal(JSON.stringify(messages),before);
  const text=view.find(m=>m.content?.startsWith('Partial inference history')).content,index=JSON.parse(text.slice(text.indexOf('\n')+1));
  assert.deepEqual(index.filter(s=>s.wrote).map(s=>s.wrote.slice(0,8)),['CHANGE-1','CHANGE-2','CHANGE-3','self.led'],'the four newest changes that went through');assert.ok(index[2].wrote.length<=901);
  assert.equal(index[0].did,'dev/test_pay.py');assert.equal(index[3].outcome,'error');assert.equal(index[3].wrote,undefined);
  assert.match(index[6].did,/^cd \/d artifacts\/build && venv\/python\.exe -m unittest dev\.test_pay -> exit 1: ….*Ran 37 tests FAILED \(failures=1\)$/);assert.equal(index[7].did,'"list_was_last" in build/affirm_pay.py');
  assert.match(index[8].did,/^build\/big0\.js lines 0-90$|^build\/big0\.js$/);
  // The coordinator's order is older than the newest change, the note of the host is not.
  const notes=view.filter(m=>m.role==='user').map(m=>m.content);assert.equal(notes[0],'THE TASK');assert.match(notes[1],/^\(Nimbus: this note is older than your latest change\..*\)\nNimbus coordinator task context \(x\)/);assert.match(notes[2],/^Nimbus host continuation/);
});
test('the coordinator on the local model learns to hand over one change at a time; workers keep their own hints',()=>{
  const named=(...names)=>names.map(name=>({type:'function',function:{name}})),all=named('ask_worker','read_file','apply_patch');
  const coordinator=localBrief({tools:all,fastReader:true,coordinator:true}),worker=localBrief({tools:all,fastReader:true});
  assert.match(coordinator,/one change per assignment/);assert.doesNotMatch(worker,/one change per assignment/);
  assert.match(worker,/fast reader searches long files/);assert.match(worker,/finish one completely/);assert.match(worker,/run it first: its messages show/);assert.ok(coordinator.startsWith(worker),'the shared start stays the same');
  assert.equal(localBrief({tools:named('worker_result'),fastReader:true,coordinator:true}),'');assert.doesNotMatch(localBrief({tools:all}),/fast reader/);
});
