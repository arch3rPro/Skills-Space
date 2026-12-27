import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readUpstreamAgents } from './read-upstream-agents.mjs';
import { upstreamChunk } from './upstream-readonly.mjs';

const require = createRequire(import.meta.url);
const packageRoot = dirname(require.resolve('skills/package.json'));
const manifest = JSON.parse(readFileSync(new URL('../packages/dsh-skills-space/package.json', import.meta.url), 'utf8'));
if (JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version !== manifest.dependencies.skills)
  throw Error('Desktop and companion must stage the same upstream skills package.');
const agents = readUpstreamAgents(readFileSync(join(packageRoot, upstreamChunk), 'utf8'));
const destination = new URL('../packages/dsh-skills-space/dist/', import.meta.url);
copyFileSync(new URL('./update-git.mjs', import.meta.url), new URL('update-git.mjs', destination));
copyFileSync(new URL('./prepare-skill-tree.mjs', import.meta.url), new URL('prepare-skill-tree.mjs', destination));
copyFileSync(new URL('./install-reviewed-git.mjs', import.meta.url), new URL('install-reviewed-git.mjs', destination));
copyFileSync(new URL('./inspect-upstream-discovery.mjs', import.meta.url), new URL('discover.mjs', destination));
copyFileSync(new URL('./inspect-upstream-source.mjs', import.meta.url), new URL('source.mjs', destination));
copyFileSync(new URL('./inspect-upstream-provider.mjs', import.meta.url), new URL('provider.mjs', destination));
copyFileSync(new URL('./prepare-upstream-download.mjs', import.meta.url), new URL('download.mjs', destination));
copyFileSync(new URL('./edit-install-config.mjs', import.meta.url), new URL('edit-install-config.mjs', destination));
copyFileSync(new URL('./upstream-readonly.mjs', import.meta.url), new URL('upstream-readonly.mjs', destination));
copyFileSync(new URL('./dsh-skill-policy/state.mjs', import.meta.url), new URL('policy-state.mjs', destination));
writeFileSync(new URL('agents.json', destination), JSON.stringify(agents.map(({ id, projectPath, globalBase, globalPath, legacyProject, legacyGlobal, globalReadsCanonical }) => ({
  id, projectPath, globalBase, globalPath, legacyProject, legacyGlobal, globalReadsCanonical,
}))));

copyFileSync(new URL("./dsh-directory-config.mjs", import.meta.url), new URL("directory-config.mjs", destination));
copyFileSync(new URL("./dsh-skill-version.mjs", import.meta.url), new URL("dsh-skill-version.mjs", destination));
