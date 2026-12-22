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

The whole file still goes to the main model with `full:true`, for pages (`offset`/`limit`), for short files, declared output files, review tasks, a repeated question, and whenever the fast model is off, down, stalled, unusable or finds nothing. There is no cloud fallback. Rewriting a file with `write_file` is refused while the worker has seen only passages of it. Command output is not covered and is always read by the main model.

Each local read records a `local.file_read` event: `reader` (`fast` or `main`), `reason`, `characters` in the file, `shown` to the main model, and the fast model's `tokens` and `ms`.
