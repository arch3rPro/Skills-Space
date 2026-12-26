import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildSources, collect, prepare, platforms, version} from './release.mjs';

const source=fileURLToPath(new URL('..', import.meta.url));
const sha='a'.repeat(40);
const env={GITHUB_SHA:sha,GITHUB_RUN_ID:'123',BUILD_SHA:sha,BUILD_RUN_ID:'123',GH_REPO:'example/skills-space'};
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'skills-space-release-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'src-tauri'),{recursive:true});
  writeFileSync(join(root,'package.json'),JSON.stringify({version:'0.1.0',dependencies:{skills:'1.7.4'}}));
  writeFileSync(join(root,'src-tauri/tauri.conf.json'),JSON.stringify({version:'0.1.0'}));
  writeFileSync(join(root,'src-tauri/Cargo.toml'),'[package]\nname = "skills-space"\nversion = "0.1.0"\n'.replaceAll('\\n','\n'));
  writeFileSync(join(root,'src-tauri/Cargo.lock'),'[[package]]\nname = "skills-space"\nversion = "0.1.0"\n'.replaceAll('\\n','\n'));
  const notes=join(root,'docs/releases/0.1.0.md');
  mkdirSync(join(root,'docs/releases'),{recursive:true});
  writeFileSync(notes,'<!-- previous-release: none -->\n## 新增功能\n- Initial features\n## 功能优化\n无\n## Bug 修复\n无\n'.replaceAll('\\n','\n'));
  const releases=join(root,'releases.json');
  writeFileSync(releases,'[[]]');
  return {root,notes,releases,downloaded:join(root,'downloaded')};
}
function buildAll(f) {
  for (const platform of platforms) {
    const bundle=join(f.root,'src-tauri/target',platform.target,'release/bundle');
    mkdirSync(bundle,{recursive:true});
    for (const ext of platform.extensions) writeFileSync(join(bundle,`fixture${ext}`),`${platform.id} binary ${ext}`);
    collect(platform.id,f.root,env);
    cpSync(join(f.root,'release-artifacts',platform.id),join(f.downloaded,`installers-${platform.id}`),{recursive:true});
  }
}
function mutateManifest(f,id,edit) {
  const path=join(f.downloaded,`installers-${id}`,'build.json');
  const value=JSON.parse(readFileSync(path,'utf8'));edit(value);writeFileSync(path,JSON.stringify(value));
}

