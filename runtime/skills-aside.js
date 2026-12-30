// Looks through the skills beside the main thread. Every file of every skill is read and checked for it, about two seconds: done in the main
// thread, everything else stood still for that long, and Lumos fell silent in the middle of a sentence (2026-12-29).
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {discoverSkills} from './skills.js';
const ASIDE = 'nimbus-skills';
export function listSkills(roots, args = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), {workerData: {kind: ASIDE, roots, args}});
    worker.once('message', m => m.error ? reject(Object.assign(new (m.range ? RangeError : Error)(m.error), m.code ? {code: m.code} : {})) : resolve(m.result));
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`The look through the skills ended without a result (${code})`)));   // after a result this changes nothing
  });
}
if (!isMainThread && workerData?.kind === ASIDE) {
  try { parentPort.postMessage({result: discoverSkills(workerData.roots, workerData.args)}); }
  catch (error) { parentPort.postMessage({error: error.message, code: error.code, range: error instanceof RangeError}); }
}
