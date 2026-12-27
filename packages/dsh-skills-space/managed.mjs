import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { devNull, homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { skillVersionFromContent } from './dist/dsh-skill-version.mjs';
import { editInstallConfig } from './dist/edit-install-config.mjs';
import { installConfig, readUpstream, skillFolderHashes } from './dist/upstream-readonly.mjs';
import { repository, skillName } from './marketplace.mjs';

const execute = promisify(execFile);
const require = createRequire(import.meta.url);
const yaml = createRequire(require.resolve('skills/package.json'))('yaml');
export function skillVersion(content) {
  return skillVersionFromContent(content, yaml);
}

const prepareTree = fileURLToPath(new URL('./dist/prepare-skill-tree.mjs', import.meta.url));
const gitInstaller = fileURLToPath(new URL('./dist/install-reviewed-git.mjs', import.meta.url));
const discover = fileURLToPath(new URL('./dist/discover.mjs', import.meta.url));
const agentMetadata = new URL('./dist/agents.json', import.meta.url);
const sourceParser = fileURLToPath(new URL('./dist/source.mjs', import.meta.url));
const providerInspector = fileURLToPath(new URL('./dist/provider.mjs', import.meta.url));
const downloader = fileURLToPath(new URL('./dist/download.mjs', import.meta.url));
const previewLifetime = 10 * 60 * 1000;
const upstream = readUpstream(require.resolve('skills/package.json'));
const originalSkillHashes = upstream.then(skillFolderHashes);
const comparisonHashes = upstream.then(source => skillFolderHashes(source, async (path, options) =>
  (await readdir(path, options)).filter(entry => !cacheEntry(entry))));
const trashCommand = '/usr/bin/trash';

export class InstallRejection extends Error {}

function lockPath(workspace) {
  if (workspace) return join(workspace, 'skills-lock.json');
  return process.env.XDG_STATE_HOME ? join(process.env.XDG_STATE_HOME, 'skills/.skill-lock.json') : join(homedir(), '.agents/.skill-lock.json');
}

export async function managedEntries(workspace) {
  const path = lockPath(workspace);
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Invalid skills lock');
    const lock = JSON.parse(await readFile(path, 'utf8'));
    if (!(workspace ? [1, 2].includes(lock.version) : [1, 2, 3].includes(lock.version)) || !lock.skills || typeof lock.skills !== 'object' || Array.isArray(lock.skills)) throw new Error('Unsupported skills lock');
    for (const entry of Object.values(lock.skills)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid skill record');
      if (!workspace && lock.version < 3) {
        delete entry.contentHash;
        if (typeof entry.skillFolderHash !== 'string') entry.skillFolderHash = '';
      }
    }
    return lock.skills;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function managedCandidate(candidate, workspace, entries) {
  const source = workspace ? 'project-agents' : 'user-agents';
  const path = join(workspace ?? homedir(), '.agents', 'skills', candidate.name, 'SKILL.md');
  return candidate.source === source && candidate.path === path && Object.hasOwn(entries, candidate.name);
}

const gitTimeout = 600_000;
function gitEnvironment(directory) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
    HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
    ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
    GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https',
    GIT_HTTP_LOW_SPEED_LIMIT: '1', GIT_HTTP_LOW_SPEED_TIME: '90',
    GH_CONFIG_DIR: directory, GH_PROMPT_DISABLED: '1', GIT_ASKPASS: '', DISABLE_TELEMETRY: '1', SKILLS_NO_CONFIG: '1',
  };
}

function sourceRepository(input) {
  if (typeof input !== 'string') return undefined;
  const source = input.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '');
  return repository(source) ? source : undefined;
}

