import { fileURLToPath } from 'node:url';
import { installConfig, readUpstream } from './upstream-readonly.mjs';
import { editInstallConfig } from './edit-install-config.mjs';

const project = process.argv[2] === 'project' ? process.cwd() : null;
const request = JSON.parse(process.argv[3]);
const result = Array.isArray(request) ? await installConfig(await readUpstream(), project, request)
  : await editInstallConfig(fileURLToPath(new URL('./skills/package.json', import.meta.url)), project, request);
console.log(JSON.stringify(result));
