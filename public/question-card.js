const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Display-only summaries never answer, approve, retry or reroute a question.
export function questionPresentation(item={}){
  const original=String(item.question??'');
  if(item.title||item.context||item.recommendation||item.details||item.options?.some?.(option=>typeof option?.label==='string'))return{
    title:item.title||'A question about this task',context:item.context||'',
    prompt:original,recommendation:item.recommendation||'',details:item.details||''
  };
  if(/checker/i.test(original)&&/binding/i.test(original)&&/\b(?:SHA|digest)\b/i.test(original)&&/(?:requires|expected|mismatch|corrected)/i.test(original))return{
    title:'A migration check points to the wrong file',
    context:'The check refers to a different file version than the worker was given. The prepared work is waiting to be checked.',
    prompt:'How should Nimbus correct the check and continue?',
    recommendation:'Correct the test setup and reuse the prepared work. This is an internal repair for Nimbus to resolve.',
    details:original
  };
  const technical=/\b[a-f0-9]{40,64}\b|\b(?:run_checks|completionDescriptor)\b|[a-z]:[\\/]/i.test(original);
  if(technical)return{
    title:'A technical question needs clarification',
    context:'The worker supplied technical details without a plain-language explanation. The Orchestrator needs to clarify the decision before asking you to answer.',
    prompt:'',recommendation:'',details:original
  };
  return{title:'A question about this task',context:'',prompt:original,recommendation:'',details:''};
}

function questionOptions(item){
  const options=Array.isArray(item.options)?item.options:[];
  const legacyRecommendation=String(item.recommendation||'').trim().toLowerCase();
  const legacyFirst=options.findIndex(option=>typeof option==='string'&&option.trim().toLowerCase()===legacyRecommendation);
  return options.flatMap((option,index)=>{
    const legacy=typeof option==='string';
    const label=(legacy?option:option?.label)?.trim();
    if(!label||label.toLowerCase()==='other')return [];
    return [{label,description:legacy?'':option.description,recommended:legacy?index===legacyFirst:index===0}];
  });
}

function renderChoices(options,key,index,draft,sending){
  const choices=[...options,{label:'Other',other:true}].map((option,position)=>{
    const id=`${key}-choice-${position}`,value=option.other?'':option.label;
    return `<label class="question-choice"><input type="radio" name="${key}" value="${escape(value)}" aria-labelledby="${id}-label"${option.description?` aria-describedby="${id}-description"`:''}${option.other?` data-question-other aria-controls="${key}-custom"`:''} data-question-choice${draft?.choice===value?' checked':''}><span class="question-choice-copy"><span class="question-choice-label" id="${id}-label">${escape(option.label)}${option.recommended?'<span class="question-choice-recommended">Recommended</span>':''}</span>${option.description?`<span class="question-choice-description" id="${id}-description">${escape(option.description)}</span>`:''}</span></label>`;
  }).join('');
  const custom=draft?.choice==='';
  return `<fieldset class="question-choices" data-question-choices="${index}" aria-labelledby="${key}-prompt"${sending?' disabled':''}>${choices}<label class="field question-custom" id="${key}-custom"${custom?'':' hidden'}>Your answer<textarea data-question-answer rows="2" maxlength="16000"${custom?'':' disabled'}>${escape(draft?.custom||'')}</textarea></label></fieldset>`;
}

