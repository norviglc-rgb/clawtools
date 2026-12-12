/**
 * Offline OpenClaw configuration inspection and primary-model editing.
 * Reads only the explicitly selected strict-JSON file. Nothing evaluates JS,
 * expands environment variables, calls a provider, or opens credential stores.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, statfs, unlink } from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 128;
const MAX_NODES = 250_000;
// Linux <linux/magic.h>: local filesystems with conventional POSIX mode
// semantics. Unknown filesystems and remote mounts use native OpenClaw.
const LOCAL_FS = new Set([0xef53n, 0x9123683en, 0x58465342n, 0x01021994n, 0x858458f6n, 0x794c7630n, 0xf2f52010n]);
const MESSAGES = Object.freeze({
  INVALID_PATH: 'Select an absolute or relative path to a regular configuration file.',
  NOT_FOUND: 'Configuration file or its parent was not found.',
  ACCESS_DENIED: 'The configuration could not be accessed with the current account.',
  UNSAFE_PATH: 'Symbolic links, linked files and non-regular configuration files are unsupported.',
  TOO_LARGE: 'The selected configuration exceeds the supported size.',
  INVALID_JSON: 'The selected configuration is not strict UTF-8 JSON. For JSON5 or includes, use native OpenClaw configuration commands.',
  DUPLICATE_KEY: 'Duplicate object keys are ambiguous; use native OpenClaw or resolve them before editing.',
  UNSUPPORTED_INCLUDE: 'Configurations using $include are unsupported for offline editing. Use native OpenClaw configuration commands.',
  INVALID_SCHEMA: 'The local model configuration has an unsupported shape. Use native OpenClaw configuration commands.',
  INVALID_MODEL: 'Select a valid provider/model reference from the configured local inventory.',
  MODEL_POLICY: 'The proposed primary is not admitted by the local default model policy. Review the policy with native OpenClaw.',
  UNSUPPORTED_POLICY: 'The local default model policy uses an unsupported or ambiguous shape. Use native OpenClaw configuration commands.',
  INVALID_PLAN: 'The change plan is malformed or inconsistent. Generate a fresh plan.',
  CONFLICT: 'The configuration or its filesystem identity has changed. Generate a fresh plan.',
  LOCKED: 'Another ClawTools operation holds the configuration lock. Verify that it has finished before trying again.',
  READ_ONLY: 'OpenClaw is configured as read-only or Nix-managed; this operation will not change the file.',
  UNSUPPORTED_PERMISSIONS: 'Offline writes require Linux local POSIX storage, a caller-owned mode 0600 file and an owner-controlled parent. Use native OpenClaw for other filesystems or permission models.',
  IO_ERROR: 'The configuration operation could not be completed.',
  POST_WRITE_CONFLICT: 'The atomic replacement completed, but its final state could not be confirmed. Inspect the file before retrying.',
});

/** Messages intentionally never interpolate data from the file or OS errors. */
export class ConfigError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.IO_ERROR);
    this.name = 'ConfigError';
    this.code = code;
  }
}

const fail = code => { throw new ConfigError(code); };

function normalizeError(error) {
  if (error instanceof ConfigError) return error;
  const code = ({ ENOENT: 'NOT_FOUND', ENOTDIR: 'NOT_FOUND', EACCES: 'ACCESS_DENIED', EPERM: 'ACCESS_DENIED', ELOOP: 'UNSAFE_PATH' })[error?.code];
  return new ConfigError(code ?? 'IO_ERROR');
}

function absoluteFile(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('\0')) fail('INVALID_PATH');
  const full = path.resolve(filePath);
  if (full === path.parse(full).root) fail('INVALID_PATH');
  return full;
}

const fileId = stat => `${stat.dev}:${stat.ino}`;
const fileStamp = stat => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode, stat.size, stat.nlink, stat.mtimeNs, stat.ctimeNs].join(':');
const contentHash = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (bytes, stat, directories) => createHash('sha256')
  .update(JSON.stringify([contentHash(bytes), fileStamp(stat), directories])).digest('hex');

