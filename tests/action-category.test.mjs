import test from 'node:test';
import assert from 'node:assert/strict';
import {CATEGORIES,actionCategory,routeAction,questionKey,printsFiles,askInstead,LONG_TEXT} from '../runtime/action-category.js';
import {coreTools} from '../runtime/tools.js';

const result={path:'C:\\src\\module.js',content:'x'.repeat(LONG_TEXT),sha256:'a'.repeat(64)},question='Where is the limit?';
const route=extra=>routeAction({name:'read_file',args:{path:'module.js',question},result,enabled:true,...extra});
test('every tool has exactly one category, so a new tool cannot be left without one',()=>{
  const listed=Object.values(CATEGORIES).flat();
  assert.deepEqual(listed.filter((name,i)=>listed.indexOf(name)!==i),[]);
  assert.deepEqual(coreTools.map(tool=>tool.function.name).filter(name=>!actionCategory(name)),[],'add these tools to runtime/action-category.js');
  const known=new Set([...coreTools.map(tool=>tool.function.name),'fail_task']);
  assert.deepEqual(listed.filter(name=>!known.has(name)),[],'these tools no longer exist');
  assert.equal(actionCategory('mcp__files__read'),'connector');assert.equal(actionCategory('unheard_of'),null);
});
test('a long read goes to the fast model whatever the task or the file type is',()=>{
  assert.deepEqual(route(),{model:'fast',category:'read',reason:'long_text',question,round:0});
  for(const path of ['C:/logs/run.log','C:/notes/plan.md','C:/data/receipt.json'])assert.equal(route({result:{...result,path}}).model,'fast');
});
test('every other case stays with the main model and says why',()=>{
  const reason=(expected,extra)=>{const got=route(extra);assert.equal(got.model,'main',expected);assert.equal(got.reason,expected);};
  const short={...result,content:'x'.repeat(LONG_TEXT-1)},seen=[questionKey(result,'Something else?')];
  reason('off',{enabled:false});
  reason('short',{result:short});
  reason('page',{args:{question,offset:0}});reason('page',{args:{question,startLine:3,endLine:9}});
  reason('full',{args:{question,full:true},asked:seen});
  reason('no_text',{result:{error:'missing'}});reason('no_text',{result:null});reason('no_text',{result:{...result,truncated:true}});
  reason('review_task',{exact:true});
  reason('required_output',{mustReadWhole:['c:/SRC/module.js']});
  reason('asked_again',{asked:[questionKey(result,question)]});
  assert.equal(route({asked:[questionKey({...result,sha256:'b'.repeat(64)},question)]}).model,'fast','a changed file is read again');
  reason('category',{name:'exec_command'});reason('category',{name:'apply_patch'});reason('no_reader',{name:'code_search'});
});
test('asking for the whole file does not skip the fast model',()=>{
  const full={question,full:true},seen=[questionKey(result,'Something else?')];
  assert.equal(route({args:full}).model,'fast','first time');
  assert.equal(route({args:full,asked:[questionKey({...result,sha256:'b'.repeat(64)},question)]}).model,'fast','another version');
  assert.equal(route({args:full,asked:seen,fits:false}).model,'fast','the main model would see only the beginning');
  const again=[questionKey(result,question),questionKey(result,question)];
  assert.deepEqual(route({asked:again,fits:false}),{model:'fast',category:'read',reason:'long_text',question,round:2},'a repeated question gives the next passages');
});
test('a long note goes to the fast model too',()=>{
  const note=(args,extra)=>route({name:'shared_note',args:{key:'a.md',question,...args},...extra});
  assert.equal(note().model,'fast');assert.equal(note({startLine:133,endLine:159}).reason,'page');
  assert.equal(note({full:true}).model,'fast');assert.equal(note({full:true},{asked:[questionKey(result,'Something else?')]}).reason,'full');
});
test('without a question the main model gets the way to ask, not the text',()=>{
  for(const args of [{},{question:'  '},{question:7}])assert.deepEqual(route({args}),{model:'ask',category:'read',reason:'no_question'});
  const view=askInstead({...result,key:'a.md'},{name:'shared_note',reason:'no_question'});
  assert.equal(view.content,undefined);assert.equal(view.sha256,result.sha256);assert.equal(view.notShown.characters,LONG_TEXT);assert.match(view.notShown.next,/shared_note again/);
});
// Shortened from commands that local workers really ran.
const prints=[
  'Get-Content F:/a/restic.mjs | ForEach-Object -Begin {$i=1} -Process { "{0}: {1}" -f $i, $_; $i++ }',
  '$c = Get-Content "F:/a/content.js"; $i=380; $c[379..719] | ForEach-Object { "{0}: {1}" -f $i, $_; $i++ }',
  '$v4="F:/a"; Write-Host "=== tests 80-200 > ==="; (Get-Content "$v4/dev/automation.test.mjs")[79..199] | ForEach-Object { $_ }',
  'cd F:\\a; $t = Get-Content dev\\x.mjs; foreach ($range in @(30,45),@(75,85)) { "--- $($range[0]) ---"; for ($i=$range[0]; $i -le $range[1]; $i++) { "{0}: {1}" -f $i, $t[$i-1] } }',
  'cd F:\\a; $p = Get-Content pages.json -Raw | ConvertFrom-Json; ($p.\'loan\' | ConvertTo-Json -Depth 12); Test-Path result.json; Get-ChildItem -Name 2>$null',
  'cat a.txt; type b.txt','[IO.File]::ReadAllText(\'content.js\')',
  'node -e "const s=require(\'fs\').readFileSync(\'F:/a.mjs\',\'utf8\').split(/\\r?\\n/);const m=/x/.exec(s[0]);console.log(s.slice(280,340).join(\'\\n\'))"',
  'powershell -NoProfile -Command "$l = Get-Content \'F:\\a.js\'; $l[1..90]"'];
