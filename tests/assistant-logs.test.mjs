import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {createAssistantLogReader} from '../engine/assistant-logs.mjs';
import {logAccess} from '../engine/assistant-log-access.mjs';
import {createServices} from '../packages/engine/core/services.mjs';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-ai-logs-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const home=path.join(root,'profile'),gameRoot=path.join(root,'game');
  const id='private-world-name',instanceDir=path.join(gameRoot,'versions',id);
  const c={gameRoot,instance:{id,isolated:true},privateValues:[id,'MyPrivateAccount']};
  let calls=0;
  const reader=createAssistantLogReader({home,context:async()=>{calls++;return c;}});
  async function put(dir,name,text){const file=path.join(dir,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);return file;}
  return {root,home,c,id,instanceDir,put,reader,scope:{mode:'instance',id},calls:()=>calls};
}

test('explicit sources include active and rotated game, HXZUP, crash, mod and launcher diagnostics without probing private stores',async t=>{
  const f=await fixture(t),{instanceDir,put,c,home,reader,scope,id}=f;
  c.task={key:'ring',modified:3,lines:['当前输出']};
  c.failed={key:'fail',id,root:c.gameRoot,modified:4,lines:['下载阶段失败']};
  c.crash={id,created:22,log:'游戏进程部分',summary:'java.lang.LinkageError'};
  c.update={phase:'已是最新版本',percent:100,version:'0.10.1'};
  await Promise.all(Object.entries({'logs/latest.log':'main','logs/debug-2.log.gz':gzipSync('旧调试信息\n'),
    'logs/2026-12-01-3.log.gz':gzipSync('旧会话'), 'logs/kubejs/client.log':'脚本错误',
    'updater/.updater/update.log':'NO UPDATE','updater/.updater/update.previous.log':'回退到备用来源',
    'crash-reports/crash-2026-12-01_12.13.14-client.txt':'Description: Rendering screen',
    'hs_err_pid123.log':'SIGSEGV','logs/telemetry/accounts.log':'hidden','logs/access.log':'hidden','accounts.db':'hidden'
  }).map(([name,text])=>put(instanceDir,name,text)));
  await put(home,'assistant.vault.json','private');
  await put(home,'error-outbox.json',JSON.stringify([
    {message:'should be included',context:{instance:id,action:'private action'},token:'unrelated record secret'},
    {message:'should be excluded',context:{instance:'other'}}]));
  assert.equal(f.calls(),0);
  const sources=await reader.list(scope);
  assert.equal(sources.length,13);
  assert.ok(sources.every((s,i)=>i===0||s.updated<=sources[i-1].updated));
  assert.ok(!JSON.stringify(sources).includes(id)&&!JSON.stringify(sources).includes(f.root));
  const get=label=>sources.find(r=>r.label===label);
  assert.match((await reader.page(scope,get('待上报的启动器错误').id)).text,/should be included/);
  assert.doesNotMatch((await reader.page(scope,get('待上报的启动器错误').id)).text,/excluded|private action|unrelated/);
  assert.match((await reader.page(scope,get('debug-2.log.gz').id)).text,/旧调试信息/);
  const crashScope={mode:'crash',id,created:22};
  const crash=(await reader.list(crashScope)).find(s=>s.currentCrash);
  assert.match((await reader.page(crashScope,crash.id)).text,/LinkageError/);
  await assert.rejects(reader.list({...crashScope,created:21}));
  await assert.rejects(reader.page(scope,crash.id));
  assert.equal(sources.some(s=>s.currentCrash),false);
});

