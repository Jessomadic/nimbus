import {validateWaterfall,tierLabel,WATERFALL_TIERS} from '../provider-catalog.js';
// Read-only coordination metadata (except set_model_waterfall, which only orders a worker's model sources). Task prompts, results, memories, connector
// secrets and approval contents are deliberately outside this inventory.
const active=['queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','waiting_tool'];
export const tools=[{type:'function',function:{name:'team_status',description:'Inspect the live Nimbus roster, enabled tool names, organizational/display relationships and bounded task-status metadata before assigning work. No tasks are dispatched or changed; private prompts, results and credentials are omitted.',parameters:{type:'object',properties:{query:{type:'string',maxLength:500},limit:{type:'integer',minimum:1,maximum:100},runLimit:{type:'integer',minimum:1,maximum:100},includeRecent:{type:'boolean'}},required:[],additionalProperties:false}}},
{type:'function',function:{name:'set_model_waterfall',description:'Set the ordered list of model sources a worker tries (first available, then the next on failure), or clear it with an empty list to return to the default evidence-ranked order. It orders existing subscription sources only; it cannot enable paid usage, and a worker the owner keeps on local models only cannot be changed.',parameters:{type:'object',properties:{botId:{type:'integer',minimum:1},waterfall:{type:'array',maxItems:12,items:{type:'string',enum:WATERFALL_TIERS}}},required:['botId','waterfall'],additionalProperties:false}}},
{type:'function',function:{name:'project_team',description:'For the Orchestrator of a project: list your team, or add one specialised agent to it when nobody in the team fits the work. Prefer an agent you have. A new agent starts from an existing profile with the tools of that profile, belongs to this project, has its own memory and uses the owner\'s local models. Only the owner removes agents. After '+8+' added agents ask the owner.',parameters:{type:'object',properties:{action:{type:'string',enum:['list','add']},profile:{type:'string',description:'Profile to start from, for example qa-engineer. list shows all.'},name:{type:'string',maxLength:60,description:'Short name that says what it does, for example Restore Tester'},focus:{type:'string',maxLength:1500,description:'What it specialises in and how it should work'},reason:{type:'string',maxLength:300,description:'One sentence for the owner: why the project needs it'},whyNotExisting:{type:'string',maxLength:500,description:'Needed when the team already has this profile: why none of them fits'}},required:['action'],additionalProperties:false}}}];
// project_team belongs to no profile: buildTools gives it to whoever leads a project, and to nobody else.
export const roleTools={orchestrator:['team_status','set_model_waterfall']};
function bound(value,fallback){if(value===undefined)return fallback;if(!Number.isInteger(value)||value<1||value>100)throw new Error('Team inventory limits must be integers from 1 to 100');return value;}
export function execute(name,args={},ctx={}){
  ctx.signal?.throwIfAborted();
  if(name==='set_model_waterfall')return setModelWaterfall(args,ctx);
  if(name==='project_team')return import('../project-team.js').then(team=>team.projectTeam(ctx.bot,args,{note:ctx.note,changed:()=>ctx.broadcast?.('state_changed',{})}));
  if(name!=='team_status')throw new Error('Unknown orchestration tool: '+name);
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(key=>!['query','limit','runLimit','includeRecent'].includes(key)))throw new Error('Unsupported team status arguments');
  if(args.query!==undefined&&(typeof args.query!=='string'||args.query.length>500))throw new Error('Team query must be a string of at most 500 characters');
  if(args.includeRecent!==undefined&&typeof args.includeRecent!=='boolean')throw new Error('includeRecent must be boolean');
  if(typeof ctx.query!=='function')throw new Error('Live team inventory is unavailable');
  const limit=bound(args.limit,50),runLimit=bound(args.runLimit,30),query=(args.query||'').trim().toLowerCase();
  const found=ctx.query("SELECT id,substr(name,1,160) AS name,substr(role,1,500) AS role,substr(template,1,100) AS template,parent_bot_id,substr(display_group,1,64) AS display_group,tools FROM bots WHERE instr(lower(coalesce(name,'')||' '||coalesce(role,'')||' '||coalesce(template,'')),?)>0 ORDER BY id LIMIT ?").all(query,limit+1),rows=found.slice(0,limit);
  if(!rows.length)return{observedAt:new Date().toISOString(),workers:[],runs:[],truncated:false,readOnly:true};
  const ids=rows.map(row=>row.id),slots=ids.map(()=>'?').join(','),totals=ctx.query(`SELECT bot_id,status,count(*) AS count FROM runs WHERE bot_id IN (${slots}) GROUP BY bot_id,status`).all(...ids);
  const workers=rows.map(row=>{let enabled=[];try{const value=JSON.parse(row.tools||'[]');if(Array.isArray(value))enabled=value.filter(tool=>typeof tool==='string').slice(0,100).map(tool=>tool.slice(0,128));}catch{}
    const counts=Object.fromEntries(totals.filter(item=>item.bot_id===row.id).map(item=>[item.status,item.count]));
    return{id:row.id,name:row.name,role:row.role,template:row.template,parentId:row.parent_bot_id,displayGroup:row.display_group,enabledTools:enabled,taskCounts:counts,activeTasks:active.reduce((count,state)=>count+(counts[state]||0),0)};
  });
  const filter=args.includeRecent?'':` AND status IN (${active.map(()=>'?').join(',')})`,params=args.includeRecent?ids:[...ids,...active];
  const runs=ctx.query(`SELECT id,bot_id,status,parent_run,substr(source,1,80) AS source,started_at,ended_at FROM runs WHERE bot_id IN (${slots})${filter} ORDER BY id DESC LIMIT ?`).all(...params,runLimit+1);
  return{observedAt:new Date().toISOString(),workers,runs:runs.slice(0,runLimit),questions:ctx.questionInbox?ctx.questionInbox({limit:20}):[],truncated:found.length>limit||runs.length>runLimit,readOnly:true,note:'Use ask_worker to delegate and worker_result to collect the actual delegated outcome. Handle owned questions with answer_worker_question or escalate_worker_question; task metadata is not completion evidence.'};
}