test('four-platform artifacts assemble five installers, checksums and reviewed initial notes without building',t=>{
  const f=fixture(t);buildAll(f);prepare(f.downloaded,f.releases,f.root,env);
  const checksums=readFileSync(join(f.root,'release-output/assets/SHA256SUMS.txt'),'utf8').trim().split('\n');
  assert.equal(checksums.length,5);
  assert.ok(checksums.every(line=>/^[a-f0-9]{64}  Skills-Space_0\.1\.0_/.test(line)));
  const notes=readFileSync(join(f.root,'release-output/RELEASE_NOTES.md'),'utf8');
  assert.match(notes,new RegExp(sha));assert.match(notes,/skills CLI：1\.7\.4/);
  assert.doesNotMatch(notes,/\/compare\//);
});
test('application version check rejects manifest drift and accepts Windows line endings',t=>{
  const f=fixture(t);assert.equal(version(f.root),'0.1.0');
  const lock=join(f.root,'src-tauri/Cargo.lock');writeFileSync(lock,readFileSync(lock,'utf8').replaceAll('\n','\r\n'));
  assert.equal(version(f.root),'0.1.0');
  writeFileSync(join(f.root,'src-tauri/tauri.conf.json'),'{"version":"0.1.1"}');
  assert.throws(()=>version(f.root),/versions must agree/);
});
test('missing platform cannot become a complete release',t=>{
  const f=fixture(t);buildAll(f);rmSync(join(f.downloaded,'installers-linux-x64'),{recursive:true});
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env));
  assert.equal(existsSync(join(f.root,'release-output')),false);
});
test('mixed commit, run, version and platform provenance is rejected before output',t=>{
  const f=fixture(t);buildAll(f);
  const manifest=join(f.downloaded,'installers-macos-arm64','build.json');
  const original=readFileSync(manifest,'utf8');
  for (const [name,edit] of [['commit',v=>v.sha='b'.repeat(40)],['run',v=>v.runId='124'],['version',v=>v.version='0.1.1'],['platform',v=>v.platform='linux-x64']]) {
    writeFileSync(manifest,original);
    mutateManifest(f,'macos-arm64',edit);
    assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/same selected build and version/,name);
    assert.equal(existsSync(join(f.root,'release-output')),false,name);
  }
});
test('tampered installer bytes and incomplete platform formats are rejected',t=>{
  const f=fixture(t);buildAll(f);
  const binary=join(f.downloaded,'installers-windows-x64/Skills-Space_0.1.0_windows-x64.exe');
  writeFileSync(binary,'tampered');
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/checksum mismatch/);
  buildAll(f);mutateManifest(f,'linux-x64',v=>v.files.pop());
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/Incomplete installer set/);
});
test('release notes compare against latest published stable, excluding drafts and prereleases',t=>{
  const f=fixture(t);buildAll(f);
  writeFileSync(f.releases,JSON.stringify([[{tag_name:'v0.0.1',published_at:'2026-01-01',draft:false,prerelease:false},{tag_name:'v9.0.0',published_at:'2026-02-01',draft:true,prerelease:false},{tag_name:'v1.0.0-beta.1',published_at:'2026-03-01',draft:false,prerelease:true}]]));
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/compare against v0.0.1/);
  writeFileSync(f.notes,readFileSync(f.notes,'utf8').replace('previous-release: none','previous-release: v0.0.1'));
  prepare(f.downloaded,f.releases,f.root,env);
  assert.match(readFileSync(join(f.root,'release-output/RELEASE_NOTES.md'),'utf8'),new RegExp(`compare/v0.0.1\\.\\.\\.${sha}`));
});
test('release notes require all requested sections and reject unfinished content',t=>{
  const f=fixture(t);buildAll(f);const original=readFileSync(f.notes,'utf8');
  writeFileSync(f.notes,original.replace('## Bug 修复','## Other'));
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/Missing release notes section/);
  writeFileSync(f.notes,original+'TODO');
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/finish release notes/);
});
test('an existing version tag must refer to the build commit',t=>{
  const f=fixture(t);buildAll(f);
  execFileSync('git',['init','--quiet'],{cwd:f.root});
  execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','--quiet','-m','fixture'],{cwd:f.root});
  execFileSync('git',['tag','v0.1.0'],{cwd:f.root});
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/tag points to a different commit/);
});
test('collect rejects duplicate installers rather than guessing from stale build outputs',t=>{
  const f=fixture(t);buildAll(f);const platform=platforms[0];
  writeFileSync(join(f.root,'src-tauri/target',platform.target,'release/bundle/stale.dmg'),'old');
  assert.throws(()=>collect(platform.id,f.root,env),/Expected one .dmg/);
});
test('manual platform selection returns only the requested job and rejects unknown targets',()=>{
  const script=join(source,'scripts/release.mjs');
  const out=execFileSync(process.execPath,[script,'matrix','windows-x64'],{encoding:'utf8'});
  const value=JSON.parse(out.trim().slice('value='.length));
  assert.deepEqual(value.include.map(p=>p.id),['windows-x64']);
  assert.throws(()=>execFileSync(process.execPath,[script,'matrix','unknown'],{stdio:'pipe'}));
});


test('platform selection reuses successful jobs from a failed run and validates every override',()=>{
  const run={headSha:sha,status:'completed',event:'workflow_dispatch',workflowName:'Build installers (manual)',jobs:platforms.map(p=>({name:p.id,status:'completed',conclusion:p.id==='windows-x64'?'failure':'success'}))};
  const repaired={...run,headSha:'b'.repeat(40),jobs:[{name:'windows-x64',status:'completed',conclusion:'success'}]};
  const calls=[];const load=id=>{calls.push(id);return id==='123'?run:repaired;};
  const selected=buildSources('123',{'windows-x64':'124'},load);
  assert.deepEqual(calls,['123','124']);assert.deepEqual(selected['windows-x64'],{sha:repaired.headSha,runId:'124'});
  assert.equal(selected['linux-x64'].sha,sha);
  assert.throws(()=>buildSources('123',{},load),/did not succeed/);
  assert.throws(()=>buildSources('123',{unknown:'124'},load),/Unknown platform/);
  assert.throws(()=>buildSources('123',{'windows-x64':'not-a-run'},load),/Invalid platform/);
  for(const bad of [{...repaired,status:'in_progress'},{...repaired,event:'push'},{...repaired,workflowName:'Other'},{...repaired,headSha:'unknown'}])assert.throws(()=>buildSources('124',{},()=>bad),/completed manual/);
});

