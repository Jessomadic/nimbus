import {createVoiceUI} from './voice-ui.js';
export function createRuntimeUI(ctx) {
  const { api, esc, modal, closeModal, toast, bot, avatar, S, openThread, refreshState } = ctx;
  const CLOSE='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const fmt=n=>Number(n||0).toLocaleString();
  const statusLabels={waiting_tool:'Waiting for a new tool',waiting_input:'Waiting for your answer',needs_review:'Needs review',queued:'Queued',designing:'Designing',building:'Building',testing:'Testing',reviewing:'Reviewing',validating:'Validating',deploying:'Applying update',ready:'Ready',blocked:'Blocked',cancelled:'Cancelled'};
  const status=s=>`<span class="task-status ${esc(s)}">${esc(statusLabels[s]||String(s).replaceAll('_',' '))}</span>`;
  const requestPhases=[['designing','Design'],['building','Build'],['testing','Test'],['reviewing','Review'],['validating','Validate'],['deploying','Apply']];
  const phaseAliases={design:'designing',architect:'designing',build:'building',builder:'building',test:'testing',qa:'testing','qa-engineer':'testing',review:'reviewing',reviewer:'reviewing',validate:'validating',validation:'validating',deploy:'deploying',deployment:'deploying',applying:'deploying'};
  const requestArray=response=>Array.isArray(response?.requests)?response.requests:[];
  const positiveId=value=>Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
  const stageRole=role=>({'architect':'Architect','builder':'Builder','qa-engineer':'QA Engineer','reviewer':'Reviewer','security-reviewer':'Security Reviewer'}[String(role)]||String(role||'Worker').replaceAll('_',' ').replaceAll('-',' '));
  const phaseKey=value=>{const key=String(value||'').toLowerCase().replaceAll(' ','-');return phaseAliases[key]||key;};
  const terminalRequest=request=>['ready','cancelled'].includes(request.status);
  const requestNeedsAttention=request=>['blocked','needs_review'].includes(request.status);
  const taskStatus=(run,requests=run.toolRequests||[])=>run.status==='done'&&requests.some(request=>requestNeedsAttention(request)&&request.stages?.some(stage=>Number(stage.runId||stage.run_id)===Number(run.id)))?'<span class="task-status blocked">Worker finished · Build needs attention</span>':status(run.status);
  function replaceProgress(target,markup) {
    const active=document.activeElement,attribute=target.contains(active)?['data-tool-request','data-stage-task','data-task','data-group','data-chat'].find(name=>active.hasAttribute?.(name)):null,value=attribute?active.getAttribute(attribute):null;
    target.innerHTML=markup;
    if(attribute)[...target.querySelectorAll('button')].find(button=>button.getAttribute(attribute)===value)?.focus({preventScroll:true});
  }
  function requestCard(request,{compact=false,detail=false}={}) {
    const id=String(request.id),stages=Array.isArray(request.stages)?request.stages:[],attention=requestNeedsAttention(request),current=phaseKey(attention?(request.error_metadata?.phase||request.error_metadata?.stage||request.phase||request.status):(request.phase||request.status));
    const completed=new Set(stages.filter(stage=>stage.status==='done').map(stage=>phaseKey(stage.phase||stage.role)));
    if(request.validated_hash&&['deploying','ready'].includes(request.status))completed.add('validating');
    const rail=compact?'':`<ol class="runtime-capability-phases" aria-label="Tool creation stages">${requestPhases.map(([key,label])=>{
      const done=request.status==='ready'||completed.has(key),active=!done&&current===key,state=done?'complete':active?attention?'attention':'current':'pending';
      return `<li class="${state}" ${active?'aria-current="step"':''}><span class="runtime-capability-phase-mark" aria-hidden="true">${done?'✓':active?'•':''}</span><span>${label}<span class="sr-only">: ${done?'complete':active?'current stage':'pending'}</span></span></li>`;
    }).join('')}</ol>`;
    return `<section class="runtime-capability-card ${compact?'compact':''} ${attention?'attention':''} ${request.status==='ready'?'ready':''}" data-capability-card="${esc(id)}">
      <div class="runtime-capability-heading"><div>${detail?`<h3 class="runtime-capability-title">${esc(request.title||request.tool_name||'New tool request')}</h3>`:`<button class="runtime-capability-title" data-tool-request="${esc(id)}">${esc(request.title||request.tool_name||'New tool request')}</button>`}${request.tool_name?`<small class="runtime-capability-name">${esc(request.tool_name)}</small>`:''}</div>${status(request.status||'queued')}</div>
      <p class="runtime-capability-message">${esc(request.message||(request.status==='ready'?'The tool is ready.':request.status==='queued'?'Waiting for an available worker.':request.status==='cancelled'?'This request was cancelled.':attention?'This request needs attention before work can continue.':'Preparing the next stage.'))}</p>
      ${rail}
      ${!compact&&stages.length?`<div class="runtime-capability-stages" aria-label="Worker task details">${stages.map(stage=>{const runId=positiveId(stage.runId);return `<div><span><b>${esc(stageRole(stage.worker_name||stage.template||stage.role))}</b>${status(stage.status||'queued')}</span>${runId?`<button class="btn small" data-stage-task="${runId}">Open task #${runId}</button>`:'<small>Task not assigned yet</small>'}</div>`;}).join('')}</div>`:''}
      ${!compact&&request.recoveries?.length?`<details class="runtime-capability-history"><summary>Recovery history <span>${request.recoveries.length}</span></summary><ol>${[...request.recoveries].reverse().map(item=>`<li><div><b>${esc(item.kind==='continuation'?'Checkpoint continuation':item.kind==='investigation'?'Evidence investigation':'Builder repair')} ${fmt(item.attempt)}</b><span>${esc(item.phase)}</span></div><p>${esc(item.reason)}</p></li>`).join('')}</ol></details>`:''}
      ${request.error?`<p class="runtime-capability-error"><b>${request.status==='needs_review'?'Review needed':'Build details'}</b> ${esc(request.error)}</p>`:''}
      ${attention&&request.error_metadata?.priorRequestId&&request.error_metadata.priorRequestId!==id?`<div class="runtime-review"><h3>Blocking request needs review</h3><p>Open the earlier request to inspect its retained work and worker tasks.</p><button type="button" class="btn small" data-tool-request="${esc(request.error_metadata.priorRequestId)}">Open blocking request</button></div>`:''}
      ${request.recovery?.canContinue?`<p class="runtime-capability-message">The build checkpoint is retained. Continue with another bounded action budget; QA and review will still run afterward.</p><button class="btn small" data-continue-build="${esc(id)}">Continue build</button>`:''}
      ${compact?`<button class="runtime-capability-open" data-tool-request="${esc(id)}">View progress</button>`:''}
    </section>`;
  }
  function requestsSection(requests,runStatus,error='') {
    if(!requests.length&&!error&&runStatus!=='waiting_tool')return '';
    return `<section class="runtime-capability-section"><h3>${requests.length===1?'New tool request':'New tool requests'}</h3>${runStatus==='waiting_tool'?'<p class="muted">This task is waiting for a tool. Its progress and worker tasks are shown below.</p>':''}${error?`<p class="runtime-warning">Could not refresh tool requests: ${esc(error)}</p>`:''}${requests.length?requests.map(request=>requestCard(request)).join(''):'<p class="runtime-capability-empty">The tool request is being recorded. Details will appear here when available.</p>'}</section>`;
  }
  async function toolRequest(id) {
    const request=await api(`/api/tool-requests/${encodeURIComponent(id)}`);
    const el=modal(`<div class="modal-head"><h2>Tool request</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div><div data-tool-request-body aria-live="polite"></div><div class="modal-foot"><button class="btn" data-close>Close</button></div>`,{wide:true});
    let fingerprint='';
    function render(value){const next=JSON.stringify(value);if(next===fingerprint)return;fingerprint=next;
      replaceProgress(el.querySelector('[data-tool-request-body]'),requestCard(value,{detail:true})+`<div class="runtime-capability-meta">${value.domain?`<span>Area: ${esc(value.domain)}</span>`:''}${positiveId(value.origin_run_id)?`<button class="btn small" data-stage-task="${positiveId(value.origin_run_id)}">Original task #${positiveId(value.origin_run_id)}</button>`:''}${value.snapshot_id?`<details><summary>Recovery snapshot</summary><code>${esc(value.snapshot_id)}</code></details>`:''}</div>`);
    }
    render(request);
    async function refresh(){if(!document.body.contains(el))return;try{const current=await api(`/api/tool-requests/${encodeURIComponent(id)}`);if(!document.body.contains(el))return;el.querySelector('[data-request-refresh-error]')?.remove();render(current);if(terminalRequest(current))return;}catch(error){if(!document.body.contains(el))return;const target=el.querySelector('[data-tool-request-body]');let note=target.querySelector('[data-request-refresh-error]');if(!note){note=document.createElement('p');note.className='runtime-warning';note.dataset.requestRefreshError='';target.append(note);}note.textContent='Progress could not be refreshed: '+error.message;}if(document.body.contains(el))setTimeout(refresh,4000);}
    el.addEventListener('click',async event=>{const button=event.target.closest('button');if(!button)return;try{if(button.hasAttribute('data-close'))return closeModal();if(button.dataset.toolRequest)return await toolRequest(button.dataset.toolRequest);if(button.dataset.stageTask)return await task(button.dataset.stageTask);if(button.dataset.continueBuild){button.disabled=true;try{render(await api(`/api/tool-requests/${encodeURIComponent(button.dataset.continueBuild)}/continue`,{method:'POST',body:{reason:'Owner continued the retained build checkpoint from the tool-request window.'}}));}finally{button.disabled=false;}}}catch(error){toast(error.message);}});
    if(!terminalRequest(request))setTimeout(refresh,4000);
  }
  async function task(id) {
    const [run,detail]=await Promise.all([api(`/api/runs/${id}`),api(`/api/runs/${id}/events`)]);
    const el=modal(`<div class="modal-head"><h2>Task ${run.id}</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div>
      <div class="runtime-task-heading"><span data-run-status>${taskStatus(run)}</span><b>${esc(bot(run.bot_id)?.name||'Worker')}</b><span>${esc(run.actual_model||'Awaiting model selection')}</span></div>
      ${run.route_reason?`<p>${esc(run.route_reason)}</p>`:''}${run.fallback_reason?`<p class="runtime-warning">Fallback: ${esc(run.fallback_reason)}</p>`:''}
      <div data-run-error>${run.last_error?`<p class="runtime-warning">${esc(run.last_error)}</p>`:''}</div>
      <div data-run-budget>${budgetSection(run.budget)}</div>
      <div data-run-delegations>${delegationsSection(run.delegations)}</div>
      <div data-tool-requests aria-live="polite">${requestsSection(Array.isArray(run.toolRequests)?run.toolRequests:[],run.status)}</div>
      ${detail.events.length?`<div class="runtime-timeline">${detail.events.map(e=>`<div><time>${new Date(e.created_at*1000).toLocaleTimeString()}</time><b>${esc(e.type.replaceAll('.',' '))}</b><span>${esc(e.data.reason||e.data.error||e.data.model||e.data.name||'')}</span></div>`).join('')}</div>`:''}
      ${detail.tools.filter(t=>t.state==='uncertain').map(t=>`<section class="runtime-review"><h3>Action needs review: ${esc(t.name)}</h3><pre>${esc(t.args)}</pre><p>Inspect the action’s effects, then record what actually happened. This does not execute it again.</p><label class="field">Observed outcome<textarea data-outcome="${esc(t.id)}" rows="3"></textarea></label><button class="btn" data-resolve="${esc(t.id)}">Record observed outcome</button></section>`).join('')}
      <div data-run-result>${run.reply?`<h3>Result</h3><pre class="runtime-result">${esc(run.reply)}</pre>`:''}</div>
      <div class="modal-foot"><button class="btn left" data-open-task-chat>Open chat</button>${['paused','interrupted','error','needs_review'].includes(run.status)?'<button class="btn primary" data-resume>Resume checkpoint</button>':''}<button class="btn" data-close>Close</button></div>`,{wide:true});
    el.addEventListener('click',async e=>{const t=e.target.closest('button');if(!t)return;
      try{if(t.hasAttribute('data-close'))return closeModal();
        if(t.hasAttribute('data-open-task-chat')){closeModal();openThread(run.thread);}
        if(t.hasAttribute('data-resume')){await api(`/api/runs/${id}/resume`,{method:'POST'});closeModal();toast('Task queued from its checkpoint');}
        if(t.dataset.toolRequest)return await toolRequest(t.dataset.toolRequest);
        if(t.dataset.stageTask)return await task(t.dataset.stageTask);
        if(t.dataset.resolve){const field=[...el.querySelectorAll('[data-outcome]')].find(f=>f.dataset.outcome===t.dataset.resolve);await api(`/api/tool-calls/${encodeURIComponent(t.dataset.resolve)}/resolve`,{method:'POST',body:{observedResult:field.value}});return await task(id);}
      }catch(err){toast(err.message);}
    });
    let requestFingerprint='',latestRequests=Array.isArray(run.toolRequests)?run.toolRequests:[],latestStatus=run.status;
    async function refreshRequests(){if(!document.body.contains(el))return;try{
      const [current,response]=await Promise.all([api(`/api/runs/${id}`),api(`/api/tool-requests?runId=${encodeURIComponent(id)}`)]);
      if(!document.body.contains(el))return;const requests=requestArray(response),next=JSON.stringify([current.status,current.reply,current.last_error,current.budget,current.delegations,requests]);latestRequests=requests;latestStatus=current.status;
      if(next!==requestFingerprint){requestFingerprint=next;el.querySelector('[data-run-status]').innerHTML=taskStatus(current,requests);replaceProgress(el.querySelector('[data-tool-requests]'),requestsSection(requests,current.status));el.querySelector('[data-run-budget]').innerHTML=budgetSection(current.budget);replaceProgress(el.querySelector('[data-run-delegations]'),delegationsSection(current.delegations));el.querySelector('[data-run-error]').innerHTML=current.last_error?`<p class="runtime-warning">${esc(current.last_error)}</p>`:'';el.querySelector('[data-run-result]').innerHTML=current.reply?`<h3>Result</h3><pre class="runtime-result">${esc(current.reply)}</pre>`:'';}
      if(!['queued','routing','running','waiting_local','waiting_cloud','waiting_approval','waiting_input','waiting_tool'].includes(current.status)&&requests.every(terminalRequest))return;
    }catch(error){if(document.body.contains(el)&&latestStatus==='waiting_tool')replaceProgress(el.querySelector('[data-tool-requests]'),requestsSection(latestRequests,latestStatus,error.message));}
      if(document.body.contains(el))setTimeout(refreshRequests,4000);
    }
    refreshRequests();
  }
  function budgetSection(budget){return budget?`<p class="runtime-budget" aria-label="Tool budget">${budget.executionMode==='progress'?'<span>Continue until complete</span>':''}<span>Actions <b>${fmt(budget.actionsUsed)}${budget.executionMode==='progress'?'':` / ${fmt(budget.actionLimit)}`}</b></span><span>Tool attempts <b>${fmt(budget.attemptsUsed)}${budget.executionMode==='progress'?'':` / ${fmt(budget.attemptLimit)}`}</b></span>${budget.continuation?`<span>Continuation ${fmt(budget.continuation)}</span>`:''}</p>`:'';}
  function delegationsSection(children){const rows=Array.isArray(children)?children:[];return `<section class="runtime-delegations"><h3>Delegated work</h3>${rows.length?rows.map(child=>`<div><span><b>${esc(child.worker_name||bot(child.bot_id)?.name||'Worker')}</b>${status(child.status)}</span><button class="btn small" data-stage-task="${positiveId(child.id)}">Open task #${positiveId(child.id)}</button></div>`).join(''):'<p class="muted">No specialist tasks have been assigned in this run.</p>'}</section>`;}
  async function group(id) {
    const r=await api('/api/browser-groups'),g=r.groups.find(g=>g.owner===Number(id));
    const el=modal(`<div class="modal-head"><h2>${esc(bot(id)?.name||'Worker')}’s browser group</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div>
      <p class="muted">Tabs, cookies and sign-ins are separate from every other worker. Actions target the page directly.</p>
      ${g?.tabs.length?g.tabs.map(t=>`<details class="runtime-tab"><summary>${esc(t.url)}</summary><img loading="lazy" src="/api/browser/${id}/${encodeURIComponent(t.id)}/screenshot" alt="Preview of ${esc(t.url)}"></details>`).join(''):'<p>No open tabs. The group opens when this worker uses its browser tool.</p>'}`,{wide:true});
    el.addEventListener('click',e=>{if(e.target.closest('[data-close]'))closeModal();});
  }
  const TIER_NAMES={'claude-haiku':'Claude Haiku','claude-sonnet':'Claude Sonnet','claude-opus':'Claude Opus','claude-fable':'Claude Fable',luna:'GPT Luna',terra:'GPT Terra',sol:'GPT Sol',astra:'GPT Astra',local:'Unsloth'};
  const tierName=t=>TIER_NAMES[t]||String(t);
  const planName=p=>String(p).replace(/^./,c=>c.toUpperCase());
  async function overview() {
    const el=modal(`<div class="modal-head"><h2>Your Nimbus team</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div><div data-runtime-body aria-live="polite">Reading worker and model state…</div>`,{wide:true});
    async function load() {
      if(!document.body.contains(el))return;
      try{
        const [r,tasks,requestResponse]=await Promise.all([api('/api/runtime'),api('/api/tasks'),api('/api/tool-requests').catch(error=>({requests:[],error:error.message}))]);
        const requests=requestArray(requestResponse),activeRequests=requests.filter(request=>!terminalRequest(request)&&!requestNeedsAttention(request)),attentionRequests=requests.filter(requestNeedsAttention);
        const recentRequests=[...attentionRequests,...activeRequests,...requests.filter(terminalRequest)].slice(0,6);
        const loaded=r.local.models.filter(m=>m.loaded),gpu=r.hardware.gpu?.[0];
        replaceProgress(el.querySelector('[data-runtime-body]'),`<div class="runtime-resources">
          <section>${r.server?`<h3>Local models on ${esc(r.server.name)}<span class="svc-status ${esc(r.server.state)}">${esc(r.server.label)}</span></h3><p class="muted">${esc(r.server.detail)}</p>${serverModelRows(r.server.models,esc)}`:`<h3>Shared local model</h3><b>${esc(loaded.map(m=>m.id).join(', ')||'Loads on demand')}</b>`}<p class="muted">${r.queues.local.active} inference active · ${r.queues.local.queued} waiting${r.server?'':` · ${r.configuration.resourceCeiling}% resource ceiling`}</p>
            <div class="runtime-meter"><span>GPU memory${r.server?' on this PC':''}</span><b>${gpu?Math.round(gpu.percent)+'%':'Unknown'}</b></div><progress max="100" value="${gpu?.percent||0}" aria-label="GPU memory used"></progress>
            <div class="runtime-meter"><span>System memory${r.server?' on this PC':''}</span><b>${Math.round(r.hardware.ram.percent)}%</b></div><progress max="100" value="${r.hardware.ram.percent}" aria-label="System memory used"></progress>
            ${r.local.error&&!r.server?`<p class="runtime-warning">${esc(r.local.error)}</p>`:''}</section>
          <section><h3>OpenAI subscription</h3><b>${r.cloud.subscription?'Connected through Codex':'Sign-in required'}</b><p class="muted">${r.queues.cloud.active} tasks active · ${r.queues.cloud.queued} waiting</p><div class="runtime-models">${r.cloud.models.filter(m=>/luna|terra|sol|astra/.test(m.id)).map(m=>`<span>${esc(m.id)}</span>`).join('')}</div>
            <p class="muted">Each agent tries its model order top to bottom; see the agent’s Model order.</p>${r.cloud.error?`<p class="runtime-warning">${esc(r.cloud.error)}</p>`:''}</section>
          <section><h3>Claude subscription</h3><b>${!r.claude?.enabled?'Disabled':r.claude.limited?'Usage limit reached':r.claude.ok?(r.claude.mode==='token'?'Connected with a Claude token':'Connected through Claude Code'):'Connect Claude in Settings'}</b><div class="runtime-models">${(r.claude?.models||[]).map(m=>`<span>${esc(m.name)}</span>`).join('')}</div>
            ${r.claude?.plan?`<p class="muted">Plan: ${esc(r.claude.plan[0].toUpperCase()+r.claude.plan.slice(1))}${(r.claude.excludedTiers||[]).length?` · not included: ${esc(r.claude.excludedTiers.map(t=>'Claude '+t.slice(7,8).toUpperCase()+t.slice(8)).join(', '))}`:''}</p>`:''}<p class="muted">Each agent tries its model order top to bottom; see the agent’s Model order. Only models your plans include are used.</p>${r.claude?.error?`<p class="runtime-warning">${esc(r.claude.error)}</p>`:''}</section></div>
          <section class="runtime-capability-overview"><div class="runtime-capability-overview-heading"><h3>New tools</h3>${requests.length?`<span>${activeRequests.length} in progress${attentionRequests.length?`, ${attentionRequests.length} need attention`:''}</span>`:''}</div>${requestResponse.error?`<p class="runtime-warning">Could not load tool requests: ${esc(requestResponse.error)}</p>`:recentRequests.length?`<div class="runtime-capability-list">${recentRequests.map(request=>requestCard(request,{compact:true})).join('')}</div>`:'<p class="runtime-capability-empty">No tool builds are waiting. Requests appear here when a worker needs a new capability.</p>'}</section>
          <h3>Workers</h3><div class="runtime-workers">${S.data.bots.map(b=>{const last=tasks.find(t=>t.bot_id===b.id),g=r.browserGroups.find(g=>g.owner===b.id);return`<div class="runtime-worker">${avatar(b,38)}<div><b>${esc(b.name)}</b><p>${esc(b.role)}</p>${b.parent_bot_id?`<small>Subagent of ${esc(bot(b.parent_bot_id)?.name||'#'+b.parent_bot_id)}</small>`:''}<span class="muted">${esc(last?.actual_model||'No task yet')} · ${esc(b.status.label)}</span><small class="runtime-role-model">${Array.isArray(b.model_waterfall)&&b.model_waterfall.length?`Model order: ${esc(b.model_waterfall.map(tierName).join(' → '))}`:'Model order: default for the role'}</small></div><button class="btn small" data-group="${b.id}">${g?.tabs.length||0} browser tab${g?.tabs.length===1?'':'s'}</button><button class="btn small" data-chat="bot:${b.id}">Chat</button></div>`;}).join('')||'<p>Create a worker to begin.</p>'}</div>
          <h3>Task timeline</h3><div class="runtime-task-list">${tasks.slice(0,40).map(t=>`<button class="runtime-task" data-task="${t.id}"><span class="runtime-task-id">#${t.id}${t.parent_run?`<small>from #${t.parent_run}</small>`:''}</span><span><b>${esc(bot(t.bot_id)?.name||'Worker')}</b><small>${esc(t.actual_model||t.route_reason||'Awaiting route')}</small></span>${status(t.status)}<span class="muted">${fmt(t.input_tokens+t.output_tokens)} tokens</span></button>`).join('')||'<p>No tasks yet. Assign one in a worker chat.</p>'}</div>
          <p class="muted runtime-boundary">Lumos integration is disconnected.</p>`);
      }catch(err){el.querySelector('[data-runtime-body]').textContent=err.message;}
      if(document.body.contains(el))setTimeout(load,5000);
    }
    el.addEventListener('click',async e=>{const t=e.target.closest('button');if(!t)return;try{if(t.hasAttribute('data-close'))return closeModal();if(t.dataset.toolRequest)return await toolRequest(t.dataset.toolRequest);if(t.dataset.stageTask)return await task(t.dataset.stageTask);if(t.dataset.task)return await task(t.dataset.task);if(t.dataset.group)return await group(t.dataset.group);if(t.dataset.chat){closeModal();openThread(t.dataset.chat);}}catch(error){toast(error.message);}});
    await load();
  }
  // The Unsloth models to pick from: loaded ones first, and the saved model kept even when
  // Unsloth does not list it (not running, or the model was removed).
  function localModelOptions(models,current,external=false){
    const listed=[...models].sort((a,b)=>(b.loaded===true)-(a.loaded===true));
    const all=current&&!listed.some(m=>m.id===current)?[{id:current,missing:!external||listed.length>0},...listed]:listed;
    if(!all.length)return '<option value="">No models found</option>';
    return all.map(m=>`<option value="${esc(m.id)}" ${m.id===current?'selected':''}>${esc(m.id)}${m.loaded?' · loaded':m.missing?' · not listed by Unsloth':''}</option>`).join('');
  }
  // Only the saved settings are needed to open the window. Plan details and the Unsloth model
  // list come from /api/runtime, which can take a second or more, and are filled in when ready.
  const loadSettings=()=>Promise.all([api('/api/runtime/config'),api('/api/settings')]);
  // One form in parts. The Settings window (settings-window.js) shows one part at a time; Save stores all of them.
  async function settings({loaded=null}={}) {
    const [c,s]=loaded||await loadSettings();
    const external=c.local.external===true;
    const el=modal(`<div class="modal-head"><h2>Nimbus settings</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div>
      <section class="set-part" data-part="workers"><h3>Workers and permissions</h3><label class="field">Maximum simultaneous workers<input id="rt-workers" type="number" min="1" max="32" value="${c.workers.maxConcurrent}"></label><label class="field">Permission mode<select id="rt-permissions"><option value="rules" ${c.workers.permissionMode!=='all'?'selected':''}>Approval rules</option><option value="all" ${c.workers.permissionMode==='all'?'selected':''}>All permissions</option></select><span class="hint">All permissions lets every worker use its enabled tools without approval prompts, including changes and connector actions. Applies immediately to the whole team and approves actions currently waiting for permission. Switching back restores each worker’s saved approval rules.</span></label>
      </section><section class="set-part voice-section" data-part="lumos-screen"><h3>Lumos on a screen</h3><div data-voice-ui></div></section><section class="set-part voice-section" data-part="lumos-life"><h3>Lumos's life</h3><div data-life-ui></div></section>
      <section class="set-part" data-part="local"><h3>Local models (${external?esc(c.local.serverName||'server'):'Unsloth'})<span class="svc-status" data-svc="local" role="status">Checking…</span></h3><p class="muted" data-svc-detail="local"></p><label class="toggle-row"><span>Use local models</span><input id="rt-local-enabled" role="switch" type="checkbox" ${c.local.enabled?'checked':''}></label><p class="muted" id="rt-local-status" role="status">Changes save immediately.</p>${external?`<div class="server-models" data-server-models>${serverModelRows(savedModels(c.local),esc,{switches:true,locked:!c.local.enabled})}</div><p class="muted" data-node-status role="status">Switch off a model that Nimbus should not use. Computers that are on work at the same time; one that is asleep or busy is skipped until it is ready.</p>${c.local.serverIdleMinutes?`<label class="field">Sleep after idle minutes<input id="rt-server-idle" type="number" min="1" max="1440" value="${c.local.serverIdleMinutes}"></label>`:''}<details class="server-connection"><summary>Connection</summary>`:''}<label class="field">Unsloth API address<input id="rt-url" value="${esc(c.local.baseUrl)}"></label><label class="field">Model<select id="rt-model">${localModelOptions([],c.local.model,external)}</select><span class="hint" data-local-models role="status">Loading the models in Unsloth…</span></label>
      <p class="muted">${external?((c.local.nodes||[]).length?'Each computer answers one request at a time.':'All agents share the main model, one request at a time.')+' Nimbus reaches it through a private connection on this PC, so the address stays local. The server loads its own model: choose the one it runs.':'Local inference is shared and serialized. A model already loaded in Unsloth Studio is reused when it is approved or can use tools.'}</p>
      <p class="muted" data-local-key-status role="status">Unsloth API key: checking…</p><label class="field">Unsloth API key<input id="rt-local-key" type="password" autocomplete="off" placeholder="sk-unsloth-…"><span class="hint">Create a key in Unsloth Studio${external?' on '+esc(c.local.serverName||'the server'):''} → Settings → API. It’s encrypted for this Windows account.</span></label>
      <div class="two"><button class="btn" data-local-key-save>Save key</button><button class="btn" data-local-key-remove>Remove key</button></div>${external?'</details>':''}
      </section><section class="set-part" data-part="openai"><h3>OpenAI subscription<span class="svc-status" data-svc="openai" role="status">Checking…</span></h3><div data-openai-info><p class="muted" data-openai-status>Checking…</p></div><label class="toggle-row"><span>Agents may make pictures<br><small class="muted">Every agent can ask ChatGPT for a picture, also those that work only with local models. It uses your plan, never paid credit.</small></span><input id="rt-pictures" type="checkbox" role="switch" ${c.pictures?.enabled!==false?'checked':''}></label><label class="field">Maximum OpenAI tasks<input id="rt-cloud" type="number" min="1" max="16" value="${c.cloud.maxConcurrent}"></label><button class="btn" data-login>Sign in with ChatGPT</button><p class="muted">Nimbus uses Codex’s native sign-in. You can also run <code>codex login</code> on this Windows account.</p>
      </section><section class="set-part" data-part="claude"><h3>Claude subscription<span class="svc-status" data-svc="claude" role="status">Checking…</span></h3><p class="muted" data-claude-status>Checking…</p><div data-claude-plan></div><label class="field">Maximum Claude tasks<input id="rt-claude-max" type="number" min="1" max="16" value="${c.claude?.maxConcurrent??2}"></label><label class="field">Claude token<input id="rt-claude-token" type="password" autocomplete="off" placeholder="sk-ant-oat…"><span class="hint">Run <code>claude setup-token</code> in a terminal, sign in with your Claude account, and paste the token here. It is encrypted for this Windows account and used by every worker. Without a token Nimbus uses this machine’s <code>claude</code> login. Your OpenAI sign-in is unchanged.</span></label>
      <div class="two"><button class="btn" data-claude-connect>Connect Claude</button><button class="btn" data-claude-disconnect>Remove token</button></div>
      </section><section class="set-part" data-part="paid"><h3>Paid usage</h3><label class="toggle-row"><span>Allow paid usage beyond subscriptions</span><input id="rt-paid" role="switch" type="checkbox" ${c.billing?.allowPaidUsage?'checked':''}></label><p class="muted">Off: Nimbus never uses Claude extra usage, purchased Codex credits or API keys. When subscription limits are reached, agents fall back down their model order and you get a notice with the real reason.</p>
      </section><section class="set-part" data-part="context"><h3>Context and memory</h3><label class="toggle-row"><span>Automatically compress older tool exchanges</span><input id="rt-context-auto" type="checkbox" ${c.context?.automaticCompression!==false?'checked':''}></label>
      <div class="two"><label class="field">Maximum history characters<input id="rt-context-history" type="number" min="24000" max="900000" step="1000" value="${c.context?.maxHistoryChars??240000}"></label><label class="field">Tool result preview characters<input id="rt-context-tool" type="number" min="256" max="32000" value="${c.context?.maxToolChars??12000}"></label></div>
      <p class="muted">The loaded model’s capacity may lower this budget. Full canonical history and action evidence stay in storage. Use <code>/compact</code> in a paused or idle worker chat to archive and compact its context now. User instructions and durable memory are kept.</p>
      </section><section class="set-part" data-part="browser"><h3>Browser groups</h3><label class="toggle-row"><span>Run worker browsers in the background</span><input id="rt-headless" type="checkbox" ${c.browser.headless?'checked':''}></label><p class="muted">Changing browser mode takes effect after a Nimbus restart. Group cookies and sign-ins are saved for this Windows account.</p>
      </section><section class="set-part" data-part="backups"><h3>Backups</h3><label class="field">Backup folder<input id="rt-backup-target" value="${esc(s.backup_target||'')}" placeholder="\\\\server\\share\\folder"></label><button class="btn" data-backup>Back up now</button><p class="muted" data-backup-status>Loading…</p><div class="backup-list" data-backup-list></div><p class="muted">Nimbus saves everything each night: itself, Lumos, the programs and sign-ins they use, and the Windows tasks and services. Backups are encrypted. Keep the recovery key away from this PC; without it nothing can be restored. For a new PC, open the restore folder inside the backup folder.</p>
      </section><div class="modal-foot" data-part="workers local openai claude paid context browser backups"><button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save changes</button></div>`,{wide:true});
    const backupLine=el.querySelector('[data-backup-status]'),backupList=el.querySelector('[data-backup-list]');
    let backups={list:[]},backupAsk=null;
    const drawBackups=()=>{backupLine.textContent=backupText(backups);el.querySelector('[data-backup]').disabled=!!backups.running;backupList.innerHTML=backupRows(backups.list,{ask:backupAsk,running:backups.running,esc});};
    const showBackups=async first=>{if(!el.isConnected)return;
      try{backups=await api('/api/backup');drawBackups();if(first&&!backups.running){backups=await api('/api/backup/list',{method:'POST'});drawBackups();}}
      catch(error){backupLine.textContent=backups.job==='restore'?'Restoring. Nimbus is off for a moment.':'The backups could not be listed: '+error.message;}
      if(backups.running)setTimeout(showBackups,3000);};
    showBackups(true);
    // A switch that takes effect at once, like those of the models.
    el.querySelector('#rt-pictures')?.addEventListener('change',async e=>{const box=e.target,wanted=box.checked;box.disabled=true;
      try{await api('/api/runtime/config',{method:'PUT',body:{pictures:{enabled:wanted}}});toast(wanted?'Agents may make pictures':'Agents make no pictures now');}catch(error){box.checked=!wanted;toast(error.message);}finally{box.disabled=false;}});
    createVoiceUI({api, esc, toast}).mount(el.querySelector('[data-voice-ui]'));
    import('./life-ui.js').then(m=>m.createLifeUI({api, esc, toast}).mount(el.querySelector('[data-life-ui]'))).catch(()=>{});
    const localSwitch=el.querySelector('#rt-local-enabled'),localStatus=el.querySelector('#rt-local-status'),saveButton=el.querySelector('[data-save]');
    api('/api/runtime').then(rt=>{
      if(!document.body.contains(el))return;
      const openai=rt?.cloud,claudeInfo=rt?.claude,openaiTiers=(openai?.tiers||[]).map(tierName);
      el.querySelector('[data-openai-info]').innerHTML=openai?(openai.ok&&openai.subscription?`<p class="muted" data-openai-status>ChatGPT${openai.plan?' '+esc(planName(openai.plan)):''}</p>${openaiTiers.length?`<div class="runtime-models">${openaiTiers.map(n=>`<span>${esc(n)}</span>`).join('')}</div>`:''}`:`<p class="runtime-warning" data-openai-status>${esc(openai.error||'Not signed in to ChatGPT.')}</p>`):'<p class="muted" data-openai-status>Status unavailable.</p>';
      if(openai?.ok&&openai?.subscription)el.querySelector('[data-login]').textContent='Sign in again';
      el.querySelector('[data-claude-plan]').innerHTML=claudeInfo?.plan?`<p class="muted">Plan: ${esc(planName(claudeInfo.plan))}</p><p class="muted">Included: ${esc((claudeInfo.allowedTiers||[]).map(tierName).join(', ')||'none')}${(claudeInfo.excludedTiers||[]).length?` · Not included: ${esc(claudeInfo.excludedTiers.map(tierName).join(', '))}`:''}</p>`:'';
      const models=Array.isArray(rt?.local?.models)?rt.local.models:[],select=el.querySelector('#rt-model'),hint=el.querySelector('[data-local-models]');
      select.innerHTML=localModelOptions(models,select.value||c.local.model,external);
      hint.textContent=models.length?`${models.length} model${models.length===1?'':'s'} in Unsloth.`:external&&rt?.local?.code!=='local_auth'?'The list appears when the main model is awake. The saved model is kept.':'Unsloth listed no models'+(rt?.local?.error?': '+rt.local.error:'.')+' The saved model is kept.';
    }).catch(error=>{
      if(!document.body.contains(el))return;
      el.querySelector('[data-openai-status]').textContent='Status unavailable.';
      el.querySelector('[data-local-models]').textContent='Could not list the Unsloth models: '+error.message+'. The saved model is kept.';
    });
    let localSaved=c.local.enabled,shownModels=savedModels(c.local);
    const modelBox=el.querySelector('[data-server-models]'),drawModels=()=>{if(modelBox)modelBox.innerHTML=serverModelRows(shownModels,esc,{switches:true,locked:!localSaved});};
    modelBox?.addEventListener('change',async event=>{
      const box=event.target.closest('[data-model-switch]');if(!box)return;
      const line=el.querySelector('[data-node-status]'),id=box.dataset.modelSwitch,wanted=box.checked,row=shownModels.find(m=>switchId(m)===id);
      for(const other of modelBox.querySelectorAll('input'))other.disabled=true;line.textContent='Saving…';
      try{
        // Computers are stored as a list: change only this one in the list as it is now.
        const local=id==='main'?{mainEnabled:wanted}:id==='helper'?{fast:{enabled:wanted}}:{nodes:((await api('/api/runtime/config')).local.nodes||[]).map(n=>n.id===id?{...n,enabled:wanted}:n)};
        const saved=(await api('/api/runtime/config',{method:'PUT',body:{local}})).local;
        shownModels=savedModels(saved,shownModels);const on=shownModels.find(m=>switchId(m)===id)?.enabled!==false,big=shownModels.some(m=>m.role!=='helper'&&m.enabled!==false);
        line.textContent=(on?`${row.name} is used from the next step on.`:`${row.name} is not used any more. A step that is running is finished first.`)+(big?'':' No large model is left on: agents use ChatGPT and Claude.');
        drawModels();showServices();
      }catch(error){drawModels();line.textContent='Could not save: '+error.message;}
      modelBox.querySelector(`[data-model-switch="${id}"]`)?.focus({preventScroll:true});
    });
    localSwitch.addEventListener('change',async()=>{
      if(localSwitch.disabled)return;
      localSwitch.disabled=true;saveButton.disabled=true;
      localStatus.textContent='Saving…';
      try{
        const saved=await api('/api/runtime/config',{method:'PUT',body:{local:{enabled:localSwitch.checked}}});
        if(typeof saved.local?.enabled!=='boolean')throw new Error('Invalid saved local-model state');
        localSaved=saved.local.enabled;
        localStatus.textContent=localSaved?'Local models on.':'Local models off.';drawModels();showServices();
      }catch(error){localStatus.textContent='Could not save: '+error.message;}
      finally{localSwitch.checked=localSaved;localSwitch.disabled=false;saveButton.disabled=false;}
    });
    const showServices=()=>api('/api/services/status').then(({services})=>{
      for(const svc of services){
        const pill=el.querySelector('[data-svc="'+svc.id+'"]');if(!pill)continue;
        pill.className='svc-status '+svc.state;pill.textContent=svc.label;pill.title=svc.detail+(svc.plan?' · '+planName(svc.plan):'');
        const detail=el.querySelector('[data-svc-detail="'+svc.id+'"]');if(detail)detail.textContent=svc.detail;
        if(svc.id==='local'&&modelBox&&!modelBox.querySelector('input:disabled:not([data-locked])')){if(svc.models?.length)shownModels=svc.models;drawModels();}
      }
    }).catch(error=>{for(const pill of el.querySelectorAll('[data-svc]')){pill.className='svc-status error';pill.textContent='Status unavailable';pill.title=error.message;}});
    showServices();
    const claudeStatusLine=el.querySelector('[data-claude-status]');
    const showClaude=s=>{claudeStatusLine.textContent=s.ok?(s.mode==='token'?'Connected with a saved Claude token.':'Connected through this machine’s Claude Code login.'):s.error||'Not connected.';};
    api('/api/claude/status').then(showClaude).catch(error=>{claudeStatusLine.textContent=error.message;});
    const keyLine=el.querySelector('[data-local-key-status]');
    const showKey=s=>{const state=!s.configured?'Not set':s.valid===true?'Saved · verified':s.valid===false?'Saved · Unsloth rejected it':'Saved · not checked';keyLine.textContent='Unsloth API key: '+state+(s.configured&&s.valid!==true&&s.message?' — '+s.message:'');};
    api('/api/local/key').then(showKey).catch(error=>{keyLine.textContent='Unsloth API key: '+error.message;});
    el.addEventListener('click',async e=>{const t=e.target.closest('button');if(!t)return;try{
      if(t.hasAttribute('data-close'))return closeModal();
      if(t.hasAttribute('data-local-key-save')){const input=el.querySelector('#rt-local-key');t.disabled=true;try{const s=await api('/api/local/key',{method:'POST',body:{key:input.value.trim()}});input.value='';showKey(s);showServices();}finally{t.disabled=false;}return;}
      if(t.hasAttribute('data-local-key-remove')){showKey(await api('/api/local/key',{method:'DELETE'}));showServices();return;}
      if(t.hasAttribute('data-claude-connect')){const input=el.querySelector('#rt-claude-token');t.disabled=true;try{showClaude(await api('/api/claude/token',{method:'POST',body:{token:input.value.trim()}}));input.value='';showServices();}finally{t.disabled=false;}return;}
      if(t.hasAttribute('data-claude-disconnect')){showClaude(await api('/api/claude/token',{method:'DELETE'}));showServices();return;}
      if(t.hasAttribute('data-login')){const r=await api('/api/openai/login',{method:'POST'});if(r.authUrl)window.open(r.authUrl,'_blank','noopener');return;}
      if(t.hasAttribute('data-backup')){t.disabled=true;try{await api('/api/backup',{method:'POST'});}finally{t.disabled=false;}showBackups();return;}
      if(t.dataset.backupAsk){backupAsk={run:t.dataset.run,action:t.dataset.backupAsk};drawBackups();return;}
      if(t.hasAttribute('data-backup-no')){backupAsk=null;drawBackups();return;}
      if(t.dataset.backupDo){const {run,backupDo}=t.dataset;backupAsk=null;t.disabled=true;
        if(backupDo==='restore'){backups=await api('/api/backup/restore',{method:'POST',body:{run,incomplete:t.dataset.incomplete==='1'}});drawBackups();setTimeout(showBackups,3000);}
        else{backupLine.textContent='Deleting. This can take a few minutes.';backups=await api('/api/backup/delete',{method:'POST',body:{run}});drawBackups();}
        return;}
      if(t.hasAttribute('data-save')){
        await api('/api/runtime/config',{method:'PUT',body:{context:{automaticCompression:el.querySelector('#rt-context-auto').checked,maxHistoryChars:Number(el.querySelector('#rt-context-history').value),maxToolChars:Number(el.querySelector('#rt-context-tool').value)},local:{baseUrl:el.querySelector('#rt-url').value,model:el.querySelector('#rt-model').value||c.local.model,...(el.querySelector('#rt-server-idle')?{serverIdleMinutes:Number(el.querySelector('#rt-server-idle').value)}:{})},workers:{maxConcurrent:Number(el.querySelector('#rt-workers').value),permissionMode:el.querySelector('#rt-permissions').value},cloud:{maxConcurrent:Number(el.querySelector('#rt-cloud').value)},claude:{maxConcurrent:Number(el.querySelector('#rt-claude-max').value)},billing:{allowPaidUsage:el.querySelector('#rt-paid').checked},browser:{headless:el.querySelector('#rt-headless').checked}}});
        await api('/api/settings',{method:'PUT',body:{backup_target:el.querySelector('#rt-backup-target').value}});closeModal();await refreshState();toast('Nimbus settings saved');
      }
    }catch(err){toast(err.message);}});
  }
  return{overview,task,group,settings,loadSettings,toolRequest};
}
// The models on the model server and the further computers, one row each. In the settings window every row has a switch.
const switchId=m=>m.role==='node'?m.id:m.role;
export function serverModelRows(models,esc=s=>String(s),{switches=false,locked=false}={}){
  const states={ready:['connected','Ready'],asleep:['off','Asleep'],waking:['warning','Waking up'],loading:['warning','Loading'],off:['error','Off'],checking:['off','Checking…']};
  return (models||[]).map(m=>{const [css,label]=m.enabled===false?['off','Off']:m.state==='off'&&/^Paused:/.test(m.reason||'')?['warning','Paused']:states[m.state]||states.off,size=m.contextTokens?' · '+Math.round(m.contextTokens/1024)+'K context':'';
    const text='<div><b>'+esc(m.name)+'</b><br><span class="muted">'+(m.role==='main'?(models.some(x=>x.role==='node')?'Main model':'Main model for all agents'):m.role==='node'?'Works at the same time on '+esc(m.place):'Helper that reviews files')+size+(m.reason?'<br>'+esc(m.reason):'')+'</span>',pill='<span class="svc-status '+css+'">'+label+'</span>';
    if(!switches)return '<div class="server-model">'+text+'</div>'+pill+'</div>';
    return '<label class="server-model with-switch">'+text+pill+'</div><input type="checkbox" class="switch" role="switch" data-model-switch="'+esc(switchId(m))+'" aria-label="Use '+esc(m.name)+(m.place?' on '+esc(m.place):'')+'"'+(m.enabled===false?'':' checked')+(locked?' disabled data-locked':'')+'></label>';}).join('');
}
// The same rows from the saved settings alone, until the computers have answered. known: what they said before.
export function savedModels(local,known=[]){
  const name=id=>String(id||'').replace(/-\d{5}-of-\d{5}$/,''),state=(id,on)=>on?known.find(m=>switchId(m)===id&&m.enabled!==false)?.state||'checking':'off';
  const row=(id,m,on)=>({...m,state:state(id,on),enabled:on});
  return [row('main',{role:'main',name:name(local.model),contextTokens:local.contextTokens},local.mainEnabled!==false),
    ...(local.fast?.model?[row('helper',{role:'helper',name:name(local.fast.model),contextTokens:local.fast.contextTokens},local.fast.enabled===true)]:[]),
    ...(local.nodes||[]).map(n=>row(n.id,{id:n.id,role:'node',name:name(n.model),place:n.name,contextTokens:n.contextTokens},n.enabled!==false))];
}
const backupSize=n=>n>=1e9?(n/1e9).toFixed(1)+' GB':Math.max(1,Math.round((n||0)/1e6))+' MB';
const backupPhases={scan:'Looking for files',databases:'Copying databases',copy:'Copying files',check:'Checking',trial:'Trying a restore',cleanup:'Removing old backups',repair:'Repairing',restore:'Restoring files','safety backup':'Saving the current state first',stop:'Stopping Nimbus',start:'Starting Nimbus','put back':'Putting the old state back'};
// One line about the backups, and the list of them, for the settings window.
export function backupText(b){
  const when=t=>new Date(t).toLocaleString();
  if(b.running){
    const p=b.progress||{},of=p.totalFiles?' of '+p.totalFiles.toLocaleString():'';
    return ({backup:'Backing up. ',restore:'Restoring. ',delete:'Deleting. ',list:'Reading the list. '}[b.job]||'')+(backupPhases[p.phase]||'Starting')+(p.files?': '+p.files.toLocaleString()+of+' files, '+backupSize(p.bytes):p.total?': '+p.done+' of '+p.total:'')+'.';
  }
  const l=b.last,good=b.lastSuccessAt?' The last good backup is from '+when(b.lastSuccessAt)+'.':' There is no good backup yet.';
  if(!l)return 'No backup has been made yet.';
  if(!l.ok)return l.run?'The last backup was saved but is not complete: '+(l.problems||[]).join('. ')+'.'+good:'The last backup failed: '+l.error+'.'+good;
  return 'Last backup: '+when(l.at)+', '+Number(l.files||0).toLocaleString()+' files, '+backupSize(l.bytes)+', of which '+backupSize(l.newBytes)+' new. Everything passed its check.';
}
export function backupRows(list,{ask=null,running=false,esc=s=>String(s)}={}){
  if(!list?.length)return '';
  const types={nightly:'Nightly',manual:'Manual','before-restore':'Before a restore'},states={good:['connected','Good'],incomplete:['warning','Not complete'],unfinished:['error','Unfinished']},off=running?' disabled':'';
  return list.map(b=>{
    const [css,label]=states[b.state]||states.unfinished,asked=ask?.run===b.run?ask.action:null,run=esc(b.run);
    const text=asked==='delete'?'Delete this backup for good?':asked?'Nimbus first saves its current state. Then its folder goes back to this backup, and Nimbus restarts. Newer chats and files are replaced.'+(b.state==='good'?'':' This backup is not complete.'):'';
    return '<div class="backup-row"><div><b>'+esc(new Date(b.at).toLocaleString())+'</b><span class="svc-status '+css+'">'+label+'</span><br><span class="muted">'+(types[b.type]||'Other')+(b.files?' · '+Number(b.files).toLocaleString()+' files · '+backupSize(b.bytes)+' ('+backupSize(b.newBytes)+' new)':'')+'</span></div>'+
      (asked?'<p>'+text+'</p><div class="two"><button class="btn small'+(asked==='delete'?' danger':' primary')+'" data-backup-do="'+asked+'" data-run="'+run+'" data-incomplete="'+(b.state==='good'?0:1)+'"'+off+'>'+(asked==='delete'?'Delete':'Restore')+'</button><button class="btn small" data-backup-no>Cancel</button></div>'
      :'<div class="two">'+(b.state==='unfinished'?'':'<button class="btn small" data-backup-ask="restore" data-run="'+run+'"'+off+'>Restore</button>')+'<button class="btn small danger" data-backup-ask="delete" data-run="'+run+'"'+off+'>Delete</button></div>')+'</div>';
  }).join('');
}
