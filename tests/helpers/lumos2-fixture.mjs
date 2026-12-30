// Shared synthetic fixture for the Lumos 2.0 tests. Uses the real runtime modules with
// temporary databases, a fake message bridge and a chat id shaped like the live one (a bare UUID).
// Nothing here opens nimbus.db, the live settings or the network.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
export const RUNTIME=(process.env.LUMOS_RUNTIME||fileURLToPath(new URL('../../runtime',import.meta.url))).replaceAll('\\','/');
export const load=name=>import(pathToFileURL(RUNTIME+'/'+name).href);
export const OWNER='tel:+15550000001',CHAT='11111111-2222-4333-8444-555555555555',ACCOUNT='mailto:fixture-bot@example.test',TOKEN='fixture-token-'+'x'.repeat(24);
export const IDENTITY=Object.freeze({account:ACCOUNT,owner:OWNER,chat:CHAT});
export const SCOPE=Object.freeze({owner:OWNER,audience:'direct',chat:CHAT});
export const ROUTE=Object.freeze({owner:OWNER,chat:CHAT,bot:ACCOUNT,token:TOKEN,direct:true});
export const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
export const guid=n=>'aaaaaaaa-bbbb-4ccc-8ddd-'+String(n).padStart(12,'0');
export const SCHEMA=`CREATE TABLE bots(id INTEGER PRIMARY KEY,name TEXT,tools TEXT,template TEXT,model TEXT);
CREATE TABLE rooms(id INTEGER PRIMARY KEY,name TEXT,lead_bot_id INTEGER,bots_can_talk INTEGER);
CREATE TABLE room_members(room_id INTEGER,bot_id INTEGER);
CREATE TABLE runs(id INTEGER PRIMARY KEY,bot_id INTEGER,thread TEXT,prompt TEXT,status TEXT,source TEXT,parent_run INTEGER,last_error TEXT,origin_request_id TEXT,actual_model TEXT,ended_at INTEGER);
CREATE TABLE messages(id INTEGER PRIMARY KEY,thread TEXT,author TEXT,kind TEXT,body TEXT,run_id INTEGER);`;
// Removed once every test has closed its databases.
const made=[];after(()=>{for(const dir of made)try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
export function tempDir(_t,name='lumos-live-'){const dir=fs.mkdtempSync(join(os.tmpdir(),name));made.push(dir);return dir;}

// A hand-made provisioned context store: authority row, policy ledger, one published index.
export async function handProvision(dir,{thread,docs}){
  const {composeOneChatContextHost}=await load('lumos-context/host-compose.mjs');
  const {createContextService}=await load('lumos-context/service.mjs');
  const {openContextPolicy}=await load('lumos-context/context-policy.mjs');
  const {openContextIndex}=await load('lumos-context/context-index.mjs');
  const bound={owner:OWNER,audience:'direct'},file=n=>join(dir,n+'.db');
  const storage={publicationFile:file('publication'),policyFile:()=>file('policy'),indexFile:(_s,g)=>file('index-'+g)};
  const ledger=openContextPolicy(file('policy'),bound);ledger.admitSource('lumos-imessage');ledger.close();
  const index=openContextIndex(file('index-g1'),bound);for(const d of docs)index.upsert(d);index.close();
  const authority=new DatabaseSync(file('authority'));
  authority.exec('CREATE TABLE lumos_context_authority(account TEXT,owner TEXT,audience TEXT,chat TEXT,active INTEGER,epoch INTEGER,fingerprint TEXT)');
  authority.prepare('INSERT INTO lumos_context_authority VALUES(?,?,?,?,1,1,?)').run(ACCOUNT,OWNER,'direct',CHAT,sha(file('policy')));
  const host=composeOneChatContextHost({enabled:true,direct:true,authorityFile:file('authority'),storage,account:ACCOUNT,owner:OWNER,chat:CHAT,thread,serializeAdmission:(_op,commit)=>commit()});
  const service=createContextService({enabled:true,resolveScope:i=>i===IDENTITY?SCOPE:null,readPolicyState:()=>host.readPolicyState(IDENTITY,SCOPE),storage});
  try{assert.equal(await service.publish(IDENTITY,{generation:'g1',reconciledEpoch:1}),true,'fixture index publishes');}finally{service.close();}
  return {host,revoke(){authority.exec('UPDATE lumos_context_authority SET active=0');},close(){authority.close();}};
}

// createLumos on a temporary database. options.context: undefined (off) or {host}.
export async function lumosFixture(t,{flags={},host=null,extra={},dir=tempDir(t),db}={}){
  const {createLumos}=await load('lumos.js');
  const own=!db;db??=new DatabaseSync(':memory:');if(own)db.exec(SCHEMA);
  if(!db.prepare('SELECT 1 FROM bots WHERE id=7').get())db.prepare(`INSERT INTO bots VALUES(7,'Lumos','["openbubbles_operation"]',NULL,'auto')`).run();
  const net=[],enqueued=[],logs=[];let sends=0;
  const conf={lumos:{enabled:true,botId:7,homeDir:dir,ingressPort:0,bridgeUrl:'http://fixture.invalid',completeUrl:'http://fixture.invalid/complete',topicTimeoutSeconds:2,...flags}};
  const lumos=createLumos({db,getConfig:()=>conf,loadRoute:()=>ROUTE,
    insertRun:r=>Number(db.prepare("INSERT INTO runs(bot_id,thread,prompt,status,source,origin_request_id) VALUES(?,?,?,'queued',?,?)").run(r.botId,r.thread,r.prompt,r.source,r.originRequestId).lastInsertRowid),
    enqueue:id=>{enqueued.push(id);},stopRun:()=>({requested:true,reasonCode:'stop_requested'}),dataDir:dir,parseBot:b=>b,
    classify:async()=>JSON.stringify({target:'NEW',label:'Legacy topic'}),
    fetchImpl:async(url,init={})=>{const u=new URL(url);assert.equal(u.hostname,'fixture.invalid');
      const body=typeof init.body==='string'?JSON.parse(init.body):null;net.push({p:u.pathname,method:init.method||'GET',body});
      if(u.pathname.startsWith('/api/v1/message/'))return Response.json({status:200,data:{guid:'sent-'+(++sends),tempGuid:body?.tempGuid,accepted:true}});
      return Response.json(u.pathname.startsWith('/api/v1/events')?{status:200,data:[]}:{status:200,data:{}});},
    clock:{setInterval:()=>({unref(){}}),clearInterval(){}},log:{error(...s){logs.push(s.join(' '));},warn(...s){logs.push(s.join(' '));}},
    ...(host?{oneChatContextHost:host}:{}),...extra});
  t.after(async()=>{await lumos.stop();if(own)db.close();});
  assert.equal((await lumos.start()).ready,true);
  let next=0;
  async function post(text,{chat=CHAT,sender=OWNER}={}){
    const id=guid(++next);
    const r=lumos.handleWebhook({'x-password':TOKEN},JSON.stringify({type:'new-message',_lumos_relay:true,
      _lumos_event:{sequence:100+next,chat_guid:chat,guid:id,sender,is_from_me:false,kind:'message'},data:{guid:id,chatIdentifier:OWNER,text,sender,isFromMe:false,attachments:[]}}));
    await lumos.processInbox();return {status:r.status,guid:id};
  }
  const finishRun=(id,body)=>{const r=db.prepare('SELECT thread FROM runs WHERE id=?').get(id);db.prepare("UPDATE runs SET status='done' WHERE id=?").run(id);
    db.prepare("INSERT INTO messages(thread,author,kind,body,run_id) VALUES(?,'7','text',?,?)").run(r.thread,body,id);};
  return {lumos,db,conf,post,finishRun,net,enqueued,logs,dir,runs:()=>db.prepare('SELECT * FROM runs ORDER BY id').all(),
    texts:()=>net.filter(n=>n.p==='/api/v1/message/text').map(n=>n.body),inbox:g=>db.prepare('SELECT * FROM lumos_inbox WHERE guid=?').get(g),
    delivery:id=>db.prepare('SELECT * FROM lumos_delivery WHERE run_id=?').get(id)};
}
export function mapPrimary(db,thread='room:900'){
  db.prepare("INSERT OR IGNORE INTO rooms(id,name,lead_bot_id,bots_can_talk) VALUES(900,'Lumos: one conversation',7,0)").run();
  db.prepare("INSERT INTO ob_topic VALUES('lumos',1,'primary',?)").run(thread);
  db.prepare("INSERT INTO lumos_state VALUES('one_chat_primary','primary')").run();
  return thread;
}
