import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ensureLinkingDependencies} from '../scripts/linking-dependencies.mjs';

test('LINKING builds share one install, recover missing entries, and follow the current lock',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-linking-deps-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const app=path.join(root,'apps','linking'),modules=path.join(app,'node_modules');
  const sources={
    vite:['bin/vite.js','dist/node/cli.js'],typescript:['bin/tsc','lib/_tsc.js'],
    three:['build/three.module.js','build/three.core.js'],'@types/three':['index.d.ts'],
    '@kitlangton/rolling-number':['dist/index.js','dist/styles.css','dist/chunk-fixture.js']
  };
  const packages=Object.fromEntries(Object.keys(sources).map(name=>['node_modules/'+name,{version:'1.0.0',integrity:'fixture-a'}]));
  const writeLock=file=>fs.writeFile(file,JSON.stringify({packages}));
  await fs.mkdir(app,{recursive:true});await writeLock(path.join(app,'package-lock.json'));
  let installs=0;
  async function restore(){
    installs++;
    for(const [name,files] of Object.entries(sources)){
      const dir=path.join(modules,name);await fs.mkdir(dir,{recursive:true});
      await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({version:packages['node_modules/'+name].version}));
      for(const file of files){
        const target=path.join(dir,file);await fs.mkdir(path.dirname(target),{recursive:true});
        await fs.writeFile(target,file==='dist/index.js'?'export {a} from "./chunk-fixture.js"':'/* fixture */');
      }
    }
    await writeLock(path.join(modules,'.package-lock.json'));
  }
  const ensure=()=>ensureLinkingDependencies(app,restore);
  await Promise.all([ensure(),ensure()]);assert.equal(installs,1);
  await ensure();assert.equal(installs,1);
  for(const file of ['@kitlangton/rolling-number/dist','@kitlangton/rolling-number/dist/chunk-fixture.js','three/build/three.core.js','typescript/bin/tsc','vite/bin/vite.js']){
    await fs.rm(path.join(modules,file),{recursive:true});
    const previous=installs;await ensure();assert.equal(installs,previous+1,file);
  }
  packages['node_modules/vite'].integrity='fixture-b';
  await writeLock(path.join(app,'package-lock.json'));
  await assert.rejects(ensureLinkingDependencies(app,async()=>{}),/仍缺少/);
  const previous=installs;await ensure();assert.equal(installs,previous+1);
});
