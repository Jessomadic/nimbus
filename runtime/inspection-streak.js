import {neverRan} from './shell-habits.js';
// Read-only tools. A model that only reads, call after call, is gathering rather than
// concluding. Waiting for delegated results (worker_result) and planning are not counted.
const INSPECTION = new Set(['task_history', 'team_status', 'read_file', 'tool_catalog', 'capabilities', 'question_inbox', 'code_search', 'view_image', 'tool_request_status', 'skills']);
const NEUTRAL = new Set(['update_plan', 'worker_result']);
const NOTICE_EVERY = 15, PAUSE_AT = 90;
// A shell command that only reads: starts with a read command, and nothing in it writes,
// redirects or runs code. Conservative: anything unrecognised counts as an action.
const READ_START = /^\s*(?:cd\s+[^;&|]+[;&]+\s*)?(?:get-content|gc|cat|type|select-string|sls|get-childitem|gci|ls|dir|rg|grep|findstr|head|tail|wc|test-path|get-item|measure-object|git\s+(?:status|log|diff|show|ls-files|grep|blame|rev-parse))\b/i;
const WRITES = /(^|[^-])>|\b(?:set-content|add-content|out-file|remove-item|new-item|move-item|copy-item|rename-item|clear-content|rm|del|mv|cp|mkdir|node|npm|npx|python|py|pwsh|powershell|cmd|invoke-webrequest|iwr|curl|wget|start-process|invoke-expression|iex)\b|\bgit\s+(?:commit|push|pull|checkout|switch|reset|apply|add|merge|rebase|stash|clean|restore|tag)\b/i;
export function readOnlyShell(command) {
  const text = String(command || '');
  return READ_START.test(text) && !WRITES.test(text);
}
const reads = (name, args) => INSPECTION.has(name) || (name === 'shared_note' && args?.content === undefined) || (name === 'shell' && readOnlyShell(args?.command));

// read_file returns at most 4,000 characters, so one source file takes many calls. The next
// unread page of a file version already opened in this window is the same inspection going
// on, not another one (task 3113: a 54 KB file cost 14 of its inspections). Reading a page
// again, tiny pages and a changed file all count as usual.
const PAGE_MIN = 1000, PAGED_FILES = 40;
function continuesFile(state, name, result) {
  if (name !== 'read_file' || result?.error || !Number.isSafeInteger(result?.offset) || !result.sha256) return false;
  const key = String(result.path).toLowerCase() + '@' + result.sha256;
  const files = state.assignmentPages ??= {};
  const seen = files[key];
  if (!seen) {
    const keys = Object.keys(files);
    if (keys.length >= PAGED_FILES) delete files[keys[0]];
    files[key] = [result.offset];
    return false;
  }
  if (seen.includes(result.offset)) return false;
  seen.push(result.offset);
  return String(result.content ?? '').length >= PAGE_MIN || result.hasMore === false;
}

