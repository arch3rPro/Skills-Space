// Original downloader operates only in an owned preview temporary directory.
import * as fs from 'node:fs/promises';
import { readUpstream } from './upstream-readonly.mjs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {dirname,join,normalize,resolve,sep} from 'node:path';
import {runInNewContext} from 'node:vm';
const packagePath = process.argv[4] || fileURLToPath(new URL('./skills/package.json', import.meta.url));
const packageRequire = createRequire(packagePath);
const tar = packageRequire('tar');
const upstream = await readUpstream(packagePath);
const functions = upstream.block('const DEFAULT_DOWNLOAD_MAX_BYTES =', 'export { downloadSource', await upstream.chunk('download'))
  .replace('await import("tar")', 'tarModule');
function safe(input){const u=new URL(input);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw new Error('Download URL requires HTTP(S) without credentials, query or fragment.');return u;}
async function fetchSafe(input){let url=safe(input);for(let n=0;n<=5;n++){const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10000)});if([301,302,303,307,308].includes(response.status)){const next=response.headers.get('location');await response.body?.cancel();if(!next)throw new Error('Missing redirect destination.');url=safe(new URL(next,url));continue;}return response;}throw new Error('Too many download redirects.');}
try {
 const root=await fs.realpath(process.argv[3]);
 const original=runInNewContext(functions+'\ndownloadSource',{
  ...upstream.bindings, mkdir:fs.mkdir,mkdtemp:fs.mkdtemp,open:fs.open,readFile:fs.readFile,readdir:fs.readdir,rm:fs.rm,stat:fs.stat,writeFile:fs.writeFile,URL,Buffer,Uint8Array,TextDecoder,AbortSignal,TransformStream,tarModule:tar,pipeline,createWriteStream,
  readZipArchive:(await upstream.load('wellknown')).readZipArchive,
  dirname,join,normalize,resolve,sep,tmpdir:()=>root,
  process:{env:{}},fetch:fetchSafe},{timeout:1000});
 const result=await original(safe(process.argv[2]).toString(),{downloadMaxBytes:4*1024*1024,extractMaxBytes:4*1024*1024,extractMaxFiles:2000});
 console.log(JSON.stringify(result));
} catch(error){process.stderr.write(`${error.message}\n`);process.exitCode=1;}
