// The exit code an agent sees is the one of its command (Windows PowerShell 5.1 hides it).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {agentCommand} from '../runtime/process.js';
import {Terminals} from '../runtime/terminals.js';
import {madeChange} from '../runtime/inspection-streak.js';
const windows={skip:process.platform!=='win32'};
const warn='node -e "console.error(\'note\');console.log(\'fine\')"',bad='node -e "console.error(\'broken\');process.exit(3)"';
test('warnings are no failure, failures keep their number, and the output is unchanged',windows,()=>{
  const run=command=>spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',cwd:os.tmpdir()});
  for(const [command,expected] of [
    [warn+' 2>&1 | Select-Object -Last 5',0],[bad+' 2>&1 | Select-Object -Last 5',3],[bad,3],['Get-Content C:/nope/x.txt',1],
    [warn+' 2>&1; Get-Content C:/nope/x.txt',1],['exit 7',7],['throw "x"',1],['if (',1],['nosuchcommand --x',1],['Get-Date # note',0],
    ["$t=@'\na b\n'@\n$t",0],['node -e "for(let i=0;i<9;i++)console.log(i)" | Select-Object -First 2',0],['robocopy C:/nope C:/nope2 /L',16]]){
    const now=run(agentCommand(command));assert.equal(now.status,expected,command);if(!/Get-Date|robocopy/.test(command))assert.equal(now.stdout,run(command).stdout,command);
  }
});
test('text stays readable: printed, searched, saved to a file and read from one',windows,t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-utf8-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'p.mjs'),"console.log('✖ Zürich – fail')");fs.writeFileSync(path.join(dir,'in.txt'),'✖ Zürich – file\n');
  const run=command=>{const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',agentCommand(command)],{cwd:dir});assert.equal(r.status,0,command+r.stderr);return r.stdout.toString('utf8').trim();};
  assert.equal(run("node p.mjs | Select-String '✖' | ForEach-Object { $_.Line }"),'✖ Zürich – fail');assert.equal(run("Write-Output 'Zürich ✖'"),'Zürich ✖');assert.equal(run('Get-Content in.txt'),'✖ Zürich – file');
  run('node p.mjs > out.log 2>&1; node p.mjs >> out.log');assert.equal(fs.readFileSync(path.join(dir,'out.log'),'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).join('|'),'✖ Zürich – fail|✖ Zürich – fail');
  assert.equal(run('param($a=5) Write-Output $a'),'5');assert.equal(run('using namespace System.IO\n[Path]::GetFileName("a/b.txt")'),'b.txt');
});
test('a passed check that prints to stderr reaches the agent as done, and a failed copy as failed',windows,async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-exit-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const terminals=new Terminals(dir);
  const run=async command=>{let r=await terminals.execute(2,{command,yieldMs:10000},{cwd:dir});while(r.status==='running'){await new Promise(x=>setTimeout(x,100));r=terminals.read(2,{sessionId:r.sessionId});}return r;};
  const passed=await run(warn+' 2>&1 | Select-Object -Last 30');assert.equal(passed.status,'done');assert.equal(passed.exitCode,0);
  const command='robocopy C:/nope C:/nope2 /L',copy=await run(command);assert.equal(copy.status,'failed');assert.equal(madeChange('exec_command',{command},copy).succeeded,false);
});
