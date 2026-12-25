import {createHash} from 'node:crypto';
import {readOnlyShell} from './inspection-streak.js';

// Compare results only within the current local run. Terminal receipts, test
// timings and JSON key order vary even when the model learned nothing new.
const digest = value => createHash('sha256').update(JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item
)).digest('hex');
const commandTools = new Set(['shell', 'exec_command', 'run_checks']);
const waiting = new Set(['tool_request_status','question_inbox','team_status','write_stdin','request_user_input']);
const reading = new Set(['read_file','list_files','code_search','task_history','tool_catalog','project_map','git_diff']);
// An advisory only. In particular, never infer permissions or stop a task
// based on matching shell text. Builder also inspects files via node -e.
function looksLikeInspection(name,args) {
  if (reading.has(name)) return true;
  if (name !== 'exec_command' && name !== 'shell') return false;
  const command = String(args?.command ?? '').replace(/^\s*(?:powershell|pwsh)(?:\s+-NoProfile)?\s+-Command\s+["']?/i,'');
  return readOnlyShell(command) || (/^\s*node\s+-e\b/.test(command) && /\breadFileSync\(/.test(command) &&
    !/\b(?:write|append|rename|unlink|mkdir|rm|exec|spawn|copyFile)\w*\(/.test(command));
}
const testText = text => typeof text === 'string'
  ? text.replace(/^([ \t]*(?:#[ \t]*)?duration_ms:?[ \t]+)[\d.]+/gm, '$1<elapsed>')
        .replace(/\([\d.]+ms\)$/gm, '(<elapsed>)') : text;

function observed(name, result) {
  if (result?.error) return [result.code, result.error, result.path, result.sha256];
  if (!commandTools.has(name)) return result;
  return [result?.cwd, result?.status, result?.exitCode, result?.pass, result?.timedOut,
    result?.freshOutputObservation?.files, testText(result?.output ?? result?.stdout), testText(result?.stderr)];
}

// Find two complete adjacent passes through the same sequence. Keep the
// individual requests as well, so a changed argument can still make progress.
function cycle(history) {
  for (let size = 1; size * 2 <= history.length; size++) {
    const tail = history.slice(-size);
    if (tail.every((step, i) => step.key === history.at(i - 2 * size).key)) return tail;
  }
}

function advice(name, result) {
  if (name === 'task_history' && result?.error) return 'Use team_status to identify an accessible task or report what you could verify. Respect task ownership.';
  if (name === 'ask_worker' && result?.knownNonexecution) return 'No child started. Correct the specific assignment or project error before delegating again.';
  if (result?.error) return 'Correct the reported error or use a different source of evidence.';
  if (name === 'run_checks' && result?.pass) return 'This check passed. Read back any required outputs and conclude if the requirements are met.';
  if (name === 'read_file') return result?.hasMore ? 'Use the returned nextOffset for the next page.' : 'This read reached the end of the file. Use the content already returned.';
  if (commandTools.has(name) && result?.exitCode === 0 && !result.output && !result.stdout) return 'The command printed nothing. Stop advancing past empty output.';
  return 'Use the retained result to take a different next step or explain the specific blocker.';
}

// answer: marks the calls that came in one answer of the model.
export function observeLocalStep(state, name, args, result, answer) {
  if (waiting.has(name) || (name==='worker_result' && !result?.error && !['done','stopped','error','paused','interrupted'].includes(result?.status)) ||
      result?.status === 'running' || result?.uncertain || result?.denied) {
    delete state.localProgress;
    return;
  }
  const history = state.localProgress?.history ?? [];
  const request = digest([name, args]);
  const outcome = observed(name, result);
  // A rejected assignment can be reworded indefinitely without addressing the
  // error. Empty PowerShell pages likewise only change the requested offset.
  const paging = ['shell','exec_command'].includes(name) && result?.exitCode === 0 &&
    !result.output && !result.stderr && /\bSelect-Object\b.*-Skip\s+\d+/i.test(args?.command);
  const target = paging ? {...args, command:args.command.replace(/-Skip\s+\d+/ig, '-Skip <offset>')}
    : result?.knownNonexecution ? args?.to : request;
  const key = digest([name, target, outcome]), before = history.at(-1);
  // Several different assignments in one answer that are refused for one reason are one step: the model
  // wrote them all before it saw the first refusal. (Task 3162 sent ten at once and was stopped as a loop.)
  if (result?.knownNonexecution && answer !== undefined && before?.answer === answer && before.key === key && before.request !== request) return;
  history.push({name, request, key, ...(answer === undefined ? {} : {answer})});
  if (history.length > 64) history.shift();
  const reads = name==='update_plan' ? state.localProgress?.reads ?? 0 :
    looksLikeInspection(name,args) ? (state.localProgress?.reads ?? 0)+1 : 0;
  const progress = state.localProgress = {history,reads};
  const loop = cycle(history);
  if (!loop) {
    if (reads && reads%15===0 && name!=='update_plan' && !(state.inspectionStreak && state.inspectionStreak%15===0)) {
      progress.notice = 'You have made '+reads+' inspection calls. Review the active assignment. Use the evidence already collected to produce the requested work or answer now. If a specific fact is missing, target only that gap. Complete any required checks and readbacks.';
    }
    return;
  }
  progress.next = loop[0].request;
  progress.tool = loop[0].name;
  progress.period = loop.length;
  progress.notice = 'The last ' + loop.length + ' tool call(s) repeated with unchanged results. ' +
    advice(name, result) + ' Do not replay the sequence. Follow the current assignment and any later corrections.';
  // Reworded holds and changing offsets can evade exact replay prevention.
  if (history.length >= 5 * loop.length &&
      history.slice(-5 * loop.length).every((step, i) => step.key === loop[i % loop.length].key)) {
    pauseLocalLoop(state, name);
  }
  return progress.notice;
}

function pauseLocalLoop(state, name) {
  state.noProgress = true;
  throw Object.assign(new Error('Local model kept repeating ' + name + ' without new evidence after recovery. Checkpoint retained for review.'), {pause:true, code:'no_progress'});
}

// Never invent a tool receipt. A refused replay ends the proposed batch so
// dependent actions cannot run on a result that was never obtained.
export function refuseLocalReplay(state, name, args) {
  const progress = state.localProgress;
  if (!progress?.next || progress.next !== digest([name, args])) return false;
  if (progress.refused) pauseLocalLoop(state, name);
  progress.refused = true;
  progress.notice = 'Nimbus skipped a duplicate ' + name + ' request and the rest of that batch. Nothing in that skipped portion ran. That tool is withheld for this turn only. ' + progress.notice;
  return true;
}