// Liveness signal only. Never use command text to decide permissions.
// Keep an execution worker's investigation across plan changes, polls and
// shell variations. A successful write or verification ends this window.
// A successful change or check, by the worker's own tools or by a command.
export function madeChange(name, args, result) {
  const command = ['exec_command','shell'].includes(name) ? String(args?.command || '') : '';
  const change = /\b(?:writeFile|appendFile|copyFile|rename|unlink|mkdir|rm)(?:Sync)?\s*\(|\b(?:set-content|add-content|out-file|copy-item|move-item|remove-item|new-item|robocopy|xcopy)\b|\bnode\s+--test\b|\bnpm\s+(?:run|test)\b/i;
  const acted = change.test(command) || ['write_file','apply_patch','run_checks','try_faults'].includes(name) ||
    (name === 'shared_note' && result?.saved) || (name === 'self_update' && args?.action !== 'status') ||
    (name === 'ask_worker' && result?.runId && !result.reused);
  // "node --test …; something else" ends with the exit code of the last command.
  const failing = /\bnode\s+--test\b/i.test(command) && /^(?:ℹ|#) fail [1-9]/m.test(String(result?.output ?? ''));
  // robocopy reports success with 0 to 7; 1 means that files were copied.
  const good = result?.exitCode == null || result.exitCode === 0 || /\brobocopy\b/i.test(command) && result.exitCode > 0 && result.exitCode < 8;
  return { command, acted, succeeded: !!acted && !neverRan(result) && result?.status !== 'running' && !result?.error && !result?.denied && !result?.notExecuted && result?.pass !== false && good && !failing };
}
// The local model's window was full, so Nimbus left out files that this worker had read. It has to read
// them again and must not be failed for that: the count starts anew. Once until the next change, so an
// endless reader is still stopped. (Task 3176 stood at 16 of 24 before it had changed anything.)
export function historyShortened(state) {
  if (!state.assignmentInspections || state.readAgain) return false;
  state.readAgain = true; state.assignmentInspections = ''; state.inspectionStreak = 0;
  delete state.assignmentPages;
  return true;
}
export function observeAssignment(state, name, args, result, limit=60) {
  if (NEUTRAL.has(name) || name === 'write_stdin') return;
  const { command, acted, succeeded } = madeChange(name, args, result);
  if (succeeded) {
    delete state.assignmentInspections;
    delete state.assignmentPages;
    delete state.readAgain;
    return;
  }
  if (continuesFile(state, name, result)) return;
  const inspected = reads(name,args) || ['list_files','project_map','git_diff','file_manifest'].includes(name) ||
    (command && !acted && (readOnlyShell(command) ||
      /\b(?:get-content|get-childitem|get-filehash|select-string|test-path|readFileSync|readdirSync|existsSync|statSync|git\s+(?:-C\s+\S+\s+)?(?:status|diff|show|log|rev-parse))\b/i.test(command)));
  const window = state.assignmentInspections = ((state.assignmentInspections || '') + (inspected ? '1' : '0')).slice(-Math.ceil(limit*1.25));
  if (!inspected) return;
  const count = window.split('1').length - 1;
  if (count >= limit) throw Object.assign(new Error('Assignment failed after '+limit+' inspections without an implementation or verification milestone. Check the requested path and prerequisites before reassigning.'), {pause:true,code:'assignment_stalled'});
  if (count === Math.ceil(limit/3) || count === Math.ceil(limit*0.75))
    return {notice:'This assignment has accumulated '+count+' inspections without an implementation or verification milestone. Finish from retained evidence or use fail_task to report the missing prerequisite. Nimbus fails the assignment at '+limit+' inspections in '+Math.ceil(limit*1.25)+' calls.'};
}

export function observeInspection(state, name, args) {
  if (NEUTRAL.has(name)) return { notice: '' };
  if (!reads(name, args)) { state.inspectionStreak = 0; return { notice: '' }; }
  const count = state.inspectionStreak = (Number.isSafeInteger(state.inspectionStreak) ? state.inspectionStreak : 0) + 1;
  if (count >= PAUSE_AT) {
    state.noProgress = true;
    throw Object.assign(new Error(`${count} read-only inspection calls in a row without a conclusion (limit ${PAUSE_AT}); checkpoint retained for inspection`), { pause: true, code: 'no_progress' });
  }
  if (count % NOTICE_EVERY) return { notice: '' };
  return { notice: `You have made ${count} read-only inspection calls in a row without acting or answering. Stop gathering. If you can answer or act with what you already have, do that now. If something specific is still missing, name it, read only that, then give your conclusion.` };
}

// Applying the same edit again and getting the same outcome means the change is already
// in place. Counted over the last 40 edits; a notice on the 3rd time, a pause on the 5th.
// Tests are not counted: their results differ every run, which hid this repetition from
// the exact-cycle detector.
import {createHash} from 'node:crypto';
const EDITS = new Set(['apply_patch', 'write_file']);
export function observeRepeatedChange(state, name, args, result) {
  if (!EDITS.has(name) || result?.error || result?.denied) return { notice: '' };
  const fingerprint = createHash('sha256').update(JSON.stringify([name, args, result])).digest('hex');
  const recent = Array.isArray(state.recentChanges) ? state.recentChanges : [];
  recent.push(fingerprint);
  state.recentChanges = recent.slice(-40);
  const times = state.recentChanges.filter(value => value === fingerprint).length;
  if (times >= 5) {
    state.noProgress = true;
    throw Object.assign(new Error(`The identical change was applied ${times} times with an identical result (${name}); it is already in place. Checkpoint retained for inspection`), { pause: true, code: 'no_progress' });
  }
  if (times === 3) return { notice: `You have applied this identical change 3 times and it produced the same result each time: it is already in place. Do not apply it again. Run a different check, or change a different cause, or report what is blocking you.` };
  return { notice: '' };
}

// The same result again and again, with only the arguments changing, is no new
// information: paging past the end of a file (task 2936: 668 empty reads in a row), or
// rerunning a check whose outcome never changes. Volatile fields (session ids, process ids,
// timestamps) are ignored. Waiting on a child task or a running process is not counted.
const POLLING = new Set(['worker_result', 'tool_request_status', 'write_stdin', 'question_inbox', 'team_status', 'update_plan']);
const VOLATILE = /^(?:id|pid|sessionId|callId|startedAt|endedAt|observedAt|updatedAt|durationMs|elapsedMs|cwd|nextOffset|offset)$/;
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key]) => !VOLATILE.test(key)).map(([key, item]) => [key, stable(item)])) : value;
const SAME_NOTICE = 5, SAME_PAUSE = 12;
export function observeSameResult(state, name, args, result) {
  if (POLLING.has(name)) return { notice: '' };
  const fingerprint = createHash('sha256').update(JSON.stringify([name, stable(result)])).digest('hex');
  const previous = state.sameResult;
  const count = previous?.fingerprint === fingerprint ? previous.count + 1 : 1;
  state.sameResult = { fingerprint, count };
  if (count >= SAME_PAUSE) {
    state.noProgress = true;
    throw Object.assign(new Error(`${count} calls in a row returned exactly the same result (${name}); no new information. Checkpoint retained for inspection`), { pause: true, code: 'no_progress' });
  }
  if (count === SAME_NOTICE) return { notice: `Your last ${count} calls returned exactly the same result, so they gave you no new information. If you were reading part of a file you are probably past its end. Stop repeating this; use what you have, try a different approach, or report what is blocking you.` };
  return { notice: '' };
}

