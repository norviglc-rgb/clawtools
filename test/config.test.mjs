import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, inspectConfig, planPrimaryModel, applyPrimaryModel } from '../src/config.mjs';

const secret = 'synthetic-credential-not-a-real-key';
const old = 'foo/base';
const next = 'foo/new-model';
const fixture = {
  models: { providers: { foo: { apiKey: secret, headers: { Authorization: secret }, models: [{ id: 'base' }, { id: 'new-model' }, { id: 'team/nested:free' }] } } },
  agents: { defaults: { model: { primary: old, fallbacks: ['other/fallback'], extra: 'keep' }, models: { 'native/catalog': { alias: 'Native' }, [next]: {} }, modelPolicy: { allow: [] } } },
  privateData: { apiKey: secret },
};
const posix = { skip: process.platform !== 'linux' ? 'Linux private-file editing only; use native OpenClaw on other platforms.' : false };

async function setup(t, body = JSON.stringify(fixture, null, 2) + '\n') {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'clawtools-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'openclaw.json');
  await writeFile(file, body, { mode: 0o600 });
  if (process.platform !== 'win32') await chmod(file, 0o600);
  return { dir, file };
}

const expectCode = expected => error => error instanceof ConfigError && error.code === expected && !error.message.includes(secret);

test('inspection returns sorted configured IDs, not credential fields', async t => {
  const { file } = await setup(t);
  const result = await inspectConfig(file);
  assert.equal(result.path, file);
  assert.match(result.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(result.primary, old);
  assert.deepEqual(result.providers, [{ id: 'foo', models: ['base', 'new-model', 'team/nested:free'] }, { id: 'native', models: ['catalog'] }, { id: 'other', models: ['fallback'] }]);
  assert.deepEqual(result.modelReferences, ['foo/base', 'foo/new-model', 'foo/team/nested:free', 'native/catalog', 'other/fallback']);
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(result).includes('Authorization'));
  assert.ok(!JSON.stringify(result).includes('apiKey'));
  assert.equal((await inspectConfig(file)).fingerprint, result.fingerprint);
});

test('planning is deterministic and leaves file contents, mode and identity untouched', async t => {
  const { file } = await setup(t);
  const before = await readFile(file);
  const metadata = await lstat(file);
  const plan = await planPrimaryModel(file, next);
  assert.deepEqual(plan, await planPrimaryModel(file, next));
  assert.deepEqual(plan.primary, { from: old, to: next });
  assert.equal(plan.changed, true);
  assert.equal(plan.version, 1);
  assert.ok(!JSON.stringify(plan).includes(secret));
  assert.deepEqual(await readFile(file), before);
  assert.equal((await lstat(file)).ino, metadata.ino);
  assert.equal((await lstat(file)).mode, metadata.mode);
});

test('atomic apply only replaces the primary string, preserving bytes outside it and mode', posix, async t => {
  const contents = JSON.stringify(fixture, null, 2).replace(/\n/g, '\r\n').replace('"privateData": {', '"largeInteger": 900719925474099312345,\r\n  "unicode": "文本",\r\n  "privateData": {') + '\r\n';
  const { file, dir } = await setup(t, contents);
  const before = await lstat(file);
  const result = await applyPrimaryModel(JSON.parse(JSON.stringify(await planPrimaryModel(file, next))));
  const after = await lstat(file);
  assert.equal(await readFile(file, 'utf8'), contents.replace('"primary": "' + old + '"', '"primary": "' + next + '"'));
  assert.equal(result.changed, true);
  assert.equal(result.primary, next);
  assert.equal(result.fingerprint, (await inspectConfig(file)).fingerprint);
  assert.notEqual(after.ino, before.ino);
  assert.equal(after.mode & 0o777, 0o600);
  assert.equal(after.uid, before.uid);
  assert.equal(after.gid, before.gid);
  assert.deepEqual(await readdir(dir), ['openclaw.json']);
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('native string-form primary remains a string', posix, async t => {
  const f = structuredClone(fixture);
  f.agents.defaults.model = old;
  const { file } = await setup(t, JSON.stringify(f));
  assert.equal((await applyPrimaryModel(await planPrimaryModel(file, next))).primary, next);
  f.agents.defaults.model = next;
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), f);
});

