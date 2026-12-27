// Keep the original release untouched. Helpers evaluate only the upstream
// functions they need, with their existing filesystem and network boundaries.
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

export const upstreamChunk = 'dist/_chunks/discovery.mjs';

export async function readUpstream(packagePath = fileURLToPath(new URL('./skills/package.json', import.meta.url))) {
  const root = join(dirname(packagePath), 'dist/_chunks');
  const load = name => import(pathToFileURL(join(root, name + '.mjs')).href);
  const [discovery, frontmatter, diagnostics, parser, shared] = await Promise.all([
    load('discovery'), load('frontmatter'), load('diagnostics'), load('parser'),
    readFile(join(root, 'discovery.mjs'), 'utf8'),
  ]);
  // Keep bounded filesystem/network adapters for non-public routines.
  const block = (start, end, entry = shared) => {
    const first = entry.indexOf(start);
    const last = entry.indexOf(end, first);
    if (first < 0 || last < first) throw new Error(`Review pinned upstream boundary: ${start}`);
    return entry.slice(first, last);
  };
  return {
    block, load, ...diagnostics, parser, frontmatter, shared:discovery,
    chunk:name => readFile(join(root,name+'.mjs'),'utf8'),
    discovery: () => block('function parseSkillsShPaths(', 'function getExtension(')
      + block('function createContainmentChecker(', 'export { AGENTS_DIR'),
    bindings: {
      ...diagnostics, ...discovery, ...frontmatter,
      process:{env:{}},
    },
  };
}

export async function readProjectLock(directory, read, diagnostics) {
  const path = join(directory, 'skills-lock.json');
  let raw;
  try { raw = await read(path, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return { version: 2, skills: {} };
    throw error;
  }
  let lock;
  try { lock = JSON.parse(raw); } catch { /* Same diagnostic as upstream. */ }
  if (![1, 2].includes(lock?.version) || !lock.skills || typeof lock.skills !== 'object' || Array.isArray(lock.skills)) {
    throw diagnostics.SKILLS_INVALID_LOCAL_LOCK({ path, reason: 'expected a version 1 or 2 skills object' });
  }
  for (const entry of Object.values(lock.skills)) {
    if (entry?.sourceType === 'local' && typeof entry.source === 'string') entry.source = resolve(directory, entry.source);
  }
  return lock;
}

export function skillFolderHashes(upstream, readDirectory) {
  const hashers = {
    ...upstream.shared, ...upstream.frontmatter,
    computeLegacySkillFolderHash:runInNewContext(
      upstream.block('async function computeLegacySkillFolderHash(', 'async function getLockedSkillState(')
      + '\ncomputeLegacySkillFolderHash', {createHash,join,relative,readdir:readDirectory ?? readdir,readFile,sep}, {timeout:1000}),
  };
  if (readDirectory) {
    const collect = runInNewContext(upstream.block('async function collectFiles(dir,', 'async function linkRoot(') + '\ncollectFiles',
      {...upstream.shared, readdir:readDirectory, realpath, stat, join, readFile}, {timeout:1000});
    hashers.computeSkillFolderHash = async dir => {
      const files = [], root = await realpath(dir);
      await collect(dir,root,'',root,new Set(),files);
      return hashers.hashSkillFiles(files);
    };
  }
  return async (directory, installName) => {
    if (installName) {
      const files = await hashers.collectSkillFolderFiles(directory);
      const document = files.find(file => file.path === 'SKILL.md');
      if (!document) throw Error('Missing source SKILL.md');
      const content = hashers.setFrontmatterName(document.content.toString(), installName);
      document.content = Buffer.from(content);
      return { content, hash: hashers.hashSkillFiles(files) };
    }
    const hash = await hashers.computeSkillFolderHash(directory);
    const legacyHash = await hashers.computeLegacySkillFolderHash(directory).catch(() => null);
    return { hash, legacyHash };
  };
}

// Read only conventional global/project files. Never pass the whole configuration
// into a managed write: scope, locks and repository files belong to that flow.
export async function installConfig(upstream, project, names = []) {
  const { loadConfigLayers, getEffectiveConfigValue } = await upstream.load('loader');
  const { isAgentAllowed } = await upstream.load('pipeline');
  let layers;
  try {
    layers = await loadConfigLayers({ cwd: project || undefined, local: !!project, env: false, onWarning() {} });
  } catch (error) {
    return { version: null, sources: {}, rows: [], issues: [error.message], allowed: [], excluded: [] };
  }
  const { config, origins, sources, warnings } = layers;
  const rows = Object.entries(origins).filter(([key, origin]) => origin !== 'default' && key !== 'audit')
    .map(([key, origin]) => ({ key, origin, value: getEffectiveConfigValue(config, key) }));
  const allowed = upstream.shared.getAgentIds().filter(id => isAgentAllowed(id, config.agents ?? {}));
  // Skills Space exposes the CLI universal target as a separate DSH card.
  if (allowed.includes("universal")) allowed.push("deepseek-harness");
  const excluded = [...upstream.shared.matchSkillExclusions(names, config.exclude, name => [name])];
  const issues = warnings.map(warning => warning.message);
  const version = issues.length || !Object.keys(sources).length ? null :
    createHash('sha256').update(JSON.stringify([project, sources, rows])).digest('hex');
  return { version, sources, rows, issues, allowed, excluded, fullDepth: config.fullDepth !== false,
    mode: config.mode, defaults: config.agents?.default ?? [] };
}
