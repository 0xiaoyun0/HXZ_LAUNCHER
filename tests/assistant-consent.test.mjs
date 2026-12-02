import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {launcherAssistant} from '../engine/assistant.mjs';

const account={endpoint:'https://fixture.invalid/v1',model:'test-model',key:'fixture-only-key'};
const guide={mode:'guide',topic:'mods'};
const defaults={autoCrash:false,logs:false,autoCrashLogs:false,repairs:true,manageMods:false,clientPatches:false,sourceTrials:false,authorExtensions:false};
const result=(message,usage={prompt_tokens:20,completion_tokens:4})=>Response.json({choices:[{message}],usage});
const toolCall=(source,extra={})=>({id:'call-'+source,type:'function',function:{name:'read_diagnostic_log',arguments:JSON.stringify({source,...extra})}});
function gate(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
async function fixture(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-assistant-consent-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const clock={now:new Date(2026,10,10,11).getTime()};
  const first={id:'fixture-instance',sessionKey:'session-1',created:clock.now,code:1,issue:{code:'unknown'}};
  const f={report:first,calls:[],pages:[],lists:[],complete:()=>result({content:'模拟建议'})};
  const sources=[{id:'crash-file',kind:'crash',label:'本次崩溃报告',scope:'instance',currentCrash:true},
    {id:'unrelated',kind:'game',label:'旧会话日志',scope:'shared'}];
  const options={home,now:()=>clock.now,seal:buffer=>buffer,open:buffer=>buffer,
    crash:async()=>{await f.beforeCrash?.();return f.report;},instance:async id=>({instance:id,name:'示例实例',checks:[],risks:[]}),
    task:async()=>f.task,
    logReader:{
      async list(scope){f.lists.push(scope);return sources;},
      async page(scope,id,cursor){f.pages.push({scope,id,cursor});return {text:id==='crash-file'?
        'CURRENT-DIAGNOSTIC '+account.key:'UNRELATED-HISTORY',start:cursor?0:150,end:cursor?150:300,total:300,
        nextCursor:cursor?undefined:'earlier',truncated:false};}
    },
    request:async(url,init)=>{const body=JSON.parse(init.body);f.calls.push(body);return f.complete(body,init.signal);}
  };
  return Object.assign(f,{api:launcherAssistant(options),restart:()=>launcherAssistant(options),home,clock,
    identity:()=>({id:f.report.id,created:f.report.created}),
    nextReport:()=>{clock.now+=1000;f.report={...f.report,created:clock.now,sessionKey:'session-'+clock.now};}});
}

test('automatic crash analysis requires the current crash, credentials and prior consent; a second worker cannot send it twice',async t=>{
  const f=await fixture(t),{api}=f;
  assert.deepEqual((await api.status()).permissions,defaults);
  assert.deepEqual((await api.status()).limits,{dailyAuto:3,maxOutput:512});
  await assert.rejects(api.logs(guide));
  await api.policy({permissions:{autoCrash:true}});
  assert.equal((await api.autoCrash(f.identity())).status,'skipped');
  await api.policy({permissions:{autoCrash:false}});
  await api.save(account);
  assert.equal((await api.autoCrash(f.identity())).status,'skipped');
  assert.equal(f.calls.length,0);
  await api.policy({permissions:{autoCrash:true},limits:{dailyAuto:1,maxOutput:256}});
  assert.equal((await api.autoCrash({...f.identity(),created:f.report.created-100})).status,'skipped');
  const both=await Promise.all([api.autoCrash(f.identity()),f.restart().autoCrash(f.identity())]);
  assert.deepEqual(both.map(v=>v.status).sort(),['done','skipped']);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].max_tokens,256);assert.equal(f.calls[0].tools,undefined);
  assert.equal(f.pages.length,0);
  f.nextReport();
  assert.equal((await f.restart().autoCrash(f.identity())).status,'skipped');assert.equal(f.calls.length,1);
  f.clock.now+=24*3600000;f.nextReport();
  assert.equal((await f.restart().autoCrash(f.identity())).status,'done');assert.equal(f.calls.length,2);
});

