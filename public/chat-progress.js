import {traceInput, traceToolName} from './trace-activity.js';
import {traceWaitingLabel} from './trace-state.js';

// The chat describes the work. Exact names, arguments and the original plan stay in Details.
const actions = {
  read: ['Reading project files', 'Reviewed project files'],
  find: ['Looking for relevant files', 'Searched the project'],
  edit: ['Making changes', 'Edited files'],
  test: ['Running checks', 'Ran checks'],
  compare: ['Reviewing changes', 'Reviewed changes'],
  plan: ['Planning the work', 'Updated the plan'],
  handoff: ['Assigning work to the team', 'Assigned work'],
  team: ['Checking team progress', 'Checked team progress'],
  history: ['Reviewing earlier work', 'Reviewed earlier work'],
  research: ['Looking up information', 'Looked up information'],
  save: ['Saving project notes', 'Saved project notes'],
  notes: ['Checking project notes', 'Checked project notes'],
  tools: ['Checking available tools', 'Checked available tools'],
  question: ['Checking for questions', 'Checked for questions'],
  desktop: ['Working on the desktop'],
  browser: ['Using the browser'],
  output: ['Collecting results'],
  command: ['Working on the project'],
  other: ['Working on your request']
};
const families = new Map(Object.entries({
  read: 'read_file log_read view_image',
  find: 'list_files code_search project_map file_manifest',
  edit: 'write_file apply_patch',
  test: 'run_checks try_faults check_links security_scan health_probe',
  compare: 'git_inspect git_diff change_impact document_compare',
  plan: 'update_plan', handoff: 'ask_worker', team: 'team_status worker_result',
  history: 'task_history', research: 'research_search research_fetch knowledge_search scholar_search',
  tools: 'tool_catalog connector_inventory skills capabilities tool_request_status',
  question: 'question_inbox', output: 'write_stdin', browser: 'browser', desktop: 'skydive'
}).flatMap(([kind, names]) => names.split(' ').map(name => [name, kind])));

function category(step) {
  const tool = traceToolName(step);
  if (tool === 'shared_note') return Object.hasOwn(traceInput(step), 'content') ? 'save' : 'notes';
  if (tool !== 'shell' && tool !== 'exec_command') return families.get(tool) || 'other';
  const input = traceInput(step);
  const cmd = String(input.command || input.cmd || '').slice(0, 512);
  if (/^Running tests\b/.test(step.label) || /\b(?:node\b[^;\n]*--test\b|npm (?:run )?test\b|pytest\b)/i.test(cmd)) return 'test';
  if (/^Reading\b/.test(step.label) || /\b(?:Get-Content|readFileSync)\b/i.test(cmd)) return 'read';
  if (/^Searching\b/.test(step.label) || /\b(?:rg|Select-String|Get-ChildItem)\b/i.test(cmd)) return 'find';
  if (/\bgit\s+(?:diff|log|status|show)\b/i.test(cmd)) return 'compare';
  return 'command';
}

