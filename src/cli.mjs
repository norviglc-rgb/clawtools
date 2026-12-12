#!/usr/bin/env node
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compareNativeConfigs, inspectNativeConfig, selectionDigest, NativeError } from './native.mjs';
import { auditSessions, SessionError, sessionHandoff, sessionSummary } from './sessions.mjs';
import { validReference, applyPrimaryModel, inspectConfig, planPrimaryModel, ConfigError } from './config.mjs';

const spec = {
  schema: 'clawtools.v1',
  version: '0.7.0',
  commands: {
    'audit-sessions': 'Compare the reported models in piped openclaw sessions --json against --model PROVIDER/MODEL. --check exits 4 on differences or 5 for incomplete evidence.',
    'compare-native': 'Compare native primary and ordered fallbacks with --against FILE or --against-digest ID. With --check, differences exit 4.',
    'inspect-native': 'Use --digest for a path-free selection ID. Ask an installed OpenClaw CLI to parse the selected profile and validate the source; no model availability probe.',
    inspect: 'Inventory model IDs declared in a local OpenClaw config; never contacts providers.',
    compare: 'Compare two declared model inventories and their primary selections.',
    plan: 'Preview a primary-model change. Use --out FILE to save a new plan.',
    apply: 'Apply a previously saved plan to an explicitly selected, unchanged config (Linux changes only).',
    help: 'Show usage or, with --json, the machine contract.',
    version: 'Show version.'
  },
  exits: {success: 0, usage: 2, failure: 1, conflict: 3, drift: 4, inconclusive: 5},
  inspectSelection: ['--config', 'OPENCLAW_CONFIG_PATH', 'OPENCLAW_STATE_DIR/openclaw.json', 'OPENCLAW_HOME or OS home with OPENCLAW_PROFILE'],
  json: 'One JSON record on stdout for success, drift or inconclusive checks; on stderr for failure. No logs on success.'
};
const help = `ClawTools 0.7 · local OpenClaw model configuration

  openclaw sessions --agent main --limit all --json |
    clawtools audit-sessions --model PROVIDER/MODEL [--check] [--json]
  clawtools inspect [--config FILE] [--json]
  clawtools inspect-native --config FILE [--native-bin OPENCLAW] [--digest] [--json]
  clawtools compare-native --config FILE (--against FILE | --against-digest ID)
                           [--native-bin OPENCLAW] [--check] [--json]
  clawtools compare --config FILE --against FILE [--json]
  clawtools plan --config FILE --model PROVIDER/MODEL [--out NEW_FILE] [--json]
  clawtools apply --config FILE --plan FILE [--json]
  clawtools help [--json] | --help | --version

Inspect selection: --config, then OPENCLAW_CONFIG_PATH, then
OPENCLAW_STATE_DIR/openclaw.json, then the default or OPENCLAW_PROFILE
directory under OPENCLAW_HOME (or OS home). Other config commands require explicit
paths. For a service, legacy layout, or runtime-only selector, pass the path
reported by native OpenClaw's config file command explicitly.
The inventory describes local declarations, not working API credentials.
Native comparison checks default model and fallback order only. --digest
prints the selection ID without names or paths. --check exits 4 on a
difference (normal report on stdout); errors still go to stderr.
Session audit uses stdin only. With --check, an empty or partial listing
or unknown model exits 5, taking precedence over 4. Not a billing check.
Only the end user decides whether to switch in OpenClaw. This check
does not change sessions or settings.
Plans describe one change without copying config values or calling a model.
Actual offline changes require a supported private Linux configuration file.
Use native OpenClaw on other platforms, for JSON5/includes, and for full
runtime validation.
`;
class CliError extends Error {
  constructor(code, message, exit = 1) { super(message); this.code = code; this.exit = exit; }
}
const usage = msg => { throw new CliError('USAGE', msg, 2); };
const flags = {
  'audit-sessions': ['model','check','json'],
  'compare-native': ['config','against','against-digest','native-bin','check','json'],
  'inspect-native': ['config','native-bin','digest','json'],
  inspect: ['config','json'], compare: ['config','against','json'],
  plan: ['config','model','out','json'], apply: ['config','plan','json'],
  help: ['json'], version: ['json']
};
function parse(args) {
  if (!args.length || args[0] === '--help' || args[0] === '-h') args = ['help', ...args.slice(1)];
  if (args[0] === '--version' || args[0] === '-v') args = ['version', ...args.slice(1)];
  const [command, ...rest] = args;
  if (!Object.hasOwn(flags, command)) usage('Unknown command. Run clawtools help.');
  const opts = Object.create(null);
  for(let i=0;i<rest.length;i++){
    const key = rest[i].startsWith('--') ? rest[i].slice(2) : '';
    if(!flags[command].includes(key) || Object.hasOwn(opts,key)) usage('Unknown or duplicate option for this command. Run clawtools help.');
    if(['json','digest','check'].includes(key)) opts[key] = true;
    else if(!rest[i+1] || rest[i+1].startsWith('--')) usage('Missing option value. Run clawtools help.');
    else opts[key] = rest[++i];
  }
  const needs = {'audit-sessions':['model'],'compare-native':['config'],'inspect-native':['config'],compare:['config','against'],plan:['config','model'],apply:['config','plan']}[command] ?? [];
  for (const key of needs) if (!opts[key]) usage('Missing required --'+key+'. Run clawtools help.');
  if(command==='compare-native') {
    if(!!opts.against===!!opts['against-digest']) usage('Choose exactly one of --against FILE and --against-digest ID.');
    if(opts['against-digest'] && !/^ocsel-v1:[0-9a-f]{64}$/.test(opts['against-digest'])) usage('Use the ID from inspect-native --digest.');
  }
  if(command==='audit-sessions' && !validReference(opts.model)) usage('Supply a qualified --model PROVIDER/MODEL.');
  return {command,opts};
}
// OpenClaw's documented environment selection (not runtime discovery).
// https://docs.openclaw.ai/help/environment
// Shell profiles, .env files, services and remote gateways are not evaluated.
const selectionError = () => { throw new CliError('CONFIG_SELECTION','Unsupported configuration selector. Run native openclaw config file, then pass --config explicitly.'); };
const usableHome = value => {
  const trimmed = value?.trim();
  return trimmed && trimmed !== 'undefined' && trimmed !== 'null' ? trimmed : undefined;
};
function resolveEnvPath(value, home) {
  // Do not guess another user's home or reinterpret traversal through a link.
  // Such paths can always be supplied explicitly after native resolution.
  if (value.includes('\0') || value.split(/[\\/]/).includes('..')) selectionError();
  if (!value.startsWith('~')) return path.resolve(value);
  if (!home || (value !== '~' && !value.startsWith('~/') && !(process.platform === 'win32' && value.startsWith('~\\')))) selectionError();
  return path.resolve(home, value.slice(value === '~' ? 1 : 2).replace(/^[/\\]+/, ''));
}
function defaultFile() {
  const env = process.env;
  const explicit = env.OPENCLAW_CONFIG_PATH?.trim();
  const state = env.OPENCLAW_STATE_DIR?.trim();
  if (explicit && !explicit.startsWith('~')) return resolveEnvPath(explicit);
  if (!explicit && state && !state.startsWith('~')) return path.join(resolveEnvPath(state),'openclaw.json');
  const hostHome = usableHome(env.HOME) ?? usableHome(env.USERPROFILE) ??
    (process.platform === 'android' ? undefined : usableHome(os.homedir()));
  const override = usableHome(env.OPENCLAW_HOME);
  if (!hostHome && (!override || override.startsWith('~'))) selectionError();
  const home = override ? resolveEnvPath(override,hostHome) : resolveEnvPath(hostHome);
  if (explicit) return resolveEnvPath(explicit,home);
  if (state) return path.join(resolveEnvPath(state,home),'openclaw.json');
  const profile = env.OPENCLAW_PROFILE?.trim();
  if (profile && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile)) selectionError();
  const directory = !profile || profile.toLowerCase() === 'default' ? '.openclaw' : `.openclaw-${profile}`;
  return path.join(home,directory,'openclaw.json');
}
const record = (command,result) => ({schema:spec.schema,command,result});
const format = obj => JSON.stringify(obj,null,2)+'\n';
// Never trust a plan file to choose the configuration to modify. Bound reading also
// avoids following devices/FIFOs or unbounded originals passed as plans.
async function readPlan(file) {
  let handle;
  try {
    const info = await lstat(file);
    if(!info.isFile() || info.isSymbolicLink() || info.size > 32768) throw new Error();
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if(!stat.isFile() || stat.dev !== info.dev || stat.ino !== info.ino || stat.size > 32768) throw new Error();
    const buf=Buffer.alloc(32769);let used=0;
    while(used<buf.length){const {bytesRead}=await handle.read(buf,used,buf.length-used,null);if(!bytesRead) break;used+=bytesRead;}
    if(used>32768) throw new Error();
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,used)));
    if(data?.schema!==spec.schema || data?.command!=='plan' || !data?.result || typeof data.result.path!=='string') throw new Error();
    return data.result;
  } catch { throw new CliError('INVALID_PLAN','Not a readable ClawTools plan. Generate a fresh plan.'); }
  finally { if(handle) await handle.close(); }
}
async function writeNew(file, obj) {
  let h;
  try { h=await open(file,'wx',0o600);await h.writeFile(format(obj));await h.sync(); }
  catch (err) { throw new CliError(err.code==='EEXIST'?'OUTPUT_EXISTS':'OUTPUT_FAILED',err.code==='EEXIST'?'Plan destination exists. Choose a new file.':'Could not save a complete plan; use a new destination.'); }
  finally { if(h) await h.close(); }
}
function human(command,r) {
  const safe = s => JSON.stringify(s); // Escape embedded control characters in human output.
  if(command==='help') return help;
  if(command==='audit-sessions') return sessionSummary(r);
  if(command==='version') return spec.version+'\n';
  if(command==='compare-native') {
    const outcome = r.equal ? 'Default model and fallback sequence match.' : 'Default model or fallback sequence differs.';
    if(r.expectedDigest) return outcome+'\nExpected: '+r.expectedDigest+'\nObserved: '+r.digest+'\n';
    return outcome+'\nPrimary: '+safe(r.primary.from)+' → '+safe(r.primary.to)+
      '\nFallbacks: '+safe(r.fallbacks.from)+' → '+safe(r.fallbacks.to)+'\nProvider connectivity: not tested.\n';
  }
  if(command==='inspect-native' && r.digest) return r.digest+'\n';
  if(command==='inspect-native') return 'Configuration: '+safe(r.path)+'\nResolved by OpenClaw '+safe(r.nativeVersion)+'; configuration valid.\nPrimary: '+safe(r.primary)+'\nFallbacks: '+r.fallbacks.map(safe).join(', ')+'\nProvider connectivity: not tested.\n';
  if(command==='inspect') return 'Configuration: '+safe(r.path)+'\nPrimary: '+safe(r.primary)+'\nDeclared model references ('+r.modelReferences.length+'):\n'+r.modelReferences.map(x=>'  '+safe(x)+'\n').join('');
  if(command==='compare') return 'Primary: '+safe(r.primary.from)+' → '+safe(r.primary.to)+'\n'+r.added.map(x=>'+ '+safe(x)+'\n').join('')+r.removed.map(x=>'- '+safe(x)+'\n').join('')+(r.equal?'No differences in the declared inventory or primary.\n':'');
  if(command==='plan') return 'Preview only; configuration unchanged.\nPrimary: '+safe(r.primary.from)+' → '+safe(r.primary.to)+'\n'+(r.changed?'Change planned.\n':'Already selected.\n');
  return (r.changed?'Updated primary: ':'Already selected: ')+safe(r.primary)+'\n';
}
const raw=process.argv.slice(2);
try {
  const {command,opts}=parse(raw);
  const selected=command==='help' || command==='version' || command==='audit-sessions' ? undefined : path.resolve(opts.config ?? defaultFile());
  let r;
  if(command==='help') r=spec;
  else if(command==='version') r={version:spec.version};
  else if(command==='audit-sessions') {
    if(process.stdin.isTTY) usage('Pipe the output of openclaw sessions --json into audit-sessions.');
    r=await auditSessions(process.stdin,opts.model);
    if(opts.check && r.verdict!=='match') process.exitCode=r.verdict==='inconclusive'?spec.exits.inconclusive:spec.exits.drift;
  }
  else if(command==='inspect-native') {
    const selection=await inspectNativeConfig(selected,{executable:opts['native-bin']});
    r=opts.digest ? {digest:selectionDigest(selection)} : selection;
  } else if(command==='compare-native') {
    const options={executable:opts['native-bin']};
    if(opts.against) r=await compareNativeConfigs(selected,path.resolve(opts.against),options);
    else {
      const digest=selectionDigest(await inspectNativeConfig(selected,options));
      const expectedDigest=opts['against-digest'];
      r={equal:digest===expectedDigest,digest,expectedDigest};
    }
    if(opts.check && !r.equal) process.exitCode=spec.exits.drift;
  }
  else if(command==='inspect') {
    try { r=await inspectConfig(selected); }
    catch (err) {
      if (!opts.config && err instanceof ConfigError && err.code === 'NOT_FOUND') throw new CliError('NOT_FOUND','No file exists at the selected local configuration path. For other installations, run native openclaw config file, then pass --config explicitly.');
      throw err;
    }
  }
  else if(command==='compare') {
    const [a,b]=await Promise.all([inspectConfig(selected), inspectConfig(path.resolve(opts.against))]);
    const old=new Set(a.modelReferences), next=new Set(b.modelReferences);
    const added=[...next].filter(x=>!old.has(x)).sort(), removed=[...old].filter(x=>!next.has(x)).sort();
    r={primary:{from:a.primary,to:b.primary},added,removed,equal:a.primary===b.primary&&!added.length&&!removed.length};
  } else if(command==='plan') {
    r=await planPrimaryModel(selected,opts.model);
    if(opts.out) await writeNew(opts.out,record(command,r));
  } else {
    const plan=await readPlan(opts.plan);
    if(plan.path!==selected) throw new CliError('PLAN_PATH_MISMATCH','Plan does not target the explicitly selected config. Regenerate it for this file.',3);
    r=await applyPrimaryModel(plan);
  }
  process.stdout.write(opts.json ? format(record(command,r)) : human(command,r));
} catch(err) {
  const known=err instanceof CliError || err instanceof ConfigError || err instanceof NativeError || err instanceof SessionError;
  const code=known?err.code:'INTERNAL'; const msg=known?err.message:'Operation failed. No diagnostic file contents are emitted.';
  process.exitCode=err instanceof CliError?err.exit:((/CONFLICT|CHANGED|STALE|LOCK/.test(code))?3:1);
  const error={code,message:msg};
  if(raw[0]==='audit-sessions') error.handoff=sessionHandoff('inconclusive');
  process.stderr.write(raw.includes('--json')?format({schema:spec.schema,error}):
    code+': '+msg+'\n'+(error.handoff?error.handoff.message+'\n':''));
}
