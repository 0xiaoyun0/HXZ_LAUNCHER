import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {launcherAssistant} from '../engine/assistant.mjs';
import {createModWorkshop} from '../engine/assistant-mod-workshop.mjs';

async function fixture(t,loader='fabric'){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-plan-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const id='私人实例',cwd=path.join(home,'world'),question='安装 Sodium，移除旧版本';
  let binding='original',time=100,packet={answer:'请核对版本。',actions:[{kind:'add',query:'Sodium'},{kind:'remove',query:'Sodium 0.5'}]};
  const calls=[],ops=[];
  const assistant=launcherAssistant({home,seal:value=>value,open:value=>value,now:()=>time,
    crash:async()=>({id,cwd,created:45,code:1,issue:{code:'missing-dependency'},summary:'java.lang.IllegalStateException'}),
    modTarget:async (value,inventory,resourceQuestion)=>{assert.equal(value,id);return {binding,cwd,
      platform:{minecraft:'1.21.1',loader,loaderVersion:loader==='fabric'?'0.16.10':'21.1.250'},mods:['sodium 0.5'],
      evidence:resourceQuestion?['item.fixture.cup · 旧杯子']:[]};},
    request:async(url,init)=>{calls.push(JSON.parse(init.body));return Response.json({choices:[{message:{content:typeof packet==='string'?packet:JSON.stringify(packet)}}],usage:{prompt_tokens:48,completion_tokens:26}});}
  });
  await assistant.save({endpoint:'https://model.example/v1',model:'fixture',key:'local-only-fixture'});
  const actionEngine=kind=>({
    async options(input){ops.push(['search',kind,input]);return {message:'请选择',options:[{token:'abc1',title:'候选',detail:'版本'}]};},
    async apply(input){ops.push(['apply',kind,input]);return {message:'完成',undoToken:'abc2'};},
    async undo(input){ops.push(['undo',kind,input]);return {message:'恢复'};}
  });
  const mods=actionEngine('mod'),patches=actionEngine('patch');
  const shop=createModWorkshop({assistant,mods,patches:{...patches,preview:patches.options}});
  const input={mode:'modwork',id,question};
  return {assistant,shop,id,input,calls,ops,setBinding:v=>binding=v,setTime:v=>time=v,setPacket:v=>packet=v,
    async plan(){return assistant.ask(await assistant.preview(input));}};
}

test('planning is opt-in, sends the exact reviewed facts once, and leaves separately confirmed changes to their issuer',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.assistant.preview(f.input),/开启/);
  await f.assistant.policy({permissions:{manageMods:true}});
  const view=await f.assistant.preview({...f.input,includeCrash:true});
  assert.equal(f.calls.length,0);assert.match(view.text,/java.lang.IllegalStateException/);assert.match(view.text,/sodium 0.5/);
  assert.ok(!view.text.includes(f.id));assert.ok(!view.text.includes('local-only-fixture'));
  const response=await f.assistant.ask(view);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].messages[1].content,view.text);
  assert.equal(f.calls[0].tools,undefined);assert.equal(f.calls[0].max_tokens,512);
  assert.deepEqual(response.actions.map(a=>a.kind),['add','remove']);assert.equal(f.ops.length,0);
  const {planToken}=response.actions[0];
  await assert.rejects(f.shop.options({id:'另一实例',planToken}),/其他实例/);
  const {options}=await f.shop.options({id:f.id,planToken});
  assert.equal(f.ops.length,1);assert.deepEqual(f.ops[0][2].intent,{kind:'add',query:'Sodium'});
  const result=await f.shop.apply({id:f.id,token:options[0].token});
  assert.equal(f.ops[1][0],'apply');
  await f.shop.undo({id:f.id,token:result.undoToken});assert.equal(f.ops[2][0],'undo');
  f.setBinding('different-root');
  await assert.rejects(f.shop.options({id:f.id,planToken}),/变化/);
  const stale=await f.assistant.preview(f.input);f.setBinding('yet-another');
  await assert.rejects(f.assistant.ask(stale),/重新预览/);assert.equal(f.calls.length,1);
});

