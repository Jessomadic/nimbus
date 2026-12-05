import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-waterfall-'));
process.env.NIMBUS_DATA=path.join(root,'data');process.env.NIMBUS_CONFIG=path.join(root,'config.json');
const FAKE=path.join(path.dirname(fileURLToPath(import.meta.url)),'helpers','fake-claude.mjs');
fs.writeFileSync(process.env.NIMBUS_CONFIG,JSON.stringify({cloud:{enabled:true,codexBin:process.execPath,maxConcurrent:1,models:{luna:'gpt-fixture-luna'}},claude:{enabled:false},local:{enabled:false},workers:{maxConcurrent:2}}));

const limits=await import('../runtime/provider-limits.js');
const catalog=await import('../runtime/provider-catalog.js');
const {config}=await import('../runtime/config.js');
const claude=await import('../runtime/claude.js');
const codex=await import('../runtime/codex.js');
const wf=await import('../runtime/waterfall.js');
const orchestration=await import('../runtime/toolsets/orchestration.js');
const tools=[{type:'function',function:{name:'echo_tool',description:'Echo',parameters:{type:'object',properties:{text:{type:'string'}},required:['text']}}}];
const fakeSpawn=(mode,spy)=>(cmd,args,opts)=>{const child=spawn(process.execPath,['--no-warnings',FAKE,...args],{...opts,env:{...opts.env,FAKE_CLAUDE_MODE:mode},windowsHide:true});spy?.push(child);return child;};
const base={model:'claude-opus-5-5',effort:'low',instructions:'t',messages:[{role:'user',content:'Say hello'}],tools,callTool:async a=>({echo:a}),cwd:root};

test('waterfall order: custom list wins, default is pin then evidence ranking then local last, deduplicated',()=>{
  const c=config();
  assert.deepEqual(catalog.effectiveWaterfall({model_waterfall:JSON.stringify(['sol','claude-opus','local'])},c),['sol','claude-opus','local']);
  const def=catalog.effectiveWaterfall({template:'builder',name:'B',default_model:'sol',model:'auto'},c);
  assert.equal(def[0],'claude-opus');assert.equal(def.at(-1),'local');assert.equal(new Set(def).size,def.length);
  assert.deepEqual(def.slice(0,3),['claude-opus','sol','astra']);
  const pinned=catalog.effectiveWaterfall({template:'builder',default_model:'sol',model:'luna'},c);
  assert.equal(pinned[0],'luna');assert.equal(pinned.filter(t=>t==='luna').length,1);assert.equal(pinned.at(-1),'local');
  assert.deepEqual(catalog.effectiveWaterfall({model_waterfall:'["sol","luna"]'},c,{override:'luna'}),['luna','sol']);
});

test('waterfall validation rejects unknown tiers, dedupes, caps length and treats empty as default',()=>{
  assert.throws(()=>catalog.validateWaterfall(['sol','gpt-9']),/Unknown model tier/);
  assert.deepEqual(catalog.validateWaterfall(['sol','sol','local']),['sol','local']);
  assert.equal(catalog.validateWaterfall([]),null);assert.equal(catalog.validateWaterfall(null),null);
  assert.throws(()=>catalog.validateWaterfall('not json'),/list of model tiers/);
  assert.throws(()=>catalog.validateWaterfall({a:1}),/list of model tiers/);
});

