import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publicAddress, readPublicPage, renameSkillDirectory, writableSkillPath} from './workshop-pi-tools.mjs';

test('web references accept public addresses and refuse local, credentialed and non-HTTP URLs', async () => {
  for (const address of ['127.0.0.1','169.254.169.254','::1','::ffff:127.0.0.1','192.168.1.2']) {
    assert.equal(publicAddress(address), false, address);
  }
  assert.equal(publicAddress('1.1.1.1'), true);
  for (const url of ['http://127.0.0.1','https://[::1]','file:///etc/hosts','https://me:secret@example.org']) {
    await assert.rejects(readPublicPage(url), /公开/);
  }
});

test('Pi writes only inside the creation skill directory and refuses redirected paths', async t => {
  const cwd = await mkdtemp(join(tmpdir(),'pi-workshop-scope-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'skill'));
  await mkdir(join(cwd,'input'));
  await writeFile(join(cwd,'input','source.md'),'reference');
  await symlink(join(cwd,'input'),join(cwd,'skill','linked'),process.platform==='win32'?'junction':'dir');
  await mkdir(join(cwd,'skill','wrong-name'));
  await assert.rejects(renameSkillDirectory(cwd,'linked','fixed-name'),/ordinary directory/);
  await assert.rejects(renameSkillDirectory(cwd,'../input','fixed-name'),/single existing/);
  await assert.rejects(renameSkillDirectory(cwd,'wrong-name','linked'),/target already exists/);
  await renameSkillDirectory(cwd,'wrong-name','fixed-name');
  assert.equal(await writableSkillPath(cwd,'skill/new/SKILL.md'),true);
  for (const path of ['PLAN.md','input/source.md','skill/linked/source.md','skill/../input/source.md']) {
    assert.equal(await writableSkillPath(cwd,path),false,path);
  }
});
