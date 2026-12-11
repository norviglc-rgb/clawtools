import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Black-box tests exercise the public CLI in separate processes, using only
// synthetic credentials and disposable configurations. Do not access HOME.
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const sentinel = 'QA_SYNTHETIC_NOT_REAL_SECRET_695EAC';
const posix = process.platform !== 'win32';
const linux = process.platform === 'linux';
const fixture = (primary = 'alpha/one') => ({
  models: { providers: {
    alpha: { baseUrl: `http://fake.invalid/${sentinel}`, apiKey: sentinel,
      headers: { Authorization: sentinel }, models: [{id:'one',name:sentinel}, {id:'two'}, {id:'nested/model'}] },
    beta: { models: [{id:'one'}] },
  } },
  agents: {
    defaults: { model: {primary, fallbacks:['beta/one']}, workspace:'x',
      models:{'beta/one':{params:{secret:sentinel}}}, modelPolicy:{allow:[]} },
    entries: { test: {model:'beta/one'} },
  },
  other: { opaque: [1,sentinel] },
});
function setup(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'clawtools-qa-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = name => path.join(dir,name);
  function config(name, raw = fixture(), mode = 0o600) {
    const f = file(name);
    fs.writeFileSync(f, typeof raw === 'string' ? raw : JSON.stringify(raw,null,2), {mode});
    if (posix) fs.chmodSync(f,mode);
    return f;
  }
  function call(args, exit=0, env={}) {
    const proc = spawnSync(process.execPath,[cli,...args,'--json'],{
      encoding:'utf8', cwd:dir, timeout:10000,
      env:{...process.env, HOME:dir, USERPROFILE:dir, OPENCLAW_CONFIG_PATH:'', OPENCLAW_STATE_DIR:'', OPENCLAW_HOME:'', OPENCLAW_PROFILE:'', ...env},
    });
    assert.ifError(proc.error);
    assert.equal(proc.stdout.includes(sentinel) || proc.stderr.includes(sentinel),false,'synthetic confidential value in output');
    assert.equal(proc.status,exit,`expected exit=${exit}; got ${proc.status}; ${proc.stderr}`);
    if (exit) {
      assert.equal(proc.stdout,'');
      const data=JSON.parse(proc.stderr); assert.equal(data.schema,'clawtools.v1'); return data.error;
    }
    assert.equal(proc.stderr,'');
    const data=JSON.parse(proc.stdout); assert.equal(data.schema,'clawtools.v1'); return data.result;
  }
  const plan = (f,target,p) => call(['plan','--config',f,'--model',target,'--out',p]);
  const apply = (f,p,exit=0) => call(['apply','--config',f,'--plan',p],exit);
  return {dir,file,config,call,plan,apply};
}
const read = f => fs.readFileSync(f);
const unchanged = (f,bytes) => assert.ok(read(f).equals(bytes),'file bytes changed');
const mode = f => fs.statSync(f).mode & 0o777;

test('CLI machine help and version',t=>{
  const {call}=setup(t); assert.equal(call(['help']).version,'0.3.0'); assert.equal(call(['version']).version,'0.3.0');
});

test('inspect redacts confidential values; canonical nested IDs are sorted and deduplicated',t=>{
  const {config,call}=setup(t), f=config('a.json'), old=read(f);
  const r=call(['inspect','--config',f]); assert.equal(r.primary,'alpha/one');
  assert.deepEqual(r.modelReferences,['alpha/nested/model','alpha/one','alpha/two','beta/one']); unchanged(f,old);
});

test('compare reports different primary and leaves both configurations unchanged',t=>{
  const {config,call}=setup(t), a=config('a.json'),b=config('b.json',fixture('alpha/two')),aold=read(a),bold=read(b);
  const r=call(['compare','--config',a,'--against',b]); assert.equal(r.equal,false);
  assert.deepEqual(r.primary,{from:'alpha/one',to:'alpha/two'}); assert.deepEqual(r.added,[]); assert.deepEqual(r.removed,[]);
  unchanged(a,aold); unchanged(b,bold);
});

