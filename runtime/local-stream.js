// Reads a streamed chat answer and measures it: how much of the prompt was read, how fast,
// and how fast the answer is written. Reading and writing are never mixed into one number.
const REPORT_MS=1000,WINDOW_MS=5000;
const positive=value=>Number.isFinite(value)&&value>0;
const rate=value=>positive(value)?Math.round(value*10)/10:undefined;
export function createAnswerStream({onProgress=()=>{},now=()=>Date.now(),live=null}={}){
  const started=now(),message={role:'assistant',content:''},calls=[],marks=[];
  let rest='',finish=null,usage=null,timings=null,model=null,failure=null,firstAt=null,lastAt=null,pieces=0,reported=-Infinity,reading=null;
  const report=(value,force=false)=>{const at=now();if(!force&&at-reported<REPORT_MS)return;reported=at;try{onProgress(value);}catch{}};
  // The newest seconds only: a rate over the whole answer would react late to a change.
  const writing=()=>{
    const at=lastAt??now();while(marks.length>2&&at-marks[0].at>WINDOW_MS)marks.shift();
    const span=at-(marks[0]?.at??at),live=rate(timings?.predicted_per_second)??(span>=500?rate((pieces-marks[0].pieces)/span*1000):undefined);
    return{phase:'writing',tokens:timings?.predicted_n??pieces,tps:live};
  };
  function chunk(data){
    if(data.error){failure=typeof data.error==='string'?data.error:data.error.message||JSON.stringify(data.error);return;}
    if(data.model)model=data.model;if(data.usage)usage=data.usage;if(data.timings)timings=data.timings;
    const progress=data.prompt_progress;
    if(progress&&Number.isFinite(progress.processed)){
      const fresh=progress.processed-(progress.cache||0);
      reading={phase:'reading',processed:progress.processed,total:progress.total,cached:progress.cache||0,tps:positive(progress.time_ms)&&fresh>0?rate(fresh/progress.time_ms*1000):undefined};
      report(reading,progress.processed>=progress.total);
    }
    const choice=data.choices?.[0];if(!choice)return;
    if(choice.finish_reason)finish=choice.finish_reason;
    const delta=choice.delta||{};let wrote=false;
    if(typeof delta.content==='string'&&delta.content){message.content+=delta.content;live?.push(delta.content);wrote=true;}
    const thought=delta.reasoning_content??delta.reasoning;
    if(typeof thought==='string'&&thought){message.reasoning_content=(message.reasoning_content||'')+thought;wrote=true;}
    // The first part of the first tool call: what was written before is not the answer.
    if(delta.tool_calls?.length&&!calls.length)live?.restart();
    for(const part of delta.tool_calls||[]){
      const call=calls[part.index??Math.max(0,calls.length-1)]??={id:'',type:'function',function:{name:'',arguments:''}};
      if(part.id)call.id=part.id;
      if(part.function?.name)call.function.name+=part.function.name;
      if(part.function?.arguments){call.function.arguments+=typeof part.function.arguments==='string'?part.function.arguments:JSON.stringify(part.function.arguments);}
      wrote=true;
    }
    if(!wrote)return;
    lastAt=now();pieces++;if(firstAt===null)firstAt=lastAt;marks.push({at:lastAt,pieces});
    report(writing(),pieces===1);
  }
  function line(text){
    if(!text.startsWith('data:'))return; // comments keep the connection open
    const body=text.slice(5).trim();if(!body||body==='[DONE]')return;
    let data;try{data=JSON.parse(body);}catch{failure??='the local answer contained a broken part';return;}
    if(data&&typeof data==='object')chunk(data);
  }
  return{
    push(text){rest+=text;const lines=rest.split(/\r?\n/);rest=lines.pop();for(const part of lines)line(part);},
    // How long the answer has been nothing but thinking.
    thought:()=>({tokens:calls.length||message.content.trim()?0:timings?.predicted_n??pieces,message:{...message},prompt:reading?.total,cached:reading?.cached}),
    // An answer counts only when the server said that it is finished.
    result(){
      if(rest.trim()){line(rest.trim());rest='';}
      const tool_calls=calls.filter(Boolean);if(tool_calls.length)message.tool_calls=tool_calls;
      if(!failure&&!finish)failure='the local answer ended before it was finished';
      const output=usage?.completion_tokens??timings?.predicted_n,span=firstAt===null?0:(lastAt-firstAt)/1000;
      const speed={writeTps:rate(timings?.predicted_per_second)??(output>1&&span>=0.05?rate((output-1)/span):undefined),
        readTps:rate(timings?.prompt_per_second)??reading?.tps,firstTokenMs:firstAt===null?undefined:firstAt-started};
      return{failure,data:{model,usage:usage||{},choices:[{finish_reason:finish,message}]},speed};
    }
  };
}
