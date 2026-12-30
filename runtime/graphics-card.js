// A program that an agent starts (Blender for the animations) asks for the graphics card of this PC: it puts <its process number>.json into
// data/graphics-card and waits for free.json. The model on this PC finishes its answer and gives back the memory, new steps go to the other
// computers meanwhile. When the program has ended, also by a crash, the card goes back by itself. The client is graphics-card.mjs beside it.
import fs from 'node:fs';
import path from 'node:path';
import * as nodes from './nodes.js'; // borrowNode came with the subtitles; without it nothing is lent

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
export function createGraphicsCard({ dir, config, borrow = nodes.borrowNode, living = alive, log = console, now = Date.now }) {
  const free = path.join(dir, 'free.json'); let held = null, asking = false, quietSince = 0, timer = null, lastError = '';
  function wanted() {
    let names; try { names = fs.readdirSync(dir); } catch { return []; }
    return names.flatMap((n) => {
      const pid = Number(/^(\d+)\.json$/.exec(n)?.[1]); if (!pid) return [];
      if (!living(pid)) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* next time */ } return []; }
      let reason = 'another program'; try { reason = String(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')).reason).slice(0, 80); } catch { /* just being written */ } return [reason];
    });
  }
  async function look() {
    const reasons = wanted();
    if (reasons.length) {
      quietSince = 0; if (held || asking) return; asking = true;
      try { held = await borrow(config(), { reason: reasons[0] }); if (wanted().length) fs.writeFileSync(free, JSON.stringify({ at: now() })); lastError = ''; }
      catch (e) { if (e.message !== lastError) log.log?.('graphics card: ' + e.message); lastError = e.message; } // for example the subtitles use it: asked again
      finally { asking = false; }
    } else if (held) {
      // Several short programs one after the other shall not load the model in between.
      quietSince ||= now(); if (now() - quietSince < 5000) return; fs.rmSync(free, { force: true }); held.release(); held = null; quietSince = 0;
    }
  }
  return { look, held: () => !!held,
    start() { if (!borrow) return this; fs.mkdirSync(dir, { recursive: true }); fs.rmSync(free, { force: true }); timer = setInterval(() => look().catch(() => {}), 1000); timer.unref(); return this; },
    stop() { clearInterval(timer); fs.rmSync(free, { force: true }); held?.release(); held = null; } };
}
