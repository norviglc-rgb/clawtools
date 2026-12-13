/**
 * Read an explicit OpenClaw sessions --json export. Never open a session store
 * or emit user-controlled text. Positions refer to this input only, not IDs.
 */
import {parseStrict, validPart, validReference} from './config.mjs';

const limit=8*1024*1024;
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const natural=value=>Number.isSafeInteger(value) && value>=0;
const marker=value=>typeof value==='string' && value.trim().length>0;

export class SessionError extends Error {
  constructor(tooLarge=false) {
    super(tooLarge?'Session export too large. Narrow the upstream agent or activity window.':
      'Pipe a complete OpenClaw sessions --json response with count, totalCount, hasMore and activeMinutes.');
    this.code=tooLarge?'SESSIONS_LIMIT':'INVALID_SESSIONS';
  }
}

async function readExport(input) {
  const chunks=[];
  let size=0;
  try {
    for await (const chunk of input) {
      size+=chunk.length;
      if(size>limit) throw new SessionError(true);
      chunks.push(chunk);
    }
    // Reuse the config parser's UTF-8, duplicate-key and complexity checks.
    const {source}=parseStrict(Buffer.concat(chunks));
    const data=JSON.parse(source);
    if(data.ok===false || Object.hasOwn(data,'error') ||
       !Array.isArray(data.sessions) || !data.sessions.every(record) ||
       data.count!==data.sessions.length || !natural(data.totalCount) ||
       data.totalCount<data.count || data.hasMore!==(data.totalCount>data.count) ||
       (data.activeMinutes!==null && !(natural(data.activeMinutes) && data.activeMinutes>0)) ||
       (data.limitApplied!=null && !(natural(data.limitApplied) && data.limitApplied>0 && data.count<=data.limitApplied))) {
      throw new SessionError();
    }
    return data;
  } catch(error) {
    if(error instanceof SessionError) throw error;
    throw new SessionError(error.code==='TOO_LARGE');
  }
}

function reportedModel({model,modelProvider,acpRuntime}) {
  // ACP display labels may be synthetic.
  if(acpRuntime===true || modelProvider==='acpx' || typeof model!=='string') return null;
  // The upstream session contract allows slashes *inside* a model ID.
  // A slash alone provides no evidence about the provider.
  // https://docs.openclaw.ai/cli/sessions
  if(!validPart(modelProvider)) return null;
  const ref=modelProvider+'/'+model;
  return validReference(ref) && !ref.startsWith('acpx/') ? ref : null;
}

export async function auditSessions(input,expected) {
  return summarize(await readExport(input),expected);
}

// Only end-user guidance, never a command or a request to a project maintainer.
// https://docs.openclaw.ai/tools/slash-commands
export function sessionHandoff(verdict) {
  if(verdict==='match') return null;
  const different=verdict==='different';
  return {
    recipient:'end-user', surface:'OpenClaw', automaticChange:false,
    decision:different?'review-selection':'verify-evidence',
    message:different
      ? 'In the affected OpenClaw chat, check /model status. Keep an intentional choice or select a different model there for this session only.'
      : 'The list is inconclusive. Check the source and scope first. You can inspect /model status in the relevant OpenClaw chat. Do not switch based on this report.',
    documentation:different?'https://docs.openclaw.ai/tools/slash-commands':'https://docs.openclaw.ai/cli/sessions',
  };
}

function summarize({sessions,count,totalCount,activeMinutes},expected) {
  const differentRows=[],unknownRows=[],overrideRows=[],selectionConflictRows=[];
  sessions.forEach((row,i)=>{
    const actual=reportedModel(row);
    if(actual===null) unknownRows.push(i+1);
    else if(actual!==expected) differentRows.push(i+1);
    if(marker(row.modelOverride)||marker(row.providerOverride)) overrideRows.push(i+1);
    // A stored choice is not proof of execution. Compare only complete, usable pairs.
    // Retain the displayed-model counts separately so a disagreement cannot be hidden.
    const selected=reportedModel({model:row.modelOverride,modelProvider:row.providerOverride});
    if(actual!==null && selected!==null && actual!==selected) selectionConflictRows.push(i+1);
  });
  const omitted=totalCount-count;
  const different=differentRows.length;
  const unknown=unknownRows.length;
  const verdict=!count||omitted||unknown||selectionConflictRows.length?'inconclusive':different?'different':'match';
  return {coverage:'session-list-only',verdict,handoff:sessionHandoff(verdict),activeMinutes,count,totalCount,omitted,
    matching:count-different-unknown,different,unknown,differentRows,unknownRows,overrideRows,selectionConflictRows};
}

