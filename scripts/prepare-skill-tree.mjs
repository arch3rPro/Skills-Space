// A private, disposable checkout. Discovery and installation remain upstream.
import { execFileSync } from 'node:child_process';

const [cwd, revision] = process.argv.slice(2);
if (!cwd || !['HEAD', 'FETCH_HEAD'].includes(revision)) throw Error('Invalid preview checkout.');
function git(args, input) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, input, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' },
  });
}

try {
  const tree = git(['ls-tree', '-rz', '--name-only', revision]);
  const paths = new TextDecoder('utf-8', { fatal: true }).decode(tree).split('\0');
  const patterns = new Set(['/skills-lock.json', 'skills.sh.json', '**/.claude-plugin/marketplace.json', '**/.claude-plugin/plugin.json']);
  function include(folder) {
    if (/[\r\n]/.test(folder)) throw Error('Invalid skill directory name.');
    patterns.add(folder ? '/' + folder.replace(/[\\*?\[\]]/g, '\\$&') + '/' : '/*');
  }
  for (const path of paths) {
    if (/(^|\/)SKILL\.md$/i.test(path)) include(path.split('/').slice(0, -1).join('/'));
  }
  git(['sparse-checkout', 'set', '--no-cone', '--stdin'], [...patterns].join('\n') + '\n');
  git(['checkout', '--quiet', '--detach', '--force', revision]);
} catch (error) {
  console.error(error.code === 'ENOBUFS' ? 'Source exceeds preview index limits.' : 'Cannot prepare Git skill directories.');
  process.exitCode = 1;
}
