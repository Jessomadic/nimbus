// Lumos Display, step 15: quick answer or the full Lumos.
// The full Lumos needs 6 s or more for his first word, so simple questions go to a
// quick model with a short context; money, numbers and orders go to the full Lumos
// at once with an acknowledgement spoken first.
import {randomUUID} from 'node:crypto';
import {createLiveText} from '../live-text.js';
import {redact} from '../../redact.js';
import {needsFull} from './words.js';

const MARK = '<<full>>';
// Words a text may begin with that make the acknowledgement 'One moment.'
const ACK_WORDS = new Set(['what', 'when', 'where', 'who', 'why', 'how', 'which',
  'is', 'are', 'do', 'does', 'did', 'can', 'could', 'will', 'has', 'have']);

const ackFor = text => {
  const t = String(text ?? '').trim();
  const first = (t.match(/^[a-z]+/i) || [''])[0].toLowerCase();
  return t.endsWith('?') || ACK_WORDS.has(first) ? 'One moment.' : "Sure, I'm on it.";
};

export function createAnswers({quick, full, note = () => {}, newId = randomUUID}) {
  const tasks = new Map();   // runId -> the waiting task
  const pending = new Map(); // unknown runId -> newest live text (at most 20)

  const rememberLive = (runId, text) => {
    pending.set(runId, text);
    while (pending.size > 20) pending.delete(pending.keys().next().value);
  };

  // The live text of a task (from answer_live). Unknown runId: nothing, but the
  // newest text of at most 20 unknown tasks is kept until the runId is known.
  const live = ({runId, text} = {}) => {
    const task = tasks.get(runId);
    if (task && !task.done) {
      if (text === '') { task.onAgain(); task.onText(task.ack + ' '); return; }
      task.onText(task.ack + ' ' + text);
      return;
    }
    if (!task) rememberLive(runId, text); // a task nobody waits for gets nothing
  };

  // The finished reply. True when somebody still waits for this task; the second
  // call for the same task returns false. A reply must never get lost.
  const voiceReply = ({runId, say} = {}) => {
    const task = tasks.get(runId);
    if (!task || task.done) return false; // a reply must never get lost
    tasks.delete(runId);
    task.resolve(task.ack + ' ' + String(say ?? ''));
    return true;
  };

  // error, stopped or needs_review: the promise of this task is rejected.
  const ended = ({runId, status} = {}) => {
    if (status !== 'error' && status !== 'stopped' && status !== 'needs_review') return;
    const task = tasks.get(runId);
    if (!task) return;
    tasks.delete(runId);
    task.done = true;
    task.reject(new Error('the task ended: ' + status));
  };

  // Everything the full Lumos does for one request: acknowledge, start him, and
  // wait for live text, the finished reply or the end of the task.
  const goFull = (text, {signal, onText, onAgain}) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const ack = ackFor(text);
    let settle;
    const started = new Promise((resolve, reject) => { settle = {resolve, reject}; });
    started.catch(() => {}); // a rejection nobody waits for stays here
    onText(ack + ' ');
    const task = {ack, onText, onAgain, resolve: settle.resolve, reject: settle.reject, done: false};
    let id;
    try {
      id = newId();
    } catch (err) {
      settle.reject(err);
      return started;
    }
    full({id, text}).then(
      ({runId} = {}) => {
        if (task.done) return; // aborted or ended while the task was starting
        tasks.set(runId, task);
        const early = pending.get(runId); // live text that came before the runId is known
        if (early !== undefined) {
          pending.delete(runId);
          if (early === '') { onAgain(); onText(ack + ' '); } else onText(ack + ' ' + early);
        }
      },
      err => { if (!task.done) settle.reject(err); });
    const abort = () => {
      if (task.done) return;
      task.done = true; // nobody waits any more; the task itself is not stopped
      settle.reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, {once: true});
    return started;
  };

  // The quick model writes; while the text so far, without blanks before it, is a
  // beginning of <<full>> or begins with it, nothing goes to onText.
  const askQuick = (text, {signal, onText, onAgain}) => new Promise(resolve => {
    let passed = false;
    const lt = createLiveText({
      onText: part => {
        if (signal.aborted) return;
        const p = part.replace(/^\s+/, '');
        if (MARK.startsWith(p) || part.startsWith(MARK)) return; // the mark is never spoken
        passed = true;
        onText(part);
      },
    });
    const live2 = {push: piece => lt.push(piece), restart: () => { lt.restart(); passed = false; onAgain(); }};
    quick(text, {signal, live: live2}).then(
      answer => {
        if (signal.aborted) return; // the promise of answer is already rejected
        const t = String(answer ?? '');
        if (t.replace(/^\s+/, '').startsWith(MARK) || t.trim() === '') {
          if (passed) onAgain(); // what was passed on is taken back
          lt.finish();
          resolve({full: true});
          return;
        }
        const said = redact(t).trim();
        try { note(text, said); } catch { /* a note that fails is ignored */ }
        lt.finish();
        resolve({answer: said});
      },
      () => {
        if (signal.aborted) return;
        if (passed) onAgain();
        lt.finish();
        resolve({full: true});
      });
  });

  const answer = (text, {signal, onText = () => {}, onAgain = () => {}} = {}) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (needsFull(text)) return goFull(text, {signal, onText, onAgain});
    // The quick path: an aborted signal rejects the promise at once, and an
    // interrupted quick question never starts the full Lumos.
    let settle;
    const p = new Promise((resolve, reject) => { settle = {resolve, reject}; });
    p.catch(() => {});
    const abort = () => settle.reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve()
      .then(() => askQuick(text, {signal, onText, onAgain}))
      .then(out => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) { settle.reject(signal.reason); return; }
        settle.resolve(out.full ? goFull(text, {signal, onText, onAgain}) : out.answer);
      }, err => {
        signal.removeEventListener('abort', abort);
        settle.reject(err);
      });
    return p;
  };

  return {answer, live, voiceReply, ended};
}
