import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {chatMessageView,coordinatorActivity,staleDispatch} from '../runtime/chat-activity.js';

function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE runs(id INTEGER PRIMARY KEY,bot_id,thread,parent_run,source,status,ended_at,delegation_scope);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,thread,run_id,kind,body,created_at);
    CREATE TABLE tool_calls(run_id,name,state,result);
    INSERT INTO runs VALUES
      (1,22,'bot:22',NULL,'user','done',1,'legacy'),
      (2,2,'bot:2',1,'Orchestrator','done',2,'execution'),
      (3,22,'bot:22',NULL,'api','done',3,'legacy'),
      (4,22,'room:8',NULL,'user','done',4,'legacy'),
      (5,2,'bot:2',4,'Orchestrator','running',NULL,'execution'),
      (6,22,'bot:22',NULL,'user','running',NULL,'legacy'),
      (7,22,'bot:22',NULL,'api','done',7,'legacy'),
      (8,2,'bot:2',7,'Orchestrator','queued',NULL,'execution');
    INSERT INTO tool_calls VALUES
      (1,'ask_worker','done','{"runId":2,"status":"queued"}'),
      (3,'worker_result','done','{"id":2,"status":"done","ended_at":2,"reply":"DO NOT COPY"}'),
      (3,'shared_note','done','{"key":"project/current.md","saved":true}'),
      (4,'shared_note','done','{"key":"private/current.md","saved":true}');`);
  const q=sql=>db.prepare(sql);
  return {q,run:q('select * from runs where id=6').get()};
}
test('chat uses later same-coordinator collections and live state, without importing unrelated transcripts',t=>{
  const {q,run}=fixture(t);
  const view=coordinatorActivity(q,run,'Run 5?',{notes:true});
  assert.match(view.text,/Run #2 .*done, inactive, result collected by #3/);
  assert.match(view.text,/Run #8 .*queued/);
  assert.match(view.text,/project\/current.md/);
  assert.doesNotMatch(view.text,/DO NOT COPY|private|Run #5/);
  assert.doesNotMatch(coordinatorActivity(q,run,'').text,/current.md/);
  for(const override of [{source:'api'},{thread:'room:8'},{parent_run:1},{bot_id:8}])
    assert.equal(coordinatorActivity(q,{...run,...override},''),null);
  for(const reply of ['Run #2 has not been collected','run 2 (just dispatched)','Task #2 is still queued','Run #2 is working'])assert.equal(staleDispatch(reply,view).id,2);
  for(const reply of ['Run #2 was queued','Run 8 is queued','Run #5 is running'])assert.equal(staleDispatch(reply,view),null);
  q("update runs set status='running',ended_at=NULL where id=2").run();
  assert.doesNotMatch(coordinatorActivity(q,run,'').text,/collected by/);
});
test('chat drops stale progress after a stop or restart without altering evidence or an active wait',t=>{
  const {q}=fixture(t);
  const m={id:10,run_id:2,thread:'bot:2',kind:'trace',created_at:1,body:'{"status":"running","steps":[{"state":"running"}]}'};
  assert.deepEqual(JSON.parse(chatMessageView(q,m).body),{status:'done',ended:2000,steps:[{state:'interrupted'}]});
  assert.equal(JSON.parse(m.body).status,'running');
  q("update runs set status='waiting_input',ended_at=NULL where id=2").run();
  assert.equal(chatMessageView(q,m),m);
  q("insert into messages values(11,'bot:2',2,'trace','{}',3)").run();
  assert.equal(JSON.parse(chatMessageView(q,m).body).status,'interrupted');
  assert.equal(chatMessageView(q,{...m,id:11}).body,m.body);
  q("update runs set status='paused',ended_at=4 where id=2").run();
  assert.equal(JSON.parse(chatMessageView(q,{...m,id:11,body:'{"status":"queued"}'}).body).status,'paused');
  const note={...m,kind:'note',body:'Context added to task #2. It will be read at the next model step; current work continues.'};
  assert.equal(chatMessageView(q,note).body,'Context saved with task #2 (paused).');
});
