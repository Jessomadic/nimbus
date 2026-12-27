import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {recentStatusCache} from '../runtime/recent-status.js';

test('slow provider status: the first read waits, later reads answer at once and refresh in the background',async()=>{
  let clock=0,reads=0,fail=false,release;
  const cache=recentStatusCache({ttlMs:1000,now:()=>clock});
  const read=()=>{reads++;if(fail)return Promise.reject(new Error('codex down'));return new Promise(r=>{release=()=>r('v'+reads);});};
  const tick=()=>new Promise(r=>setImmediate(r));
  const first=cache.get('cloud',read);await tick();release();assert.equal(await first,'v1');
  clock=500;assert.equal(await cache.get('cloud',read),'v1');assert.equal(reads,1,'fresh answers are reused');
  clock=1500;assert.equal(await cache.get('cloud',read),'v1','a stale answer is returned at once');
  assert.equal(await cache.get('cloud',read),'v1');assert.equal(reads,2,'one background refresh at a time');
  release();await tick();
  assert.equal(await cache.get('cloud',read),'v2','the refresh replaces the answer');
  clock=3000;fail=true;assert.equal(await cache.get('cloud',read),'v2');await new Promise(r=>setImmediate(r));
  assert.equal(await cache.get('cloud',read),'v2','a failed refresh keeps the last answer');
  cache.clear();fail=false;const after=cache.get('cloud',read);await tick();release();assert.equal(await after,'v'+reads,'clear() makes the next read wait for a new answer');
  await assert.rejects(recentStatusCache().get('x',()=>Promise.reject(new Error('first read fails'))),/first read fails/);
});

test('the task list never reads columns stored after the checkpoint',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nimbus-tasks-'));
  process.env.NIMBUS_DATA=path.join(dir,'data');process.env.NIMBUS_CONFIG=path.join(dir,'config.json');
  const {q}=await import('../db.js');
  const columns=q('PRAGMA table_info(runs)').all().map(c=>c.name),after=columns.slice(columns.indexOf('checkpoint'));
  assert.ok(columns.indexOf('checkpoint')>0);
  const source=fs.readFileSync(new URL('../runtime/http.js',import.meta.url),'utf8');
  const select=source.match(/route\('GET','\/api\/tasks',[^\n]*?SELECT ([^']+) FROM runs/)[1].split(',').map(s=>s.trim());
  assert.deepEqual(select.filter(c=>after.includes(c)),[],'each column after checkpoint walks megabytes of overflow pages per task');
});

test('settings opens before the provider status arrives, and the Unsloth model is picked from a list',async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.hostname==='settings.test'&&u.pathname==='/runtime.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(new URL('../public/runtime.js',import.meta.url),'utf8')});
      if(u.hostname==='settings.test'&&u.pathname==='/voice-ui.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(new URL('../public/voice-ui.js',import.meta.url),'utf8')});
      if(u.hostname==='settings.test'&&u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<main></main>'});
      return route.abort();
    });
    await page.goto('http://settings.test');
    const open=async runtime=>page.evaluate(async runtime=>{
      const {createRuntimeUI}=await import('/runtime.js');
      window.puts=[];window.runtime=runtime;
      const config={workers:{maxConcurrent:4,permissionMode:'rules'},local:{enabled:true,baseUrl:'http://127.0.0.1:8888/v1',model:'saved/model-GGUF'},cloud:{maxConcurrent:2},claude:{maxConcurrent:2},billing:{allowPaidUsage:false},context:{},browser:{headless:true}};
      const ui=createRuntimeUI({
        api:async(url,o={})=>{
          if(o.method){window.puts.push([url,o.body]);return config;}
          if(url==='/api/runtime/config')return structuredClone(config);
          if(url==='/api/settings')return {};
          if(url==='/api/runtime')return new Promise((resolve,reject)=>{window.answerRuntime=resolve;window.failRuntime=reject;});
          return new Promise(()=>{});
        },
        esc:s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),
        modal:html=>{document.querySelector('main').innerHTML=html;return document.querySelector('main');},closeModal:()=>{},toast:()=>{},refreshState:async()=>{}
      });
      await Promise.race([ui.settings(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('settings did not open while /api/runtime was pending')),3000))]);
    },runtime);
    await open();
    // /api/runtime is still pending: the window is already usable.
    const model=page.locator('#rt-model');
    assert.equal(await model.evaluate(e=>e.tagName),'SELECT');
    assert.equal(await model.inputValue(),'saved/model-GGUF');
    assert.match(await page.locator('[data-local-models]').textContent(),/Loading the models/);
    await page.evaluate(()=>window.answerRuntime({cloud:{ok:true,subscription:true,plan:'plus',tiers:['luna']},claude:{plan:'pro',allowedTiers:['claude-sonnet'],excludedTiers:[]},
      local:{ok:true,models:[{id:'unsloth/Qwen3-27B-GGUF:UD-Q4_K_M',loaded:false},{id:'lmstudio-community/gemma-4-E4B-it-GGUF',loaded:true}]}}));
    await page.waitForFunction(()=>document.querySelectorAll('#rt-model option').length===3);
    const options=await model.locator('option').evaluateAll(o=>o.map(x=>[x.value,x.textContent]));
    assert.deepEqual(options.map(o=>o[0]),['saved/model-GGUF','lmstudio-community/gemma-4-E4B-it-GGUF','unsloth/Qwen3-27B-GGUF:UD-Q4_K_M'],'saved model kept, loaded model next');
    assert.match(options[0][1],/not listed/);assert.match(options[1][1],/loaded/);
    assert.equal(await model.inputValue(),'saved/model-GGUF');
    assert.match(await page.locator('[data-local-models]').textContent(),/2 models in Unsloth/);
    assert.match(await page.locator('[data-openai-info]').textContent(),/ChatGPT Plus/);
    assert.equal(await page.locator('[data-login]').textContent(),'Sign in again');
    assert.match(await page.locator('[data-claude-plan]').textContent(),/Plan: Pro/);
    await model.selectOption('unsloth/Qwen3-27B-GGUF:UD-Q4_K_M');
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.waitForFunction(()=>window.puts.some(p=>p[0]==='/api/runtime/config'));
    const saved=await page.evaluate(()=>window.puts.find(p=>p[0]==='/api/runtime/config')[1]);
    assert.equal(saved.local.model,'unsloth/Qwen3-27B-GGUF:UD-Q4_K_M');
    // Unsloth unreachable: the saved model stays selectable and the reason is shown.
    await open();
    await page.evaluate(()=>window.answerRuntime({local:{ok:false,models:[],error:'not running at 127.0.0.1:8888'}}));
    await page.waitForFunction(()=>/not running/.test(document.querySelector('[data-local-models]').textContent));
    assert.equal(await model.inputValue(),'saved/model-GGUF');
    await open();
    await page.evaluate(()=>window.failRuntime(new Error('timed out')));
    await page.waitForFunction(()=>/Could not list/.test(document.querySelector('[data-local-models]').textContent));
    assert.equal(await page.locator('[data-openai-status]').textContent(),'Status unavailable.');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
