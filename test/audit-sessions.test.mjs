import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const marker='PRIVATE_SYNTHETIC_7F3D';
const row={modelProvider:'acme',model:'a',agentId:marker,key:marker,label:marker,sessionId:marker};
const report=(sessions,more={})=>({
  path:marker, count:sessions.length,totalCount:sessions.length,
  hasMore:false,limitApplied:null,activeMinutes:null,sessions,...more,
});
const standard=['--model','acme/a','--check'];
function run(data,exit,args=standard,human=false){
  const input=typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data);
  const result=spawnSync(process.execPath,[cli,'audit-sessions',...args,...human?[]:['--json']],{
    input,encoding:'utf8',timeout:10000,env:{...process.env,OPENCLAW_CONFIG_PATH:marker,OPENCLAW_PROFILE:'../ignored'}
  });
  assert.ifError(result.error);
  assert.equal(result.status,exit,result.stderr);
  assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE_SYNTHETIC|acme|sample-secret|private-url/);
  if(exit===1||exit===2){
    assert.equal(result.stdout,'');
    const {error}=JSON.parse(result.stderr);
    assert.equal(error.handoff.recipient,'end-user');
    assert.equal(error.handoff.decision,'verify-evidence');
    assert.equal(error.handoff.automaticChange,false);
    return error.code;
  }
  assert.equal(result.stderr,'');
  if(human)return result.stdout;
  const dataOut=JSON.parse(result.stdout);
  assert.equal(dataOut.schema,'clawtools.v1');
  assert.equal(dataOut.command,'audit-sessions');
  return dataOut.result;
}

test('old selections and override markers are separate; no identifiers leave the report',()=>{
  const sessions=[row,{...row,modelOverride:'a'}, {...row,model:'b',providerOverride:'acme',modelOverride:'b'},
    {...row,modelProvider:'different'}, {...row,model:'old',agentRuntime:{notes:marker}}];
  const r=run(report(sessions,{activeMinutes:180}),4);
  assert.equal(r.verdict,'different');
  assert.equal(r.activeMinutes,180);
  assert.equal(r.matching,2);
  assert.equal(r.different,3);
  assert.equal(r.unknown,0);
  assert.deepEqual(r.differentRows,[3,4,5]);
  assert.deepEqual(r.overrideRows,[2,3]);
  assert.equal(r.coverage,'session-list-only');
  assert.deepEqual(run(report(sessions,{activeMinutes:180}),0,['--model','acme/a']),r);
});

test('accept documented separate provider field and nested model IDs, compare exact case',()=>{
  const sessions=[{...row,model:'repo/B'}, {...row,model:'repo/B'}];
  assert.equal(run(report(sessions),0,['--model','acme/repo/B','--check']).verdict,'match');
  assert.equal(run(report(sessions),4,['--model','acme/repo/b','--check']).different,2);
});

test('a slash is part of the model ID, not evidence of a missing provider',()=>{
  const r=run(report([{model:'acme/a'},{model:'acme/b',modelProvider:null}]),5);
  assert.deepEqual(r.unknownRows,[1,2]);
  assert.equal(r.matching,0);
  assert.equal(r.different,0);
  assert.equal(r.handoff.decision,'verify-evidence');
  assert.equal(r.handoff.recipient,'end-user');
  assert.equal(r.handoff.automaticChange,false);
});

test('only the end user chooses in OpenClaw; no commands or global changes',()=>{
  assert.equal(run(report([row]),0).handoff,null);
  const diff=report([{...row,model:'b'}]);
  const {handoff}=run(diff,4);
  assert.equal(handoff.recipient,'end-user');
  assert.equal(handoff.surface,'OpenClaw');
  assert.equal(handoff.decision,'review-selection');
  assert.equal(handoff.automaticChange,false);
  assert.equal(handoff.documentation,'https://docs.openclaw.ai/tools/slash-commands');
  assert.match(run(diff,4,standard,true),/Keep an intentional choice/);
  assert.doesNotMatch(JSON.stringify(handoff),/command"|sessions.patch|developer|maintainer/);
  const incomplete=run(report([row,{model:'acme/a'},{...row,model:'b'}]),5);
  assert.equal(incomplete.handoff.decision,'verify-evidence');
  assert.match(incomplete.handoff.message,/Do not switch/);
});

test('missing, invalid, synthetic ACP and unresolved model rows are unknown, not drift',()=>{
  const r=run(report([row,{model:'a'}, {model:null}, {...row,model:'https://private-url'},
    {...row,acpRuntime:true},{...row,modelProvider:''},{...row,modelProvider:[]},
    {...row,modelProvider:'acpx'},{...row,model:'sample-secret\n'}]),5);
  assert.equal(r.matching,1);assert.equal(r.different,0);
  assert.deepEqual(r.unknownRows,[2,3,4,5,6,7,8,9]);
  assert.equal(r.verdict,'inconclusive');
});

test('empty or truncated input cannot pass even when some rows match or differ',()=>{
  assert.equal(run(report([]),5).verdict,'inconclusive');
  const p=run(report([row,{...row,model:'b'}],{limitApplied:2,totalCount:12,hasMore:true}),5);
  assert.equal(p.omitted,10);assert.equal(p.different,1);
  assert.equal(p.verdict,'inconclusive');
  assert.equal(run(report([row],{activeMinutes:45}),0).verdict,'match');
});

test('reject partial protocol, count mismatches, conflicting keys, oversized or malformed JSON',()=>{
  for(const raw of ['', 'sample-secret', Buffer.from([0xff]), {sessions:[row]}, {ok:false,error:marker},
    report([row],{count:2}), report([null]), report([row],{totalCount:2}),
    report([row],{hasMore:true}), report([row],{activeMinutes:-1}),
    JSON.stringify(report([row])).replace('"count":1','"count":2,"count":1')]){
    assert.equal(run(raw,1),'INVALID_SESSIONS');
  }
  assert.equal(run(' '.repeat(8*1024*1024+1),1),'SESSIONS_LIMIT');
});

test('bad flags or unqualified comparison targets are usage errors before reading input',()=>{
  for(const opts of [[],['--model','a'],['--model','acme//a'],['--model','https://private-url'],[...standard,'--config',marker]]){
    assert.equal(run('',2,opts),'USAGE');
  }
});

test('human summary explains row numbering, limited coverage and next action',()=>{
  const t=run(report([row,{...row,model:'b'}],{totalCount:5,hasMore:true,limitApplied:2}),5,standard,true);
  assert.match(t,/Different rows: 2/);
  assert.match(t,/--limit all/);
  assert.match(t,/\/model status/);
  assert.match(t,/not proof/i);
});

test('explicit contradictory model pairs stop a clean check without disclosing the selected model',()=>{
  const input=report([{...row,modelOverride:marker,providerOverride:'acme'}]);
  const r=run(input,5);
  assert.equal(r.verdict,'inconclusive');
  assert.equal(r.matching,1);
  assert.deepEqual(r.selectionConflictRows,[1]);
  assert.equal(r.handoff.decision,'verify-evidence');
  const out=run(input,5,standard,true);
  assert.match(out,/Conflicting selection rows: 1/);
});

test('a conflict keeps all observed differences but never picks a winner',()=>{
  const r=run(report([{...row,model:'b',providerOverride:'acme',modelOverride:marker},row]),5);
  assert.deepEqual(r.differentRows,[1]);
  assert.deepEqual(r.selectionConflictRows,[1]);
  assert.deepEqual(r.overrideRows,[1]);
  assert.equal(r.verdict,'inconclusive');
  assert.equal(r.handoff.automaticChange,false);
});
