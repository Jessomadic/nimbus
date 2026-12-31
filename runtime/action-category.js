// What kind of work each tool is, and so which local model does it. The choice depends only
// on the tool, its arguments and the size of the result, never on words in the task: the old
// trigger looked for words such as "syntax" and had not fired once in 216 file reads.
//
//   read   returns stored text to look through. The small fast model may read it first.
//   run    runs something; its outcome is evidence that the big model reads itself. A command that
//          only prints files is a read, see printsFiles.
//   change writes, sends or alters something.
//   plan   thinking, asking, delegating and following up.
//   look   pictures and live pages.
//   state  short facts about this computer or about Nimbus.
// Every tool must be listed: tests/action-category.test.mjs fails on one that is not.
export const CATEGORIES={
  read:['read_file','log_read','shared_note','code_search','knowledge_search','list_files','task_history','memory_recall','research_fetch','research_search','scholar_search','document_structure','git_diff','git_inspect'],
  run:['exec_command','write_stdin','shell','run_checks','try_faults','security_scan','check_links','health_probe'],
  change:['apply_patch','write_file','self_update','automation_schedule','table_export','report_compose','source_register','set_model_waterfall','project_team','make_image','mcp_connector_scope','task_lifecycle_reconcile','openbubbles_operation','lumos_speak','lumos_reminder'],
  plan:['update_plan','ask_worker','worker_result','send_child_context','request_user_input','question_inbox','answer_worker_question','escalate_worker_question','request_tool','tool_request_status','project_recovery','project_successor_handoff','lumos_handoff','fail_task'],
  look:['view_image','browser','design_render','browser_inspect','browser_table','responsive_audit'],
  state:['capabilities','skills','tool_catalog','connector_inventory','team_status','project_map','dependency_graph','change_impact','test_discover','git_commit_plan','git_sync_plan','git_push_preflight','github_pr_inspect','github_actions_inspect','evidence_audit','document_compare','document_check','citation_format','dataset_profile','dataset_query','dataset_validate','dataset_compare','office_checklist','host_snapshot','process_inspect','service_inspect','file_manifest','artifact_inventory','text_statistics']
};
const byTool=new Map(Object.entries(CATEGORIES).flatMap(([category,names])=>names.map(name=>[name,category])));
// Connector tools (mcp__...) are not known in advance and always stay with the big model.
export const actionCategory=name=>byTool.get(name)??(String(name).startsWith('mcp__')?'connector':null);

// Below this size the big model reads the text faster than it can use a selection of it.
export const LONG_TEXT=8000;
export const samePath=(a,b)=>String(a??'').replaceAll('\\','/').toLowerCase()===String(b??'').replaceAll('\\','/').toLowerCase();

// Does this command only print text that is stored in files? Then its long output is a read under
// another name. Every command in it must be on the list, so one that also builds, tests, writes or
// starts something is never meant: its output is evidence, and repeating it could do harm.
const PRINTS=/\b(?:get-content|gc|cat|type)\s|\[(?:system\.)?io\.file\]::(?:readall|readlines)/i;
const ONLY_SHOWS=new Set(('get-content gc cat type select-object select select-string sls foreach-object foreach for if else elseif in begin process end where-object where '+
  'write-host write-output echo out-string format-table ft format-list fl format-wide measure-object measure sort-object sort group-object get-childitem gci ls dir get-item test-path resolve-path '+
  'join-path split-path convertfrom-json convertto-json set-location cd get-location get-date get-filehash').split(' '));