test('byte pagination keeps complete lines across UTF-8, scrubs chat, addresses, paths, identities and multiline credentials on every page',async t=>{
  const {c,scope,instanceDir,reader,put}=await fixture(t);
  const messages=Array.from({length:2400},(_,n)=>'[09:15:13] [main/INFO] 启动第 '+n+' 步');
  messages.splice(1100,0,'[09:15:14] [main/INFO] Authorization: Bearer','PrivateValueSplitAcrossLines',
    '[09:15:14] [main/INFO] [CHAT] <Q> ChatSecret','unmarked continuation of ChatSecret',
    '-----BEGIN PRIVATE KEY-----','privateKeyMaterial','-----END PRIVATE KEY-----',
    '[09:15:14] [main/ERROR] Cannot read C:\\Users\\PrivateName\\folder with spaces\\file',
    '[09:15:14] [main/INFO] MyPrivateAccount requested https://user:pass@example.com/?session=sometoken',
    '[23十一月2026 12:15:05.120] [Render thread/INFO] [CHAT] <Q> ChatSecret',
    '[23十一月2026 12:15:05.121] [Render thread/ERROR] ActualNeoForgeFailure',
    '[09:15:14] [main/WARN] 192.168.0.42 2001:db8::ff00:42:8329 a@b.org');
  await put(instanceDir,'logs/latest.log',messages.join('\n'));
  const [row]=await reader.list(scope);
  let p=await reader.page(scope,row.id),joined=p.text,total=p.total,seen=1;
  assert.equal(total,p.end);
  while(p.nextCursor){
    const previous=await reader.page(scope,row.id,p.nextCursor);
    assert.equal(previous.end,p.start);assert.equal(previous.total,total);
    assert.equal(previous.end-previous.start,Buffer.byteLength(previous.text));
    joined=previous.text+joined;p=previous;seen++;
  }
  assert.ok(seen>4);assert.equal(Buffer.byteLength(joined),total);assert.equal(p.start,0);
  assert.match(joined,/启动第 0 步/);assert.match(joined,/启动第 2399 步/);
  assert.match(joined,/ActualNeoForgeFailure/);
  assert.doesNotMatch(joined,/PrivateValue|ChatSecret|privateKeyMaterial|PrivateName|folder with|MyPrivateAccount|example\.com|192\.168|ff00|a@b\.org/);
  const {nextCursor}=await reader.page(scope,row.id);
  await put(instanceDir,'logs/latest.log','updated');
  await assert.rejects(reader.page(scope,row.id,nextCursor));
  await assert.rejects(reader.page(scope,row.id,'12.1200.forced'));
  assert.ok(c.instance);
});

test('shared and isolated scopes, file and directory links, renamed files, cancellation and broken archives are bounded',async t=>{
  const {root,home,instanceDir,c,put,scope,reader}=await fixture(t);
  const foreign=await put(root,'outside/latest.log','PRIVATE FILE');
  await fs.mkdir(path.join(instanceDir,'logs'),{recursive:true});
  await fs.link(foreign,path.join(instanceDir,'logs','debug.log'));
  await fs.symlink(path.dirname(foreign),path.join(instanceDir,'crash-reports'),process.platform==='win32'?'junction':'dir');
  await put(path.dirname(foreign),'crash-2026-12-01_12.13.14-client.txt','PRIVATE CRASH');
  await put(instanceDir,'logs/latest.log','public');
  await put(home,'settings.json','private');
  const [row]=await reader.list(scope);
  assert.equal(row.label,'latest.log');
  await fs.rename(path.join(instanceDir,'logs','latest.log'),path.join(instanceDir,'logs','old'));
  await fs.link(foreign,path.join(instanceDir,'logs','latest.log'));
  await assert.rejects(reader.page(scope,row.id));
  await assert.rejects(reader.page(scope,'../private'));
  await assert.rejects(reader.list({mode:'instance',id:'../secret'}));
  c.instance.isolated=false;
  await put(c.gameRoot,'logs/latest.log','shared data');
  const [shared]=await reader.list(scope);assert.equal(shared.scope,'shared');
  await assert.rejects(reader.page(scope,shared.id,undefined,{signal:AbortSignal.abort()}));
  await put(c.gameRoot,'logs/debug-7.log.gz','broken archive');
  const broken=(await reader.list(scope)).find(s=>s.compressed);
  await assert.rejects(reader.page(scope,broken.id),/已损坏/);
  await assert.rejects(reader.list({mode:'instance',id:'other-instance'}));
});

test('the renderer only receives explicit source and page fields, redacted content, and opaque tickets',async()=>{
  const hidden={file:'private/path',currentCrash:true,privateMetadata:'test secret'},reader={
    list:async()=>[{...hidden,id:'opaque',kind:'crash',label:'current crash',scope:'instance',updated:1,size:99,compressed:false}],
    page:async()=>({...hidden,text:'myKey',start:0,end:5,total:5,truncated:false,nextCursor:'opaque cursor'}),
    clear(){this.cleared=true;}
  };
  const access=logAccess(reader,Date.now),scope={mode:'guide'};
  await assert.rejects(access.list(scope,false));
  assert.deepEqual(Object.keys((await access.list(scope,true)).sources[0]).sort(),['id','kind','label','scope','updated','size','compressed'].sort());
  const page=await access.page({...scope,sourceId:'opaque'},true,'myKey');
  assert.deepEqual(Object.keys(page).sort(),['text','start','end','total','truncated','nextCursor','pageToken'].sort());
  assert.equal(page.text,'[凭据已隐藏]');access.clear();assert.equal(reader.cleared,true);
});

