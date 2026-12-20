import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {artifactDirectory} from './helpers/artifact-directory.mjs';
import {chromium, webkit} from 'playwright';

const publicRoot = new URL('../public/', import.meta.url);
const action = (tool, input, state = 'done') => ({id: tool, tool, text: `${tool}(${JSON.stringify(input).slice(0, 120)})`, state});
const body = {
  status: 'running', started: Date.now() - 50000, model: 'unsloth/Qwen4-35B-A3B-GGUF', tokens:{in:2140,out:361,tps:47.8},
  plan: {steps: [{step: 'Recover complete owner work order and milestone evidence', status: 'in_progress'}, {step: 'Review compatibility and validate the result', status: 'pending'}]},
  steps: [action('team_status', {includeRecent: true, limit: 30, runLimit: 3}), action('task_history', {runId: 344, limit: 15, maxChars: 26000}), action('tool_catalog', {query: 'read_file', details: true, limit: 5}), action('ask_worker', {to: '3', task: 'Retrieve the complete work order and canonical milestone evidence without changing project files. '.repeat(3)}), action('self_update', {action: 'status'}), action('worker_result', {runId: 353}), action('update_plan', {steps: [{step: 'Review compatibility', status: 'in_progress'}]}), action('read_file', {path: 'F:\\Nimbus\\README.md'}), action('run_checks', {runner: 'node_test'}, 'running')]
};
const bot = (id, name, template, display_group = '') => ({id, name, template, display_group, parent_bot_id: id === 1 ? null : 1, is_orchestrator: id === 1, role: 'Fixture worker', plugins: [], status: {state: 'idle'}, color: '#b39dff', effort: 'high'});
const history = id => [...Array.from({length: 38}, (_, index) => ({id: id * 1000 + index, thread: 'bot:' + id, author: index % 2 ? id : 'user', kind: 'text', body: `Earlier message ${index}: ` + 'Retained project context for this conversation. '.repeat(6), created_at: 1793210000 + index})), ...(id === 1 ? [{id: 1100, thread: 'bot:1', author: 1, kind: 'trace', run_id: 344, body: JSON.stringify(body), created_at: 1793210040}] : []), {id: id * 1000 + 200, thread: 'bot:' + id, author: id, kind: 'text', body: 'Newest message for worker ' + id, created_at: 1793210041}];
const atBottom = page => page.waitForFunction(() => { const el = document.querySelector('#thread'); return el && el.scrollHeight > el.clientHeight + 500 && el.scrollHeight - el.scrollTop - el.clientHeight <= 2; });
const settled = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

