import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyEdits} from '../runtime/workbench.js';

test('several updates to one file apply in order; any miss leaves every file unchanged',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-patch-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'a.js'),other=path.join(dir,'b.js'),read=f=>fs.readFileSync(f,'utf8');
  fs.writeFileSync(file,'one two three');fs.writeFileSync(other,'keep');
  const up=(p,oldText,newText)=>({operation:'update',path:p,oldText,newText});
  const result=applyEdits([up('a.js','one','1'),up('b.js','keep','kept'),up('./a.js','1 two','1 2')],dir);
  assert.equal(read(file),'1 2 three');assert.equal(read(other),'kept');assert.equal(result.files.length,2);
  assert.throws(()=>applyEdits([up('b.js','kept','x'),up('a.js','three','3'),up('a.js','missing','y')],dir),/exactly once/);
  assert.equal(read(file),'1 2 three');assert.equal(read(other),'kept');
  assert.throws(()=>applyEdits([up('a.js','three','3'),{operation:'delete',path:'a.js',oldText:'1 2 3'}],dir),/Only updates can be repeated/);
  assert.throws(()=>applyEdits([{operation:'add',path:'n.js',newText:'n'},up('n.js','n','m')],dir),/Only updates can be repeated|existing file/);
  assert.equal(read(file),'1 2 three');assert.equal(fs.existsSync(path.join(dir,'n.js')),false);
});
