// One setting names the folder of Lumos for the whole program, and a restore never touches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const ask=(t,settings)=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-lumosfolder-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.writeFileSync(path.join(dir,'c.json'),JSON.stringify(settings));
  const r=spawnSync(process.execPath,['--input-type=module','-e',`const {lumosFolder}=await import(${JSON.stringify(pathToFileURL(path.join(ROOT,'runtime/lumos-folder.js')).href)});const {config}=await import(${JSON.stringify(pathToFileURL(path.join(ROOT,'runtime/config.js')).href)});console.log(JSON.stringify([lumosFolder('a','b.py'),config().lumos.ownerConfigPath]))`],{encoding:'utf8',cwd:dir,windowsHide:true,env:{...process.env,NIMBUS_CONFIG:path.join(dir,'c.json'),NIMBUS_DATA:path.join(dir,'data')}});
  assert.equal(r.status,0,r.stderr);return {dir,out:JSON.parse(r.stdout)};};
test('without a setting Lumos lies in the data folder',t=>{const {dir,out}=ask(t,{});assert.deepEqual(out,[path.join(dir,'data','hermes','a','b.py'),path.join(dir,'data','hermes','HermesPilot','route.json')]);});
test('the setting moves it for the whole program',t=>{const place=path.join(os.tmpdir(),'somewhere','Lumos');assert.equal(ask(t,{backup:{lumosFolder:place}}).out[0],path.join(place,'a','b.py'));});
test('no part of the program names a fixed place of Lumos any more',()=>{for(const f of ['server.js','runtime/config.js','bin/lumos-mcp.mjs','runtime/server-pool.js'])assert.doesNotMatch(fs.readFileSync(path.join(ROOT,f),'utf8'),/Projects[\\/]+Lumos|'ServerModels'/,f);});
test('a restore on this PC leaves Lumos and the leftovers alone',async()=>{const {KEEP}=await import('../runtime/backup-restore.mjs'),{defaultLeftOut}=await import('../runtime/backup-inventory.mjs');assert.ok(KEEP.includes('data/hermes')&&KEEP.includes('data/leftovers'));
  const out=defaultLeftOut({home:'C:\\Users\\J',nimbus:'F:\\Nimbus'});assert.ok(out.includes('F:\\Nimbus\\data\\leftovers'));assert.equal(out.some(p=>/data\\hermes/.test(p)),false,'Lumos itself is saved');});
