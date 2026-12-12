/**
 * Read-only, opt-in adapter for a trusted locally installed OpenClaw CLI.
 * Native JSON is consumed in memory and projected onto a fixed public contract.
 * No provider listing, status probe, inference, config write or shell is used.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, realpath as fsRealpath } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const MAX_OUTPUT = 1024 * 1024;
const MAX_SOURCE = 8 * 1024 * 1024;
const MAX_MANIFEST = 256 * 1024;
const DEFAULT_TIMEOUT = 20_000;
const MESSAGES = Object.freeze({
  INVALID_PATH: 'Select an existing regular local configuration file.',
  NATIVE_NOT_FOUND: 'The OpenClaw CLI was not found. Install OpenClaw or provide its absolute native executable or package entry path.',
  NATIVE_UNSUPPORTED_EXECUTABLE: 'Use a trusted native OpenClaw binary or the absolute JavaScript entry declared by the installed openclaw package. Shell wrappers and command text are not supported.',
  NATIVE_TIMEOUT: 'The native configuration command exceeded its time limit.',
  NATIVE_OUTPUT_LIMIT: 'The native configuration command exceeded its output limit.',
  NATIVE_INVALID_CONFIG: 'Native OpenClaw validation did not accept the selected config in the isolated environment. Confirm it with your local OpenClaw CLI.',
  NATIVE_PROTOCOL: 'The native CLI returned an unsupported response. Use a compatible OpenClaw version.',
  NATIVE_EXECUTION: 'The native configuration command could not finish. Verify the local OpenClaw installation and its Node.js requirements.',
  NATIVE_CONFIG_CHANGED: 'The selected configuration changed during native inspection. Inspect again before relying on the result.',
});

export class NativeError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.NATIVE_EXECUTION);
    this.name = 'NativeError';
    this.code = code;
  }
}
const fail = code => { throw new NativeError(code); };
const normalError = error => error instanceof NativeError ? error : new NativeError('NATIVE_EXECUTION');
const utf8 = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const samePath = (a, b) => process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const physicalRealpath = promisify(fsRealpath.native);

function windowsPathParts(file) {
  // Ordinary drive-local paths only. Never contact UNC shares or accept
  // namespace/alternate-stream aliases as part of the native read boundary.
  const normalized = path.win32.normalize(file);
  const root = path.win32.parse(normalized).root;
  if (!/^[A-Za-z]:\\$/.test(root)) fail('INVALID_PATH');
  const parts = normalized.slice(root.length).split('\\');
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || /[:\x00]/.test(part) || /[. ]$/.test(part))) fail('INVALID_PATH');
  return { root, parts, normalized };
}

function selectedConfig(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) fail('INVALID_PATH');
  const file = path.resolve(filePath);
  if (process.platform === 'win32') windowsPathParts(file);
  return file;
}

const stamp = stat => [stat.dev, stat.ino, stat.mode, stat.uid, stat.gid, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(':');

async function sourceFingerprint(file) {
  let handle;
  try {
    const named = await lstat(file, { bigint: true });
    if (!named.isFile() || named.isSymbolicLink() || named.size > BigInt(MAX_SOURCE)) fail('INVALID_PATH');
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const before = await handle.stat({ bigint: true });
    if (stamp(before) !== stamp(named)) fail('NATIVE_CONFIG_CHANGED');
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let used = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, used);
      if (!bytesRead) break;
      used += bytesRead;
      if (used > MAX_SOURCE || used > Number(before.size)) fail('NATIVE_CONFIG_CHANGED');
      hash.update(buffer.subarray(0, bytesRead));
    }
    const after = await handle.stat({ bigint: true });
    if (used !== Number(before.size) || stamp(before) !== stamp(after) || stamp(after) !== stamp(await lstat(file, { bigint: true }))) fail('NATIVE_CONFIG_CHANGED');
    return stamp(after) + ':' + hash.digest('hex');
  } catch (error) {
    if (error instanceof NativeError) throw error;
    fail('INVALID_PATH');
  } finally {
    if (handle) await handle.close();
  }
}

/**
 * Windows' ordinary realpath can preserve DOS short-name spelling while the
 * native OS resolver exposes physical names. The native include loader uses
 * both, and requires one coherent directory boundary. Supply the native
 * spelling only after proving the entire selected component chain is the
 * same physical path. Changing an include root through junctions, mount
 * aliases, reordered/collapsed components or a second volume is not allowed.
 */
