import { readUpstream } from './upstream-readonly.mjs';

const { names, patterns } = JSON.parse(process.argv[2]);
const { shared } = await readUpstream();
console.log(JSON.stringify([...shared.matchSkillExclusions(names, patterns, name => [name])]));
