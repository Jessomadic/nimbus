// Local slash commands for a worker chat, adapted from the parent project's Claude
// Code commands. They run on the host and never start a model turn, so they use
// neither the OpenAI nor the Claude subscription. /compact is handled separately.
import fs from 'node:fs';
import path from 'node:path';
import {rankCandidates,isClaudeTier,validateWaterfall,tierLabel} from './provider-catalog.js';

export const TIERS=['auto','local','luna','terra','sol','astra','claude-haiku','claude-sonnet','claude-opus','claude-fable'];
export const EFFORT_LEVELS=['low','medium','high','xhigh','max'];
export const SLASH_COMMANDS=[
  ['/help','List the local commands'],
  ['/model','Show or set this worker\'s model: /model auto | local | luna | terra | sol | astra | claude-haiku | claude-sonnet | claude-opus | claude-fable'],
  ['/waterfall','Show or set the ordered model sources this worker tries: /waterfall | /waterfall sol, claude-opus, local | /waterfall reset'],
  ['/effort','Show or set reasoning effort: /effort low | medium | high | xhigh | max'],
  ['/providers','Show the evidence-ranked models for this worker\'s role, best first'],
  ['/usage','Show the OpenAI and Claude subscription status'],
  ['/context','Show what is using this chat\'s context'],
  ['/stop','Stop this worker\'s running task in this chat'],
  ['/rename','Rename this worker: /rename New name'],
];
const ACTIVE="('queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input')";
// A tier is offered only when its subscription is connected and its plan includes it.
// openai.tiers / claude.allowedTiers come from the live catalog and plan.
const inPlan=({openai,claude},t)=>t==='auto'||t==='local'?true:isClaudeTier(t)?!!claude?.ok&&(claude.allowedTiers||[]).includes(t):!!openai?.ok&&(openai.tiers||[]).includes(t);
const roleText=bot=>[bot.template,bot.name,bot.role].filter(Boolean).join(' — ');

