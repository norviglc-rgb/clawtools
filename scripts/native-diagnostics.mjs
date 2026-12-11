#!/usr/bin/env node
/**
 * Opt-in diagnostic for the *synthetic* native include CI failure. No user
 * configuration path can be supplied. The only external input is the trusted
 * absolute OpenClaw npm entry path (CLAWTOOLS_OPENCLAW_BIN).
 * Reports fixed stage labels/reasons, never native stdout/stderr or paths.
 * Runs the same official root-scoped file admission that OpenClaw uses for
 * includes; no security policy is changed, no model/gateway invocation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const entry=process.env.CLAWTOOLS_OPENCLAW_BIN;
const summary={diagnosticOnly:true,platform:process.platform,arch:process.arch,node:process.version};
if(!entry || !path.isAbsolute(entry) || !/\.(?:mjs|js)$/i.test(entry) || !fs.existsSync(entry) || !fs.lstatSync(entry).isFile()){
  console.error('NOT RUN: Set CLAWTOOLS_OPENCLAW_BIN to the trusted absolute official OpenClaw JS entry.');process.exit(2);
}
const nativeBin=fs.realpathSync(entry), nativeRequire=createRequire(nativeBin);
let manifest, advanced, fsSafeConfig;
try {
  manifest=JSON.parse(fs.readFileSync(path.join(path.dirname(nativeBin),'package.json'),'utf8'));
  const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.openclaw;
  if(manifest.name!=='openclaw'||typeof bin!=='string'||fs.realpathSync(path.resolve(path.dirname(nativeBin),bin))!==nativeBin)throw new Error();
  advanced=nativeRequire.resolve('@openclaw/fs-safe/advanced');
  fsSafeConfig=nativeRequire.resolve('@openclaw/fs-safe/config');
  summary.openclaw=typeof manifest.version==='string'&&/^\d{4}\.\d+\.\d+$/.test(manifest.version)?manifest.version:'unsupported';
  const fsSafeManifest=JSON.parse(fs.readFileSync(path.join(path.dirname(advanced),'..','package.json'),'utf8'));
  summary.fsSafe=typeof fsSafeManifest.version==='string'&&/^\d+\.\d+\.\d+$/.test(fsSafeManifest.version)?fsSafeManifest.version:'unsupported';
  const nativePackage=process.platform==='win32'?`@openclaw/fs-safe-win32-${process.arch}-msvc`:null;
  if(nativePackage){try{nativeRequire.resolve(nativePackage);summary.windowsBindingInstalled=true;}catch{summary.windowsBindingInstalled=false;}}
}catch{console.error('NOT RUN: Official entry manifest or fs-safe public module unavailable.');process.exit(2);}

const temporary=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'clawtools-native-diagnostics-'));
const sourceDir=path.join(temporary,'source'), isolated=path.join(temporary,'isolated');
const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
const tag='SYNTHETIC_ONLY_6F05C';
function mkdir(dir){fs.mkdirSync(dir,{mode:0o700});return dir;}
mkdir(sourceDir);mkdir(isolated);
function fixture(name,source){const file=path.join(sourceDir,name);fs.writeFileSync(file,source,{mode:0o600});return file;}
const providers=`models:{providers:{lab:{baseUrl:'https://example.invalid/v1',api:'openai-completions',apiKey:'${tag}',models:[{id:'one',name:'Synthetic One'}]}}}`;
const included=fixture('agents.json5',`{defaults:{model:'lab/one'}}`);
const plain=fixture('plain.json',`{agents:{defaults:{model:'lab/one'}},${providers}}`);
const root=fixture('root.json',`{agents:{$include:'./agents.json5'},${providers}}`);
const inputs=[plain,root,included];
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const before=inputs.map(hash);
const dir={};for(const name of ['state','config','cache','data','runtime','temp','appdata','localappdata'])dir[name]=mkdir(path.join(isolated,name));
const env=Object.assign(Object.create(null),{
  HOME:isolated,USERPROFILE:isolated,OPENCLAW_HOME:isolated,OPENCLAW_STATE_DIR:dir.state,OPENCLAW_CONFIG_READONLY:'1',
  OPENCLAW_NO_AUTO_UPDATE:'1',OPENCLAW_OFFLINE:'1',OPENCLAW_LOAD_SHELL_ENV:'0',OPENCLAW_DEFER_SHELL_ENV_FALLBACK:'1',
  OPENCLAW_EXEC_SHELL_SNAPSHOT:'0',OPENCLAW_DIAGNOSTICS:'0',DO_NOT_TRACK:'1',CLAWHUB_DISABLE_TELEMETRY:'1',CI:'1',NO_COLOR:'1',FORCE_COLOR:'0',
  XDG_CONFIG_HOME:dir.config,XDG_CACHE_HOME:dir.cache,XDG_DATA_HOME:dir.data,XDG_RUNTIME_DIR:dir.runtime,
  TMPDIR:dir.temp,TEMP:dir.temp,TMP:dir.temp,APPDATA:dir.appdata,LOCALAPPDATA:dir.localappdata,
});
if(process.platform==='win32'){
  for(const key of ['SystemRoot','WINDIR','SystemDrive']){const value=process.env[key];if(typeof value==='string'&&path.isAbsolute(value))env[key]=value;}
  const windows=env.SystemRoot??env.WINDIR;env.PATH=[path.dirname(process.execPath),...(windows?[path.join(windows,'System32'),windows]:[])].join(path.delimiter);
}else{env.PATH=[path.dirname(process.execPath),'/usr/bin','/bin'].join(':');env.LANG='C.UTF-8';env.LC_ALL='C.UTF-8';}
function run(args,extra={}){
  const r=spawnSync(process.execPath,args,{cwd:isolated,env:{...env,...extra},encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
  let data,errorData;try{data=JSON.parse(r.stdout);}catch{}try{errorData=JSON.parse(r.stderr);}catch{}
  // The caller owns validation of shape; never echo any child text.
  return {exit:r.status,failedToRun:!!r.error,data,errorData,hasStderr:!!r.stderr};
}
const safeCode=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:null;
const reasonFor=message=>{
  if(typeof message!=='string')return 'unknown';
  if(/include file failed security checks/i.test(message))return 'include-security-check';
  if(/failed to resolve include file realpath/i.test(message))return 'include-realpath';
  if(/include path.*(escape|outside)/i.test(message))return 'include-boundary';
  if(/failed to read include file/i.test(message))return 'include-read';
  if(/failed to parse include file/i.test(message))return 'include-parse';
  if(/circular include/i.test(message))return 'include-cycle';
  if(/invalid input/i.test(message))return 'schema-invalid-input';
  if(/helper.unavailable|native.*unavailable|package.missing/i.test(message))return 'native-helper-unavailable';
  return 'unknown';
};
function validate(file){
  const r=run([nativeBin,'config','validate','--json'],{OPENCLAW_CONFIG_PATH:file});
  return {exit:r.exit,failedToRun:r.failedToRun,valid:typeof r.data?.valid==='boolean'?r.data.valid:null,
    issues:Array.isArray(r.data?.issues)?r.data.issues.slice(0,10).map(issue=>reasonFor(issue?.message)):[],hasStderr:r.hasStderr};
}
function get(file){const r=run([nativeBin,'config','get','agents.defaults.model','--json'],{OPENCLAW_CONFIG_PATH:file});return{exit:r.exit,failedToRun:r.failedToRun,expectedSelection:r.data==='lab/one'||r.data?.primary==='lab/one',hasStderr:r.hasStderr};}
function project(file){const r=run([cli,'inspect-native','--config',file,'--native-bin',nativeBin,'--json']);return {exit:r.exit,failedToRun:r.failedToRun,expectedSelection:r.data?.result?.primary==='lab/one',errorCode:safeCode(r.errorData?.error?.code)};}

try{
  const physical = file => {
    const s=fs.lstatSync(file,{bigint:true}), followed=fs.statSync(file,{bigint:true});
    const observation={deviceNonzero:s.dev!==0n,inodeNonzero:s.ino!==0n,linkCount:Number(s.nlink),regular:s.isFile(),directory:s.isDirectory(),symbolicLink:s.isSymbolicLink(),statDeviceMatches:followed.dev===s.dev,statInodeMatches:followed.ino===s.ino};
    if(s.isFile()){
      const fd=fs.openSync(file,'r');try{const opened=fs.fstatSync(fd,{bigint:true});Object.assign(observation,{descriptorDeviceNonzero:opened.dev!==0n,descriptorInodeNonzero:opened.ino!==0n,descriptorDeviceMatches:opened.dev===s.dev,descriptorInodeMatches:opened.ino===s.ino});}finally{fs.closeSync(fd);}
    }
    return observation;
  };
  const canonicalSame = file => {try{return path.normalize(fs.realpathSync(file)).toLowerCase()===path.normalize(fs.realpathSync.native(file)).toLowerCase();}catch{return null;}};
  summary.pathObservations={root:physical(sourceDir),include:physical(included),rootRealpathAgreement:canonicalSame(sourceDir),includeRealpathAgreement:canonicalSame(included)};
  const note=path.join(isolated,'fs-safe-probe.mjs');
  fs.writeFileSync(note,`import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
const [advanced,config,include]=process.argv.slice(2);const root=fs.realpathSync(path.dirname(include));
const {getFsSafeNativeStatus}=await import(pathToFileURL(config));const status=await getFsSafeNativeStatus({probe:true});
const {openRootFileSync}=await import(pathToFileURL(advanced));
const result=openRootFileSync({absolutePath:include,rootPath:root,rootRealPath:root,boundaryLabel:'config directory',skipLexicalRootCheck:true,rejectSymlinks:false,maxBytes:2097152});
const code=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:null;
let guard;if(result.ok){try{guard={ok:true,expectedContents:fs.readFileSync(result.fd,'utf8')==="{defaults:{model:'lab/one'}}"};}finally{fs.closeSync(result.fd);}}else{guard={ok:false,reason:code(result.reason),errorCode:code(result.error?.code)};}
console.log(JSON.stringify({nativeLoaded:status.loaded===true,nativeReason:code(status.reason),guard}));`,{mode:0o600});
  const probe=run([note,advanced,fsSafeConfig,included]);
  const p=probe.data;
  summary.guardProbe={exit:probe.exit,failedToRun:probe.failedToRun,nativeLoaded:p?.nativeLoaded===true,
    nativeReason:safeCode(p?.nativeReason),guard:p?.guard?.ok===true?{ok:true,expectedContents:p.guard.expectedContents===true}:p?.guard?.ok===false?{ok:false,reason:safeCode(p.guard.reason),errorCode:safeCode(p.guard.errorCode)}:null};
  summary.plain={validate:validate(plain),read:get(plain),projection:project(plain)};
  summary.include={validate:validate(root),read:get(root),projection:project(root)};
  // Compare the OS-native canonical spelling to the existing path without
  // changing any include policy. Verify both spellings name the exact same
  // physical synthetic directory and files before running the direct A/B.
  const originalRoot=fs.realpathSync(root), nativeRoot=fs.realpathSync.native(root);
  const originalParent=path.dirname(originalRoot), nativeParent=path.dirname(nativeRoot);
  const originalInclude=path.join(originalParent,path.basename(included)),nativeInclude=path.join(nativeParent,path.basename(included));
  const exact=(a,b)=>{
    const x=fs.statSync(a,{bigint:true}),y=fs.statSync(b,{bigint:true});
    return {deviceNonzero:x.dev!==0n&&y.dev!==0n,inodeNonzero:x.ino!==0n&&y.ino!==0n,
      deviceMatches:x.dev===y.dev,inodeMatches:x.ino===y.ino};
  };
  const identity={parent:exact(originalParent,nativeParent),root:exact(originalRoot,nativeRoot),include:exact(originalInclude,nativeInclude)};
  const samePhysical=Object.values(identity).every(v=>Object.values(v).every(Boolean));
  function outcome(file){
    const validation=validate(file),read=get(file);
    return {validationPassed:validation.exit===0&&validation.valid===true,
      includeBoundary:validation.issues.includes('include-boundary'),
      readPassed:read.exit===0&&read.expectedSelection===true};
  }
  summary.canonicalAB={spellingsDiffer:originalRoot!==nativeRoot,parentSpellingsDiffer:originalParent!==nativeParent,
    identity,samePhysical,skipped:!samePhysical};
  if(samePhysical)Object.assign(summary.canonicalAB,{original:outcome(originalRoot),native:outcome(nativeRoot)});

  summary.sourceUnchanged=inputs.map(hash).every((v,i)=>v===before[i]) && fs.readdirSync(sourceDir).length===inputs.length;
  console.log(JSON.stringify(summary,null,2));
}catch{console.error('Diagnostic could not complete; no child output retained.');process.exitCode=1;}
finally{fs.rmSync(temporary,{recursive:true,force:true});}
