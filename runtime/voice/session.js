// Lumos Display, step 13: one conversation.
// createSession({connection, hear, speak, answer, codec, now, later, cancel})
// walks a question from the wake word to the spoken answer. States are idle,
// listening, thinking and talking; every change is sent once as
// {type:'llm', emotion: state}. It begins with idle, which is not sent.
import {afterWake, findWake, repair, quit, needsFull} from './words.js';
import {QUIET} from './answers.js';
import {createEndpoint} from './endpoint.js';
import {createPlayer} from './player.js';
import {createSentences} from './sentences.js';

const YES = 'Yes?';
const AHEAD = 14; // so many pieces of 60 ms lie on the screen in advance: 0.84 s. With 8 every hiccup of half a second was heard (2026-12-29)
const STILL = "I'm still working on it.";
const PHONE = "This takes longer. I'll send it to your phone.";
const FAILED = 'Something went wrong. Please try again.';
const TOOLONG = 'That was too long for me. Please say it in shorter pieces.'; // step 38
const STILL_MS = 12000; // a word after this long a wait
const LATER_MS = 45000; // then the question goes to the phone

// Step 20: now, later and cancel get quiet defaults (unrefed real timers),
// so a session can be made without a clock; the voice runtime passes its own.
export function createSession({connection, hear, speak, answer, codec,
  now = () => performance.now(),
  later = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  cancel = t => clearTimeout(t),
  onListen = () => {},
  onPause = () => {}, // somebody has stopped talking for a moment: a question may be complete
  onPace = () => {}, // how long the steps to his first word took, only numbers
  shows = () => true, // step 52: which words the screen can show
  soundOf = () => null, // the sound of a movement: 24,000 samples per second, or null
  wakeOver = null, // the same check without an end, for the time in which he talks himself
  wake = null}) { // step 16b: called when the state changes to listening; step 46: the second check of the word
  let state = 'idle';
  let withWord = false; // the listening waits for his name
  let endpoint = null; // the endpoint of the current listening
  let pieces = []; // every decoded packet kept since the listening began
  let turn = 0; // every question gets its own number; old work checks it
  let controller = null; // the abort controller of the running answer
  let player = null; // the player of the running answer
  let notice = null; // the player that says a waiting word
  let stillTimer = null;
  let laterTimer = null;
  let given = false; // the answer gave something to the player already
  let ackOnly = false; // step 13b: only marked (ack) text has come, it is no answer
  let over = false; // the question ended by itself (later or failure)
  let premade = null; // step 20 (C): the text being made during the pause
  let silenceTimer = null; // step 13c: 8 s without a single packet end the listening
  let stopped = false; // step 18c: after stop() nothing happens any more
  let tail = null; // step 39: the patient endpoint that waits for more words
  let tailDone = false; // step 39: the tail is over
  let tailOver = null; // step 39: resolves when the tail is over
  let tailResolve = null; // step 39: the resolve of tailOver
  let tailTimer = null; // step 39: 1000 ms without a packet end the tail
  let heardLoud = -1; // step 39: lastLoud when the sound was given to hear
  let moodWord = null; // step 44: the feeling kept until he talks
  let moodTaken = false; // step 44: a feeling has already come for this question
  let check = null; // step 46: the open second check of the word
  let sure = false; // step 46: the check said it is surely his name
  let pace = null; // {from, heard, word, sentence, sound} of the question that is being answered
  const passed = name => { if (pace && !(name in pace)) pace[name] = Math.round(now() - pace.from); };
  // Whoever says his name while he thinks or talks interrupts him (the owner, 2026-12-29). The screen sends its sound all the time, without
  // his own voice in it; here only his name is looked for, on this PC, and nothing of it is kept but the last 1.5 seconds.
  let over1 = null, lately = [], names = false, broke = false;
  function stopOver() { const k = over1; over1 = null; lately = []; if (k) { try { k.stop(); } catch {} } }
  function hearOver(samples) {
    if (!wakeOver || names) return; // he says his own name right now
    lately.push(samples); while (lately.length > 25) lately.shift();
    if (!over1) {
      let k = null; try { k = wakeOver(); } catch { k = null; } if (!k?.result) return; over1 = k;
      k.result.then(v => { if (over1 !== k) return; over1 = null; if (v === true && !stopped && (state === 'talking' || state === 'thinking')) calledOver(); }, () => { if (over1 === k) over1 = null; });
    }
    try { over1.feed(samples); } catch { /* ignored */ }
  }
  function calledOver() {
    const kept = lately; interrupt('interrupted'); deaf = 0; startListening(false); withWord = true; sure = true; broke = true;
    let result = null; for (const p of kept) { pieces.push(p); result = endpoint.feed(p); }
    if (result === 'end') evaluateNow();
  }
  let deaf = 0; // so many times in a row something was loud without a word in it
  let pendEnd = null; // step 46: the endpoint taken out while the result is open
  let pendNoTail = false; // step 46: the waiting evaluate gets no tail (listen stop)
  let hidden = false; // step 46: listening inside, but the screen never saw it

  // A movement with a sound of its own: the sound is mixed into his voice, and the movement waits until exactly that is heard.
  function showMood(word) {
    let samples = null; try { samples = soundOf(word); } catch { /* without a sound */ }
    const wait = samples && player ? player.effect(samples) : 0, mine = turn, go = () => connection.send({type: 'llm', emotion: word});
    if (wait > 0) later(() => { if (mine === turn && !stopped && state === 'talking') go(); }, wait); else go();
  }
  function setState(next, force) {
    // Step 46: force sends the state once more although it did not change.
    if (stopped || (state === next && !force)) return; // step 18c: a stopped session sends nothing
    state = next;
    if (next !== 'talking' && next !== 'thinking') stopOver();
    connection.send({type: 'llm', emotion: next});
    // Step 44: the kept feeling goes right after the talking state was sent.
    if (next === 'talking' && moodWord) { const w = moodWord; moodWord = null; showMood(w); }
    if (next === 'listening') { try { onListen(); } catch {} } // step 16b: an error is ignored
    if (next === 'talking' && pace?.sentence) { passed('sound'); const {from, ...p} = pace; pace = null; try { onPace(p); } catch {} }
  }

  // The players send through this, so the session sees their start message.
  const proxy = {
    screen: connection.screen,
    sound: p => connection.sound(p),
    send(m) {
      if (m && m.type === 'tts' && m.state === 'start') setState('talking');
      connection.send(m);
    },
  };

  function clearTimers() {
    if (stillTimer) { cancel(stillTimer); stillTimer = null; }
    if (laterTimer) { cancel(laterTimer); laterTimer = null; }
  }

  // Step 13c: when the connection is bad no packet comes and the listening
  // would last for ever. One timer, set anew with every packet, cancelled
  // when the listening ends in any way; then idle like after 'nothing'.
  function armSilence() {
    if (silenceTimer) cancel(silenceTimer);
    silenceTimer = later(() => {
      silenceTimer = null;
      if (state !== 'listening') return;
      stopCheck(); // step 46 rule 7: the 8 s of silence end the check
      endpoint = null;
      setState('idle');
    }, 8000);
  }

  // Step 46 rule 7: the check is stopped and its result ignored.
  function stopCheck() {
    if (check) { const k = check; check = null; try { k.stop(); } catch {} }
    sure = false;
    pendEnd = null;
    pendNoTail = false;
  }

  function clearSilence() {
    if (silenceTimer) { cancel(silenceTimer); silenceTimer = null; }
  }

  // Step 39: the patient tail of an order. It hears every piece so far and
  // every packet that comes while he thinks; it is over when it says end or
  // when no packet has come for 1000 ms (one timer, set anew with every packet).
  function makeTail() {
    tail = createEndpoint({quietMs: 1600, mostMs: 60000});
    tailDone = false;
    tailOver = new Promise(r => { tailResolve = r; });
    for (const p of pieces) { // the pieces are kept (heardBuffer(false))
      if (tail.feed(p) === 'end') { endTail(); break; }
    }
    if (!tailDone) armTail();
  }

  function armTail() {
    if (tailTimer) cancel(tailTimer);
    tailTimer = later(() => {
      tailTimer = null;
      endTail();
    }, 1000);
  }

  function endTail() {
    if (tailTimer) { cancel(tailTimer); tailTimer = null; }
    if (tail && !tailDone) { tailDone = true; tailResolve(); }
  }

  // Interrupt: abort the running answer, stop the player, and everything that
  // still comes from before is ignored (turn counts it out).
  function interrupt(code) {
    turn += 1;
    clearTimers();
    clearSilence(); // step 13c: an interruption ends the listening
    stopCheck(); // step 46 rule 7: a new detect, a tap, abort, close and stop()
    endTail(); // step 7: the waiting tail is ended; the turn lets it go on
    if (controller) {
      const err = new Error(code);
      err.code = code;
      controller.abort(err);
      controller = null;
    }
    if (player) { player.stop(); player = null; }
    if (notice) { notice.stop(); notice = null; }
    endpoint = null;
    premade = null; // step 20 (C): an interruption forgets the made text
    moodWord = null; // step 44: an interruption forgets the waiting feeling
  }

  // He listens on by himself after an answer and nobody has said his name: then it may be the television (the owner's evening of 2026-12-29: a
  // comedy talked into the pause after every answer, and he had to answer it, eight times). Then he may stay silent.
  let byHimself = false;
  function startListening(checkWord, onItsOwn = false) {
    byHimself = onItsOwn;
    broke = false;
    withWord = checkWord;
    endpoint = createEndpoint({mostMs: 60000}); // step 38: up to 60 s of listening

    pieces = [];
    premade = null; // step 20 (C): a new listening forgets it
    endTail(); // step 39: a new listening has no tail
    tail = null;
    heardLoud = -1; // step 39
    sure = false; pendEnd = null; pendNoTail = false; // step 46
    const wasHidden = hidden; // step 46: the screen never saw the old listening
    hidden = false;
    // Step 46 rule 1: only a detect opens one check, before the state becomes
    // listening. A tap and the follow-up open none. Without wake, with null
    // or on a throw everything is as today.
    if (checkWord && wake) {
      let k = null;
      try { k = wake(); } catch { k = null; }
      if (k && k.result && typeof k.feed === 'function' && typeof k.end === 'function' && typeof k.stop === 'function') {
        check = k;
        state = 'listening'; // inside listening, but the screen stays still
        hidden = true; // step 46: the listening is not sent yet
        armSilence(); // step 46 rule 7: the 8 s of silence end the check too
        const mine = turn;
        const done = result => {
          if (mine !== turn || stopped || check !== k) return; // rule 7: ignored
          check = null;
          if (result === false) {
            // Rule 4: end the listening; the screen needs the word idle.
            clearSilence();
            endpoint = null;
            pieces = [];
            pendEnd = null;
            pendNoTail = false;
            hidden = false;
            setState('idle');
            return;
          }
          sure = result === true; // rule 3: true or null both go on
          hidden = false;
          setState('listening', true); // sent once, onListen called
          if (pendEnd) { // rule 5: the endpoint comes back before evaluating
            const ep = pendEnd;
            const noTail = pendNoTail;
            pendEnd = null;
            pendNoTail = false;
            endpoint = ep;
            if (noTail) evaluateNow(true);
            else evaluateNow();
          }
        };
        k.result.then(done, () => done(null)); // a broken check is like null
        return;
      }
    }
    setState('listening', wasHidden); // step 46: a hidden listening is sent now
    armSilence(); // step 13c: the clock of the silent connection starts now
  }

  // Step 46 rule 5: the endpoint said end while the result is open. The check
  // is told, the endpoint is taken out so no packet ends it a second time,
  // and the evaluate waits for the result.
  function endPending() {
    if (check) { try { check.end(); } catch {} }
    pendEnd = endpoint;
    endpoint = null;
  }

  // Step 46 rule 6: when the check is sure, a text without his name still
  // counts as woken with the whole text as the request. A text of a single
  // word is then only his name (rest is '', so he says Yes?).
  function wakeSure(text) {
    const w = findWake(text);
    if (w.woken) return w;
    const words = text.trim().split(/\s+/).filter(Boolean);
    // Two words that sound like his name are his name too, not a request (2026-12-29: "Lumos?" was written down as "Le Mont", and he
    // asked what was meant by it; another time as "Blue Mouse").
    const only = words.length === 2 && /^(?:the|de|da|b?l[a-z]{1,3})\s?m[aou][a-z]{0,4}[^a-z]*$/i.test(words.join(' '));
    return {woken: true, rest: words.length > 1 && !only ? text : ''};
  }

  // A sound packet: kept and fed while listening, thrown away in other states.
  function onSound(packet) {
    if (stopped) return; // step 18c: a stopped session hears nothing
    if (state === 'talking' || (state === 'thinking' && (!tail || tailDone))) { if (wakeOver) hearOver(codec.decode(packet)); return; }
    // Step 39: while he thinks, the tail of an order hears the sound on; the
    // state stays thinking and nothing is sent.
    if (state === 'thinking' && tail && !tailDone) {
      const samples = codec.decode(packet);
      pieces.push(samples);
      const result = tail.feed(samples);
      armTail();
      if (result === 'end') endTail();
      return;
    }
    if (state !== 'listening' || (!endpoint && !check)) return;
    armSilence(); // step 13c: every packet sets the time anew
    const samples = codec.decode(packet);
    pieces.push(samples);
    if (check) {
      // Step 46 rule 2: every decoded piece also goes to the check, and no
      // sound goes to hear, so a pause of the endpoint makes no text yet.
      try { check.feed(samples); } catch {}
      const result = endpoint ? endpoint.feed(samples) : null;
      if (result === 'nothing') { stopCheck(); clearSilence(); endpoint = null; setState('idle'); }
      else if (result === 'end') endPending(); // rule 5: evaluate after the result
      return;
    }
    // Step 20 (C): a loud piece after the pause means he goes on speaking;
    // the text made so far is forgotten.
    if (premade) {
      for (let i = 0; i < samples.length; i++) {
        if (samples[i] > 900 || samples[i] < -900) { premade = null; break; }
      }
    }
    const result = endpoint.feed(samples);
    if (result === 'nothing') { clearSilence(); endpoint = null; setState('idle'); }
    else if (result === 'end') evaluateNow();
    else if (result === 'pause') {
      // Step 13c: EVERY pause makes the text anew with all pieces so far and
      // replaces premade, so a quiet continuation is not lost; the endpoint
      // tells a new pause only when somebody has spoken in between. The error
      // waits for evaluate; a rejected premade nobody takes must not end Node.
      heardLoud = endpoint.lastLoud(); // step 39: the loud time of the pause
      try { onPause(); } catch {}
      try {
        premade = hear(heardBuffer(false));
        premade.catch(() => {});
      } catch {
        premade = Promise.reject(new Error('hear failed'));
        premade.catch(() => {});
      }
    }
  }

  // All kept pieces as one 16-bit Buffer for hear(). `clear` says whether the
  // pieces are given up; the pause keeps them for later speech.
  function heardBuffer(clear = true) {
    let n = 0;
    for (const p of pieces) n += p.length;
    const all = new Int16Array(n);
    let at = 0;
    for (const p of pieces) { all.set(p, at); at += p.length; }
    if (clear) pieces = [];
    return Buffer.from(all.buffer, all.byteOffset, all.byteLength);
  }

  // A waiting word goes out on its own player, so the answer player is not
  // touched. `after` says what follows the word: thinking while the question
  // runs on, or idle when the question is over.
  function sayNotice(text, mine, after) {
    if (notice) notice.stop();
    const p = createPlayer({ahead: AHEAD, connection: proxy, speak, encode: codec.encode, now, later, cancel});
    notice = p;
    p.say(text);
    p.finish();
    p.done.then(() => {
      if (notice === p) notice = null;
      if (mine === turn && after) after();
    });
  }

  // The question is asked: the answer text grows through createSentences into
  // the player, and the waiting words keep their time.
  function ask(text, mine, unnamed = false) {
    connection.send({type: 'stt', text});
    given = false;
    ackOnly = false; // step 13b: the first words may be marked as no answer
    names = false;
    over = false;
    moodWord = null; moodTaken = false; // step 44: a new question has no feeling yet
    controller = new AbortController();
    // Step 13b: the answer player reports its quiet, so he looks thoughtful
    // while nothing is heard, but only for this question and these two states.
    player = createPlayer({ahead: AHEAD, connection: proxy, speak, encode: codec.encode, now, later, cancel,
      onQuiet: quiet => {
        if (mine !== turn) return;
        if (state !== 'talking' && state !== 'thinking') return;
        setState(quiet ? 'thinking' : 'talking');
      }});
    // Step 42: the player of this answer stays in its own constant, because
    // `player` is set to null later. `played` is true only when the whole
    // answer was spoken: done 'played' and no sentence left out.
    const answerPlayer = player;
    const played = answerPlayer.done.then(kind => kind === 'played' && !answerPlayer.missed());
    const sentences = createSentences({
      // Step 13b: marked text (the first words of a long task) is spoken but
      // does not count as given; the hints keep their time.
      onSentence: t => { if (/\blum[oi]s/i.test(t)) names = true; if (!ackOnly) { given = true; passed('sentence'); } player.say(t); },
    });
    // The done of the answer player: 'played' leads on, 'silent' is idle,
    // 'stopped' means an interruption and does nothing.
    player.done.then(kind => {
      if (mine !== turn) return;
      if (kind === 'played') afterPlayed(mine);
      else if (kind === 'silent') { clearTimers(); player = null; setState('idle'); }
    });
    // Step 13b: the waiting word goes through the answer player, so the
    // answer simply follows it; sayNotice stays for the words after stop().
    stillTimer = later(() => {
      stillTimer = null;
      if (mine === turn && !given && player) player.say(STILL);
    }, STILL_MS);
    laterTimer = later(() => {
      laterTimer = null;
      if (mine !== turn || given) return;
      over = true;
      const err = new Error('later');
      err.code = 'later';
      controller.abort(err);
      controller = null;
      if (player) { player.stop(); player = null; }
      moodWord = null; // step 44: the phone message forgets the waiting feeling
      sayNotice(PHONE, mine, () => setState('idle'));
    }, LATER_MS);
    let promise;
    try {
      promise = Promise.resolve(answer(text, {
        signal: controller.signal, unnamed,
        played, // step 42: the voice reports whether it was played to the end
        onText: (t, mark) => {
          if (mine !== turn) return;
          ackOnly = !!(mark && mark.ack); // step 13b: marked words are no answer
          if (!ackOnly) passed('word');
          sentences.update(t);
        },
        onAgain: () => { if (mine === turn) sentences.restart(); },
        // Step 44: keep the first feeling of this question; it goes out while
        // he talks. An old question or an ended one is ignored.
        onMood: word => {
          if (mine !== turn || over || moodTaken) return;
          // Step 52: a word the screen can not show is ignored; it does not
          // take the place of the next one.
          if (!shows(word)) return;
          moodTaken = true;
          moodWord = word;
          if (state === 'talking') { const w = moodWord; moodWord = null; showMood(w); }
        },
      }));
    } catch {
      promise = Promise.reject(new Error('answer failed'));
    }
    promise.then(
      full => {
        if (mine !== turn || over) return;
        if (full === QUIET) { over = true; clearTimers(); moodWord = null; const p = player; player = null; p?.stop(); setState('idle'); return; } // it was not meant for him
        ackOnly = false; // step 13b: the finished text counts
        sentences.end(String(full ?? ''));
        clearTimers();
        player.finish();
      },
      () => {
        if (mine !== turn || over) return; // an interrupted answer says nothing
        clearTimers();
        moodWord = null; // step 44: a failure forgets the waiting feeling
        if (player) { player.stop(); player = null; }
        sayNotice(FAILED, mine, () => setState('idle'));
      },
    );
  }

  // The answer was played: with followUp listen again without the word.
  function afterPlayed(mine) {
    if (mine !== turn) return;
    clearTimers();
    player = null;
    if (connection.screen?.settings?.followUp) startListening(false, true);
    else setState('idle');
  }

  // Step 13c: evaluate runs without await; an error nobody expects (a send
  // that throws, a strange text) must not end Nimbus. The current question
  // says the failed word and goes to idle, exactly like when hear fails.
  function evaluateNow(noTail) {
    const mine = turn;
    evaluate(noTail).catch(() => {
      if (mine !== turn) return; // interrupted while hearing
      try { sayNotice(FAILED, mine, () => setState('idle')); } catch { /* stay as it is */ }
    });
  }

  // Was his name in the last 2.6 seconds that were heard? true, false, or null when nobody can say.
  async function saidName() {
    if (!wake) return null;
    let k = null;
    try { k = wake(); } catch { k = null; }
    if (!k?.result) return null;
    const last = pieces.slice(-43), all = new Int16Array(last.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of last) { all.set(p, at); at += p.length; }
    try { k.feed(all); k.end(); return await k.result; } catch { return null; }
  }

  // He has finished talking: the kept pieces are heard and understood.
  // `noTail` (the listen stop) gets no patient tail.
  async function evaluate(noTail) {
    const mine = turn;
    const cutOff = endpoint ? endpoint.cut() : false; // step 38: was he cut off?
    // Step 39: when no text was made in the pause, the loud time at this
    // moment is the one the sound was given to hear at.
    if (!premade && endpoint) heardLoud = endpoint.lastLoud();
    endpoint = null;
    clearSilence(); // step 13c: the listening has ended
    // Step 38: a listening cut off by mostMs is no request. Without his name
    // it is the television: idle at once, without a word.
    if (cutOff && !withWord) { setState('idle'); return; }
    // Step 39: an end that was not cut off gets a patient tail.
    if (!cutOff && !noTail) makeTail();
    // Step 20 (C): the text made during the pause is used instead of a new
    // call of hear(); an error of it counts like an error of hear().
    const pending = premade;
    premade = null;
    const buffer = pending ? null : heardBuffer(false); // step 39: kept for a second hearing
    setState('thinking');
    pace = {from: now()};
    try { onPause(); } catch {}
    let text;
    try {
      text = repair(await (pending ?? hear(buffer)));
    } catch {
      if (mine !== turn) return; // interrupted while hearing
      endTail(); // step 39: no timer is left
      sayNotice(FAILED, mine, () => setState('idle'));
      return;
    }
    if (mine !== turn) return;
    passed('heard');
    // Step 11b: with the word check the name may also begin at the 2nd to
    // 8th word (the screen sends the 1.5 s before it); without, as before.
    // Step 46 rule 6: with a sure check the text decides as well, but a text
    // without his name counts as woken all the same.
    // After an interruption his own last words can stand in front; without his name in the text it was only his name.
    const woken = broke ? {woken: true, rest: findWake(text).woken ? findWake(text).rest : ''} : !withWord ? afterWake(text) : (sure ? wakeSure(text) : findWake(text));
    const unnamed = byHimself && !woken.woken;
    let rest = woken.rest; // a name at the beginning is left out in both ways
    if (withWord && !woken.woken) { endTail(); setState('idle'); return; } // a false alarm
    // Step 38: cut off with his name: the sound was heard, but the request is
    // never asked, not even a part of it; too long, in shorter pieces.
    if (cutOff && withWord) { sayNotice(TOOLONG, mine, () => setState('idle')); return; }
    // His name never switches him off (the owner, 2026-12-29): said while he listens on after an answer, it is a call like the first one.
    // A single short word often gives no text at all, or a strange one, so the recognition made for his name is asked as well.
    const named = !withWord && !woken.woken && text.trim().split(/\s+/).filter(Boolean).length <= 2 ? await saidName() : null;
    if (mine !== turn) return;
    const called = !withWord && ((woken.woken && !rest) || named === true || named === null && /^(?:b?l[a-z]{1,3}\s?m[aou][a-z]{0,4}|the mo(?:nt|t|s)?)[^a-z]*$/i.test(text.trim()));
    // Something was loud, but there are no words in it: he goes on listening, twice at most, so that a noise does not hold him for ever.
    if (!withWord && !called && !rest && deaf < 2) { deaf++; endTail(); startListening(false, byHimself); return; }
    if (called || withWord && !rest) { // only his name: Yes?, then listen without the word
      deaf = 0;
      endTail(); // step 39: the tail does not wait for a new listening
      controller = new AbortController();
      player = createPlayer({ahead: AHEAD, connection: proxy, speak, encode: codec.encode, now, later, cancel});
      player.say(YES);
      player.finish();
      player.done.then(kind => {
        if (mine !== turn) return;
        player = null;
        if (kind === 'played') startListening(false);
        else setState('idle');
      });
      return;
    }
    if (!rest) { deaf = 0; endTail(); setState('idle'); return; }
    deaf = 0;
    if (quit(rest) !== null) { endTail(); setState('idle'); return; } // stop or thanks
    // Step 39: an order (or more words after the hearing) waits for the tail;
    // a question goes on at once, as today.
    const t = tail;
    if (t && (needsFull(rest) || t.lastLoud() > heardLoud + 120)) {
      if (!tailDone) await tailOver;
      if (mine !== turn) return; // step 7: interrupted while waiting
      if (t.cut()) { sayNotice(TOOLONG, mine, () => setState('idle')); return; }
      if (t.lastLoud() > heardLoud + 120) {
        // He has spoken on: all pieces are heard again and the new text is
        // used; an error of hear counts like today.
        let again;
        try {
          again = repair(await hear(heardBuffer(false)));
        } catch {
          if (mine !== turn) return;
          sayNotice(FAILED, mine, () => setState('idle'));
          return;
        }
        if (mine !== turn) return;
        const w2 = !withWord ? afterWake(again) : (sure ? wakeSure(again) : findWake(again)); // step 46 rule 6
        rest = w2.rest;
        if ((withWord && !w2.woken) || !rest || quit(rest) !== null) { setState('idle'); return; }
        ask(rest, mine, unnamed);
        return;
      }
    }
    ask(rest, mine, unnamed);
  }

  connection.on('message', m => {
    if (stopped) return; // step 18c: after stop() every message is ignored
    if (!m || m.type !== 'listen' && m.type !== 'abort') return;
    if (m.type === 'abort') {
      interrupt('interrupted');
      setState('idle');
      return;
    }
    if (m.state === 'detect') {
      interrupt('interrupted'); // step 46 rule 7: a new detect ends the old check
      deaf = 0;
      startListening(true);
    } else if (m.state === 'start') {
      if (state === 'listening' && !check) return; // already listening (step 46: a tap during the check goes on)
      interrupt('interrupted'); // step 46 rule 7: a tap ends the check
      startListening(false);
    } else if (m.state === 'stop') {
      if (state !== 'listening') return;
      if (check) {
        // Step 46 rule 5: the stop waits for the check; the evaluate comes after it.
        if (endpoint) endPending();
        pendNoTail = true;
        return;
      }
      if (endpoint) evaluateNow(true); // step 39: no tail
    }
  });
  connection.on('sound', onSound);
  connection.on('close', () => {
    if (stopped) return; // step 18c: stop() already ended everything
    interrupt('gone');
    setState('idle');
  });

  // A movement with its sound, without anybody asking (the alarm clock may ring by itself, the owner 2026-12-28). Like an answer
  // without a word: whoever calls him meanwhile interrupts it, and afterwards he rests and does not listen. False: not now, or without a sound.
  function ring(word) {
    if (stopped || state !== 'idle' || player || notice) return false;
    let samples = null; try { samples = soundOf(word); } catch { /* without a sound */ }
    if (!samples?.length) return false;
    const mine = turn, p = createPlayer({ahead: AHEAD, connection: proxy, speak, encode: codec.encode, now, later, cancel});
    player = p; moodWord = word; p.effect(samples); p.finish(); // the first packet makes him talk, and showMood begins both together
    p.done.then(() => { if (player === p) player = null; if (mine === turn && !stopped) setState('idle'); });
    return true;
  }

  // He says these sentences without a conversation: no model is asked and nothing is remembered. For testing sound and picture of a screen
  // without anybody calling him (2026-12-29: the tests with a spoken question disturbed the owner and stood in his memory like real ones).
  function say(sentences) {
    if (stopped || state !== 'idle' || player || notice || !sentences.length) return false;
    const mine = turn, p = createPlayer({ahead: AHEAD, connection: proxy, speak, encode: codec.encode, now, later, cancel});
    player = p; for (const s of sentences) p.say(s); p.finish();
    p.done.then(() => { if (player === p) player = null; if (mine === turn && !stopped) setState('idle'); });
    return true;
  }

  return {
    state: () => state,
    ring,
    say,
    // Step 18c: stop() is final. After it the state stays idle, nothing is sent
    // and no timer is set, whatever the connection still sends.
    stop() {
      if (stopped) return;
      stopped = true;
      interrupt('interrupted');
      if (state !== 'idle') state = 'idle'; // no send: the device is already gone
    },
  };
}