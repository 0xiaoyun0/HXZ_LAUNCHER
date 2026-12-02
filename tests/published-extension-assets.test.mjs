import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {publishedAssets} from '../scripts/published-extension-assets.mjs';

test('published extension imports and new host imports share both named and default instances', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-pinned-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  await fs.mkdir(path.join(root,'assets'));
  await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
  const source='export const state={count:0};export default state;';
  await fs.writeFile(path.join(root,'assets','state-BBBBBBBB.js'),source);
  const lock={assets:['social-11111111.js','state-AAAAAAAA.js']};
  const files=['assets/social-22222222.js','assets/state-BBBBBBBB.js'];
  const assets=publishedAssets(lock,files);
  const payload=Buffer.from('import state from "./state-BBBBBBBB.js";state.count++;');
  assert.equal(assets.filename(files[0]),'assets/social-11111111.js');
  assert.equal(assets.content(files[0],payload).toString(),'import state from "./state-AAAAAAAA.js";state.count++;');
  assert.equal(assets.content('linking/assets/vendor.js',payload),payload);
  await assets.forwardCore(root,new Set([files[1]]));
  const load=name=>import(pathToFileURL(path.join(root,'assets',name)).href);
  const [old,current]=await Promise.all([load('state-AAAAAAAA.js'),load('state-BBBBBBBB.js')]);
  assert.equal(old.state,current.state);
  assert.equal(old.default,current.default);
  await assert.rejects(fs.stat(path.join(root,'assets','social-11111111.js')),{code:'ENOENT'});
});

test('ambiguous or missing release dependencies stop a same-version extension build', () => {
  const lock={assets:['state-AAAAAAAA.js']};
  assert.throws(()=>publishedAssets(lock,['assets/other-CCCCCCCC.js']),/找不到/);
  assert.throws(()=>publishedAssets(lock,['assets/state-BBBBBBBB.js','assets/state-DDDDDDDD.js']),/冲突/);
});