async function checkTarget(root) {
  if (await realpath(root) !== resolve(root)) throw new Error('Linked installation base');
  for (const path of [join(root, '.agents'), join(root, '.agents/skills')]) {
    try { if (!(await lstat(path)).isDirectory()) throw new Error('Linked or invalid installation directory'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function fileInfo(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function hashableFiles(directory) {
  const files = [];
  async function collect(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) await collect(child);
      else if (entry.isFile()) files.push(child);
      if (files.length > 5000) throw new InstallRejection('update-unavailable');
    }
  }
  await collect(directory);
  return files.map(file => [relative(directory, file).split('\\').join('/'), file]);
}

async function contentHash(directory, document) {
  const files = (await hashableFiles(directory)).sort(([a], [b]) => a.localeCompare(b));
  const digest = createHash('sha256');
  for (let start = 0; start < files.length; start += 8) {
    const batch = await Promise.all(files.slice(start, start + 8).map(async ([name, path]) => [name, document && name === 'SKILL.md' ? document : await readFile(path)]));
    for (const [name, bytes] of batch) digest.update(name).update(bytes);
  }
  return digest.digest('hex');
}

async function fileHashes(directory, document) {
  const files = await hashableFiles(directory);
  const result = new Map();
  for (let start = 0; start < files.length; start += 8) {
    const batch = await Promise.all(files.slice(start, start + 8).map(async ([name, path]) =>
      [name, createHash('sha256').update(document && name === 'SKILL.md' ? document : await readFile(path)).digest('hex')]));
    for (const [name, hash] of batch) result.set(name, hash);
  }
  return result;
}

async function comparisonFiles(directory) {
  const files = new Map();
  let bytes = 0;
  async function collect(path) {
    const entries = await readdir(path, { withFileTypes: true });
    entries.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) await collect(child);
      else if (entry.isFile()) {
        if (files.size >= 100 || bytes + (await stat(child)).size > 8 * 1024 * 1024) throw new InstallRejection('diff-unavailable');
        const content = await readFile(child);
        bytes += content.length;
        if (bytes > 8 * 1024 * 1024) throw new InstallRejection('diff-unavailable');
        files.set(relative(directory, child).split('\\').join('/'), content);
      } else throw new InstallRejection('diff-unavailable');
    }
  }
  await collect(directory);
  return files;
}

function contentHashMap(files) {
  const digest = createHash('sha256');
  for (const [path, bytes] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) digest.update(path).update(bytes);
  return digest.digest('hex');
}

// Match the desktop tree digest without using the installation lock as a version.
export async function skillFingerprint(path) {
  if (basename(path) !== 'SKILL.md') return null;
  const files = await comparisonFiles(dirname(path));
  const digest = createHash('sha256');
  const length = Buffer.alloc(8);
  for (const [name, bytes] of files) {
    length.writeBigUInt64LE(BigInt(Buffer.byteLength(name)));
    digest.update(length).update(name);
    length.writeBigUInt64LE(BigInt(bytes.length));
    digest.update(length).update(bytes);
  }
  return digest.digest('hex');
}

// Keep installation versions and pre-write content hashes byte-exact.
function cacheFile(name) {
  return name === '.DS_Store' || /^(?:thumbs\.db|.*\.pyc)$/i.test(name);
}
function cacheEntry(entry) {
  return entry.isDirectory() ? entry.name === '__pycache__' : entry.isFile() && cacheFile(entry.name);
}
function changedPaths(original, current, equal) {
  return [...new Set([...original.keys(), ...current.keys()])].filter(path => {
    const parts = path.split('/');
    return !cacheFile(parts.pop()) && !parts.includes('__pycache__') && !equal(original.get(path), current.get(path));
  }).sort();
}
async function compareContents(original, current, revision, version) {
  const changed = changedPaths(original, current, (a, b) => a && b && a.equals(b));
  if (changed.length > 100) throw new InstallRejection('diff-unavailable');
  const files = changed.map(name => {
    const before = original.get(name), after = current.get(name);
    const binary = [before, after].filter(Boolean).some(bytes => {
      if (bytes.includes(0)) return true;
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return false; }
      catch { return true; }
    });
    return { path: name, status: !before ? 'added' : !after ? 'deleted' : 'modified', binary, diff: '' };
  });
  const text = new Map(files.filter(file => !file.binary).map(file => [file.path, file]));
  if (!text.size) return { revision, version, files };
  const directory = await mkdtemp(join(tmpdir(), 'dsh-skills-diff-'));
  try {
    for (const [side, contents] of [['a', original], ['b', current]]) {
      await mkdir(join(directory, side));
      for (const name of text.keys()) {
        if (!contents.has(name)) continue;
        const path = join(directory, side, name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, contents.get(name));
      }
    }
    let output;
    try {
      output = (await execute('git', ['-c', 'core.quotepath=false', 'diff', '--no-index', '--no-renames',
        '--no-prefix', '--no-ext-diff', '--no-textconv', '--no-color', '--', 'a', 'b'],
      { cwd: directory, timeout: 10000, maxBuffer: 2 * 1024 * 1024 })).stdout;
    } catch (error) {
      if (error.code !== 1) throw error;
      output = error.stdout;
    }
    for (const chunk of output.split(/^diff --git /m).slice(1)) {
      const hunk = chunk.search(/^@@ /m);
      if (hunk < 0) continue;
      const header = chunk.slice(0, hunk);
      const path = [...header.matchAll(/^(?:---|\+\+\+) (.+)$/gm)].map(match => match[1]).filter(value => value !== '/dev/null').at(-1);
      if (!path) continue;
      const raw = path.startsWith('"') ? JSON.parse(path) : path.replace(/\t$/, '');
      const file = text.get(raw.slice(2));
      if (file) file.diff = chunk.slice(hunk);
    }
    return { revision, version, files };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function gitTreeHash(directory, ignoreCache = false) {
  async function tree(path) {
    const children = [];
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const child = join(path, entry.name);
      if (ignoreCache && cacheEntry(entry)) continue;
      if (!entry.isDirectory() && !entry.isFile()) throw new InstallRejection('update-unavailable');
      const bytes = entry.isDirectory() ? await tree(child) : await readFile(child);
      if (ignoreCache && entry.isDirectory() && !bytes.length) continue;
      const mode = entry.isDirectory() ? '40000' : (await stat(child)).mode & 0o111 ? '100755' : '100644';
      const object = createHash('sha1').update(`${entry.isDirectory() ? 'tree' : 'blob'} ${bytes.length}\0`).update(bytes).digest();
      children.push({ name: entry.name, mode, object, directory: entry.isDirectory() });
    }
    children.sort((a, b) => Buffer.compare(Buffer.from(a.name + (a.directory ? '/' : '')), Buffer.from(b.name + (b.directory ? '/' : ''))));
    return Buffer.concat(children.map(({ name, mode, object }) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), object])));
  }
  const bytes = await tree(directory);
  return createHash('sha1').update(`tree ${bytes.length}\0`).update(bytes).digest('hex');
}

async function installedRevisionMatches(directory, entry) {
  const recorded = entry?.computedHash || entry?.skillFolderHash;
  if (typeof recorded !== 'string') return null;
  if (/^[a-f\d]{64}$/i.test(recorded)) {
    const { hash, legacyHash } = await (await originalSkillHashes)(directory);
    if (recorded === hash || recorded === legacyHash) return true;
    const filtered = await (await comparisonHashes)(directory);
    return recorded === filtered.hash || recorded === filtered.legacyHash;
  }
  if (/^[a-f\d]{40}$/i.test(recorded)) return await gitTreeHash(directory) === recorded || await gitTreeHash(directory, true) === recorded;
  return null;
}

function aliasOf(entry, name) {
  if (!entry.skillName || entry.skillName === name) return null;
  if (!skillName(entry.skillName)) throw new InstallRejection('update-unavailable');
  return { from: entry.skillName, to: name };
}

