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
  // ACP display labels may be synthetic. A native model ID can itself
  // contain slashes; when supplied, the provider is a separate component.
  if(acpRuntime===true || modelProvider==='acpx' || typeof model!=='string') return null;
  if(modelProvider!=null && !validPart(modelProvider)) return null;
  const ref=modelProvider==null?model:modelProvider+'/'+model;
  return validReference(ref) && !ref.startsWith('acpx/') ? ref : null;
}

export async function auditSessions(input,expected) {
  const {sessions,count,totalCount,activeMinutes}=await readExport(input);
  const differentRows=[],unknownRows=[],overrideRows=[];
  sessions.forEach((row,i)=>{
    const actual=reportedModel(row);
    if(actual===null) unknownRows.push(i+1);
    else if(actual!==expected) differentRows.push(i+1);
    if(marker(row.modelOverride)||marker(row.providerOverride)) overrideRows.push(i+1);
  });
  const omitted=totalCount-count;
  const different=differentRows.length;
  const unknown=unknownRows.length;
  const verdict=!count||omitted||unknown?'inconclusive':different?'different':'match';
  return {coverage:'session-list-only',verdict,activeMinutes,count,totalCount,omitted,
    matching:count-different-unknown,different,unknown,differentRows,unknownRows,overrideRows};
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
  if(r.different) lines.push('New chats remembering a previous pick? Review gateway.controlUi.newSessionModelDefaults (last-used vs configured).');
  if(r.omitted) lines.push(r.omitted+' rows omitted. Export again with --limit all.');
  if(!r.count) lines.push('No rows. Check the selected agent and activity window.');
  lines.push('This list is not proof of model execution or billing. Check /model status in the relevant chat.');
  return lines.join('\n')+'\n';
}
