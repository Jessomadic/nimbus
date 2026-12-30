// Lumos Display, steps 15 and 15b: quick answer or the full Lumos.
// The full Lumos needs 6 s or more for his first word, so simple questions go to a
// quick model with a short context; money, numbers and orders go to the full Lumos
// at once with an acknowledgement spoken first.
import {randomUUID} from 'node:crypto';
import {createLiveText} from '../live-text.js';
import {redact} from '../../redact.js';
import {needsFull, splitMood} from './words.js';

const MARK = '<<full>>';
// What he writes when nobody spoke to him; QUIET is what the answer gives then: nothing is said, noted or remembered.
const SILENT = '<<quiet>>';
export const QUIET = Symbol('nobody spoke to him');
// Words a text may begin with that make the acknowledgement 'One moment.'
const ACK_WORDS = new Set(['what', 'when', 'where', 'who', 'why', 'how', 'which',
  'is', 'are', 'do', 'does', 'did', 'can', 'could', 'will', 'has', 'have']);

const ackFor = text => {
  const t = String(text ?? '').trim();
  const first = (t.match(/^[a-z]+/i) || [''])[0].toLowerCase();
  return t.endsWith('?') || ACK_WORDS.has(first) ? 'One moment.' : "Sure, I'm on it.";
};

export function createAnswers({quick, full, note = () => {}, overheard = () => {}, newId = randomUUID, delivered = () => {}}) {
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
      if (text === '') { task.onAgain(); task.onText(task.ack + ' ', {ack: true}); return; }
      // Step 44: the feeling word is taken out; onMood only when one fits and
      // onText only when text is left.
      const {mood, text: plain} = splitMood(text);
      if (mood) task.onMood(mood);
      if (plain !== '') task.onText(task.ack + ' ' + plain);
      return;
    }
    if (!task) rememberLive(runId, text); // a task nobody waits for gets nothing
  };

  // The finished reply. True when somebody still waits for this task; the second
  // call for the same task returns false. A reply must never get lost.
  const voiceReply = ({runId, say, mood} = {}) => {
    const task = tasks.get(runId);
    if (!task || task.done) return false; // a reply must never get lost
    tasks.delete(runId);
    task.done = true;
    task.cleanup(); // the listener on the signal goes with the ended task
    if (mood) task.onMood(mood); // step 44: the feeling of the finished reply
    task.resolve(task.ack + ' ' + String(say ?? ''));
    // Step 42: report whether the reply was played to the end, exactly once.
    // An error of delivered stays inside; no unhandled rejection.
    const report = heard => { try { delivered({runId, heard}); } catch { /* the report stays inside */ } };
    if (task.played === undefined) report(false); // no played at all is heard: false
    else Promise.resolve(task.played).then(heard => report(heard === true), () => report(false));
    return true;
  };

  // error, stopped or needs_review: the promise of this task is rejected.
  const ended = ({runId, status} = {}) => {
    if (status !== 'error' && status !== 'stopped' && status !== 'needs_review') return;
    const task = tasks.get(runId);
    if (!task) return;
    tasks.delete(runId);
    task.done = true;
    task.cleanup(); // the listener on the signal goes with the ended task
    task.reject(new Error('the task ended: ' + status));
  };

  // Everything the full Lumos does for one request: acknowledge, start him, and
  // wait for live text, the finished reply or the end of the task.
  const goFull = (text, {signal, onText, onAgain, played, onMood}) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const ack = ackFor(text);
    let settle;
    const started = new Promise((resolve, reject) => { settle = {resolve, reject}; });
    started.catch(() => {}); // a rejection nobody waits for stays here
    const task = {ack, onText, onAgain, played, onMood, resolve: settle.resolve, reject: settle.reject, done: false, runId: undefined};
    // The one way a task ends in an error: out of tasks, no listener left, the promise rejects.
    const fail = err => {
      if (task.done) return;
      task.done = true;
      if (task.runId !== undefined) tasks.delete(task.runId);
      signal.removeEventListener('abort', abort);
      settle.reject(err);
    };
    const abort = () => fail(signal.reason);
    task.cleanup = () => signal.removeEventListener('abort', abort);
    let id;
    try {
      id = newId();
    } catch (err) {
      fail(err);
      return started;
    }
    try {
      onText(ack + ' ', {ack: true}); // the first words are marked; answer never throws
    } catch (err) {
      fail(err);
      return started;
    }
    // full may throw at once or give nothing useful: every way ends in the promise of answer.
    Promise.resolve()
      .then(() => full({id, text}))
      .then(res => {
        const runId = res?.runId;
        if (!Number.isSafeInteger(runId) || runId <= 0) throw new Error('Lumos did not take the request');
        if (task.done) return; // aborted or ended while the task was starting
        task.runId = runId;
        tasks.set(runId, task);
        const early = pending.get(runId); // live text that came before the runId is known
        if (early !== undefined) {
          pending.delete(runId);
          if (early === '') { onAgain(); onText(ack + ' ', {ack: true}); }
          else {
            // Step 44: the feeling word is taken out of the early text too.
            const {mood, text: plain} = splitMood(early);
            if (mood) onMood(mood);
            if (plain !== '') onText(ack + ' ' + plain);
          }
        }
      })
      .catch(err => fail(err));
    if (signal.aborted) fail(signal.reason);
    else signal.addEventListener('abort', abort, {once: true});
    return started;
  };

  // The quick model writes; while the text so far, without blanks before it, is a
  // beginning of <<full>> or begins with it, nothing goes to onText.
  const askQuick = (text, {signal, unnamed = false, onText, onAgain, onMood}) => new Promise(resolve => {
    let passed = false;
    const lt = createLiveText({
      onText: part => {
        if (signal.aborted) return;
        // Step 44: splitMood before the <<full>> check; the word never goes on.
        const {mood, text: plain} = splitMood(part);
        const p = plain.replace(/^\s+/, '');
        if (MARK.startsWith(p) || p.startsWith(MARK) || SILENT.startsWith(p) || p.startsWith(SILENT)) return; // the mark is never spoken, blanks before it too
        if (mood) onMood(mood); // the text is passed on, so the feeling goes with it
        passed = true;
        onText(plain);
      },
    });
    const live2 = {push: piece => lt.push(piece), restart: () => { lt.restart(); passed = false; onAgain(); }};
    quick(text, {signal, live: live2, ...(unnamed ? {unnamed} : {})}).then(
      answer => {
        if (signal.aborted) return; // the promise of answer is already rejected
        // Step 44: splitMood before the <<full>> check, before redact and note.
        const {mood, text: plain} = splitMood(String(answer ?? ''));
        if (plain.replace(/^\s+/, '').startsWith(SILENT)) { if (passed) onAgain(); lt.finish(); if (unnamed) try { overheard(text); } catch { /* then he forgets it */ } resolve({answer: unnamed ? QUIET : "Sorry, I didn't get that."}); return; }
        if (plain.replace(/^\s+/, '').startsWith(MARK) || plain.trim() === '') {
          if (passed) onAgain(); // what was passed on is taken back
          lt.finish();
          resolve({full: true});
          return;
        }
        if (mood) onMood(mood); // the finished answer is passed on, so the feeling goes with it
        const said = redact(plain).trim();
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

  const answer = (text, {signal, played, unnamed = false, onText = () => {}, onAgain = () => {}, onMood = () => {}} = {}) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    // Without his name even an order is read first: a sentence of the television must never start a task.
    if (needsFull(text) && !unnamed) return goFull(text, {signal, onText, onAgain, played, onMood});
    // The quick path: an aborted signal rejects the promise at once, and an
    // interrupted quick question never starts the full Lumos.
    let settle;
    const p = new Promise((resolve, reject) => { settle = {resolve, reject}; });
    p.catch(() => {});
    const abort = () => settle.reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve()
      .then(() => askQuick(text, {signal, unnamed, onText, onAgain, onMood}))
      .then(out => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) { settle.reject(signal.reason); return; }
        settle.resolve(out.full ? goFull(text, {signal, onText, onAgain, played, onMood}) : out.answer);
      }, err => {
        signal.removeEventListener('abort', abort);
        settle.reject(err);
      });
    return p;
  };

  return {answer, live, voiceReply, ended};
}