test('explicit per-platform sources preserve provenance and still reject mismatched artifacts',t=>{
  const f=fixture(t);buildAll(f);const windows={sha:'b'.repeat(40),runId:'124'};
  mutateManifest(f,'windows-x64',value=>Object.assign(value,windows));
  const file=join(f.root,'sources.json');writeFileSync(file,JSON.stringify(Object.fromEntries(platforms.map(p=>[p.id,p.id==='windows-x64'?windows:{sha,runId:'123'}]))));
  const selected={...env,BUILD_SOURCES_FILE:file};
  for (const BUILD_SHA of [undefined,'not-a-commit']) {
    assert.throws(()=>prepare(f.downloaded,f.releases,f.root,{...selected,BUILD_SHA}),/valid release-record commit/);
    assert.equal(existsSync(join(f.root,'release-output')),false);
  }
  prepare(f.downloaded,f.releases,f.root,selected);
  const record=JSON.parse(readFileSync(join(f.root,'release-output/assets/BUILD_SOURCES.json'),'utf8'));
  assert.equal(record.platforms['windows-x64'].sha,windows.sha);assert.equal(record.platforms['linux-x64'].sha,sha);
  assert.match(readFileSync(join(f.root,'release-output/RELEASE_NOTES.md'),'utf8'),/actions\/runs\/124/);
  mutateManifest(f,'windows-x64',value=>value.runId='125');
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,selected),/same selected build/);
});

test('signed builds publish only matching updater targets and reject a substituted package',t=>{
  const f=fixture(t);
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const header=Buffer.from('ED12345678');
  const packet=bytes=>Buffer.concat([header,bytes]).toString('base64');
  const encode=text=>Buffer.from(text).toString('base64');
  const key=encode('untrusted comment: fixture\n'+packet(publicKey.export({format:'der',type:'spki'}).subarray(-32)));
  const signed={...env,SKILLS_SPACE_UPDATER_PUBLIC_KEY:key};
  for (const p of platforms) {
    const bundle=join(f.root,'src-tauri/target',p.target,'release/bundle');
    mkdirSync(bundle,{recursive:true});
    const ext=p.id.startsWith('macos')?'.app.tar.gz':p.extensions[0];
    for (const suffix of new Set([...p.extensions,ext])) writeFileSync(join(bundle,'app'+suffix),p.id);
    const sig=sign(null,createHash('blake2b512').update(p.id).digest(),privateKey);
    const comment=sign(null,Buffer.concat([sig,Buffer.from('fixture')]),privateKey);
    writeFileSync(join(bundle,'app'+ext+'.sig'),encode('untrusted comment: fixture\n'+packet(sig)+'\ntrusted comment: fixture\n'+comment.toString('base64')));
    collect(p.id,f.root,signed);
    cpSync(join(f.root,'release-artifacts',p.id),join(f.downloaded,'installers-'+p.id),{recursive:true});
  }
  prepare(f.downloaded,f.releases,f.root,signed);
  const manifest=JSON.parse(readFileSync(join(f.root,'release-output/assets/latest.json'),'utf8'));
  assert.deepEqual(Object.keys(manifest.platforms).sort(),['darwin-aarch64','darwin-x86_64','linux-x86_64','windows-x86_64']);
  assert.match(manifest.platforms['linux-x86_64'].url,/linux-x64\.AppImage$/);
  assert.match(manifest.platforms['darwin-aarch64'].url,/macos-arm64\.app\.tar\.gz$/);
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,env),/public key mismatch/);
  mutateManifest(f,'windows-x64',record=>{
    const file=record.files.find(item=>item.name.endsWith('.exe'));
    writeFileSync(join(f.downloaded,'installers-windows-x64',file.name),'different');
    file.sha256=createHash('sha256').update('different').digest('hex');
  });
  assert.throws(()=>prepare(f.downloaded,f.releases,f.root,signed),/Invalid updater signature/);
});