test('an older local policy adopts newly added defaults while keeping unrecognised data when saving a supported preference',async t=>{
  const f=await fixture(t),file=path.join(f.home,'assistant-policy.json');
  const prior={permissions:{logs:true,olderScope:{source:'custom'}},limits:{dailyAuto:1,olderLimit:25},playerNotes:['keep']};
  await fs.writeFile(file,JSON.stringify(prior));
  const before=await f.api.status();
  assert.deepEqual(before.permissions,{...defaults,logs:true});assert.deepEqual(before.limits,{dailyAuto:1,maxOutput:512});
  await f.api.policy({permissions:{repairs:false},limits:{maxOutput:1024}});
  const written=JSON.parse(await fs.readFile(file,'utf8'));
  assert.deepEqual(written.playerNotes,prior.playerNotes);assert.deepEqual(written.permissions.olderScope,prior.permissions.olderScope);
  assert.equal(written.limits.olderLimit,25);assert.equal(written.permissions.logs,true);assert.equal(written.limits.dailyAuto,1);
  const persisted=await f.restart().status();assert.equal(persisted.permissions.repairs,false);assert.equal(persisted.limits.maxOutput,1024);
  const bytes=await fs.readFile(file);
  await assert.rejects(f.api.policy({permissions:{invalidFlag:true}}));
  assert.deepEqual(await fs.readFile(file),bytes);
});

test('failed-task previews use the matching failure categories and withhold free-form paths, identity, tokens and unrelated text',async t=>{
  const f=await fixture(t);
  const privateValue='only-in-original-fixture';
  f.task={key:'task-abc',failed:true,phase:'下载 / 校验 '+privateValue,
    failure:'checksum mismatch; ECONNRESET; C:\\Users\\'+privateValue+'\\game; '+privateValue+'@example.invalid',
    instance:privateValue,command:'--token '+privateValue};
  const preview=await f.api.preview({mode:'task',taskId:'task-abc'});
  assert.match(preview.text,/下载/);assert.match(preview.text,/文件校验失败/);assert.match(preview.text,/连接被重置/);
  assert.ok(!preview.text.includes(privateValue));assert.ok(!preview.text.includes('task-abc'));
  assert.equal((await f.api.preview({mode:'task'})).text,preview.text);assert.equal(f.calls.length,0);
  await assert.rejects(f.api.preview({mode:'task',taskId:'older'}),/失败任务/);
  f.task={failed:false,key:'task-abc'};await assert.rejects(f.api.preview({mode:'task',taskId:'task-abc'}),/失败任务/);
});

test('a failed automated request is recorded before contacting the model; manual diagnosis still works',async t=>{
  const f=await fixture(t);await f.api.save(account);await f.api.policy({permissions:{autoCrash:true}});
  f.complete=()=>new Response('fixture provider unavailable',{status:503});
  const [first]=await Promise.allSettled([f.api.autoCrash(f.identity())]);
  assert.ok(first.status==='rejected'||first.value.status==='skipped');
  assert.equal(f.calls.length,1);
  const afterRestart=f.restart();assert.equal((await afterRestart.autoCrash(f.identity())).status,'skipped');
  assert.equal(f.calls.length,1);
  f.complete=()=>result({content:'手动诊断'});
  const preview=await afterRestart.preview({mode:'crash',...f.identity()});
  const reply=await afterRestart.ask({ticket:preview.ticket});
  assert.equal(reply.answer,'手动诊断');assert.equal(f.calls.length,2);
});

test('cancelling the in-flight crash analysis stops the network operation and refocusing does not restart it', {timeout:10000},async t=>{
  const f=await fixture(t),started=gate();
  await f.api.save(account);await f.api.policy({permissions:{autoCrash:true}});
  f.complete=async(body,signal)=>{
    started.resolve();
    await new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});});
  };
  const attempt=Promise.allSettled([f.api.autoCrash(f.identity())]);
  await started.promise;await f.api.cancelAuto(f.identity());
  const [answer]=await attempt;
  assert.ok(answer.status==='rejected'||answer.value.status==='skipped');
  assert.equal((await f.api.autoCrash(f.identity())).status,'skipped');assert.equal(f.calls.length,1);
});