async function directoryEntries(filename) {
  // Reject symlinks anywhere below the filesystem root, not only the leaf.
  const parsed = path.parse(path.dirname(filename));
  let cursor = parsed.root;
  const entries = [];
  const root = await lstat(cursor, { bigint: true });
  if (root.isSymbolicLink() || !root.isDirectory()) fail('UNSAFE_PATH');
  entries.push({ stat: root, path: cursor });
  for (const name of path.dirname(filename).slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, name);
    const stat = await lstat(cursor, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail('UNSAFE_PATH');
    entries.push({ stat, path: cursor });
  }
  return entries;
}

const directoryStamp = ({ stat }) => `${fileId(stat)}:${stat.uid}:${stat.gid}:${stat.mode}`;
async function directoryIdentity(filename) { return (await directoryEntries(filename)).map(directoryStamp); }

const sameDirectories = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

async function readSource(filename) {
  const directories = await directoryIdentity(filename);
  const named = await lstat(filename, { bigint: true });
  if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n) fail('UNSAFE_PATH');
  if (named.size > BigInt(MAX_BYTES)) fail('TOO_LARGE');
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || fileStamp(named) !== fileStamp(before)) fail('CONFLICT');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const now = await lstat(filename, { bigint: true });
    if (offset !== Number(before.size) || fileStamp(before) !== fileStamp(after) || fileStamp(before) !== fileStamp(now) || !sameDirectories(directories, await directoryIdentity(filename))) fail('CONFLICT');
    const actual = bytes.subarray(0, offset);
    return { bytes: actual, stat: after, directories, fingerprint: fingerprint(actual, after, directories) };
  } finally {
    await handle.close();
  }
}

/**
 * Tiny strict JSON syntax tree with original source offsets. Unlike rewriting
 * JSON.stringify(JSON.parse(...)), this preserves opaque values, their exact
 * number syntax, property order, newlines and whitespace outside the edit.
 */
