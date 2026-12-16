// Keep the original release untouched. Helpers evaluate only the upstream
// functions they need, with their existing filesystem and network boundaries.
import { readFile, readdir, realpath, stat, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

export const upstreamChunk = 'dist/_chunks/list-state.mjs';

export async function readUpstream(packagePath = fileURLToPath(new URL('./skills/package.json', import.meta.url))) {
  const root = dirname(packagePath);
  const [shared, cli, api] = await Promise.all([
    readFile(join(root, upstreamChunk), 'utf8'),
    readFile(join(root, 'dist/cli.mjs'), 'utf8'),
    import(pathToFileURL(join(root, 'dist/index.mjs')).href),
  ]);
  const block = (start, end, entry = shared) => {
    const first = entry.indexOf(start);
    const last = entry.indexOf(end, first);
    if (first < 0 || last < first) throw new Error(`Review pinned upstream boundary: ${start}`);
    return entry.slice(first, last);
  };
  return {
    block, cli, packagePath, diagnostics: api.diagnostics, isDiagnostic: api.isDiagnostic,
    source: () => block('const DEFAULT_GITHUB_HOST =', 'const cloneRoots =')
      + block('function isCommitSha(ref)', 'function isMissingRefError(')
      + block('function getOwnerRepo(', 'const silentOutput ='),
    metadata: () => block('function parseFrontmatter(raw)', 'function isContainedIn('),
    hashes: () => block('const cloneRoots =', 'const DEFAULT_CLONE_TIMEOUT_MS =')
      + block('const EXCLUDE_FILES =', 'const AGENTS_DIR$1 ='),
    discovery: () => block('const LEGACY_AGENT_PROJECT_SKILL_DIRS =', 'async function detectInstalledAgents(')
      + block('function isContainedIn(', 'const BINARY_EXTENSIONS =')
      + block('const LOCAL_LOCK_FILE =', 'function getInstalledSkillDir(')
      + block('const SKIP_DIRS =', 'function isPathSafe$1('),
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

export function skillFolderHashes(upstream, readDirectory = readdir) {
  const hashers = runInNewContext(
      upstream.metadata() + upstream.hashes()
      + upstream.block('async function computeLegacySkillFolderHash(', 'async function getLockedSkillState(')
      + '\n({computeSkillFolderHash,computeLegacySkillFolderHash,setFrontmatterName,collectSkillFolderFiles,hashSkillFiles});',
      { Buffer, createHash, stringify: createRequire(upstream.packagePath)('yaml').stringify, dirname, join, relative, sep, stat, lstat, realpath, readdir: readDirectory, readFile },
      { timeout: 1000 },
  );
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
