import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {compareVersions,verifyRelease,RELEASE_ROOT} from '../packages/engine/core/update-sources.mjs';
import {verifyCommunityRelease} from './verify-community-release.mjs';

// A mobile-only Git tag can be newer than the desktop and server versions it carries.
// Compare the versions and hashes that existing clients actually trust.
export function assertChannelAdvance(previous,next,name){
  const difference=compareVersions(next.version,previous.version);
  assert.ok(difference>=0,name+' 发布版本低于线上签名版本');
  if(difference===0){
    const before=previous.files?.[0]??previous.file;
    const after=next.files?.[0]??next.file;
    assert.deepEqual(after,before,name+' 同版本安装文件必须与线上一致');
  }
}

export async function verifyUpdateRelease(dir,version){
  await verifyCommunityRelease(dir,version);
  await verifyDesktopRelease(dir,version);
}

export async function verifyDesktopRelease(dir,version){
  for(const arch of ['x64','ia32']){
    const feed=arch==='x64'?'latest.json':'latest-ia32.json';
    const envelope=JSON.parse(await fs.readFile(path.join(dir,'updates',feed),'utf8'));
    const release=verifyRelease(envelope,undefined,arch);
    assert.equal(release.version,version,feed);
    const [file]=JSON.parse(Buffer.from(envelope.payload,'base64')).files;
    for(const name of [path.join('updates',file.url),'HXZ-3rd-'+version+'-setup-'+arch+'.exe']){
      const absolute=path.join(dir,name),a=createHash('sha512'),b=createHash('sha256');
      assert.equal((await fs.stat(absolute)).size,file.size,name);
      for await(const bytes of createReadStream(absolute)){a.update(bytes);b.update(bytes);}
      assert.equal(a.digest('base64'),file.sha512,name);assert.equal(b.digest('hex'),file.sha256,name);
    }
  }
  const catalog=JSON.parse(await fs.readFile('.runtime/official-extensions.json','utf8'));
  for(const id of ['community','music','arcade']){
    const asset=catalog[id];assert.equal(asset.version,version,id);
    assert.equal(asset.url,RELEASE_ROOT+'/download/v'+version+'/'+asset.name,id+' 发布地址');
    await assert.rejects(fs.access(path.join('apps/desktop/dist',asset.entry)),{code:'ENOENT'});
    const filename=path.join(dir,'extensions',asset.name),digest=createHash('sha256');
    assert.equal((await fs.stat(filename)).size,asset.size,id);
    for await(const bytes of createReadStream(filename))digest.update(bytes);
    assert.equal(digest.digest('hex'),asset.sha256,id);
  }
}
