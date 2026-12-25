# How Nimbus checks its own work

This applies to every project in which workers change code. Setting: `workers.strictChecks` (on unless it is `false`).

1. **The check runs once before the work** (`runtime/strict-checks.js`, called from `runner.js`). The worker gets the
   list of what fails now, what only waits for an output file, and what must stay as it is. A check that passes
   before any work is reported to the worker and, as `checkPassedBeforeWork`, to the coordinator. This run is no
   evidence: the worker still has to run the check itself. It is left out when running tests needs an approval.
2. **`try_faults`** (`runtime/fault-trials.js`) builds one deliberate fault at a time into temporary copies of the
   program and runs its tests there: a condition that never holds, a changed comparison, a missing "not", `and`
   for `or`, a limit off by one, nothing returned. JavaScript, TypeScript and Python; Node test files and Python
   unittest files. `base` ("git" or the folder of the older version) limits it to changed lines. A fault that no
   test notices is a missing test or a change without effect. Refused or reported, because the result would be
   worthless: tests that fail already, tests that open the original folder by its full path, and program files that
   no test uses. Every worker with `run_checks` has it, under the same approval rules.
3. **Somebody else looks before the coordinator reports.** When a worker of the task changed program files, the
   coordinator can only finish after another worker with a reviewing role has completed an assignment about that
   folder and faults were tried in it, both after the last change. The coordinator is told twice what is missing.
   If it still finishes, the report says "Not checked independently" and why.

4. **An old report is no evidence.** A reviewing role only finishes with reports that were written after its task
   began; reports left from an earlier round are named at the start.
5. **`run_checks` shows the failed tests first** (`tests.failing`, each with its reason). Whole files that a failed
   comparison prints are left out of the output.

Not covered: program files that a worker changes only with a command (not with `write_file` or `apply_patch`), and
whether a reviewer's judgement is right. The verdict and its evidence stay in the review's own output file.
