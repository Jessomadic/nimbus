# Context and retained evidence

Nimbus bounds aggregate model input automatically. Older completed tool exchanges
leave the inference view as whole call/result pairs, with an explicit retained
action index. All user instructions, ordinary assistant replies and unfinished or
uncertain actions remain. Nimbus's own tool-budget notices are superseded by the next one, so only
the latest stays in view. In a long task the index lists the 40 most recent dropped
actions by `callId` and counts older ones per tool, with the first and last `callId`
of each. The canonical checkpoint and action journal stay complete.
Models use `task_history` with an indexed `callId` and optional `offset`/`maxChars`
to retrieve exact stored arguments/results without rerunning the action. Retrieval
is restricted to the owning worker. This archive is evidence, not a claim that raw
tool output has become curated semantic memory.

In an idle or paused worker chat, send `/compact`. Nimbus archives exact previous
history and paused/interrupted checkpoints under that worker's `context-archives`
folder before replacing their inference history with the bounded view. It does not
run a model, reset the chat, delete messages, change durable MEMORY.md, resume work
or interrupt an active task. Retrying the same HTTP request ID cannot compact twice.

Server settings → Context and memory controls automatic compression, the maximum
history character budget, and tool-result preview size. Loaded local context,
instruction/tool overhead and output reserve can lower the configured budget.
Disabling automatic compression keeps `/compact` available. If protected user text
or unfinished work alone exceeds capacity, Nimbus retains it and reports the limit
instead of silently cutting user instructions.

Archives and canonical action records remain local Nimbus data. They are not
automatically published to shared knowledge or Hermes/Lumos.

## Who reads long files (local workers)

`runtime/action-category.js` gives every tool one category and decides which local model handles a result, from the tool, its arguments and the size only. When `local.fast` is enabled, a `read_file` result of 8,000 characters or more goes to the fast model first. It judges every passage of the file with yes or no; Nimbus then gives the main model the exact original lines of the best passages, with line numbers and offsets, marked as an unverified choice. The journal keeps the complete read.

The fast model reads first in every case that has a long text, and these ways around it are closed:

- A command that only prints files (`Get-Content`, `cat`, `node -e` with `readFileSync`, see `printsFiles`) runs, but 8,000 characters or more of its output are not shown. The worker is told to ask `read_file` with a question, or to use `startLine` and `endLine`. A command that does anything else as well, such as a build or a test, is never held back: its output is evidence.
- `full:true` works after a question about the same version of the file, and only when the file can be shown whole (`context.maxToolChars`); of a longer one the main model would get only the beginning.
- Asking the same question again about a longer file gives the next best passages. Long shared notes are read by the fast model too; `shared_note` takes `startLine`, `endLine` and `full` like `read_file`, because a coordinator has no `read_file`. A range of lines (`startLine`, `endLine`) always comes back exact, as an edit needs it, in pages shorter than 8,000 characters. A long read without a question returns only the request for one.
- When the fast model is unsure, its best passages are still shown and marked as unsure.
- Passages cannot prove that something is absent. Nimbus therefore searches the whole file itself for every name in the question (quoted, or written like code) and adds the complete count and line numbers as `exactSearch`. The search runs on the redacted text; when anything was hidden, the note gives those lines and says that count 0 covers only the visible text.

The main model still reads by itself: short texts and pages, a file that it asks for whole after a question, a repeated question about a file that can be shown whole, declared output files, review tasks, and any read while the fast model is off, down, stalled or unusable. There is no cloud fallback. Rewriting a file with `write_file`, or a note with `shared_note`, is refused while the worker has seen only passages of it.

Each local read records a `local.file_read` event, and so does every other long result of a reading tool or of a command that prints files: `tool`, `reader` (`fast`, `main`, or `none` when the text was held back), `reason`, `characters` in the file, `shown` to the main model, and the fast model's `tokens` and `ms`.
