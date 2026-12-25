import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Maintenance} from '../runtime/maintenance.js';

test('a folder or file deleted while the source list is made is left out; a missing root is still an error',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-vanishing-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const f of ['runtime/kept.js','tests/gone/a.mjs','tests/kept.mjs','tests/zz-gone.mjs']){fs.mkdirSync(path.dirname(path.join(root,f)),{recursive:true});fs.writeFileSync(path.join(root,f),'x');}
  const real=fs.readdirSync;
  t.mock.method(fs,'readdirSync',(dir,...rest)=>{const list=real(dir,...rest);if(path.basename(String(dir))==='tests'){fs.rmSync(path.join(root,'tests/gone'),{recursive:true});fs.rmSync(path.join(root,'tests/zz-gone.mjs'));}return list;});
  const maintenance=new Maintenance({root,dataDir:path.join(root,'data')});
  assert.deepEqual(Object.keys(maintenance.inventory().files).sort(),['runtime/kept.js','tests/kept.mjs']);
  assert.throws(()=>new Maintenance({root:path.join(root,'missing'),dataDir:root}).inventory(),{code:'ENOENT'});
});
