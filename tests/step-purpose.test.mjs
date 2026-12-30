import test from 'node:test';
import assert from 'node:assert/strict';
import {stepSentence} from '../public/step-purpose.js';
import {createStepHistory,commandPurposes} from '../public/step-history.js';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';

const shell = (command,state='done') => ({tool:'exec_command',input:{command},state});
const intro = "@'\nimport fs from 'node:fs';\nimport os from 'node:os';\n".repeat(3);
const example = intro + 'tracing.startRunSpan(); tracing.chatSpan(); tracing.toolCallSpan();';
const clipped = id => ({id,tool:'exec_command',text:'exec_command('+JSON.stringify({command:example}).slice(0,120)+')',state:'done'});

test('similar scripts are described by the activity after the imports',()=>{
  assert.equal(stepSentence(shell(example)), 'Checked whether messages and actions appear under the same task');
  assert.equal(stepSentence(shell(intro+"fs.writeFileSync('runtime/tracing-probe.js',patched)")), 'Made a test copy to see what activity Nimbus records');
  assert.equal(stepSentence(shell('Remove-Item F:/Nimbus/runtime/tracing-probe.js')), 'Removed the temporary copy used for testing');
  assert.equal(stepSentence(shell('node --test tracing.test.mjs')), 'Tested how Nimbus records task activity');
  assert.equal(stepSentence(shell('git status','running')), 'Checking which files have changed');
  assert.equal(stepSentence(shell('npm test','error')), 'Couldn’t run the project checks');
  assert.equal(stepSentence(shell('Select-String -Pattern "git push" -Path file.txt')), 'Searched for references to publishing changes');
});

test('technical previews, freeform notes and failures cannot supply display text',()=>{
  for (const step of [
    {tool:'plugin_xyz',input:{query:'secret'},label:'secret',state:'done'},
    {tool:'read_file',input:{path:'F:/secret.txt'},state:'done'},
    {tool:'ask_worker',input:{task:'secret'},state:'waiting'},
    {tool:'apply_patch',input:{edits:[{path:'secret',newText:'secret'}]},state:'rejected'},
    {text:'secret',state:'skipped'},shell('unknown --arg secret')
  ]) assert.doesNotMatch(stepSentence(step),/secret|--arg|plugin_xyz|unknown/);
  assert.equal(stepSentence({...shell('git push'),state:'waiting',waitReason:'approval'}),'Waiting for approval to send the saved changes to the shared project');
});

test('one lookup handles a page of clipped steps, scoped to the original run and call', async()=>{
  let loads=0;
  const changed=[];
  const sentence=createStepHistory({load:async id=>{
    loads++;
    return {tools:[{id:id+':a',name:'exec_command',args:JSON.stringify({command:example})},
      {id:id+':b',name:'shell',args:'invalid'},
      {id:'8:b',name:'shell',args:JSON.stringify({command:'git push'})}]};
  },changed:id=>changed.push(id)});
  const before=sentence(clipped('b'),7);
  sentence(clipped('a'),7);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(changed,[7]);
  assert.equal(sentence(clipped('a'),7),stepSentence(shell(example)));
  assert.equal(sentence(clipped('b'),7),before);
  assert.equal(loads,1);
  assert.deepEqual(commandPurposes([{id:'7:x',name:'read_file',args:{command:'git push'}}]),[]);
});

test('purpose-only history excludes arguments, output and other runs',async t=>{
  const {api,database}=await sidebarFixture(t);
  database(db=>{
    const add=db.prepare("INSERT INTO tool_calls (id,run_id,name,args,state,result) VALUES (?,?,?,?,'done','private output')");
    add.run('42:a',42,'exec_command',JSON.stringify({command:example}));
    add.run('42:b',42,'read_file',JSON.stringify({path:'private file'}));
    add.run('43:a',43,'shell',JSON.stringify({command:'git push'}));
  });
  const {status,value}=await api('/api/runs/42/events?view=purposes');
  assert.equal(status,200);
  assert.deepEqual(value,{purposes:[['42:a','check whether messages and actions appear under the same task']]});
  assert.equal((await api('/api/runs/42/events')).value.tools.length,2);
});
