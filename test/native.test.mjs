import assert from 'node:assert/strict';
import test from 'node:test';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspectNativeConfig, NativeError } from '../src/native.mjs';

const secret = 'SYNTHETIC_NATIVE_SECRET_DO_NOT_PRINT';
const version = '2026.12.8';
const executableSource = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
const file = process.env.OPENCLAW_CONFIG_PATH;
const cfg = JSON.parse(readFileSync(file,'utf8'));
const args = process.argv.slice(2);
const trace = {
  args,
  configPath: file,
  credentialNames: ['OPENAI_API_KEY','CLAWTOOLS_TEST_PARENT_SECRET','NODE_OPTIONS','HTTPS_PROXY'].filter(k=>Object.hasOwn(process.env,k)),
  readonly: process.env.OPENCLAW_CONFIG_READONLY,
  isolatedHome: process.env.HOME === process.cwd() && process.env.OPENCLAW_HOME === process.cwd() && process.env.USERPROFILE === process.cwd(),
  state: process.env.OPENCLAW_STATE_DIR,
  home: process.env.HOME,
  shellDefer: process.env.OPENCLAW_DEFER_SHELL_ENV_FALLBACK,
  update: process.env.OPENCLAW_NO_AUTO_UPDATE,
};
appendFileSync(path.join(directory,'trace.jsonl'),JSON.stringify(trace)+'\\n');
writeFileSync(path.join(process.env.HOME,'synthetic-native-state'),'test-private-state');
const SECRET = 'SYNTHETIC_NATIVE_SECRET_DO_NOT_PRINT';
const expectedVersion = ['--version'];
const expectedValidate = ['config','validate','--json'];
const expectedGet = ['config','get','agents.defaults.model','--json'];
const is = x => JSON.stringify(args) === JSON.stringify(x);
if (trace.credentialNames.length) { console.error(SECRET); process.exit(29); }
console.error('diagnostic:'+SECRET);
if(is(expectedVersion)) {
  if(cfg.mode==='version-bad') console.log('malformed '+SECRET);
  else if(cfg.mode==='version-mismatch') console.log('OpenClaw 2026.10.1 (d62c572)');
  else console.log('OpenClaw 2026.12.8 (d62c572)');
} else if(is(expectedValidate)) {
  if(cfg.mode==='validation-invalid') {
    console.log(JSON.stringify({valid:false,path:file,issues:[{message:SECRET}]}));
    process.exitCode=1;
  } else if(cfg.mode==='validation-mismatch') {
    console.log(JSON.stringify({valid:true,path:path.join(directory,'different.json')}));
  } else if(cfg.mode==='validation-false-zero') {
    console.log(JSON.stringify({valid:false,path:file}));
  } else if(cfg.mode==='validation-bad-output') console.log(SECRET);
  else console.log(JSON.stringify({valid:true,path:file,warnings:[SECRET]}));
} else if(is(expectedGet)) {
  if(cfg.mode==='get-unset') {
    console.log(JSON.stringify({ok:false,error:{type:'cli_error',message:'Config path is valid but unset: agents.defaults.model. The runtime default applies until you set an authored value with openclaw config set agents.defaults.model <value>.'}}));
    process.exitCode=1;
  } else if(cfg.mode==='get-unknown-exit') {
    console.log(JSON.stringify({ok:false,error:{type:'cli_error',message:SECRET}}));
    process.exitCode=1;
  } else if(cfg.mode==='get-nonstandard-exit') process.exitCode=7;
  else if(cfg.mode==='get-invalid-json') console.log(SECRET);
  else if(cfg.mode==='get-error-zero') console.log(JSON.stringify({ok:false,error:{message:SECRET}}));
  else if(cfg.mode==='get-invalid-model') console.log(JSON.stringify({primary:'https://example.invalid/api?key='+SECRET}));
  else if(cfg.mode==='get-invalid-fallbacks') console.log(JSON.stringify({primary:'lab/two',fallbacks:[{apiKey:SECRET}]}));
  else if(cfg.mode==='stdout-limit') process.stdout.write('x'.repeat(1024*1024+1));
  else if(cfg.mode==='stderr-limit') process.stderr.write('x'.repeat(1024*1024+1));
  else if(cfg.mode==='timeout') setTimeout(()=>console.log(JSON.stringify('lab/two')),2000);
  else if(cfg.mode==='mutate') {
    writeFileSync(file,JSON.stringify({mode:'modified'}));
    console.log(JSON.stringify('lab/two'));
  } else if(cfg.mode==='string') console.log(JSON.stringify('lab/one'));
  else if(cfg.mode==='alias') console.log(JSON.stringify({primary:'default-alias',fallbacks:['lab/one','lab/one','other/team/nested:free']}));
  else if(cfg.mode==='fallback-only') console.log(JSON.stringify({fallbacks:['lab/one']}));
  else console.log(JSON.stringify({primary:'lab/two',fallbacks:['other/one','lab/one'],apiKey:SECRET,headers:{Authorization:SECRET},baseUrl:'https://example.invalid/'+SECRET}));
} else { console.error(SECRET); process.exitCode=21; }
`;

const safeError = code => error => error instanceof NativeError && error.code === code && !error.message.includes(secret) && !('stdout' in error) && !('stderr' in error);
async function setup(t, mode = 'normal', { name = 'openclaw', bin = 'openclaw.mjs' } = {}) {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'clawtools-native-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packageDir = path.join(dir, 'package with spaces');
  await mkdir(packageDir);
  const executable = path.join(packageDir, 'openclaw.mjs');
  const manifest = { name, version, bin: { openclaw: bin } };
  await writeFile(path.join(packageDir,'package.json'), JSON.stringify(manifest), {mode:0o600});
  await writeFile(executable, executableSource, {mode:0o700});
  const file = path.join(dir, 'selected config with spaces.json');
  await writeFile(file, JSON.stringify({ mode, apiKey:secret }), {mode:0o600});
  return { dir, packageDir, executable, file, trace: path.join(packageDir,'trace.jsonl') };
}

test('explicit npm entry uses exactly version, validation and narrow get in scrubbed environment', async t => {
  const { executable, file, trace } = await setup(t);
  const before = await readFile(file);
  const beforeStat = await stat(file,{bigint:true});
  const prior = Object.fromEntries(['OPENAI_API_KEY','CLAWTOOLS_TEST_PARENT_SECRET','NODE_OPTIONS','HTTPS_PROXY'].map(key=>[key,process.env[key]]));
  try {
    for(const key of Object.keys(prior)) process.env[key]=secret;
    const result = await inspectNativeConfig(file,{executable});
    assert.deepEqual(result,{
      path:file,nativeVersion:version,valid:true,primary:'lab/two',
      fallbacks:['other/one','lab/one'],providerIds:['lab','other'],
      modelReferences:['lab/one','lab/two','other/one'],
      coverage:'declared-selection-only',providerConnectivity:'not-tested',
    });
    assert.ok(!JSON.stringify(result).includes(secret));
  } finally {
    for(const [key,value] of Object.entries(prior)) if(value===undefined) delete process.env[key]; else process.env[key]=value;
  }
  const invocations = (await readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(invocations.map(x=>x.args),[['--version'],['config','validate','--json'],['config','get','agents.defaults.model','--json']]);
  for(const call of invocations) {
    assert.deepEqual(call.credentialNames,[]);
    assert.equal(call.readonly,'1');
    assert.equal(call.isolatedHome,true);
    assert.equal(call.shellDefer,'1');
    assert.equal(call.update,'1');
    assert.equal(path.dirname(call.state),call.home);
  }
  assert.equal(new Set(invocations.map(x=>x.home)).size,1);
  assert.notEqual(invocations[0].home,os.homedir());
  await assert.rejects(stat(invocations[0].home), {code:'ENOENT'});
  assert.deepEqual(await readFile(file),before);
  const afterStat=await stat(file,{bigint:true});
  assert.equal(afterStat.ino,beforeStat.ino);
  assert.equal(afterStat.mtimeNs,beforeStat.mtimeNs);
});

test('string form, missing authored model, aliases and fallback-only objects', async t => {
  for(const [mode, primary, fallbacks, modelReferences, providerIds] of [
    ['string','lab/one',[],['lab/one'],['lab']],
    ['get-unset',null,[],[],[]],
    ['alias','default-alias',['lab/one','lab/one','other/team/nested:free'],['lab/one','other/team/nested:free'],['lab','other']],
    ['fallback-only',null,['lab/one'],['lab/one'],['lab']],
  ]) {
    await t.test(mode,async sub=>{
      const {executable,file}=await setup(sub,mode);
      const r=await inspectNativeConfig(file,{executable});
      assert.equal(r.primary,primary);assert.deepEqual(r.fallbacks,fallbacks);
      assert.deepEqual(r.modelReferences,modelReferences);assert.deepEqual(r.providerIds,providerIds);
    });
  }
});

test('invalid native responses map to fixed errors without raw output', async t => {
  for(const [mode,code] of [
    ['version-bad','NATIVE_PROTOCOL'],
    ['version-mismatch','NATIVE_PROTOCOL'],
    ['validation-invalid','NATIVE_INVALID_CONFIG'],
    ['validation-mismatch','NATIVE_PROTOCOL'],
    ['validation-false-zero','NATIVE_PROTOCOL'],
    ['validation-bad-output','NATIVE_PROTOCOL'],
    ['get-unknown-exit','NATIVE_EXECUTION'],
    ['get-nonstandard-exit','NATIVE_EXECUTION'],
    ['get-invalid-json','NATIVE_PROTOCOL'],
    ['get-error-zero','NATIVE_PROTOCOL'],
    ['get-invalid-model','NATIVE_PROTOCOL'],
    ['get-invalid-fallbacks','NATIVE_PROTOCOL'],
  ]) {
    await t.test(mode,async sub=>{
      const {executable,file}=await setup(sub,mode);
      const before=await readFile(file);
      await assert.rejects(inspectNativeConfig(file,{executable}),safeError(code));
      assert.deepEqual(await readFile(file),before);
    });
  }
});

test('bounds stdout, stderr and command duration', async t => {
  for(const side of ['stdout-limit','stderr-limit']) {
    await t.test(side,async sub=>{
      const {executable,file}=await setup(sub,side);
      await assert.rejects(inspectNativeConfig(file,{executable}),safeError('NATIVE_OUTPUT_LIMIT'));
    });
  }
  await t.test('timeout',async sub=>{
    const {executable,file}=await setup(sub,'timeout');
    const start=Date.now();
    await assert.rejects(inspectNativeConfig(file,{executable,timeoutMs:500}),safeError('NATIVE_TIMEOUT'));
    assert.ok(Date.now()-start<6000,'time limit must remain bounded');
  });
});

test('detects mutation of selected root config instead of misreporting success', async t => {
  const {executable,file}=await setup(t,'mutate');
  await assert.rejects(inspectNativeConfig(file,{executable}),safeError('NATIVE_CONFIG_CHANGED'));
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{mode:'modified'});
});

test('refuses unsafe launch channels, mismatched package bin and invalid source path', async t => {
  const {executable,file,dir,packageDir}=await setup(t);
  const text=path.join(dir,'openclaw.cmd');
  await writeFile(text,'@echo off\n', {mode:0o700});
  await assert.rejects(inspectNativeConfig(file,{executable:text}),safeError('NATIVE_UNSUPPORTED_EXECUTABLE'));
  await assert.rejects(inspectNativeConfig(file,{executable:'node --version'}),safeError('NATIVE_UNSUPPORTED_EXECUTABLE'));
  await assert.rejects(inspectNativeConfig(file,{executable:path.join(dir,'does-not-exist')}),safeError('NATIVE_NOT_FOUND'));
  await assert.rejects(inspectNativeConfig(path.join(dir,'does-not-exist.json'),{executable}),safeError('INVALID_PATH'));
  await assert.rejects(inspectNativeConfig(dir,{executable}),safeError('INVALID_PATH'));
  await assert.rejects(inspectNativeConfig(file,null),safeError('NATIVE_EXECUTION'));
  const rogue=path.join(packageDir,'another.mjs');
  await writeFile(rogue,'throw new Error("must not execute");',{mode:0o700});
  await assert.rejects(inspectNativeConfig(file,{executable:rogue}),safeError('NATIVE_UNSUPPORTED_EXECUTABLE'));
  const bad=await setup(t,'normal',{name:'unrelated'});
  await assert.rejects(inspectNativeConfig(bad.file,{executable:bad.executable}),safeError('NATIVE_UNSUPPORTED_EXECUTABLE'));
});

test('default resolution supports npm links without executing command shims', async t => {
  const {executable,file,dir}=await setup(t);
  const bin=path.join(dir,'bin');await mkdir(bin);
  if(process.platform==='win32') {
    const packageDirectory=path.join(bin,'node_modules','openclaw');
    await mkdir(packageDirectory,{recursive:true});
    await writeFile(path.join(packageDirectory,'package.json'),JSON.stringify({name:'openclaw',version,bin:{openclaw:'openclaw.mjs'}}));
    await writeFile(path.join(packageDirectory,'openclaw.mjs'),executableSource);
    await writeFile(path.join(bin,'openclaw.cmd'),'@echo off\nexit /b 91\n');
  } else {
    await symlink(executable,path.join(bin,'openclaw'));
  }
  const prior=process.env.PATH;
  try {
    process.env.PATH=bin;
    assert.equal((await inspectNativeConfig(file)).primary,'lab/two');
  } finally { if(prior===undefined) delete process.env.PATH; else process.env.PATH=prior; }
});

test('Windows uses verified physical spelling without changing the public selected path', { skip: process.platform !== 'win32' }, async t => {
  const { executable, dir, trace } = await setup(t);
  const boundary = path.join(dir, 'MixedCaseBoundary');
  await mkdir(boundary);
  const physicalFile = path.join(boundary, 'Selection.json');
  await writeFile(physicalFile, JSON.stringify({ mode: 'normal', apiKey: secret }));
  const lexical = path.join(dir, 'MIXEDCASEBOUNDARY', 'selection.JSON');
  const expected = path.normalize(realpathSync.native(lexical));
  const before = await readFile(physicalFile);
  const result = await inspectNativeConfig(lexical, { executable });
  assert.equal(result.path, path.resolve(lexical));
  assert.equal(result.primary, 'lab/two');
  const invocations = (await readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(invocations.length, 3);
  assert.ok(invocations.every(call => call.configPath === expected));
  assert.deepEqual(await readFile(physicalFile), before);
});

test('Windows refuses directory junctions before handing off the include boundary', { skip: process.platform !== 'win32' }, async t => {
  const { executable, dir, file, trace } = await setup(t);
  const actual = path.join(dir, 'actual-boundary');
  await mkdir(actual);
  await writeFile(path.join(actual, path.basename(file)), JSON.stringify({ mode: 'normal', apiKey: secret }));
  const junction = path.join(dir, 'junction-boundary');
  await symlink(actual, junction, 'junction');
  const alias = path.join(junction, path.basename(file));
  await assert.rejects(inspectNativeConfig(alias, { executable }), safeError('INVALID_PATH'));
  await assert.rejects(stat(trace), { code: 'ENOENT' });
});
