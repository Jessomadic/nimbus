import test from 'node:test';
import assert from 'node:assert/strict';
import {CATEGORIES,actionCategory,routeAction,questionKey,LONG_TEXT} from '../runtime/action-category.js';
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
  assert.deepEqual(route(),{model:'fast',category:'read',reason:'long_text',question});
  for(const path of ['C:/logs/run.log','C:/notes/plan.md','C:/data/receipt.json'])assert.equal(route({result:{...result,path}}).model,'fast');
});
test('every other case stays with the main model and says why',()=>{
  const reason=(expected,extra)=>{const got=route(extra);assert.equal(got.model,'main',expected);assert.equal(got.reason,expected);};
  reason('off',{enabled:false});
  reason('short',{result:{...result,content:'x'.repeat(LONG_TEXT-1)}});
  reason('page',{args:{question,offset:0}});reason('page',{args:{question,limit:4000}});
  reason('full',{args:{question,full:true}});
  for(const args of [{},{question:'  '},{question:7}])reason('no_question',{args});
  reason('no_text',{result:{error:'missing'}});reason('no_text',{result:null});reason('no_text',{result:{...result,truncated:true}});
  reason('review_task',{exact:true});
  reason('required_output',{mustReadWhole:['c:/SRC/module.js']});
  reason('asked_again',{asked:[questionKey(result,question)]});
  assert.equal(route({asked:[questionKey({...result,sha256:'b'.repeat(64)},question)]}).model,'fast','a changed file is read again');
  reason('category',{name:'exec_command'});reason('category',{name:'apply_patch'});reason('no_reader',{name:'code_search'});
});
