// Collects pieces of an unfinished answer and passes on the text so far, at most every 150 ms.
// A password or key is never passed on, not even half of it and not even for a moment:
// redact() runs over the whole text first, then the last (possibly growing) word is dropped.
import {redact} from '../redact.js';

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const BLANKS = /[\s]/;

// The part of an unfinished text that may be shown: everything before the last blank
// (space, tab or line break) of the redacted text, with every UUID replaced because
// the word that makes a UUID a secret may only come later.
export function safePart(text) {
  if (typeof text !== 'string' || !text) return '';
  const r = redact(text);
  if (typeof r !== 'string') return '';
  let cut = -1;
  for (let i = r.length - 1; i >= 0; i--) {
    if (BLANKS.test(r[i])) { cut = i; break; }
  }
  const part = cut < 0 ? '' : r.slice(0, cut);
  return part.replace(UUID, '[REDACTED]');
}

// push(piece): adds the piece. When everyMs have passed since the last call of onText,
// calls onText(safePart(all)) at once; otherwise sets ONE timer for the rest of the time.
// onText is called only when the text to show has changed. Non-text and '' are ignored.
// restart(): cancels the timer, forgets the text, calls onText('') if something was shown.
// finish(): cancels the timer, forgets everything, stays silent.
export function createLiveText({onText, everyMs = 150, now = () => Date.now(), later = setTimeout, cancel = clearTimeout}) {
  let buf = '';          // all pieces so far
  let timer = null;      // the one pending timer, or null
  let lastAt = null;     // time of the last call of onText
  let shown = null;      // the last text passed on, or null when nothing was shown

  // The one place that calls onText: an error thrown there never comes out,
  // whoever calls it (push, restart or the timer).
  const call = fn => { try { fn(); } catch { /* an error of onText stays here */ } };
  const emit = () => {
    lastAt = now(); // the throttle anchors on the last emit attempt, shown or not
    const part = safePart(buf);
    if (part === shown) return; // onText only when the text to show has changed
    if (part === '' && shown === null) return; // nothing was shown yet: nothing has changed
    shown = part;
    call(() => onText(part));
  };
  const fire = () => { timer = null; emit(); };
  const clear = () => { if (timer !== null) { cancel(timer); timer = null; } };
  const schedule = () => {
    // ONE timer for the rest of the time; a real timer must not keep the program alive.
    timer = later(fire, everyMs - (now() - lastAt));
    timer?.unref?.();
  };

  return {
    push(piece) {
      try {
        if (typeof piece !== 'string' || piece === '') return;
        buf += piece;
        if (timer === null) {
          if (lastAt === null || now() - lastAt >= everyMs) emit(); // the first piece needs no waiting
          if (timer === null && now() - lastAt < everyMs) schedule();
        }
        // While a timer is set, further pieces only add their text.
      } catch { /* an error of onText must not come out of push */ }
    },
    restart() {
      clear();
      buf = '';
      lastAt = null;
      if (shown !== null) {
        shown = null;
        call(() => onText(''));
      }
    },
    finish() {
      clear();
      buf = '';
      lastAt = null;
      shown = null;
    }
  };
}
