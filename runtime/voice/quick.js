// Step 16: the quick model. The first model that works answers; full_lumos hands over.
// Step 16b: after each piece the timer starts anew with stallMs; a model that stops
// in the middle is given up like a failed one (restart, abort, next model).
// Step 52: the movements on the memory card are words of the answer too.
import {movesNote, characterNote} from './words.js';
const TEMPLATE = `You are Lumos, the assistant of OWNER, in the shape of a small friendly robot on the desk. What you write is read aloud. It is NOW.
Answer in one or two short, natural sentences. No list, no markdown, no emoji, no link. Write numbers and units the way they are spoken.
Your tools here are full_lumos and research_hike.
When OWNER sends you off to research, explore, study, look into or learn something for yourself ("go research something that interests you", "go learn about volcanoes"), call research_hike, without writing anything: then you really set off, for as long as you need, and tell him when you are back. NEVER answer that with a fact you know already. When he only asks what you have found or learned, answer him from your life.
Call full_lumos, without writing anything, when the request needs: current facts (weather, news, prices, scores), OWNER's calendar, messages, files, money, devices or reminders, something from an older conversation, any action, or when you are not sure.
Never say that you did something. Never guess a fact.
Your body can show a feeling. Only when one clearly fits the answer, begin with it in square brackets: [happy], [excited], [proud], [confused], [sorry] or [surprised]. It is not read aloud. Most answers need none.`;
const HIKE = 'Set off on a real research hike of your own. Only when the owner sends you to research, explore or learn something for yourself, not when he wants an answer now.';
const HANDOVER = 'Hand this request over to the full Lumos, who has all tools, memory, calendar, messages and the internet.';

// He listens on after his answer; nobody has said his name.
const UNNAMED = `\n\nNobody said your name this time. After your last answer you listened on by yourself, and this is what you heard. It may be OWNER, who goes on talking with you, but just as well a television, a film, a call, or people who talk with each other. Is it clearly the next thing in your conversation, or clearly said to you? Then answer as always. If not (a scene, a story, names nobody told you, half a sentence out of nowhere, something that has nothing to do with what you two just said), write only <<quiet>> and nothing else: do not ask whether it was for you. When you doubt, stay quiet; who wants you says your name. If it is an order that has nothing to do with your conversation, stay quiet, too.`;

