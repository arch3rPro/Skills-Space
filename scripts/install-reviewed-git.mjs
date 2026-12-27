// Use the pinned package's public API when a reviewed commit and tracking ref
// must be kept separate. The same opaque checkout is verified and installed.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [request, manifest] = process.argv.slice(2);
const { fullDepth = true, source, commit, skills, rename, scope, restore, skillPath, ref, agents = ['universal'], mode = 'copy' } = JSON.parse(request);
const root = manifest ? dirname(manifest) : fileURLToPath(new URL('./skills/', import.meta.url));
const { resolveSource, installSkills } = await import(pathToFileURL(join(root, 'dist/index.mjs')).href);
if (!/^[0-9a-f]{40}$/.test(commit) || !skills?.length || skills.includes('*') || !agents.length || agents.includes('*')) throw Error('Invalid reviewed Git selection');
const options = { fullDepth, includeInternal: true, telemetry: false };
const checkout = await resolveSource(source, { ...options, ref: restore ? commit : ref });
try {
  if (checkout.source.commit !== commit || !skills.every(name => checkout.skills.some(skill =>
    skill.name === name && (!skillPath || (skill.path === '.' ? 'SKILL.md' : skill.path + '/SKILL.md') === skillPath)))) {
    throw Error('Reviewed Git source changed. Preview again.');
  }
  const result = await installSkills(checkout, {
    ...options, scope, agents, mode, skills, rename, lockfile: !restore,
  });
  if (result.failed.length || result.skipped.length || result.installed.length !== skills.length * agents.length)
    throw Error('Could not install all reviewed Git skills.');
} finally {
  await checkout.dispose();
}
