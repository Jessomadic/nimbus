// A line that is hidden from a worker survives its edits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {redact} from '../redact.js';
import {hiddenLines,restoreHidden} from '../runtime/hidden-text.js';
import {applyEdits} from '../runtime/workbench.js';
import {readWorkerFile} from '../runtime/file-read.js';
const code=['import core','def main(argv, token_reader=core.read_token, caller=None):','    token = token_reader()','    if token is None:','        return 1','    self._token = token.encode("ascii")','TOKEN = "bridge_test_value_ABCDEFGHIJKLMNOP"','print("ready")',''].join('\n');
const folder=t=>{const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-hidden-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
test('a rewritten file keeps every hidden line, also with changes around it, other line ends and other indentation',()=>{
  assert.deepEqual(hiddenLines(code),[2,3,6,7]);const shown=redact(code);assert.match(shown,/token = \[REDACTED\]/);
  assert.deepEqual(restoreHidden(shown,code,'a.py'),{text:code,restored:4});
  const changed=restoreHidden(shown.replace('return 1','return 2').replace('import core','import core\nimport os'),code,'a.py').text;assert.equal(changed,code.replace('return 1','return 2').replace('import core','import core\nimport os'));
  const crlf=code.replaceAll('\n','\r\n');assert.equal(restoreHidden(redact(crlf),crlf,'a.py').text,crlf);
  assert.match(restoreHidden('if ready:\n        token = [REDACTED]\n',code,'a.py').text,/^if ready:\n        token = token_reader\(\)\n$/);
});
test('a placeholder that belongs to no line of the file is refused, an ordinary text with it is not',()=>{
  for(const text of ['password = [REDACTED]','    token = [REDACTED], extra','TOKEN = "[REDACTED]" + other'])assert.throws(()=>restoreHidden(text,code,'a.py'),e=>e.code==='hidden_text'&&/Not written/.test(e.message),text);
  assert.throws(()=>restoreHidden('x = [REDACTED]','','new.py'),/Not written/);
  assert.equal(restoreHidden("assert.match(log,/a/);assert.equal(shown,'[REDACTED]')",'','new.test.mjs').restored,0);assert.equal(restoreHidden('mask is [REDACTED]\nnew','mask is [REDACTED]\nold','doc.md').text,'mask is [REDACTED]\nnew');
  const two='a_token = first_value()\nb = 1\na_token = other_value()';assert.throws(()=>restoreHidden(redact(two),two,'b.py'),/line 1, 3/,'two different hidden lines look the same');
});
test('edits work on what the worker was shown, and reading says which lines are hidden',t=>{
  const dir=folder(t),file=path.join(dir,'host.py');fs.writeFileSync(file,code);
  const read=readWorkerFile(file,{path:file});assert.match(read.hidden,/^Line 2, 3, 6, 7 contain/);assert.equal(readWorkerFile(file,{startLine:4,endLine:5}).content,'    if token is None:\n        return 1\n');
  applyEdits([{operation:'update',path:file,oldText:redact('    token = token_reader()\n    if token is None:\n        return 1'),newText:redact('    token = token_reader()\n    if token is None:\n        return 3')}],dir);
  assert.equal(fs.readFileSync(file,'utf8'),code.replace('return 1','return 3'));
  assert.throws(()=>applyEdits([{operation:'update',path:file,oldText:'print("ready")',newText:'secret_key = [REDACTED]'}],dir),/Not written/);assert.equal(fs.readFileSync(file,'utf8'),code.replace('return 1','return 3'));
  fs.writeFileSync(file,'nothing hidden');assert.equal(readWorkerFile(file,{path:file}).hidden,undefined);
});
