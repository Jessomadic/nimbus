// Shows an answer while it is being written: one element per running answer,
// always the last in the message list, only for the chat that is open.
// update(data): keeps the newest text of a run, or forgets the run when text is ''.
// finished(message): forgets the run when its finished message is there.
// show(): draws the kept runs of the open chat, last and only once per text.
// clear(): forgets everything (Nimbus was started again).
export function createLiveAnswers({thread, container, render}) {
  const runs = new Map(); // runId -> {thread, botId, text, el, drawn}; Map keeps arrival order

  function show() {
    const box = container();
    if (!box) return; // no chat open: nothing happens
    const open = thread();
    const keep = new Set();
    for (const [id, r] of runs) if (r.thread === open) keep.add(String(id));
    for (const node of [...box.querySelectorAll('[data-live-answer]')]) {
      if (!keep.has(node.getAttribute('data-live-answer'))) node.remove();
    }
    for (const [id, r] of runs) {
      if (r.thread !== open) continue;
      let node = r.el;
      if (!node || !box.contains(node)) {
        node = document.createElement('div');
        node.className = 'msg bot live-answer';
        node.setAttribute('data-live-answer', String(id));
        node.setAttribute('aria-busy', 'true');
        r.el = node;
        node.innerHTML = render({botId: r.botId, text: r.text});
        r.drawn = r.text;
      } else if (r.text !== r.drawn) {
        node.innerHTML = render({botId: r.botId, text: r.text}); // only when the text changed
        r.drawn = r.text;
      }
      box.appendChild(node); // stays last, in arrival order
    }
  }

  return {
    update(data) {
      if (!data) return;
      const r = runs.get(data.runId);
      if (data.text === '') runs.delete(data.runId);
      else if (r) { r.thread = data.thread; r.botId = data.botId; r.text = data.text; }
      else runs.set(data.runId, {thread: data.thread, botId: data.botId, text: data.text, el: null, drawn: null});
      show();
    },
    finished(message) {
      if (message && message.author !== 'user' && ['text', 'quiet', 'error'].includes(message.kind)) runs.delete(message.run_id);
      show();
    },
    show,
    clear() { runs.clear(); show(); }
  };
}
