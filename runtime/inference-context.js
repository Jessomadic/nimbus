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

// Fit the aggregate history, not just each individual tool result. Keep every
// user instruction, ordinary reply and unfinished/uncertain exchange verbatim.
// Older completed exchanges can leave the inference view as intact pairs; their
// exact arguments/results stay in the canonical checkpoint and action journal.
export function fitInferenceMessages(messages,{maxChars=240000,maxToolChars=DEFAULT_TOOL_CHARS}={}){
  if(!Number.isSafeInteger(maxChars)||maxChars<256)throw new RangeError('maxChars must be an integer of at least 256');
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
      return{id:call.id,name:call.function?.name,outcome};
    })});
    i+=calls.length;
  }
  const omitted=new Set(),index=[];
  // Host budget notices restate the current budget after each action, so only the latest
  // still applies. They are Nimbus's own messages, not the user's; earlier ones go first.
  const notices=copy.flatMap((message,i)=>message?.role==='user'&&typeof message.content==='string'&&message.content.startsWith(HOST_BUDGET_NOTICE)?[i]:[]);
  for(const i of notices.slice(0,-1))omitted.add(i);
  let first;
  const indexText=()=>{
    if(index.length<=RECENT_INDEX)return JSON.stringify(index);
    // A long task can drop hundreds of exchanges: keep the most recent ones by id and
    // count the older ones per tool, with the first and last id of each.
    const older={};
    for(const call of index.slice(0,-RECENT_INDEX)){const entry=older[call.name]??={tool:call.name,returned:0,error:0,firstId:call.id};entry[call.outcome==='error'?'error':'returned']++;entry.lastId=call.id;}
    return JSON.stringify({earlier:Object.values(older),recent:index.slice(-RECENT_INDEX)});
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
  if(notices.length>1&&estimate()<=maxChars){const view=render();if(JSON.stringify(view).length<=maxChars)return view;}
  // Cut in large, fixed steps. A prompt cache (Unsloth/llama.cpp, Claude, OpenAI) reuses
  // only an unchanged beginning; dropping just enough each step moved the cut, and with it
  // the summary near the start, on almost every step, so the whole prompt was read again.
  // The amount dropped is the overflow rounded up to a quarter of the budget: the cut and
  // summary then stay byte-identical until the history grows by another quarter. It is
  // computed from the history alone, so a restart or a provider fallback cuts the same way.
  // Room for the summary is set aside first, sized as if every exchange were dropped,
  // so the summary's own growth never forces an extra one-exchange cut.
  index.push(...groups.flatMap(group=>group.calls));
  const summaryRoom=JSON.stringify(summary()).length+1;
  index.length=0;
  const chunk=Math.max(1,Math.floor(maxChars/4)),target=Math.ceil((estimate()+summaryRoom-maxChars)/chunk)*chunk;
  let removed=0;
  for(const group of groups){
    first??=group.start;
    for(let i=group.start;i<=group.end;i++)if(!omitted.has(i)){omitted.add(i);kept-=sizes[i];removed+=sizes[i];count--;}
    index.push(...group.calls);
    if(removed<target||estimate()>maxChars)continue;
    const view=render();
    if(JSON.stringify(view).length<=maxChars)return view;
  }
  throw Object.assign(new Error('Retained user instructions, replies or unfinished actions exceed model context capacity. Full work is retained; a larger-context model or an explicit narrower task is required.'),{code:'inference_context_capacity'});
}

export function inferenceView(messages,settings,{maxChars=settings.maxHistoryChars}={}){
  const options={maxChars:Math.min(maxChars,settings.maxHistoryChars),maxToolChars:settings.maxToolChars};
  if(settings.automaticCompression)return fitInferenceMessages(messages,options);
  const copy=boundedInferenceMessages(messages,options);
  if(JSON.stringify(copy).length>options.maxChars)throw new Error('Model context capacity exceeded. Use /compact or enable automatic compression in Nimbus settings. Full work is retained.');
  return copy;
}
