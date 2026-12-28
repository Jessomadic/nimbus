// For programs that need the graphics card of this PC, see graphics-card.js. Waits until the model has made room; without Nimbus, or when it
// takes longer than two minutes, the program goes on as well, only slower. Call it once; the card goes back when this program ends.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = process.env.NIMBUS_DATA || path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'data');
let mine = null;
export function needGraphicsCard(reason, { data = DATA, seconds = 120, health = path.join(data, 'server.pid') } = {}) {
  if (mine) return true; const dir = path.join(data, 'graphics-card'); let running = false; try { process.kill(Number(fs.readFileSync(health, 'utf8')), 0); running = true; } catch (e) { running = e.code === 'EPERM'; } if (!running) return false;
  try { fs.mkdirSync(dir, { recursive: true }); mine = path.join(dir, process.pid + '.json'); fs.writeFileSync(mine, JSON.stringify({ reason, at: Date.now() })); } catch { mine = null; return false; }
  process.on('exit', () => { try { fs.unlinkSync(mine); } catch { /* already gone */ } });
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) { if (fs.existsSync(path.join(dir, 'free.json'))) return true; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); }
  return false;
}