test('automatic log consent allows one related crash excerpt in a single request and is removed on service change',async t=>{
  const f=await fixture(t);await f.api.save(account);
  let status=await f.api.policy({permissions:{autoCrash:true,autoCrashLogs:true}});
  assert.equal(status.permissions.autoCrashLogs,false);
  await f.api.policy({permissions:{logs:true,autoCrashLogs:true},limits:{maxOutput:1024}});
  assert.equal((await f.api.autoCrash(f.identity())).status,'done');
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].max_tokens,1024);assert.equal(f.calls[0].tools,undefined);
  assert.equal(f.pages.length,1);assert.equal(f.pages[0].id,'crash-file');
  const sent=JSON.stringify(f.calls[0].messages);
  assert.match(sent,/CURRENT-DIAGNOSTIC/);assert.ok(!sent.includes(account.key));assert.doesNotMatch(sent,/UNRELATED-HISTORY/);
  status=await f.api.save({...account,endpoint:'https://other-fixture.invalid/v1',key:'other-test-key'});
  assert.equal(status.permissions.autoCrash,false);assert.equal(status.permissions.autoCrashLogs,false);
  f.nextReport();assert.equal((await f.api.autoCrash(f.identity())).status,'skipped');assert.equal(f.calls.length,1);
});

test('revoking automatic consent while a foreground crash is being inspected prevents dispatch', {timeout:10000},async t=>{
  const f=await fixture(t),started=gate(),release=gate();
  await f.api.save(account);await f.api.policy({permissions:{autoCrash:true}});
  f.beforeCrash=()=>{started.resolve();return release.promise;};
  const attempt=Promise.allSettled([f.api.autoCrash(f.identity())]);
  await started.promise;await f.api.policy({permissions:{autoCrash:false}});release.resolve();
  const [outcome]=await attempt;assert.ok(outcome.status==='rejected'||outcome.value.status==='skipped');
  assert.equal(f.calls.length,0);
});

test('manual model tools read only granted sources with a three-request budget and report actual usage',async t=>{
  const f=await fixture(t);await f.api.save(account);await f.api.policy({permissions:{logs:true},limits:{maxOutput:256}});
  assert.equal((await f.api.logs(guide)).sources.length,2);assert.equal(f.pages.length,0);
  const view=await f.api.preview({...guide,logAccess:['crash-file']});
  assert.equal(f.pages.length,0);assert.equal(f.calls.length,0);
  assert.deepEqual(view.logScope,{count:1,labels:['本次崩溃报告']});
  f.complete=()=>{
    if(f.calls.length===1)return result({tool_calls:[toolCall('L2'),toolCall('L1')]});
    if(f.calls.length===2)return result({tool_calls:[toolCall('L1',{earlier:true})]});
    return result({content:'完成'});
  };
  const answer=await f.api.ask({ticket:view.ticket});
  assert.equal(answer.answer,'完成');assert.deepEqual(answer.usage,{input:60,output:12,calls:3});
  assert.deepEqual(f.pages.map(p=>[p.id,p.cursor]),[['crash-file',undefined],['crash-file','earlier']]);
  assert.deepEqual(answer.reads.map(r=>[r.label,r.start,r.end,r.total]),[['本次崩溃报告',150,300,300],['本次崩溃报告',0,150,300]]);
  assert.ok(f.calls.every(c=>c.max_tokens===256));assert.equal(f.calls.at(-1).tools,undefined);
  for(const body of f.calls){const sent=JSON.stringify(body.messages);assert.doesNotMatch(sent,/UNRELATED-HISTORY/);assert.ok(!sent.includes(account.key));}
});

test('without source grants a manual attachment stays within its preview, and the provider cannot force another model call',async t=>{
  const f=await fixture(t);await f.api.save(account);await f.api.policy({permissions:{logs:true}});
  const page=await f.api.logPage({...guide,sourceId:'crash-file'});
  const preview=await f.api.preview({...guide,pages:[page.pageToken]});
  assert.match(preview.text,/CURRENT-DIAGNOSTIC/);assert.equal(preview.logScope,undefined);
  f.complete=()=>result({tool_calls:[toolCall('L1')]});
  await assert.rejects(f.api.ask({ticket:preview.ticket}));
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].tools,undefined);assert.equal(f.pages.length,1);
  const separate=await f.api.preview({...guide,logAccess:['crash-file']});
  await assert.rejects(f.api.ask({ticket:separate.ticket}));
  assert.equal(f.calls.length,4);assert.equal(f.calls.at(-1).tools,undefined);assert.equal(f.pages.length,3);
});
