// A private, disposable checkout. Discovery and installation remain upstream.
import { execFileSync } from 'node:child_process';

const [cwd, revision, request] = process.argv.slice(2);
if (!cwd || !['HEAD', 'FETCH_HEAD'].includes(revision)) throw Error('Invalid preview checkout.');
function git(args, input) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, input, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' },
  });
}

try {
  const updates = request && JSON.parse(request);
  const tree = git(['ls-tree', '-rz', ...(updates ? ['-t'] : []), revision]);
  const entries = new Map();
  for (const line of new TextDecoder('utf-8', { fatal: true }).decode(tree).split('\0')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    entries.set(line.slice(tab + 1), line.slice(0, tab).split(' '));
  }
  const patterns = new Set(['/skills-lock.json', 'skills.sh.json', '**/.claude-plugin/marketplace.json', '**/.claude-plugin/plugin.json']);
  function include(folder) {
    if (/[\r\n]/.test(folder)) throw Error('Invalid skill directory name.');
    patterns.add(folder ? '/' + folder.replace(/[\\*?\[\]]/g, '\\$&') + '/' : '/*');
  }
  const commit = git(['rev-parse', revision + '^{commit}']).toString().trim();
  const unchanged = [];
  const selected = [];
  // Match literal, recorded paths against the index. Never interpret lock values as patterns.
  const targeted = updates?.length && updates.every(({ path }) =>
    typeof path === 'string' && path.endsWith('/SKILL.md') && /^100/.test(entries.get(path)?.[0]));
  if (targeted) {
    for (const { name, path, hash, installedCommit } of updates) {
      const folder = path.slice(0, -'/SKILL.md'.length);
      const object = entries.get(folder);
      // A verified upstream SHA-256 lock is comparable only at the same commit.
      // A Git tree id is also comparable after unrelated commits.
      if (installedCommit === commit || (hash && object?.[1] === 'tree' && object[2] === hash)) unchanged.push(name);
      else {
        selected.push(folder);
        include(folder);
      }
    }
  } else {
    for (const path of entries.keys()) {
      if (/(^|\/)SKILL\.md$/i.test(path)) include(path.split('/').slice(0, -1).join('/'));
    }
  }
  if (!targeted || selected.length) {
    git(['sparse-checkout', 'set', '--no-cone', '--stdin'], [...patterns].join('\n') + '\n');
    git(['checkout', '--quiet', '--detach', '--force', revision]);
  }
  if (updates) {
    const reusable = targeted && selected.length && !entries.has('.gitmodules') &&
      ![...entries.values()].some(([mode]) => mode === '160000');
    process.stdout.write(JSON.stringify({ commit, unchanged, folders: reusable ? selected : [] }));
  }
} catch (error) {
  console.error(error.code === 'ENOBUFS' ? 'Source exceeds preview index limits.' : 'Cannot prepare Git skill directories.');
  process.exitCode = 1;
}