export function renderQuestionCard(question,{messageId,draft,sending=false}={}){
  const q=question||{},pending=q.status==='pending',interactive=q.interactive!==false;
  const human=pending&&(q.audience||'human')==='human'&&interactive;
  const host=pending&&q.audience==='host';
  const actor=q.answerActor?.kind==='runtime'?'Nimbus':q.answerActor?.kind==='coordinator'?'Orchestrator':q.answerActor?.kind==='human'?(q.answerActor.principal==='local-admin'?'local administrator':q.answerActor.principal||'owner'):'the recorded respondent';
  const title=q.status==='answered'?'Answered by '+actor:host?'Nimbus is fixing an internal step':human?'Your input is needed':pending?q.holdReason?'Waiting for coordinator attention':q.audience==='human'?'Waiting for your answer in the Orchestrator chat':'The Orchestrator is reviewing this question':'Question closed';
  const items=Array.isArray(q.questions)?q.questions:[];
  const key=`question-${Number(messageId??q.questionId??q.id)}-${Number(q.version||1)}`;
  const itemViews=items.map((item,index)=>{
    const p=questionPresentation(item);
    const options=questionOptions(item),itemKey=`${key}-${index}`;
    const prompt=p.prompt||p.title;
    const topic=p.prompt&&p.title!==prompt&&p.title!=='A question about this task'?`<p class="question-topic">${escape(p.title)}</p>`:'';
    const recommendation=p.recommendation&&!options.some(option=>option.recommended&&[option.label,option.description].some(text=>text?.trim().toLowerCase()===p.recommendation.trim().toLowerCase()));
    const answer=q.status==='answered'?`<p class="question-recorded-answer"><strong>Answer</strong> ${escape(q.answers?.[index]||'No answer recorded')}</p>`:'';
    return {
      summary:`<h3 class="question-title" id="${itemKey}-prompt">${escape(prompt)}</h3>${topic}${p.context?`<p class="question-context">${escape(p.context)}</p>`:''}${recommendation?`<p class="question-recommendation"><strong>Nimbus recommends</strong>${escape(p.recommendation)}</p>`:''}`,
      details:p.details?`<details class="question-details"><summary>Technical details</summary><p>${escape(p.details)}</p></details>`:'',
      answer,
      choices:pending&&interactive?renderChoices(options,itemKey,index,draft?.[index],sending):''
    };
  });
  const summaries=itemViews.map(item=>`<section class="question-item">${item.summary}${item.details}${item.answer}</section>`).join('');
  const form=content=>`<form class="question-form" data-question-form${sending?' aria-busy="true"':''}>${content}<p class="question-error" data-question-error role="status"></p><button class="btn primary" type="submit" data-answer-question${sending?' disabled':''}>${items.length>1?'Send answers':'Send answer'}</button></form>`;
  const humanForm=human&&items.length?form(itemViews.map(item=>`<section class="question-item">${item.summary}${item.choices}${item.details}</section>`).join('')):'';
  // Internal recovery is Nimbus's to resolve: the owner gets status, never controls.
  const override=pending&&!human&&interactive&&items.length&&q.audience==='coordinator'?'<details class="question-override"><summary>Answer yourself</summary><p class="muted">Optional. Nimbus can continue resolving this without your answer.</p>'+form(itemViews.map(item=>item.choices).join(''))+'</details>':'';
  const provenance=q.originRunId?`<p>Question from task #${Number(q.originRunId)}${q.coordinatorRunId?` · Coordinated by task #${Number(q.coordinatorRunId)}`:''}</p>`:'';
  const coordination=q.reason||provenance?`<details class="question-details question-coordination"><summary>Coordination details</summary>${provenance}${q.reason?`<p>${escape(q.reason)}</p>`:''}</details>`:'';
  if(q.status==='answered'){
    const answers=items.map((_,index)=>q.answers?.[index]||'No answer recorded');
    const preview=q.answerActor?.kind==='human'||!q.answerActor
      ? answers.join(' · ') : 'View question and answer';
    return `<details class="approval decided question-card answer-receipt" data-question-id="${Number(q.questionId||q.id)}" data-question-version="${Number(q.version||1)}">
      <summary>${q.answerActor?.kind==='human'?'Answer saved':escape(title)}<span class="answer-preview">${escape(preview)}</span></summary>
      ${q.answerActor?.kind==='human'?`<p class="question-status">${escape(title)}</p>`:''}
      ${summaries}${coordination}</details>`;
  }
  return `<div class="approval${pending?'':' decided'} question-card${human?' for-you':''}" data-question-id="${Number(q.questionId||q.id)}" data-question-version="${Number(q.version||1)}"><b class="question-status">${escape(title)}</b>${host?`<p class="question-autonomy">Automatic recovery requested. You do not need to answer.${q.hostRecovery?.runId?` Recovery task #${Number(q.hostRecovery.runId)} is working on it.`:''} If it can’t be resolved, the waiting task stops and reports why.</p>`:''}${humanForm||summaries}${override}${coordination}</div>`;
}