export function milestone(text) {
  const line = String(text || '').trim().replace(/\s+/g, ' ');
  if (!line) return '';
  if (/\bwork order\b/i.test(line)) return 'Review the original request';
  if (/^bounded check\b.*\bfiles exist/i.test(line)) return 'Check that the files are available';
  if (/^(?:create|build|prepare)\b.*\bscratch copy/i.test(line)) return 'Make a working copy';
  if (/^apply\b.*\bscratch copy/i.test(line)) return 'Apply changes to the copy';
  if (/^fix\b.*\bfailing\b.*\btests?\b/i.test(line)) return 'Fix the failing tests';
  if (/^(run|re-?run)\b.*\b(tests?|regression|suite)\b/i.test(line)) return 'Run the tests';
  if (/^(write|save|create)\b.*\b(report|receipt|outputs?)\b/i.test(line)) return 'Save the results';
  if (/^triage\b.*\bfailures\b/i.test(line)) return 'Investigate earlier failures';
  if (/^(?:read|review|inspect)\b.*(?:pinned checker|patches|impl report)/i.test(line)) return 'Review the proposed changes';
  if (/^(?:retrieve|verify|read)\b.*(?:guide|instructions)\b/i.test(line)) return 'Review the instructions';
  if (/^(assess|confirm|clarify)\b.*\b(scope|requirements?|criteria)\b/i.test(line)) return 'Confirm the requirements';
  if (/^[\p{L}\d ,’'.!?-]{1,56}$/u.test(line) && !/\b(?:Get-\w+|Set-\w+|Remove-\w+|Select-\w+|Invoke-\w+|import|curl|grep|python|powershell|pwsh|mkdir|echo|rm|cd|ls|cat|bash|cmd|rg|dir|sudo|pip|npx|require)\b/i.test(line) && !/\b(?:checker|fixture|artifact|codebase|egress|probe|OTLP|OTel|deps|npm|node|git|hash|orchestrator|SHA|baseline)\b|[+<>]/i.test(line) && !/[/\\{}$;=]|\w_\w|\w\.(?:[mc]?js|json|md|py|ts|ps1)\b|--\w|[a-f0-9]{12}/i.test(line)) return line;
  if (/^(read|inspect|review|locate|find|identify|audit)\b/i.test(line)) return 'Review the relevant files';
  if (/^(add|write|extend|update)\b.{0,24}\btests?\b/i.test(line)) return 'Update the tests';
  if (/^(run|test|verify|validate|check|re-?run)\b/i.test(line)) return 'Check the results';
  if (/^(fix|edit|patch|update|apply|implement|change|modify)\b/i.test(line)) return 'Make the changes';
  if (/^(report|summari[sz]e|document)\b/i.test(line)) return 'Summarize the results';
  return '';
}

const states = {
  done: 'Finished', stopped: 'Stopped', interrupted: 'Interrupted', paused: 'Paused',
  needs_review: 'Needs your review', waiting_tool: 'Waiting for a new tool', error: 'Task failed'
};
const waits = {
  'Waiting for delegated work': 'Waiting for the team',
  'Waiting for automatic recovery': 'Waiting for Nimbus to retry',
  'The Orchestrator is resolving a question': 'Nimbus is resolving a question'
};

// Only this worker's own plan has a known denominator. Tool calls, tokens,
// child tasks and the three-row display window are not units of completion.
export function taskCompletion(trace) {
  if (trace.status === 'done') return {percent:100, reason:'This worker finished the assignment.'};
  const steps = trace.plan?.steps;
  if (!Array.isArray(steps) || !steps.length ||
      steps.some(item => !['pending','in_progress','completed'].includes(item?.status))) {
    return {percent:null, reason:'No milestone plan is available for this assignment.'};
  }
  const count = steps.filter(item => item.status === 'completed').length;
  if (count === steps.length) {
    return {percent:99, reason:'All milestones are checked off. The task is still open.'};
  }
  return {
    percent: Math.round(100 * count / steps.length),
    reason: count + ' of ' + steps.length + ' milestones completed by this worker.'
  };
}

export function chatProgress(trace) {
  const {steps, status} = trace;
  const live = status === 'running';
  const wait = live && traceWaitingLabel(steps);
  const current = steps.findLast(step => step.state === 'running') || steps.at(-1);
  const kind = current && category(current);
  let title = states[status] || 'Task ended';
  if (live) {
    if (wait) title = waits[wait] || wait;
    else if (trace.compacting || trace.source === 'auto-compact') title = 'Summarizing the conversation';
    else if (current?.state === 'skipped') title = 'Trying a different approach';
    else if (current?.state === 'error' || current?.state === 'rejected') title = 'Reviewing a problem';
    else title = kind ? actions[kind][0] : 'Getting started';
  }
  const rows = [];
  if (live || status === 'paused' || status === 'needs_review') {
    const plan = trace.plan?.steps || [];
    let index = plan.findIndex(item => item.status === 'in_progress');
    if (index < 0) index = plan.findIndex(item => item.status !== 'completed');
    const start = Math.max(0, Math.min((index < 0 ? plan.length : index) - 1, plan.length - 3));
    for (const item of plan.slice(start, start + 3)) {
      const label = milestone(item.step);
      if (!label) continue;
      const match = rows.find(row => row.label === label);
      if (!match) rows.push({label, status:item.status});
      else if (item.status === 'in_progress') match.status = item.status;
    }
    // Without a plan, show only distinct activities that actually finished.
    // A successful check invocation doesn't tell us whether its tests passed.
    if (!rows.length) {
      const seen = new Set();
      for (let i = steps.length - 1; i >= Math.max(0, steps.length - 60) && rows.length < 3; i--) {
        if (steps[i].state !== 'done') continue;
        const group = category(steps[i]);
        const label = actions[group][1];
        if (!label || seen.has(group) || (group === kind && !wait)) continue;
        seen.add(group);
        rows.unshift({label, status:'completed'});
      }
    }
  }
  return {title, rows, waiting:!!wait};
}
