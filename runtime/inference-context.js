import {createHash} from 'node:crypto';
import {isCutoffNotice,isCutThought} from './local-cutoff.js';
const DEFAULT_TOOL_CHARS=12000;
const HOST_BUDGET_NOTICE='Nimbus host budget notice: ';
const RECENT_INDEX=40;
const PARTIAL_NOTE='Partial inference preview only. The full canonical tool result is retained by Nimbus; use a targeted read or the action journal before claiming complete inspection.';

function characterLimit(value,label){
  const limit=value===undefined?DEFAULT_TOOL_CHARS:value;
  if(!Number.isSafeInteger(limit)||limit<256||limit>1000000)throw new RangeError(`${label} must be an integer from 256 to 1000000`);
  return limit;
}
function boundedText(text,maxChars){
  if(text.length<=maxChars)return text;
  const preview=length=>JSON.stringify({truncated:true,originalCharacters:text.length,preview:text.slice(0,length),notice:PARTIAL_NOTE});
  // JSON escaping can expand the preview. Bound the complete serialized result,
  // not just the raw prefix; keep it valid JSON even at the limit.
  let low=0,high=Math.min(text.length,maxChars);
  while(low<high){const middle=Math.ceil((low+high)/2);if(preview(middle).length<=maxChars)low=middle;else high=middle-1;}
  return preview(low);
}

// Model-only text for one tool result. Small results keep their exact JSON;
// large results become an explicitly partial, valid JSON preview. The input is
// never modified. Numeric maxChars is accepted as a shorthand for the options.
export function toolResultText(result,options={}){
  const maxChars=characterLimit(typeof options==='number'?options:options?.maxChars,'maxChars');
  return boundedText(JSON.stringify(result??null),maxChars);
}

// Canonical history/journals remain complete. Only string content on tool
// messages in this cloned inference view is bounded. User/system instructions,
// assistant tool arguments and call IDs are retained byte-for-byte.
export function boundedInferenceMessages(messages,{maxToolChars=DEFAULT_TOOL_CHARS}={}){
  if(!Array.isArray(messages))throw new TypeError('Inference messages must be an array');
  const limit=characterLimit(maxToolChars,'maxToolChars'),copy=structuredClone(messages);
  for(const message of copy)if(message?.role==='tool'&&typeof message.content==='string')message.content=boundedText(message.content,limit);
  return copy;
}

const EARLIER_NOTE='Nimbus host note: older finished parts of this conversation are not included here because of the size of this model\'s window. Nothing was deleted; look them up with the history or session search tools when they matter. This note is not a request.';
// A continuing conversation grows for ever, so its oldest finished turns leave the inference
// view first. `earlier` counts the messages before the current request. A turn is finished when
// its last message is an ordinary reply; a request that was never answered always stays, and so
// does everything from the current request on. The two newest finished turns go only when needed.
export function dropFinishedTurns(messages,{earlier=0,maxChars,maxToolChars=DEFAULT_TOOL_CHARS,cut=0.25,keep=2}){
  const first=messages.findIndex(message=>message?.role!=='system'),end=Math.min(earlier,messages.length);
  if(first<0||end<=first)return messages;
  const sizes=boundedInferenceMessages(messages,{maxToolChars}).map(message=>JSON.stringify(message).length+1);
  let over=sizes.reduce((a,b)=>a+b,1)-maxChars;
  if(over<=0)return messages;
  const turns=[];
  for(let i=first;i<end;i++){if(messages[i].role==='user'||!turns.length)turns.push({start:i,end:i});else turns.at(-1).end=i;}
  const finished=turns.filter(({start,end})=>{
    const last=messages[end];
    return messages[start].role==='user'&&last.role==='assistant'&&!last.tool_calls?.length&&typeof last.content==='string'&&last.content.trim()&&
      !messages.slice(start,end+1).some(message=>{if(message.role!=='tool')return false;try{return JSON.parse(message.content)?.uncertain===true;}catch{return false;}});
  });
  // Whole steps, as below: the start of the prompt then stays the same for several turns.
  const chunk=Math.max(1,Math.floor(maxChars*cut));over=Math.ceil((over+EARLIER_NOTE.length+40)/chunk)*chunk;
  const gone=new Set();let removed=0;
  for(const turn of finished.slice(0,keep?-keep:undefined)){if(removed>=over)break;for(let i=turn.start;i<=turn.end;i++){gone.add(i);removed+=sizes[i];}}
  if(!gone.size)return messages;
  const at=Math.min(...gone);
  return messages.flatMap((message,i)=>i===at?[{role:'user',content:EARLIER_NOTE}]:gone.has(i)?[]:[message]);
}

