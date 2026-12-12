import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const marker = 'SYNTHETIC_CREDENTIAL_DO_NOT_PRINT';
const selection = {primary:'lab/a', fallbacks:['lab/b','alt/team/chat:free','lab/b']};
const reference = value => 'ocsel-v1:' + createHash('sha256')
  .update(JSON.stringify(['clawtools.selection.v1',value.primary,value.fallbacks])).digest('hex');

function fixture(t) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()),'clawtools-drift-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  function write(name, data) {
    const file = path.join(dir,name);
    writeFileSync(file,typeof data==='string'?data:JSON.stringify(data),{mode:0o600});
    return file;
  }
  write('package.json',{name:'openclaw',version:'2026.12.8',bin:'openclaw.mjs'});
  const bin=write('openclaw.mjs',`
    import {readFileSync,writeFileSync} from 'node:fs';
    const file=process.env.OPENCLAW_CONFIG_PATH;
    const cfg=JSON.parse(readFileSync(file,'utf8'));
    const args=process.argv.slice(2).join(' ');
    console.error('${marker}');
    if(args==='--version') console.log('OpenClaw 2026.12.8');
    else if(args==='config validate --json') {
      console.log(JSON.stringify({path:file,valid:!cfg.invalid}));
      process.exitCode=cfg.invalid?1:0;
    } else if(args==='config get agents.defaults.model --json') {
      if(cfg.mutate) writeFileSync(cfg.mutate,'{}');
      console.log(JSON.stringify({...cfg.selection,apiKey:'${marker}',headers:{auth:'${marker}'}}));
    } else process.exitCode=91;
  `);
  const original=write('private baseline.json',{selection});
  const right = (value,other={}) => write('second.json',{selection:value,...other});
  function run(args,status=0,json=true) {
    const child=spawnSync(process.execPath,[cli,...args,'--native-bin',bin,...(json?['--json']:[])],
      {cwd:dir,encoding:'utf8',timeout:20000});
    assert.ifError(child.error);
    assert.equal(child.status,status,child.stderr);
    assert.ok(!(child.stdout+child.stderr).includes(marker));
    assert.ok(!(child.stdout+child.stderr).includes('private baseline'));
    const failure = status!==0 && status!==4;
    assert.equal(failure ? child.stdout : child.stderr,'');
    const data=failure?child.stderr:child.stdout;
    if (!json) return data;
    const parsed=JSON.parse(data);
    assert.equal(parsed.schema,'clawtools.v1');
    if(!failure) assert.equal(parsed.command,args[0]);
    return failure?parsed.error:parsed.result;
  }
  const compare=(file,...args)=>['compare-native','--config',original,'--against',file,...args];
  return {run,original,right,compare};
}

test('native comparison distinguishes reordered fallback chains, duplicates and model changes', t=>{
  const {run,original,right,compare}=fixture(t);
  const bytes=readFileSync(original);
  const reordered={...selection,fallbacks:['lab/b','lab/b','alt/team/chat:free']};
  const file=right(reordered);
  const r=run(compare(file,'--check'),4);
  assert.equal(r.equal,false);
  assert.equal(r.primary.changed,false);
  assert.equal(r.fallbacks.changed,true);
  assert.deepEqual(r.fallbacks.from,selection.fallbacks);
  assert.deepEqual(r.fallbacks.to,reordered.fallbacks);
  assert.equal(r.fromDigest,reference(selection));
  assert.equal(r.toDigest,reference(reordered));
  assert.equal(r.providerConnectivity,'not-tested');
  assert.equal(run(compare(file)).equal,false);
  assert.match(run(compare(file),0,false),/Fallbacks/);
  assert.equal(run(compare(right(selection),'--check')).equal,true);
  assert.equal(run(compare(right({...selection,fallbacks:selection.fallbacks.slice(0,-1)}))).equal,false);
  const alias=run(compare(right({...selection,primary:'alias'})));
  assert.deepEqual(alias.primary,{from:'lab/a',to:'alias',changed:true});
  assert.equal(alias.fallbacks.changed,false);
  assert.deepEqual(readFileSync(original),bytes);
});

test('portable digest mode is deterministic, has no paths or names, and can gate another machine',t=>{
  const {run,original,right}=fixture(t);
  const args=['inspect-native','--config',original,'--digest'];
  const digest=reference(selection);
  assert.equal(run(args,0,false),digest+'\n');
  assert.deepEqual(run(args),{digest});
  const verify=(file,id)=>['compare-native','--config',file,'--against-digest',id,'--check'];
  const same=run(verify(right(selection),digest));
  assert.deepEqual(same,{equal:true,digest,expectedDigest:digest});
  const other={primary:null,fallbacks:[]};
  const mismatch=run(verify(right(other),digest),4);
  assert.deepEqual(mismatch,{equal:false,digest:reference(other),expectedDigest:digest});
  assert.doesNotMatch(run(verify(original,reference(other)),4,false),/lab|team|private|baseline/i);
});

test('native diff refuses ambiguous inputs and never prints a partial result for an invalid side',t=>{
  const {run,original,right,compare}=fixture(t);
  const conflicting=compare(right(selection),'--against-digest',reference(selection));
  assert.equal(run(conflicting,2).code,'USAGE');
  assert.equal(run(['compare-native','--config',original],2).code,'USAGE');
  assert.equal(run(['compare-native','--config',original,'--against-digest',marker],2).code,'USAGE');
  assert.equal(run(compare(original,'--check','--check'),2).code,'USAGE');
  assert.equal(run(compare(right(selection,{invalid:true}),'--check'),1).code,'NATIVE_INVALID_CONFIG');
});

test('an edit of the first root during inspection of the second is a conflict, not drift',t=>{
  const {run,original,right,compare}=fixture(t);
  const result=run(compare(right(selection,{mutate:original}),'--check'),3);
  assert.equal(result.code,'NATIVE_CONFIG_CHANGED');
});
