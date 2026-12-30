// A finished task is accepted however its worker writes the path of a file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readWorkerFile as readFile} from '../runtime/file-read.js';
import {createHash} from 'node:crypto';
import {inspectCurrentReadback} from '../runtime/completion-readback.js';
import {sameFile,sameCheckArgs} from '../runtime/check-args.js';
const windows={skip:process.platform!=='win32'};
const content='x'.repeat(5000)+'end',sha256=createHash('sha256').update(content).digest('hex'),output='F:/work/v4b/receipt.json';
const page=(path,offset,over={})=>{const end=Math.min(content.length,offset+4000);return{name:'read_file',state:'done',args:JSON.stringify({path,offset,limit:4000,expectedSha256:sha256,question:'Readback'}),
  result:JSON.stringify({path,bytes:content.length,sha256,content:content.slice(offset,end),offset,nextOffset:end<content.length?end:null,hasMore:end<content.length,totalCharacters:content.length,...over})};};
const inspect=rows=>inspectCurrentReadback({rows,lastCheck:-1,output,content,sha256,bytes:content.length});
test('both spellings of a Windows path are the file that had to be read back',windows,()=>{
  for(const path of ['F:\\work\\v4b\\receipt.json','f:/Work/v4b/receipt.json',output])assert.equal(inspect([page(path,0),page(path,4000)]).complete,true,path);
  assert.equal(inspect([page('F:\\work\\v4b\\receipt.json',0)]).coveredCharacters,4000,'one page is still not the whole file');
});
test('another file, another version and a relative path still do not count',()=>{
  for(const path of ['F:/work/v4/receipt.json','F:/work/v4b/receipt.json.bak','receipt.json','../v4b/receipt.json'])assert.equal(inspect([page(path,0),page(path,4000)]).coveredCharacters,0,path);
  assert.equal(inspect([page(output,0,{sha256:'0'.repeat(64)}),page(output,4000)]).coveredCharacters,0);
  assert.equal(sameFile('a.json','a.json'),false);assert.equal(sameFile(undefined,output),false);
});
test('a required check is recognised by its files, not by their spelling',windows,()=>{
  const required={runner:'node_test',path:'F:/work',files:['F:/work/check.test.mjs']};
  assert.equal(sameCheckArgs({runner:'node_test',path:'F:\\work',files:['F:\\work\\check.test.mjs'],timeoutSeconds:120},required),true);assert.equal(sameCheckArgs({runner:'node_test',path:'F:/work',files:['check.test.mjs']},required),true);
  for(const other of [{...required,files:['F:/work/other.test.mjs']},{...required,files:[]},{...required,path:'F:/'},{...required,runner:'npm_script'},{...required,extra:1}])assert.equal(sameCheckArgs(other,required),false,JSON.stringify(other));
});
test('reading back by line numbers counts for exactly the lines that were read',t=>{
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-lines-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'receipt.json'),text=JSON.stringify({files:Array.from({length:120},(_,i)=>({path:'dev/ü'+i,sha256:'a'.repeat(64)}))},null,1);fs.writeFileSync(file,text);
  const row=(startLine,endLine)=>{const args={path:file,startLine,endLine,question:'Readback'},result=readFile(file,args);return{row:{name:'read_file',state:'done',args:JSON.stringify(args),result:JSON.stringify(result)},next:result.nextLine};};
  const rows=[];let line=1;while(line){const part=row(line,100000);rows.push(part.row);line=part.next;assert.ok(rows.length<50);}assert.ok(rows.length>1,'several pages');
  const check=list=>inspectCurrentReadback({rows:list,lastCheck:-1,output:file,content:text,sha256:createHash('sha256').update(text).digest('hex'),bytes:Buffer.byteLength(text)});
  assert.equal(check(rows).complete,true);assert.equal(check(rows.slice(0,-1)).complete,false,'the last page is missing');assert.equal(check(rows.slice(1)).coveredCharacters,0,'the beginning is missing');
  const forged=JSON.parse(rows[0].result);forged.content=forged.content.replace('dev','xxx');assert.equal(check([{...rows[0],result:JSON.stringify(forged)},...rows.slice(1)]).complete,false);
});