test('missing primary, model, defaults or agents is added preserving other keys', posix, async t => {
  for (const level of ['primary', 'model', 'defaults', 'agents']) {
    await t.test(level, async sub => {
      const f = structuredClone(fixture);
      if (level === 'primary') delete f.agents.defaults.model.primary;
      else if (level === 'model') delete f.agents.defaults.model;
      else if (level === 'defaults') delete f.agents.defaults;
      else delete f.agents;
      const { file } = await setup(sub, JSON.stringify(f, null, 2) + '\n');
      const plan = await planPrimaryModel(file, next);
      assert.equal(plan.primary.from, null);
      await applyPrimaryModel(plan);
      f.agents ??= {};
      f.agents.defaults ??= {};
      f.agents.defaults.model ??= {};
      f.agents.defaults.model.primary = next;
      assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), f);
    });
  }
});

test('matching primary is a true no-op', async t => {
  const { file, dir } = await setup(t);
  const original = await readFile(file);
  const before = await lstat(file, { bigint: true });
  const plan = await planPrimaryModel(file, old);
  assert.equal(plan.changed, false);
  const result = await applyPrimaryModel(plan);
  assert.equal(result.changed, false);
  assert.equal(result.fingerprint, plan.fingerprint);
  const after = await lstat(file, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.deepEqual(await readFile(file), original);
  assert.deepEqual(await readdir(dir), ['openclaw.json']);
});

test('malformed or unknown references are rejected without echoing input', async t => {
  const { file } = await setup(t);
  for (const target of ['foo/not-present', 'foo//base', 'foo/', 'http://untrusted', secret, null]) {
    await assert.rejects(planPrimaryModel(file, target), expectCode('INVALID_MODEL'));
  }
});

test('honors explicit exact, wildcard and uniquely resolved alias model policies', async t => {
  const cases = [
    { allow: [next], admitted: next, denied: 'native/catalog' },
    { allow: ['foo/*'], admitted: 'foo/team/nested:free', denied: 'native/catalog' },
    { allow: ['foo/team/*'], admitted: 'foo/team/nested:free', denied: next },
    { allow: ['Native'], admitted: 'native/catalog', denied: next },
  ];
  for (const { allow, admitted, denied } of cases) {
    await t.test(JSON.stringify(allow), async sub => {
      const f = structuredClone(fixture);
      f.agents.defaults.modelPolicy.allow = allow;
      const { file } = await setup(sub, JSON.stringify(f));
      assert.equal((await planPrimaryModel(file, admitted)).primary.to, admitted);
      await assert.rejects(planPrimaryModel(file, denied), expectCode('MODEL_POLICY'));
      const valid = await planPrimaryModel(file, admitted);
      await assert.rejects(applyPrimaryModel({ ...valid, primary: { from: old, to: denied } }), expectCode('MODEL_POLICY'));
    });
  }
});

test('legacy metadata allowlists remain effective until explicit policy exists', async t => {
  const f = structuredClone(fixture);
  delete f.agents.defaults.modelPolicy;
  const { file } = await setup(t, JSON.stringify(f));
  assert.equal((await planPrimaryModel(file, next)).primary.to, next);
  await assert.rejects(planPrimaryModel(file, 'foo/team/nested:free'), expectCode('MODEL_POLICY'));
  f.agents.defaults.modelPolicy = { allow: [] };
  await writeFile(file, JSON.stringify(f));
  assert.equal((await planPrimaryModel(file, 'foo/team/nested:free')).primary.to, 'foo/team/nested:free');
});

test('unknown or ambiguous policy aliases and malformed policy cannot be bypassed', async t => {
  for (const policy of [{ allow: [false] }, { allow: ['unknown-alias'] }, { allow: ['*'] }, { allow: ['foo/*/invalid'] }, { allow: 'foo/*' }, { allow: ['Native'] }]) {
    const f = structuredClone(fixture);
    f.agents.defaults.modelPolicy = policy;
    f.agents.defaults.models[next].alias = 'Native';
    const { file } = await setup(t, JSON.stringify(f));
    await assert.rejects(planPrimaryModel(file, next), expectCode('UNSUPPORTED_POLICY'));
  }
});

test('strict syntax, duplicate keys, include directives and invalid schema are refused', async t => {
  const cases = [
    ['{// ' + secret + '\n"a": 1}', 'INVALID_JSON'],
    ['{"a": 1,}', 'INVALID_JSON'],
    ['{"a":[1,]}', 'INVALID_JSON'],
    ['{"a":01}', 'INVALID_JSON'],
    ['[]', 'INVALID_JSON'],
    [Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]), 'INVALID_JSON'],
    ['\ufeff{}', 'INVALID_JSON'],
    ['{"a": 1, "\\u0061": 2}', 'DUPLICATE_KEY'],
    ['{"a": {"secret": 1, "secret":2}}', 'DUPLICATE_KEY'],
    ['{"models":{"$include":"secret.json"}}', 'UNSUPPORTED_INCLUDE'],
    ['{"agents":{"defaults":{"model":false}}}', 'INVALID_SCHEMA'],
    ['{"agents":{"defaults":{"model":{"primary":{}}}}}', 'INVALID_SCHEMA'],
    ['{"models":{"providers":{"test":{"models":{}}}}}', 'INVALID_SCHEMA'],
    ['{"agents":{"defaults":{"model":{"fallbacks":true}}}}', 'INVALID_SCHEMA'],
  ];
  for (const [contents, code] of cases) {
    await t.test(code, async sub => {
      const { file } = await setup(sub, contents);
      const original = await readFile(file);
      await assert.rejects(inspectConfig(file), expectCode(code));
      await assert.rejects(planPrimaryModel(file, next), expectCode(code));
      assert.deepEqual(await readFile(file), original);
    });
  }
});

