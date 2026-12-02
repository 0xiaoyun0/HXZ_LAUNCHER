import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {updates} from '../engine/updates.mjs';
import {RELEASE_ROOT} from '../packages/engine/core/update-sources.mjs';
import {assertChannelAdvance} from '../scripts/verify-update-release.mjs';

test('desktop and server publication compare against the signed platform version even on mobile-only tags',()=>{
  const file={url:'setup',size:10,sha512:'old'};
  for(const release of [{version:'0.10.0',file},{version:'0.10.0',files:[file]}]){
    const changed=structuredClone(release);(changed.file??changed.files[0]).sha512='new';
    assert.doesNotThrow(()=>assertChannelAdvance(release,structuredClone(release),'feed'));
    assert.throws(()=>assertChannelAdvance(release,changed,'feed'),/同版本/);
    assert.throws(()=>assertChannelAdvance(release,{...release,version:'0.9.2'},'feed'),/低于/);
    assert.doesNotThrow(()=>assertChannelAdvance(release,{...changed,version:'0.10.1'},'feed'));
  }
});
test('signed update retries without publishing partial bytes and verifies the installed payload before handing off',async t=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-update-third-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),data=Buffer.from('test installer bytes');
 const hash=createHash('sha256').update(data).digest('hex'),record={format:'hxz-third-update-v1',version:'0.10.1',assets:{x64:{size:data.length,sha256:hash,url:'https://files.invalid/update.exe'}}};
 let invalid=true,broken=true,busy=true;const calls=[];
 const common={home,version:'0.10.0',architecture:'x64',channel:{url:'https://feed.invalid/latest',publicKey:publicKey.export({format:'der',type:'spki'}).toString('base64')},installed:true,emit(){},launch:async v=>calls.push(v),isBusy:()=>busy,fetcher:async url=>{
   if(url.includes('feed.')){const payload=Buffer.from(JSON.stringify(record));return Response.json({payload:payload.toString('base64'),signature:sign(null,invalid?Buffer.from('different'):payload,privateKey).toString('base64')});}
   return new Response(broken?data.subarray(1):data);
 }};
 const u=updates(common);
 await assert.rejects(u.invoke('app-update.check'),/签名/);invalid=false;assert.equal((await u.invoke('app-update.check')).available,true);
 await assert.rejects(u.invoke('app-update.download'),/校验/);assert.deepEqual(await fs.readdir(path.join(home,'updates')),[]);
 broken=false;assert.equal((await u.invoke('app-update.download')).ready,true);
 const restarted=updates(common);assert.equal((await restarted.invoke('app-update.check')).ready,true);await assert.rejects(restarted.invoke('app-update.install'),/结束/);
 busy=false;await restarted.invoke('app-update.install');assert.deepEqual(calls,[{sha256:hash}]);
 await fs.writeFile(path.join(home,'updates',hash+'.exe'),'altered');await assert.rejects(restarted.invoke('app-update.install'),/下载/);
 const damaged=await restarted.invoke('app-update.status');assert.equal(damaged.ready,false);assert.equal(damaged.available,true);
 assert.equal((await restarted.invoke('app-update.download')).ready,true);await restarted.invoke('app-update.install');assert.equal(calls.length,2);
 const local=updates({...common,channel:null});assert.equal((await local.invoke('app-update.check')).managed,false);
});

test('official update can fetch the signed manifest and installer through a fallback after a direct outage',async t=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-update-fallback-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),data=Buffer.from('signed x64 installer');
 const file={url:'HXZ-Launcher-0.10.0-x64.exe',size:data.length,sha256:createHash('sha256').update(data).digest('hex'),sha512:createHash('sha512').update(data).digest('base64')};
 const payload=Buffer.from(JSON.stringify({version:'0.10.0',files:[file],releaseDate:new Date().toISOString(),releaseNotes:'test'}));
 const envelope={payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')};
 const requested=[];
 const client=updates({home,installed:true,version:'0.9.2',architecture:'x64',isBusy:()=>false,emit(){},launch(){},
   channel:{format:'legacy092',url:RELEASE_ROOT+'/latest/download/latest.json',publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64')},
   fetcher:async url=>{
     requested.push(url);if(url.startsWith(RELEASE_ROOT))throw new TypeError('offline');
     return url.endsWith('.json')?Response.json(envelope):new Response(data);
   }});
 assert.ok((await client.invoke('app-update.download')).ready);
 assert.equal(requested.filter(url=>url.startsWith(RELEASE_ROOT)).length,2);
 assert.deepEqual(await fs.readdir(path.join(home,'updates')),[file.sha256+'.exe']);
});

test('automatic checks retry after an outage, repeat after success and stop when disabled',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const payload=Buffer.from(JSON.stringify({format:'hxz-third-update-v1',version:'0.10.0'}));
 let calls=0;
 const client=updates({home:os.tmpdir(),version:'0.10.0',installed:true,architecture:'ia32',emit(){},
   channel:{url:'https://feed.invalid/latest',publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64')},
   fetcher:async()=>{if(++calls===1)throw new TypeError('offline');return Response.json({payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')});}});
 const step=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));};
 client.autoCheck(true);await step(4500);assert.equal(calls,1);
 client.autoCheck(true);await step(5*60000);assert.equal(calls,2);
 await step(6*3600000);assert.equal(calls,3);
 client.autoCheck(false);await step(6*3600000);assert.equal(calls,3);
});
