import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const temp=mkdtempSync(path.join(realpathSync(tmpdir()),'clawtools-package-'));
function npm(args,cwd){
  // npm supplies its own CLI under `npm run smoke`; do not resolve a shell command.
  if(!process.env.npm_execpath) throw new Error('Run this check with npm run smoke');
  return execFileSync(process.execPath,[process.env.npm_execpath,...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']});
}
try{
  const [built]=JSON.parse(npm(['pack','--json','--offline','--ignore-scripts','--pack-destination',temp],root));
  assert.equal(built.name,'clawtools');
  for(const {path:p} of built.files) assert.match(p,/^(?:package\.json|LICENSE|README(?:_zh-CN)?\.md|ROADMAP\.md|SECURITY\.md|guide\/native-compatibility\.md|src\/(cli|config|native|sessions)\.mjs|examples\/openclaw\.json)$/);
  const consumer=path.join(temp,'consumer');mkdirSync(consumer);
  npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--no-package-lock','--prefix',consumer,path.join(temp,built.filename)],temp);
  const pkg=JSON.parse(readFileSync(path.join(consumer,'node_modules','clawtools','package.json')));
  assert.deepEqual(pkg.dependencies??{},{});
  const bin=path.join(consumer,'node_modules','.bin','clawtools');
  const sample=path.join(consumer,'node_modules','clawtools','examples','openclaw.json');
  const output=process.platform==='win32' ? execFileSync('cmd.exe',['/d','/s','/c','""'+bin+'.cmd" inspect --config "'+sample+'" --json"'],{encoding:'utf8',windowsVerbatimArguments:true}) : execFileSync(bin,['inspect','--config',sample,'--json'],{encoding:'utf8'});
  const report=JSON.parse(output);assert.equal(report.schema,'clawtools.v1');assert.equal(report.result.primary,'lab/small');
  const input=JSON.stringify({count:2,totalCount:2,activeMinutes:null,hasMore:false,sessions:[
    {modelProvider:'lab',model:'small'}, {modelProvider:'lab',model:'large',key:'PRIVATE_KEY_MARKER'}
  ]});
  const audit=process.platform==='win32' ?
    execFileSync('cmd.exe',['/d','/s','/c','""'+bin+'.cmd" audit-sessions --model lab/small --json"'],{input,encoding:'utf8',windowsVerbatimArguments:true}) :
    execFileSync(bin,['audit-sessions','--model','lab/small','--json'],{input,encoding:'utf8'});
  assert.deepEqual(JSON.parse(audit).result.differentRows,[2]);
  assert.doesNotMatch(audit,/PRIVATE_KEY_MARKER|lab\//);
  const script=`import {reviewSessions} from 'clawtools/session-harness';
    const read=async({args})=>JSON.stringify({count:1,totalCount:args.includes('all')?1:2,
      activeMinutes:null,hasMore:!args.includes('all'),sessions:[{agentId:'main',modelProvider:'lab',model:'b'}]});
    console.log(JSON.stringify(await reviewSessions({agent:'main',model:'lab/a',read})));`;
  const sdk=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:consumer,encoding:'utf8'}));
  assert.equal(sdk.reads,2);assert.equal(sdk.action,'inspect-rows');
  assert.deepEqual(sdk.report.differentRows,[1]);
  assert.deepEqual(sdk.handoff,JSON.parse(audit).result.handoff);
  assert.equal(sdk.handoff.recipient,'end-user');
  assert.equal(sdk.handoff.automaticChange,false);
  console.log('PASS: CLI and SDK → same end-user handoff, no session change');
  console.log('PASS: installed session harness → truncated page → full export → inspect');
  console.log('PASS: installed shim → piped session-list comparison');
  console.log('PASS: offline npm pack → install → real CLI shim → inspect synthetic inventory');
} finally {rmSync(temp,{recursive:true,force:true});}
