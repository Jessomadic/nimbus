// Read-only tools. A model that only reads, call after call, is gathering rather than
// concluding. Waiting for delegated results (worker_result) and planning are not counted.
const INSPECTION = new Set(['task_history', 'team_status', 'read_file', 'tool_catalog', 'capabilities', 'question_inbox', 'code_search', 'view_image', 'tool_request_status', 'skills']);
const NEUTRAL = new Set(['update_plan', 'worker_result']);
const NOTICE_EVERY = 15, PAUSE_AT = 90;
const reads = (name, args) => INSPECTION.has(name) || (name === 'shared_note' && args?.content === undefined);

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
