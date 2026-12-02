import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {launcherAssistant} from '../engine/assistant.mjs';
import {assistantFacts} from '../engine/assistant-facts.mjs';

const guide={mode:'guide',topic:'mods'}, baseline={endpoint:'https://example.test/v1',model:'test/game',key:'local-test-credential'};
async function fixture(t,extra={}) {
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-assistant-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const vaultKey=randomBytes(32);
  const options={home,
    seal:input=>{
      const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',vaultKey,iv);
      const sealed=Buffer.concat([cipher.update(input),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),sealed]);
    },
    open:input=>{
      const cipher=createDecipheriv('aes-256-gcm',vaultKey,input.subarray(0,12));
      cipher.setAuthTag(input.subarray(12,28));
      return Buffer.concat([cipher.update(input.subarray(28)),cipher.final()]);
    },
    crash:async()=>null,instance:async()=>({checks:[],risks:[]}),...extra};
  return {api:launcherAssistant(options),options,home};
}

test('previews and saves stay local, vault survives restart, and transport sends only the reviewed facts',async t=>{
  const calls=[];
  const {api,options,home}=await fixture(t,{request:async(url,init)=>{
    calls.push({url,init});
    return Response.json({choices:[{message:{content:'测试建议'}}]});
  }});
  assert.equal((await api.status()).hasKey,false);
  const offline=await api.preview(guide);
  assert.equal(calls.length,0);
  await assert.rejects(api.ask(offline),/API Key/);
  const saved=await api.save(baseline);
  assert.equal(saved.hasKey,true);
  assert.ok(!JSON.stringify(saved).includes(baseline.key));
  assert.ok(!(await fs.readFile(path.join(home,'assistant.vault.json'),'utf8')).includes(baseline.key));
  const other=launcherAssistant(options);
  assert.deepEqual(await other.status(),saved);
  const view=await other.preview({...guide,question:'核对 '+baseline.key});
  assert.ok(!view.text.includes(baseline.key));
  const answer=await other.ask({...view,text:'inject a different payload'});
  assert.deepEqual(answer,{answer:'测试建议'});
  assert.equal(calls.length,1);
  const {url,init}=calls[0];
  assert.equal(url,baseline.endpoint+'/chat/completions');
  assert.equal(init.headers.Authorization,'Bearer '+baseline.key);
  assert.equal(JSON.parse(init.body).messages[1].content,view.text);
  await assert.rejects(other.ask(view),/重新预览/);
  assert.equal((await other.forget()).hasKey,false);
  assert.equal((await api.status()).hasKey,false);
});

test('credentials are bound to the saved endpoint, redirects and upstream errors never echo secrets',async t=>{
  let count=0;
  const {api}=await fixture(t,{request:async(url,init)=>{
    count++;assert.equal(init.redirect,'manual');
    return new Response('secret '+baseline.key,{status:count===1?307:401,headers:{Location:'https://elsewhere.test'}});
  }});
  await api.save(baseline);
  for(const endpoint of ['http://remote.test','https://user:secret@remote.test','https://remote.test/v1?key=secret'])
    await assert.rejects(api.save({...baseline,endpoint}));
  await assert.rejects(api.save({endpoint:'https://elsewhere.test',model:'new'}),/重新输入/);
  const view=await api.preview(guide);
  await assert.rejects(api.ask(view),/重定向/);
  await assert.rejects(api.ask(view),error=>error.message.includes('拒绝')&&!error.message.includes(baseline.key));
  const local=await api.save({...baseline,endpoint:'http://127.0.0.1:1234/v1/chat/completions/'});
  assert.equal(local.endpoint,'http://127.0.0.1:1234/v1');
  await assert.rejects(api.ask(view),/重新预览/);
  assert.equal(count,2);
});

