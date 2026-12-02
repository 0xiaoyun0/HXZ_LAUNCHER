import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {communityUpdates} from '../src/updates.mjs';

test('update settings serialize overlapping saves, retain future fields and survive a failed write',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-update-settings-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  const root=path.join(data,'.updates'),file=path.join(root,'settings.json');
  await fs.mkdir(root);await fs.writeFile(file,JSON.stringify({future:{channel:'stable'},hour:3}));
  const service=communityUpdates({data,admin(){},body:async req=>req.input,send:(res,_,value)=>{res.value=value;}});
  t.after(()=>service.close());
  async function request(input){
    const res={};await service.route({input,method:input?'POST':'GET'},res,{pathname:'/api/admin/updates'});return res.value;
  }
  const one={action:'settings',autoCheck:true,autoApply:false,hour:2};
  const two={action:'settings',autoCheck:false,autoApply:true,hour:22};
  const result=await Promise.all([request(one),request(two)]);
  assert.deepEqual(result.map(r=>r.hour),[2,22]);
  assert.deepEqual(JSON.parse(await fs.readFile(file)),{...result[1],future:{channel:'stable'}});
  await fs.mkdir(file+'.tmp');
  await assert.rejects(request(one));
  assert.deepEqual((await request()).options,result[1]);
  await fs.rmdir(file+'.tmp');
  assert.deepEqual(await request(one),result[0]);
});

test('scheduled server update checks recover from a transient outage before the next six-hour interval',async t=>{
  const envelope=JSON.parse(await fs.readFile(new URL('./fixtures/community-update-091.json',import.meta.url)));
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-update-retry-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.UTC(2026,0,1)});
  let offline=true,calls=0;
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    if(offline)throw Error('测试网络中断');
    return Response.json(envelope);
  });
  const service=communityUpdates({data,admin(){},send:(res,_,value)=>{res.value=value;}});
  t.after(()=>service.close());
  async function state(){
    const res={};await service.route({method:'GET'},res,{pathname:'/api/admin/updates'});return res.value;
  }
  await state();
  t.mock.timers.tick(60000);
  for(let i=0;i<100&&(await state()).stage!=='error';i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await state()).error,'测试网络中断');
  const failed=calls;offline=false;
  t.mock.timers.tick(5*60000);
  for(let i=0;i<100&&(await state()).stage!=='idle';i++)await new Promise(resolve=>setImmediate(resolve));
  assert.ok(calls>failed);
  assert.equal((await state()).stage,'idle');
});