test('a failed add-on request made through normal services records the actual failure and instance, scoped by task generation',async t=>{
  const f=await fixture(t);
  await f.put(f.home,'settings.json',JSON.stringify({gameRoot:f.c.gameRoot,autoReportErrors:false,selectedInstance:f.id}));
  await f.put(f.instanceDir,f.id+'.json','{}');
  const service=await createServices({data:f.home,resources:f.home,initialRoot:async()=>'',emit(){},window:()=>null,safeStorage:{isEncryptionAvailable:()=>false}});
  try{
    assert.equal((await service.assistantLogContext(f.id)).failed,null);
    await assert.rejects(service.invoke('addons.install',{instance:f.id,kind:'bad'}),/资源项目无效/);
    const first=await service.assistantLogContext(f.id);
    assert.equal(first.task.failed,true);assert.equal(first.failed.id,f.id);
    assert.match(first.failed.failure,/资源项目无效/);
    const reader=createAssistantLogReader({home:f.home,context:id=>service.assistantLogContext(id)});
    const scope={mode:'task',taskId:first.failed.key,id:f.id};
    const rows=await reader.list(scope),fail=rows.find(row=>row.label==='最近一次任务失败');
    assert.match((await reader.page(scope,fail.id)).text,/资源项目无效/);
    await assert.rejects(service.invoke('addons.install',{instance:f.id,kind:'bad'}));
    await assert.rejects(reader.page(scope,fail.id),/任务已变化/);
  }finally{await service.dispose();}
});

test('one-pass full-text search reaches an early cause in a long archive, reuses sanitized pages and only exposes its authorized excerpt',async t=>{
  const f=await fixture(t),rows=Array.from({length:15500},(_,i)=>'[12:30:00] 游戏准备阶段 '+i);
  rows[2]='[12:30:00] Important.Only[4] early cause';
  rows[600]='[12:30:00] [CHAT] secretInPlayerChat';
  await f.put(f.instanceDir,'logs/2026-01-01-1.log.gz',gzipSync(rows.join('\n')));
  const [source]=await f.reader.list(f.scope);
  const found=await f.reader.search(f.scope,source.id,'important.only[4]');
  assert.equal(found.start,0);assert.ok(found.total-found.end>8192*6);
  assert.equal(await f.reader.search(f.scope,source.id,'Important.Only4'),null);
  assert.equal(await f.reader.search(f.scope,source.id,'secretInPlayerChat'),null);
  const last=await f.reader.page(f.scope,source.id);
  assert.equal((await f.reader.search(f.scope,source.id,'early cause',last.nextCursor)).start,0);
  await assert.rejects(f.reader.search(f.scope,source.id,'early cause',undefined,{signal:AbortSignal.abort()}));
  const access=logAccess(f.reader,Date.now),entry=await access.attach({...f.scope,logAccess:[source.id]},true);
  const result=await access.toolRead(entry,JSON.stringify({source:'L1',query:'important.only[4]'}),new Map(),new AbortController().signal,'');
  assert.match(result.message,/early cause/);
  assert.ok(result.message.slice(result.message.indexOf('\n')+1).length<=2400);
  const tooBig=await f.put(f.instanceDir,'logs/debug.log','');await fs.truncate(tooBig,256*1024**2+1);
  const large=(await f.reader.list(f.scope)).find(s=>s.label==='debug.log');
  await assert.rejects(f.reader.search(f.scope,large.id,'cause'),/超过 256 MiB/);
});

test('implicit task scope follows the failed instance instead of the currently selected instance',async t=>{
  const f=await fixture(t);
  await Promise.all([f.put(f.instanceDir,'logs/latest.log','correct failed instance'),
    f.put(path.join(f.c.gameRoot,'versions','selected-other'),'logs/latest.log','wrong selected instance')]);
  const scope={mode:'task',taskId:'generation'};
  const reader=createAssistantLogReader({home:f.home,context:async(id,s)=>{
    assert.equal(s.taskId,scope.taskId);
    return {...f.c,instance:{id:id||'selected-other',isolated:true},failed:{id:f.id,key:'generation',modified:77,lines:['failed']}};
  }});
  const row=(await reader.list(scope)).find(s=>s.label==='latest.log');
  assert.equal((await reader.page(scope,row.id)).text.trim(),'correct failed instance');
  await assert.rejects(reader.list({...scope,id:'selected-other'}),/任务已变化/);
});