const works=[
  'npm test','node --test tests/a.test.mjs','npm test > run.log; Get-Content run.log','Get-Content a.txt | Set-Content b.txt','Get-Content a.txt > b.txt',
  'Get-Content list.txt | ForEach-Object { Remove-Item $_ }','Get-Content a.txt; "$(Remove-Item a.txt)"','Get-Content a.sql | sqlite3 x.db','& ./build.ps1; Get-Content build.log',
  '. ./x.ps1; Get-Content a','Get-Content a.txt | python tool.py','git diff; Get-Content a.txt','[IO.File]::WriteAllText(\'b\',[IO.File]::ReadAllText(\'a\'))',
  'node -e "const fs=require(\'fs\');fs.writeFileSync(\'b\',fs.readFileSync(\'a\'))"','node -e "require(\'child_process\').execSync(\'x\');require(\'fs\').readFileSync(\'a\')"',
  'node -e "console.log(require(\'fs\').readFileSync(\'a\',\'utf8\'))"; npm test','Get-ChildItem -Recurse','Select-String -Path a.js -Pattern x','',undefined];
test('a command that only prints files is recognised, and nothing that does more',()=>{
  for(const command of prints)assert.equal(printsFiles(command),true,command);
  for(const command of works)assert.equal(printsFiles(command),false,command);
});
test('long printed files are held back, every other output stays complete',()=>{
  const run=(command,output,extra)=>routeAction({name:'exec_command',args:{command},result:{output,exitCode:0},enabled:true,...extra}),long='x'.repeat(LONG_TEXT);
  assert.deepEqual(run(prints[0],long),{model:'ask',category:'run',reason:'printed_file'});
  assert.equal(run(prints[0],long.slice(1)).model,'main','short');assert.equal(run(prints[0],long,{enabled:false}).model,'main','reader off');
  assert.deepEqual(run('npm test',long),{model:'main',category:'run',reason:'category'});
  assert.equal(run('npm test > run.log; Get-Content run.log',long).reason,'mixed_command');
  assert.equal(routeAction({name:'write_stdin',args:{sessionId:'s'},result:{output:long},enabled:true,printed:true}).model,'ask');
  const view=askInstead({output:long,exitCode:0,sessionId:'s'},{name:'exec_command',reason:'printed_file'});
  assert.equal(view.output,undefined);assert.equal(view.exitCode,0);assert.match(view.notShown.next,/read_file/);
});
