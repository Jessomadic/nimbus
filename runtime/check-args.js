import {isDeepStrictEqual} from 'node:util';
// Whether a run_checks call is a required check. A timeout changes how long a check may
// run, not what it verifies, so timeoutSeconds is ignored; everything else must match.
// (A local model always added timeoutSeconds, so its passing checks never counted.)
const verified = args => { if (!args || typeof args !== 'object') return args; const { timeoutSeconds, ...rest } = args; return rest; };
export function sameCheckArgs(actual, required) {
  if (!actual || typeof actual !== 'object') return false;
  return isDeepStrictEqual(verified(actual), verified(required));
}