async function verifiedNativeSelection(file, fingerprint) {
  if (process.platform !== 'win32') return { nativePath: file, directoryReceipt: '' };
  try {
    const original = windowsPathParts(file);
    const physical = windowsPathParts(await physicalRealpath(file));
    const parentPhysical = path.win32.normalize(await physicalRealpath(path.win32.dirname(file)));
    if (original.root.toLowerCase() !== physical.root.toLowerCase() || original.parts.length !== physical.parts.length || path.win32.dirname(physical.normalized) !== parentPhysical) fail('INVALID_PATH');
    if (path.win32.normalize(await physicalRealpath(physical.normalized)) !== physical.normalized) fail('INVALID_PATH');
    const identities = [];
    for (let length = 0; length <= original.parts.length; length++) {
      const lexicalPath = path.win32.join(original.root, ...original.parts.slice(0, length));
      const canonicalPath = path.win32.join(physical.root, ...physical.parts.slice(0, length));
      const leaf = length === original.parts.length;
      const [lexical, canonical] = await Promise.all([lstat(lexicalPath, { bigint: true }), lstat(canonicalPath, { bigint: true })]);
      const allowedType = stat => !stat.isSymbolicLink() && (leaf ? stat.isFile() : stat.isDirectory());
      if (!allowedType(lexical) || !allowedType(canonical)) fail('INVALID_PATH');
      if (lexical.dev === 0n || lexical.ino === 0n || canonical.dev === 0n || canonical.ino === 0n || lexical.dev !== canonical.dev || lexical.ino !== canonical.ino || lexical.mode !== canonical.mode) fail('INVALID_PATH');
      if (leaf && lexicalPath !== canonicalPath && (lexical.nlink !== 1n || canonical.nlink !== 1n)) fail('INVALID_PATH');
      identities.push([lexical.dev.toString(), lexical.ino.toString(), lexical.mode.toString()]);
    }
    if (await sourceFingerprint(physical.normalized) !== fingerprint || await sourceFingerprint(file) !== fingerprint) fail('NATIVE_CONFIG_CHANGED');
    return { nativePath: physical.normalized, directoryReceipt: JSON.stringify(identities) };
  } catch (error) {
    if (error instanceof NativeError) throw error;
    fail('INVALID_PATH');
  }
}

// Do not execute arbitrary script shims. For npm-based OpenClaw, accept the
// declared bin entry in a package identifying itself as openclaw, and invoke
// the current Node binary with that absolute entry as a literal argument.
// This validates shape, not publisher authenticity: the installation must be trusted.
const versionPattern = /^\d{4}\.\d{1,2}\.\d{1,2}(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?$/;
const validVersion = value => typeof value === 'string' && value.length <= 80 && versionPattern.test(value);
async function jsEntry(entry) {
  let directory = path.dirname(entry);
  for (let depth = 0; depth < 5; depth++) {
    const manifestPath = path.join(directory, 'package.json');
    try {
      const stat = await lstat(manifestPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_MANIFEST) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
      const manifest = JSON.parse(utf8(await readFile(manifestPath)));
      const declared = typeof manifest.bin === 'string' && manifest.name === 'openclaw' ? manifest.bin : manifest.bin?.openclaw;
      if (manifest.name !== 'openclaw' || !validVersion(manifest.version) || typeof declared !== 'string' || path.isAbsolute(declared)) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
      const bin = path.resolve(directory, declared);
      const relative = path.relative(directory, bin);
      if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !samePath(await realpath(bin), entry)) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
      return { command: process.execPath, prefix: [entry], manifestVersion: manifest.version };
    } catch (error) {
      if (error instanceof NativeError) throw error;
      if (error?.code !== 'ENOENT') fail('NATIVE_UNSUPPORTED_EXECUTABLE');
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  fail('NATIVE_UNSUPPORTED_EXECUTABLE');
}

async function binaryHeader(file) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const bytes = Buffer.alloc(4);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead < 4) return false;
    const hex = bytes.toString('hex');
    if (process.platform === 'win32') return hex.startsWith('4d5a');
    if (process.platform === 'darwin') return ['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(hex);
    if (process.platform === 'linux') return hex === '7f454c46';
    return false;
  } catch { return false; }
  finally { if (handle) await handle.close(); }
}

async function resolveCandidate(candidate) {
  try {
    const entry = await realpath(candidate);
    const stat = await lstat(entry);
    if (!stat.isFile()) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
    if (/\.(?:js|mjs|cjs)$/i.test(entry)) return await jsEntry(entry);
    if (process.platform === 'win32' && !/\.exe$/i.test(entry)) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
    if (!await binaryHeader(entry)) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
    await access(entry, constants.X_OK);
    return { command: entry, prefix: [], manifestVersion: null };
  } catch (error) {
    if (error instanceof NativeError) throw error;
    fail(error?.code === 'ENOENT' ? 'NATIVE_NOT_FOUND' : 'NATIVE_UNSUPPORTED_EXECUTABLE');
  }
}