export function isLocalSlash(text){
  const name=String(text||'').trim().split(/\s+/)[0].toLowerCase();
  return SLASH_COMMANDS.some(([command])=>command===name);
}
export function contextBreakdown({query,botId,thread,dataDir,settings}){
  const dir=path.join(dataDir,'bots',String(botId)),size=file=>{try{return fs.readFileSync(path.join(dir,file),'utf8').length;}catch{return 0;}};
  const history=query('SELECT messages FROM worker_history WHERE bot_id=? AND thread=?').get(botId,thread);
  let messages=[];try{messages=history?JSON.parse(history.messages):[];}catch{}
  const parts={instructions:size('AGENTS.md'),memory:size('MEMORY.md'),user:0,assistant:0,tool:0};
  for(const m of messages){const n=typeof m.content==='string'?m.content.length:JSON.stringify(m.content??'').length;parts[m.role==='tool'?'tool':m.role==='assistant'?'assistant':'user']+=n;}
  const total=Object.values(parts).reduce((a,b)=>a+b,0),limit=settings.maxHistoryChars;
  return {parts,total,limit,messages:messages.length,percent:Math.round(total/limit*100),estimatedTokens:Math.round(total/4)};
}
// Returns the note text to post, or throws with statusCode for user errors.
export async function runLocalSlash(text,{query,bot,thread,dataDir,settings,stopRun,providerStatus}){
  const [name,...rest]=String(text).trim().split(/\s+/),arg=rest.join(' ').trim(),command=name.toLowerCase();
  const bad=message=>Object.assign(new Error(message),{statusCode:400});
  if(command==='/help')return 'Local commands (no model is used):\n'+SLASH_COMMANDS.map(([c,d])=>`${c} — ${d}`).join('\n')+'\n/compact — Compress context and archive full history';
  if(command==='/model'){
    if(!arg)return `Model: ${bot.model||'auto'} (role preference ${bot.default_model||'none'}).`;
    if(!TIERS.includes(arg))throw bad('Unknown model. Choose one of: '+TIERS.join(', '));
    const plans=await providerStatus();
    if(!inPlan(plans,arg))throw bad(`${arg} is not included in the connected plans. Available: ${TIERS.filter(t=>inPlan(plans,t)).join(', ')}.`);
    query('UPDATE bots SET model=? WHERE id=?').run(arg,bot.id);
    return `Model set to ${arg}${arg==='auto'?' (best ranked model for the role, then next best)':isClaudeTier(arg)?' (Claude subscription)':arg==='local'?' (shared local model)':' (OpenAI subscription)'}.`;
  }
  if(command==='/waterfall'){
    const {waterfallStatus}=await import('./waterfall.js');
    if(arg){
      if(/^(reset|default|clear)$/i.test(arg))query('UPDATE bots SET model_waterfall=NULL WHERE id=?').run(bot.id);
      else{
        let list;try{list=validateWaterfall(arg.split(/[\s,>]+/).filter(Boolean));}catch(error){throw bad(error.message);}
        if(!list)throw bad('Give at least one model tier, or reset');
        query('UPDATE bots SET model_waterfall=? WHERE id=?').run(JSON.stringify(list),bot.id);
      }
      bot={...bot,model_waterfall:query('SELECT model_waterfall FROM bots WHERE id=?').get(bot.id)?.model_waterfall};
    }
    const {custom,status,allowPaid}=await waterfallStatus(bot);
    const lines=status.map((item,i)=>(i+1)+". "+tierLabel(item.tier)+" - "+(item.available?"available":item.reason));
    return "Model waterfall ("+(custom?"custom":"default order")+"), the first available source is used and each failure moves to the next:"+"\n"+lines.join("\n")+"\nPaid usage beyond the subscription: "+(allowPaid?"allowed":"never")+".";
  }
  if(command==='/effort'){
    if(!arg)return `Effort: ${bot.effort||'medium'}.`;
    if(!EFFORT_LEVELS.includes(arg))throw bad('Effort must be one of: '+EFFORT_LEVELS.join(', '));
    query('UPDATE bots SET effort=? WHERE id=?').run(arg,bot.id);return `Effort set to ${arg}.`;
  }
  if(command==='/providers'){
    const {openai,claude}=await providerStatus();
    const ranking=rankCandidates({role:roleText(bot),preferredTier:bot.default_model||'',available:t=>inPlan({openai,claude},t)});
    const all=rankCandidates({role:roleText(bot),preferredTier:bot.default_model||''});
    const excluded=all.candidates.filter(t=>!ranking.candidates.includes(t));
    return `Role category: ${ranking.category} (${ranking.basis} ranking).\nAvailable now, best first: ${ranking.candidates.join(' → ')||'none'}.\nNot in your plans or not connected: ${excluded.join(', ')||'none'}.`;
  }
  if(command==='/usage'){
    const {openai,claude}=await providerStatus();
    const windows=[openai.limits?.rateLimits?.primary,openai.limits?.rateLimits?.secondary].filter(Boolean).map(w=>`${Math.max(0,Math.round(100-w.usedPercent))}% left`).join(', ');
    return `OpenAI: ${openai.subscription?`connected${openai.plan?' ('+openai.plan+')':''}${windows?' · '+windows:''}`:'sign-in required'}.\nClaude: ${!claude.enabled?'disabled':claude.limited?'usage limit reached':claude.ok?`connected (${claude.mode==='token'?'saved token':'Claude Code login'}${claude.plan?', '+claude.plan:''})`:'not connected'}.`;
  }
  if(command==='/context'){
    const b=contextBreakdown({query,botId:bot.id,thread,dataDir,settings});
    const row=(label,n)=>`${label}: ${n.toLocaleString()} chars`;
    return `Context ${b.percent}% of ${b.limit.toLocaleString()} characters (about ${b.estimatedTokens.toLocaleString()} tokens, ${b.messages} retained messages).\n`+
      [row('Instructions',b.parts.instructions),row('Memory',b.parts.memory),row('Your messages',b.parts.user),row('Replies',b.parts.assistant),row('Tool results',b.parts.tool)].join('\n')+
      (b.percent>=75?'\nUse /compact to archive older history.':'');
  }
  if(command==='/stop'){
    const runs=query(`SELECT id FROM runs WHERE bot_id=? AND thread=? AND status IN ${ACTIVE}`).all(bot.id,thread);
    for(const r of runs)stopRun(r.id);
    return runs.length?`Stop requested for task ${runs.map(r=>'#'+r.id).join(', ')}.`:'Nothing is running in this chat.';
  }
  if(command==='/rename'){
    if(!arg||arg.length>60)throw bad('Use /rename followed by a name of up to 60 characters.');
    query('UPDATE bots SET name=? WHERE id=?').run(arg,bot.id);return `Renamed to ${arg}.`;
  }
  throw bad('Unknown command');
}
