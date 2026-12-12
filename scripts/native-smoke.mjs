#!/usr/bin/env node
/**
 * Opt-in genuine OpenClaw acceptance smoke. No installed/configured user state
 * is selected. Set CLAWTOOLS_OPENCLAW_BIN to an absolute trusted OpenClaw JS
 * entry (e.g. the pinned npm package's openclaw.mjs). Optionally set
 * CLAWTOOLS_OPENCLAW_VERSION to assert an exact numeric version in CI.
 * No shell, network/model commands, or real provider credentials are used.
 * References: https://docs.openclaw.ai/cli/config
 *             https://docs.openclaw.ai/gateway/config-secrets-env
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const nativeBin = process.env.CLAWTOOLS_OPENCLAW_BIN;
if (!nativeBin || !path.isAbsolute(nativeBin) || !/\.(?:mjs|js)$/i.test(nativeBin) || !fs.existsSync(nativeBin) || !fs.lstatSync(nativeBin).isFile()) {
  console.error('NOT RUN: Set CLAWTOOLS_OPENCLAW_BIN to an absolute trusted OpenClaw JavaScript entry file.');
  process.exit(2);
}
const expectedVersion = process.env.CLAWTOOLS_OPENCLAW_VERSION;
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const temporary = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'clawtools-native-smoke-'));
const home = path.join(temporary,'home');
fs.mkdirSync(home,{mode:0o700});
const state = path.join(home,'state');
fs.mkdirSync(state,{mode:0o700});
const marker = 'CLAWTOOLS_NATIVE_SYNTHETIC_NOT_REAL_SECRET';
const fixture = (name, raw) => {
  const target = path.join(state,name);
  fs.writeFileSync(target,raw,{mode:0o600});
  if (process.platform !== 'win32') fs.chmodSync(target,0o600);
  return target;
};
// Only synthetic fields, endpoints and config paths. Do not inherit provider
// credentials, an existing OpenClaw home, profile, or config from the parent.
const childEnv = Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','ComSpec','COMSPEC','PATHEXT'].flatMap(key => Object.hasOwn(process.env,key) ? [[key,process.env[key]]] : []));
Object.assign(childEnv,{
  HOME:home, USERPROFILE:home, OPENCLAW_HOME:home, OPENCLAW_STATE_DIR:state,
  OPENCLAW_CONFIG_READONLY:'1', NO_COLOR:'1', TERM:'dumb', LANG:'C.UTF-8',
});
const resultKeys = ['coverage','fallbacks','modelReferences','nativeVersion','path','primary','providerConnectivity','providerIds','valid'];
const includedAgents = fixture('agents.json5',`{
  defaults: {
    model: { primary: 'lab/one', fallbacks: ['lab/one'] },
    modelPolicy: { allow: ['lab/*'] },
    models: { 'lab/one': { alias: 'one' }, 'lab/two': { alias: 'two' } },
  },
}`);
fixture('models.json5',`{
  mode: 'merge',
  providers: {
    lab: {
      baseUrl: 'https://example.invalid/${marker}',
      api: 'openai-completions',
      apiKey: '${marker}_API',
      headers: { Authorization: '${marker}_HEADER', 'X-Research-Label': '${marker}_LABEL' },
      models: [{id:'one',name:'${marker}_NAME'}, {id:'two',name:'Synthetic two'}, {id:'unused',name:'Synthetic unused'}],
    },
  },
}`);
const merged = fixture('included.json',`// root comment, unquoted keys and trailing comma
{
  agents: {
    $include: './agents.json5',
    defaults: { model: { primary: 'lab/two' } }, // sibling override
  },
  models: { $include: './models.json5' },
}`);
fixture('override.json5',`{defaults:{model:{primary:'lab/two'}}}`);
const arrayMerged = fixture('array-includes.json',`{agents:{$include:['./agents.json5','./override.json5']},models:{$include:'./models.json5'}}`);
fixture('nested-agents.json5',`{defaults:{$include:'./nested-defaults.json5'}}`);
fixture('nested-defaults.json5',`{model:'lab/one',modelPolicy:{allow:['lab/*']}}`);
const shorthand = fixture('nested-includes.json',`{agents:{$include:'./nested-agents.json5'},models:{$include:'./models.json5'}}`);
const reversed = fixture('reversed.json5',`{agents:{defaults:{model:{primary:'lab/two',fallbacks:['lab/one','lab/two']}}},models:{$include:'./models.json5'}}`);
const forward = fixture('forward.json5',`{agents:{defaults:{model:{primary:'lab/two',fallbacks:['lab/two','lab/one']}}},models:{$include:'./models.json5'}}`);
const minimal = fixture('minimal.json',`{agents:{defaults:{}}}`);
const invalidSchema = fixture('invalid.json',`{gateway:{port:'${marker}_INVALID_PORT'}}`);
const invalidSyntax = fixture('malformed.json',`{agents:{defaults:{model:'${marker}_UNTERMINATED}}}`);
const absentInclude = fixture('missing-include.json',`{agents:{$include:'./${marker}_ABSENT.json5'}}`);
const ambientSelection = fixture('ambient-selection.json',`{agents:{defaults:{model:{primary:'\${CLAWTOOLS_NATIVE_SMOKE_MODEL}'}}},models:{$include:'./models.json5'}}`);
const absentConfig = path.join(state,'never-created.json');
childEnv.OPENCLAW_CONFIG_PATH = minimal; // deliberately not the explicit target for other cases
childEnv.CLAWTOOLS_NATIVE_SMOKE_MODEL = 'lab/two'; // must not be forwarded into the native child

function snapshot(directory) {
  const entries = [];
  function walk(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const candidate=path.join(current,name), stat=fs.lstatSync(candidate);
      const relative=path.relative(directory,candidate);
      if(stat.isDirectory()){ entries.push([relative,'directory']);walk(candidate); }
      else if(stat.isFile()) entries.push([relative,createHash('sha256').update(fs.readFileSync(candidate)).digest('hex'),stat.mode & 0o777]);
      else entries.push([relative,'unexpected-type']);
    }
  }
  walk(directory); return entries;
}
const before = snapshot(home);
let pass=0,fail=0;
function check(name, fn) {
  try { fn();pass++;console.log(`PASS ${name}`); }
  catch(error){ fail++; console.log(`FAIL ${name}: ${error instanceof Error ? error.message.split('\n')[0] : 'assertion failed'}`); }
}
function invoke(config, expectedExit, entry=nativeBin) {
  const proc=spawnSync(process.execPath,[cli,'inspect-native','--config',config,'--native-bin',entry,'--json'],{
    cwd:home,env:childEnv,encoding:'utf8',timeout:90000,maxBuffer:1024*1024,
  });
  assert.ok(!proc.error,'native acceptance process did not complete');
  assert.ok(!proc.stdout.includes(marker) && !proc.stderr.includes(marker),'native output exposed a synthetic secret, label, URL, or path');
  assert.equal(proc.status,expectedExit,'unexpected process exit code');
  if(expectedExit===0){
    assert.equal(proc.stderr,'','unexpected diagnostics in successful machine response');
    const parsed=JSON.parse(proc.stdout);assert.equal(parsed.schema,'clawtools.v1');assert.equal(parsed.command,'inspect-native');
    assert.deepEqual(Object.keys(parsed.result).sort(),resultKeys);
    return parsed.result;
  }
  assert.equal(proc.stdout,'','error must not be a successful stdout result');
  const parsed=JSON.parse(proc.stderr);assert.equal(parsed.schema,'clawtools.v1');assert.equal(typeof parsed.error?.code,'string');
  return parsed.error;
}
function runComparison(args, expectedExit=0) {
  const proc=spawnSync(process.execPath,[cli,...args,'--native-bin',nativeBin,'--json'],{
    cwd:home,env:childEnv,encoding:'utf8',timeout:150000,maxBuffer:1024*1024,
  });
  assert.ifError(proc.error);
  assert.equal(proc.status,expectedExit,'unexpected drift command exit status');
  assert.equal(proc.stderr,'');
  assert.ok(!proc.stdout.includes(marker) && !proc.stdout.includes('json5') && !proc.stdout.includes('included.json'));
  const parsed=JSON.parse(proc.stdout);
  assert.equal(parsed.schema,'clawtools.v1');
  assert.equal(parsed.command,args[0]);
  return parsed.result;
}
function selection(f,primary,fallbacks,refs,providerIds) {
  const result=invoke(f,0);
  assert.equal(path.normalize(result.path),path.normalize(f));
  assert.match(result.nativeVersion,/^\d{4}\.\d+\.\d+$/);
  if(expectedVersion)assert.equal(result.nativeVersion,expectedVersion);
  assert.equal(result.valid,true);assert.equal(result.primary,primary);
  assert.deepEqual(result.fallbacks,fallbacks);assert.deepEqual(result.modelReferences,refs);assert.deepEqual(result.providerIds,providerIds);
  assert.equal(result.coverage,'declared-selection-only');assert.equal(result.providerConnectivity,'not-tested');
}
try {
  check('JSON5 and sibling override resolve selection without exposing provider metadata',()=>selection(merged,'lab/two',['lab/one'],['lab/one','lab/two'],['lab']));
  check('array includes merge in native order',()=>selection(arrayMerged,'lab/two',['lab/one'],['lab/one','lab/two'],['lab']));
  check('nested include and native string shorthand remain readable',()=>selection(shorthand,'lab/one',[],['lab/one'],['lab']));
  check('valid unset default model is not confused with runtime availability',()=>selection(minimal,null,[],[],[]));
  check('invalid native schema returns sanitized failure',()=>assert.equal(invoke(invalidSchema,1).code,'NATIVE_INVALID_CONFIG'));
  check('malformed JSON5 returns sanitized failure',()=>assert.equal(invoke(invalidSyntax,1).code,'NATIVE_INVALID_CONFIG'));
  check('missing include returns sanitized failure without revealing its raw name',()=>assert.equal(invoke(absentInclude,1).code,'NATIVE_INVALID_CONFIG'));
  check('ambient model environment value is not silently forwarded into native child',()=>{
    const error=invoke(ambientSelection,1);
    assert.ok(['NATIVE_INVALID_CONFIG','NATIVE_PROTOCOL','NATIVE_EXECUTION'].includes(error.code));
  });
  check('missing configuration fails without creating any file',()=>{invoke(absentConfig,1);assert.equal(fs.existsSync(absentConfig),false);});
  check('missing native entry does not fall back to a PATH executable',()=>{assert.equal(invoke(merged,1,path.join(temporary,`${marker}_ABSENT.mjs`)).code,'NATIVE_NOT_FOUND');});
  check('different include layouts resolve to the same native defaults',()=>{
    const result=runComparison(['compare-native','--config',merged,'--against',arrayMerged,'--check']);
    assert.equal(result.equal,true);
    assert.equal(result.fromDigest,result.toDigest);
  });
  check('fallback order alone is detectable by an automation',()=>{
    const result=runComparison(['compare-native','--config',forward,'--against',reversed,'--check'],4);
    assert.equal(result.primary.changed,false);
    assert.equal(result.fallbacks.changed,true);
    assert.deepEqual(result.fallbacks.from,['lab/two','lab/one']);
    assert.deepEqual(result.fallbacks.to,['lab/one','lab/two']);
  });
  check('portable selection digest detects drift with no model IDs or paths exposed',()=>{
    const {digest}=runComparison(['inspect-native','--config',merged,'--digest']);
    assert.match(digest,/^ocsel-v1:[a-f0-9]{64}$/);
    const result=runComparison(['compare-native','--config',shorthand,'--against-digest',digest,'--check'],4);
    assert.deepEqual(Object.keys(result).sort(),['digest','equal','expectedDigest']);
    assert.equal(result.equal,false);
    assert.equal(result.expectedDigest,digest);
  });
  check('real SDK store → sessions --json → independent mismatch and override counts',()=>{
    const dir=path.join(temporary,'session-fixture');
    fs.mkdirSync(dir,{mode:0o700});
    const file=path.join(dir,'openclaw.json');
    fs.writeFileSync(file,JSON.stringify({agents:{defaults:{model:{primary:'lab/two'}}}}),{mode:0o600});
    const env={...childEnv,HOME:dir,USERPROFILE:dir,OPENCLAW_HOME:dir,OPENCLAW_STATE_DIR:path.join(dir,'state'),
      OPENCLAW_CONFIG_PATH:file, OPENCLAW_OFFLINE:'1',OPENCLAW_NO_AUTO_UPDATE:'1',CLAWTOOLS_FIXTURE_OPENCLAW:nativeBin};
    const run=(args,input)=>spawnSync(process.execPath,args,{cwd:dir,env,input,encoding:'utf8',timeout:90000});
    const seed=run([fileURLToPath(new URL('./seed-sessions.mjs',import.meta.url))]);
    assert.ifError(seed.error);
    // Only this disposable, synthetic SDK invocation has diagnostic output.
    // Restrict it to the exception class/code and first error line, never
    // a minified source line, full environment, config, or nested error dump.
    if(seed.status!==0) {
      const error=seed.stderr.split(/\r?\n/).find(s=>/^[A-Za-z]*Error(?: \[\w+\])?:/.test(s));
      const frame=seed.stderr.split(/\r?\n/).find(s=>/^ +at /.test(s));
      console.log('SDK seed failure:',(error??'no diagnostic').slice(0,240),(frame??'').slice(0,170));
    }
    assert.equal(seed.status,0,'failed to seed the upstream synthetic session store');
    const list=run([nativeBin,'sessions','--agent','main','--limit','all','--json']);
    assert.ifError(list.error);
    assert.equal(list.status,0,'upstream session export failed');
    const audit=run([cli,'audit-sessions','--model','lab/two','--json','--check'],list.stdout);
    assert.ifError(audit.error);
    assert.equal(audit.status,4,'expected a model difference');
    assert.equal(audit.stderr,'');
    assert.doesNotMatch(audit.stdout,/synthetic|agent:main|lab|openclaw-agent/);
    const r=JSON.parse(audit.stdout).result;
    assert.equal(r.handoff.recipient,'end-user');
    assert.equal(r.handoff.surface,'OpenClaw');
    assert.equal(r.handoff.automaticChange,false);
    assert.equal(r.matching,2);assert.equal(r.different,2);assert.equal(r.unknown,0);
    const rows=JSON.parse(list.stdout).sessions;
    assert.deepEqual(r.overrideRows.map(n=>rows[n-1].sessionId),['synthetic-2']);
    assert.deepEqual(r.differentRows.map(n=>rows[n-1].sessionId).sort(),['synthetic-0','synthetic-2']);
  });
  check('all synthetic home and source content hashes and modes unchanged',()=>{assert.deepEqual(snapshot(home),before);assert.equal(fs.existsSync(includedAgents),true);});
  console.log(`Native acceptance: ${pass} passed, ${fail} failed.`);
  process.exitCode=fail?1:0;
} finally {
  // The target is the exact directory this process created with mkdtempSync.
  fs.rmSync(temporary,{recursive:true,force:true});
}
