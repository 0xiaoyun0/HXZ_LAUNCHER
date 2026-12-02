import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createHash,X509Certificate} from 'node:crypto';
import {RELEASE_ROOT,verifyRelease} from '../packages/engine/core/update-sources.mjs';
import {updateManifest} from '../apps/community-server/src/update-trust.mjs';
import {apkName,supportedAbis} from '../apps/android/release-info.mjs';
import {androidFeed,legacyFclFeed,readAndroidFeed,readLegacyAndroidFeed} from './android-update-index.mjs';

// Exercise the same public URLs as installed clients. No GitHub token or signing material required.
const full=process.argv.includes('--full');
const payloads=[];
async function feed(name){
  const response=await fetch(RELEASE_ROOT+'/latest/download/'+name+'?t='+Date.now(),{signal:AbortSignal.timeout(20000)});
  assert.ok(response.ok,name+' HTTP '+response.status);
  const chunks=[];let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;assert.ok(size<=262144,name+' 清单过大');chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function artifact(tag,name,size,algorithm,digest,encoding='hex',sha256){
  payloads.push({url:RELEASE_ROOT+'/download/'+tag+'/'+name,size,algorithm,digest,encoding,sha256});
}
async function checkAsset({url,size,algorithm,digest,encoding,sha256}){
  assert.ok(url.startsWith(RELEASE_ROOT+'/download/'),'更新文件未指向项目发布页');
  const response=await fetch(url,{headers:full?{}:{Range:'bytes=0-0'},signal:AbortSignal.timeout(full?15*60000:30000)});
  const name=new URL(url).pathname.split('/').at(-1);
  try{
    if(full){
      assert.equal(response.status,200,name+' HTTP '+response.status);
      const hash=createHash(algorithm),modern=sha256?createHash('sha256'):null;let total=0;
      for await(const chunk of response.body){
        total+=chunk.length;assert.ok(total<=size,name+' 超过声明长度');hash.update(chunk);modern?.update(chunk);
      }
      assert.equal(total,size,name);assert.equal(hash.digest(encoding),digest,name+' 文件摘要不符');
      if(modern)assert.equal(modern.digest('hex'),sha256,name+' SHA-256 不符');
    }else if(response.status===206){
      assert.equal(response.headers.get('content-range'),'bytes 0-0/'+size,name);
    }else{
      assert.equal(response.status,200,name+' HTTP '+response.status);
      assert.equal(Number(response.headers.get('content-length')),size,name);
    }
    console.log(name+' · '+size+' B · '+(full?'摘要一致':'可下载'));
  }finally{if(!response.bodyUsed)await response.body?.cancel();}
}

for(const arch of ['x64','ia32']){
  const envelope=JSON.parse(await feed(arch==='x64'?'latest.json':'latest-ia32.json'));
  const info=verifyRelease(envelope,undefined,arch),file=info.files[0];
  const raw=JSON.parse(Buffer.from(envelope.payload,'base64')).files[0];
  assert.match(raw.sha256,/^[0-9a-f]{64}$/,arch+' 桌面安装程序缺少完整性信息');
  artifact('v'+info.version,file.url,file.size,'sha512',file.sha512,'base64',raw.sha256);
}
const pins=new URL('./published-extensions/',import.meta.url);
for(const file of await fs.readdir(pins)){
  if(!/^\d+\.\d+\.\d+\.json$/.test(file))continue;
  const {archives}=JSON.parse(await fs.readFile(new URL(file,pins),'utf8'));
  for(const {name,size,sha256} of Object.values(archives)){
    artifact('v'+file.slice(0,-5),name,size,'sha256',sha256);
  }
}
const community=updateManifest(JSON.parse(await feed('community-update.json')));
artifact('v'+community.version,community.file.url,community.file.size,'sha512',community.file.sha512);
let certificate;
for(const name of [legacyFclFeed,androidFeed]){
  const raw=await feed(name),info=readAndroidFeed(raw);
  certificate=new X509Certificate(Buffer.from(JSON.parse(raw).certificate,'base64'));
  for(const abi of supportedAbis){
    const id=info.build?info.version+'-build.'+info.build:info.version;
    const asset=info.assets[abi];artifact(info.tag??'v'+info.version,apkName({id},abi),asset.size,'sha256',asset.sha256);
  }
}
for(const name of ['android-latest.json','game-runtime-latest.json']){
  const info=readLegacyAndroidFeed(await feed(name),certificate);
  payloads.push({url:info.url,size:info.size,algorithm:'sha256',digest:info.sha256,encoding:'hex'});
}
for(let i=0;i<payloads.length;i+=2)await Promise.all(payloads.slice(i,i+2).map(checkAsset));
console.log('7 份签名清单通过，已检查 '+payloads.length+' 个发布附件。');