function parseStrict(bytes) {
  let source;
  try {
    // Preserve a BOM as an unsupported character, rather than silently removing it.
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { fail('INVALID_JSON'); }
  let i = 0;
  let nodes = 0;
  let includes = false;
  const ws = () => { while (/^[\x20\t\r\n]$/.test(source[i] ?? '')) i++; };
  const expect = token => { if (source[i++] !== token) fail('INVALID_JSON'); };
  function readString() {
    const start = i;
    expect('"');
    while (i < source.length) {
      const c = source[i++];
      if (c === '\\') { i++; continue; }
      if (c === '"') {
        try { return { kind: 'string', start, end: i, value: JSON.parse(source.slice(start, i)) }; }
        catch { fail('INVALID_JSON'); }
      }
    }
    fail('INVALID_JSON');
  }
  function value(depth) {
    if (depth > MAX_DEPTH) fail('INVALID_JSON');
    if (++nodes > MAX_NODES) fail('TOO_LARGE');
    ws();
    const start = i;
    if (source[i] === '{') {
      i++; ws();
      const properties = new Map();
      if (source[i] !== '}') {
        while (true) {
          ws();
          const keyToken = readString();
          const key = keyToken.value;
          if (properties.has(key)) fail('DUPLICATE_KEY');
          if (key === '$include') includes = true;
          ws(); expect(':');
          const node = value(depth + 1);
          properties.set(key, { keyStart: keyToken.start, node });
          ws();
          if (source[i] === '}') break;
          expect(',');
        }
      }
      expect('}');
      return { kind: 'object', start, end: i, properties };
    }
    if (source[i] === '[') {
      i++; ws();
      const items = [];
      if (source[i] !== ']') {
        while (true) {
          items.push(value(depth + 1));
          ws();
          if (source[i] === ']') break;
          expect(',');
        }
      }
      expect(']');
      return { kind: 'array', start, end: i, items };
    }
    if (source[i] === '"') return readString();
    const primitive = /(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;
    primitive.lastIndex = i;
    const match = primitive.exec(source);
    if (!match) fail('INVALID_JSON');
    i = primitive.lastIndex;
    return { kind: 'primitive', start, end: i };
  }
  const root = value(0);
  ws();
  if (i !== source.length || root.kind !== 'object') fail('INVALID_JSON');
  if (includes) fail('UNSUPPORTED_INCLUDE');
  return { source, root };
}

const field = (node, key) => node?.properties?.get(key)?.node;
const requireObject = node => { if (node !== undefined && node.kind !== 'object') fail('INVALID_SCHEMA'); return node; };
const referencePart = /^[A-Za-z0-9][A-Za-z0-9_.:+@-]*$/;
const validPart = value => typeof value === 'string' && value.length <= 256 && referencePart.test(value);
const validModelId = value => typeof value === 'string' && value.length <= 384 && value.split('/').every(validPart);
function validReference(value) {
  if (typeof value !== 'string' || value.length > 512) return false;
  const sep = value.indexOf('/');
  return sep > 0 && validPart(value.slice(0, sep)) && validModelId(value.slice(sep + 1));
}
const validPrimary = value => validReference(value) || validPart(value);

function validPattern(value) {
  if (validReference(value)) return true;
  if (typeof value !== 'string' || !value.endsWith('*') || value.indexOf('*') !== value.length - 1) return false;
  const prefix = value.slice(0, -1);
  return prefix.endsWith('/') ? validPrimary(prefix.slice(0, -1)) : validReference(prefix);
}

function defaultModelPolicy(defaults, metadata) {
  const policy = field(defaults, 'modelPolicy');
  if (policy && policy.kind !== 'object') fail('UNSUPPORTED_POLICY');
  const allow = field(policy, 'allow');
  const aliases = new Map();
  for (const [reference, { node }] of metadata?.properties ?? []) {
    const alias = field(node, 'alias');
    if (validReference(reference) && alias?.kind === 'string' && validPart(alias.value)) {
      if (!aliases.has(alias.value)) aliases.set(alias.value, new Set());
      aliases.get(alias.value).add(reference);
    }
  }
  let entries;
  if (allow !== undefined) {
    if (allow.kind !== 'array' || allow.items.some(node => node.kind !== 'string')) fail('UNSUPPORTED_POLICY');
    entries = allow.items.map(node => node.value);
  } else {
    // Older OpenClaw releases use this map as an allowlist, newer releases
    // separate aliases/metadata from policy. Without explicit policy, obey
    // the possible legacy restriction rather than assuming an upgrade ran.
    entries = [...(metadata?.properties.keys() ?? [])];
  }
  return entries.map(entry => {
    if (validPattern(entry)) return entry;
    if (allow !== undefined && aliases.has(entry) && aliases.get(entry).size === 1) return [...aliases.get(entry)][0];
    fail('UNSUPPORTED_POLICY');
  });
}

function localInventory(root) {
  const agents = requireObject(field(root, 'agents'));
  const defaults = requireObject(field(agents, 'defaults'));
  const model = field(defaults, 'model');
  if (model && !['string', 'object'].includes(model.kind)) fail('INVALID_SCHEMA');
  const primaryNode = model?.kind === 'string' ? model : field(model, 'primary');
  if (primaryNode && (primaryNode.kind !== 'string' || !validPrimary(primaryNode.value))) fail('INVALID_SCHEMA');
  const primary = primaryNode?.value ?? null;
  const entries = new Map();
  const addReference = reference => {
    if (!validReference(reference)) return;
    const slash = reference.indexOf('/');
    const id = reference.slice(0, slash);
    if (!entries.has(id)) entries.set(id, new Set());
    entries.get(id).add(reference.slice(slash + 1));
  };
  const catalog = requireObject(field(root, 'models'));
  const providers = requireObject(field(catalog, 'providers'));
  for (const [id, entry] of providers?.properties ?? []) {
    if (!validPart(id)) continue;
    const provider = requireObject(entry.node);
    if (!entries.has(id)) entries.set(id, new Set());
    const models = field(provider, 'models');
    if (models && models.kind !== 'array') fail('INVALID_SCHEMA');
    for (const item of models?.items ?? []) {
      const modelId = field(requireObject(item), 'id');
      if (modelId?.kind === 'string' && validModelId(modelId.value)) addReference(`${id}/${modelId.value}`);
    }
  }
  const metadata = requireObject(field(defaults, 'models'));
  for (const key of metadata?.properties.keys() ?? []) addReference(key);
  addReference(primary);
  const fallbacks = field(model, 'fallbacks');
  if (fallbacks && fallbacks.kind !== 'array') fail('INVALID_SCHEMA');
  for (const node of fallbacks?.items ?? []) {
    if (node.kind !== 'string') fail('INVALID_SCHEMA');
    addReference(node.value);
  }
  const inventory = [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([id, ids]) => ({ id, models: [...ids].sort() }));
  return { agents, defaults, model, primary, primaryNode, metadata, providers: inventory, modelReferences: inventory.flatMap(({ id, models }) => models.map(modelId => `${id}/${modelId}`)) };
}

async function existingConfig(filePath) {
  const filename = absoluteFile(filePath);
  const file = await readSource(filename);
  return loadedConfig(filename, file);
}

function loadedConfig(filename, file) {
  const syntax = parseStrict(file.bytes);
  const inventory = localInventory(syntax.root);
  return { filename, ...file, ...syntax, inventory };
}

export async function inspectConfig(filePath) {
  try {
    const { filename, fingerprint, inventory } = await existingConfig(filePath);
    return { path: filename, fingerprint, primary: inventory.primary, providers: inventory.providers, modelReferences: inventory.modelReferences };
  } catch (error) { throw normalizeError(error); }
}

function permittedTarget(inventory, target) {
  if (!validReference(target) || !inventory.modelReferences.includes(target)) fail('INVALID_MODEL');
  if (target === inventory.primary) return;
  const entries = defaultModelPolicy(inventory.defaults, inventory.metadata);
  if (entries.length && !entries.some(entry => entry.endsWith('*') ? target.startsWith(entry.slice(0, -1)) : target === entry)) fail('MODEL_POLICY');
}

export async function planPrimaryModel(filePath, target) {
  try {
    const { filename, fingerprint, inventory } = await existingConfig(filePath);
    permittedTarget(inventory, target);
    return { version: 1, path: filename, fingerprint, primary: { from: inventory.primary, to: target }, changed: inventory.primary !== target };
  } catch (error) { throw normalizeError(error); }
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function checkPlan(plan) {
  if (!exactKeys(plan, ['version', 'path', 'fingerprint', 'primary', 'changed']) || plan.version !== 1 || typeof plan.path !== 'string' || !path.isAbsolute(plan.path) || absoluteFile(plan.path) !== plan.path || !/^[0-9a-f]{64}$/.test(typeof plan.fingerprint === 'string' ? plan.fingerprint : '') || !exactKeys(plan.primary, ['from', 'to']) || (plan.primary.from !== null && !validPrimary(plan.primary.from)) || !validReference(plan.primary.to) || typeof plan.changed !== 'boolean' || plan.changed !== (plan.primary.from !== plan.primary.to)) fail('INVALID_PLAN');
}

async function writablePrivateFile(config) {
  // Node has no portable API for copying an arbitrary file's security ACL to a
  // replacement. Private POSIX mode has a zero group/other ACL mask; retaining
  // owner and group and exact user-only permission bits avoids widening access.
  const stat = config.stat;
  const mode = Number(stat.mode & 0o7777n);
  if (process.platform !== 'linux' || typeof process.geteuid !== 'function' || stat.uid !== BigInt(process.geteuid()) || mode !== 0o600) fail('UNSUPPORTED_PERMISSIONS');
  const uid = BigInt(process.geteuid());
  const entries = await directoryEntries(config.filename);
  if (!sameDirectories(entries.map(directoryStamp), config.directories)) fail('CONFLICT');
  const parent = entries.at(-1);
  if (parent.stat.uid !== uid || (parent.stat.mode & 0o022n) !== 0n || (parent.stat.mode & 0o300n) !== 0o300n || parent.stat.dev !== stat.dev) fail('UNSUPPORTED_PERMISSIONS');
  for (const { stat: directory } of entries) {
    // A sticky public ancestor (for example /tmp) is fine, but a non-sticky
    // group/other-writable ancestor can rename the selected directory.
    if ((directory.uid !== 0n && directory.uid !== uid) || ((directory.mode & 0o022n) !== 0n && (directory.mode & 0o1000n) === 0n)) fail('UNSUPPORTED_PERMISSIONS');
  }
  const filesystem = await statfs(parent.path, { bigint: true });
  if (!LOCAL_FS.has(filesystem.type & 0xffffffffn)) fail('UNSUPPORTED_PERMISSIONS');
  return mode;
}

function updateText(config, target) {
  const { source, root, inventory: { agents, defaults, model, primaryNode } } = config;
  const quoted = JSON.stringify(target);
  if (primaryNode) return source.slice(0, primaryNode.start) + quoted + source.slice(primaryNode.end);
  const addMember = (object, key, payload) => {
    const last = [...object.properties.values()].at(-1);
    const member = `${JSON.stringify(key)}: ${payload}`;
    if (!last) return source.slice(0, object.start + 1) + member + source.slice(object.start + 1);
    const lineStart = source.lastIndexOf('\n', last.keyStart - 1) + 1;
    const indent = source.slice(lineStart, last.keyStart);
    const separator = lineStart > 0 && /^[ \t]*$/.test(indent) ? `${source[lineStart - 2] === '\r' ? '\r\n' : '\n'}${indent}` : ' ';
    return source.slice(0, last.node.end) + ',' + separator + member + source.slice(last.node.end);
  };
  if (model) return addMember(model, 'primary', quoted);
  if (defaults) return addMember(defaults, 'model', JSON.stringify({ primary: target }));
  if (agents) return addMember(agents, 'defaults', JSON.stringify({ model: { primary: target } }));
  return addMember(root, 'agents', JSON.stringify({ defaults: { model: { primary: target } } }));
}

async function sameFileOrConflict(config) {
  try {
    const current = await readSource(config.filename);
    if (current.fingerprint !== config.fingerprint) fail('CONFLICT');
  } catch (error) {
    if (error instanceof ConfigError && error.code === 'CONFLICT') throw error;
    fail('CONFLICT');
  }
}

async function unlinkOwned(filename, identity, directories) {
  if (!identity) return;
  try {
    if (!sameDirectories(directories, await directoryIdentity(filename))) return;
    const stat = await lstat(filename, { bigint: true });
    if (stat.isFile() && fileId(stat) === identity) await unlink(filename);
  } catch { /* Never delete an unknown replacement or mask the main result. */ }
}

/**
 * Apply an explicitly approved plan. The caller must independently bind plans
 * imported from another process to its selected configuration path; a plan is
 * a proposed local edit, not an authorization token.
 *
 * Atomic visibility comes from same-directory rename. The exclusive lock
 * serializes ClawTools writers, and the source is re-read immediately before
 * rename. Node has no filesystem compare-and-swap operation; non-cooperating
 * writers must not edit this file during the final rename window.
 */
export async function applyPrimaryModel(plan) {
  let lock, temporary, lockId, tempId, config, committed = false;
  try {
    checkPlan(plan);
    let file;
    try { file = await readSource(plan.path); }
    catch (error) {
      const normalized = normalizeError(error);
      if (['NOT_FOUND', 'UNSAFE_PATH', 'TOO_LARGE', 'CONFLICT'].includes(normalized.code)) fail('CONFLICT');
      throw normalized;
    }
    // Compare before parsing changed source text, so truncation, invalid JSON
    // or an unsupported shape introduced after planning is also stale state.
    if (file.fingerprint !== plan.fingerprint) fail('CONFLICT');
    config = loadedConfig(plan.path, file);
    if (config.inventory.primary !== plan.primary.from) fail('CONFLICT');
    permittedTarget(config.inventory, plan.primary.to);
    if (!plan.changed) return { path: config.filename, fingerprint: config.fingerprint, primary: config.inventory.primary, changed: false };
    if (['OPENCLAW_CONFIG_READONLY','OPENCLAW_NIX_MODE'].some(key => /^(?:1|true|yes|on)$/i.test(process.env[key]?.trim() ?? ''))) fail('READ_ONLY');
    const mode = await writablePrivateFile(config);
    const parent = path.dirname(config.filename);
    lock = path.join(parent, `.${path.basename(config.filename)}.clawtools.lock`);
    let lockHandle;
    try {
      lockHandle = await open(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    } catch (error) {
      if (error?.code === 'EEXIST') fail('LOCKED');
      throw error;
    }
    try {
      lockId = fileId(await lockHandle.stat({ bigint: true }));
    } finally { await lockHandle.close(); }
    await sameFileOrConflict(config);
    const updated = Buffer.from(updateText(config, plan.primary.to), 'utf8');
    if (updated.length > MAX_BYTES) fail('TOO_LARGE');
    const verified = localInventory(parseStrict(updated).root);
    if (verified.primary !== plan.primary.to) fail('INVALID_SCHEMA');
    temporary = path.join(parent, `.${path.basename(config.filename)}.clawtools-${randomUUID()}.tmp`);
    const tempHandle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      const initial = await tempHandle.stat({ bigint: true });
      tempId = fileId(initial);
      if (initial.uid !== config.stat.uid || initial.gid !== config.stat.gid) {
        try { await tempHandle.chown(Number(config.stat.uid), Number(config.stat.gid)); }
        catch { fail('UNSUPPORTED_PERMISSIONS'); }
      }
      await tempHandle.chmod(mode);
      await tempHandle.writeFile(updated);
      await tempHandle.sync();
      const final = await tempHandle.stat({ bigint: true });
      if (final.uid !== config.stat.uid || final.gid !== config.stat.gid || Number(final.mode & 0o7777n) !== mode || final.nlink !== 1n) fail('UNSUPPORTED_PERMISSIONS');
    } finally { await tempHandle.close(); }
    const candidate = await readSource(temporary);
    if (fileId(candidate.stat) !== tempId || !candidate.bytes.equals(updated) || candidate.stat.uid !== config.stat.uid || candidate.stat.gid !== config.stat.gid || Number(candidate.stat.mode & 0o7777n) !== mode) fail('CONFLICT');
    await sameFileOrConflict(config);
    const tempCheck = await lstat(temporary, { bigint: true });
    const lockCheck = await lstat(lock, { bigint: true });
    if (fileStamp(candidate.stat) !== fileStamp(tempCheck) || !lockCheck.isFile() || fileId(lockCheck) !== lockId) fail('CONFLICT');
    await rename(temporary, config.filename);
    committed = true;
    let directorySynced = false;
    try {
      const directory = await open(parent, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0));
      try { await directory.sync(); directorySynced = true; }
      finally { await directory.close(); }
    } catch { /* Atomic visibility is confirmed below; crash durability differs by filesystem. */ }
    const final = await readSource(config.filename);
    if (!final.bytes.equals(updated) || final.stat.uid !== config.stat.uid || final.stat.gid !== config.stat.gid || Number(final.stat.mode & 0o7777n) !== mode || fileId(final.stat) !== tempId) fail('POST_WRITE_CONFLICT');
    return { path: config.filename, fingerprint: final.fingerprint, primary: plan.primary.to, changed: true, directorySynced };
  } catch (error) { throw committed ? new ConfigError('POST_WRITE_CONFLICT') : normalizeError(error); }
  finally {
    if (config) {
      await unlinkOwned(temporary ?? '', tempId, config.directories);
      await unlinkOwned(lock ?? '', lockId, config.directories);
    }
  }
}

// Shared bounded JSON and provider/model grammar for the session-list audit.
export {parseStrict, validPart, validReference};