function updateAddress(entry, target) {
  const type = entry?.sourceType;
  const value = type === 'well-known' ? entry.sourceBaseUrl || entry.sourceUrl : entry?.sourceUrl || entry?.source;
  if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value)) return null;
  if (type === 'local') return resolve(target.path ?? homedir(), value);
  if (!['github', 'git', 'gitlab', 'well-known'].includes(type)) return null;
  if (type === 'github' && repository(value)) return value;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.search || url.hash) return null;
  if (url.protocol === 'https:' || (type === 'well-known' && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return value;
  return null;
}

export function updateOrigin(target, name, entry) {
  const address = updateAddress(entry, target);
  if (!address) return null;
  const id = createHash('sha256').update(JSON.stringify([target.path ?? null, name, entry])).digest('hex');
  return { id, address, kind: entry.sourceType, ref: typeof entry.ref === 'string' ? entry.ref : null,
    commit: /^[a-f\d]{40}$/i.test(entry.commit ?? '') ? entry.commit : null };
}

function updateSource(entry, target) {
  const source = updateAddress(entry, target);
  if (!source || entry.sourceType === 'well-known') return source;
  const folder = typeof entry.skillPath === 'string' ? entry.skillPath.replace(/\/?SKILL\.md$/, '').replace(/\/$/, '') : '';
  if (entry.sourceType === 'local') return folder ? join(source, folder) : source;
  // Always resolve the recorded host. A shortened owner/repo is ambiguous outside GitHub.
  return source + (entry.ref ? '#' + entry.ref : '');
}

function websiteReview(installation, currentHash, digest) {
  return createHash('sha256').update(JSON.stringify([installation, currentHash, digest])).digest('hex');
}

function checkedRevision(installation, plan, name, currentHash) {
  if (plan.digests) return websiteReview(installation, currentHash, plan.digests.get(name));
  return createHash('sha256').update(JSON.stringify([
    installation, currentHash, plan.hashes.get(name), plan.git?.commit, plan.digests?.get(name),
  ])).digest('hex');
}

async function updateDirectory(directory) {
  return (await fileInfo(directory))?.isDirectory() && (await fileInfo(join(directory, 'SKILL.md')))?.isFile();
}

async function reviewRevision(path, entry, independent = false) {
  const digest = createHash('sha256').update(JSON.stringify(entry));
  let count = 0;
  async function observe(path, relative = '') {
    if (++count > 5000) throw new InstallRejection('removal-unavailable');
    const info = await fileInfo(path);
    if (!info) throw new InstallRejection('removal-unavailable');
    if (!info.isDirectory() && !info.isFile()) throw new InstallRejection('removal-linked-file');
    if (independent && info.isFile() && info.nlink !== 1n) throw new InstallRejection('removal-shared-file');
    digest.update(JSON.stringify([relative, info.dev, info.ino, info.mode, info.size, info.ctimeNs, info.mtimeNs].map(String)));
    if (info.isDirectory()) {
      for (const name of (await readdir(path)).sort()) {
        if (independent && (name === '.dsh' || (relative && name === 'SKILL.md'))) throw new InstallRejection('removal-nested-skill');
        await observe(join(path, name), relative + '/' + name);
      }
    }
  }
  await observe(path);
  return digest.digest('hex');
}

async function managedRevision(target, name, entries, alternatives) {
  const root = target.path ?? homedir();
  const skill = join(root, '.agents/skills', name);
  if (!skillName(name) || !(await fileInfo(skill))?.isDirectory()
    || !(await fileInfo(join(skill, 'SKILL.md')))?.isFile()) throw new InstallRejection('removal-unavailable');
  for (const directory of alternatives) {
    if (await fileInfo(join(directory, name))) throw new InstallRejection('removal-shared-alternative');
  }
  return reviewRevision(skill, entries[name] ?? null);
}

export async function hasNativeTrash() {
  if (process.platform !== 'darwin') return false;
  try { await access(trashCommand); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export function managedLifecycle(withFileLock) {
  const plans = new Map();
  // Keep private Git objects only while their reviewed plans are usable.
  const checkedSources = new Map();
  function forget(directory) {
    const cached = checkedSources.get(directory);
    if (!cached) return;
    clearTimeout(cached.timer);
    checkedSources.delete(directory);
    void rm(directory, { recursive: true, force: true }).catch(() => {});
  }
  function keep(directory, plan) {
    if (checkedSources.size >= 16) forget(checkedSources.keys().next().value);
    const timer = setTimeout(() => forget(directory), previewLifetime);
    timer.unref();
    checkedSources.set(directory, { plan, timer });
  }
  const pending = new Set();
  let agents;
  const upstreamAgents = async () => agents ??= JSON.parse(await readFile(agentMetadata, 'utf8'));
  async function protectedAgentRoots(workspace) {
    const home = homedir();
    const configured = (key, fallback) => process.env[key]?.trim() || join(home, fallback);
    const bases = {
      home, codexHome: configured('CODEX_HOME', '.codex'), qwenHome: configured('QWEN_HOME', '.qwen'),
      reasonixHome: configured('REASONIX_HOME', '.reasonix'), configHome: configured('XDG_CONFIG_HOME', '.config'),
      autohandHome: configured('AUTOHAND_HOME', '.autohand'),
      claudeHome: configured('CLAUDE_CONFIG_DIR', '.claude'),
      grokHome: configured('GROK_HOME', '.grok'),
      hermesHome: configured('HERMES_HOME', '.hermes'),
      vibeHome: configured('VIBE_HOME', '.vibe'),
    };
    const roots = new Set([join(home,'.iflow/skills')]);
    if (workspace) roots.add(join(workspace,'.iflow/skills'));
    for (const { projectPath, globalBase, globalPath, legacyProject, legacyGlobal } of await upstreamAgents()) {
      if (workspace) for (const path of [projectPath, ...legacyProject]) roots.add(join(workspace, path));
      for (const {base,path} of legacyGlobal) if (bases[base]) roots.add(join(bases[base],path));
      if (globalBase === 'openclaw') {
        for (const alias of ['.openclaw', '.clawdbot', '.moltbot']) roots.add(join(home, alias, globalPath));
      } else if (globalBase && bases[globalBase]) roots.add(join(bases[globalBase], globalPath));
    }
    return roots;
  }
  const cli = () => join(dirname(require.resolve('skills/package.json')), 'bin/cli.mjs');
  const run = (args, cwd, timeout = 120000) => execute(process.execPath, [cli(), ...args], {
    cwd, env: { ...gitEnvironment(cwd), XDG_STATE_HOME: process.env.XDG_STATE_HOME },
    timeout, maxBuffer: 2 * 1024 * 1024,
  });
  function installArgs(plan, names) {
    const requested = plan.alias ? [plan.alias.from] : names;
    if (plan.git) {
      return [gitInstaller, JSON.stringify({
        ...plan.git, fullDepth: plan.fullDepth, source: plan.source, scope: plan.target.path ? 'project' : 'global',
        skills: requested, skillPath: plan.entry?.skillPath,
        rename: plan.alias ? { [plan.alias.from]: plan.alias.to } : undefined,
      }), require.resolve('skills/package.json')];
    }
    return [cli(), 'add', plan.source, ...(plan.website ? [] : ['--json']), '--agent', 'universal', '--skill', ...requested,
      ...(plan.alias ? ['--rename', plan.alias.to] : []), '--yes', '--copy', ...(plan.fullDepth === false ? [] : ['--full-depth']), ...(plan.target.path ? [] : ['--global'])];
  }
  function reportedInstall(args, stdout, names) {
    if (!args.includes('--json')) return true;
    const rows = JSON.parse(stdout);
    return Array.isArray(rows) && rows.length === names.length && names.every(name =>
      rows.filter(row => row.name === name && row.status === 'installed').length === 1);
  }
  function installedEntry(plan, current, name) {
    const entry = current[name];
    return Object.hasOwn(current, name) && (entry.skillName ?? name) === (plan.alias?.from ?? name)
      && (!plan.git || entry.commit === plan.git.commit && entry.ref === plan.git.ref
      && (!plan.entry?.skillPath || entry.skillPath === plan.entry.skillPath));
  }
  async function mutate(root, work) {
    if (pending.has(root)) throw new InstallRejection('installation-busy');
    pending.add(root);
    try {
      if (await realpath(root) !== resolve(root)) throw new Error('Linked installation base');
      return await withFileLock(join(root, '.dsh-skills-space-install'), work, { waitMs: 0 });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('atomic-write: timed out waiting for the writer lock')) throw new InstallRejection('installation-busy');
      throw error;
    } finally {
      pending.delete(root);
    }
  }
  async function configuration(target, names) {
    return installConfig(await upstream, target.path ?? null, names);
  }
  async function checkedConfig(target, version, names) {
    const config = await configuration(target, names);
    if (!config.version || version !== config.version) throw new InstallRejection('config-changed');
    if (!config.allowed.includes('deepseek-harness')) throw new InstallRejection('config-agents');
    return config;
  }
  async function configuredPreview(input, target, signal, options = {}) {
    if (!options.configVersion) return preview(input, target, signal, options);
    const { fullDepth } = await checkedConfig(target, options.configVersion);
    const result = await preview(input, target, signal, { ...options, fullDepth });
    const plan = plans.get(result.token);
    try {
      const { excluded } = await checkedConfig(target, options.configVersion, result.skills.map(skill=>skill.name));
      result.skills = result.skills.filter(skill=>!excluded.includes(skill.name));
      if (!result.skills.length) throw new InstallRejection('config-excluded');
      if (excluded.length) result.warnings.push('config-excluded:' + excluded.join(', '));
      plan.names = new Set(result.skills.map(skill=>skill.name));
      plan.configVersion = options.configVersion;
      plan.fullDepth = fullDepth;
      return result;
    } catch (error) {
      plans.delete(result.token);
      throw error;
    }
  }
  async function preview(input, target, signal, { fullDepth = true, includeInternal = false, captureName = null, only = captureName, checkRevisions = null, fileScopes = null, updates = null, alias = null } = {}) {
    if (typeof input !== 'string' || !input.trim() || input.length > 8192) throw new InstallRejection('source');
    const packagePath = require.resolve('skills/package.json');
    const parserResult = await execute(process.execPath, [sourceParser, input.trim().startsWith('~/') ? join(homedir(), input.trim().slice(2)) : input.trim(), packagePath], {
      cwd: target.path ?? homedir(), env: gitEnvironment(target.path ?? homedir()), signal, timeout: 5000, maxBuffer: 64 * 1024,
    });
    const parsed = JSON.parse(parserResult.stdout);
    const local = parsed.type === 'local';
    if (!local) {
      if (!['github', 'gitlab', 'git', 'well-known'].includes(parsed.type)) throw new InstallRejection('source');
      const url = URL.parse(parsed.url);
      if (!url || (url.protocol !== 'https:' && !(parsed.type === 'well-known' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password) throw new InstallRejection('source');
      if (parsed.skillFilter && !skillName(parsed.skillFilter)) throw new InstallRejection('source');
      if (parsed.subpath && !['github', 'gitlab'].includes(parsed.type)) throw new InstallRejection('source');
    }
    const directory = await mkdtemp(join(tmpdir(), 'dsh-skills-preview-'));
    let store, unchanged = [];
    try {
      const { parse } = createRequire(packagePath)('yaml');
      let checkout = local ? await realpath(parsed.localPath) : join(directory, 'source');
      const env = gitEnvironment(directory);
      const options = { cwd: directory, env, signal, timeout: !local && parsed.type !== 'well-known' ? gitTimeout : 60000, maxBuffer: 2 * 1024 * 1024 };
      if (parsed.type === 'well-known') {
        const inspected = await execute(process.execPath, [providerInspector, parsed.url, alias ? '--alias' : only ? '--only' : '', alias?.from ?? only ?? '', alias?.to ?? '', packagePath], options);
        const published = JSON.parse(inspected.stdout);
        if (published.directDownload) {
          const downloaded = await execute(process.execPath, [downloader, parsed.url, directory, packagePath], options);
          checkout = JSON.parse(downloaded.stdout).rootDir;
        } else {
          const skills = published.filter(skill => (!parsed.skillFilter || parsed.skillFilter === (alias?.from ?? skill.name)) && (skill.internal !== true || includeInternal)).map(skill => ({ name: skill.name, description: skill.description, internal: skill.internal }));
          if (!skills.length) throw new InstallRejection('source');
          const names = new Set(skills.map(skill => skill.name));
          const hashes = new Map(published.map(skill => [skill.name, contentHashMap(new Map(skill.files.map(([path, hex]) => [path, Buffer.from(hex, 'hex')])))]));
          const selections = new Map(published.map(skill => [skill.name, skill.selectionFingerprint]));
          const upstreamHashes = new Map(published.map(skill => [skill.name, skill.fingerprint]));
          const digests = new Map(published.map(skill => [skill.name, skill.digest]));
          const fileDetails = new Map(published.map(skill => [skill.name, new Map(skill.files.map(([path, hex]) => [path, createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')]))]));
          const token = randomUUID();
          const contents = captureName && published.find(skill => skill.name === captureName)?.files;
          if (contents && (contents.length > 100 || contents.reduce((size, [, hex]) => size + hex.length / 2, 0) > 8 * 1024 * 1024)) throw new InstallRejection('diff-unavailable');
          plans.set(token, { kind: 'install', source: parsed.url, alias, files: new Map(), hashes, selections, upstreamHashes, digests, fileDetails, contents: contents ? new Map(contents.map(([path, hex]) => [path, Buffer.from(hex, 'hex')])) : null, target, names, expires: Date.now() + previewLifetime, website: true, download: false });
          return { token, skills, skillFilter: null, warnings: [] };
        }
      }
      let source = checkout;
      let git;
      if (!local && parsed.type !== 'well-known') {
        await execute('git', ['clone', '--depth=1', '--no-tags', '--filter=blob:none', '--no-checkout', '--', parsed.url, checkout], options);
        if (parsed.ref) {
          await execute('git', ['-C', checkout, 'fetch', '--depth=1', '--filter=blob:none', '--', 'origin', parsed.ref], options);
        }
        const prepared = await execute(process.execPath, [prepareTree, checkout, parsed.ref ? 'FETCH_HEAD' : 'HEAD',
          ...(updates ? [JSON.stringify(updates)] : [])], options);
        if (updates) {
          const index = JSON.parse(prepared.stdout);
          unchanged = index.unchanged;
          if (unchanged.length === updates.length) return { unchanged, commit: index.commit };
          if (index.folders.length) store = { root: checkout, directory, url: parsed.url, ref: parsed.ref, commit: index.commit, folders: index.folders };
        }
        const { stdout: revision } = await execute('git', ['-C', checkout, 'rev-parse', 'HEAD'], options);
        if (!/^[a-f\d]{40}$/.test(revision.trim())) throw new InstallRejection('source');
        source = input.trim();
        git = { commit: revision.trim(), ref: parsed.ref };
      }
      const { stdout } = await execute(process.execPath, [discover, checkout, resolve(checkout, parsed.subpath ?? ''), String(includeInternal), parsed.skillFilter ?? '', packagePath, String(fullDepth)], options);
      const { paths, warnings } = JSON.parse(stdout);
      const skills = [];
      const names = new Set();
      const files = new Map();
      const hashes = new Map();
      const selections = new Map();
      const sourceRevisions = new Map();
      const fileDetails = new Map();
      let contents = null;
      let sourceTree = null;
      let sourceLockHashes = null;
      for (const path of paths) {
        const content = await readFile(join(path, 'SKILL.md'), 'utf8');
        const frontmatter = content.match(/^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---(?:\s|$)/)?.[1];
        if (!frontmatter) continue;
        const metadata = parse(frontmatter);
        if (alias && metadata?.name !== alias.from) continue;
        if (alias) metadata.name = alias.to;
        if (!skillName(metadata?.name) || typeof metadata.description !== 'string' || !metadata.description.trim() || names.has(metadata.name)) continue;
        if (['disableModelInvocation', 'modelInvocable', 'userInvocable'].some(key => Object.hasOwn(metadata, key))) continue;
        if (['disable-model-invocation', 'user-invocable'].some(key => Object.hasOwn(metadata, key) && !/^(?:true|false|yes|no|on|off|1|0)$/i.test(String(metadata[key])))) continue;
        names.add(metadata.name);
        if (local) files.set(metadata.name, { path, revision: await reviewRevision(path, { name: metadata.name }) });
        const renamed = alias && await (await originalSkillHashes)(path, alias.to);
        const document = renamed && Buffer.from(renamed.content);
        const originalHash = await contentHash(path);
        selections.set(metadata.name, originalHash);
        hashes.set(metadata.name, document ? await contentHash(path, document) : originalHash);
        const recorded = checkRevisions?.get(metadata.name);
        if (fileScopes?.has(metadata.name)) {
          if (await realpath(path) !== await realpath(checkout)) throw new InstallRejection('source');
          const hash = (await upstream).shared.hashSkillFiles([{ path: 'SKILL.md', content: renamed ? renamed.content : content }]);
          sourceRevisions.set(metadata.name, [hash]);
        } else if (/^[a-f\d]{40}$/i.test(recorded ?? '')) sourceRevisions.set(metadata.name, [await gitTreeHash(path)]);
        else if (/^[a-f\d]{64}$/i.test(recorded ?? '')) {
          const { hash, legacyHash } = renamed && target.path ? renamed : await (await originalSkillHashes)(path);
          sourceRevisions.set(metadata.name, [hash, legacyHash]);
        }
        fileDetails.set(metadata.name, await fileHashes(path, document));
        if (metadata.name === captureName) {
          contents = await comparisonFiles(path);
          if (document) contents.set('SKILL.md', document);
          sourceTree = await gitTreeHash(path);
          sourceLockHashes = renamed && target.path ? renamed : await (await originalSkillHashes)(path);
        }
        skills.push({ name: metadata.name, description: metadata.description, internal: metadata.metadata?.internal === true });
      }
      if (!skills.length) throw new Error('No compatible skill found');
      const now = Date.now();
      for (const [key, plan] of plans) if (plan.expires <= now) plans.delete(key);
      if (plans.size >= 16) plans.delete(plans.keys().next().value);
      const token = randomUUID();
      plans.set(token, { kind: 'install', source: parsed.type === 'well-known' ? parsed.url : source, git, store, alias, files, hashes, selections, sourceRevisions, fileDetails, contents, sourceTree, sourceLockHashes, target, names, expires: now + previewLifetime, website: parsed.type === 'well-known', download: parsed.type === 'well-known' });
      if (store) keep(directory, plans.get(token));
      return { token, skills, skillFilter: parsed.skillFilter ?? null, warnings, unchanged, commit: git?.commit };
    } catch (error) {
      if (/Source exceeds preview index limits|Source exceeds 200 skill preview limit/.test(error.stderr)) throw new InstallRejection('source-index-limit');
      if (/Source (file )?exceeds preview limits/.test(error.stderr)) throw new InstallRejection('source-content-limit');
      if (error.killed || /Operation too slow|Clone timed out/i.test(error.stderr)) throw new InstallRejection('source-timeout');
      throw error;
    } finally { if (!checkedSources.has(directory)) await rm(directory, { recursive: true, force: true }); }
  }
  async function install(token, names, target, rename) {
    let plan = plans.get(token);
    if (plan?.kind !== 'install' || plan.expires <= Date.now() || JSON.stringify(plan.target) !== JSON.stringify(target)) throw new InstallRejection('preview-expired');
    if (!Array.isArray(names) || !names.length || names.length !== new Set(names).size || names.some(name => !plan.names.has(name))) throw new InstallRejection('selection');
    if (rename !== undefined && (names.length !== 1 || !skillName(rename) || rename === names[0])) throw new InstallRejection('selection');
    const alias = rename ? { from: names[0], to: rename } : null;
    const installedNames = alias ? [alias.to] : names;
    const root = target.path ?? homedir();
    return mutate(root, async () => {
      await checkTarget(root);
      const entries = await managedEntries(target.path);
      for (const name of installedNames) {
        if (Object.hasOwn(entries, name) || await fileInfo(join(root, '.agents/skills', name))) throw new InstallRejection('occupied');
      }
      // A collision has not consumed the preview. A submission that proceeds does.
      plans.delete(token);
      for (const name of names) {
        const file = plan.files.get(name);
        if (file) {
          let current;
          try { current = await reviewRevision(file.path, { name }); }
          catch { throw new InstallRejection('preview-expired'); }
          if (current !== file.revision) throw new InstallRejection('preview-expired');
        }
      }
      const { configVersion, fullDepth } = plan;
      if (alias || plan.website) {
        // Reuse the same source inspection and upstream document rewrite as updates.
        // Compare published bytes by source name, then verify installed bytes by alias.
        const checked = await preview(plan.source, target, AbortSignal.timeout(gitTimeout), { includeInternal: true, alias, fullDepth });
        const current = plans.get(checked.token);
        plans.delete(checked.token);
        if (!current || current.git?.commit !== plan.git?.commit || current.download !== plan.download ||
            names.some((name, index) => current.selections.get(installedNames[index]) !== plan.selections.get(name))) {
          throw new InstallRejection('preview-expired');
        }
        plan = { ...current, fullDepth };
      }
      if (configVersion) {
        const { excluded } = await checkedConfig(target, configVersion, names);
        if (excluded.length) throw new InstallRejection('config-excluded');
      }
      const directory = await mkdtemp(join(tmpdir(), 'dsh-skills-install-'));
      const args = installArgs(plan, installedNames);
      const env = { ...gitEnvironment(directory), XDG_STATE_HOME: process.env.XDG_STATE_HOME };
      let processFailed = false;
      try {
        const { stdout } = await execute(process.execPath, args, { cwd: root, env, timeout: plan.git ? gitTimeout : 120000, maxBuffer: 2 * 1024 * 1024 });
        processFailed = !reportedInstall(args, stdout, installedNames);
      }
      catch { processFailed = true; }
      finally { await rm(directory, { recursive: true, force: true }); }
      const installed = [];
      const current = await managedEntries(target.path);
      for (const name of installedNames) {
        if ((!plan.download || alias) && !installedEntry(plan, current, name)) continue;
        if ((await fileInfo(join(root, '.agents/skills', name, 'SKILL.md')))?.isFile()
          && await contentHash(join(root, '.agents/skills', name)).catch(() => null) === plan.hashes.get(name)) installed.push(name);
      }
      return { installed, failed: processFailed || installed.length !== names.length,
        ...(plan.download ? { collection: 'native' } : {}) };
    });
  }
  async function reviewUpdate(target, name, signal, expected) {
    if (!skillName(name)) throw new InstallRejection('update-unavailable');
    const root = target.path ?? homedir();
    await checkTarget(root);
    const entries = await managedEntries(target.path);
    const entry = entries[name];
    const source = entry && updateSource(entry, target);
    const installed = join(root, '.agents/skills', name);
    const installation = updateOrigin(target, name, entry)?.id;
    if (!source || !installation || !(await updateDirectory(installed))) throw new InstallRejection('update-unavailable');
    if (expected && installation !== expected.installation) throw new InstallRejection('update-conflict');
    const currentHash = await contentHash(installed);
    const cached = expected?.review ? [...checkedSources.values()].find(({ plan }) =>
      plan.expires > Date.now() && plan.hashes.has(name) && expected.review === checkedRevision(installation, plan, name, currentHash)
      && plan.source === source && JSON.stringify(plan.target) === JSON.stringify(target)) : null;
    const inspected = cached ? { token: randomUUID() } : await preview(source, target, signal, {
      alias: aliasOf(entry, name), includeInternal: true, only: name, updates: [{ name, path: entry.skillPath }],
    });
    const plan = cached?.plan ?? plans.get(inspected.token);
    if (!plan?.hashes.has(name)) { plans.delete(inspected.token); throw new InstallRejection('update-unavailable'); }
    const latestHash = plan.hashes.get(name);
    if (expected && expected.review !== checkedRevision(installation, plan, name, currentHash)) {
      plans.delete(inspected.token);
      throw new InstallRejection('update-conflict');
    }
    const currentFiles = await fileHashes(installed);
    const latestFiles = plan.fileDetails.get(name);
    const changedFiles = changedPaths(currentFiles, latestFiles, Object.is);
    plans.set(inspected.token, { ...plan, kind: 'update', name, entry, currentHash, latestHash });
    const recordedMatch = await recordedSnapshotMatches(target, name, entry, installed, signal);
    return { token: inspected.token, name, source: entry.source, changed: latestHash !== currentHash,
      localModified: recordedMatch === null ? null : !recordedMatch, changedFiles };
  }
  async function checkUpdates(target, names, signal, installations) {
    const root = target.path ?? homedir();
    await checkTarget(root);
    const entries = await managedEntries(target.path);
    const groups = new Map();
    const result = new Map();
    const ids = new Map();
    const selected = installations && new Set(installations);
    for (const name of [...new Set(names)]) {
      const entry = entries[name];
      const id = updateOrigin(target, name, entry)?.id;
      if (!id || (selected && !selected.has(id)) || !skillName(name)) continue;
      const source = updateSource(entry, target);
      if (!source || !(await updateDirectory(join(root, '.agents/skills', name)))) continue;
      ids.set(name, id);
      const key = JSON.stringify([source, entry.sourceType === 'well-known', entry.skillName && entry.sourceType !== 'well-known' ? name : null]);
      const group = groups.get(key) ?? [];
      group.push(name);
      groups.set(key, group);
    }
    if (selected && selected.size !== ids.size) throw new InstallRejection('update-conflict');
    for (const group of groups.values()) {
      const source = updateSource(entries[group[0]], target);
      let inspected;
      try {
        if (entries[group[0]].sourceType === 'well-known') {
          const originals = group.map(name => entries[name].skillName || name);
          const { stdout } = await execute(process.execPath,
            [providerInspector, source, '--check-index', JSON.stringify(originals), '', require.resolve('skills/package.json')],
            { signal, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
          const index = JSON.parse(stdout);
          for (const name of group) {
            const entry = entries[name], installation = ids.get(name);
            const published = index[entry.skillName || name];
            const currentRevision = entry.wellKnownDigest, latestRevision = published?.digest;
            const installed = join(root, '.agents/skills', name);
            const currentHash = await contentHash(installed).catch(() => null);
            const status = published?.removed ? 'removed' : !currentHash || !currentRevision || !latestRevision ? 'unknown'
              : currentRevision === latestRevision ? 'current' : 'available';
            const review = status === 'available' ? websiteReview(installation, currentHash, latestRevision) : null;
            const local = await installedRevisionMatches(installed, entry).catch(() => null);
            result.set(name, { name, installation, status, currentRevision, latestRevision, review,
              localState: local === true ? 'clean' : local === false ? 'modified' : 'unverified',
              message: published?.error ?? (published?.removed ? 'Skill no longer published.' : undefined) });
          }
          continue;
        }
        const updates = await Promise.all(group.map(async name => {
          const entry = entries[name];
          const recorded = entry.computedHash || entry.skillFolderHash;
          const matches = await installedRevisionMatches(join(root, '.agents/skills', name), entry).catch(() => false);
          const hash = matches && !target.path && entry.sourceType === 'github' ? entry.skillFolderHash : null;
          const installedCommit = matches && /^[a-f0-9]{64}$/.test(recorded) ? entry.commit : null;
          return { name, path: entry.skillPath, hash, installedCommit };
        }));
        inspected = await preview(source, target, signal, { includeInternal: true, alias: aliasOf(entries[group[0]], group[0]),
          fileScopes: new Set(group.filter(name => entries[name]?.computedHashScope === 'skill-file' && entries[name].skillPath === 'SKILL.md')),
          updates, checkRevisions: new Map(group.map(name => [name, entries[name]?.computedHash || entries[name]?.skillFolderHash])) });
        const plan = plans.get(inspected.token);
        for (const name of group) {
          const entry = entries[name];
          const installed = join(root, '.agents/skills', name);
          const currentRevision = entry.wellKnownDigest || entry.computedHash || entry.skillFolderHash || null;
          if (inspected.unchanged?.includes(name)) {
            result.set(name, { name, installation: ids.get(name), review: null, status: 'current', localState: 'clean',
              currentRevision, latestRevision: currentRevision, latestCommit: inspected.commit });
            continue;
          }
          const revisions = plan?.sourceRevisions?.get(name) ?? [];
          const latestRevision = revisions[0] ?? null;
          const localMatch = await recordedSnapshotMatches(target, name, entry, installed, signal).catch(() => null);
          const localState = localMatch === true ? 'clean' : localMatch === false ? 'modified' : 'unverified';
          const installation = ids.get(name);
          const status = !currentRevision || !latestRevision || !plan?.hashes.has(name) ? 'unknown'
            : revisions.includes(currentRevision) ? 'current' : 'available';
          const review = status === 'available' ? checkedRevision(installation, plan, name, await contentHash(installed)) : null;
          result.set(name, { name, installation, review, status, localState, currentRevision, latestRevision, latestCommit: plan?.git?.commit ?? null });
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        for (const name of group) result.set(name, { name, installation: ids.get(name), status: 'unknown', localState: 'unverified', currentRevision: null, latestRevision: null, message: entries[name].sourceType === 'well-known' ? 'Cannot read discovery index.' : 'Cannot read update source.' });
      } finally {
        const directory = plans.get(inspected?.token)?.store?.directory;
        if (directory && !group.some(name => result.get(name)?.status === 'available')) forget(directory);
        if (inspected) plans.delete(inspected.token);
      }
    }
    return [...result.values()];
  }
  async function reviewDiff(target, name, expectedRevision, signal) {
    if (!skillName(name) || !/^[a-f\d]{64}$/i.test(expectedRevision)) throw new InstallRejection('diff-unavailable');
    const root = target.path ?? homedir();
    const entry = (await managedEntries(target.path))[name];
    const source = entry && updateSource(entry, target);
    if (!source) throw new InstallRejection('diff-unavailable');
    const installed = join(root, '.agents/skills', name);
    const current = await comparisonFiles(installed);
    const revision = await contentHash(installed);
    if (revision !== expectedRevision) throw new InstallRejection('diff-changed');
    const recorded = entry.computedHash || entry.skillFolderHash || entry.wellKnownDigest;
    const comparisonSource = installedSource(source, entry, recorded) ?? source;
    const inspected = await preview(comparisonSource, target, signal, { includeInternal: true, captureName: name, alias: aliasOf(entry, name), fileScopes: entry.computedHashScope === 'skill-file' ? new Set([name]) : null });
    const plan = plans.get(inspected.token);
    plans.delete(inspected.token);
    if (entry.computedHashScope === 'skill-file') {
      if (!plan?.sourceRevisions.get(name)?.includes(recorded) || !plan.contents?.has('SKILL.md')) throw new InstallRejection('diff-unavailable');
      plan.contents = new Map([['SKILL.md', plan.contents.get('SKILL.md')]]);
      plan.sourceLockHashes = { hash: recorded };
    }
    const sourceMatches = typeof recorded === 'string' && (
      recorded === plan?.hashes.get(name) || recorded === plan?.upstreamHashes?.get(name) || recorded === plan?.sourceTree || recorded === plan?.sourceLockHashes?.hash || recorded === plan?.sourceLockHashes?.legacyHash || recorded === plan?.digests?.get(name)
      || /^[a-f\d]{40}$/i.test(recorded) && plan?.git?.commit === recorded
    );
    if (!sourceMatches || !plan?.contents) throw new InstallRejection('diff-unavailable');
    if (JSON.stringify((await managedEntries(target.path))[name]) !== JSON.stringify(entry)
      || await contentHash(installed) !== revision) throw new InstallRejection('diff-changed');
    return compareContents(plan.contents, current, revision, recorded);
  }
  async function diffStatus(target, name, signal) {
    const entry = (await managedEntries(target.path))[name];
    if (!entry || !updateSource(entry, target)) return { modified: false, revision: null };
    const installed = join(target.path ?? homedir(), '.agents/skills', name);
    const matches = await recordedSnapshotMatches(target, name, entry, installed, signal).catch(() => null);
    return { modified: matches === false, revision: matches === false ? await contentHash(installed).catch(() => null) : null };
  }
  function installedSource(source, entry, recorded) {
    if (/^[a-f\d]{40}$/i.test(entry?.commit ?? '') && ['github', 'gitlab', 'git'].includes(entry.sourceType))
      return source.split('#')[0] + '#' + entry.commit;
    if (!/^[a-f\d]{40}$/i.test(recorded ?? '') || !['github', 'gitlab', 'git'].includes(entry?.sourceType)) return null;
    const folder = entry.skillPath?.replace(/\/?SKILL\.md$/, '').replace(/\/$/, '') ?? '';
    return folder ? null : `${source.split('#')[0]}#${recorded}`;
  }
  async function recordedSnapshotMatches(target, name, entry, installed, signal) {
    const direct = await installedRevisionMatches(installed, entry);
    if (direct === true || entry?.computedHashScope === 'skill-file') return direct;
    const recorded = entry?.computedHash || entry?.skillFolderHash;
    const source = entry && updateSource(entry, target);
    const pinned = source && installedSource(source, entry, recorded);
    const website = entry?.sourceType === 'well-known' && typeof entry.wellKnownDigest === 'string';
    if (!pinned && !website) return direct;
    try {
      const inspected = await preview(pinned ?? source, target, signal ?? AbortSignal.timeout(gitTimeout), { includeInternal: true, alias: aliasOf(entry, name), only: website ? name : null });
      const plan = plans.get(inspected.token);
      plans.delete(inspected.token);
      if (pinned && plan?.git?.commit !== (entry.commit ?? recorded)) return null;
      if (website && plan?.digests?.get(name) !== entry.wellKnownDigest) return null;
      const original = plan?.fileDetails.get(name);
      return original ? !changedPaths(original, await fileHashes(installed), Object.is).length : null;
    } catch { return null; }
  }
  async function update(token, target) {
    const plan = plans.get(token);
    if (plan?.kind !== 'update' || plan.expires <= Date.now() || JSON.stringify(plan.target) !== JSON.stringify(target)) throw new InstallRejection('preview-expired');
    const root = target.path ?? homedir();
    return mutate(root, async () => {
      plans.delete(token);
      await checkTarget(root);
      const entries = await managedEntries(target.path);
      if (JSON.stringify(entries[plan.name]) !== JSON.stringify(plan.entry)
        || !(await updateDirectory(join(root, '.agents/skills', plan.name)))
        || await contentHash(join(root, '.agents/skills', plan.name)) !== plan.currentHash) throw new InstallRejection('update-conflict');
      if (plan.latestHash === plan.currentHash) return { updated: [], failed: false };
      const local = plan.files.get(plan.name);
      if (local && await reviewRevision(local.path, { name: plan.name }) !== local.revision) throw new InstallRejection('preview-expired');
      if (plan.website) {
        const checked = await preview(plan.source, target, AbortSignal.timeout(gitTimeout), { alias: plan.alias, includeInternal: true, only: plan.name });
        const current = plans.get(checked.token);
        plans.delete(checked.token);
        if (current?.hashes.get(plan.name) !== plan.latestHash) throw new InstallRejection('preview-expired');
      }
      const directory = await mkdtemp(join(tmpdir(), 'dsh-skills-update-'));
      const args = installArgs(plan, [plan.name]);
      const env = { ...gitEnvironment(directory), XDG_STATE_HOME: process.env.XDG_STATE_HOME };
      if (process.platform !== 'win32' && plan.store && checkedSources.has(plan.store.directory)) {
        args.unshift('--import', new URL('./dist/update-git.mjs', import.meta.url).href);
        env.SKILLS_SPACE_UPDATE_GIT = JSON.stringify([{ ...plan.store, recheck: true }]);
      }
      let processFailed = false;
      try {
        const { stdout } = await execute(process.execPath, args, { cwd: root, env, timeout: plan.git ? gitTimeout : 120000, maxBuffer: 2 * 1024 * 1024 });
        processFailed = !reportedInstall(args, stdout, [plan.name]);
      }
      catch { processFailed = true; }
      finally { await rm(directory, { recursive: true, force: true }); }
      const current = await managedEntries(target.path);
      const actual = await contentHash(join(root, '.agents/skills', plan.name)).catch(() => null);
      const updated = actual === plan.latestHash && installedEntry(plan, current, plan.name) ? [plan.name] : [];
      return { updated, failed: processFailed || updated.length !== 1 };
    });
  }
  async function sharedAgents(target) {
    return (await upstreamAgents()).filter(agent => target.path ? agent.projectPath === '.agents/skills' : agent.globalReadsCanonical);
  }
  async function reviewRemoval(target, skills, source) {
    const root = target.path ?? homedir();
    await checkTarget(root);
    const entries = await managedEntries(target.path);
    const group = source ? Object.keys(entries).filter(name => entries[name]?.source === source).sort() : null;
    const shared = await sharedAgents(target);
    const alternatives = target.path ? [] : [...new Set(shared.flatMap(({ globalBase, globalPath }) => {
      if (!globalBase || globalPath === '.agents/skills') return [];
      // The CLI subprocess receives a bounded environment, so configHome is ~/.config.
      if (globalBase === 'home') return [join(root, globalPath)];
      if (globalBase === 'configHome') return [join(root, '.config', globalPath)];
      throw new Error('Review the pinned upstream shared Agent paths');
    }))];
    return Promise.all(skills.map(async skill => {
      if (group && !group.includes(skill.name)) throw new InstallRejection('removal-conflict');
      const revision = await managedRevision(target, skill.name, entries, alternatives);
      return { id: skill.id, name: skill.name, path: skill.path,
        revision: group ? createHash('sha256').update(JSON.stringify([revision, group])).digest('hex') : revision };
    }));
  }
  async function remove(target, skills, source) {
    const root = target.path ?? homedir();
    return mutate(root, async () => {
      const current = await reviewRemoval(target, skills, source);
      if (current.some((skill, index) => skill.revision !== skills[index].revision)) throw new InstallRejection('removal-conflict');
      const names = current.map(skill => skill.name);
      const agents = (await sharedAgents(target)).map(agent => agent.id);
      let processFailed = false;
      const reported = new Set(), keptByAgents = [];
      try {
        const {stdout} = await run(['remove', ...names, '--agent', ...agents, '--yes', '--json', ...(target.path ? [] : ['--global'])], root)
          .catch(error => { processFailed = true; return error; });
        for (const row of JSON.parse(stdout)) {
          if (row.status !== 'removed') continue;
          reported.add(row.name);
          if (row.keptByAgents?.length) keptByAgents.push({name:row.name,agents:row.keptByAgents});
        }
      }
      catch { processFailed = true; }
      const entries = await managedEntries(target.path);
      const removed = [];
      for (const name of names) {
        if (reported.has(name) && !Object.hasOwn(entries, name) && !await fileInfo(join(root, '.agents/skills', name))) removed.push(name);
      }
      return { removed, failed: processFailed || removed.length !== names.length, ...(keptByAgents.length ? {keptByAgents} : {}) };
    });
  }
  async function create(target, directory, name, verify, authorize = async () => {}) {
    if (!skillName(name)) throw new InstallRejection('creation-name');
    return mutate(target.path ?? homedir(), async () => {
      await authorize();
      const base = dirname(dirname(directory));
      const occupied = join(directory, name);
      if (await realpath(base) !== resolve(base)) throw new InstallRejection('creation-directory');
      for (const path of [dirname(directory), directory]) {
        const info = await fileInfo(path);
        if (info && !info.isDirectory()) throw new InstallRejection('creation-directory');
      }
      if (await fileInfo(occupied)) throw new InstallRejection('occupied');
      await mkdir(directory, { recursive: true });
      if (await realpath(directory) !== resolve(directory)) throw new InstallRejection('creation-directory');
      await authorize();
      let processFailed = false;
      try { await run(['init', name], directory, 15000); }
      catch { processFailed = true; }
      const file = join(occupied, 'SKILL.md');
      const info = await fileInfo(file);
      if (!info?.isFile() || !await verify(file) || processFailed) {
        throw new InstallRejection(info ? 'creation-unverified' : 'creation-failed');
      }
      return { name };
    });
  }
  async function reviewTrash(skills) {
    if (!await hasNativeTrash()) throw new InstallRejection('removal-unavailable');
    return Promise.all(skills.map(async skill => {
      if (await realpath(skill.nativePath) !== resolve(skill.nativePath)) throw new InstallRejection('removal-unavailable');
      return { id: skill.id, name: skill.name, path: skill.path, revision: await reviewRevision(skill.nativePath, skill.id, true) };
    }));
  }
  async function trash(target, skills) {
    return mutate(target.path ?? homedir(), async () => {
      const current = await reviewTrash(skills);
      if (current.some((skill, index) => skill.revision !== skills[index].revision)) throw new InstallRejection('removal-conflict');
      const removed = [];
      const removedIds = [];
      for (const skill of skills) {
        try {
          const [latest] = await reviewTrash([skill]);
          if (latest.revision !== skill.revision) continue;
          await execute(trashCommand, [skill.nativePath], { timeout: 15000 });
          if (!await fileInfo(skill.nativePath)) {
            removed.push(skill.name);
            removedIds.push(skill.id);
          }
        } catch { /* An unsuccessful item is reported by the observed batch result. */ }
      }
      return { removed, removedIds, failed: removed.length !== skills.length };
    });
  }
  const editConfiguration = (target, request) => editInstallConfig(require.resolve('skills/package.json'), target.path ?? null, request);
  return { configuration, editConfiguration, preview:configuredPreview, install, checkUpdates, reviewUpdate, update, reviewDiff, diffStatus, reviewRemoval, remove, create, reviewTrash, trash, protectedAgentRoots };
}