test('only a relevant request with client repair permission attaches local resource evidence; crashes require a separate choice',async t=>{
  const f=await fixture(t),request={...f.input,question:'修正 fixture 物品的中文名称'};
  await f.assistant.policy({permissions:{manageMods:true}});
  assert.doesNotMatch((await f.assistant.preview(request)).text,/旧杯子|IllegalStateException/);
  await f.assistant.policy({permissions:{clientPatches:true}});
  assert.match((await f.assistant.preview(request)).text,/item.fixture.cup/);
  assert.doesNotMatch((await f.assistant.preview(f.input)).text,/旧杯子|IllegalStateException/);
  assert.equal(f.calls.length,0);
});

test('typed tooltip suggestions stay on supported clients and reject broad or ambiguous rules',async t=>{
  const edit={type:'tooltip',operation:'dedupe',item:'minecraft:iron_ingot',match:'可回收',advanced:false};
  for(const loader of ['neoforge','fabric']){
    const f=await fixture(t,loader);
    await f.assistant.policy({permissions:{clientPatches:true}});
    const ask=async change=>{
      f.setPacket({answer:'核对物品提示规则。',actions:[{kind:'patch',title:'铁锭提示去重',edits:[change]}]});
      return f.assistant.ask(await f.assistant.preview({...f.input,question:'铁锭 minecraft:iron_ingot 的提示重复了，保留第一条可回收。'}));
    };
    assert.equal((await ask(edit)).actions.length,loader==='neoforge'?1:0);
    assert.equal(f.calls[0].messages[0].content.includes('"type":"tooltip"'),loader==='neoforge');
    for(const invalid of [{...edit,item:'*'},{...edit,match:undefined},{...edit,advanced:'true'},{...edit,value:'多余的字段'}])
      assert.equal((await ask(invalid)).actions.length,0);
  }
});

test('client repair source is a previewable constrained plan; settings, expiry and malformed responses cannot authorize writes',async t=>{
  const f=await fixture(t);
  const patch={kind:'patch',title:'修正译名',edits:[{type:'translation',namespace:'example',locale:'zh_cn',key:'item.example.cup',value:'杯子'}]};
  const payload=intent=>({answer:'请选择补丁预览',actions:[intent]});
  f.setPacket(payload(patch));await f.assistant.policy({permissions:{manageMods:true}});
  assert.deepEqual((await f.plan()).actions,[]);
  await f.assistant.policy({permissions:{clientPatches:true}});
  const {actions}=await f.plan();
  assert.equal(actions[0].kind,'patch');
  assert.ok(!JSON.stringify(actions).includes('edits'));
  await assert.rejects(f.shop.options({id:f.id,intent:patch}));
  const request={id:f.id,planToken:actions[0].planToken};
  const choices=await f.shop.options(request);assert.equal(f.ops[0][1],'patch');
  const ticket=choices.options[0].token;
  await f.assistant.policy({permissions:{clientPatches:false}});
  await assert.rejects(f.shop.apply({id:f.id,token:ticket}),/允许生成/);
  await assert.rejects(f.shop.options(request),/过期/);assert.equal(f.ops.length,1);
  await f.assistant.policy({permissions:{clientPatches:true}});
  const valid=(await f.plan()).actions[0].planToken;f.setTime(601000);
  await assert.rejects(f.shop.options({id:f.id,planToken:valid}),/过期/);
  for(const invalid of [{...patch,script:'unrecognized'},{...patch,edits:[{type:'unknown'}]}, {kind:'add',query:'https://elsewhere.invalid/mod'}]){
    f.setPacket(payload(invalid));assert.deepEqual((await f.plan()).actions,[]);
  }
  f.setPacket('{"answer":"回复被截断');
  assert.equal((await f.plan()).actions.length,0);assert.equal(f.ops.length,1);
  await assert.rejects(f.shop.options({id:f.id,planToken:valid,intent:{kind:'add',query:'Sodium'}}));
  await f.shop.options({id:f.id,intent:{kind:'restore',query:''}});assert.equal(f.ops[1][1],'mod');
});