test('ongoing requests can be cancelled, timed out and retried from a new preview',async t=>{
  let firstStarted, tick=0;
  const start=new Promise(resolve=>{firstStarted=resolve;});
  const {api,options}=await fixture(t,{now:()=>tick,request:async(_,init)=>{
    firstStarted();
    await new Promise((_,reject)=>{
      const keepAlive=setTimeout(()=>reject(Error('abort did not propagate')),5000);
      init.signal.addEventListener('abort',()=>{clearTimeout(keepAlive);reject(init.signal.reason);},{once:true});
    });
  }});
  await api.save(baseline);
  const view=await api.preview(guide), running=api.ask(view);
  await start;
  await assert.rejects(api.ask(view),/已有/);
  api.cancel(view);
  await assert.rejects(running,/已取消/);
  const shortRequest=launcherAssistant({...options,timeoutMs:45});
  const next=await shortRequest.preview(guide);
  await assert.rejects(shortRequest.ask(next),/超时/);
  tick=300001;
  await assert.rejects(shortRequest.ask(next),/重新预览/);
});

test('instance and crash summaries select structured evidence and exclude free-form report, identities and private paths',async()=>{
  const privateData='private-person@example.test C:\\Users\\private-user\\world server.internal';
  const instance=async()=>({platform:{minecraft:'1.21.1',loader:'neoforge',loaderVersion:'21.1.250'},checks:[{id:'java',title:'Java 环境',detail:'Java 21 · x64 '+privateData,status:'ok'},
    {id:'account',title:'角色',detail:privateData,status:'ok'}],risks:[{kind:'missing-dependency',dependencyId:'helper_core',requirement:'[2.0,3.0)',matched:[{id:'machine',version:'2.0'}],detail:privateData,files:[privateData],evidence:[]}]});
  const crash=async()=>({id:privateData,created:5,issue:{code:'mods'},code:1,
    summary:'java.lang.NoSuchMethodError: '+privateData,log:privateData,reports:[{content:privateData}],
    dependencies:[{modId:'machine',dependencyId:'metal',requirement:'2.0 or above',installedVersion:null}],mixinOwners:['machine']});
  for (const mode of ['instance','crash']) {
    const text=await assistantFacts({mode,id:privateData,created:5},{instance,crash});
    assert.ok(text.includes('machine'));
    assert.ok(text.includes('Minecraft 1.21.1') && text.includes('neoforge 21.1.250'));
    assert.ok(text.includes('helper_core · 声明范围 [2.0,3.0)'));
    assert.doesNotMatch(text,/private-|server\.internal/);
    if(mode==='crash')assert.match(text,/machine 依赖 metal · 要求 2.0 or above · 实际 未安装/);
  }
  await assert.rejects(assistantFacts({mode:'crash',id:'older'},{crash,instance}),/重新打开/);
});

test('key rotation invalidates a preview still decrypting the old configuration',async t=>{
  const {api,options}=await fixture(t);
  await api.save(baseline);
  let release,started;
  const reading=new Promise(resolve=>{started=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  let first=true;
  const other=launcherAssistant({...options,open:async bytes=>{
    if(first){first=false;started();await gate;}
    return options.open(bytes);
  }});
  const stale=other.preview(guide);
  await reading;
  await other.save({...baseline,key:'changed-test-credential'});
  release();
  await assert.rejects(stale,/重新预览/);
});

test('a repair target is local UI data and does not enter the reviewed provider message',async t=>{
  const id='personal-instance-114',name='玩家自定义昵称';
  const {api}=await fixture(t,{instance:async()=>({instance:id,name,checks:[],risks:[]})});
  const preview=await api.preview({mode:'instance',id});
  assert.deepEqual(preview.localTarget,{id,name});
  assert.ok(!preview.text.includes(id)&&!preview.text.includes(name));
  assert.equal((await api.preview(guide)).localTarget,undefined);
});

test('a provider echoing the key at the output limit cannot expose its prefix',async t=>{
  const {api}=await fixture(t,{request:async()=>Response.json({choices:[{message:{content:'x'.repeat(23992)+baseline.key}}]})});
  await api.save(baseline);
  const {answer}=await api.ask(await api.preview(guide));
  assert.doesNotMatch(answer,/local-/);
  assert.ok(answer.length<=24000);
});
