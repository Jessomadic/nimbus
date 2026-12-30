import {commandPurpose, stepSentence} from './step-purpose.js';
import {traceInput, traceToolName} from './trace-activity.js';

// Older servers return full event records. Keep only the plain descriptions.
export function commandPurposes(calls) {
  const purposes = [];
  for (const call of calls || []) {
    if (!['exec_command','shell'].includes(call.name)) continue;
    try {
      const input = typeof call.args === 'string' ? JSON.parse(call.args) : call.args;
      const command = input?.command || input?.cmd;
      if (typeof command === 'string') purposes.push([call.id,commandPurpose(command)]);
    } catch { /* A damaged record must not hide the other steps. */ }
  }
  return purposes;
}

// Saved previews stop at 120 characters, frequently in the imports of a script.
// Look up the original action only when its page is opened. Never execute it.
export function createStepHistory({load, changed}) {
  const cache = new Map();
  return function sentence(step, runId) {
    if (!runId || !step.id || !['exec_command','shell'].includes(traceToolName(step))) return stepSentence(step);
    const input = traceInput(step);
    const command = input.command || input.cmd;
    if (typeof command === 'string' && command && !command.endsWith('…')) return stepSentence(step);
    const id = runId + ':' + step.id;
    let entry = cache.get(runId);
    if (!entry) {
      if (cache.size >= 16) cache.delete(cache.keys().next().value);
      entry = {phrases:new Map(), requested:new Set()};
      cache.set(runId,entry);
    }
    if (!entry.phrases.has(id) && !entry.requested.has(id)) {
      entry.requested.add(id);
      if (!entry.pending) {
        entry.pending = true;
        Promise.resolve().then(() => load(runId)).then(result => {
          if (cache.get(runId) !== entry) return;
          entry.phrases = new Map(result.purposes || commandPurposes(result.tools));
          changed(runId);
        }).catch(() => {}).finally(() => { entry.pending = false; });
      }
    }
    return stepSentence(step,entry.phrases.get(id));
  };
}
