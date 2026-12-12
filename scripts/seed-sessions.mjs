/**
 * Fixture for the opt-in native acceptance smoke, never shipped in the package.
 * Invoke only in the dedicated fake state directory created by native-smoke.
 */
import assert from 'node:assert/strict';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const native=process.env.CLAWTOOLS_FIXTURE_OPENCLAW;
const home=process.env.OPENCLAW_HOME;
assert.ok(home && path.basename(home)==='session-fixture' &&
  path.basename(path.dirname(home)).startsWith('clawtools-native-smoke-'));
assert.equal(realpathSync(home),realpathSync(process.cwd()));
const state=path.join(home,'state');
assert.equal(process.env.OPENCLAW_STATE_DIR,state);
const sdk=path.join(path.dirname(native),'dist','plugin-sdk','session-store-runtime.js');
const {upsertSessionEntry,resolveStorePath}=await import(pathToFileURL(sdk).href);
const storePath=resolveStorePath(undefined,{agentId:'main'});
assert.ok(storePath.startsWith(state+path.sep));
const rows=[
  {model:'one',modelProvider:'lab'},
  {model:'two',modelProvider:'lab'},
  {model:'one',modelProvider:'lab',modelOverride:'one',providerOverride:'lab'},
  {}, // OpenClaw can show the configured default with no persisted model at all.
];
for(const [index,row] of rows.entries()){
  await upsertSessionEntry({
    agentId:'main', storePath, sessionKey:'agent:main:synthetic-'+index,
    entry:{sessionId:'synthetic-'+index,updatedAt:Date.now(),...row},
  });
}
