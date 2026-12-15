// Private read-only protocol. Lifecycle commands still run in their original processes.
import { createInterface } from 'node:readline';

const limit = 2 * 1024 * 1024;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const idleTimeout = 60_000;
let idle = setTimeout(() => input.close(), idleTimeout);

async function inspect(method, args) {
  switch (method) {
    case 'skill-version': {
      const { skillVersionFromContent } = await import('./dsh-skill-version.mjs');
      return skillVersionFromContent(args[0], await import('./skills/node_modules/yaml/dist/index.js'));
    }
    case 'documents':
      return (await import('./inspect-skill-documents.mjs')).inspectDocuments(...args);
    case 'hermes':
      return (await import('./inspect-hermes-config.mjs')).inspectHermes(...args);
    case 'pi':
      return (await import('./inspect-pi-skills.mjs')).inspectPiSkillsInProcess(...args);
    case 'dsh':
      return (await import('./inspect-dsh-skills.mjs')).inspectDsh(...args);
    case 'workshop':
      if (['builtins', 'builtin-detail', 'list', 'read', 'detail', 'document'].includes(args[0]?.action)) {
        return (await import('./workshop.mjs')).command(...args);
      }
      break;
  }
  throw new Error('Unsupported read-only inspection.');
}

for await (const line of input) {
  clearTimeout(idle);
  let output;
  try {
    if (Buffer.byteLength(line) > limit) throw new Error('Inspection input exceeds limits.');
    const { method, args } = JSON.parse(line);
    output = JSON.stringify({ result: await inspect(method, args) });
    if (Buffer.byteLength(output) >= limit) throw new Error('Inspection output exceeds limits.');
  } catch (error) {
    output = JSON.stringify({ error: String(error.message).slice(0, 8192) });
  }
  await new Promise((resolve, reject) => process.stdout.write(output + '\n', error => error ? reject(error) : resolve()));
  idle = setTimeout(() => input.close(), idleTimeout);
}
clearTimeout(idle);
process.stdin.pause();