// Only model_waterfall is written. allow_paid_usage is owner-only and is never reachable from a tool.
function setModelWaterfall(args,ctx){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(key=>!['botId','waterfall'].includes(key)))throw new Error('set_model_waterfall accepts only botId and waterfall');
  if(!Number.isInteger(args.botId)||args.botId<1)throw new Error('botId must be a positive integer');
  if(typeof ctx.query!=='function')throw new Error('Worker settings are unavailable');
  const own=Number(ctx.bot?.id)===args.botId;
  if(!own&&ctx.bot?.template!=='orchestrator')throw new Error('Only the coordinator may set the model waterfall of another worker');
  if(!ctx.query('SELECT id FROM bots WHERE id=?').get(args.botId))throw new Error('Unknown worker');
  const list=validateWaterfall(args.waterfall);
  // Local only is the owner's choice. A blocked task is no reason to move the worker off it.
  const row=ctx.query('SELECT model_waterfall FROM bots WHERE id=?').get(args.botId);
  let kept=null;try{kept=JSON.parse(row?.model_waterfall||'null');}catch{}
  if(kept?.length===1&&kept[0]==='local'&&!(list?.length===1&&list[0]==='local'))throw new Error('This worker is kept on local models only; just the owner can change that. Nothing was changed. Fix the reason the task stopped instead.');
  ctx.query('UPDATE bots SET model_waterfall=? WHERE id=?').run(list?JSON.stringify(list):null,args.botId);
  return{botId:args.botId,waterfall:list,default:!list,summary:list?list.map(tierLabel).join(' > '):'default evidence-ranked order, local last'};
}