async function nativeExecutable(executable) {
  if (executable !== undefined) {
    if (typeof executable !== 'string' || executable.includes('\0') || !path.isAbsolute(executable)) fail('NATIVE_UNSUPPORTED_EXECUTABLE');
    return await resolveCandidate(executable);
  }
  // Never search implicit current-directory or relative PATH entries.
  for (const directory of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, process.platform === 'win32' ? 'openclaw.exe' : 'openclaw');
    try {
      await lstat(candidate);
      return await resolveCandidate(candidate);
    } catch (error) {
      if (error instanceof NativeError || error?.code !== 'ENOENT') throw normalError(error);
    }
    if (process.platform === 'win32') {
      try {
        await lstat(path.join(directory, 'openclaw.cmd'));
        // npm on Windows installs this well-known package next to its shim.
        // Never pass the cmd shim through cmd.exe.
        return await resolveCandidate(path.join(directory, 'node_modules', 'openclaw', 'openclaw.mjs'));
      } catch (error) {
        if (error instanceof NativeError) throw error.code === 'NATIVE_NOT_FOUND' ? new NativeError('NATIVE_UNSUPPORTED_EXECUTABLE') : error;
        if (error?.code !== 'ENOENT') throw new NativeError('NATIVE_UNSUPPORTED_EXECUTABLE');
      }
    }
  }
  fail('NATIVE_NOT_FOUND');
}

async function isolatedEnvironment(directory, file) {
  const dirs = {};
  for (const name of ['state', 'config', 'cache', 'data', 'runtime', 'temp', 'appdata', 'localappdata']) {
    dirs[name] = path.join(directory, name);
    await mkdir(dirs[name], { mode: 0o700 });
  }
  // Fresh credentials, proxy settings, NODE_OPTIONS, LD_PRELOAD, .env, shell
  // settings and arbitrary parent env names are deliberately not inherited.
  const env = Object.assign(Object.create(null), {
    HOME: directory,
    USERPROFILE: directory,
    OPENCLAW_HOME: directory,
    OPENCLAW_STATE_DIR: dirs.state,
    OPENCLAW_CONFIG_PATH: file,
    OPENCLAW_CONFIG_READONLY: '1',
    OPENCLAW_NO_AUTO_UPDATE: '1',
    OPENCLAW_OFFLINE: '1',
    OPENCLAW_LOAD_SHELL_ENV: '0',
    // Verified current OpenClaw config loader's shell-import deferral, even
    // if the selected config has env.shellEnv.enabled=true.
    OPENCLAW_DEFER_SHELL_ENV_FALLBACK: '1',
    OPENCLAW_EXEC_SHELL_SNAPSHOT: '0',
    OPENCLAW_DIAGNOSTICS: '0',
    DO_NOT_TRACK: '1',
    CLAWHUB_DISABLE_TELEMETRY: '1',
    CI: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    XDG_CONFIG_HOME: dirs.config,
    XDG_CACHE_HOME: dirs.cache,
    XDG_DATA_HOME: dirs.data,
    XDG_RUNTIME_DIR: dirs.runtime,
    TMPDIR: dirs.temp,
    TEMP: dirs.temp,
    TMP: dirs.temp,
    APPDATA: dirs.appdata,
    LOCALAPPDATA: dirs.localappdata,
  });
  if (process.platform === 'win32') {
    for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive']) {
      const value = process.env[key];
      if (typeof value === 'string' && path.isAbsolute(value)) env[key] = value;
    }
    const root = env.SystemRoot ?? env.WINDIR;
    env.PATH = [path.dirname(process.execPath), ...(root ? [path.join(root, 'System32'), root] : [])].join(path.delimiter);
  } else {
    env.PATH = [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':');
    env.LANG = 'C.UTF-8';
    env.LC_ALL = 'C.UTF-8';
  }
  return env;
}

function terminate(child) {
  // On Unix detached creates a dedicated process group for this invocation.
  // Never signal another process identified through config or the environment.
  if (child.pid && process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
  }
  try { child.kill('SIGKILL'); } catch { /* already exited */ }
}

