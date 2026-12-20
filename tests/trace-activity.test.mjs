import test from 'node:test';
import assert from 'node:assert/strict';
import {describeTraceStep,traceInput,traceTechnicalDetails} from '../public/trace-activity.js';

const step = (tool, input, extra = {}) => ({tool, text: `${tool}(${JSON.stringify(input)})`, state: 'done', ...extra});

test('activity explains history, handoffs, results, plans and update stages without claiming success', () => {
  assert.equal(describeTraceStep(step('task_history', {runId: 344, limit: 15, maxChars: 26000})), 'Reviewing task #344’s history');
  assert.equal(describeTraceStep(step('task_history', {limit: 5})), 'Reviewing recent task history');
  assert.equal(describeTraceStep(step('task_history', {runId: 344, callId: '344:call_1'})), 'Retrieving saved tool evidence for task #344');
  assert.equal(describeTraceStep(step('team_status', {includeRecent: true, limit: 30})), 'Checking team progress and recent work');
  assert.equal(describeTraceStep(step('tool_catalog', {query: 'read_file'})), 'Finding available tools: read file');
  assert.equal(describeTraceStep(step('ask_worker', {to: '13', task: 'Retrieve milestone evidence'})), 'Handing off work: Retrieve milestone evidence');
  assert.equal(describeTraceStep(step('worker_result', {runId: 353})), 'Checking task #353’s progress and result');
  assert.equal(describeTraceStep(step('worker_result', {runId: 353}, {state: 'waiting', waitReason: 'delegated'})), 'Waiting for task #353');
  assert.equal(describeTraceStep(step('worker_result', {runId: 353}, {state: 'waiting', waitReason: 'approval'})), 'Checking task #353’s progress and result');
  assert.equal(describeTraceStep(step('update_plan', {steps: [{step: 'Retrieve evidence', status: 'completed'}, {step: 'Review compatibility', status: 'in_progress'}]})), 'Updating the work plan: Review compatibility');
  assert.equal(describeTraceStep(step('self_update', {action: 'validate'}, {state: 'error'})), 'Validating the Nimbus update');
  assert.equal(describeTraceStep(step('self_update', {action: 'apply'})), 'Scheduling the Nimbus update after active tasks finish');
});

test('historical truncation retains only real top-level context and never reads a fake property inside task text', () => {
  const full = step('ask_worker', {to: '13', task: 'Retrieve the complete work order and the canonical milestone evidence. '.repeat(5)});
  const retained = {...full, text: `ask_worker(${JSON.stringify({to: '13', task: 'Retrieve the complete work order and the canonical milestone evidence. '.repeat(5)}).slice(0, 120)})`};
  assert.match(describeTraceStep(retained), /^Handing off work: Retrieve the complete work order.*…$/);
  assert.equal(traceInput(retained).to, '13');
  const misleading = step('ask_worker', {task: 'Quote: "to": "Wrong worker", with \\ and unicode ☁', to: '13'});
  assert.equal(traceInput(misleading).to, '13');
  assert.deepEqual(traceInput({tool: 'ask_worker', text: 'ask_worker({"task":"Say \\"to\\": \\"99\\" then keep read)'}).to, undefined);
  assert.equal(describeTraceStep({tool: 'update_plan', text: 'update_plan({"steps":[{"step":"Recover complete owner work order","status":"in_progr)'}), 'Updating the work plan');
  for (const tail of ['\\', '\\u', '\\u26', '\\u260', '\\"']) {
    assert.doesNotThrow(() => describeTraceStep({tool: 'ask_worker', text: 'ask_worker({"to":"13","task":"Read ' + tail + ')'}));
  }
});

test('structured input, unknown tools, ordinary notes and raw details remain available without mutating evidence', () => {
  const action = {tool: 'read_file', text: 'read_file(truncated)', args: {path: 'F:\\Nimbus\\README.md'}, state: 'done'};
  const before = JSON.stringify(action);
  assert.equal(describeTraceStep(action), 'Reading README.md in Nimbus');
  assert.match(traceTechnicalDetails(action), /"path": "F:\\\\Nimbus\\\\README.md"/);
  assert.equal(JSON.stringify(action), before);
  assert.equal(describeTraceStep({tool: 'mcp__github__get_issue', input: {title: 'Review navigation'}}), 'Using github · get issue: Review navigation');
  assert.equal(describeTraceStep({text: 'Compacting retained context…'}), 'Compacting retained context…');
  assert.equal(describeTraceStep({tool: 'task_history', text: 'malformed'}), 'Reviewing recent task history');
  const raw = step('shell', {command: 'npm test'});
  assert.equal(traceTechnicalDetails(raw), raw.text);
  assert.equal(describeTraceStep(raw), 'Running a command: npm test');
  assert.equal(describeTraceStep(step('shared_note', {key: 'milestones', content: ''})), 'Saving shared project notes: milestones');
  assert.equal(describeTraceStep({tool: 'constructor', text: 'constructor({})'}), 'Using constructor');
  assert.equal(describeTraceStep({tool: 'update_plan', input: {steps: {find: 1}}}), 'Updating the work plan');
  assert.doesNotThrow(() => describeTraceStep({tool: 'read_file', text: 'read_file({"\\uZZZZ":"broken"})'}));
});

