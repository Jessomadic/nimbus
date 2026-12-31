import {traceInput, traceToolName} from './trace-activity.js';

// Select phrases from a fixed vocabulary. Never splice arguments, scripts,
// search expressions or an old "Running a command" label into a sentence.
const subjects = [
  [/check-impl-report/i, 'the checks for the final report'],
  [/tracing\.test\b/i, 'the tests for activity tracking'],
  [/tracing(?:-probe)?\.js\b/i, 'how Nimbus records task activity'],
  [/journal\.js\b/i, 'how Nimbus saves each action and its result'],
  [/runner\.js\b/i, 'how Nimbus runs tasks'],
  [/maintenance\.js\b/i, 'how Nimbus handles maintenance'],
  [/lumos\.js\b/i, 'how Lumos handles messages'],
  [/stop\.json\b/i, 'the record of why the task stopped'],
  [/orchestrator-repair/i, 'the tests for task recovery'],
  [/answer-regression|burst-answer\.patch/i, 'how multiple answers are handled'],
  [/(?:question-card|question-routing|question-presentation)/i, 'how Nimbus handles questions'],
  [/thread-scroll/i, 'how chat follows new messages'],
  [/chat-progress|trace-activity|chat-presentation/i, 'how chat displays progress'],
  [/config\.(?:js|json)\b/i, 'the project settings'],
  [/package\.json\b/i, 'the project requirements'],
  [/redact\.js\b/i, 'how private information is hidden'],
  [/\bdb\.js\b/i, 'how records are stored'],
  [/\bserver\.js\b/i, 'how the server handles requests'],
  [/readme\b/i, 'the project instructions'],
  [/\.test\.[cm]?[jt]s\b/i, 'the project tests'],
  [/(?:test[-\w.]*|run\d*|\.tap)\.(?:txt|log)\b|\.tap\b/i, 'the test results'],
  [/(?:status|current)\.md\b/i, 'the latest progress notes'],
  [/design\.md\b/i, 'the proposed design'],
  [/report\.(?:json|md)\b/i, 'the work report'],
  [/\.patch\b/i, 'the proposed changes'],
  [/\.(?:md|txt)\b/i, 'the project notes'],
  [/\.(?:[cm]?[jt]s|py|ps1)\b/i, 'the project code']
];
const subject = source => subjects.find(([pattern]) => pattern.test(source))?.[1] || 'the project files';
const tests = source => {
  if (/tracing\.test/i.test(source)) return 'test how Nimbus records task activity';
  if (/orchestrator-repair/i.test(source)) return 'test whether interrupted tasks can recover';
  if (/answer-regression/i.test(source)) return 'test how multiple answers are handled';
  if (/question-(?:presentation|routing)/i.test(source)) return 'test how Nimbus handles questions';
  if (/thread-scroll/i.test(source)) return 'test whether chat follows new messages';
  if (/chat-progress|trace-activity|chat-presentation/i.test(source)) return 'test how chat displays progress';
  return 'run the project checks';
};

function searchPurpose(cmd) {
  if (/\bgit push\b/i.test(cmd)) return 'search for references to publishing changes';
  if (/flushSpans/.test(cmd) && /__resetTracingStateForTests/.test(cmd)) return 'search for the code that sends and clears activity records';
  if (/tracing|chatSpan|toolCallSpan/i.test(cmd)) return 'search for the code that records task activity';
  if (/\.tap\b|test[-\w.]*\.(txt|log)\b/i.test(cmd)) return 'look for specific results in the test report';
  if (/\.test\.[cm]?js\b/i.test(cmd)) return 'look for the relevant test cases';
  return 'search the project for relevant information';
}

