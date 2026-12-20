import test from 'node:test';
import assert from 'node:assert/strict';
import {questionPresentation,renderQuestionCard} from '../public/question-card.js';
import {traceWaitingLabel} from '../public/trace-state.js';
import {describeTraceStep} from '../public/trace-activity.js';
import {chromium,webkit} from 'playwright';
import {sidebarFixture} from './helpers/sidebar-fixture.mjs';

test('legacy checker question has an understandable summary with the complete original retained in closed details',()=>{
  const original='The mandatory checker SHA '+ 'a'.repeat(64)+' reads google-install-r2-binding.json but requires r3 SHA '+ 'b'.repeat(64)+'. Please supply a corrected checker.';
  const presentation=questionPresentation({question:original});
  assert.equal(presentation.title,'A migration check points to the wrong file');assert.equal(presentation.details,original);
  assert.doesNotMatch([presentation.title,presentation.context,presentation.prompt,presentation.recommendation].join(' '),/[a-f0-9]{40}|google-install|SHA/);
  const html=renderQuestionCard({id:89,status:'pending',audience:'host',questions:[{question:original}]});
  assert.match(html,/Automatic recovery requested\. You do not need to answer/);assert.doesNotMatch(html,/Your input is needed|<details[^>]*\bopen\b/);
  assert.match(html,/<details class="question-details"><summary>Technical details<\/summary><p>The mandatory checker SHA/);
  // Internal recovery is resolved by Nimbus: no owner controls.
  for(const card of [html,renderQuestionCard({id:89,status:'pending',audience:'host',hostRecovery:{runId:4321,status:'running'},questions:[{question:original}]})]){
    assert.doesNotMatch(card,/Answer yourself|data-question-text-only|type="radio"|data-answer-question|<textarea/);
    assert.match(card,/Nimbus is fixing an internal step/);
  }
  assert.match(renderQuestionCard({id:89,status:'pending',audience:'host',hostRecovery:{runId:4321,status:'running'},questions:[{question:original}]}),/Recovery task #4321 is working on it/);
  assert.match(renderQuestionCard({id:89,status:'answered',audience:'host',answerActor:{kind:'runtime',source:'internal_recovery'},answers:['Done'],questions:[{question:original}]}),/Answered by Nimbus/);
});

test('real owner decisions retain choices and readable context; all supplied content is escaped',()=>{
  const item={title:'Choose a destination',context:'Reports need a home.',question:'Which folder should be used?',recommendation:'Keep reports together.',details:'<img src=x onerror=alert(1)>',options:['Team reports','Personal reports']};
  const html=renderQuestionCard({id:12,version:4,status:'pending',audience:'human',reason:'<script>bad</script>',questions:[item]});
  assert.match(html,/Your input is needed/);assert.match(html,/Reports need a home/);assert.match(html,/Nimbus recommends/);
  assert.equal((html.match(/data-question-choice(?= |>)/g)||[]).length,3);assert.match(html,/data-question-version="4"/);
  assert.match(html,/class="field question-custom"[^>]* hidden/);assert.doesNotMatch(html,/question-choice-recommended/);
  assert.doesNotMatch(html,/<script>|<img/);assert.match(html,/&lt;img/);assert.match(html,/Coordination details/);
  const child=renderQuestionCard({id:12,status:'pending',audience:'human',interactive:false,questions:[item]});assert.doesNotMatch(child,/<textarea|data-answer-question/);
});

test('generic technical details are not turned into an invented answer or automatically selected choice',()=>{
  const q='Need account mapping for C:/private/settings with digest '+ 'c'.repeat(64);
  const p=questionPresentation({question:q});assert.equal(p.details,q);assert.equal(p.recommendation,'');
  const html=renderQuestionCard({id:2,status:'pending',audience:'coordinator',questions:[{question:q,options:['A','B']}]});
  assert.doesNotMatch(html,/\bchecked\b|question-choice-recommended|<details[^>]*\bopen\b/);assert.match(html,/data-question-other/);
});

test('old questions without choices remain answerable without fabricated options',()=>{
  const html=renderQuestionCard({id:3,status:'pending',questions:[{question:'What is the site name?'}]});
  assert.equal((html.match(/type="radio"/g)||[]).length,1);
  assert.match(html,/data-question-other/);
  assert.match(html,/question-custom"[^>]+ hidden/);
  assert.doesNotMatch(html,/\bchecked\b|question-choice-recommended/);
});

for(const [name,engine,viewport] of [
  ['desktop Chromium',chromium,{width:1280,height:900}],
  ['mobile WebKit',webkit,{width:390,height:844}]
])test(`${name} chooses a recommended answer or sends a custom answer through the real endpoint`,{timeout:30000},async t=>{
  const {base,api,database,bots}=await sidebarFixture(t),thread=`bot:${bots.root.id}`;
  const questions=[
    {question:'Where should weekly reports go?',context:'The team needs access to the reports.',details:'Scheduled report destination from settings.json.',options:[{label:'Team reports',description:'Everyone on the team can open them.'},{label:'Personal reports',description:'Only you can open them.'}]},
    {question:'When should the switch happen?',options:[{label:'On Monday',description:'Switch at the start of the week.'},{label:'On Friday',description:'Switch before the weekend.'}]}
  ];
  const id=database(db=>{
    const id=Number(db.prepare('INSERT INTO task_questions(run_id,questions) VALUES(?,?)').run(0,JSON.stringify(questions)).lastInsertRowid);
    db.prepare('INSERT INTO messages(thread,author,kind,body) VALUES(?,?,?,?)').run(thread,'system','question',JSON.stringify({questionId:id,status:'pending',audience:'human',version:1,questions}));
    return id;
  });
  const browser=await engine.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport,isMobile:viewport.width<500,hasTouch:viewport.width<500});
  page.setDefaultTimeout(7000);
  const requests=[];
  page.on('request',request=>{
    if(request.method()==='POST'&&new URL(request.url()).pathname===`/api/questions/${id}/answer`)requests.push(request.postDataJSON());
  });
  await page.route(/https:\/\/fonts\.(?:googleapis|gstatic)\.com\//,route=>route.abort());
  const ticket=await api('/api/admin/login-ticket','POST',{});
  await page.goto(ticket.value.url);
  await page.goto(`${base}/?question-test#${thread}`);
  await page.getByRole('heading',{name:questions[0].question,exact:true}).waitFor();
  const groups=questions.map(question=>page.getByRole('group',{name:question.question,exact:true}));
  const recommended=groups[0].getByRole('radio',{name:'Team reports Recommended',exact:true});
  await recommended.waitFor();
  assert.equal(await recommended.isChecked(),false);
  assert.equal(await groups[0].getByText('Everyone on the team can open them.').isVisible(),true);
  assert.equal(await groups[0].getByRole('textbox').count(),0);
  assert.equal(await page.getByText('Scheduled report destination from settings.json.').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok((await groups[0].locator('.question-choice').first().boundingBox()).height>=44);
  const send=page.getByRole('button',{name:'Send answers',exact:true});
  await send.click();
  await page.getByText('Choose an answer before sending.',{exact:true}).waitFor();
  assert.deepEqual(requests,[]);
  if(viewport.width<500)await recommended.tap();
  else await page.keyboard.press('Space');
  assert.equal(await recommended.isChecked(),true);
  const other=groups[1].getByRole('radio',{name:'Other',exact:true});
  const custom=groups[1].getByRole('textbox',{name:'Your answer',exact:true});
  if(viewport.width<500){
    await groups[1].getByText('Other',{exact:true}).tap();
    assert.equal(await custom.evaluate(field=>field===document.activeElement),true);
  }else{
    await groups[1].getByRole('radio',{name:'On Friday',exact:true}).focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await other.evaluate(radio=>radio===document.activeElement&&radio.checked),true);
    await page.keyboard.press('Tab');
    assert.equal(await custom.evaluate(field=>field===document.activeElement),true);
  }
  await send.click();
  await page.getByText('Enter your answer for Other.',{exact:true}).waitFor();
  assert.deepEqual(requests,[]);
  await custom.fill('Next Wednesday');
  await groups[1].getByRole('radio',{name:'On Friday',exact:true}).click();
  assert.equal(await custom.count(),0);
  await other.click();
  assert.equal(await custom.inputValue(),'Next Wednesday');
  await send.click();
  const receipt=page.locator('.answer-receipt');
  await receipt.locator('.answer-preview').filter({hasText:'Next Wednesday'}).waitFor();
  assert.equal(await receipt.getAttribute('open'),null);
  await receipt.locator(':scope > summary').click();
  await receipt.locator('.question-recorded-answer').filter({hasText:'Next Wednesday'}).waitFor();
  assert.deepEqual(requests,[{answers:['Team reports','Next Wednesday'],expectedVersion:1,idempotencyKey:`question:${id}:1:human`}]);
  assert.deepEqual(database(db=>JSON.parse(db.prepare('SELECT answers FROM task_questions WHERE id=?').get(id).answers)),['Team reports','Next Wednesday']);
  assert.equal(await send.count(),0);
});

test('activity distinguishes automatic coordination and recovery from a real owner question',()=>{
  const waiting=waitReason=>[{tool:'request_user_input',state:'waiting',waitReason}];
  assert.equal(traceWaitingLabel(waiting('coordination')),'The Orchestrator is resolving a question');
  assert.equal(traceWaitingLabel(waiting('recovery')),'Waiting for automatic recovery');
  assert.equal(traceWaitingLabel(waiting('input')),'Waiting for your answer');
  assert.equal(describeTraceStep({tool:'request_user_input',input:{questions:[{title:'Choose a destination',question:'Internal technical text'}]}}),'Resolving a question: Choose a destination');
});