test('malformed or inconsistent plans never write', async t => {
  const { file } = await setup(t);
  const plan = await planPrimaryModel(file, next);
  const bytes = await readFile(file);
  for (const invalid of [null, {}, { ...plan, version: 2 }, { ...plan, fingerprint: secret }, { ...plan, changed: false }, { ...plan, extra: true }, { ...plan, path: 'openclaw.json' }, { ...plan, primary: { from: old, to: next, raw: secret } }]) {
    await assert.rejects(applyPrimaryModel(invalid), expectCode('INVALID_PLAN'));
  }
  await assert.rejects(applyPrimaryModel({ ...plan, primary: { from: old, to: 'foo/nope' } }), expectCode('INVALID_MODEL'));
  await assert.rejects(applyPrimaryModel({ ...plan, primary: { from: 'foo/not-current', to: next } }), expectCode('CONFLICT'));
  assert.deepEqual(await readFile(file), bytes);
});

test('stale plans conflict after file edits or replacement with identical bytes', posix, async t => {
  const { file, dir } = await setup(t);
  const initial = await planPrimaryModel(file, next);
  const current = (await readFile(file, 'utf8')) + '\n';
  await writeFile(file, current);
  await assert.rejects(applyPrimaryModel(initial), expectCode('CONFLICT'));
  assert.equal(await readFile(file, 'utf8'), current);
  const sameContentPlan = await planPrimaryModel(file, next);
  const replacement = path.join(dir, 'replacement');
  await writeFile(replacement, current, { mode: 0o600 });
  await rename(replacement, file);
  await assert.rejects(applyPrimaryModel(sameContentPlan), expectCode('CONFLICT'));
  assert.equal(await readFile(file, 'utf8'), current);
});

test('a plan becomes a conflict when its source is truncated or removed', async t => {
  const { file } = await setup(t);
  const initial = await planPrimaryModel(file, next);
  await writeFile(file, '{');
  await assert.rejects(applyPrimaryModel(initial), expectCode('CONFLICT'));
  assert.equal(await readFile(file, 'utf8'), '{');
  await rm(file);
  await assert.rejects(applyPrimaryModel(initial), expectCode('CONFLICT'));
});

test('non-private mode and permission drift are refused', posix, async t => {
  const { file, dir } = await setup(t);
  const initial = await planPrimaryModel(file, next);
  await chmod(file, 0o640);
  await assert.rejects(applyPrimaryModel(initial), expectCode('CONFLICT'));
  await assert.rejects(applyPrimaryModel(await planPrimaryModel(file, next)), expectCode('UNSUPPORTED_PERMISSIONS'));
  assert.equal((await lstat(file)).mode & 0o777, 0o640);
  assert.deepEqual(await readdir(dir), ['openclaw.json']);
});

