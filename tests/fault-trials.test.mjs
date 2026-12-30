// Deliberate faults in a copy of finished code (runtime/fault-trials.js, tool try_faults).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {codeOnly,faultsFor,ordered,isTestFile,readsOriginal,tryFaults} from '../runtime/fault-trials.js';
import {execute,policyCommand,roleTools,tools} from '../runtime/toolsets/engineering.js';
import {requiresApproval} from '../runtime/policy.js';

const made=[];test.after(()=>{for(const dir of made)fs.rmSync(dir,{recursive:true,force:true});});
const project=files=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-fault-test-'));made.push(dir);for(const [name,text] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(dir,name)),{recursive:true});fs.writeFileSync(path.join(dir,name),text);}return dir;};
const snapshot=dir=>fs.readdirSync(dir,{recursive:true}).map(String).sort().filter(f=>fs.statSync(path.join(dir,f)).isFile()).map(f=>[f,fs.readFileSync(path.join(dir,f),'utf8')]);
const copies=()=>fs.readdirSync(os.tmpdir()).filter(n=>n.startsWith('nimbus-faults-')).length;
const PAY='// a limit: amount > 100\nexport function mayPay(amount,open){\n  if(!open)return false;\n  if(amount>100)return false;\n  return amount>0;\n}\n';
const FULL="import test from 'node:test';import assert from 'node:assert/strict';import {mayPay} from '../pay.mjs';\ntest('limits',()=>{assert.equal(mayPay(100,true),true);assert.equal(mayPay(101,true),false);assert.equal(mayPay(1,true),true);assert.equal(mayPay(0,true),false);assert.equal(mayPay(5,false),false);});\n";
const THIN="import test from 'node:test';import assert from 'node:assert/strict';import {mayPay} from '../pay.mjs';\ntest('pays',()=>{assert.equal(mayPay(50,true),true);assert.equal(mayPay(5,false),false);});\n";

