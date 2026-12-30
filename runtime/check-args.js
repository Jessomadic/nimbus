import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
// The same file, however its absolute path is written: on Windows "F:\\work\\a.json" and
// "f:/work/a.json" are one file. (Task 3172 read back both of its results twice with backslashes;
// its assignment had forward slashes, so nothing counted and the finished task ended as an error.)
const canonical = file => { const full = path.resolve(file); return process.platform === 'win32' ? full.toLowerCase() : full; };
export function sameFile(a, b) {
  return typeof a === 'string' && typeof b === 'string' && path.isAbsolute(a) && path.isAbsolute(b) && canonical(a) === canonical(b);
}
// Whether a run_checks call is a required check. A timeout changes how long a check may
// run, not what it verifies, so timeoutSeconds is ignored; everything else must match.
// (A local model always added timeoutSeconds, so its passing checks never counted.)
const verified = args => {
  if (!args || typeof args !== 'object') return args;
  const { timeoutSeconds, ...rest } = args;
  if (typeof rest.path !== 'string' || !path.isAbsolute(rest.path)) return rest;
  const inside = file => typeof file === 'string' ? canonical(path.resolve(rest.path, file)) : file;
  return { ...rest, path: canonical(rest.path), ...(Array.isArray(rest.files) ? { files: rest.files.map(inside) } : {}), ...(typeof rest.testDirectory === 'string' ? { testDirectory: inside(rest.testDirectory) } : {}) };
};
export function sameCheckArgs(actual, required) {
  if (!actual || typeof actual !== 'object') return false;
  return isDeepStrictEqual(verified(actual), verified(required));
}
