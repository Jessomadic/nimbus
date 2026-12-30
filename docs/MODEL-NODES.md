# Several computers with a model of their own

Every computer that runs the big model is a **node** with a queue of its own. All nodes work at the same time; each one
answers one request at a time.

- The **main node** is the connection under `local` in `nimbus.config.json` (now Jesse-server, through Unsloth Studio).
- **Further nodes** are the entries in `local.nodes`.
- Nimbus measures how fast each node reads and writes (`data/node-speeds.json`) and takes the one where the next step ends sooner. It
  counts what the node has already read of the conversation, whether the model has to be loaded, and who works there: a coordinator gets
  the next turn, a worker does not wait for another worker while a node is free. So with two tasks both nodes work.
- A waiting task looks every two seconds and moves when that has become quicker. It never goes to a node whose window is too small for it.
- As long as a node has not been measured, the role decides: coordinators, QA and reviewers prefer the main node, workers the further ones.
- A node that does not answer rests for three minutes; its tasks go on elsewhere.
- Each node can be switched off under Nimbus settings, Local models.

## This PC

```json
{"id": "jesse-pc", "name": "Jesse-PC", "enabled": true, "start": "here", "port": 8891,
 "file": "C:\\...\\Qwen4-35B-A3B-UD-Q5_K_XL-00001-of-00002.gguf", "images": "C:\\...\\mmproj-F16.gguf",
 "model": "Qwen4-35B-A3B-UD-Q5_K_XL", "contextTokens": 65536}
```

Nimbus starts `llama-server` from the Unsloth installation when a task needs it, with a key that only this Windows account can
read. After `local.serverIdleMinutes` it frees all graphics memory and RAM by itself. Optional: `draftTokens` (guessed tokens per step,
default 1), `keepFreeMiB` (graphics memory left for other programs, default 1536). The log is `data/logs/node-<id>.log`.

## One more PC

1. On that PC: install Unsloth and the model, and start `llama-server` at logon with the same options (`nodeArgs` in `runtime/nodes.js`)
   and a key of its own in `LLAMA_API_KEY`. Let it listen on `127.0.0.1` and reach it through an SSH connection, as with Jesse-server.
2. On the PC with Nimbus: save the key as `data/credentials/node-<id>.token` (`protectToFile` in `runtime/credentials.js`).
3. Add the entry: `{"id": "laptop", "name": "Laptop", "enabled": true, "start": "there", "url": "http://127.0.0.1:<port>", "model": "...", "contextTokens": 65536}`.

Nothing in the program changes. For more tasks at the same time, `workers.maxConcurrent` may have to grow as well.
