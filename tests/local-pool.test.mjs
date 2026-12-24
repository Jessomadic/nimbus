import test from 'node:test';
import assert from 'node:assert/strict';
import {splitPassages,rankByWords,readPassages,exactNames,withFileQuestion,poolQueues} from '../runtime/local-pool.js';
import {defaults,validateConfig} from '../runtime/config.js';
import {redact} from '../redact.js';

const c=structuredClone(defaults);c.local.fast={enabled:true,model:'code',port:18890};
const getConfig=()=>c,question='Where is the upload retry limit?';
const lines=Array.from({length:400},(_,i)=>i===299?'const attempts = 7;':i===20?'// upload retry limit: see below':'some other line '+i);
const content=lines.join('\r\n'),result={path:'C:/src/up.js',content,bytes:Buffer.byteLength(content),sha256:'a'.repeat(64)};
const reply=(yes,no=1-yes)=>({ok:true,json:async()=>({usage:{prompt_tokens:300,completion_tokens:1},choices:[{logprobs:{content:[{top_logprobs:[{token:' Yes',logprob:Math.log(yes)},{token:'no',logprob:Math.log(no)}]}]}}]})});
const run=(request,extra={})=>readPassages({c,getConfig,question,result,request,...extra});
const finds=async(_target,_route,{body})=>reply(body.messages[1].content.includes('attempts = 7')?0.9:0.1);

