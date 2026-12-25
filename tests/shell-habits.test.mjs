// "&&" and "&" from cmd and Bash get their usual meaning in Windows PowerShell 5.1, and a command that
// PowerShell refused is never reported as a success.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {windowsCommand,neverRan} from '../runtime/shell-habits.js';
import {commandHint} from '../runtime/command-docs.js';
import {madeChange} from '../runtime/inspection-streak.js';
import {Terminals} from '../runtime/terminals.js';

test('commands that PowerShell accepts are never changed',()=>{
  for(const command of ['node a.mjs','node a.mjs 2>&1 | Select-Object -Last 5','& "C:/x y/a.exe" --b','cd C:/x; & "C:/x y/a.exe"','$r = & node a.mjs','$r=1\n& node a.mjs','foreach($f in 1,2){ & node $f }',
    'node -e "a && b; c & d"',"Write-Output 'a && b'",'Write-Output "x `" && y"','Get-Date # a && b & c','if($a){ b } else { c }',"$t=@'\na && b\n'@\n$t",'curl.exe http://x/?a=1&b=2','npm start &','a || b','Write-Output a, & b','return & node a',''])assert.equal(windowsCommand(command),command,command);
});
test('&& runs the next part only after success, & always, and cd /d is cd',()=>{
  assert.equal(windowsCommand('a & b'),'a \n b');
  assert.equal(windowsCommand('a && b'),'a ; if($?){ b\n}else{$nimbusStop=$true}');
  assert.match(windowsCommand('cd /d C:/x && a && b & c; d'),/^cd C:\/x ; if\(\$\?\)\{ a ; if\(\$\?\)\{ b \n\}else\{\$nimbusStop=\$true\}\n\}else\{\$nimbusStop=\$true\}\n c\n d$/);
  assert.match(windowsCommand('a &&\n b # note'),/if\(\$\?\)\{\n b # note\n\}/,'a comment must not swallow the bracket');
  assert.equal(windowsCommand('a && b || c'),'a && b || c','mixed forms are left to the worker');
  assert.equal(windowsCommand('a && '),'a && ');
});
test('they do what the worker meant, with the right result',{skip:process.platform!=='win32'},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-habits-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.mkdirSync(path.join(dir,'sub'));const terminals=new Terminals(dir);
  const run=async command=>{let r=await terminals.execute(2,{command,yieldMs:15000},{cwd:dir});while(r.status==='running'){await new Promise(x=>setTimeout(x,100));r=terminals.read(2,{sessionId:r.sessionId});}return{code:r.exitCode,status:r.status,out:r.output.trim().split(/\s+/).join(' '),raw:r};};
  const js=(text,code=0)=>`node -e "console.log('${text}');process.exit(${code})"`;
  const all=await Promise.all([js('one')+' && '+js('two'),js('one',3)+' && '+js('two'),js('one',3)+' & '+js('two'),js('one')+' && '+js('two',4)+' && '+js('three'),'cd /d "'+dir+'\\sub" && node -p "process.cwd()"','cd C:/nope-nimbus && '+js('never'),js('one')+' && '+js('two',5)+'; '+js('three')].map(run));
  assert.deepEqual(all.slice(0,4).map(r=>[r.code,r.out]),[[0,'one two'],[3,'one'],[0,'one two'],[4,'one two']]);
  assert.equal(all[4].code,0);assert.match(all[4].out,/sub$/);
  assert.equal(all[5].status,'failed');assert.doesNotMatch(all[5].out,/never/);
  assert.match(all[6].out,/one two three/);
});
test('a refused command is no success, also with robocopy in it',{skip:process.platform!=='win32'},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-refused-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const terminals=new Terminals(dir);
  // As task 3176 sent it on 2026-12-24, with an error that stays one.
  const command='robocopy a b /E /NFL; if exist b (echo yes)';let r=await terminals.execute(2,{command,yieldMs:15000},{cwd:dir});while(r.status==='running'){await new Promise(x=>setTimeout(x,100));r=terminals.read(2,{sessionId:r.sessionId});}
  assert.equal(r.exitCode,1);assert.equal(neverRan(r),true);assert.equal(madeChange('exec_command',{command},r).succeeded,false);
  const hint=commandHint({},'exec_command',{command},r);assert.equal(hint.exitCodeNote,undefined);assert.match(hint.shellNote,/Nothing of this command ran/);
  assert.match(commandHint({},'exec_command',{command:'robocopy a b /E'},{exitCode:1,output:''}).exitCodeNote,/success/);
  assert.equal(neverRan({output:'done\nAt C:/x/build.ps1:3 char:5\n ParserError'}),false,'an error inside a script that ran');
});
test('tail and head at the end of a pipe become Select-Object; files, quotes and other words stay',()=>{
  for(const [from,to] of [['python -m unittest x 2>&1 | tail -20','python -m unittest x 2>&1 | Select-Object -Last 20'],['a | head -n 5','a | Select-Object -First 5'],['a | tail -n5; b | head','a | Select-Object -Last 5; b | Select-Object -First 10'],['a|tail --lines=3','a| Select-Object -Last 3'],['a | head -50 | tail -3','a | Select-Object -First 50 | Select-Object -Last 3'],
    ['cd C:\\x && npm test 2>&1 | tail -4','cd C:\\x ; if($?){ npm test 2>&1 | Select-Object -Last 4\n}else{$nimbusStop=$true}']])assert.equal(windowsCommand(from),to);
  for(const same of ['Get-Content x -Tail 5','type a.log | tail -5 b.log','echo "a | tail -5"',"node -e 'x | head -5'",'git log | tailwind -3','a || head -5','rg tail src','a | headers','echo "open | tail -5'])assert.equal(windowsCommand(same),same);
});