test('the real provider failures are classified with their true reason and parsed reset time',()=>{
  const now=Date.UTC(2026,11,4,12,0,0);
  const spend=limits.classifyClaudeError("You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cc_cli_limit_message · your 5-hour limit resets 2:10am (America/New_York)",now);
  assert.equal(spend.code,'claude_limit');assert.match(spend.reason,/^monthly spend limit reached \(resets /);
  // 2:10am America/New_York on Dec 5 2026 (EST, UTC-5) is 07:10 UTC.
  assert.equal(new Date(spend.resetAt).toISOString(),'2026-12-05T07:10:00.000Z');
  const codexText='You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Dec 21st, 2026 9:02 PM.';
  const lim=limits.classifyCodexError(codexText,now);
  assert.equal(lim.code,'codex_limit');
  const expected=new Date(2026,11,21,21,2).getTime();assert.equal(lim.resetAt,expected);assert.match(lim.reason,/^usage limit reached \(resets Dec 21, 9:02 PM\)$/);
  assert.equal(limits.classifyClaudeError("You're out of usage credits. Switch to another model.").code,'claude_limit');
  assert.equal(limits.classifyClaudeError('claude-fable-5-2 requires usage credits.').code,'claude_model_unavailable');
  assert.equal(limits.classifyClaudeError('Claude usage limit reached. Resets at 5pm.').code,'claude_limit');
  assert.equal(limits.classifyCodexError('429 Too Many Requests').code,'codex_limit');
  const down=limits.classifyCodexError('connect ECONNREFUSED 127.0.0.1:443');
  assert.equal(down.code,'codex_unreachable');assert.match(down.reason,/^unable to contact \(connect ECONNREFUSED/);
  assert.equal(limits.classifyCodexError('Something else broke'),null);
});

test('Codex turn failures get codex_limit and codex_unreachable codes; a limit sets the Codex memo',async()=>{
  codex.clearCodexLimit();
  const failing=message=>({on(){},removeListener(){},request:async method=>{if(method==='initialize')throw new Error(message);return {};},send(){},initialize:async()=>{throw new Error(message);},close(){},closed:false});
  const turn=message=>codex.codexTurn({model:'gpt-x',effort:'low',instructions:'t',messages:[],tools:[],callTool:async()=>({}),cwd:root,clientFactory:()=>failing(message)});
  await assert.rejects(turn('You’ve hit your usage limit. Upgrade to Plus to continue using Codex, or try again at Dec 21st, 2026 9:02 PM.'),e=>e.code==='codex_limit'&&/^OpenAI Codex: usage limit reached \(resets Dec 21, 9:02 PM\)$/.test(e.message));
  assert.ok(codex.codexLimited(),'memo set');
  await assert.rejects(turn('would not be reached'),e=>e.code==='codex_limit','memo stops the next turn before any client starts');
  codex.clearCodexLimit();
  await assert.rejects(turn('connect ECONNREFUSED 127.0.0.1:443'),e=>e.code==='codex_unreachable'&&/^OpenAI Codex: unable to contact \(/.test(e.message));
  codex.clearCodexLimit();
});

test('the Codex app-server never inherits an API key, proxy or billing organisation',()=>{
  const saved={...process.env};
  Object.assign(process.env,{OPENAI_API_KEY:'sk-leak',codex_api_key:'k',OPENAI_BASE_URL:'http://x',OPENAI_ORGANIZATION:'org',OPENAI_PROJECT_ID:'p',KEEP_ME:'1'});
  try{
    let seen;
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),stdin:new PassThrough()});
    new codex.CodexClient({bin:'fake-codex',cwd:root,spawnProcess:(cmd,args,options)=>{seen=options;return child;}});
    assert.ok(seen.env,'explicit child environment');
    for(const key of ['OPENAI_API_KEY','codex_api_key','OPENAI_BASE_URL','OPENAI_ORGANIZATION','OPENAI_PROJECT_ID'])assert.ok(!(key in seen.env),key);
    assert.equal(seen.env.KEEP_ME,'1');assert.ok(seen.env.PATH||seen.env.Path);
  }finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});

