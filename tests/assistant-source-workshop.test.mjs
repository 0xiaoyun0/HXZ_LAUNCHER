import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {launcherAssistant} from '../engine/assistant.mjs';
import {cardPlugins} from '../engine/plugins.mjs';
import {createSourceTrials} from '../engine/assistant-source-trials.mjs';
import {sourceProject} from '../engine/assistant-source-project.mjs';
import {checkAccess} from '../engine/access.mjs';

const id='demo',created=1234567;
const source={kind:'sourcePatch',title:'菜单修复',slug:'menu_fix',mixins:[],files:[
  {path:'town/hxz/repair/menu_fix/ClientRepair.java',content:'package town.hxz.repair.menu_fix; public class ClientRepair {}'}]};
const card={format:'hxz-card-v2',manifest:{id:'test-travel',name:'出发前',version:'1.0.0',apiVersion:2,author:'Fixture',description:'显示选中的实例和下载入口',permissions:['home.card']},
  card:{title:'出发前',body:'我的游戏',blocks:[{type:'metric',metric:'instance',label:'本次实例'},{type:'link',label:'下载其他游戏',route:'/workshop/install'}]}};
async function fixture(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-source-author-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const calls=[],cards=cardPlugins({home,emit:()=>{}});
  const report={id,created,cwd:home,issue:{code:'render'},summary:'java.lang.IllegalStateException: fixture\n at town.test.Render.draw(Render.java:29)'};
  let response={answer:'拟一份候选修复。',actions:[source]};
  const assistant=launcherAssistant({home,now:()=>created,seal:x=>x,open:x=>x,crash:async()=>report,instance:async()=>null,
    modTarget:async()=>({cwd:home,binding:'first',platform:{minecraft:'1.21.1',loader:'neoforge'},mods:['tester 1.0']}),
    installPlugin:(bundle,check)=>cards('plugins.addGenerated',{bundle},check),request:async(_url,r)=>{
      calls.push(JSON.parse(r.body));return Response.json({choices:[{message:{content:JSON.stringify(response)}}]});
    }});
  await assistant.save({key:'local-fixture-only',endpoint:'https://fixture.invalid',model:'fixture'});
  return {assistant,cards,calls,report,reply:r=>{response=r;}};
}
test('crash source drafts bind to the real occurrence and can share the one budgeted auto diagnosis call',async t=>{
  const {assistant:a,calls,report}=await fixture(t);
  const req={mode:'modwork',id,created,includeCrash:true,question:'针对这次渲染异常拟一份源码修复'};
  await assert.rejects(a.preview(req));await a.policy({permissions:{sourceTrials:true,logs:true},limits:{maxOutput:8192}});
  const preview=await a.preview(req);assert.match(preview.text,/Render.draw/);assert.match(preview.text,/tester 1.0/);
  assert.equal(calls.length,0);const response=await a.ask(preview);
  assert.equal(response.actions[0].kind,'sourcePatch');assert.equal(calls[0].max_tokens,8192);
  const intent=await a.resolveModPlan(id,response.actions[0].planToken);assert.equal(intent.crashCreated,created);
  report.created++;await assert.rejects(a.resolveModPlan(id,response.actions[0].planToken),/变化/);
  await assert.rejects(a.preview(req),/变化/);report.created=created;
  await a.policy({permissions:{autoCrash:true,autoCrashLogs:true}});
  const automatic=await a.autoCrash({id,created});assert.equal(automatic.actions[0].kind,'sourcePatch');
  assert.equal(calls[1].max_tokens,1024);assert.equal(calls.length,2);
  assert.equal((await a.autoCrash({id,created})).status,'skipped');assert.equal(calls.length,2);
});
test('AI plugins install through the actual API 2 store, stay disabled, reject ID collisions and cannot attach logs',async t=>{
  const {assistant:a,cards,reply,calls}=await fixture(t);
  const req={mode:'pluginwork',question:'制作我的出发卡片'};
  await assert.rejects(a.preview(req));await a.policy({permissions:{authorExtensions:true}});
  await assert.rejects(a.preview({...req,pages:['x']}));reply({answer:'准备好了',plugin:card});
  async function draft(){const result=await a.ask(await a.preview(req));return a.pluginPreview(result.actions[0]);}
  const one=await draft();assert.equal(one.author,'本机 AI 助手');assert.equal(calls.length,1);
  assert.equal((await cards('plugins.list',{})).items.length,0);
  await a.pluginInstall({token:one.token});const installed=(await cards('plugins.list',{})).items[0];
  assert.equal(installed.enabled,false);assert.deepEqual(installed.card.blocks,card.card.blocks);
  await assert.rejects(a.pluginInstall({token:(await draft()).token}),/同标识/);
  const stale=await draft();await a.policy({permissions:{authorExtensions:false}});await assert.rejects(a.pluginInstall({token:stale.token}));
  await a.policy({permissions:{authorExtensions:true}});reply({answer:'',plugin:{...card,script:'invalid'}});
  assert.deepEqual((await a.ask(await a.preview(req))).actions,[]);
});
test('only a verified source trial can produce an install ticket and rechecks the actual instance before installation',async()=>{
  assert.throws(()=>checkAccess('assistant.trial.start',false));checkAccess('assistant.plugin.preview',false);
  assert.throws(()=>sourceProject({...source,files:[{path:'../ClientRepair.java',content:'test'}]}));
  let revision='one',recheck,go,verdict='inconclusive',authorized=true;
  const service=createSourceTrials({context:async()=>({id}),fingerprint:async()=>revision,authorize:async()=>{if(!authorized)throw Error('revoked');},
    installer:{async acceptTrial(input){assert.equal(input.bytes.toString(),'compiled');recheck=input.recheck;return 'verified-id';},clear(){}},
    run:async({signal,progress})=>{progress({label:'编译',status:'running'});await new Promise(resolve=>{go=resolve;signal.addEventListener('abort',resolve,{once:true});});
      return {phase:verdict,message:'本机诊断',compiled:true,artifact:Buffer.from('compiled')};}});
  const options=await service.preview({id,intent:{...source,crashCreated:created}}),token=options.options[0].token,args={id,token};
  assert.equal((await service.start(args)).phase,'running');
  while(!go)await tick();go();await tick();assert.equal((await service.status(args)).installToken,undefined);
  assert.match(await service.revision({...args,created},true),/本机诊断/);
  assert.doesNotMatch(await service.revision({...args,created},false),/本机诊断/);
  await assert.rejects(service.revision({...args,created:12},true));
  verdict='passed';go=null;await service.start(args);while(!go)await tick();go();await tick();
  assert.equal((await service.status(args)).installToken,'s:verified-id');
  revision='two';await assert.rejects(recheck(),/已改变/);
  authorized=false;await assert.rejects(service.status(args));authorized=true;
  service.clear();await assert.rejects(service.status(args));await assert.rejects(recheck());
});
