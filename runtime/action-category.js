// What kind of work each tool is, and so which local model does it. The choice depends only
// on the tool, its arguments and the size of the result, never on words in the task: the old
// trigger looked for words such as "syntax" and had not fired once in 216 file reads.
//
//   read   returns stored text to look through. The small fast model may read it first.
//   run    runs something; its outcome is evidence that the big model reads itself.
//   change writes, sends or alters something.
//   plan   thinking, asking, delegating and following up.
//   look   pictures and live pages.
//   state  short facts about this computer or about Nimbus.
// Every tool must be listed: tests/action-category.test.mjs fails on one that is not.
export const CATEGORIES={
  read:['read_file','log_read','shared_note','code_search','knowledge_search','list_files','task_history','memory_recall','research_fetch','research_search','scholar_search','document_structure','git_diff','git_inspect'],
  run:['exec_command','write_stdin','shell','run_checks','security_scan','check_links','health_probe'],
  change:['apply_patch','write_file','self_update','automation_schedule','table_export','report_compose','source_register','set_model_waterfall','mcp_connector_scope','task_lifecycle_reconcile','openbubbles_operation','lumos_speak','lumos_reminder'],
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

// Who reads this result: {model:'fast'|'main', category, reason}. The reason is recorded with
// every read, so a small model that is never used shows up at once.
export function routeAction({name,args,result,enabled=false,exact=false,mustReadWhole=[],asked=[]}){
  const category=actionCategory(name),main=reason=>({model:'main',category,reason});
  if(category!=='read')return main('category');
  if(name!=='read_file')return main('no_reader');
  if(result?.error||result?.truncated||typeof result?.content!=='string'||!result.sha256)return main('no_text');
  if(!enabled)return main('off');
  if(['offset','limit','startLine','endLine'].some(key=>Object.hasOwn(args,key)))return main('page');
  if(args.full===true)return main('full');
  if(result.content.length<LONG_TEXT)return main('short');
  if(exact)return main('review_task');
  if(mustReadWhole.some(file=>samePath(file,result.path)))return main('required_output');
  const question=typeof args.question==='string'?args.question.trim().slice(0,320):'';
  if(!question)return main('no_question');
  // Asking the same thing about the same version again means the passages did not help.
  if(asked.includes(questionKey(result,question)))return main('asked_again');
  return {model:'fast',category,reason:'long_text',question};
}
export const questionKey=(result,question)=>result.sha256.slice(0,16)+'|'+question.toLowerCase();