test('shared writable parent is refused and parent permission drift invalidates an existing plan', posix, async t => {
  const { file, dir } = await setup(t);
  const bytes = await readFile(file);
  const plan = await planPrimaryModel(file, next);
  await chmod(dir, 0o770);
  await assert.rejects(applyPrimaryModel(plan), expectCode('CONFLICT'));
  await assert.rejects(applyPrimaryModel(await planPrimaryModel(file, next)), expectCode('UNSUPPORTED_PERMISSIONS'));
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual(await readdir(dir), ['openclaw.json']);
});

test('symlink leaf or ancestor, hardlink and nonregular path are refused', posix, async t => {
  const { file, dir } = await setup(t);
  const leaf = path.join(dir, 'leaf.json');
  await symlink(file, leaf);
  await assert.rejects(inspectConfig(leaf), expectCode('UNSAFE_PATH'));
  const nested = path.join(dir, 'nested');
  await mkdir(nested);
  await writeFile(path.join(nested, 'openclaw.json'), '{}', { mode: 0o600 });
  const alias = path.join(dir, 'alias');
  await symlink(nested, alias);
  await assert.rejects(inspectConfig(path.join(alias, 'openclaw.json')), expectCode('UNSAFE_PATH'));
  await link(file, path.join(dir, 'second-name'));
  await assert.rejects(inspectConfig(file), expectCode('UNSAFE_PATH'));
  await assert.rejects(inspectConfig(nested), expectCode('UNSAFE_PATH'));
});

test('preexisting lock is honored without deleting it', posix, async t => {
  const { file, dir } = await setup(t);
  const lock = path.join(dir, '.openclaw.json.clawtools.lock');
  await writeFile(lock, 'other-operation', { mode: 0o600 });
  const bytes = await readFile(file);
  await assert.rejects(applyPrimaryModel(await planPrimaryModel(file, next)), expectCode('LOCKED'));
  assert.equal(await readFile(lock, 'utf8'), 'other-operation');
  assert.deepEqual(await readFile(file), bytes);
});

test('two cooperative writers cannot both commit against the same version', posix, async t => {
  const { file, dir } = await setup(t);
  const a = await planPrimaryModel(file, next);
  const b = await planPrimaryModel(file, 'native/catalog');
  const results = await Promise.allSettled([applyPrimaryModel(a), applyPrimaryModel(b)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(['LOCKED', 'CONFLICT'].includes(results.find(r => r.status === 'rejected').reason.code));
  assert.equal((await inspectConfig(file)).primary, results.find(r => r.status === 'fulfilled').value.primary);
  assert.deepEqual(await readdir(dir), ['openclaw.json']);
});

test('oversized file and missing path fail', async t => {
  const { file, dir } = await setup(t);
  await truncate(file, 8 * 1024 * 1024 + 1);
  await assert.rejects(inspectConfig(file), expectCode('TOO_LARGE'));
  await assert.rejects(inspectConfig(path.join(dir, 'missing.json')), expectCode('NOT_FOUND'));
});

test('non-Linux writes explicitly refused rather than risking ACL changes', { skip: process.platform === 'linux' }, async t => {
  const { file } = await setup(t);
  const before = await readFile(file);
  await assert.rejects(applyPrimaryModel(await planPrimaryModel(file, next)), expectCode('UNSUPPORTED_PERMISSIONS'));
  assert.deepEqual(await readFile(file), before);
});

for (const name of ['OPENCLAW_CONFIG_READONLY','OPENCLAW_NIX_MODE']) {
  test(`${name} prevents changed writes but supports inspection and no-op plans`, async t => {
    const {file}=await setup(t);
    const planned=await planPrimaryModel(file,next);const unchanged=await planPrimaryModel(file,old);
    const raw=await readFile(file);const saved=process.env[name];process.env[name]='1';
    try {
      assert.equal((await inspectConfig(file)).primary,old);
      await assert.rejects(applyPrimaryModel(planned),expectCode('READ_ONLY'));
      assert.deepEqual(await readFile(file),raw);
      assert.equal((await applyPrimaryModel(unchanged)).changed,false);
    } finally { if(saved===undefined)delete process.env[name];else process.env[name]=saved; }
  });
}
