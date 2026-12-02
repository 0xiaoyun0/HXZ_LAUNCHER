import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {buffer} from 'node:stream/consumers';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import yazl from 'yazl';
import {communityExtension} from '../engine/community-extension.mjs';
import {RELEASE_ROOT, UPDATE_SOURCES} from '../packages/engine/core/update-sources.mjs';

test('a checked package is committed after transfer, supports local import and survives cancellation, corruption and a concurrent retry',async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-ext-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true,maxRetries:5}));
  const sample=path.join(home,'stock.zip'),zip=new yazl.ZipFile(),writing=pipeline(zip.outputStream,createWriteStream(sample));
  zip.addBuffer(Buffer.from('export default 42;'),'assets/community.js');zip.end();await writing;
  const bytes=await fs.readFile(sample),sha256=createHash('sha256').update(bytes).digest('hex');
  const definition={size:bytes.length,sha256,name:'test.zip',url:'https://example.invalid/plugin'};
  let picked,respond,requested=0;
  const op=communityExtension({home,resources:path.join(home,'sample/bin/engine/resources'),definition,choose:async()=>({filePaths:picked?[picked]:[]}),
    fetcher:async()=>{requested++;return new Promise(r=>{respond=r;});}});
  const marker=path.join(home,'extensions/community/enabled.json');
  const start=async()=>{const p=op('extension.install');while(!respond)await new Promise(r=>setTimeout(r,3));return {p};};
  assert.deepEqual(await op('extension.import'),{changed:false});
  picked=path.join(home,'vanished.zip');
  await assert.rejects(op('extension.import'),{code:'ENOENT'});
  assert.equal(requested,0);
  await assert.rejects(fs.stat(marker),{code:'ENOENT'});
  let run=await start();await assert.rejects(op('extension.install'),/正在处理/);
  respond(new Response(bytes.subarray(0,3)));respond=null;await assert.rejects(run.p,/下载中断/);
  await assert.rejects(fs.access(marker));run=await start();respond(new Response(bytes));respond=null;await run.p;
  assert.equal(JSON.parse(await fs.readFile(marker)).sha256,sha256);
  assert.equal(await fs.readFile(path.join(home,'extensions/community',sha256,'assets/community.js'),'utf8'),'export default 42;');
  run=await start();respond(new Response(null,{status:503}));respond=null;await assert.rejects(run.p,/503/);
  assert.equal(JSON.parse(await fs.readFile(marker)).sha256,sha256);
  await op('extension.disable');assert.equal(JSON.parse(await fs.readFile(marker)).sha256,'');
  picked=sample;await op('extension.import');assert.equal(JSON.parse(await fs.readFile(marker)).sha256,sha256);
  const installerSource=path.join(home,'本机交付','extensions'),installedApp=path.join(home,'sample','bin');
  await fs.mkdir(installerSource,{recursive:true});await fs.mkdir(installedApp,{recursive:true});
  await fs.writeFile(path.join(installedApp,'installed.flag'),'\uFEFF'+installerSource,'utf16le');
  await fs.copyFile(sample,path.join(installerSource,definition.name));
  const server=http.createServer((req,res)=>{
    if(req.url==='/release'){res.writeHead(302,{Location:'/attachment'});res.end();return;}
    res.end(bytes);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  definition.url='http://127.0.0.1:'+server.address().port+'/release';
  let fetched=false;
  const download=communityExtension({home,resources:path.join(installedApp,'engine/resources'),definition,
    fetcher:(url,options)=>{fetched=true;return fetch(url,options);}});
  await op('extension.disable');await download('extension.install');assert.equal(fetched,true);
  assert.equal(JSON.parse(await fs.readFile(marker)).sha256,sha256);
  assert.equal(requested,3);
});

async function releaseFixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hxz-extension-mirrors-'));
  t.after(() => fs.rm(home, {recursive: true, force: true, maxRetries: 5}));
  const zip = new yazl.ZipFile();
  const contents = buffer(zip.outputStream);
  zip.addBuffer(Buffer.from('installed from verified archive'), 'assets/player.js');
  zip.end();
  const bytes = await contents;
  const name = 'HXZ-Music-Plugin-0.10.1.zip';
  const definition = {
    name, url: `${RELEASE_ROOT}/download/v0.10.1/${name}`,
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const base = path.join(home, 'extensions', 'music');
  return {home, definition, bytes, base, marker: path.join(base, 'enabled.json')};
}

