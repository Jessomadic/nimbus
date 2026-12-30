// Step 02: live text from ChatGPT. codexTurn hands the pieces of the answer to `live`
// while ChatGPT writes; remarks stay private and text before a tool call is taken back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-tests-'));
process.env.NIMBUS_DATA=path.join(root,'data');process.env.NIMBUS_CONFIG=path.join(root,'config.json');
const {codexTurn}=await import('../runtime/codex.js');

// A live that writes down its calls, like the stand-in in the check.
const notes = () => { const calls = []; return {calls, push: t => calls.push(t), restart: () => calls.push('RESTART')}; };

// The recorded messages of a real turn (step-02.md), plus the pieces of one answer.
const started = (id, phase) => ({method:'item/started',params:{item:{type:'agentMessage',id,text:'',phase},threadId:'t',turnId:'u'}});
const delta = (itemId, text) => ({method:'item/agentMessage/delta',params:{threadId:'t',turnId:'u',itemId,delta:text}});
const done = (id, text, phase) => ({method:'item/completed',params:{item:{type:'agentMessage',id,text,phase},threadId:'t',turnId:'u'}});
const toolCall = {id:5,method:'item/tool/call',params:{tool:'echo',arguments:{},callId:'c1',threadId:'t',turnId:'u'}};
const answer = [started('msg_1','final_answer'),delta('msg_1','Hello'),delta('msg_1',', nice '),delta('msg_1','to meet you!'),done('msg_1','Hello, nice to meet you!','final_answer')];

// The same clientFactory way as the test "Codex worker sessions require ephemeral mode".
const run = (messages, live, tools = []) => codexTurn({model:'fixture',effort:'low',instructions:'fixture',messages:[],tools,
  callTool:async()=>({ok:true}),cwd:process.cwd(),...(live===undefined?{}:{live}),clientFactory:()=>{
  const client=new EventEmitter();client.closed=false;client.initialize=async()=>client;client.close=()=>{client.closed=true;};
  client.send=()=>{};client.respond=()=>{};client.child={stdin:{write(){}}};
  client.request=async method=>{
    if(method==='account/read')return{account:{type:'chatgpt'}};
    if(method==='thread/start')return{thread:{id:'t',ephemeral:true}};
    if(method==='turn/start'){
      setImmediate(async()=>{for(const m of messages){client.emit('message',m);await new Promise(r=>setTimeout(r,m.id?60:1));}
        client.emit('message',{method:'turn/completed',params:{turn:{status:'completed'}}});});
      return{turn:{id:'u'}};
    }
    return{};
  };
  return client;
}});

test('the pieces of the answer arrive in order',async()=>{
  const n=notes(),r=await run(answer,n);
  assert.equal(r.text,'Hello, nice to meet you!');
  assert.deepEqual(n.calls,['RESTART','Hello',', nice ','to meet you!']);
});

test('a remark is not passed on',async()=>{
  const n=notes();
  const r=await run([started('c1','commentary'),delta('c1','I am looking '),done('c1','I am looking ','commentary'),...answer],n);
  assert.equal(r.text,'Hello, nice to meet you!');
  assert.ok(!n.calls.join('').includes('looking'),'the remark was passed on: '+n.calls);
  assert.equal(n.calls.at(-1),'to meet you!');
});

test('text before a tool call is taken back',async()=>{
  const n=notes();
  await run([started('m0',null),delta('m0','First I check '),done('m0','First I check ',null),toolCall,...answer],n,
    [{type:'function',function:{name:'echo',description:'x',parameters:{type:'object',properties:{}}}}]);
  const at=n.calls.indexOf('First I check ');
  assert.ok(at>=0);
  assert.equal(n.calls[at+1],'RESTART','restart must follow at the tool call');
  assert.equal(n.calls[at+2],'RESTART','and again when the next message starts');
  assert.equal(n.calls.at(-1),'to meet you!');
});

test('without live nothing changes',async()=>{
  for(const live of [undefined,null]){
    const r=await run(answer,live);
    assert.equal(r.text,'Hello, nice to meet you!');
  }
});