for (const [name, engine] of Object.entries({chromium, webkit})) test(name + ' activity details and asynchronous chat scrolling work on desktop and mobile without moving a reader in history', {timeout: 60000}, async () => {
  const browser = await engine.launch({headless: true});
  try {
    const artifacts = process.env.NIMBUS_CHAT_ARTIFACTS ? artifactDirectory('chat-presentation',{exportRoot:process.env.NIMBUS_CHAT_ARTIFACTS}) : null;
    for (const [width, height] of [[1280, 900], [390, 844], [320, 568]]) {
      const page = await browser.newPage({viewport: {width, height}, isMobile: width <= 760, hasTouch: width <= 760, serviceWorkers: 'block'});
      page.setDefaultTimeout(7000);
      const errors = [], mutations = [], reads = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        window.EventSource = class extends EventTarget {
          constructor() { super(); window.nimbusTestEvents = this; }
          close() {}
        };
      });
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      let respond;
      const histories = {1: history(1), 2: history(2), 3: history(3)};
      histories[2].push({id:2201,thread:'bot:2',author:2,kind:'trace',run_id:301,body:JSON.stringify(body),created_at:1793210042});
      const state = {bots: [bot(1, 'Orchestrator', 'orchestrator'), bot(2, 'Builder', 'builder', 'engineering'), bot(3, 'Knowledge Curator', 'knowledge-curator', 'research')], rooms: [], last: {}, routines: [], upNext: [], learned: [], approvals: [], computers: [], usage: {}, settings: {}};
      state.bots[0].status.state='working';
      await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.hostname !== 'nimbus.test') return route.abort();
        if (url.pathname.startsWith('/api/')) {
          if (url.pathname === '/api/questions/17/answer' && respond) return respond(route);
          if (request.method() !== 'GET') mutations.push(url.pathname);
          reads.push(url.pathname);
          if (url.pathname === '/api/runs/344/events' && url.searchParams.get('view') === 'purposes') return route.fulfill({json:{tools:[
            {id:'344:script',name:'exec_command',args:JSON.stringify({command:"import fs from 'node:fs'; tracing.startRunSpan(); tracing.chatSpan(); tracing.toolCallSpan();"})}
          ]}});
          if (url.pathname === '/api/runs/301') return route.fulfill({json:{status:'interrupted',ended_at:1793210050}});
          const thread = decodeURIComponent(url.pathname).match(/^\/api\/threads\/bot:(\d+)\/messages$/);
          if (thread) { await gate; return route.fulfill({json: histories[thread[1]]}); }
          return route.fulfill({json: url.pathname === '/api/state' ? state : url.pathname === '/api/run-owners' ? (url.searchParams.get('ids').split(',').includes('353') ? {353: 3} : {}) : {}});
        }
        try {
          const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1), data = await readFile(new URL(file, publicRoot));
          return route.fulfill({body: data, contentType: ({html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp'})[file.split('.').at(-1)] || 'application/octet-stream'});
        } catch { return route.fulfill({status: 404, body: 'Not found'}); }
      });
      await page.goto('http://nimbus.test/#bot:1');
      await page.getByText('Loading…', {exact: true}).waitFor();
      release();
      await page.getByText('Newest message for worker 1', {exact: true}).waitFor();
      await atBottom(page);
      const progress = page.locator('.trace');
      assert.equal(await progress.locator('.progress-heading strong').innerText(), 'Running checks');
      assert.equal(await progress.locator('.milestones li').count(), 2);
      assert.equal(await progress.locator('.step').count(), 0);
      assert.doesNotMatch(await progress.innerText(), /task_history|worker:|tokens|README/);
      const stats=progress.locator('.assignment-stats');
      assert.match(await stats.innerText(),/Qwen4-35B-A3B/);
      assert.match(await stats.innerText(),/47.8 tok\/s/);
      assert.equal(await stats.locator('.assignment-percent').innerText(),'0% done');
      const original=histories[1].find(row=>row.kind==='trace');
      const updateProgress=async value=>page.evaluate(m=>window.nimbusTestEvents.dispatchEvent(new MessageEvent('message_update',{data:JSON.stringify(m)})),{...original,body:JSON.stringify(value)});
      const plan={steps:['Review the request','Find the cause','Update the chat','Test the changes','Share the results'].map((step,i)=>({step,status:i<3?'completed':i===3?'in_progress':'pending'}))};
      await updateProgress({...body,plan});
      assert.equal(await stats.locator('.assignment-percent').innerText(),'60% done');
      assert.equal(await progress.locator('progress').getAttribute('value'),'60');
      assert.equal(await stats.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      if (artifacts) await progress.screenshot({path: artifacts + '/completion-' + name + '-' + width + '.png'});
      await updateProgress({...body,plan:null,model:'very-long-name-'.repeat(10)});
      assert.match(await stats.innerText(),/No estimate/);
      assert.equal(await stats.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      assert.equal(await progress.locator('progress').count(),0);
      await updateProgress({...body,status:'done'});
      assert.equal(await stats.locator('.assignment-percent').innerText(),'100% done');
      await updateProgress(body);
      if (artifacts) await progress.screenshot({path: artifacts + '/progress-' + name + '-' + width + '.png'});
      await progress.getByRole('button', {name:'Details'}).click();
      const summaries = page.locator('.step-purpose');
      assert.match(await summaries.nth(0).innerText(), /Checked how the team is progressing/);
      assert.match(await summaries.nth(1).innerText(), /Reviewed earlier work on this task/);
      assert.match(await summaries.nth(3).innerText(), /Assigned part of the task to a teammate/);
      await page.waitForFunction(() => [...document.querySelectorAll('.trace-worker')].filter(el => el.textContent.includes('Knowledge Curator')).length === 2);
      assert.doesNotMatch(await summaries.allInnerTexts().then(text => text.join('\n')), /task_history\(|maxChars|runLimit/);
      assert.equal(await page.locator('.trace .mark.done').count(), 8);
      assert.equal(await page.locator('.trace .mark.running').count(), 1);
      assert.equal(await page.locator('.task-plan li').count(), 2);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (artifacts) await page.locator('.trace').screenshot({path: artifacts + '/activity-' + name + '-' + width + '.png'});
      const retainedTrace = histories[1].find(row => row.kind === 'trace');
      const hostileBody = structuredClone(body);
      hostileBody.steps[7] = action('read_file', {path: '<img src=x onerror="window.traceInjected=true">'});
      await page.evaluate(message => window.nimbusTestEvents.dispatchEvent(new MessageEvent('message_update', {data: JSON.stringify(message)})), {...retainedTrace, body: JSON.stringify(hostileBody)});
      assert.equal(await summaries.nth(7).innerText(), 'Reviewed the project files');
      assert.equal(await page.locator('.trace img').count(), 0);
      assert.equal(await page.evaluate(() => !!window.traceInjected), false);
      await page.evaluate(message => window.nimbusTestEvents.dispatchEvent(new MessageEvent('message_update', {data: JSON.stringify(message)})), retainedTrace);
      const details = page.locator('.task-plan');
      await details.locator('summary').focus();
      await page.keyboard.press('Enter');
      await details.locator('ol').waitFor({state: 'visible'});
      assert.match(await details.innerText(), /Review the original request/);
      await settled(page);
      await page.evaluate(message => window.nimbusTestEvents.dispatchEvent(new MessageEvent('message_update', {data: JSON.stringify(message)})), retainedTrace);
      assert.equal(await details.getAttribute('open'), '');
      await details.locator('summary').focus();
      await page.keyboard.press('Enter');
      const scripted = {...body, lastThought:'node --test private.js', plan:{explanation:'Get-Content secret',steps:[{step:'Run node --test private.js'}]},steps:[
        {...action('exec_command',{command:"@' import fs from 'node:fs';" + ' '.repeat(200)}),id:'script',label:'Running a command: import fs'},
        action('shell',{command:'git status'}),
        action('code_search',{query:'__resetTracingStateForTests|flushSpans'})
      ]};
      await page.evaluate(message => window.nimbusTestEvents.dispatchEvent(new MessageEvent('message_update', {data: JSON.stringify(message)})), {...retainedTrace,body:JSON.stringify(scripted)});
      await progress.getByText('Checked whether messages and actions appear under the same task').waitFor();
      assert.match(await progress.innerText(), /Checked which files have changed/);
      assert.doesNotMatch(await progress.textContent(), /Get-Content|node:fs|import fs|git status|private.js|resetTracing|flushSpans|Running a command/);
      assert.equal(await progress.locator('pre, .trace-call').count(),0);
      const mark=await progress.locator('.mark').first().boundingBox();
      const line=await summaries.first().boundingBox();
      assert.ok(Math.abs(mark.y-line.y)<6, 'step marks align with their own text');
      await page.evaluate(message => window.nimbusTestEvents.dispatchEvent(new MessageEvent('message_update', {data: JSON.stringify(message)})), retainedTrace);
      await page.locator('#thread').evaluate(el => { el.scrollTop = el.scrollHeight; });
      await settled(page);
      // Simulate an attachment taking its final size after the first render.
      await page.locator('.thread-inner > .msg').last().evaluate(el => { el.style.minHeight = '440px'; });
      await atBottom(page);
      await page.locator('#thread').evaluate(el => { el.scrollTop = 450; });
      await settled(page);
      const readerTop = await page.locator('#thread').evaluate(el => el.scrollTop);
      const next = {id: 1400, thread: 'bot:1', author: 1, kind: 'text', body: 'Another live progress update', created_at: 1793210042};
      histories[1].push(next);
      await page.evaluate(message => window.nimbusTestEvents.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(message)})), next);
      await settled(page);
      assert.ok(Math.abs(await page.locator('#thread').evaluate(el => el.scrollTop) - readerTop) < 2, 'live update preserves the reader position');
      histories[1].push({id: 1401, thread: 'bot:1', author: 1, kind: 'text', body: 'History refreshed after reconnect', created_at: 1793210043});
      await page.evaluate(() => window.nimbusTestEvents.dispatchEvent(new MessageEvent('hello', {data: JSON.stringify({seq: 'fixture:9'})})));
      await page.getByText('History refreshed after reconnect', {exact: true}).waitFor({state: 'attached'});
      await settled(page);
      assert.ok(Math.abs(await page.locator('#thread').evaluate(el => el.scrollTop) - readerTop) < 2, 'reconnect preserves the reader position');
      for (const id of [2, 1]) {
        await page.evaluate(id => { location.hash = 'bot:' + id; }, id);
        await page.getByText('Newest message for worker ' + id, {exact: true}).waitFor({state: 'attached'});
        if (id === 2) {
          await page.getByText('Interrupted',{exact:true}).waitFor();
          assert.equal(await page.locator('[data-stop]').count(),0);
        }
        await atBottom(page);
      }
      if (artifacts) await page.screenshot({path: artifacts + '/chat-bottom-' + name + '-' + width + '.png'});
      // A long, changing trace is bounded even when its history is open.
      const emit = (event,message) => page.evaluate(([type,m]) => window.nimbusTestEvents.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(m)})),[event,message]);
      const long = {...body,steps:Array.from({length:1060},(_,i) => ({...action('read_file',{path:'file-'+i+'.txt'}),id:i}))};
      await emit('message_update',{...retainedTrace,body:JSON.stringify(long)});
      const toggle = progress.locator('[data-trace-toggle]');
      if(await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
      assert.equal(await progress.locator('.step').count(),12);
      await progress.getByRole('button',{name:'Earlier'}).click();
      const pageRange = await progress.locator('.trace-pages span').innerText();
      assert.equal(pageRange,'1037–1048 of 1060');
      long.steps.push(action('write_file',{path:'new.txt'}));
      await emit('message_update',{...retainedTrace,body:JSON.stringify(long)});
      assert.equal(await progress.locator('.trace-pages span').innerText(),'1037–1048 of 1061');
      await toggle.click();
      assert.equal(await progress.locator('.step').count(),0);
      await page.locator('[data-latest]').evaluate(el=>el.click());
      await atBottom(page);

      // Two questions keep the first one away from the bottom, as can happen
      // when several workers ask for input in the same thread.
      const question = {questionId:17,status:'pending',audience:'human',version:1,questions:[{question:'Where should the report go?',options:['Shared folder','Desktop']}]};
      const card = {...next,id:1410,kind:'question',body:JSON.stringify(question)};
      await emit('message',card);
      const other = {...question,questionId:18,questions:[{question:'Choose a day',options:['Monday','Tuesday'],context:'Additional information. '.repeat(220)}]};
      await emit('message',{...card,id:1411,body:JSON.stringify(other)});
      const first = page.locator('[data-question-id="17"]');
      await first.getByRole('radio',{name:/Shared folder/}).check();
      const send = first.locator('[data-answer-question]');
      respond = route => route.fulfill({status:409,json:{error:'Please retry'}});
      await send.click();
      await first.getByText('Please retry').waitFor();
      await settled(page);
      assert.equal(await page.locator('[data-latest]').isVisible(),true,'a failed answer stays in place');
      const answered = {...question,status:'answered',version:2,answers:['Shared folder'],answerActor:{kind:'human',principal:'owner'}};
      respond = async route => {
        await emit('message_update',{...card,body:JSON.stringify(answered)});
        await route.fulfill({json:{ok:true}});
      };
      await send.click();
      await atBottom(page);
      await emit('message_update',{...card,id:1411,body:JSON.stringify({...answered,questionId:18})});
      await emit('message_update',{...retainedTrace,body:JSON.stringify(body)});
      await atBottom(page);
      const box = await progress.boundingBox();
      const answerBox = await first.boundingBox();
      assert.ok(box.y >= answerBox.y + answerBox.height - 1,'live progress follows the answered question');
      await page.locator('#thread').evaluate(el=>{el.scrollTop=230;});
      await page.locator('[data-latest]').waitFor();
      await emit('message_update',{...retainedTrace,body:JSON.stringify(long)});
      await settled(page);
      assert.ok(Math.abs(await page.locator('#thread').evaluate(el=>el.scrollTop)-230)<2);
      await page.locator('[data-latest]').click();
      await atBottom(page);
      assert.equal(reads.filter(path => path === '/api/run-owners').length, 1, 'worker lookup remains deduplicated and batched');
      assert.deepEqual(reads.filter(path => path.startsWith('/api/runs/')), ['/api/runs/344/events','/api/runs/301'], 'one truncated script lookup and one stale run check');
      assert.deepEqual(mutations, []);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});
