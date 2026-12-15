// Read-only discovery/download expectations from the unchanged pinned provider.
import { readUpstream } from "./upstream-readonly.mjs";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { crc32, gunzipSync, inflateRawSync } from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const packagePath = process.argv[6] || fileURLToPath(new URL("./skills/package.json", import.meta.url));
const { parse, stringify } = createRequire(packagePath)("yaml");

try {
const { block, cli, diagnostics, isDiagnostic, metadata } = await readUpstream(packagePath);
const functions = metadata()
  + block("function isRecord$1(", "async function hasSkillMd(")
  + block("const EXCLUDE_FILES =", "async function computeSkillFolderHash(")
  + block("const ZIP_LOCAL_FILE_HEADER =", "const DEFAULT_DOWNLOAD_MAX_BYTES =")
  + block("function getSkillsShPackPath(", "const SKILLS_SH_CONFIG_FILE =")
  + block("const DISCOVERY_SCHEMA_V2 =", "const wellKnownProvider =");
function safeUrl(input) {
  const u=new URL(input);
  if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.search||u.hash) throw new Error("Downloads require HTTP(S) URLs without credentials, query or fragment.");
  return u;
}
const source=process.argv[2];
safeUrl(source);
let requests=0, networkBytes=0;
const failures=[];
async function boundedFetch(input,options={}) {
  try {
    let url=safeUrl(input);
    for(let redirects=0;redirects<=5;redirects++) {
      if(++requests>1000) throw new Error("Download request limit exceeded.");
      const response=await fetch(url,{redirect:"manual",signal:AbortSignal.timeout(10000),headers:options.headers});
      if([301,302,303,307,308].includes(response.status)) {
        const next=response.headers.get("location");
        await response.body?.cancel();
        if(!next) throw new Error("Redirect has no destination.");
        url=safeUrl(new URL(next,url)); continue;
      }
      const limit=url.pathname.endsWith("/index.json")?1024*1024:512*1024;
      if(Number(response.headers.get("content-length"))>limit) {await response.body?.cancel();throw new Error("Download exceeds preview limits.");}
      let size=0;const parts=[];
      if(response.body) for await(const part of response.body) {
        size+=part.length;networkBytes+=part.length;
        if(size>limit||networkBytes>4*1024*1024) throw new Error("Download exceeds preview limits.");
        parts.push(part);
      }
      const bytes=Buffer.concat(parts);
      if(!response.ok&&!url.pathname.endsWith("/index.json")) failures.push("A required download failed.");
      return {ok:response.ok,headers:response.headers,
        json:async()=>JSON.parse(bytes.toString("utf8")),text:async()=>bytes.toString("utf8"),
        arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
    }
    throw new Error("Too many download redirects.");
  } catch(error) { failures.push(`${String(error)}${error.cause?.code ? ` (${error.cause.code})` : ""}`);throw error; }
}
const contract=runInNewContext(functions+block("function sourceNameOf(item)","function printNewSkills(", cli)+"\nconst wellKnownProvider=new WellKnownProvider(); ({provider:wellKnownProvider,setFrontmatterName,digest:computeWellKnownSkillDigest,hash:hashSkillFiles,excluded:isExcludedPath,internal:isInternalSkill,check:checkWellKnownForUpdates});",{
  URL,AbortSignal,Buffer,TextEncoder,TextDecoder,Uint8Array,parse,stringify,crc32,diagnostics,isDiagnostic,createHash,fetch:boundedFetch,createHash$1:createHash,
  gunzipSync:(bytes)=>gunzipSync(bytes,{maxOutputLength:1024*1024}),
  inflateRawSync:(bytes)=>inflateRawSync(bytes,{maxOutputLength:1024*1024}),
},{timeout:1000});
const provider=contract.provider;
if(process.argv[3]==="--document") {
 const name=process.argv[4];
 if(!provider.isValidSkillName(name))throw new Error("Invalid skill name.");
 const candidates=await provider.fetchIndexCandidates(source);
 let document=null;
 for(const candidate of candidates) {
  const entries=candidate.entries.filter(entry=>entry.name===name);
  if(entries.length>1)throw new Error("Ambiguous skill document identity.");
  if(!entries.length)continue;
  const entry=entries[0];
  // v1 document browsing needs only SKILL.md. v2 retains the original digest/archive checks.
  const skill=await provider.fetchSkillByEntry(entry.version==="0.1.0"?{...entry,files:["SKILL.md"]}:entry);
  if(!skill)throw new Error("Could not read the declared skill document.");
  if(Buffer.byteLength(skill.content)>256*1024)throw new Error("Skill document exceeds the size limit.");
  document={content:skill.content};break;
 }
 if(!document)throw new Error("Skill document is not in the published index.");
 console.log(JSON.stringify(document));
} else if(process.argv[3]==="--check-index") {
  // Match the pinned CLI's update protocol. Only legacy entries need their files.
  const names = new Set(JSON.parse(process.argv[4]));
  const scope = provider.getScope(source);
  const index = (await provider.fetchIndexCandidates(source, {updateCheck:true}))
    .find(candidate => !scope || candidate.resolvedBaseUrl !== scope.rootBaseUrl);
  if (!index) throw new Error("Cannot read discovery index.");
  const entries = new Map();
  for (const entry of index.entries) {
    if (names.has(entry.name)) entries.set(entry.name, entries.has(entry.name) ? null : entry);
  }
  const revisions = new Map();
  for (const name of names) {
    if (!entries.has(name)) { revisions.set(name, {removed:true}); continue; }
    const entry = entries.get(name);
    if (!entry) { revisions.set(name, {error:"Duplicate skill name in the index."}); continue; }
    if (entry.version === "0.2.0") { revisions.set(name, {digest:entry.digest}); continue; }
    const before = failures.length;
    networkBytes = 0;
    try {
      const skill = await provider.fetchSkillByEntry(entry);
      if (skill && failures.length === before) {
        revisions.set(name, {digest:contract.digest(skill)});
        continue;
      }
    } catch { /* Failure is scoped to this installed skill. */ }
    revisions.set(name, {error:"Could not read the published skill files."});
  }
  console.log(JSON.stringify(Object.fromEntries(revisions)));
} else if(process.argv[3]==="--contract") {
  if(!provider.normalizeIndex({skills:[{name:"fixture",description:"Fixture",files:["SKILL.md"]}]},"https://fixture.invalid/.well-known/skills/index.json",".well-known/skills")) throw new Error("Provider contract changed.");
  console.log(JSON.stringify({contract:true}));
} else {
  const candidates=await provider.fetchIndexCandidates(source);
  const scope=provider.getScope(source);
  const eligible=scope?candidates.filter(c=>c.resolvedBaseUrl!==scope.rootBaseUrl):candidates;
  if(scope&&eligible.length===0&&candidates.length)throw new Error("No index for the scoped URL; refusing the host root index.");
  let selected=null;
  for(const candidate of eligible) {
    const only = ["--only", "--alias"].includes(process.argv[3]) ? process.argv[4] : null;
    const entries = only ? candidate.entries.filter(entry => entry.name === only) : candidate.entries;
    if (only && entries.length !== 1) throw new Error("Missing or ambiguous skill in discovery index.");
    if(entries.length>200) throw new Error("Provider exceeds 200 skill limit.");
    const before=failures.length;
    const skills=[];
    for(const entry of entries) {
      if(entry.version==="0.1.0"&&entry.files.length>200) throw new Error("Provider exceeds file limit.");
      skills.push(await provider.fetchSkillByEntry(entry));
    }
    if(skills.some(Boolean)) {
      if(skills.some(s=>!s)||failures.length!==before) throw new Error("Provider preview is incomplete; no installation was started.");
      selected=skills;break;
    }
  }
  if(process.argv[3]!=="--only" && !selected?.length && !candidates.length && !failures.length) { console.log(JSON.stringify({directDownload:true})); process.exit(0); }
  if(!selected?.length) throw new Error((candidates.length ? "An index was found, but no complete skill download could be verified. Check the files, digest and document format. " : "No complete well-known skill index was found. Standalone download URLs require an upstream-supported index. ") + failures.slice(0,8).join("; "));
  let total=0,fileTotal=0;const names=new Set();const result=[];
  for(const skill of selected) {
    const alias = process.argv[3] === "--alias" && skill.installName === process.argv[4] ? process.argv[5] : null;
    if(process.argv[3] === "--alias" && !alias) continue;
    if(skill.name!==skill.installName) throw new Error("Index installation name differs from document name; this identity requires further GUI support.");
    if(names.has(skill.installName.toLowerCase())) throw new Error("Duplicate provider installation names.");
    names.add(skill.installName.toLowerCase());
    const files=[];const normalized=new Set();
    for(const [path,content] of skill.files) {
      if(provider.normalizeArchivePath(path)!==path||path.split("/").some(p=>[".git","node_modules"].includes(p))||normalized.has(path.toLowerCase())) throw new Error("Unsafe or ambiguous download file path.");
      normalized.add(path.toLowerCase());
      const bytes=alias && path === "SKILL.md"
        ? Buffer.from(contract.setFrontmatterName(Buffer.from(content).toString(), alias))
        : Buffer.from(content);
      total+=bytes.length;
      if(++fileTotal>2000) throw new Error("Provider file count exceeds limits.");
      if(total>512*1024||files.length>=200) throw new Error("Provider content exceeds preview limits.");
      files.push([path,bytes]);
    }
    if(Buffer.byteLength(skill.content)>256*1024||!skill.description) throw new Error("Invalid or oversized skill document.");
    // A file cannot also be the parent directory of another file.
    for(const [path] of files) for(const [other] of files) if(other.startsWith(path+"/")) throw new Error("Conflicting download file paths.");
    const hash=createHash("sha256");
    // Bind preview to the published bytes, even when the installed document is renamed.
    for(const [path,bytes] of [...skill.files].sort((a,b)=>a[0].localeCompare(b[0]))) hash.update(path).update(bytes);
    const selectionHash=hash.digest("hex");
    const fingerprint=contract.hash(files.filter(([path])=>!contract.excluded(path)).map(([path,content])=>({path,content})));
    result.push({sourceIdentifier:provider.getSourceIdentifier(source),name:alias ?? skill.installName,description:skill.description,content:alias ? contract.setFrontmatterName(skill.content,alias) : skill.content,
      internal:contract.internal(skill.metadata),sourceUrl:skill.sourceUrl,fingerprint,digest:contract.digest(skill),
      selectionFingerprint:JSON.stringify([selectionHash,skill.sourceUrl,skill.indexEntry]),
      files:files.map(([path,bytes])=>[path,bytes.toString("hex")])});
  }
  const output=JSON.stringify(result);
  if(Buffer.byteLength(output)>1800*1024) throw new Error("Provider preview output exceeds limits.");
  console.log(output);
}
} catch (error) {
  process.stderr.write(`${error.message ?? String(error)}\n`);
  process.exitCode = 1;
}
