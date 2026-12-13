import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewSessions} from 'clawtools/session-harness';

const secret='DO_NOT_ECHO_7c62';
const row={agentId:'main',key:secret,modelProvider:'lab',model:'a'};
function list(sessions=[row],overrides={}) {
  return JSON.stringify({count:sessions.length,totalCount:sessions.length,
    hasMore:false,activeMinutes:null,sessions,...overrides});
}
async function run(values,extra={}){
  const calls=[];
  const response=await reviewSessions({model:'lab/a',agent:'main',timeoutMs:1000,
    read:async({args,signal})=>{
      assert.equal(signal.aborted,false);
      assert.equal(Object.isFrozen(args),true);
      calls.push(args);
      const input=values[calls.length-1];
      if(input instanceof Error) throw input;
      return input;
    }, ...extra});
  assert.doesNotMatch(JSON.stringify(response),/DO_NOT_ECHO|lab\/|agent:|main/);
  assert.equal(response.schema,'clawtools.session-review.v1');
  assert.equal(response.reads,calls.length);
  if(response.action==='accept-list') assert.equal(response.handoff,null);
  else {
    assert.equal(response.handoff.recipient,'end-user');
    assert.equal(response.handoff.surface,'OpenClaw');
    assert.equal(response.handoff.automaticChange,false);
    assert.equal(response.handoff.decision,response.action==='hold'?'verify-evidence':'review-selection');
    if(response.report) assert.deepEqual(response.report.handoff,response.handoff);
  }
  return {response,calls};
}
test('routine pass uses a single bounded read and never asks a planner',async()=>{
  const {response,calls}=await run([Buffer.from(list())]);
  assert.deepEqual(calls,[['sessions','--agent','main','--json']]);
  assert.equal(response.action,'accept-list');
  assert.deepEqual(response.reasons,[]);
});
test('truncation re-reads once; full snapshot supersedes, never merges with old evidence',async()=>{
  const partial=list([{...row,model:'obsolete'}],{totalCount:5,hasMore:true});
  const {response,calls}=await run([partial,list([row,row])]);
  assert.equal(response.action,'accept-list');
  assert.equal(response.report.count,2);
  assert.equal(response.report.different,0);
  assert.deepEqual(calls[1],['sessions','--agent','main','--json','--limit','all']);
  assert.equal((await run([partial,partial])).response.action,'hold');
  assert.deepEqual((await run([partial,partial])).response.reasons,['omitted-rows','model-difference']);
  const failed=(await run([partial,new Error(secret)])).response;
  assert.equal(failed.report,null);
  assert.deepEqual(failed.reasons,['source-unavailable']);
});
test('different, empty and unknown lists get deterministic actions; no blind retry',async()=>{
  const changed=(await run([list([{...row,model:'b',modelOverride:secret}])])).response;
  assert.equal(changed.action,'inspect-rows');
  assert.deepEqual(changed.reasons,['model-difference']);
  assert.deepEqual(changed.report.overrideRows,[1]);
  assert.deepEqual((await run([list([])])).response.reasons,['empty-list']);
  assert.deepEqual((await run([list([{...row,model:null}])])).response.reasons,['unknown-model']);
});
test('scope mismatch, invalid input and malformed upstream reports never pass',async()=>{
  for(const bad of [list([{...row,agentId:'other'}]),list([row],{activeMinutes:30}),list([row],{allAgents:true})]){
    const {response}=await run([bad]);
    assert.deepEqual(response.reasons,['wrong-scope']);
    assert.equal(response.report,null);
  }
  for(const bad of [secret,{},null,Buffer.from([0xff])]){
    const {response}=await run([bad]);
    assert.deepEqual(response.reasons,['invalid-export']);
  }
  for(const opts of [{agent:'--all-agents'},{agent:'main; echo '+secret},{model:'alias'},{timeoutMs:0}]){
    assert.deepEqual((await run([],opts)).response.reasons,['invalid-request']);
  }
});
test('missing provider never infers a selection or triggers any automatic change',async()=>{
  for(const model of ['lab/a','lab/b','lab/repo/family']){
    const {response,calls}=await run([list([{agentId:'main',model}])]);
    assert.equal(response.action,'hold');
    assert.deepEqual(response.reasons,['unknown-model']);
    assert.equal(response.handoff.recipient,'end-user');
    assert.deepEqual(calls,[['sessions','--agent','main','--json']]);
  }
});

test('unresponsive reads are aborted, never retried or treated as a clean result',async()=>{
  let calls=0,aborted=false;
  const result=await reviewSessions({agent:'main',model:'lab/a',timeoutMs:30,read:({signal})=>{
    calls++;
    signal.addEventListener('abort',()=>{aborted=true;});
    return new Promise(()=>{});
  }});
  assert.equal(aborted,true);
  assert.equal(calls,1);
  assert.equal(result.action,'hold');
  assert.equal(result.handoff.recipient,'end-user');
  assert.deepEqual(result.reasons,['read-timeout']);
});

test('a matching display with a contradictory stored choice cannot pass',async()=>{
  for(const selected of [
    {providerOverride:'lab',modelOverride:secret},
    {providerOverride:secret,modelOverride:'a'},
    {providerOverride:'lab',modelOverride:'nested/a'},
  ]){
    const {response,calls}=await run([list([row,{...row,...selected}])]);
    assert.equal(response.action,'hold');
    assert.deepEqual(response.reasons,['selection-conflict']);
    assert.equal(response.report.matching,2);
    assert.deepEqual(response.report.selectionConflictRows,[2]);
    assert.equal(response.handoff.decision,'verify-evidence');
    assert.equal(calls.length,1);
  }
});

test('matching overrides and incomplete markers do not invent a second model identity',async()=>{
  const {response}=await run([list([
    {...row,providerOverride:'lab',modelOverride:'a'},
    {...row,providerOverride:secret},
    {...row,modelOverride:secret},
  ])]);
  assert.equal(response.action,'accept-list');
  assert.deepEqual(response.report.selectionConflictRows,[]);
  assert.deepEqual(response.report.overrideRows,[1,2,3]);
});