export function commandPurpose(command) {
  const cmd = String(command || '').slice(0, 32768);
  if (/^\s*(?:echo|Write-Output|Write-Host)\s/i.test(cmd)) return 'show a message';
  const tracing = /\btracing(?:-probe)?\.js\b|tracing\.(?:startRunSpan|chatSpan)/i.test(cmd);
  if (/(?:^|[;&|]\s*)(?:Remove-Item|rm|del)\s/i.test(cmd.trim()) || /^(?:fs\.)?(?:unlinkSync|rmSync)\(/i.test(cmd.trim()))
    return /tracing-probe\.js/i.test(cmd) ? 'remove the temporary copy used for testing' : 'remove files from the workspace';
  if (/^\s*(?:Select-String|grep|rg|findstr)\b/i.test(cmd)) return searchPurpose(cmd);
  if (/\b(?:node\b[^;\n|]{0,160}--test\b|npm\s+(?:run\s+)?test\b|pytest\b|python\s+-m unittest\b)/i.test(cmd)) return tests(cmd);
  if (tracing && /\bwriteFileSync\(\s*['"][^'"]*tracing-probe\.js/i.test(cmd))
    return /parentOrDefault|__LINK_TRACE__/.test(cmd) ? 'prepare a test copy to check how actions link to tasks' : 'make a test copy to see what activity Nimbus records';
  if (tracing && /tracing\.startRunSpan\(/.test(cmd)) {
    if (/__LINK_TRACE__/.test(cmd)) return 'check which task each recorded action links to';
    if (/tracing\.chatSpan\(/.test(cmd) && /tracing\.toolCallSpan\(/.test(cmd))
      return 'check whether messages and actions appear under the same task';
    if (/tracing\.chatSpan\(/.test(cmd)) return 'check whether messages link to the right task';
    return 'check how Nimbus records the start of a task';
  }
  if (/\bnode\s+(?:--version|-v\b)|console\.log\(process\.version\)/i.test(cmd)) return 'check which version of Node is installed';
  if (/\bnode\b.*\brequire\(['"][^'"]*package\.json['"]\)/i.test(cmd)) return 'review the project requirements';
  if (/\bnode\s+['"]?[^;\n]*[\\/](?:fix|repair)[-_\w]*\.[cm]?js\b/i.test(cmd))
    return /[-_]test/i.test(cmd) ? 'run a repair script for the tests' : 'run a repair script for the project';
  if (/\b(?:npm (?:ci|install)|pip install)\b/i.test(cmd)) return 'install the packages the project needs';
  if (/\b(?:node --check|npm run lint)\b/i.test(cmd)) return 'check the code for mistakes';
  if (/\b(?:git\s+diff|git\s+show)\b/i.test(cmd)) return 'compare the changes with the previous version';
  if (/\bgit status\b/i.test(cmd)) return 'check which files have changed';
  if (/\bgit log\b/i.test(cmd)) return 'review the recent changes to the project';
  if (/\bgit commit\b/i.test(cmd)) return 'save a version of the changes';
  if (/\bgit push\b/i.test(cmd)) return 'send the saved changes to the shared project';
  if (/\b(?:Get-FileHash|sha256sum|certutil -hashfile)\b/i.test(cmd)) return 'calculate a fingerprint to check whether a file changed';
  if (/\b(?:Copy-Item|copyFileSync)\b/i.test(cmd)) return 'make a copy of the project files';
  if (/\b(?:writeFileSync|appendFileSync|WriteAllText|WriteAllLines|write_text|write_bytes)\b/i.test(cmd)) {
    if (/tracing\.test/i.test(cmd)) return 'update the tests for activity tracking';
    if (tracing) return 'update how Nimbus records task activity';
    if (/report\.(?:json|md)/i.test(cmd)) return 'save the work report';
    return 'update the project files';
  }
  if (/\b(?:Select-String|grep|rg|findstr)\b/i.test(cmd) || /\.test\(.{0,50}\[/.test(cmd)) {
    return searchPurpose(cmd);
  }
  if (/\bGet-ChildItem\b/i.test(cmd) && /artifacts/i.test(cmd) && /\bGet-Content\b/i.test(cmd)) return 'review the files and results from this task';
  if (/\b(?:Get-Content|readFileSync)\b/i.test(cmd) && /\.test\.[cm]?js\b/i.test(cmd) && /\b(?:indexOf|includes|match|filter)\(/i.test(cmd)) return 'look for a specific test case';
  if (/\b(?:Get-Content|ReadAllText|ReadAllLines|readFileSync|read_text|cat|head|tail)\b/i.test(cmd)) return 'review ' + subject(cmd);
  if (/\b(?:Set-Content|Add-Content|Out-File)\b/i.test(cmd)) return 'save a file in the workspace';
  if (/\b(?:Get-ChildItem|ls|dir)\b/i.test(cmd)) return /artifacts/i.test(cmd) ? 'check which files the task produced' : 'check which project files are available';
  if (/\b(?:Test-Path|existsSync|Get-Item)\b/i.test(cmd)) return 'check whether the required files are available';
  if (/\b(?:Get-Process|Win32_Process|tasklist)\b/i.test(cmd)) return 'check which programs are running';
  if (/\b(?:New-Item|mkdir|mkdtempSync)\b/i.test(cmd)) return 'prepare a workspace';
  if (/\b(?:Join-Path|Resolve-Path)\b/i.test(cmd)) return 'locate the project files';
  if (/\b(?:Start-Sleep|sleep)\b/i.test(cmd)) return 'wait before continuing';
  if (/\b(?:Invoke-WebRequest|Invoke-RestMethod|curl|fetch)\b/i.test(cmd)) return 'contact a web service';
  if (/\b(?:npm run build|dotnet build|cargo build)\b/i.test(cmd)) return 'build the project';
  if (/\b(?:node|python|pwsh|powershell)\b/i.test(cmd)) return 'run a project script';
  return 'run a step on the computer';
}

const purposes = {
  team_status:'check how the team is progressing', task_history:'review earlier work on this task',
  tool_catalog:'check which tools can help with the task', skills:'look for instructions for this task',
  capabilities:'check what this worker can do', connector_inventory:'check which apps are connected',
  ask_worker:'assign part of the task to a teammate', worker_result:'check for a teammate’s results',
  update_plan:'update the plan for the remaining work', question_inbox:'check for questions from the team',
  request_user_input:'ask for information needed to continue', answer_worker_question:'answer a teammate’s question',
  escalate_worker_question:'pass a question on for a decision', send_child_context:'share more information with a teammate',
  list_files:'check which files are available', code_search:'look for the relevant part of the project',
  project_map:'review how the project is organized', dependency_graph:'check which parts of the project rely on each other',
  change_impact:'check what the proposed changes could affect', test_discover:'look for available tests',
  view_image:'inspect an image', design_render:'preview the design', make_image:'make a picture', security_scan:'check for security problems',
  git_inspect:'check which files have changed', git_diff:'compare versions of the project',
  git_commit_plan:'plan which changes to save together', git_sync_plan:'compare local and shared changes',
  git_push_preflight:'check whether the changes are ready to share', github_pr_inspect:'review proposed changes',
  github_actions_inspect:'check the build and test results', host_snapshot:'check available computer resources',
  process_inspect:'check which programs are running', service_inspect:'check whether a service is running',
  health_probe:'check whether a service responds', log_read:'review the record of what happened',
  file_manifest:'check whether files have changed', artifact_inventory:'check which files the task produced',
  research_search:'look for sources', research_fetch:'read a source', scholar_search:'look for research papers',
  knowledge_search:'search saved information', evidence_audit:'check that the evidence supports the findings',
  document_compare:'compare documents', check_links:'check whether links work', citation_format:'format the source references',
  request_tool:'request a tool needed for this task', tool_request_status:'check whether the requested tool is ready',
  project_recovery:'review how to resume the project', task_lifecycle_reconcile:'check which tasks still need attention'
};
const browser = {open:'open a web page', navigate:'go to a web page', tabs:'check which pages are open', snapshot:'read the page',
  click:'select a control on the page', fill:'fill in a form', press:'send a keystroke to the page', select:'choose an option on the page',
  back:'return to the previous page', screenshot:'capture an image of the page', close:'close a browser tab'};
const updates = {status:'check for Nimbus updates', snapshot:'save a backup before updating Nimbus',
  validate:'check whether the Nimbus update is ready', apply:'schedule the Nimbus update'};

function purpose(step) {
  const tool = traceToolName(step), input = traceInput(step);
  switch (tool) {
    case 'shell': case 'exec_command': return commandPurpose(input.command || input.cmd);
    case 'read_file': return 'review ' + subject(input.path || input.file_path);
    case 'write_file': case 'apply_patch': {
      const path = input.path || input.edits?.[0]?.path || step.label || '';
      if (input.edits?.[0]?.operation === 'delete') return 'remove a project file';
      if (/\.test\./i.test(path)) return 'update the project tests';
      if (/tracing\.js\b/i.test(path)) return 'update how Nimbus records task activity';
      if (/report|receipt/i.test(path)) return 'save the work report';
      if (/\.md\b/i.test(path)) return 'update the project notes';
      return 'update the project files';
    }
    case 'run_checks': return tests(Array.isArray(input.files) ? input.files.join(' ') : step.label || '');
    case 'try_faults': return 'check whether the tests would notice a mistake';
    case 'write_stdin': return input.terminate ? 'stop a running process' : input.chars ? 'send input to a running process' : 'check for results from the previous step';
    case 'shared_note': return Object.hasOwn(input,'content') ? 'save notes for the team' : 'review the team’s notes';
    case 'task_history': if (input.callId) return 'review the saved result of an earlier step'; break;
    case 'browser': return Object.hasOwn(browser,input.action) ? browser[input.action] : 'use the browser';
    case 'self_update': return Object.hasOwn(updates,input.action) ? updates[input.action] : 'manage a Nimbus update';
    case 'skydive': return input.action === 'use' ? 'ask Skydive to handle a desktop task' : input.action === 'stop' ? 'stop the Skydive task' : 'check whether Skydive is available';
  }
  return Object.hasOwn(purposes,tool) ? purposes[tool] : 'work on the request';
}

const irregular = {run:['Ran','Running'], make:['Made','Making'], send:['Sent','Sending'],
  read:['Read','Reading'], choose:['Chose','Choosing'], build:['Built','Building'], stop:['Stopped','Stopping'],
  format:['Formatted','Formatting'], use:['Used','Using']};
export function stepSentence(step, savedPurpose) {
  const phrase = savedPurpose || purpose(step);
  const space = phrase.indexOf(' '), verb = phrase.slice(0,space), rest = phrase.slice(space);
  const stem = verb.replace(/e$/,'');
  const [past, present] = irregular[verb] || [stem[0].toUpperCase()+stem.slice(1)+'ed',stem[0].toUpperCase()+stem.slice(1)+'ing'];
  switch (step.state) {
    case 'done': return past + rest;
    case 'running': return present + rest;
    case 'waiting': return step.waitReason === 'approval' ? 'Waiting for approval to ' + phrase :
      traceToolName(step) === 'worker_result' ? 'Waiting for a teammate’s results' :
      step.waitReason === 'input' ? 'Waiting for your answer' : 'Waiting to ' + phrase;
    case 'error': return 'Couldn’t ' + phrase;
    case 'rejected': return 'Didn’t get approval to ' + phrase;
    case 'skipped': return 'Skipped a repeated step';
    case 'paused': return 'Paused while ' + present.toLowerCase() + rest;
    case 'interrupted': case 'stopped': return 'Stopped while ' + present.toLowerCase() + rest;
    default: return verb[0].toUpperCase() + verb.slice(1) + rest;
  }
}
