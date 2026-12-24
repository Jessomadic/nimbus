# Several computers with a model of their own

Every computer that runs the big model is a **node** with a queue of its own. All nodes work at the same time; each one
answers one request at a time.

- The **main node** is the connection under `local` in `nimbus.config.json` (now Jesse-server, through Unsloth Studio).
  Coordinators, QA and reviewers prefer it.
- **Further nodes** are the entries in `local.nodes`. Workers prefer them.
- A task stays on the node that has read its prompt. It moves only when another task holds that node and a different one is free.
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