// What a step did, in a few words, for the index of the steps that left the window. With only the tool's name
// there the model did not know any more what it had changed or run: the Builder of task 3176 remembered its own test
// wrongly and spent 4,000 tokens on that. The text of its newest changes stays for the same reason.
const WROTE_STEPS=4,WROTE_CHARS=900;
export function stepNote(call,resultText){
  const read=text=>{try{return JSON.parse(text);}catch{return null;}},args=read(call?.function?.arguments),result=read(resultText),name=call?.function?.name;
  if(!args||typeof args!=='object')return{};
  const file=value=>String(value??'').replace(/\\/g,'/').split('/').slice(-2).join('/'),paths=text=>text.replace(/\b[A-Za-z]:[\\/][^\s"']+/g,file);
  const line=(text,max,end)=>{const s=String(text??'').replace(/\s+/g,' ').trim();return s.length<=max?s:end?'…'+s.slice(1-max):s.slice(0,max-1)+'…';};
  const cut=text=>text.length<=WROTE_CHARS?text:text.slice(0,WROTE_CHARS)+'…';
  if(name==='apply_patch'&&Array.isArray(args.edits))return{did:line([...new Set(args.edits.map(edit=>file(edit?.path)))].join(', '),120),wrote:cut(args.edits.map(edit=>String(edit?.newText??edit?.content??'')).join('\n---\n'))};
  if(name==='write_file')return{did:file(args.path),wrote:cut(String(args.content??''))};
  if(name==='read_file')return{did:file(args.path)+(args.startLine?` lines ${args.startLine}-${args.endLine??'end'}`:'')};
  if(name==='code_search')return{did:line(`"${line(args.query,60)}" in ${file(args.path)}`,110)};
  if(name==='exec_command'||name==='write_stdin'){
    const ended=result&&(result.status==='done'||result.status==='failed'||Number.isInteger(result.exitCode));
    return{did:[args.command&&line(paths(String(args.command)),130),ended&&`exit ${result.exitCode??'?'}: ${line(paths(String(result.output??'')),90,true)}`].filter(Boolean).join(' -> ')||undefined};
  }
  return{};
}
// Notes of the coordinator and the host name the next step. They stay, but once a change went through after them,
// that step is probably done ("Do NOT read any more files" was still obeyed three hours later, task 3176).
const STEP_NOTE=/^Nimbus (?:coordinator task context|host continuation) \(/;
const OLD_STEP_NOTE='(Nimbus: this note is older than your latest change. What it says about the state and the next step may be done already.)\n';

// Fit the aggregate history, not just each individual tool result. Keep every
// user instruction, ordinary reply and unfinished/uncertain exchange verbatim.
// Older completed exchanges can leave the inference view as intact pairs; their
// exact arguments/results stay in the canonical checkpoint and action journal.
export function fitInferenceMessages(messages,{maxChars=240000,maxToolChars=DEFAULT_TOOL_CHARS,cut,earlier=0}={}){
  if(!Number.isSafeInteger(maxChars)||maxChars<256)throw new RangeError('maxChars must be an integer of at least 256');
  if(earlier>0){
    let failure;
    for(const keep of [2,0]){
      try{return fitInferenceMessages(dropFinishedTurns(messages,{earlier,maxChars,maxToolChars,cut,keep}),{maxChars,maxToolChars,cut});}
      catch(error){if(error.code!=='inference_context_capacity')throw error;failure=error;}
    }
    throw failure;
  }
  const copy=boundedInferenceMessages(messages,{maxToolChars});
  if(JSON.stringify(copy).length<=maxChars)return copy;
  const groups=[];
  for(let i=0;i<copy.length;i++){
    const calls=copy[i]?.role==='assistant'&&copy[i].tool_calls;
    if(!calls?.length)continue;
    const results=copy.slice(i+1,i+1+calls.length);
    const ids=new Set(calls.map(call=>call.id));
    if(ids.size!==calls.length||results.length!==calls.length||results.some(result=>result.role!=='tool'||!ids.delete(result.tool_call_id))||ids.size)continue;
    const evidence=results.map((result,offset)=>{
      try{return JSON.parse(messages[i+1+offset].content);}catch{return null;}
    });
    if(evidence.some(result=>result?.uncertain))continue;
    groups.push({start:i,end:i+calls.length,calls:calls.map(call=>{
      const result=results.find(result=>result.tool_call_id===call.id);
      let outcome;try{const parsed=JSON.parse(messages[i+1+results.indexOf(result)].content);outcome=parsed?.error||parsed?.denied?'error':'returned';}catch{outcome='returned';}
      return{id:call.id,name:call.function?.name,outcome,...stepNote(call,messages[i+1+results.indexOf(result)]?.content)};
    })});
    i+=calls.length;
  }
  const omitted=new Set(),index=[];
  // Host budget notices restate the current budget after each action, so only the latest
  // still applies. They are Nimbus's own messages, not the user's; earlier ones go first.
  const notices=copy.flatMap((message,i)=>message?.role==='user'&&typeof message.content==='string'&&message.content.startsWith(HOST_BUDGET_NOTICE)?[i]:[]);
  for(const i of notices.slice(0,-1))omitted.add(i);
  // The same for a notice about a cut-off answer and the thought handed back with it, once the model has
  // acted on them: a change went through, or it did something and was cut off again later. Until then
  // they hold its plan. (Task 3176: 21,000 characters of such leftovers stayed for hours and took a third of
  // the window, so every cut took the files it had just read instead, and it read them again.)
  const cutNotices=copy.flatMap((message,i)=>isCutoffNotice(message)?[i]:[]),dealt=new Set();
  const changed=group=>group.calls.some(call=>/^(apply_patch|write_file)$/.test(call.name)&&call.outcome==='returned');
  for(const i of cutNotices){
    const next=groups.find(group=>group.start>i);
    if(!next||!groups.some(group=>group.start>i&&changed(group))&&cutNotices.at(-1)<next.start)continue;
    dealt.add(i);if(isCutThought(copy[i-1]))dealt.add(i-1);
  }
  for(const i of dealt)omitted.add(i);
  const lastChange=groups.findLast(changed)?.start??-1;
  for(const [i,message] of copy.entries())if(i<lastChange&&message?.role==='user'&&typeof message.content==='string'&&STEP_NOTE.test(message.content))message.content=OLD_STEP_NOTE+message.content;
  let first;
  const recent=()=>{
    const list=index.slice(-RECENT_INDEX),written=list.filter(step=>step.wrote&&step.outcome==='returned').slice(-WROTE_STEPS);
    return list.map(step=>{if(step.wrote===undefined||written.includes(step))return step;const {wrote:_,...rest}=step;return rest;});
  };
  const indexText=()=>{
    if(index.length<=RECENT_INDEX)return JSON.stringify(recent());
    // A long task can drop hundreds of exchanges: keep the most recent ones by id and
    // count the older ones per tool, with the first and last id of each.
    const older={};
    for(const call of index.slice(0,-RECENT_INDEX)){const entry=older[call.name]??={tool:call.name,returned:0,error:0,firstId:call.id};entry[call.outcome==='error'?'error':'returned']++;entry.lastId=call.id;}
    return JSON.stringify({earlier:Object.values(older),recent:recent()});
  };
  const summary=()=>({role:'assistant',content:'Partial inference history: earlier completed tool exchanges are indexed below. Full exact arguments and results remain in Nimbus canonical checkpoints and the action journal; use task_history or a targeted evidence read when details are needed. These are retained outcomes, not actions to replay. No user instructions were removed.\n'+indexText()});
  const render=()=>copy.flatMap((message,i)=>{
    const notice=i===first?[summary()]:[];
    return omitted.has(i)?notice:[...notice,message];
  });
  // Track the serialized size as messages leave instead of re-serializing the whole
  // history after each one: JSON of an array is "[" + items joined by "," + "]".
  const sizes=copy.map(message=>JSON.stringify(message).length);
  let kept=0,count=0;
  for(let i=0;i<copy.length;i++)if(!omitted.has(i)){kept+=sizes[i];count++;}
  const estimate=()=>{const extra=first===undefined?0:JSON.stringify(summary()).length,items=count+(first===undefined?0:1);return 2+kept+extra+Math.max(0,items-1);};
  const shorten=group=>{
    const results=[];for(let i=group.start+1;i<=group.end;i++)results.push(i);
    const full=results.map(i=>copy[i]),before=results.map(i=>sizes[i]),used=estimate()-before.reduce((a,b)=>a+b,0);
    for(let limit=Math.floor((maxChars-used)/results.length);limit>=512;limit=Math.floor(limit*0.85)){
      results.forEach((i,n)=>{copy[i]={...full[n],content:typeof full[n].content==='string'?boundedText(full[n].content,limit):full[n].content};});
      const view=render();
      if(JSON.stringify(view).length<=maxChars)return view;
    }
    results.forEach((i,n)=>{copy[i]=full[n];});
    return null;
  };
  // Leaving out only the notices would win little room and still change the start of the prompt,
  // so they go together with a full step, or alone when there is nothing else to leave out.
  if((notices.length>1||dealt.size)&&groups.length<2&&estimate()<=maxChars){const view=render();if(JSON.stringify(view).length<=maxChars)return view;}
  // Cut in large, fixed steps. A prompt cache (Unsloth/llama.cpp, Claude, OpenAI) reuses
  // only an unchanged beginning; dropping just enough each step moved the cut, and with it
  // the summary near the start, on almost every step, so the whole prompt was read again.
  // The amount dropped is the overflow rounded up to a quarter of the budget (`cut`; more on a small
  // local window, where every cut costs minutes of rereading): the cut and
  // summary then stay byte-identical until the history grows by another quarter. It is
  // computed from the history alone, so a restart or a provider fallback cuts the same way.
  // Room for the summary is set aside first, sized as if every exchange were dropped,
  // so the summary's own growth never forces an extra one-exchange cut.
  index.push(...groups.flatMap(group=>group.calls));
  const summaryRoom=JSON.stringify(summary()).length+1;
  index.length=0;
  // With `cut` given (local model) the step is a share of the room that instructions and assignment leave
  // free. As a share of the whole window it was larger than that room: task 3176 kept only its newest result
  // after every cut and had to read all its files again.
  const freed=[...dealt].reduce((sum,i)=>sum+sizes[i],0); // counts towards the step, so more recent work stays
  const fixed=estimate()-groups.reduce((sum,group)=>{for(let i=group.start;i<=group.end;i++)sum+=sizes[i]+1;return sum;},0);
  const chunk=Math.max(1,Math.floor(cut?Math.max(0,maxChars-fixed-summaryRoom)*cut:maxChars*0.25)),target=Math.max(1,Math.ceil((estimate()+freed+summaryRoom-maxChars)/chunk))*chunk;
  let removed=freed;
  // The newest exchange is what the model just asked for. Dropping it made the model ask for the
  // same thing again and again, so it is shortened when needed and dropped only as a last resort.
  const newest=groups.at(-1);
  for(const group of groups){
    if(group===newest){
      if(estimate()<=maxChars){const view=render();if(JSON.stringify(view).length<=maxChars)return view;}
      const view=shorten(newest);if(view)return view;
    }
    first??=group.start;
    for(let i=group.start;i<=group.end;i++)if(!omitted.has(i)){omitted.add(i);kept-=sizes[i];removed+=sizes[i];count--;}
    index.push(...group.calls);
    if(removed<target||estimate()>maxChars)continue;
    const view=render();
    if(JSON.stringify(view).length<=maxChars)return view;
  }
  throw Object.assign(new Error('Retained user instructions, replies or unfinished actions exceed model context capacity. Full work is retained; a larger-context model or an explicit narrower task is required.'),{code:'inference_context_capacity'});
}

// Connector tools can carry far longer descriptions than Nimbus's own; on a small window they
// can outweigh the work itself. Names, types, choices and required fields stay exactly as they are.
export function compactConnectorTools(tools){
  const short=(text,max)=>text.length<=max?text:text.slice(0,max-1).trimEnd()+'…';
  const walk=(value,names=false)=>{
    if(Array.isArray(value))return value.map(item=>walk(item));
    if(!value||typeof value!=='object')return value;
    const out={};
    for(const [key,item] of Object.entries(value)){
      if(names){out[key]=walk(item);continue;}
      if(key==='description'&&typeof item==='string'){out[key]=short(item,80);continue;}
      if((key==='title'||key==='$schema')&&typeof item==='string'||key==='examples')continue;
      out[key]=['enum','const','default','required'].includes(key)?item:walk(item,['properties','$defs','definitions','patternProperties'].includes(key));
    }
    return out;
  };
  return tools?.map(tool=>tool?.function?.name?.startsWith('mcp__')?{...tool,function:{...tool.function,
    description:short(String(tool.function.description||'').split('\n')[0],200),parameters:walk(tool.function.parameters)}}:tool);
}

// A large connector that the task does not mention keeps its tools' names and one line each; their
// inputs can be looked up with tool_catalog. (The Builder had 14,000 of its 49,000 tokens taken by
// a connector it hardly ever used. Its reads then left the window early and it read the same
// lines again and again, task 3172.) Every tool stays callable. Only user messages count, so the
// tool list, and with it the cached start of the prompt, does not change while a task runs.
const FOLD_FROM=4000;
export function foldConnectorTools(tools,messages=[]){
  if(!tools?.some(tool=>tool?.function?.name==='tool_catalog'))return tools;
  const plain=text=>' '+String(text).toLowerCase().replace(/[^a-z0-9]+/g,' ')+' ',server=tool=>/^mcp__(.+?)__/.exec(tool?.function?.name||'')?.[1];
  const sizes=new Map();for(const tool of tools){const name=server(tool);if(name)sizes.set(name,(sizes.get(name)||0)+JSON.stringify(tool).length);}
  const large=[...sizes].filter(([,size])=>size>FOLD_FROM).map(([name])=>name);if(!large.length)return tools;
  const asked=plain(messages.filter(message=>message?.role==='user').map(message=>typeof message.content==='string'?message.content:JSON.stringify(message.content||'')).join(' '));
  const folded=new Set(large.filter(name=>!asked.includes(plain(name))));if(!folded.size)return tools;
  return tools.map(tool=>{
    if(tool.function?.name==='tool_catalog')return{...tool,function:{...tool.function,description:tool.function.description+' Tools of '+[...folded].join(', ')+' are listed without their inputs: read them here first with their name as query and details=true.'}};
    if(!folded.has(server(tool)))return tool;
    const line=String(tool.function.description||'').split('\n')[0];
    return{...tool,function:{name:tool.function.name,description:line.length<=60?line:line.slice(0,59).trimEnd()+'…',parameters:{type:'object',properties:{}}}};
  });
}

// A thinking model works out a plan and then makes one tool call. Without that thinking in the next
// prompt it works out the same plan again (task 3172: 5,000 tokens of planning, then only a
// search, twice). Qwen's chat template takes it back as reasoning_content. The newest thinking
// stays almost complete; of older thinking the end is enough, because the conclusion is there.
const NEWEST_THINKING=40000,OLDER_THINKING=4000;
export function withoutThinking(messages){
  return messages.map(message=>{if(message?.reasoning_content===undefined)return message;const {reasoning_content:_,...rest}=message;return rest;});
}
export function recentThinking(messages){
  const newest=messages.findLastIndex(message=>message?.reasoning_content);
  return newest<0?messages:messages.map((message,i)=>{
    const text=message?.reasoning_content,limit=i===newest?NEWEST_THINKING:OLDER_THINKING;
    return typeof text!=='string'||text.length<=limit?message:{...message,reasoning_content:'[earlier part left out] '+text.slice(-limit)};
  });
}
// What was sent before stays exactly as it was and new messages are added at its end, until there
// is no room left; only then is a new, large cut made. Deciding again at every step what to leave
// out moved the cut, and the local model read most of its history again: in the conversation of
// task 3172, 19 times in 97 steps, up to four minutes each.
const fingerprint=messages=>createHash('sha256').update(JSON.stringify(messages)).digest('hex');
export function rememberView(messages,view){return{count:messages.length,fingerprint:fingerprint(messages),view};}
export function continuedView(remembered,messages,settings){
  if(!remembered||messages.length<remembered.count||fingerprint(messages.slice(0,remembered.count))!==remembered.fingerprint)return null;
  return[...remembered.view,...boundedInferenceMessages(recentThinking(messages.slice(remembered.count)),{maxToolChars:settings.maxToolChars})];
}
export function inferenceView(messages,settings,{maxChars=settings.maxHistoryChars,cut,earlier=0,thinking=false}={}){
  messages=thinking?recentThinking(messages):withoutThinking(messages);
  const options={earlier,maxChars:Math.min(maxChars,settings.maxHistoryChars),maxToolChars:settings.maxToolChars,...(cut?{cut}:{})};
  if(settings.automaticCompression)return fitInferenceMessages(messages,options);
  const copy=boundedInferenceMessages(messages,options);
  if(JSON.stringify(copy).length>options.maxChars)throw new Error('Model context capacity exceeded. Use /compact or enable automatic compression in Nimbus settings. Full work is retained.');
  return copy;
}