test('explicit config takes precedence over OPENCLAW_CONFIG_PATH',t=>{
  const {config,call}=setup(t),a=config('a.json'),b=config('b.json',fixture('alpha/two'));
  assert.equal(call(['inspect','--config',a],0,{OPENCLAW_CONFIG_PATH:b}).primary,'alpha/one');
});

test('config path, state dir and home fallback work without reading actual HOME',t=>{
  const {config,call,file}=setup(t),b=config('b.json',fixture('alpha/two'));
  assert.equal(call(['inspect'],0,{OPENCLAW_CONFIG_PATH:b}).primary,'alpha/two');
  const state=file('state');fs.mkdirSync(state);fs.copyFileSync(b,path.join(state,'openclaw.json'));
  assert.equal(call(['inspect'],0,{OPENCLAW_STATE_DIR:state}).primary,'alpha/two');
  const home=file('.openclaw');fs.mkdirSync(home);fs.copyFileSync(b,path.join(home,'openclaw.json'));
  assert.equal(call(['inspect']).primary,'alpha/two');
});

test('explicit configuration required for plan; missing inspect path does not create',t=>{
  const {call,file}=setup(t); assert.equal(call(['plan','--model','alpha/one'],2).code,'USAGE');
  const f=file('missing.json'); assert.equal(call(['inspect','--config',f],1).code,'NOT_FOUND'); assert.equal(fs.existsSync(f),false);
});

test('preview saves a minimal plan and leaves configuration bytes unchanged',t=>{
  const {config,plan,file}=setup(t), a=config('a.json'), p=file('a.plan'), old=read(a);
  const r=plan(a,'alpha/two',p);assert.equal(r.changed,true);assert.equal(r.primary.from,'alpha/one');
  if(posix) assert.equal(mode(p),0o600);
  assert.equal(read(p).toString().includes(sentinel),false); unchanged(a,old);
});

test('plan output never overwrites an existing plan or the active config',t=>{
  const {config,plan,call,file}=setup(t),a=config('a.json'),p=file('a.plan'),old=read(a);
  plan(a,'alpha/two',p);const saved=read(p);
  for(const dest of [p,a]) assert.equal(call(['plan','--config',a,'--model','alpha/one','--out',dest],1).code,'OUTPUT_EXISTS');
  unchanged(a,old);unchanged(p,saved);
});

test('wrong explicit destination conflicts before any file mutation',t=>{
  const {config,plan,apply,file}=setup(t),a=config('a.json'),b=config('b.json'),p=file('a.plan'),aold=read(a),bold=read(b);
  plan(a,'alpha/two',p);assert.equal(apply(b,p,3).code,'PLAN_PATH_MISMATCH'); unchanged(a,aold);unchanged(b,bold);
});

test('apply changes only the primary token, retains mode, and cleans temporary artifacts',{skip:!linux},t=>{
  const {config,plan,apply,file,dir}=setup(t),a=config('a.json'),p=file('a.plan'),old=read(a);
  plan(a,'alpha/two',p);const r=apply(a,p);assert.equal(r.changed,true);assert.equal(r.primary,'alpha/two');assert.equal(mode(a),0o600);
  assert.equal(read(a).toString(),old.toString().replace('"primary": "alpha/one"','"primary": "alpha/two"'));
  assert.deepEqual(fs.readdirSync(dir).filter(n=>n.includes('.clawtools')),[]);
});

test('replay rejects stale plan after successful apply',{skip:!linux},t=>{
  const {config,plan,apply,file}=setup(t), a=config('a.json'),p=file('a.plan');plan(a,'alpha/two',p);apply(a,p);
  const now=read(a);assert.equal(apply(a,p,3).code,'CONFLICT');unchanged(a,now);
});

