# Work that goes on by itself

Nimbus takes up again what it stopped itself. Nobody has to press "Resume".

| What happened | What Nimbus does |
|---|---|
| Restart, crash or power cut | Every task that was being worked on goes on at the start, a coordinator together with its workers. After three starts without one new action a task stays stopped. |
| No model could be reached | The task goes on when one is there again. The time between two attempts grows from 1 to 30 minutes; it never gives up. |
| Stopped in a loop | One more look after a minute, with the reason. The same place again without a new action stays stopped; three such looks at most. |

It never goes on when an action has an unknown result, when something was refused or stopped, or when a question or an approval is open. The task then has the event `task.recovery_held` with the reason.

This holds for requests of the owner, of Lumos and of the host (`user`, `lumos`, `api`) to a worker in its own conversation, for messages to Lumos that are not older than two hours, and for the passes that keep the memory of Lumos. Scheduled checks come again at their next time.

## What the owner hears

- Lumos reports the **end** of work that it handed over: done, failed or stopped.
- Work that stands still is reported only after ten minutes, and only when Nimbus does not take it up again; when it only waits for a model, after six hours. The text comes with the plan and says that it has not failed. The real result is still reported afterwards.
- A pause of an answer of Lumos is worth a message after three minutes.

## Pause everything

While the file `data/hold.json` exists, Nimbus takes nothing up by itself, not even after a restart. Tasks that a restart cut off keep their mark and go on at the first start after the file is gone.

Code: `runtime/self-recovery.js`, connected in `runner.js` (`recoverRuns`, the end of `execute`) and `runtime/lumos.js` (`checkHandoffs`). Tests: `tests/self-recovery.test.mjs`, and with a real server "end to end: after …" in `tests/progress-watch.test.mjs`.