test('official extension download survives HTTP errors, a broken stream, a short body and a same-size corrupt mirror', async t => {
  const {home, definition, bytes, base, marker} = await releaseFixture(t);
  const corrupt = Buffer.from(bytes);
  corrupt[0] ^= 1;
  const interrupted = new ReadableStream({
    start(controller) { controller.enqueue(bytes.subarray(0, 4)); },
    pull(controller) { controller.error(new Error('connection reset')); },
  });
  const responses = [
    new Response(null, {status: 503}), new Response(interrupted), new Response(bytes.subarray(0, 7)),
    new Response(corrupt), new Response(bytes),
  ];
  const attempts = [];
  const progress = [];
  const install = communityExtension({home, definition, id: 'music', emit: event => progress.push(event.percent), fetcher: async (url, options) => {
    attempts.push({url: new URL(url), options});
    if (!responses.length) throw Error('unexpected extra source');
    return responses.shift();
  }});

  assert.deepEqual(await install('extension.install'), {changed: true});
  assert.equal(attempts.length, 5);
  assert.equal(attempts[0].url.origin + attempts[0].url.pathname, definition.url);
  const approved = UPDATE_SOURCES.filter(source => source.prefix).map(source => source.prefix + definition.url);
  for (const {url} of attempts.slice(1)) assert.ok(approved.includes(url.origin + url.pathname));
  assert.equal(new Set(attempts.map(({url}) => url.origin)).size, attempts.length);
  for (const {options} of attempts) assert.equal(options.credentials, 'omit');
  assert.equal(progress.filter(percent => percent === 0).length, attempts.length);
  assert.equal(progress.filter(percent => percent === 100).length, 1);
  assert.equal(progress.at(-1), 100);
  assert.equal(JSON.parse(await fs.readFile(marker)).sha256, definition.sha256);
  assert.equal(await fs.readFile(path.join(base, definition.sha256, 'assets', 'player.js'), 'utf8'), 'installed from verified archive');
  assert.deepEqual((await fs.readdir(base)).sort(), [definition.sha256, 'enabled.json'].sort());
});

test('exhausting the official mirrors or importing a broken ZIP leaves the active extension in place', async t => {
  const {home, definition, bytes, base, marker} = await releaseFixture(t);
  const zipPath = path.join(home, 'player.zip');
  await fs.writeFile(zipPath, bytes);
  const attemptedOrigins = [];
  const install = communityExtension({home, definition, id: 'music', choose: async () => ({filePaths: [zipPath]}), fetcher: async url => {
    attemptedOrigins.push(new URL(url).origin);
    return new Response(null, {status: 404});
  }});
  await install('extension.import');
  await fs.writeFile(zipPath, bytes.subarray(0, 3));
  await assert.rejects(install('extension.import'), /校验失败/);
  assert.deepEqual(attemptedOrigins, []);

  await assert.rejects(install('extension.install'));
  const expectedOrigins = UPDATE_SOURCES.map(source => new URL(source.prefix || RELEASE_ROOT).origin);
  assert.deepEqual(attemptedOrigins.sort(), expectedOrigins.sort());
  assert.equal(JSON.parse(await fs.readFile(marker)).sha256, definition.sha256);
  assert.equal(await fs.readFile(path.join(base, definition.sha256, 'assets', 'player.js'), 'utf8'), 'installed from verified archive');
  assert.deepEqual((await fs.readdir(base)).sort(), [definition.sha256, 'enabled.json'].sort());
});

test('a custom extension source is never sent to public GitHub mirrors', async t => {
  const {home, definition, marker} = await releaseFixture(t);
  definition.url = definition.url.replace('github.com', 'downloads.example.org');
  const requested = [];
  const install = communityExtension({home, definition, id: 'music', fetcher: async url => {
    requested.push(String(url));
    return new Response(null, {status: 503});
  }});
  await assert.rejects(install('extension.install'));
  assert.deepEqual(requested, [definition.url]);
  await assert.rejects(fs.stat(marker), {code: 'ENOENT'});
});
