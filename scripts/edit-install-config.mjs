// Use the pinned CLI on a private draft. The renderer never supplies a path,
// raw YAML or an executable, and a multi-field edit has one publish point.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, link, lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readUpstream } from './upstream-readonly.mjs';

const execute = promisify(execFile);
const fields = ['mode','fullDepth','exclude','agents.default','agents.include','agents.exclude',
  'scope','lockfile','gitignore','includeInternal','duplicates','symlinks'];
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fail = code => { throw new Error(code); };
const privateFile = { flag:'wx', mode:0o600 };

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function snapshot(loader, project) {
  const canonical = project ? loader.getLocalConfigPath(project) : loader.getGlobalConfigPath();
  if (!isAbsolute(canonical)) fail('unsafe');
  const alias = canonical.replace(/\.yaml$/, '.yml');
  const yaml = await info(canonical), yml = await info(alias);
  if (yaml && yml) fail('invalid');
  const path = yml ? alias : canonical, stat = yaml ?? yml;
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)) fail('unsafe');
  const raw = stat ? await readFile(path) : null;
  const revision = digest([path, raw]);
  return { path, raw, revision, stat };
}

async function publish(before, bytes, recheck) {
  const temp = join(dirname(before.path), '.skills-config-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, bytes, privateFile);
    await recheck();
    if (before.raw === null) await link(temp, before.path);
    else await rename(temp, before.path);
  } finally {
    await rm(temp, {force:true}).catch(()=>{});
  }
}

async function draft(manifest, loader, before, scope, changes) {
  const cwd = await mkdtemp(join(tmpdir(),'skills-config-'));
  try {
    const env = { ...process.env, HOME:cwd, USERPROFILE:cwd, XDG_CONFIG_HOME:join(cwd,'.config'),
      DISABLE_TELEMETRY:'1', ELECTRON_RUN_AS_NODE:'1', SKILLS_NO_CONFIG:'1' };
    delete env.SKILLS_CONFIG;
    const file = scope === 'global' ? loader.getGlobalConfigPath(env) : loader.getLocalConfigPath(cwd);
    const cli = (...args) => execute(process.execPath, [join(dirname(manifest),'bin/cli.mjs'),'config','--'+scope,...args],
      { cwd, env, timeout:10000, windowsHide:true });
    if (before.raw !== null) {
      await mkdir(dirname(file), {recursive:true});
      await writeFile(file, before.raw, privateFile);
    } else await cli('init');
    for (const [key,value] of Object.entries(changes)) {
      if (value === null) await cli('unset',key);
      else await cli('set',key,'--',...[value].flat());
    }
    const parsed = await loader.readConfigFile(file, scope, cwd);
    if (parsed.warnings.length) fail('invalid');
    return { bytes:await readFile(file), config:parsed.config };
  } finally {
    await rm(cwd, {recursive:true,force:true});
  }
}

async function edit(manifest, project, request) {
  const upstream = await readUpstream(manifest);
  const loader = await upstream.load('loader');
  const { isGlobalOnlyKeyPath } = await upstream.load('schema');
  const scope = project ? 'local' : 'global';
  const keys = fields.filter(key=>!project || !isGlobalOnlyKeyPath(key));
  const before = await snapshot(loader, project);
  const values = config => Object.fromEntries(keys.map(key=>[key,loader.getRawConfigValue(config,key) ?? null]));
  const read = async () => {
    const data = await loader.readConfigFile(before.path, scope, project);
    if (data.warnings.length) fail('invalid');
    return values(data.config);
  };
  const current = before.raw === null ? values({}) : await read();
  const inherited = project ? await snapshot(loader, null) : null;
  const revision = digest([before.revision, inherited?.revision]);
  const recheck = async () => {
    if ((await snapshot(loader,project)).revision !== before.revision ||
        (project && (await snapshot(loader,null)).revision !== inherited.revision)) fail('changed');
  };
  await recheck();
  if (request.action === 'open') {
    return {path:before.path, exists:before.raw !== null, revision, values:current,
      agents:upstream.shared.getAgentIds().map(id=>({id,name:upstream.shared.agents[id].displayName}))};
  }
  if (!['preview','save'].includes(request.action) || revision !== request.revision) fail('changed');
  const { changes } = request;
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || JSON.stringify(changes).length > 10000) fail('invalid');
  for (const [key,value] of Object.entries(changes)) {
    if (!keys.includes(key) || (value !== null && ![value].flat().every(v=>typeof v === 'string' && v.length && !v.includes('\0')))) fail('invalid');
  }
  const {bytes,config} = await draft(manifest,loader,before,scope,changes);
  const after = values(config);
  const differences = keys.filter(key=>JSON.stringify(current[key])!==JSON.stringify(after[key]));
  if (differences.some(key=>!Object.hasOwn(changes,key))) fail('invalid');
  if (!differences.length && before.raw !== null) fail('unchanged');
  const token = digest([revision,bytes]);
  await recheck();
  if (request.action === 'preview') return {token, differences, values:after};
  if (request.token !== token) fail('changed');
  if (before.stat) {
    if (!(before.stat.mode & 0o222)) fail('readonly');
    await access(before.path,constants.W_OK);
  }
  await mkdir(dirname(before.path),{recursive:true,mode:0o700});
  const {withFileLock} = await upstream.load('file');
  return withFileLock(before.path,()=>new Error('busy'),async()=>{
    await recheck();
    let backup;
    if (before.raw !== null) {
      const dir = join(homedir(),'.skills-space','config-backups');
      await mkdir(dir,{recursive:true,mode:0o700});
      backup = join(dir,scope+'-'+Date.now()+'-'+randomUUID()+'.yaml');
      await writeFile(backup,before.raw,privateFile);
      if (!(await readFile(backup)).equals(before.raw)) fail('backup');
    }
    await publish(before,bytes,recheck);
    try {
      const observed = await read();
      if (JSON.stringify(observed)!==JSON.stringify(after) || !(await readFile(before.path)).equals(bytes)) fail('changed');
      return {saved:true,backup};
    } catch {
      const actual = await snapshot(loader,project);
      if (!actual.raw?.equals(bytes)) fail('changed');
      if (before.raw === null) await unlink(before.path);
      else await publish(actual,before.raw,async()=>{
        if ((await snapshot(loader,project)).revision !== actual.revision) fail('changed');
      });
      fail('restored');
    }
  });
}

export async function editInstallConfig(manifest, project, request) {
  try { return await edit(manifest,project,request); }
  catch (error) {
    const known = ['invalid','unsafe','changed','busy','unchanged','restored','backup','readonly'];
    const denied = ['EACCES','EPERM','EROFS'].includes(error.code);
    return {error:known.includes(error.message) ? error.message : denied ? 'readonly' : error.code?.startsWith?.('SKILLS_') || error.stderr ? 'invalid' : 'failed'};
  }
}
