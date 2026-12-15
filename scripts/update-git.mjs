// Preloaded only in the dedicated upstream update process on POSIX. Keep the
// published CLI, its URL/ref, discovery, installation and lock writer intact.
// Git can read objects from the reviewed partial clone via a private alternate.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
if (process.argv[1] === script) {
  const args = process.argv.slice(2);
  const index = args.indexOf('clone');
  const [depth, one, ...rest] = args.slice(index + 1);
  const ref = rest[0] === '--branch' ? rest.splice(0, 2)[1] : null;
  const [separator, url, dest] = rest;
  const stores = JSON.parse(process.env.SKILLS_SPACE_UPDATE_GIT);
  const store = stores.find(s => s.url === url && (s.ref ?? null) === ref);
  if (index === -1 || depth !== '--depth' || one !== '1' || separator !== '--' || rest.length !== 3 ||
      !store || !/^skills-[a-zA-Z0-9]{6}$/.test(basename(dest)) ||
      dirname(realpathSync(dest)) !== realpathSync(tmpdir()) || readdirSync(dest).length) {
    const result = spawnSync('git', args, { stdio: 'inherit' });
    process.exit(result.status ?? 1);
  }
  const { root, commit, folders } = store;
  const config = [...args.slice(0, index), '-c', 'core.hooksPath=/dev/null'];
  const git = (cwd, ...argv) => execFileSync('git', [...config, ...argv], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024,
  });
  if (!/^[a-f0-9]{40}$/.test(commit) || git(root, 'rev-parse', 'HEAD').trim() !== commit ||
      /[\r\n]/.test(root)) throw Error('Update checkout changed.');
  // The desktop rechecks before preparing the update. DSH can reuse an older
  // review directly and must first check that its tracked branch/tag still agrees.
  if (store.recheck && !/^[a-f0-9]{40}$/i.test(ref ?? '')) {
    const names = ref ? ['refs/heads/' + ref, 'refs/tags/' + ref + '^{}', 'refs/tags/' + ref] : ['HEAD'];
    const refs = new Map(git(root, 'ls-remote', '--', url, ...names).trim().split('\n')
      .map(line => line.split('\t').reverse()));
    if (names.map(name => refs.get(name)).find(Boolean) !== commit) throw Error('Update source moved.');
  }
  // Only transport files materialized by the reviewed sparse checkout, including
  // discovery manifests. Never copy an editable working tree or a lock file from HOME.
  const files = git(root, 'ls-files', '-t', '-z').split('\0').filter(s => s.startsWith('H ')).map(s => s.slice(2));
  if (!folders.every(folder => files.includes(folder + '/SKILL.md'))) throw Error('Incomplete update checkout.');
  git(dest, 'init', '-q');
  git(dest, 'remote', 'add', '--', 'origin', url);
  writeFileSync(join(dest, '.git/objects/info/alternates'), join(root, '.git/objects') + '\n', { flag: 'wx' });
  git(dest, 'update-ref', 'HEAD', commit);
  execFileSync('git', [...config, '--literal-pathspecs', 'checkout', '-q', commit, '--pathspec-from-file=-', '--pathspec-file-nul'], {
    cwd: dest, input: files.join('\0') + '\0', stdio: ['pipe', 'ignore', 'inherit'],
  });
} else if (process.platform !== 'win32' && process.env.SKILLS_SPACE_UPDATE_GIT) {
  const dir = mkdtempSync(join(tmpdir(), 'skills-space-transport-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'git'), `#!/bin/sh
export PATH="$SKILLS_SPACE_GIT_PATH"
for arg do
  if [ "$arg" = clone ]; then
    exec "$SKILLS_SPACE_GIT_NODE" "$SKILLS_SPACE_GIT_SCRIPT" "$@"
  fi
done
exec git "$@"
`, { mode: 0o700 });
  process.env.SKILLS_SPACE_GIT_PATH = process.env.PATH;
  process.env.SKILLS_SPACE_GIT_NODE = process.execPath;
  process.env.SKILLS_SPACE_GIT_SCRIPT = script;
  process.env.PATH = dir + ':' + process.env.PATH;
}
