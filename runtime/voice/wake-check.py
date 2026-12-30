# Lumos Display, step 45: the large model for the word "Lumos", asked by wake-check.js.
# wake-check.py <model.onnx>   One JSON line in: {"id": 1, "pcm": "<base64, 16-bit mono 16 kHz>"} or {"id": 1, "close": true}.
# One JSON line out for each pcm line: {"id": 1, "best": 0.97}. The first line out is {"ready": true}. Nothing is kept or written to a file.
import base64
import json
import sys

import numpy as np
import onnxruntime as ort

STEP = 1280  # 80 ms


def main():
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(sys.argv[1], options, providers=['CPUExecutionProvider'])
    names = [o.name.removesuffix('_out') for o in session.get_outputs()[1:]]
    state = {i.name: np.zeros(i.shape, np.int64 if 'int64' in i.type else np.float32) for i in session.get_inputs() if i.name != 'chunk'}

    def step(chunk, now):
        out = session.run(None, {'chunk': chunk, **now})
        return float(np.asarray(out[0]).reshape(-1)[0]), dict(zip(names, out[1:]))

    for _ in range(25):  # two seconds of silence, as in the training
        _, state = step(np.zeros((1, STEP), np.float32), state)
    print(json.dumps({'ready': True}), flush=True)
    streams = {}
    for line in sys.stdin:
        try:
            m = json.loads(line)
            if m.get('close'):
                streams.pop(m['id'], None)
                continue
            rest, now = streams.get(m['id'], (np.zeros(0, np.float32), state))
            rest = np.concatenate([rest, np.frombuffer(base64.b64decode(m['pcm']), np.int16).astype(np.float32) / 32768.0])
            best = 0.0
            while len(rest) >= STEP:
                score, now = step(rest[None, :STEP], now)
                best, rest = max(best, score), rest[STEP:]
            streams[m['id']] = (rest, now)
            while len(streams) > 8:
                streams.pop(next(iter(streams)))
            print(json.dumps({'id': m['id'], 'best': round(best, 4)}), flush=True)
        except (ValueError, KeyError, TypeError):
            continue


if __name__ == '__main__':
    main()
