// Builds and maintains the private context store for Lumos 2.0 from Lumos's own history, and hands
// createLumos the trusted host it needs. Everything here is host-owned: no identity, path or
// permission comes from message text. If anything is wrong the store reports it and Lumos keeps
// answering without history.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {composeOneChatContextHost} from './lumos-context/host-compose.mjs';
import {createContextService} from './lumos-context/service.mjs';
import {openContextPolicy} from './lumos-context/context-policy.mjs';
import {openContextIndex} from './lumos-context/context-index.mjs';

const SOURCE='lumos-imessage',MAX_BODY=8000,MAX_DOCS=5000;
const sha=v=>createHash('sha256').update(v).digest('hex');
export const enabledIn=l=>l?.enabled===true&&l.oneChat===true&&l.oneChatDatabaseContext===true;
// Same day and time two calendar months earlier; a missing day becomes the last day of that month.
export function twoMonthsBefore(ms){
  const d=new Date(ms),day=d.getDate();d.setDate(1);d.setMonth(d.getMonth()-2);
  d.setDate(Math.min(day,new Date(d.getFullYear(),d.getMonth()+1,0).getDate()));return d.getTime();
}

export function createLumosContext({db,getConfig,loadRoute,dataDir,redact=v=>v,now=Date.now,log=console}){
  const dir=path.join(dataDir,'lumos','context'),file=n=>path.join(dir,n+'.db');
  const q=sql=>db.prepare(sql);
  const storage={publicationFile:file('publication'),policyFile:()=>file('policy'),indexFile:(_s,g)=>file('index-'+g)};
  let host=null,identity=null,scope=null,publishing=false,running=null,timer=null;
  const state={ready:false,reason:'not started',messages:0,builtAt:null,digest:null};
  const on=()=>enabledIn(getConfig().lumos);
  const mapped=id=>{const t=id&&q("SELECT thread FROM ob_topic WHERE binding='lumos' AND generation=1 AND topic=?").get(id)?.thread;
    return t&&q('SELECT 1 FROM rooms WHERE id=?').get(Number(t.slice(5)))?t:null;};
  const primary=()=>q("SELECT value FROM lumos_state WHERE key='one_chat_primary'").get()?.value||null;

  // The conversation Lumos is already in becomes the one conversation; it is never switched later.
  function choosePrimary(){
    if(mapped(primary()))return true;
    const ids=[q("SELECT value FROM lumos_state WHERE key='current'").get()?.value,...q('SELECT id FROM lumos_topics ORDER BY updated_at DESC').all().map(r=>r.id)];
    let id=ids.find(mapped);
    db.exec('BEGIN IMMEDIATE');
    try{
      if(!id){
        const bot=getConfig().lumos.botId,room=Number(q("INSERT INTO rooms(name,lead_bot_id,bots_can_talk) VALUES('Lumos',?,0)").run(bot).lastInsertRowid);
        q('INSERT INTO room_members(room_id,bot_id) VALUES(?,?)').run(room,bot);id='one-chat';
        q("INSERT OR REPLACE INTO ob_topic VALUES('lumos',1,?,?)").run(id,'room:'+room);
      }
      q("INSERT INTO lumos_state(key,value) VALUES('one_chat_primary',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(id);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return !!mapped(id);
  }

  // Replies that carry a context stamp are only sent while the same generation is current.
  const outstanding=()=>!!q("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lumos_context_stamp'").get()&&
    !!q("SELECT 1 FROM lumos_delivery d JOIN lumos_context_stamp s ON s.run_id=d.run_id WHERE d.state IN ('group-pending','waiting','replying') LIMIT 1").get();

  function history(){
    const from=Math.floor(twoMonthsBefore(now())/1000),docs=[];
    const when=t=>new Date(t*1000).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short'});
    const add=(nativeId,t,who,text)=>{text=String(redact(String(text||''))).replace(/\0/g,'').toWellFormed().trim();
      if(text)docs.push({sourceId:SOURCE,nativeId,revision:1,kind:'message',title:when(t),locator:'lumos://imessage/'+nativeId,body:(who+' ('+when(t)+'): '+text).slice(0,MAX_BODY),t});};
    const owner=String(getConfig().lumos.ownerName||'Owner').trim()||'Owner';
    for(const r of q("SELECT guid,received_at,payload FROM lumos_inbox WHERE received_at>=? AND state='ingested' ORDER BY received_at DESC LIMIT ?").all(from,MAX_DOCS))
      {let text='';try{text=JSON.parse(r.payload).data?.text;}catch{}add(r.guid,r.received_at,owner,text);}
    for(const r of q("SELECT d.run_id,d.updated_at,(SELECT m.body FROM messages m WHERE m.run_id=d.run_id AND m.kind='text' AND m.author=? ORDER BY m.id DESC LIMIT 1) AS body FROM lumos_delivery d WHERE d.updated_at>=? AND d.state='replied' ORDER BY d.updated_at DESC LIMIT ?")
      .all(String(getConfig().lumos.botId),from,MAX_DOCS))add('reply-'+r.run_id,r.updated_at,'Lumos',r.body);
    docs.sort((a,b)=>b.t-a.t);
    return docs.slice(0,MAX_DOCS).map(({t,...d})=>d);
  }

  function authority(){
    const a=new DatabaseSync(file('authority'));
    try{
      a.exec('CREATE TABLE IF NOT EXISTS lumos_context_authority(account TEXT,owner TEXT,audience TEXT,chat TEXT,active INTEGER,epoch INTEGER,fingerprint TEXT,PRIMARY KEY(account,owner,audience,chat))');
      const key=[identity.account,identity.owner,'direct',identity.chat];
      const row=a.prepare('SELECT active,fingerprint FROM lumos_context_authority WHERE account=? AND owner=? AND audience=? AND chat=?').get(...key);
      if(row)return row;
      // First use only. An existing row is never re-activated or rewritten here.
      if(!fs.existsSync(file('policy'))){const p=openContextPolicy(file('policy'),{owner:identity.owner,audience:'direct'});try{p.admitSource(SOURCE);}finally{p.close();}}
      const fingerprint=sha(fs.readFileSync(file('policy')));
      a.prepare('INSERT INTO lumos_context_authority VALUES(?,?,?,?,1,1,?)').run(...key,fingerprint);
      return {active:1,fingerprint};
    }finally{a.close();}
  }
  const published=()=>{if(!fs.existsSync(storage.publicationFile))return null;
    const p=new DatabaseSync(storage.publicationFile,{readOnly:true});
    try{const r=p.prepare('SELECT revision,pointer FROM lumos_search_publication WHERE scope_key=?').get(JSON.stringify([identity.owner,'direct',identity.chat]));
      return r?{revision:Number(r.revision),...JSON.parse(r.pointer)}:null;}catch{return null;}finally{p.close();}};
  const settle=(ready,reason)=>{state.ready=ready;state.reason=reason;return {...status()};};

  async function build(){
    if(!on())return settle(false,'switched off');
    const r=loadRoute(getConfig().lumos);
    if(r.direct!==true)return settle(false,'the chat is not a verified private chat');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    identity=Object.freeze({account:r.bot,owner:r.owner,chat:r.chat});scope=Object.freeze({owner:r.owner,audience:'direct',chat:r.chat});
    if(!choosePrimary())return settle(false,'no Lumos conversation');
    host=composeOneChatContextHost({enabled:true,direct:true,authorityFile:file('authority'),storage,...identity,thread:()=>mapped(primary()),
      // One process owns every writer. While a new index is being published nothing is admitted.
      serializeAdmission:(_operation,commit)=>publishing?null:commit()});
    const row=authority();
    if(row.active!==1)return settle(false,'history use was revoked');
    if(sha(fs.readFileSync(file('policy')))!==row.fingerprint)return settle(false,'the history policy does not match its record');
    const docs=history(),digest=sha(JSON.stringify(docs)),current=published();
    const healthy=()=>!!host.currentAuthority(identity);
    if(current&&current.generation==='h'+digest.slice(0,24)&&healthy()){Object.assign(state,{messages:docs.length,digest});return settle(true,'up to date');}
    if(outstanding())return settle(healthy(),'waiting for a reply to finish');
    const generation='h'+digest.slice(0,24),target=file('index-'+generation);
    if(current?.generation!==generation)for(const s of ['','-journal','-wal','-shm'])fs.rmSync(target+s,{force:true});
    const index=openContextIndex(target,{owner:identity.owner,audience:'direct'});
    try{for(const d of docs)index.upsert(d);}finally{index.close();}
    // Checked and closed in the same turn: no run can be stamped with the old index from here on.
    if(outstanding())return settle(healthy(),'waiting for a reply to finish');
    publishing=true;
    const service=createContextService({enabled:true,resolveScope:i=>i===identity?scope:null,readPolicyState:()=>host.readPolicyState(identity,scope),storage});
    try{
      if(await service.publish(identity,{generation,reconciledEpoch:1,expectedPublicationRevision:current?.revision??0})!==true)return settle(healthy(),'the new index was not accepted');
    }finally{service.close();publishing=false;}
    Object.assign(state,{messages:docs.length,digest,builtAt:now()});
    for(const name of fs.readdirSync(dir))if(/^index-h[0-9a-f]{24}\.db$/.test(name)&&name!=='index-'+generation+'.db')try{fs.rmSync(path.join(dir,name),{force:true});}catch{}
    return settle(healthy(),healthy()?'up to date':'the published index could not be read back');
  }
  function refresh(){
    return running??=build().catch(error=>{log.error('Lumos context:',error.message);return settle(false,error.message);}).finally(()=>{running=null;});
  }
  function status(){return {enabled:on(),...state,digest:undefined};}
  // A stable object for createLumos. It denies everything until the store is ready.
  const facade=Object.freeze({
    get storage(){return host?.storage;},
    resolveBinding:i=>on()&&host?host.resolveBinding(i):null,
    readPolicyState:(i,s)=>on()&&host?host.readPolicyState(i,s):null,
    currentAuthority:i=>on()&&host&&!publishing?host.currentAuthority(i):null,
    admit:(i,operation,submit)=>on()&&host?host.admit(i,operation,submit):null,
  });
  return {host:facade,refresh,status,
    async start({everyMs=300000}={}){const first=await refresh();timer=setInterval(()=>{if(on())refresh();},everyMs);timer.unref?.();return first;},
    async stop(){clearInterval(timer);timer=null;await running;}};
}