test('passages cover every character once, with correct lines, also for overlong lines and emoji',()=>{
  for(const text of [content,'','one','a\n','\n\n\n','x'.repeat(5000)+'\nend\n','a\n'+'😀'.repeat(3000)+'\nlast',('word '.repeat(100)+'\n').repeat(30)]){
    const parts=splitPassages(text);
    assert.equal(parts.map(p=>text.slice(p.start,p.end)).join(''),text);
    for(const p of parts){
      assert.equal(text.slice(0,p.start).split('\n').length,p.from);
      assert.equal(text.slice(0,p.end).replace(/\n$/,'').split('\n').length,p.to);
      assert.ok(p.end-p.start<=2400);assert.ok(text.slice(p.start,p.end).isWellFormed());
    }
  }
});
test('the model sees exact original lines with working offsets, not the words of the small model',async()=>{
  const seen=[];
  const {view,stats}=await run(async(target,route,options)=>{seen.push({target,route,body:options.body});return finds(target,route,options);});
  assert.equal(seen.length,splitPassages(content).length);assert.equal(stats.read,seen.length);assert.equal(stats.tokens,301*seen.length);
  assert.equal(seen[0].target.local.baseUrl,'http://127.0.0.1:18890/v1');assert.match(seen[0].target.local.tokenDpapiFile,/pool-fast\.token$/);
  assert.equal(seen[0].body.tools,undefined);
  const texts=view.passages.map(p=>p.text).join('');
  assert.match(texts,/attempts = 7;\r\n/,'found by the small model');assert.match(texts,/see below/,'found by its words');
  for(const p of view.passages){
    assert.equal(content.slice(p.offset,p.offset+p.text.length),p.text);
    const [from,to]=p.lines.split('-').map(Number);assert.equal(p.text.replace(/\r\n$/,''),lines.slice(from-1,to).join('\r\n'));
  }
  assert.equal(view.content,undefined);assert.equal(view.sha256,result.sha256);assert.equal(view.totalLines,400);
  assert.equal(view.partial,true);assert.equal(view.reader.verified,false);assert.equal(result.content,content);
});
test('no offsets are given when redaction moved the text',async()=>{
  const {view}=await run(finds,{result:{...result,bytes:result.bytes+5}});
  assert.ok(view.passages.length&&view.passages.every(p=>p.offset===undefined));
});
test('each failure asks for the ordinary read and frees the queue',async()=>{
  const reason=async(expected,request,extra)=>{const got=await run(request,extra);assert.equal(got.view,undefined);assert.equal(got.reason,expected);assert.equal(poolQueues().fast.active,0);return got;};
  await reason('reader_down',async()=>{throw new Error('offline');});
  await reason('reader_unusable',async()=>({ok:false}));
  await reason('reader_unusable',async()=>({ok:true,json:async()=>({choices:[{message:{content:'yes'}}]})}));
  await reason('reader_unusable',async()=>({ok:true,json:async()=>({choices:[{logprobs:{content:[{top_logprobs:[{token:'maybe',logprob:0}]}]}}]})}));
  let calls=0;await reason('off',async()=>{calls++;return reply(0.9);},{getConfig:()=>({local:{enabled:false}})});assert.equal(calls,0);
  let asked=0;await reason('off',async()=>{asked++;return reply(0.9);},{getConfig:()=>asked<2?c:{local:{enabled:false}}});assert.equal(asked,2);
});
const hang=(_target,_route,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
test('it stops on a standstill, not on total time',async t=>{
  // AbortSignal.timeout does not keep the process alive on its own.
  const alive=setInterval(()=>{},50);t.after(()=>clearInterval(alive));
  assert.equal((await run(hang,{stallMs:40})).reason,'reader_stalled');
  const slow=async(...args)=>{await new Promise(r=>setTimeout(r,30));return finds(...args);};
  const got=await run(slow,{stallMs:150});assert.ok(got.view);assert.ok(got.stats.ms>150,'longer in total than one standstill limit');
});
test('stopping the task stops the reading',async()=>{
  await assert.rejects(run(finds,{signal:AbortSignal.abort()}),/abort/i);
  const stop=new AbortController();setTimeout(()=>stop.abort(new Error('owner stopped')),20);
  await assert.rejects(run(hang,{signal:stop.signal}),/owner stopped/);assert.equal(poolQueues().fast.active,0);
});
test('local workers must say what they need; others keep the original tool',()=>{
  const tools=[{function:{name:'read_file',parameters:{properties:{path:{type:'string'},offset:{type:'integer'}},required:['path']}}},{function:{name:'shell'}},{function:{name:'shared_note',description:'Notes.',parameters:{properties:{key:{type:'string'}},required:['key']}}}];
  const changed=withFileQuestion(tools,c);
  assert.deepEqual(changed[0].function.parameters.required,['path','question']);assert.ok(changed[0].function.parameters.properties.full);
  assert.equal(changed[1],tools[1]);assert.ok(changed[2].function.parameters.properties.question&&changed[2].function.parameters.properties.full);assert.deepEqual(changed[2].function.parameters.required,['key'],'writing a note needs no question');assert.deepEqual(tools[0].function.parameters.required,['path']);
  assert.equal(withFileQuestion(tools,{local:{enabled:true}}),tools);
});
test('word matching prefers rare words and ignores common ones',()=>{
  const text=('the file has code\n'.repeat(60)+'throttle here\n'+'the file has code\n'.repeat(60)),parts=splitPassages(text);
  const best=rankByWords(text,parts,'Where is the throttled file code?');
  assert.match(text.slice(best[0].start,best[0].end),/throttle/);assert.equal(best.length,1);
});
test('the fast model cannot share the port of the main one',()=>{
  assert.throws(()=>validateConfig({...c,local:{...c.local,fast:{...c.local.fast,port:8888}}}),/fast model/);
});
test('the five passages the small model is surest of reach the main model',async()=>{
  const text=Array.from({length:900},(_,i)=>i%100===50?'candidate '+(i-50)/100:'some other line '+i).join('\n');
  const {view}=await run(async(_target,_route,{body})=>{const n=/candidate (\d)/.exec(body.messages[1].content);return reply(n?0.9-Number(n[1])/20:0.05);},
    {question:'zzz',result:{path:'C:/src/many.js',content:text,bytes:Buffer.byteLength(text),sha256:'c'.repeat(64)}});
  assert.deepEqual([...view.passages.map(p=>p.text).join('').matchAll(/candidate (\d)/g)].map(m=>m[1]),['0','1','2','3','4']);
});
const many=Array.from({length:1600},(_,i)=>i%100===50?'candidate '+(i-50)/100+';':'some other line '+i).join('\n');
const byNumber=async(_target,_route,{body})=>{const n=/candidate (\d+)/.exec(body.messages[1].content);return reply(n?0.9-Number(n[1])/20:0.05);};
const ask=(text,extra)=>run(byNumber,{question:'zzz',result:{path:'C:/src/many.js',content:text,bytes:Buffer.byteLength(text),sha256:'c'.repeat(64)},...extra});
const found=view=>[...view.passages.map(p=>p.text).join('').matchAll(/candidate (\d+)/g)].map(m=>Number(m[1]));
test('asking again gives the next best passages, and says when none are left',async()=>{
  assert.deepEqual(found((await ask(many)).view),[0,1,2,3,4]);
  const second=(await ask(many,{round:1})).view;assert.deepEqual(found(second),[5,6,7,8,9]);assert.match(second.reader.note,/next best/);
  assert.equal((await ask(many,{round:50})).reason,'all_shown');
});
test('an unsure reader still shows its best passages and says that it is unsure',async()=>{
  const {view,stats}=await run(async(_target,_route,{body})=>reply(body.messages[1].content.includes('attempts = 7')?0.3:0.1));
  assert.match(view.passages.map(p=>p.text).join(''),/attempts = 7/);assert.equal(view.reader.sure,false);assert.match(view.reader.note,/not sure/);assert.equal(stats.best,0.3);
  assert.equal((await run(finds)).view.reader.sure,true);
});
test('a text that is too long is not offered whole',async()=>{
  assert.doesNotMatch((await run(finds,{fits:false})).view.reader.note,/full:true/);assert.match((await run(finds)).view.reader.note,/full:true/);
});
test('names in the question are searched in the whole file, so absence is proven and no place is missed',async()=>{
  const text='const allowDisclosures = 1;\nx.Click();\n'+'filler\n'.repeat(3)+'allowdisclosures && x.click()\n';
  assert.deepEqual(exactNames(text,'Is "allowDisclosures" used, or ".click(", or `Show all payments`?'),
    [{name:'allowDisclosures',count:2,lines:'1,6'},{name:'.click(',count:2,lines:'2,6'},{name:'Show all payments',count:0}]);
  assert.deepEqual(exactNames(text,'Where do allowDisclosures, retry_limit and store.list occur, e.g. in a test?').map(n=>n.name+' '+n.count),['allowDisclosures 2','retry_limit 0','store.list 0']);
  assert.deepEqual(exactNames('test("clicks the \'Show all\' button")\nclicks "Show all" once','The test "clicks \\"Show all\\" once"?'),[{name:'clicks "Show all" once',count:1,lines:'2'}],'a quote inside a quote');
  assert.equal(exactNames(text,'Is the 5" filler there?'),null,'half a quote is never called absent');
  assert.equal(exactNames(text,"Where is the file's limit set, and what's its value?"),null,'an apostrophe is not a quote');
  assert.match(exactNames('hit\n'.repeat(40),'"hit"')[0].lines,/^1,2,.*,30,\.\.\.$/);
  const {view}=await run(finds,{question:'Is "nowhereAtAll" there, and where is "attempts = 7"?'});
  assert.deepEqual(view.exactSearch.names,[{name:'nowhereAtAll',count:0},{name:'attempts = 7',count:1,lines:'300'}]);assert.match(view.reader.note,/only exactSearch proves/);
  const plain=(await run(finds)).view;assert.equal(plain.exactSearch,undefined);assert.match(plain.reader.note,/in quotes/);
});
test('a name that redaction may have hidden is never reported as nowhere in the file',async()=>{
  const raw=content.replace('some other line 40\r\n','const token = readOwnerToken(file);\r\n'),shown=redact(raw);
  assert.ok(!shown.includes('readOwnerToken')&&shown.includes('[REDACTED]'),'redaction hides ordinary code');
  const ask={question:'Is "readOwnerToken" called?'},{view}=await run(finds,{...ask,result:{...result,content:shown,bytes:Buffer.byteLength(raw)}});
  assert.equal(view.exactSearch.names[0].count,0);assert.match(view.exactSearch.note,/on 1 line \(41\).*only that the name is not in the visible text/);
  assert.doesNotMatch(view.exactSearch.note+view.reader.note,/nowhere in the file|only exactSearch proves/);
  assert.match((await run(finds,ask)).view.exactSearch.note,/nowhere in the file/,'nothing hidden');
});