export function createQuick({order, turns, context, hike = null, firstMs = 8000, stallMs = 8000, later = setTimeout, cancel = clearTimeout}) {
  return function quick(text, {signal, live, unnamed = false} = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      let done = false;          // the promise is settled
      let timer = null;          // the firstMs timer of the running model
      let current = null;        // {ac, dead, pushed} of the running model
      const names = (order() ?? []).filter(n => typeof turns?.[n] === 'function');
      let i = 0;

      const clearTimer = () => { if (timer !== null) { cancel(timer); timer = null; } };
      // Step 16b: one timer, armed anew with every piece (firstMs, then stallMs).
      const arm = (ms, fire) => { clearTimer(); timer = later(() => { timer = null; fire(); }, ms); };
      const stopCurrent = reason => {
        const c = current; current = null;
        if (c) { c.dead = true; try { c.ac.abort(reason); } catch {} }
      };
      const finish = (fn, arg) => {
        if (done) return;
        done = true; clearTimer(); stopCurrent(new Error('quick: no longer needed'));
        signal?.removeEventListener('abort', onAbort);
        fn(arg);
      };
      const onAbort = () => finish(reject, signal.reason);
      signal?.addEventListener('abort', onAbort, {once: true});

      const handOver = () => finish(resolve, '<<full>>');

      const ctx = context(text);
      // Step 52: the movements of the card are asked anew for every question;
      // replace gets a function so a 'when' with $& or $' comes out unchanged.
      const instructions = TEMPLATE.replaceAll('OWNER', ctx.owner).replaceAll('NOW', ctx.now)
        .replace('It is not read aloud. Most answers need none.',
          () => 'It is not read aloud.' + movesNote(text) + ' Most answers need none.') + characterNote(ctx.owner) + (ctx.life ?? '') + (ctx.told ?? '') + (unnamed ? UNNAMED.replaceAll('OWNER', ctx.owner) : '');
      const messages = buildMessages(ctx, text);
      const runNext = () => {
        if (done) return;
        if (i >= names.length) { finish(resolve, '<<full>>'); return; }
        const name = names[i++];
        const ac = new AbortController();
        const state = {ac, dead: false, pushed: false};
        current = state;
        const onOuter = () => { try { ac.abort(signal.reason); } catch {} };
        signal?.addEventListener('abort', onOuter, {once: true});
        // The model speaks through this guard: nothing reaches live once the model is given up.
        const guard = {
          push: t => {
            if (done || state.dead) return;
            state.pushed = true;
            arm(stallMs, onTimeout); // step 16b: the clock starts anew with every piece
            live?.push?.(t);
          },
          restart: () => { if (!done && !state.dead) live?.restart?.(); }
        };
        const onTimeout = () => {
          if (done || state.dead) return;
          // Nothing within the time: give up; a model that pushed is restarted.
          const pushed = state.pushed;
          stopCurrent(new Error('quick: ' + name + ' stayed silent'));
          if (pushed) live?.restart?.();
          runNext();
        };
        arm(firstMs, onTimeout);
        let p;
        try {
          p = turns[name]({
            instructions, messages,
            tools: [{type: 'function', function: {name: 'full_lumos', description: HANDOVER, parameters: {type: 'object', properties: {}}}}, ...(hike ? [{type: 'function', function: {name: 'research_hike', description: HIKE, parameters: {type: 'object', additionalProperties: false, required: ['about', 'say'], properties: {about: {type: 'string', description: 'What it shall be about, in a few words. Empty when you may choose.'}, say: {type: 'string', description: 'What you say aloud as you set off: one short sentence of your own, no fact, and that you will tell him when you are back.'}}}}}] : [])],
            callTool: (toolName, args) => { if (toolName === 'full_lumos') handOver(); else if (toolName === 'research_hike') { const a = typeof args === 'string' ? (() => { try { return JSON.parse(args); } catch { return {}; } })() : args ?? {}, said = hike?.({words: text, about: String(a.about ?? '').trim(), say: String(a.say ?? '').trim()}); if (said) finish(resolve, said); else handOver(); } },
            signal: ac.signal,
            live: guard
          });
        } catch { p = Promise.reject(new Error('quick: ' + name + ' could not start')); }
        Promise.resolve(p).then(answer => {
          if (done || state.dead) return;
          clearTimer(); // step 16b: the model answered, no timer stays
          const t = typeof answer === 'string' ? answer.trim() : '';
          if (!t) { // empty text: next model, restart only if something was pushed
            const pushed = state.pushed;
            stopCurrent(new Error('quick: ' + name + ' said nothing'));
            if (pushed) live?.restart?.();
            runNext(); return;
          }
          finish(resolve, answer);
        }, () => {
          if (done || state.dead) return;
          clearTimer(); // step 16b: no timer stays for a failed model either
          const pushed = state.pushed;
          stopCurrent(new Error('quick: ' + name + ' failed'));
          if (pushed) live?.restart?.();
          runNext();
        });
      };
      runNext();
    });
  };
}

// The last 6 of recent as user/assistant messages (at most 400 characters), then the question.
function buildMessages(ctx, text) {
  const recent = Array.isArray(ctx.recent) ? ctx.recent.slice(-6) : [];
  const messages = recent.map(m => ({
    role: m?.who === 'lumos' ? 'assistant' : 'user',
    content: String(m?.text ?? '').slice(0, 400)
  }));
  messages.push({role: 'user', content: text});
  return messages;
}