test('new no-op leaves inode, mtime and bytes unchanged',t=>{
  const {config,plan,apply,file}=setup(t), a=config('a.json'),p=file('a.plan'),old=read(a),s=fs.statSync(a,{bigint:true});
  assert.equal(plan(a,'alpha/one',p).changed,false);assert.equal(apply(a,p).changed,false);
  const end=fs.statSync(a,{bigint:true});assert.equal(end.ino,s.ino);assert.equal(end.mtimeNs,s.mtimeNs);unchanged(a,old);
});

test('external edit after preview conflicts and preserves that edit',t=>{
  const {config,plan,apply,file}=setup(t),a=config('a.json'),p=file('a.plan');plan(a,'alpha/two',p);fs.appendFileSync(a,'\n');
  const now=read(a);assert.equal(apply(a,p,3).code,'CONFLICT');unchanged(a,now);
});

test('string primary shorthand remains string, unrelated bytes unchanged',{skip:!linux},t=>{
  const {config,plan,apply,file}=setup(t),o=fixture();o.agents.defaults.model='alpha/one';
  const a=config('a.json',o),p=file('a.plan'),old=read(a).toString();plan(a,'alpha/two',p);apply(a,p);
  assert.equal(read(a).toString(),old.replace('"model": "alpha/one"','"model": "alpha/two"'));
});

test('nested model IDs round-trip exactly',{skip:!linux},t=>{
  const {config,plan,apply,call,file}=setup(t),a=config('a.json'),p=file('a.plan');plan(a,'alpha/nested/model',p);apply(a,p);
  assert.equal(call(['inspect','--config',a]).primary,'alpha/nested/model');
});

test('unknown model fails without saving a plan',t=>{
  const {config,call,file}=setup(t),a=config('a.json'),p=file('a.plan'),old=read(a);
  assert.equal(call(['plan','--config',a,'--model','unknown/x','--out',p],1).code,'INVALID_MODEL');assert.equal(fs.existsSync(p),false);unchanged(a,old);
});

test('invalid JSON, JSON5 and duplicate keys fail with confidential diagnostics',t=>{
  const {config,call}=setup(t);
  for(const [name,raw,code] of [['json5',`{foo:'${sentinel}'}`,'INVALID_JSON'],['broken',`{"key":"${sentinel}"`,'INVALID_JSON'],['dup',`{"foo":"${sentinel}","foo":0}`,'DUPLICATE_KEY']]){
    const f=config(`${name}.json`,raw),old=read(f);assert.equal(call(['inspect','--config',f],1).code,code);unchanged(f,old);
  }
});

test('$include is rejected without editing the file',t=>{
  const {config,call}=setup(t),f=config('a.json',{$include:sentinel}),old=read(f);
  assert.equal(call(['inspect','--config',f],1).code,'UNSUPPORTED_INCLUDE');unchanged(f,old);
});

test('malformed plan rejected without mutating source',t=>{
  const {config,apply}=setup(t),a=config('a.json'),q=config('bad.plan',`{"secret":"${sentinel}"}`),old=read(a);
  assert.equal(apply(a,q,1).code,'INVALID_PLAN');unchanged(a,old);
});

test('linked plan, linked config and linked ancestor rejected',{skip:!posix},t=>{
  const {dir,config,plan,apply,call,file}=setup(t),a=config('a.json'),p=file('a.plan'),old=read(a);plan(a,'alpha/two',p);
  const q=file('linked.plan');fs.symlinkSync(p,q);assert.equal(apply(a,q,1).code,'INVALID_PLAN');
  const s=file('linked.json');fs.symlinkSync(a,s);assert.equal(call(['inspect','--config',s],1).code,'UNSAFE_PATH');
  const d=file('linkdir');fs.symlinkSync(dir,d);assert.equal(call(['inspect','--config',path.join(d,'a.json')],1).code,'UNSAFE_PATH');unchanged(a,old);
});

test('hardlink config rejected',t=>{
  const {config,call,file}=setup(t),a=config('a.json'),b=file('b.json'),old=read(a);fs.linkSync(a,b);
  assert.equal(call(['inspect','--config',b],1).code,'UNSAFE_PATH');unchanged(a,old);
});

