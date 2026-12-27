// Read-only adapter: execute the pinned package's original parser, never its CLI entry.
import { readUpstream } from "./upstream-readonly.mjs";
import { fileURLToPath } from "node:url";
const upstream = await readUpstream(process.argv[3] || fileURLToPath(new URL("./skills/package.json", import.meta.url)));
const input = process.argv[2];
if (!input || input.length > 8192) throw new Error("Invalid source input.");
const parsed = upstream.parser.parseAddSource(input);
parsed.ownerRepo = upstream.parser.getOwnerRepo(parsed);
console.log(JSON.stringify(parsed));
