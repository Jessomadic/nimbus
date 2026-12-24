import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {commandPages,commandHint,commandDocsBrief} from '../runtime/command-docs.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-docs-'));test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
for(const file of ['commands/robocopy.md','commands/icacls.md','commands/schtasks.md','commands/schtasks-create.md','commands/if.md','commands/sc-query.md','powershell/Set-Content.md','powershell/Get-Content.md','powershell/Copy-Item.md','local-help/tar.md','local-help/icacls.md']){fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),'x');}
const names=command=>commandPages(command,root).map(p=>path.relative(root,p.file).replaceAll('\\','/'));
test('a command leads to its own page, as PowerShell understands it',()=>{
  assert.deepEqual(names('icacls "F:\\a b" /grant x'),['commands/icacls.md'],'the full page wins over the help text');assert.deepEqual(names('schtasks /create /tn x'),['commands/schtasks-create.md']);assert.deepEqual(names('schtasks /run /tn x'),['commands/schtasks.md']);
  assert.deepEqual(names('sc.exe query Lumos'),['commands/sc-query.md']);assert.deepEqual(names('sc a.txt b'),['powershell/Set-Content.md']);assert.deepEqual(names('cd x; gc a.txt; if ($y) { cp a b }'),['powershell/Get-Content.md','powershell/Copy-Item.md']);
  for(const other of ['node --test a','echo "robocopy; icacls x"',"Write-Host 'x; tar -xf y'",'',null])assert.deepEqual(names(other),[],String(other));
});
test('a failed command points to the page once; success, running and unknown commands stay quiet',()=>{
  const state={},hint=(command,result)=>commandHint(state,'exec_command',{command},result,root);
  assert.match(hint('icacls x /foo',{exitCode:87}).documentation,/icacls is .*commands\/icacls\.md/);assert.equal(hint('icacls y',{exitCode:87}),null,'once per task');assert.equal(hint('tar -xf a',{exitCode:0}),null);assert.equal(hint('tar -xf a',{exitCode:1,status:'running'}),null);assert.equal(hint('node x.mjs',{exitCode:1}),null);
  assert.equal(commandHint({},'read_file',{command:'tar'},{exitCode:1},root),null);assert.match(hint('robocopy a b /E',{exitCode:1}).exitCodeNote,/below 8 is a success/);assert.match(hint('robocopy a b /E',{exitCode:16}).documentation,/robocopy\.md/);
});
test('the instructions name the folder only where it exists',()=>{assert.match(commandDocsBrief(root),/commands\/<command>\.md/);assert.equal(commandDocsBrief(path.join(root,'none')),'');});
test('a search without a match is explained as an answer, real errors are not',()=>{
  const hint=(command,result)=>commandHint({},'exec_command',{command},{status:'failed',exitCode:1,output:'',...result},'no-such-folder');
  for(const command of ['findstr /n "allowDisclosure" F:\\a.js F:\\b.js','cd F:\\work; git grep allowDisclosure','type a.js | findstr click','rg -n click src'])assert.match(hint(command)?.exitCodeNote||'',/found no match/,command);
  assert.equal(hint('findstr /n x a.js',{output:'FINDSTR: Cannot open a.js'}),null);assert.equal(hint('findstr /n x a.js',{exitCode:2}),null);assert.equal(hint('node build.mjs'),null);
});
test('two habits that fail in Windows PowerShell are named, and other failures are not',()=>{
  const hint=(command,result={})=>commandHint({},'shell',{command},{exitCode:1,output:'',stderr:'error',...result},'no-such-folder')?.shellNote||'';
  assert.match(hint('powershell -NoProfile -Command "$a=1; Write-Output $a"'),/Send the inner command directly/);assert.match(hint('powershell.exe -Command "Get-Item $env:TEMP"'),/already runs in Windows PowerShell/);
  for(const command of ["powershell -Command 'Get-Item $x'",'powershell -File build.ps1','powershell -Command "Get-Date"','Get-Item $x'])assert.equal(hint(command),'',command);
  assert.match(hint('cd /d F:\\work && dir',{stderr:"The token '&&' is not a valid statement separator in this version."}),/has no && and \|\|/);
});
