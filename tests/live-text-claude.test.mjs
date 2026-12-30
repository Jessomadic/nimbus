// Test of live text (step 03): claudeTurn passes the pieces of an unfinished answer
// to a live object while Claude writes, and only asks for partial messages with live.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

// A new temporary folder before the import, as tests/claude-provider.test.mjs does.
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-livetext-'));
process.env.NIMBUS_CONFIG=path.join(dir,'config.json');
process.env.NIMBUS_DATA=path.join(dir,'data');
const {claudeTurn,claudeArgs}=await import('../runtime/claude.js');

// Recorded Claude Code lines (step 03): stream events carry the content in msg.event.
const ev=(event,parent_tool_use_id=null)=>({type:'stream_event',event,parent_tool_use_id});
const text=(t,p)=>ev({type:'content_block_delta',index:0,delta:{type:'text_delta',text:t}},p);
const begin=(block,p)=>ev({type:'content_block_start',index:0,content_block:block},p);
const msgStart=ev({type:'message_start',message:{model:'claude-haiku-5-5',role:'assistant',content:[]}});
const init={type:'system',subtype:'init',session_id:'s',model:'claude-haiku-5-5',apiKeySource:'none',mcp_servers:[{name:'nimbus',status:'connected'}]};
const said=t=>({type:'assistant',message:{model:'claude-haiku-5-5',content:[{type:'text',text:t}]}});
const end=t=>({type:'result',subtype:'success',is_error:false,result:t,usage:{input_tokens:2,output_tokens:16}});
const notes=()=>{const calls=[];return{calls,push:t=>calls.push(t),restart:()=>calls.push('RESTART'),finish:()=>calls.push('FINISH')};};

// The stand-in for the program: an EventEmitter with streams; write the lines, end stdout, close.
const turn=async(lines,live)=>{let seen;const r=await claudeTurn({model:'claude-haiku',effort:'low',instructions:'x',messages:[{role:'user',content:'hi'}],tools:[],callTool:async()=>({}),cwd:dir,...(live===undefined?{}:{live}),spawnProcess:(cmd,args)=>{
  seen=args;const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.pid=0;c.kill=()=>{};
  setTimeout(()=>{for(const l of lines)c.stdout.write(JSON.stringify(l)+'\n');c.stdout.end();setTimeout(()=>c.emit('close',0),30);},5);
  return c;}});return{r,args:seen};};

test('the pieces of the answer arrive in order and the argument is there with live',async()=>{
  const n=notes();
  const {r,args}=await turn([init,msgStart,begin({type:'text',text:''}),text('Hello there'),text(', fri'),text('end!'),said('Hello there, friend!'),end('Hello there, friend!')],n);
  assert.equal(r.text,'Hello there, friend!');
  assert.deepEqual(n.calls,['RESTART','Hello there',', fri','end!']);
  assert.ok(args.includes('--include-partial-messages'),'partial messages are asked for with live');
});

test('thinking and tool arguments are never passed on; a tool call takes the text back; helper lines are skipped',async()=>{
  const n=notes();
  await turn([init,msgStart,
    begin({type:'thinking',thinking:''}),
    ev({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'secret plan'}}),
    begin({type:'text',text:''}),text('I look first'),
    begin({type:'tool_use',id:'x',name:'mcp__nimbus__echo',input:{}}),
    ev({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:'{"a":1}'}}),
    text('from a helper','toolu_1'),ev({type:'message_start',message:{}},'toolu_1'),
    msgStart,begin({type:'text',text:''}),text('Hello there'),text(', fri'),text('end!'),
    said('Hello there, friend!'),end('Hello there, friend!')],n);
  assert.deepEqual(n.calls,['RESTART','I look first','RESTART','RESTART','Hello there',', fri','end!']);
  assert.ok(!n.calls.some(c=>String(c).includes('secret')||String(c).includes('helper')),'no thinking or helper text reaches live');
});

test('without live nothing changes: no argument, the answer is still complete',async()=>{
  for(const live of [undefined,null]){
    const {r,args}=await turn([init,said('Hello there, friend!'),end('Hello there, friend!')],live);
    assert.equal(r.text,'Hello there, friend!');
    assert.ok(!args.includes('--include-partial-messages'),'the argument is only there with live');
  }
});

test('claudeArgs: partial is off by default and adds the flag only when true',()=>{
  const a={model:'m',effort:'low',systemPromptFile:'s',mcpConfigFile:'c'};
  assert.ok(!claudeArgs(a).includes('--include-partial-messages'));
  assert.ok(claudeArgs({...a,partial:true}).includes('--include-partial-messages'));
});