test('non-private POSIX source mode refuses write, preserving mode and bytes',{skip:!linux},t=>{
  const {config,plan,apply,file}=setup(t),a=config('a.json',fixture(),0o644),p=file('a.plan'),old=read(a);plan(a,'alpha/two',p);
  assert.equal(apply(a,p,1).code,'UNSUPPORTED_PERMISSIONS');unchanged(a,old);assert.equal(mode(a),0o644);
});

test('non-Linux write refuses explicitly rather than claiming ACL-safe replacement',{skip:linux},t=>{
  const {config,plan,apply,file}=setup(t),a=config('a.json'),p=file('a.plan'),old=read(a);plan(a,'alpha/two',p);
  assert.equal(apply(a,p,1).code,'UNSUPPORTED_PERMISSIONS');unchanged(a,old);
});

test('held ClawTools lock does not get removed or overwritten',{skip:!linux},t=>{
  const {config,plan,apply,file}=setup(t),a=config('a.json'),p=file('a.plan'),old=read(a);plan(a,'alpha/two',p);
  const lock=config('.a.json.clawtools.lock','sentinel');assert.equal(apply(a,p,3).code,'LOCKED');unchanged(a,old);assert.equal(read(lock).toString(),'sentinel');
});

test('CRLF, Unicode and large integer spellings preserved exactly',{skip:!linux},t=>{
  const {config,plan,apply,file}=setup(t);
  const raw='{"models":{"providers":{"alpha":{"models":[{"id":"one"},{"id":"two"}]}}},\r\n"opaque":{"number":900719925474099312345,"label":"中文"},\r\n"agents":{"defaults":{"model":"alpha/one"}}}\r\n';
  const a=config('a.json',raw),p=file('a.plan');plan(a,'alpha/two',p);apply(a,p);
  assert.equal(read(a).toString(),raw.replace('"model":"alpha/one"','"model":"alpha/two"'));
});

test('missing primary creates only the model object',{skip:!linux},t=>{
  const {config,call,plan,apply,file}=setup(t),o=fixture();delete o.agents.defaults.model;
  const a=config('a.json',o),p=file('a.plan');assert.equal(call(['inspect','--config',a]).primary,null);
  plan(a,'alpha/two',p);apply(a,p);o.agents.defaults.model={primary:'alpha/two'};assert.deepEqual(JSON.parse(read(a)),o);
});

test('explicit restrictive or ambiguous local model policy cannot silently change the default',t=>{
  const {config,call,file}=setup(t);
  const cases=[
    ['restricted',{allow:['beta/*']},'MODEL_POLICY'],
    ['unknown-alias',{allow:['unregistered-alias']},'UNSUPPORTED_POLICY'],
    ['legacy',undefined,'MODEL_POLICY'],
  ];
  for(const [name,policy,code] of cases){
    const o=fixture(); if(policy===undefined)delete o.agents.defaults.modelPolicy;else o.agents.defaults.modelPolicy=policy;
    const a=config(`${name}.json`,o),p=file(`${name}.plan`),old=read(a);
    assert.equal(call(['plan','--config',a,'--model','alpha/two','--out',p],1).code,code);
    unchanged(a,old);assert.equal(fs.existsSync(p),false);
  }
});

test('policy wildcard and unique alias admit locally declared target without policy edits',{skip:!linux},t=>{
  const {config,plan,apply,file}=setup(t);
  for(const [name,allow] of [['wildcard',['alpha/*']],['alias',['alias-two']]]){
    const o=fixture();o.agents.defaults.models['alpha/two']={alias:'alias-two'};o.agents.defaults.modelPolicy={allow};
    const a=config(`${name}.json`,o),p=file(`${name}.plan`),old=read(a).toString();
    assert.equal(plan(a,'alpha/two',p).changed,true);apply(a,p);
    assert.equal(read(a).toString(),old.replace('"primary": "alpha/one"','"primary": "alpha/two"'));
  }
});