const HAS_EFFECT=/\b(?:set|add|clear|remove|new|move|copy|rename|invoke|start|stop|restart|export|import|register|unregister|enable|disable|send|save)-(?!location\b)[a-z]|\b(?:out-file|tee-object)\b|::(?:write|append|delete|move|copy|create|replace|start)|\.(?:save|delete|moveto|copyto|kill)\(/i;
const NODE_PRINTS=/^\s*(?:cd\s+[^;&|]+[;&]+\s*)?node(?:\.exe)?\s+(?:-e|--eval|-p|--print)\s+("(?:[^"\\]|\\.)*"|'[^']*')\s*$/i;
const NODE_EFFECT=/\b(?:write|append|unlink|rm|rename|mkdir|copyFile|cp|symlink|truncate|chmod|spawn|exec|fork|fetch|kill|import)\w*\s*\(|child_process|\bnet\b|\bhttps?['"]/i;
const WRAPPED=/^\s*(?:powershell|pwsh)(?:\.exe)?(?:\s+-(?:noprofile|nologo|noninteractive))*\s+-command\s+(["'])([\s\S]*)\1\s*$/i;
export function printsFiles(command){
  const text=String(command??'').slice(0,20000).replace(WRAPPED,'$2'),node=NODE_PRINTS.exec(text);
  if(node)return /\breadFile(?:Sync)?\s*\(/.test(node[1])&&!NODE_EFFECT.test(node[1].replace(/\.exec\s*\(/g,''));
  if(!PRINTS.test(text)||HAS_EFFECT.test(text))return false;
  const plain=text.replace(/`\r?\n/g,' ').replace(/"(?:[^"`]|`[\s\S])*"|'[^']*'/g,"''").replace(/\d?>&\d|\d?>\s*\$null/g,'');
  if(/>|(?:^|[;|({\n])\s*[&.]\s/.test(plain))return false;
  return [...plain.matchAll(/(?:^|[;|&(){}\n=])\s*([a-z][\w.-]*)(?!\s*=)/gi)].every(match=>ONLY_SHOWS.has(match[1].toLowerCase()));
}
const outputOf=result=>typeof result?.output==='string'?result.output:'';

// Who reads this result: {model, category, reason}.
//   fast  the small model reads all of it and the big one gets the best passages.
//   main  the big model reads it itself.
//   ask   nobody has said what is needed from it, so the big model gets the way to ask instead.
// The reason is recorded, so whatever gets past the fast model shows up at once.
// fits: the whole result still fits in what the big model may see of one result.
// printed: the output belongs to a command that only prints files (also when it is collected later).
export function routeAction({name,args={},result,printed=printsFiles(args.command),enabled=false,exact=false,fits=true,mustReadWhole=[],asked=[]}){
  const category=actionCategory(name),route=(model,reason,extra)=>({model,category,reason,...extra});
  if(category==='run'){
    if(!enabled||outputOf(result).length<LONG_TEXT)return route('main','category');
    return printed?route('ask','printed_file'):route('main',PRINTS.test(String(args.command??''))?'mixed_command':'category');
  }
  if(category!=='read')return route('main','category');
  if(!['read_file','shared_note'].includes(name))return route('main','no_reader');
  if(result?.error||result?.truncated||typeof result?.content!=='string'||!result.sha256)return route('main','no_text');
  if(!enabled)return route('main','off');
  // Exact lines, for example before an edit. A page is always shorter than LONG_TEXT, see file-read.js.
  if(['offset','limit','startLine','endLine'].some(key=>Object.hasOwn(args,key)))return route('main','page');
  if(result.content.length<LONG_TEXT)return route('main','short');
  if(exact)return route('main','review_task');
  if(mustReadWhole.some(file=>samePath(file,result.path)))return route('main','required_output');
  // Every line is given once the fast reader has been through this version, and only when every
  // line can be shown: of a longer file the big model would get no more than the beginning.
  if(args.full===true&&fits&&asked.some(key=>key.startsWith(version(result))))return route('main','full');
  const question=typeof args.question==='string'?args.question.trim().slice(0,320):'';
  if(!question)return route('ask','no_question');
  const round=asked.filter(key=>key===questionKey(result,question)).length;
  // Asking the same thing about the same version again means the passages did not help.
  if(round&&fits)return route('main','asked_again');
  return route('fast','long_text',{question,round});
}
const version=result=>result.sha256.slice(0,16)+'|';
export const questionKey=(result,question)=>version(result)+question.toLowerCase();

// What the big model gets for a long text that it asked for without saying what it needs from it.
export function askInstead(result,{name,reason}){
  const {output,content,...rest}=result,characters=(output??content).length;
  return {...rest,notShown:{characters,reason:reason==='printed_file'?
    'This command only printed files, and that is '+characters+' characters. It ran; nothing went wrong and nothing has to be repeated.':
    'This text has '+characters+' characters and you did not say what you need from it.',
    next:name==='shared_note'?'Call shared_note again with the same key and a question: a fast reader goes through all of it and you get the exact lines. For lines that you know, use startLine and endLine.':
    'Call read_file with the path and a question: a fast reader goes through the whole file and you get the exact lines with their numbers. For lines that you know, for example before an edit, use read_file with startLine and endLine. Anything else that this command showed: run that part again without printing the file.'}};
}