// Make an empty result explicit: "printed nothing" is easy to miss in an empty string.
export function resultHint(name, result) {
  if (name !== 'shell' || !result || result.exitCode !== 0 || result.output || result.stderr) return null;
  return { note: 'The command printed nothing. If you were reading part of a file, you are past its end.' };
}

// The same failure again and again although the model changes things in between: its
// changes are not reaching the failure. Usually the model is filtering the output down to
// a line that does not say what failed (task 2761: 20 patches, one assertion line).
// A notice every 4 identical failed outcomes; never a pause, since hard bugs take tries.
const OUTCOMES = new Set(['exec_command', 'write_stdin', 'run_checks', 'shell']);
const SAME_FAILURE_EVERY = 4;
export function observeSameOutcome(state, name, args, result) {
  if (!OUTCOMES.has(name) || !result || !Number.isInteger(result.exitCode) || result.status === 'running') return { notice: '' };
  const failedRun = result.exitCode !== 0 || result.pass === false || result.timedOut === true;
  if (!failedRun) { if (name === 'run_checks') delete state.sameFailure; return { notice: '' }; }
  const fingerprint = createHash('sha256').update(JSON.stringify([result.exitCode, String(result.output ?? '').trim().slice(-4000), String(result.stderr ?? '').trim().slice(-2000), result.pass ?? null])).digest('hex');
  const count = state.sameFailure?.fingerprint === fingerprint ? state.sameFailure.count + 1 : 1;
  state.sameFailure = { fingerprint, count };
  if (count % SAME_FAILURE_EVERY) return { notice: '' };
  return { notice: `Your last ${count} failed commands ended with exactly the same output even though you changed things in between, so your changes are not reaching the failure. Run the failing command once and read its complete output (do not filter it with Select-String, findstr or similar), find the exact failing test and line, and change your approach, or report what is blocking you.` };
}

// Busy but not converging: each call differs, but the test results never get better.
// Measured from the last test summary in a command's output (node --test "ℹ pass/fail" or
// TAP "# pass/fail"; nested summaries come earlier). Fewer failures, or more passes with as
// few failures, is progress. A notice after 6 runs without improving on the best result, a
// pause after 15, so a task that cannot converge stops and reports instead of churning.
const PROGRESS_NOTICE = 6, PROGRESS_PAUSE = 15;
const lastCount = (text, word) => { const all = [...text.matchAll(new RegExp('(?:^|\\n)\\s*(?:ℹ|#)\\s*' + word + '\\s+(\\d+)', 'g'))]; return all.length ? Number(all.at(-1)[1]) : null; };
export function observeTestProgress(state, name, args, result) {
  if (!OUTCOMES.has(name) || !result || result.status === 'running') return { notice: '' };
  const text = String(result.output ?? result.stdout ?? '') + '\n' + String(result.stderr ?? '');
  const pass = lastCount(text, 'pass'), fail = lastCount(text, 'fail');
  if (pass === null || fail === null) return { notice: '' };
  if (fail === 0 && pass > 0) { delete state.testProgress; return { notice: '' }; }
  const best = state.testProgress?.best;
  if (!best || fail < best.fail || (fail === best.fail && pass > best.pass)) { state.testProgress = { best: { pass, fail }, since: 0 }; return { notice: '' }; }
  const since = state.testProgress.since + 1;
  state.testProgress = { best, since };
  if (since >= PROGRESS_PAUSE) {
    state.noProgress = true;
    throw Object.assign(new Error(`${since} test runs in a row without improving on the best result (${best.pass} passed, ${best.fail} failed). Paused for review: the remaining failure may need a different approach or a stronger model. Checkpoint retained`), { pause: true, code: 'no_progress' });
  }
  if (since === PROGRESS_NOTICE) return { notice: `${since} test runs in a row have not improved on your best result (${best.pass} passed, ${best.fail} failed). Your recent changes are not helping. Step back: read the failing test and the code it exercises, form one specific hypothesis, and test it; or report what is blocking you.` };
  return { notice: '' };
}
