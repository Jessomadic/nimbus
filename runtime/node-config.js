import path from 'node:path';
// The rules for local.nodes in the settings (see nodes.js). No other imports: config.js checks them on every read.
export const MAIN='main';
export function validateNodes(c){
  const nodes=c.local.nodes;if(nodes==null)return;
  if(!Array.isArray(nodes)||nodes.length>32)throw new Error('local.nodes must be a list of at most 32 computers');
  const ids=new Set([MAIN]),ports=new Set([new URL(c.local.baseUrl).port,String(c.local.fast?.port??'')]);
  const text=(v,max)=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!/[\r\n\0]/.test(v),model=v=>text(v,1000)&&path.isAbsolute(v)&&/\.gguf$/i.test(v);
  for(const n of nodes){
    if(!/^[a-z0-9-]{1,40}$/.test(n?.id||'')||ids.has(n.id))throw new Error('Each computer in local.nodes needs its own short id');ids.add(n.id);
    if(!text(n.name,60)||!text(n.model,200)||typeof n.enabled!=='boolean')throw new Error(`local.nodes ${n.id}: name, model and enabled are required`);
    if(!Number.isInteger(n.contextTokens)||n.contextTokens<4096||n.contextTokens>1000000)throw new Error(`local.nodes ${n.id}: contextTokens is not valid`);
    for(const [key,max] of [['draftTokens',6],['keepFreeMiB',100000]])if(n[key]!=null&&(!Number.isInteger(n[key])||n[key]<0||n[key]>max))throw new Error(`local.nodes ${n.id}: ${key} is not valid`);
    if(n.start==='here'){
      if(!Number.isInteger(n.port)||n.port<1024||n.port>65535||ports.has(String(n.port)))throw new Error(`local.nodes ${n.id}: port is not valid or already used`);ports.add(String(n.port));
      if(!model(n.file)||n.images!=null&&!model(n.images))throw new Error(`local.nodes ${n.id}: file and images must be full paths of .gguf files`);
    }else if(n.start==='there'){
      let url;try{url=new URL(n.url);}catch{}
      if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error(`local.nodes ${n.id}: url is not valid`);
    }else throw new Error(`local.nodes ${n.id}: start must be here or there`);
  }
}