function run(launcher, args, env, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(launcher.command, [...launcher.prefix, ...args], {
        cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch {
      reject(new NativeError('NATIVE_EXECUTION'));
      return;
    }
    let settled = false;
    let total = 0;
    let failure = null;
    let grace;
    const stdout = [];
    const timer = setTimeout(() => stop('NATIVE_TIMEOUT'), timeoutMs);
    const finish = callback => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      callback();
    };
    function stop(code) {
      if (settled || failure) return;
      failure = code;
      terminate(child);
      // Bound waiting even if descendant processes hold inherited pipes.
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(() => reject(new NativeError(failure)));
      }, 1000);
    }
    const count = (chunk, capture) => {
      if (settled || failure) return;
      total += chunk.length;
      if (total > MAX_OUTPUT) {
        stop('NATIVE_OUTPUT_LIMIT');
        return;
      }
      if (capture) stdout.push(chunk);
    };
    child.stdout.on('data', chunk => count(chunk, true));
    child.stderr.on('data', chunk => count(chunk, false));
    child.stdout.on('error', () => stop('NATIVE_EXECUTION'));
    child.stderr.on('error', () => stop('NATIVE_EXECUTION'));
    child.once('error', () => finish(() => reject(new NativeError(failure ?? 'NATIVE_EXECUTION'))));
    child.once('close', (code, signal) => finish(() => {
      if (failure || signal !== null || code === null) reject(new NativeError(failure ?? 'NATIVE_EXECUTION'));
      else resolve({ code, stdout: Buffer.concat(stdout) });
    }));
  });
}

const own = (value, key) => Object.hasOwn(value, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseJson(bytes) {
  try { return JSON.parse(utf8(bytes)); }
  catch { fail('NATIVE_PROTOCOL'); }
}

function checkedVersion(result, expected) {
  if (result.code !== 0) fail('NATIVE_EXECUTION');
  let text;
  try { text = utf8(result.stdout).trim(); }
  catch { fail('NATIVE_PROTOCOL'); }
  const match = /^OpenClaw (\S+)(?: \([0-9a-f]{7,64}\))?$/.exec(text);
  if (!match || !validVersion(match[1]) || (expected !== null && match[1] !== expected)) fail('NATIVE_PROTOCOL');
  return match[1];
}

function checkedValidation(result, file) {
  if (result.code !== 0 && result.code !== 1) fail('NATIVE_EXECUTION');
  const value = parseJson(result.stdout);
  if (!record(value) || typeof value.path !== 'string' || !path.isAbsolute(value.path) || path.resolve(value.path) !== path.resolve(file)) fail('NATIVE_PROTOCOL');
  if (result.code === 1 && value.valid === false) fail('NATIVE_INVALID_CONFIG');
  if (result.code !== 0 || value.valid !== true) fail('NATIVE_PROTOCOL');
}

const part = /^[A-Za-z0-9][A-Za-z0-9_.:+@-]*$/;
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && value.split('/').every(item => item.length <= 384 && part.test(item));
const UNSET_PREFIX = 'Config path is valid but unset: agents.defaults.model. ';
const UNSET_MESSAGES = new Set([
  UNSET_PREFIX + 'The runtime default applies until you set an authored value with openclaw config set agents.defaults.model <value>.',
  UNSET_PREFIX + 'Set the value in your external deployment source, deploy the updated config, then rerun this command.',
  UNSET_PREFIX + 'Set the value in your Nix source, rebuild your deployment, then rerun this command.',
]);

function selectedModels(result) {
  if (result.code !== 0 && result.code !== 1) fail('NATIVE_EXECUTION');
  const value = parseJson(result.stdout);
  if (result.code === 1) {
    if (record(value) && value.ok === false && record(value.error) && value.error.type === 'cli_error' && UNSET_MESSAGES.has(value.error.message)) return { primary: null, fallbacks: [] };
    fail('NATIVE_EXECUTION');
  }
  let primary = null;
  let fallbacks = [];
  if (typeof value === 'string') primary = value;
  else if (record(value)) {
    if (!own(value, 'primary') && !own(value, 'fallbacks') && Object.keys(value).length) fail('NATIVE_PROTOCOL');
    if (own(value, 'primary')) primary = value.primary;
    if (own(value, 'fallbacks')) fallbacks = value.fallbacks;
  } else fail('NATIVE_PROTOCOL');
  if (primary !== null && !identifier(primary)) fail('NATIVE_PROTOCOL');
  if (!Array.isArray(fallbacks) || fallbacks.length > 1000 || !fallbacks.every(identifier)) fail('NATIVE_PROTOCOL');
  return { primary, fallbacks };
}

/**
 * Explicitly selected file, local trusted CLI, isolated home and state.
 * Config get validates the declared selection, not the provider catalog.
 * No OS-level sandbox is imposed on the trusted native executable.
 */
export async function inspectNativeConfig(filePath, options = {}) {
  if (!record(options) || Object.keys(options).some(key => !['executable', 'timeoutMs'].includes(key))) fail('NATIVE_EXECUTION');
  const { executable, timeoutMs = DEFAULT_TIMEOUT } = options;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 25 || timeoutMs > 120_000) fail('NATIVE_EXECUTION');
  const file = selectedConfig(filePath);
  let initial, selection, directory, result, failure;
  try {
    initial = await sourceFingerprint(file);
    selection = await verifiedNativeSelection(file, initial);
    const launcher = await nativeExecutable(executable);
    directory = await mkdtemp(path.join(await realpath(os.tmpdir()), 'clawtools-native-'));
    const env = await isolatedEnvironment(directory, selection.nativePath);
    const nativeVersion = checkedVersion(await run(launcher, ['--version'], env, directory, timeoutMs), launcher.manifestVersion);
    checkedValidation(await run(launcher, ['config', 'validate', '--json'], env, directory, timeoutMs), selection.nativePath);
    const { primary, fallbacks } = selectedModels(await run(launcher, ['config', 'get', 'agents.defaults.model', '--json'], env, directory, timeoutMs));
    const modelReferences = [...new Set([primary, ...fallbacks].filter(value => typeof value === 'string' && value.includes('/')))].sort();
    const providerIds = [...new Set(modelReferences.map(value => value.slice(0, value.indexOf('/'))))].sort();
    result = { path: file, nativeVersion, valid: true, primary, fallbacks, providerIds, modelReferences, coverage: 'declared-selection-only', providerConnectivity: 'not-tested' };
  } catch (error) {
    failure = normalError(error);
  } finally {
    if (initial) {
      try {
        if (await sourceFingerprint(file) !== initial) failure = new NativeError('NATIVE_CONFIG_CHANGED');
        if (selection) {
          const finalSelection = await verifiedNativeSelection(file, initial);
          if (finalSelection.nativePath !== selection.nativePath || finalSelection.directoryReceipt !== selection.directoryReceipt) failure = new NativeError('NATIVE_CONFIG_CHANGED');
        }
      } catch { failure = new NativeError('NATIVE_CONFIG_CHANGED'); }
    }
    if (directory) {
      try { await rm(directory, { recursive: true, force: true }); }
      catch { failure ??= new NativeError('NATIVE_EXECUTION'); }
    }
  }
  if (failure) throw failure;
  return result;
}

