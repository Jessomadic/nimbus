import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// The task status line: model, tokens (with the cached part) and, for local steps, speed.
const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const pick=name=>{const start=source.indexOf('function '+name+'(');assert.ok(start>=0,name);let depth=0,i=source.indexOf('{',start);for(;i<source.length;i++){if(source[i]==='{')depth++;else if(source[i]==='}'&&--depth===0)break;}return source.slice(start,i+1);};
const fmtTok=source.match(/const fmtTok = [^\n]+/)[0];
const traceStats=new Function('esc','planLast',fmtTok+'\n'+pick('traceStats')+'\nreturn traceStats;')(s=>String(s),()=>null);
test('the status line shows tokens per second for a local step, and nothing when it is unknown',()=>{
  const html=traceStats({model:'unsloth/Qwen4-35B-A3B-GGUF',tokens:{in:493000,out:1200,cached:470000,tps:54.3}});
  assert.match(html,/493k in \(470k cached\) · 1k out/);assert.match(html,/54\.3 tok\/s/);
  assert.doesNotMatch(traceStats({model:'claude-opus-5-5',tokens:{in:1000,out:10}}),/tok\/s/);
});
const liveStats=new Function('esc',pick('liveStats')+'\nreturn liveStats;')(s=>String(s).replace(/</g,'&lt;'));
test('the live line names the model that works at this moment and what it does',()=>{
  const t={model:'Qwen4-35B-A3B-UD-Q5_K_XL-00001-of-00002',tokens:{tps:24.5}},text=live=>liveStats(t,live).replace(/<[^>]+>/g,'|').replace(/\|+/g,'|');
  assert.equal(text(null),'|Qwen4-35B-A3B-UD-Q5_K_XL|24.5 tok/s|');
  assert.equal(text({phase:'reading',model:t.model,processed:4300,total:10000,cached:1000,tps:130.4}),'|Qwen4-35B-A3B-UD-Q5_K_XL|processing input 43% · 130.4 tok/s|');
  assert.equal(text({phase:'writing',model:t.model,tokens:12,tps:23.9}),'|Qwen4-35B-A3B-UD-Q5_K_XL|writing · 23.9 tok/s|');
  assert.equal(text({phase:'searching',model:'Qwen2.5-Coder-3B-Instruct'}),'|Qwen2.5-Coder-3B-Instruct|searching a file|');
  assert.equal(text({phase:'waiting',model:t.model}),'|Qwen4-35B-A3B-UD-Q5_K_XL|waiting for its turn|');
  assert.equal(liveStats({model:'x'},{phase:'working',model:'claude-sonnet-5-5'}).replace(/<[^>]+>/g,''),'claude-sonnet-5-5','a cloud model shows no speed');
});