test('named profile, case-preserved name, and effective OPENCLAW_HOME resolve correctly',t=>{
  const {call,file,config}=setup(t),base=config('base.json'),other=config('other.json',fixture('alpha/two'));
  const override=file('alternate-home');fs.mkdirSync(override);
  for(const [baseDir,profile,source] of [[file(''),'.openclaw',base],[override,'.openclaw',other],[override,'.openclaw-My_Profile-2',base],[file(''),'.openclaw-dev',other]]){
    const d=path.join(baseDir,profile);fs.mkdirSync(d,{recursive:true});fs.copyFileSync(source,path.join(d,'openclaw.json'));
  }
  assert.equal(call(['inspect'],0,{OPENCLAW_HOME:override}).primary,'alpha/two');
  assert.equal(call(['inspect'],0,{OPENCLAW_HOME:override,OPENCLAW_PROFILE:'  My_Profile-2  '}).primary,'alpha/one');
  assert.equal(call(['inspect'],0,{OPENCLAW_PROFILE:'dev'}).primary,'alpha/two');
  assert.equal(call(['inspect'],0,{OPENCLAW_HOME:override,OPENCLAW_PROFILE:'DEFAULT'}).primary,'alpha/two');
  assert.equal(call(['inspect'],0,{OPENCLAW_HOME:' null '}).primary,'alpha/one');
  assert.equal(call(['inspect'],0,{OPENCLAW_HOME:'undefined'}).primary,'alpha/one');
});

test('explicit path and state override profile; tilde respects effective home',t=>{
  const {call,file,config}=setup(t),first=config('first.json'),second=config('second.json',fixture('alpha/two'));
  const h=file('other-home');fs.mkdirSync(h);const state=path.join(h,'state directory');fs.mkdirSync(state);
  fs.copyFileSync(first,path.join(h,'first.json'));fs.copyFileSync(second,path.join(state,'openclaw.json'));
  const vars={OPENCLAW_HOME:'~/other-home',OPENCLAW_PROFILE:'named',OPENCLAW_STATE_DIR:'~/state directory'};
  assert.equal(call(['inspect'],0,vars).primary,'alpha/two');
  assert.equal(call(['inspect'],0,{...vars,OPENCLAW_CONFIG_PATH:' ~/first.json '}).primary,'alpha/one');
  assert.equal(call(['inspect','--config',second],0,{...vars,OPENCLAW_CONFIG_PATH:'~/first.json'}).primary,'alpha/two');
  assert.equal(call(['inspect'],0,{OPENCLAW_HOME:h,OPENCLAW_CONFIG_PATH:first,OPENCLAW_PROFILE:'../unsupported'}).primary,'alpha/one');
  assert.equal(call(['inspect'],0,{...vars,OPENCLAW_CONFIG_PATH:'first.json'}).primary,'alpha/one');
});

test('invalid or absent named profile never falls back to another account configuration',t=>{
  const {call,file,config}=setup(t),a=config('valid.json'),d=file('.openclaw');fs.mkdirSync(d);fs.copyFileSync(a,path.join(d,'openclaw.json'));
  for(const env of [{OPENCLAW_PROFILE:'../unsafe'},{OPENCLAW_PROFILE:sentinel+'/'},{OPENCLAW_CONFIG_PATH:'~other/first.json'},{OPENCLAW_STATE_DIR:'../ambiguous'}]){
    const r=call(['inspect'],1,env);assert.equal(r.code,'CONFIG_SELECTION');assert.match(r.message,/--config/);
    assert.equal(call(['help'],0,env).version,'0.3.0');
    assert.equal(call(['inspect','--config',a],0,env).primary,'alpha/one');
  }
  const missing=call(['inspect'],1,{OPENCLAW_PROFILE:'missing'});
  assert.equal(missing.code,'NOT_FOUND'); assert.match(missing.message,/--config/);
  assert.equal(fs.existsSync(file('.openclaw-missing')),false);
});