test('texts, comments and patterns are no code',()=>{
  const js=codeOnly('const a="x<y"; // a<b\nconst r=/a>b/.test(a)&&a/2>1;/* c===d */','js');
  assert.equal(js.length,'const a="x<y"; // a<b\nconst r=/a>b/.test(a)&&a/2>1;/* c===d */'.length);
  assert.ok(!js.includes('x<y')&&!js.includes('a<b')&&!js.includes('a>b')&&!js.includes('c===d'));assert.match(js,/&&a\/2>1;/);
  const py=codeOnly('def f(a):\n    """a < b"""\n    return a < 1  # a > 2\n','py');assert.ok(!py.includes('a < b')&&!py.includes('a > 2'));assert.match(py,/return a < 1/);
});
test('the faults are the mistakes that people make, and only where code changed',()=>{
  const kinds=faultsFor(PAY,'js').map(f=>[f.line,PAY.slice(f.start,f.end),f.text]);
  for(const wanted of [[3,'!open','false'],[3,'!',''],[4,'amount>100','false'],[4,'>','>='],[4,'100','101'],[5,'>','>='],[5,'amount>0','undefined']])assert.ok(kinds.some(k=>k[0]===wanted[0]&&k[1]===wanted[1]&&k[2].trim()===wanted[2]),JSON.stringify(wanted)+' in '+JSON.stringify(kinds));
  assert.ok(faultsFor(PAY,'js',{lines:new Set([5])}).every(f=>f.line===5));
  const py='import os\ndef ok(a, b):\n    if a in b and not a == 1:\n        return "yes"\n    return a not in b\n';
  const found=faultsFor(py,'py').map(f=>[f.line,py.slice(f.start,f.end),f.text]);
  for(const wanted of [[3,'a in b and not a == 1','False'],[3,'and','or'],[3,'not ',''],[3,'==','!='],[4,'"yes"','None']])assert.ok(found.some(k=>k[0]===wanted[0]&&k[1]===wanted[1]&&k[2]===wanted[2]),JSON.stringify(wanted)+' in '+JSON.stringify(found));
  assert.ok(!found.some(k=>k[0]===5&&k[1]==='not '),'"not in" is one word');
  assert.deepEqual(faultsFor("import a from './a.js';\nexport {a};\n",'js'),[]);
});
test('every line gets its first fault before a line gets a second one, numbers last, always in the same order',()=>{
  const list=ordered(faultsFor(PAY,'js')),lines=new Set(faultsFor(PAY,'js').map(f=>f.line)).size,number=f=>/^\d+$/.test(f.text);
  assert.ok(list.some(number)&&list.slice(list.findIndex(number)).every(number));
  assert.equal(new Set(list.slice(0,lines).map(f=>f.line)).size,lines);assert.deepEqual(ordered(faultsFor(PAY,'js')),list);
});
test('good tests notice every fault; thin tests are found out; the project stays as it is',async()=>{
  const good=project({'pay.mjs':PAY,'tests/pay.test.mjs':FULL}),before=snapshot(good),left=copies();
  const a=await tryFaults({root:good,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs'],limit:30});
  assert.equal(a.pass,true,JSON.stringify(a));assert.equal(a.tried,a.total);assert.equal(a.noticed,a.tried);assert.ok(a.tried>=7);assert.deepEqual(snapshot(good),before);
  const thin=project({'pay.mjs':PAY,'tests/pay.test.mjs':THIN}),b=await tryFaults({root:thin,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs'],limit:30});
  assert.equal(b.pass,false);const row=b.unnoticed.find(u=>u.line===4&&u.fault==='the condition never holds');assert.ok(row,JSON.stringify(b.unnoticed));
  assert.equal(row.file,'pay.mjs');assert.equal(row.before,'if(amount>100)return false;');assert.equal(row.after,'if(false)return false;');assert.match(b.note,/missing test or a change without any effect/);
  assert.equal(copies(),left,'no copy stays behind');
});
test('Python programs are tried in the same way',async t=>{
  const exe=process.platform==='win32'?'python.exe':'python3';if(spawnSync(exe,['--version']).status!==0)return t.skip('no Python here');
  const dir=project({'pay.py':'def may_pay(amount, is_open):\n    if not is_open:\n        return False\n    return 0 < amount <= 100\n','dev/test_pay.py':'import os, sys, unittest\nsys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))\nimport pay\n\n\nclass T(unittest.TestCase):\n    def test_it(self):\n        self.assertTrue(pay.may_pay(100, True))\n        self.assertFalse(pay.may_pay(101, True))\n        self.assertFalse(pay.may_pay(5, False))\n'});
  const r=await tryFaults({root:dir,sources:['pay.py'],testFiles:['dev/test_pay.py'],limit:30});
  assert.ok(r.tried>=4,JSON.stringify(r));assert.ok(r.unnoticed.every(u=>u.line===4&&/0 <|1 </.test(u.after)),'only the lower limit has no test: '+JSON.stringify(r.unnoticed));assert.ok(r.unnoticed.length>=1);
});
test('it goes on where the last call ended, and the own faults of a reviewer count',async()=>{
  const dir=project({'pay.mjs':PAY,'tests/pay.test.mjs':FULL}),args={root:dir,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs']};
  const one=await tryFaults({...args,limit:3}),two=await tryFaults({...args,limit:30,offset:one.nextOffset});
  assert.equal(one.nextOffset,3);assert.equal(one.remaining,one.total-3);assert.equal(two.nextOffset,undefined);assert.equal(two.total,one.total);
  const own=await tryFaults({...args,faults:[{name:'the limit is gone',file:'pay.mjs',find:'  if(amount>100)return false;\n',replace:''}]});assert.equal(own.tried,1);assert.equal(own.noticed,1);
  await assert.rejects(tryFaults({...args,faults:[{file:'pay.mjs',find:'return',replace:''}]}),/exactly once; it is there 3 times/);
});
test('what would make the result worthless is refused or said',async()=>{
  const dir=project({'pay.mjs':PAY,'other.mjs':'export const f=a=>{if(a>1)return 1;return 2;};\n','tests/pay.test.mjs':FULL,'tests/red.test.mjs':"import test from 'node:test';test('red',()=>{throw new Error('no');});\n",'tests/full.test.mjs':''}),args={root:dir,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs']};
  fs.writeFileSync(path.join(dir,'tests/full.test.mjs'),`import ${JSON.stringify('file:///'+dir.replaceAll('\\','/')+'/pay.mjs')};\n`);
  await assert.rejects(tryFaults({...args,testFiles:['tests/full.test.mjs']}),/opens the original folder/);
  const red=await tryFaults({...args,testFiles:['tests/red.test.mjs']});assert.equal(red.pass,false);assert.equal(red.tried,0);assert.match(red.error,/already fail without a fault \(red\)/);
  const blind=await tryFaults({...args,sources:['other.mjs']});assert.deepEqual(blind.noTestUses,['other.mjs']);assert.equal(blind.pass,false);
  for(const [change,why] of [[{sources:['../x.mjs']},/not in the project folder/],[{sources:['tests/pay.test.mjs']},/not tests/],[{testFiles:[]},/testFiles/],[{root:path.parse(dir).root},/folder of the program/],[{python:'C:/Windows/System32/cmd.exe'},/python/],[{base:'before'},/base must be/]])await assert.rejects(tryFaults({...args,...change}),why);
  assert.equal(readsOriginal('x="F:\\\\a\\\\b\\\\c.py"','F:/a/b'),true);assert.equal(readsOriginal("import '../pay.mjs'",'F:/a/b'),false);
});
test('packages of the program and of a folder above it are found in the copy, and stay as they are',async()=>{
  const dir=project({'node_modules/up/package.json':'{"name":"up","type":"module","exports":"./i.js"}','node_modules/up/i.js':'export const top=100;\n','app/pay.mjs':"import {top} from 'up';\n"+PAY.replace('amount>100','amount>top'),'app/tests/pay.test.mjs':FULL}),before=snapshot(dir);
  const above=await tryFaults({root:path.join(dir,'app'),sources:['pay.mjs'],testFiles:['tests/pay.test.mjs'],limit:4});assert.equal(above.tried,4,JSON.stringify(above));
  const whole=await tryFaults({root:dir,sources:['app/pay.mjs'],testFiles:['app/tests/pay.test.mjs'],limit:4});assert.equal(whole.tried,4,JSON.stringify(whole));assert.deepEqual(snapshot(dir),before);
  fs.rmSync(path.join(dir,'node_modules'),{recursive:true});const missing=await tryFaults({root:path.join(dir,'app'),sources:['pay.mjs'],testFiles:['tests/pay.test.mjs']});assert.equal(missing.tried,0);assert.match(missing.output,/Cannot find package 'up'/);
});
test('only changed lines, measured against the version before or against Git',async()=>{
  const before=project({'pay.mjs':PAY.replace('  return amount>0;','  return true;')}),dir=project({'pay.mjs':PAY,'tests/pay.test.mjs':FULL}),args={root:dir,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs'],limit:30};
  const some=await tryFaults({...args,base:before});assert.ok(some.total>0&&some.total<(await tryFaults({...args,limit:1})).total);assert.equal(some.pass,true);
  const git=(...a)=>assert.equal(spawnSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...a]).status,0,a.join(' '));git('init','-q');git('add','.');git('commit','-qm','one');
  const none=await tryFaults({...args,base:'git'});assert.equal(none.total,0);assert.equal(none.pass,true);
  fs.writeFileSync(path.join(dir,'pay.mjs'),PAY.replace('amount>100','amount>200'));const one=await tryFaults({...args,base:'git',testFiles:['tests/pay.test.mjs']});assert.match(one.error,/already fail/);
});
test('a program that no longer ends counts as noticed',async()=>{
  const dir=project({'wait.mjs':'export function count(n){let k=0;while(true){k++;if(k>=n)return k;}}\n','tests/wait.test.mjs':"import test from 'node:test';import assert from 'node:assert/strict';import {count} from '../wait.mjs';test('counts',()=>assert.equal(count(3),3));\n"});
  const r=await tryFaults({root:dir,sources:['wait.mjs'],testFiles:['tests/wait.test.mjs'],faults:[{file:'wait.mjs',find:'k>=n',replace:'false'}],timeoutSeconds:15});assert.equal(r.noticed,1,JSON.stringify(r));
});
test('the tool is offered to reviewing roles and follows the rules for commands',async()=>{
  assert.ok(roleTools.reviewer.includes('try_faults')&&roleTools['qa-engineer'].includes('try_faults'));assert.ok(tools.some(t=>t.function.name==='try_faults'));
  const dir=project({'pay.mjs':PAY,'tests/pay.test.mjs':FULL}),args={path:dir,sources:['pay.mjs'],testFiles:['tests/pay.test.mjs'],limit:2};
  const r=await execute('try_faults',args,{workspace:dir});assert.equal(r.tried,2);assert.equal(r.path,path.resolve(dir));
  assert.match(policyCommand('try_faults',args,{workspace:dir}),/node --test .*pay\.test\.mjs/);
  assert.equal(requiresApproval({approval_rules:['shell(*node --test*)'],allow_rules:[]},'try_faults',{...args,command:policyCommand('try_faults',args,{workspace:dir})}),true);
  for(const file of ['tests/a.mjs','dev/a.test.mjs','dev/test_a.py','a_test.py'])assert.equal(isTestFile(file),true,file);for(const file of ['a.mjs','latest.py','contest.js'])assert.equal(isTestFile(file),false,file);
});
