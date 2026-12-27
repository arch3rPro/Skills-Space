// Internal read-only adapter. Installation and lockfile writes remain upstream-owned.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { readFile, stat, realpath } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readUpstream, skillFolderHashes } from "./upstream-readonly.mjs";
import { parse } from "./skills/node_modules/yaml/dist/index.js";


const MAX_SKILL_CONTENT_BYTES = 16 * 1024 * 1024;

async function hashFile(path) {
  if (!path || (await stat(path)).size > MAX_SKILL_CONTENT_BYTES) throw new Error("File exceeds verification limits.");
  const bytes = await readFile(path);
  if (bytes.length > MAX_SKILL_CONTENT_BYTES) throw new Error("File exceeds verification limits.");
  return createHash("sha256").update(bytes).digest("hex");
}

let parsers;
function loadParsers() {
  return parsers ??= (async () => {
    const upstream = await readUpstream();
    const hashes = skillFolderHashes(upstream);
    const {parseFrontmatter, sanitizeMetadata, isInternalSkill} = upstream.bindings;
    return { hashes, parseFrontmatter, sanitizeMetadata, isInternalSkill };
  })();
}

const documents = new Map();

// Hash helpers follow links inside a skill. Leave linked trees on the live path
// instead of assuming a directory timestamp describes a link target.
function documentStamp(path) {
  const root = realpathSync(path);
  const stamps = [root];
  function collect(path, depth) {
    if (depth > 24 || stamps.length >= 2000) return false;
    const metadata = lstatSync(path, { bigint: true });
    if (metadata.isSymbolicLink()) return false;
    stamps.push([path, metadata.dev, metadata.ino, metadata.mode, metadata.size, metadata.ctimeNs, metadata.mtimeNs].join(":"));
    if (!metadata.isDirectory()) return true;
    const entries = readdirSync(path).sort();
    return entries.every(name => collect(join(path, name), depth + 1));
  }
  try { return collect(root, 0) ? stamps.join("\n") : null; }
  catch { return null; }
}

export async function inspectDocuments(paths, metadataOnly = false, memoize = false) {
  if (!Array.isArray(paths) || paths.length > 2000 || paths.some((path) => typeof path !== "string")) throw new Error("Document inspection exceeds limits.");
  const { hashes, parseFrontmatter, sanitizeMetadata, isInternalSkill } = await loadParsers();
  async function inspect(path) {
    try {
      if ((await stat(join(path, "SKILL.md"))).size > 256 * 1024) throw new Error("Skill document exceeds preview limits.");
      const content = await readFile(join(path, "SKILL.md"), "utf8");
      if (Buffer.byteLength(content) > 256 * 1024) throw new Error("Skill document exceeds preview limits.");
      const {data} = parseFrontmatter(content);
      if (typeof data?.name !== "string" || typeof data?.description !== "string") throw new Error("Skill name and description must be strings.");
      const clean = sanitizeMetadata;
      const name = clean(data.name), description = clean(data.description);
      if (!name || !description || name.startsWith("-") || name === "*" || /[\x00-\x1f\x7f]/.test(name)) throw new Error("Invalid skill metadata.");
      let skillInterface = null;
      let allowImplicitInvocation = null;
      if (metadataOnly || process.argv.includes("--with-interface")) {
        try {
          const file = join(path, "agents/openai.yaml");
          const resolved = await realpath(file), root = await realpath(path);
          const within = relative(root, resolved);
          if (within && within !== ".." && !within.startsWith("../") && !within.startsWith("..\\") && !isAbsolute(within) && (await stat(resolved)).size <= 256 * 1024) {
            const metadata = await readFile(resolved, "utf8");
            if (Buffer.byteLength(metadata) <= 256 * 1024) {
              const value = parse(metadata);
              skillInterface = value?.interface ?? null;
              if (value == null || typeof value === "object" && !Array.isArray(value)) {
                const policy = value?.policy;
                if (policy == null || typeof policy === "object" && !Array.isArray(policy)) {
                  const declared = policy?.allow_implicit_invocation;
                  allowImplicitInvocation = typeof declared === "boolean" ? declared : null;
                }
              }
            }
          }
        } catch {
          // Missing, invalid or unreadable declarations do not produce a display state.
        }
      }
      const contentHashes = metadataOnly ? {} : await hashes(path).catch(() => ({}));
      const versionValue = data.metadata?.version ?? data.version;
      const version = typeof versionValue === 'string' || typeof versionValue === 'number' ? clean(String(versionValue)) || null : null;
      const license = typeof data.license === 'string' ? clean(data.license) || null : null;
      const compatibility = typeof data.compatibility === 'string' ? clean(data.compatibility) || null : null;
      return { path, name, description, version, license, compatibility, interface: skillInterface, allowImplicitInvocation, internal: isInternalSkill(data.metadata), ...contentHashes, error: null };
    } catch (error) { return { path, ...(metadataOnly ? {} : await hashes(path).catch(() => ({}))), error: String(error) }; }
  }
  const results = new Array(paths.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(paths.length, 8) }, async () => {
    while (next < paths.length) {
      const index = next++;
      const path = paths[index];
      let stamp = null;
      if (memoize && !metadataOnly) {
        try { stamp = documentStamp(path); }
        catch { /* Observe the error through the original inspector. */ }
      }
      const cached = stamp && documents.get(path);
      if (cached?.stamp === stamp) {
        results[index] = cached.data;
        continue;
      }
      const data = await inspect(path);
      results[index] = data;
      if (stamp && !data.error) {
        if (documents.size >= 4096) documents.delete(documents.keys().next().value);
        documents.set(path, { stamp, data });
      }
    }
  }));
  return results;
}


if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--root-file") {
    const {shared,frontmatter} = await readUpstream();
    const path = "SKILL.md";
    const raw = await readFile(join(process.argv[3],path),"utf8");
    if (Buffer.byteLength(raw) > 256 * 1024) throw Error("Document exceeds verification limits.");
    const content = process.argv[4] ? frontmatter.setFrontmatterName(raw,process.argv[4]) : raw;
    console.log(JSON.stringify({content,hash:shared.hashSkillFiles([{path,content}])}));
  } else if (process.argv[2] === "--renamed") {
    const { hashes } = await loadParsers();
    console.log(JSON.stringify(await hashes(process.argv[3], process.argv[4])));
  } else if (process.argv[2] === "--hash-file") {
    console.log(await hashFile(process.argv[3]));
  } else {
    const metadataOnly = process.argv.includes("--metadata-only");
    let input = process.argv[2];
    if (input === "--stdin") {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      input = Buffer.concat(chunks).toString("utf8");
    }
    const paths = JSON.parse(input);
    console.log(JSON.stringify(await inspectDocuments(paths, metadataOnly)));
  }
}