test('Claude overage: stopped and the child killed when paid usage is not allowed; continues when allowed',async()=>{
  claude.clearClaudeLimit();
  const spawned=[],started=Date.now();
  await assert.rejects(claude.claudeTurn({...base,spawnProcess:fakeSpawn('overage',spawned)}),e=>e.code==='claude_limit'&&/^Claude: subscription usage limit reached \(5-hour window, resets .*\) — stopped before paid extra usage$/.test(e.message));
  assert.ok(Date.now()-started<3500,'stopped before the fake CLI finished its 4 s turn');
  assert.equal(spawned[0].killed||spawned[0].signalCode!=null||spawned[0].exitCode!=null,true,'child terminated');
  assert.ok(claude.claudeLimitState(),'Claude memo set');
  assert.ok(claude.claudeBlock({allowPaid:false}),'blocked for non-paid callers');
  assert.equal(claude.claudeBlock({allowPaid:true}),null,'paid-allowed callers are not blocked by a paid-only memo');
  // The next turn is refused before a process is started.
  const again=[];
  await assert.rejects(claude.claudeTurn({...base,spawnProcess:fakeSpawn('overage',again)}),e=>e.code==='claude_limit');
  assert.equal(again.length,0);
  const r=await claude.claudeTurn({...base,allowPaid:true,spawnProcess:fakeSpawn('overage')});
  assert.match(r.text,/echoed/);
  claude.clearClaudeLimit();
  await assert.rejects(claude.claudeTurn({...base,spawnProcess:fakeSpawn('overage-rejected')}),e=>e.code==='claude_limit'&&/stopped before paid extra usage/.test(e.message));
  claude.clearClaudeLimit();
});