export function sessionSummary(r) {
  const rows=list=>list.slice(0,20).join(', ')+(list.length>20?' ... (use --json for all positions)':'');
  const lines=[
    'Session list: '+r.verdict+' ('+r.count+' of '+r.totalCount+' rows'+
      (r.activeMinutes===null?'':', active within '+r.activeMinutes+' min')+').',
    'Matching: '+r.matching+'; different: '+r.different+'; unknown: '+r.unknown+'.',
    'Positions start at 1 in this export. An override may be intentional.',
  ];
  if(r.different) lines.push('Different rows: '+rows(r.differentRows));
  if(r.unknown) lines.push('Unknown rows: '+rows(r.unknownRows));
  if(r.overrideRows.length) lines.push('Override markers: '+rows(r.overrideRows));
  if(r.selectionConflictRows?.length) lines.push('Conflicting selection rows: '+rows(r.selectionConflictRows)+
    '. Display and explicit choice disagree; neither proves what ran.');
  if(r.omitted) lines.push(r.omitted+' rows omitted. Export again with --limit all.');
  if(!r.count) lines.push('No rows. Check the selected agent and activity window.');
  if(r.handoff) lines.push(r.handoff.message);
  lines.push('No sessions or settings changed. This list is not proof of model execution or billing.');
  return lines.join('\n')+'\n';
}

// One read, plus at most one full re-read if the upstream page was truncated.
// The adapter owns its trusted CLI and credentials. It never receives model IDs,
// config values, session keys or commands assembled from the upstream report.
const timeout=Symbol('timeout');
async function boundedRead(read,agent,all,timeoutMs) {
  const args=Object.freeze(['sessions','--agent',agent,'--json',...all?['--limit','all']:[]]);
  const controller=new AbortController();
  let timer;
  try {
    return await Promise.race([
      new Promise((_,reject)=>{
        timer=setTimeout(()=>{reject(timeout);controller.abort();},timeoutMs);
      }),
      Promise.resolve().then(()=>read({args,signal:controller.signal})),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Host-integrated finite review, not a persistent scheduler or an LLM call.
 * read({args,signal}) must return stdout bytes or text on success and reject
 * on nonzero status. A timed-out adapter must honor the abort signal itself.
 */
export async function reviewSessions(options) {
  let reads=0;
  const finish=(action,reasons,report=null)=>({
    schema:'clawtools.session-review.v1',action,reasons,reads,report,
    handoff:report ? report.handoff : sessionHandoff('inconclusive'),
  });
  const hold=reason=>finish('hold',[reason]);
  if(!record(options)) return hold('invalid-request');
  const {agent,model,read,timeoutMs=30_000}=options;
  if(typeof agent!=='string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agent) ||
     !validReference(model) || typeof read!=='function' ||
     !Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>120_000) return hold('invalid-request');
  for(const all of [false,true]){
    let raw;
    reads++;
    try {
      raw=await boundedRead(read,agent,all,timeoutMs);
    } catch(error) {
      return hold(error===timeout?'read-timeout':'source-unavailable');
    }
    if(typeof raw!=='string' && !Buffer.isBuffer(raw)) return hold('invalid-export');
    if(Buffer.byteLength(raw)>limit) return hold('export-too-large');
    let data;
    try {
      data=await readExport([Buffer.from(raw)]);
    } catch(error) {
      return hold(error.code==='SESSIONS_LIMIT'?'export-too-large':'invalid-export');
    }
    // Reject a filtered or wrong-agent report even when all its rows match.
    if(data.activeMinutes!==null || data.allAgents===true ||
       data.sessions.some(row=>row.agentId!==agent)) return hold('wrong-scope');
    if(data.hasMore && !all) continue;
    const report=summarize(data,model);
    const reasons=[];
    if(!report.count) reasons.push('empty-list');
    if(report.omitted) reasons.push('omitted-rows');
    if(report.unknown) reasons.push('unknown-model');
    if(report.different) reasons.push('model-difference');
    if(report.selectionConflictRows.length) reasons.push('selection-conflict');
    const action=report.verdict==='match'?'accept-list':
      report.verdict==='different'?'inspect-rows':'hold';
    return finish(action,reasons,report);
  }
}