// Steps that differ must not look identical: the Builder's node scripts all began with the
// same 115 characters, and reading pages 1, 2 and 3 of one file showed the same label.
test('commands are summarized by what they do, not their first characters',()=>{
  const cmd=c=>describeTraceStep(step('exec_command',{command:c}));
  assert.equal(cmd("Set-Location F:/x/candidate; Get-Content candidate/runtime/lumos.js | Select-Object -Skip 589 -First 60"),'Reading lines 590–649 of lumos.js');
  assert.equal(cmd("Get-Content run-fixture/evidence/stop.json | Select-Object -Skip 1385 -First 3"),'Reading lines 1386–1388 of stop.json');
  assert.equal(cmd("Get-Content qa.tap.txt | Select-Object -Last 12"),'Reading the last 12 lines of qa.tap.txt');
  assert.equal(cmd("Select-String -Path candidate/runtime/lumos.js -Pattern 'function deliver|attachHostRun'"),'Searching lumos.js for function deliver|attachHostRun');
  assert.equal(cmd("Get-Content qa-successor.tap.txt | Select-String -Pattern 'not ok 7' -Context 0,14"),'Searching qa-successor.tap.txt for not ok 7');
  assert.equal(cmd("node --no-warnings --test --test-concurrency=1 F:/Nimbus/data/bots/2/artifacts/x/repair.test.mjs 2>&1 | Select-String ok"),'Running tests: repair.test.mjs');
  const a=cmd("node -e \"const fs=require('fs');const base='F:/Nimbus/data/bots/2/artifacts/lumos-burst-answer-binding-v14/';const t=fs.readFileSync(base+'runtime/lumos.js','utf8').split('\\n');console.log(t.slice(440,470).join('\\n'))\"");
  const b=cmd("node -e \"const fs=require('fs');const base='F:/Nimbus/data/bots/2/artifacts/lumos-burst-answer-binding-v14/';const r=JSON.parse(fs.readFileSync(base+'receipt.json','utf8'));console.log(r.files)\"");
  assert.equal(a,'Running a Node script on lumos.js');assert.equal(b,'Running a Node script on receipt.json');assert.notEqual(a,b);
  assert.equal(cmd('git status --short'),'Running git status: --short');
  assert.equal(cmd('Get-FileHash -Algorithm SHA256 burst-answer.patch,repair.json'),'Hashing burst-answer.patch, repair.json');
  assert.equal(cmd('npm test'),'Running a command: npm test');
});
test('reads, checks, edits and saved evidence say which file and which part',()=>{
  assert.equal(describeTraceStep(step('read_file',{path:'F:/Nimbus/data/bots/2/artifacts/lumos-v14/receipt.json',offset:4100,limit:4000})),'Reading receipt.json in lumos-v14, from character 4,100');
  assert.equal(describeTraceStep(step('read_file',{path:'F:/Nimbus/data/bots/2/artifacts/lumos-v14/receipt.json',limit:100})),'Reading receipt.json in lumos-v14');
  assert.equal(describeTraceStep(step('run_checks',{runner:'node_test',path:'F:/Nimbus',files:['F:/Nimbus/data/shared/lumos/successor-collection.test.mjs']})),'Running checks: successor-collection.test.mjs');
  assert.equal(describeTraceStep(step('run_checks',{runner:'npm_script',path:'F:/Nimbus',script:'test'})),'Running checks: npm run test');
  assert.equal(describeTraceStep(step('apply_patch',{edits:[{path:'F:/x/repair.test.mjs'},{path:'F:/x/runtime/maintenance.js'}]})),'Applying code changes to repair.test.mjs and 1 more file');
  assert.equal(describeTraceStep(step('write_file',{path:'F:/x/out/report.json',content:'{}'})),'Writing report.json in out');
  assert.equal(describeTraceStep(step('task_history',{runId:3016,callId:'2981:exec-98',offset:2500,maxChars:2500})),'Retrieving saved tool evidence for task #3016, from character 2,500');
});
test('a label recorded from the full arguments is shown, except for waiting, which changes',()=>{
  assert.equal(describeTraceStep({tool:'exec_command',text:'exec_command({"command":"node -e \\"const fs=)',label:'Running a Node script on lumos.js',state:'done'}),'Running a Node script on lumos.js');
  assert.equal(describeTraceStep({tool:'worker_result',input:{runId:5},label:'Checking task #5’s progress and result',state:'waiting',waitReason:'delegated'}),'Waiting for task #5');
});

test('quoted PowerShell paths and Node line ranges distinguish adjacent reads',()=>{
  const describe=command=>describeTraceStep(step('exec_command',{command}));
  assert.equal(describe('Get-Content -LiteralPath "F:/Project Files/QA report.txt" -Tail 20'),'Reading the last 20 lines of QA report.txt');
  assert.equal(describe("Select-String -Pattern 'read input' -Path 'F:/Project Files/worker.js'"),'Searching worker.js for read input');
  const command="node -e \"const lines=fs.readFileSync('runtime/lumos.js','utf8').split('\\n');for(let i=29;i<88;i++)console.log(lines[i].slice(0,280));\"";
  assert.equal(describe(command),'Reading lines 30–88 of lumos.js');
  assert.equal(describe(command.replace('29;i<88','88;i<133')),'Reading lines 89–133 of lumos.js');
});