test('Claude error results: the three real limit shapes are claude_limit, not model-unavailable; cost alone is not paid',async()=>{
  claude.clearClaudeLimit();
  await assert.rejects(claude.claudeTurn({...base,spawnProcess:fakeSpawn('spendlimit')}),e=>e.code==='claude_limit'&&/^Claude: monthly spend limit reached \(resets /.test(e.message));
  claude.clearClaudeLimit();
  await assert.rejects(claude.claudeTurn({...base,spawnProcess:fakeSpawn('credits')}),e=>e.code==='claude_limit'&&/out of usage credits/.test(e.message));
  claude.clearClaudeLimit();
  assert.equal(claude.rateLimitVerdict({status:'allowed',isUsingOverage:false,overageStatus:'rejected'}),null);
  assert.equal(claude.rateLimitVerdict({status:'allowed_warning',isUsingOverage:false,overageStatus:'allowed'}),null);
});

const snapshot=(over={})=>({c:{...config(),cloud:{...config().cloud,enabled:true},claude:{...config().claude,enabled:true},local:{...config().local,enabled:false}},
  claude:{ok:true,enabled:true,subscription:true,allowedTiers:['claude-opus','claude-sonnet'],plan:'max'},
  openai:{subscription:true,limits:{},models:[]},openaiTiers:new Set(['sol','luna']),...over});

test('availability gives a true reason for every unavailable source and never needs a paid call',async()=>{
  claude.clearClaudeLimit();codex.clearCodexLimit();
  assert.deepEqual(await wf.tierAvailability('sol',snapshot()),{available:true,reason:''});
  assert.match((await wf.tierAvailability('astra',snapshot())).reason,/GPT Astra is not included/);
  assert.match((await wf.tierAvailability('claude-fable',snapshot())).reason,/Claude Fable is not included in the connected max plan/);
  assert.equal((await wf.tierAvailability('local',snapshot())).available,false);
  assert.match((await wf.tierAvailability('luna',snapshot({openai:{subscription:false}}))).reason,/not signed in/);
  assert.match((await wf.tierAvailability('luna',snapshot({openai:{error:'spawn codex ENOENT'}}))).reason,/^unable to contact \(spawn codex ENOENT\)$/);
  const reset=Math.floor(Date.now()/1000)+3600;
  const exhausted={subscription:true,limits:{rateLimits:{primary:{usedPercent:100,resetsAt:reset},secondary:{usedPercent:20},credits:{hasCredits:true,unlimited:false,balance:'5'}}}};
  const blocked=await wf.tierAvailability('sol',snapshot({openai:exhausted}));
  assert.equal(blocked.available,false);assert.match(blocked.reason,/^usage limit reached \(resets .*\) — purchased credits not used$/);
  assert.equal((await wf.tierAvailability('sol',snapshot({openai:exhausted}),{allowPaid:true})).available,true,'purchased credits only when allowed');
  codex.markCodexLimited(Date.now()+3600000,'usage limit reached (resets Dec 21, 9:02 PM)');
  assert.equal((await wf.tierAvailability('luna',snapshot())).reason,'usage limit reached (resets Dec 21, 9:02 PM)');
  codex.clearCodexLimit();
  claude.markClaudeLimited(3600000,{reason:'usage limit reached (5-hour window, resets 2:10 AM)'});
  assert.match((await wf.tierAvailability('claude-opus',snapshot())).reason,/5-hour window/);
  claude.clearClaudeLimit();
});

test('all-exhausted message lists every source with its reason, one per line',()=>{
  const message=wf.exhaustedMessage([{tier:'claude-opus',reason:'usage limit reached (resets 2:10 AM)'},{tier:'sol',reason:'usage limit reached (resets Dec 21, 9:02 PM)'},{tier:'local',reason:'not running at 127.0.0.1:8888'}]);
  assert.equal(message,"No source in this agent's waterfall could run the task:\n• Claude Opus: usage limit reached (resets 2:10 AM)\n• GPT Sol: usage limit reached (resets Dec 21, 9:02 PM)\n• Unsloth: not running at 127.0.0.1:8888");
  assert.equal(wf.sourceNotice('claude-opus','usage limit reached','sol'),'Claude Opus: usage limit reached — trying GPT Sol');
  assert.equal(wf.sourceNotice('local','not running'),'Unsloth: not running');
});

test('set_model_waterfall orders sources but can never touch allow_paid_usage; only the coordinator sets another worker',()=>{
  const {DatabaseSync}=require_sqlite();
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE bots(id INTEGER PRIMARY KEY,template TEXT,model_waterfall TEXT,allow_paid_usage INTEGER DEFAULT 0)');
  db.exec("INSERT INTO bots(id,template) VALUES(1,'orchestrator'),(2,'builder'),(3,'builder')");
  const query=sql=>db.prepare(sql);
  const ctx=id=>({bot:{id,template:id===1?'orchestrator':'builder'},query});
  const set=(args,c)=>orchestration.execute('set_model_waterfall',args,c);
  assert.deepEqual(set({botId:2,waterfall:['sol','claude-opus','local']},ctx(1)).waterfall,['sol','claude-opus','local']);
  assert.equal(db.prepare('SELECT model_waterfall FROM bots WHERE id=2').get().model_waterfall,'["sol","claude-opus","local"]');
  assert.throws(()=>set({botId:2,waterfall:['sol'],allow_paid_usage:1},ctx(1)),/accepts only botId and waterfall/);
  assert.throws(()=>set({botId:2,waterfall:['not-a-tier']},ctx(1)),/Unknown model tier/);
  assert.throws(()=>set({botId:3,waterfall:['sol']},ctx(2)),/Only the coordinator/);
  assert.equal(set({botId:2,waterfall:[]},ctx(1)).default,true);
  assert.equal(db.prepare('SELECT model_waterfall FROM bots WHERE id=2').get().model_waterfall,null);
  assert.equal(db.prepare('SELECT allow_paid_usage FROM bots WHERE id=2').get().allow_paid_usage,0);
  const schema=orchestration.tools.find(t=>t.function.name==='set_model_waterfall').function.parameters;
  assert.ok(!('allow_paid_usage' in schema.properties)&&schema.additionalProperties===false);
});
function require_sqlite(){return process.getBuiltinModule('node:sqlite');}

// --- End to end through the real runner with a fake Codex app-server -------------------
const fakeCLI=String.raw`const fs=require('node:fs'),readline=require('node:readline');
const send=v=>process.stdout.write(JSON.stringify(v)+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
  let m;try{m=JSON.parse(line);}catch{return;}
  if(m.id==null)return;
  let result={};
  if(m.method==='account/read')result={account:{type:'chatgpt',planType:'fixture'}};
  else if(m.method==='model/list')result={data:[{id:'fixture',model:'gpt-fixture-luna',displayName:'Fixture',supportedReasoningEfforts:[]}]};
  else if(m.method==='thread/start')result={thread:{id:'t',ephemeral:true}};
  else if(m.method==='turn/start'){
    const mode=fs.readFileSync('fixture-mode.txt','utf8').trim();send({id:m.id,result:{turn:{id:'turn'}}});
    if(mode==='limit')send({method:'turn/completed',params:{turn:{status:'failed',error:{message:'You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Dec 21st, 2026 9:02 PM.'}}}});
    else{send({method:'item/completed',params:{item:{type:'agentMessage',text:'WATERFALL_DONE'}}});send({method:'turn/completed',params:{turn:{status:'completed'}}});}
    return;
  }
  send({id:m.id,result});
});`;
fs.writeFileSync(path.join(root,'app-server'),fakeCLI);process.chdir(root);
const {runBot}=await import('../runner.js');
const {db,q,botDir}=await import('../db.js');
function worker(name,waterfall,mode,extra={}){
  const id=Number(q('INSERT INTO bots(name,model,default_model,effort,instructions,tools,approval_rules,allow_rules,model_waterfall) VALUES(?,?,?,?,?,?,?,?,?)').run(name,'','','low','fixture','[]','[]','[]',waterfall?JSON.stringify(waterfall):null).lastInsertRowid);
  fs.writeFileSync(path.join(botDir(id),'app-server'),fakeCLI);fs.writeFileSync(path.join(botDir(id),'fixture-mode.txt'),mode);return id;
}
async function finish(runId){
  for(let i=0;i<300;i++){const run=q('SELECT status,last_error,actual_model FROM runs WHERE id=?').get(runId);if(['done','paused','error','needs_review','stopped'].includes(run.status))return run;await new Promise(r=>setTimeout(r,100));}
  throw new Error('run did not finish');
}
const events=(runId,type)=>q('SELECT body FROM task_events WHERE run_id=? AND type=? ORDER BY id').all(runId,type).map(r=>JSON.parse(r.body));

test('end to end: a source outside the plan is skipped with its true reason and the next entry runs',async()=>{
  const botId=worker('Waterfall skip',['sol','luna','local'],'ok');
  const runId=runBot({botId,thread:'bot:'+botId,prompt:'Say done',source:'api'});
  const run=await finish(runId);
  assert.equal(run.status,'done',run.last_error);assert.equal(run.actual_model,'gpt-fixture-luna');
  const skipped=events(runId,'provider.unavailable');
  assert.equal(skipped.length,1);assert.equal(skipped[0].message,'GPT Sol: GPT Sol is not included in the connected ChatGPT plan — trying GPT Luna');
  assert.deepEqual(events(runId,'route.selected')[0].waterfall,['sol','luna','local']);
  assert.ok(q("SELECT id FROM messages WHERE run_id=? AND kind='note' AND body LIKE 'GPT Sol:%'").get(runId),'owner-visible notice posted');
});

test('end to end: a Codex usage limit falls to the next entry; with none left the run pauses listing every source',async()=>{
  codex.clearCodexLimit();
  const botId=worker('Waterfall exhausted',['luna','local'],'limit');
  const runId=runBot({botId,thread:'bot:'+botId,prompt:'Say done',source:'api'});
  const run=await finish(runId);
  assert.equal(run.status,'paused');
  assert.match(run.last_error,/^No source in this agent's waterfall could run the task:\n• GPT Luna: usage limit reached \(resets Dec 21, 9:02 PM\)\n• Unsloth: /);
  assert.equal(events(runId,'provider.unavailable').length,2);assert.equal(events(runId,'waterfall.exhausted').length,1);
  assert.ok(q("SELECT id FROM messages WHERE run_id=? AND kind='error' AND body LIKE '%No source in this agent%'").get(runId),'owner notified');
  assert.ok(codex.codexLimited(),'Codex memo set so the next run skips it');
  const second=worker('Waterfall memo',['luna','local'],'ok');
  const next=runBot({botId:second,thread:'bot:'+second,prompt:'Say done',source:'api'});
  const r2=await finish(next);
  assert.equal(r2.status,'paused');assert.match(r2.last_error,/• GPT Luna: usage limit reached \(resets Dec 21, 9:02 PM\)/);
  codex.clearCodexLimit();
});
test.after(()=>{try{db.close();}catch{}});
