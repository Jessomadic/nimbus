// Private, flag-on bridge media and legacy stop composition.
import fs from 'node:fs';
import path from 'node:path';
import {MIME,MAX_FILE} from './openbubbles-protocol.js';

const LIMIT=10, ACTIVE="bot_id=? AND source='lumos' AND status IN ('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','paused')";
const idOK=v=>typeof v==='string'&&/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,199}$/.test(v);
const mimeOK=v=>MIME.includes(v)||/^(?:image|audio|video|text)\/[\w.+-]+$|^application\/pdf$/.test(v);

export function burstPorts({db,q,botId,dataDir,bridge,stopRun,safeName}) {
  db.exec("CREATE TABLE IF NOT EXISTS lumos_burst_media(event_id TEXT PRIMARY KEY, metadata TEXT NOT NULL);"+
    "CREATE TABLE IF NOT EXISTS lumos_burst_stop(key TEXT PRIMARY KEY, state TEXT NOT NULL);"+
    "CREATE TABLE IF NOT EXISTS lumos_burst_stop_run(run_id INTEGER PRIMARY KEY, key TEXT NOT NULL, outcome TEXT);");
  function remember(eventId,list){
    if(!Array.isArray(list)||!list.length)return;
    const rows=list.slice(0,LIMIT).map(a=>({
      id:idOK(a?.guid)?a.guid:null,
      name:safeName(typeof a?.transferName==='string'?a.transferName:''),
      mime:typeof a?.mimeType==='string'?a.mimeType.split(';',1)[0].trim().toLowerCase().slice(0,100):'',
    }));
    q('INSERT OR IGNORE INTO lumos_burst_media VALUES(?,?)').run(eventId,JSON.stringify(rows));
  }
  function mediaPlan(envelope) {
    const items=[],seen=new Set();
    for(const part of envelope.parts){
      const row=q('SELECT metadata FROM lumos_burst_media WHERE event_id=?').get(part.eventId);
      if(!row)continue;
      const rows=JSON.parse(row.metadata);
      const anchor=part.kind==='attachment'&&rows.some(r=>r.id===part.attachmentId);
      for(const [ordinal,r] of rows.entries()){
        if(items.length===LIMIT)break;
        const reason=!r.id?'invalid attachment metadata':!anchor?'unverified attachment reference':
          !mimeOK(r.mime)?'unsupported type':seen.has(r.id)?'duplicate attachment':null;
        if(!reason)seen.add(r.id);
        items.push({...r,eventId:part.eventId,ordinal,reason});
      }
      if(items.length===LIMIT)break;
    }
    const currentBot=botId();
    return {
      async load(signal,valid){
        await Promise.all(items.map(async item=>{
          if(item.reason)return;
          try {
            if(!valid()||signal.aborted)throw new Error();
            const res=await bridge('/api/v1/attachment/'+encodeURIComponent(item.id)+'/download',
              {raw:true,signal,redirect:'error'});
            const reader=res.body?.getReader();
            const discard=()=>{void reader?.cancel().catch(()=>{});};
            const length=Number(res.headers.get('content-length')||0);
            if(!res.ok||!reader||length>MAX_FILE||!valid()||signal.aborted){discard();throw new Error();}
            let size=0;const chunks=[];
            try{
              while(true){
                const {done,value}=await reader.read();
                if(!valid()||signal.aborted)throw new Error();
                if(done)break;
                size+=value.byteLength;if(size>MAX_FILE)throw new Error();
                chunks.push(Buffer.from(value));
              }
              if(!size)throw new Error();
            }finally{discard();}
            if(!valid()||signal.aborted||botId()!==currentBot)throw new Error();
            const dir=path.join(dataDir,'bots',String(currentBot),'inbox','burst-'+item.eventId);
            const file=path.join(dir,item.ordinal+'-'+item.name);
            fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(file,Buffer.concat(chunks,size),{flag:'wx'});
            item.path=file;item.size=size;
          }catch{item.reason='bridge media unavailable';}
        }));
      },
      ready(part){return items.some(i=>i.id===part.attachmentId&&i.eventId===part.eventId&&i.path);},
      decorate(envelope){
        return {...envelope,parts:envelope.parts.map(part=>{
          const files=items.filter(i=>i.eventId===part.eventId).map(i=>({
            name:i.name,mime:i.mime||'unknown',...(i.path?{path:i.path,size:i.size}:{reason:i.reason||'media deadline expired'}),
          }));
          if(!files.length)return part;
          const lines=files.map(f=>'- '+(f.path||'(not downloaded: '+f.reason+')')+' ('+f.mime+', '+f.name+')');
          return {...part,files,text:[part.text,'Attached files (use view_image for images):\n'+lines.join('\n')].filter(Boolean).join('\n\n')};
        })};
      },
    };
  }
  function stopActive({key}){
    const receiptRef='lumos-control:'+key;
    const found=q('SELECT state FROM lumos_burst_stop WHERE key=?').get(key);
    if(found)return {key,confirmed:found.state==='confirmed',receiptRef};
    const ids=q('SELECT id FROM runs WHERE '+ACTIVE+' ORDER BY id').all(botId()).map(r=>r.id);
    q("INSERT INTO lumos_burst_stop VALUES(?,'reserved')").run(key);
    let confirmed=true;
    for(const id of ids){
      // Per-run fence also blocks retries under a different command GUID.
      const saved=q('SELECT outcome FROM lumos_burst_stop_run WHERE run_id=?').get(id);
      if(saved){if(!saved.outcome)confirmed=false;continue;}
      q('INSERT INTO lumos_burst_stop_run VALUES(?,?,NULL)').run(id,key);
      try{
        const result=stopRun(id);
        if(result?.then){void Promise.resolve(result).catch(()=>{});throw new Error();}
        const code=result?.reasonCode;
        if(!((code==='stop_requested'&&result.requested===true)||(code==='stopped'&&result.changed===true)||
             code==='already_terminal'||code==='not_found'))throw new Error();
        q('UPDATE lumos_burst_stop_run SET outcome=? WHERE run_id=?').run(code,id);
      }catch{confirmed=false;}
    }
    q('UPDATE lumos_burst_stop SET state=? WHERE key=?').run(confirmed?'confirmed':'uncertain',key);
    return {key,confirmed,receiptRef,value:{requested:ids.length}};
  }
  return {remember,mediaPlan,stopActive};
}