// A domain-separated, path-independent identifier for *authored selections*.
// Preserve ordering, duplicates, aliases and the distinction between a model
// and an unset primary. Deliberately never hash credentials or config bytes.
export function selectionDigest({ primary, fallbacks }) {
  const bytes = JSON.stringify(['clawtools.selection.v1', primary, fallbacks]);
  return 'ocsel-v1:' + createHash('sha256').update(bytes, 'utf8').digest('hex');
}

/** Compare resolved profile defaults, not their inventories or provider health. */
export async function compareNativeConfigs(fromFile, toFile, options = {}) {
  const files = [selectedConfig(fromFile), selectedConfig(toFile)];
  // Both root files must span the complete pair of upstream reads. In
  // particular a change to A while B is being read must not pass unnoticed.
  // OpenClaw does not give us a transaction over included files.
  const before = await Promise.all(files.map(sourceFingerprint));
  const from = await inspectNativeConfig(files[0], options);
  const to = await inspectNativeConfig(files[1], options);
  const after = await Promise.all(files.map(sourceFingerprint))
    .catch(() => fail('NATIVE_CONFIG_CHANGED'));
  if (after.some((value, i) => value !== before[i])) fail('NATIVE_CONFIG_CHANGED');
  if (from.nativeVersion !== to.nativeVersion) fail('NATIVE_PROTOCOL');
  const primary = { from: from.primary, to: to.primary, changed: from.primary !== to.primary };
  const fallbacks = {
    from: from.fallbacks, to: to.fallbacks,
    changed: from.fallbacks.length !== to.fallbacks.length ||
      from.fallbacks.some((id, i) => id !== to.fallbacks[i]),
  };
  return {
    equal: !primary.changed && !fallbacks.changed, primary, fallbacks,
    fromDigest: selectionDigest(from), toDigest: selectionDigest(to),
    nativeVersion: from.nativeVersion,
    coverage: 'declared-selection-only', providerConnectivity: 'not-tested',
  };
}
