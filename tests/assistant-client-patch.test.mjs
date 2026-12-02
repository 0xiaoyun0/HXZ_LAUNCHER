import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buffer} from 'node:stream/consumers';
import {createHash} from 'node:crypto';
import yazl from 'yazl';
import yauzl from 'yauzl';
import {parse} from 'smol-toml';
import {createAssistantClientPatch,renderClientPatch} from '../engine/assistant-client-patch.mjs';
import {compileClientPatch} from '../scripts/build-client-patch.mjs';
import {optionalScreen,templateTag} from '../engine/client-patch-java.mjs';

const translation={type:'translation',namespace:'workshop_tools',locale:'zh_cn',key:'item.workshop_tools.wrench',value:'工坊扳手'};
const itemModel={type:'itemModel',namespace:'minecraft',item:'stick',texture:'minecraft:item/arrow'};
const skip={type:'skipOptionalScreen',className:optionalScreen};
const patch=(...edits)=>({kind:'patch',title:'客户端修复',edits});
const id='fixture';
async function zip(entries){
  const file=new yazl.ZipFile(),out=buffer(file.outputStream);
  for(const [k,v] of entries)file.addBuffer(Buffer.from(v),k);
  file.end();return out;
}
async function contents(file){
  const zip=await yauzl.fromBufferPromise(await fs.readFile(file),{autoClose:false}),result=new Map();
  try{for await(const entry of zip.eachEntry())result.set(entry.fileName,await buffer(await zip.openReadStreamPromise(entry)));}
  finally{zip.close();}
  return result;
}
async function fixture(t,loader='neoforge',opts={}){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-client-patch-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const gameRoot=path.join(tmp,'game'),dir=path.join(gameRoot,'versions',id),mods=path.join(dir,'mods');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,patches:[{id:'game',version:'1.21.1'},{id:loader,version:loader==='neoforge'?'21.1.250':'0.18.4'}]}));
  const settings={gameRoot,instanceSettings:{[id]:{}}},state={settings,instances:[{id}],sessions:[]};
  let allowed=true,clock=500;
  const api=createAssistantClientPatch({home:path.join(tmp,'data'),snapshot:async()=>state,lock:async(_,doIt)=>doIt(),
    authorize:async()=>{if(!allowed)throw Error('permission denied');},now:()=>clock,...opts});
  return {api,state,dir,mods,permit:v=>{allowed=v;},age:()=>{clock+=610000;},
    preview:async(...edits)=>{const v=await api.preview({id,intent:patch(...edits)});assert.equal(v.options.length,1);return v.options[0];}};
}
test('client patch preview binds exact texts, installs one resource-only NeoForge JAR and undoes only its own file',async t=>{
  const f=await fixture(t),option=await f.preview(translation,itemModel);
  await assert.rejects(fs.stat(f.mods),{code:'ENOENT'});
  option.files[0].content='changed in renderer';
  f.permit(false);await assert.rejects(f.api.apply({id,token:option.token}),/permission/);f.permit(true);
  const {undoToken,undoExpiresAt}=await f.api.apply({id,token:option.token});
  assert.equal(undoExpiresAt,500+30*60000);
  const [name]=await fs.readdir(f.mods),file=path.join(f.mods,name),entries=await contents(file);
  assert.equal(entries.size,4);
  assert.equal(JSON.parse(entries.get('assets/workshop_tools/lang/zh_cn.json'))[translation.key],translation.value);
  assert.equal(JSON.parse(entries.get('assets/minecraft/models/item/stick.json')).textures.layer0,itemModel.texture);
  const descriptor=parse(entries.get('META-INF/neoforge.mods.toml').toString());
  assert.equal(descriptor.modLoader,'lowcodefml');assert.equal(descriptor.dependencies[descriptor.mods[0].modId][1].ordering,'AFTER');
  assert.equal(JSON.parse(entries.get('pack.mcmeta')).pack.pack_format,34);
  await assert.rejects(f.api.apply({id,token:option.token}),/失效/);
  const again=await f.preview(translation,itemModel);await assert.rejects(f.api.apply({id,token:again.token}),/已存在/);
  await fs.writeFile(path.join(f.mods,'other.jar'),'player file');
  f.permit(false);await assert.rejects(f.api.undo({id,token:undoToken}),/permission/);f.permit(true);
  await f.api.undo({id,token:undoToken});assert.deepEqual(await fs.readdir(f.mods),['other.jar']);
  const recycle=path.join(f.dir,'.hxz-removed-mods'),[tag]=await fs.readdir(recycle);
  const archived=await fs.readFile(path.join(recycle,tag,'removed.jar'));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(recycle,tag,'receipt.json'),'utf8')),
    {name,state:'active',digest:createHash('sha512').update(archived).digest('hex')});
});
test('undo preserves a concurrent identical replacement and a same-inode content edit after the receipt is written',async t=>{
  for(const replace of [true,false]){
    let beforeMove;
    const f=await fixture(t,'neoforge',{authorize:async()=>{if(beforeMove)await beforeMove();}});
    const preview=await f.preview(translation),{undoToken}=await f.api.apply({id,token:preview.token});
    const [name]=await fs.readdir(f.mods),file=path.join(f.mods,name),bytes=await fs.readFile(file);
    const recycle=path.join(f.dir,'.hxz-removed-mods');
    let expected,playerIdentity;
    beforeMove=async()=>{
      const receipts=await fs.readdir(recycle).catch(()=>[]);
      if(!receipts.length)return;
      assert.equal(JSON.parse(await fs.readFile(path.join(recycle,receipts[0],'receipt.json'))).name,name);
      expected=Buffer.from(bytes);
      if(replace)await fs.rename(file,path.join(f.dir,'previous.jar'));
      else expected[0]^=0xff;
      await fs.writeFile(file,expected);
      playerIdentity=(await fs.lstat(file)).ino;
    };
    await assert.rejects(f.api.undo({id,token:undoToken}),/已放回原处/);
    assert.deepEqual(await fs.readFile(file),expected);
    assert.equal((await fs.lstat(file)).ino,playerIdentity);
    assert.deepEqual(await fs.readdir(recycle),[]);
  }
});
test('shared, running, expired, conflicting, changed and unknown inputs do not mutate the instance',async t=>{
  const f=await fixture(t);
  f.state.settings.instanceSettings[id].isolated=false;await assert.rejects(f.preview(translation),/隔离/);
  f.state.settings.instanceSettings[id].isolated=true;
  const option=await f.preview(translation);
  f.state.sessions=[{instance:id,root:f.state.settings.gameRoot}];await assert.rejects(f.api.apply({id,token:option.token}),/关闭/);
  f.state.sessions=[];f.age();await assert.rejects(f.api.apply({id,token:option.token}),/失效/);
  const next=await f.preview(translation),{undoToken}=await f.api.apply({id,token:next.token});
  const [name]=await fs.readdir(f.mods);await fs.writeFile(path.join(f.mods,name),'modified by player');
  await assert.rejects(f.api.undo({id,token:undoToken}),/改动/);
  assert.equal(await fs.readFile(path.join(f.mods,name),'utf8'),'modified by player');
  for(const edit of [null,{...itemModel,item:'../../models'},{...itemModel,item:'folder/COM1'},
    {...translation,source:'code'},{...translation,locale:'../../'},{...translation,value:'a\nb'},
    {type:'java',code:'class Test {}'},{...skip,className:'net.minecraft.client.gui.screens.PauseScreen'}])
    await assert.rejects(f.preview(edit));
  await assert.rejects(f.preview(translation,translation),/一次/);
  await assert.rejects(f.preview(skip),/模板|未匹配/);
});
test('Fabric patches specify the physical client and require Fabric resource loader',async t=>{
  const f=await fixture(t,'fabric'),option=await f.preview(translation);
  await assert.rejects(f.api.apply({id,token:option.token}),/缺少必需模组/);
  await fs.mkdir(f.mods);
  await fs.writeFile(path.join(f.mods,'resources.jar'),await zip([['fabric.mod.json',JSON.stringify({schemaVersion:1,id:'fabric-resource-loader-v0',version:'1.0.0'})]]));
  await f.api.apply({id,token:option.token});
  const name=(await fs.readdir(f.mods)).find(n=>n.startsWith('hxz-client-'));
  const entries=await contents(path.join(f.mods,name)),meta=JSON.parse(entries.get('fabric.mod.json'));
  assert.equal(meta.environment,'client');assert.equal(meta.depends['fabric-resource-loader-v0'],'*');
  assert.equal(entries.has('META-INF/neoforge.mods.toml'),false);
  await assert.rejects(f.preview(skip),/NeoForge/);
  assert.throws(()=>renderClientPatch(patch(translation),{minecraft:'1.21.4',loader:'fabric'}),/1.21.1/);
});
test('the executable repair only packages the trusted client Mixin and is gated on a matching installed configuration',async t=>{
  const template=await compileClientPatch(),f=await fixture(t,'neoforge',{template});
  await assert.rejects(f.preview(skip),/未匹配/);
  const lib=await zip([['META-INF/neoforge.mods.toml','[[mods]]\nmodId="xaerolib"\nversion="1.1.15"']]);
  await fs.mkdir(f.mods);
  await fs.writeFile(path.join(f.mods,'map.jar'),await zip([
    ['META-INF/neoforge.mods.toml','[[mods]]\nmodId="xaerominimap"\nversion="25.3.13"'],
    ['META-INF/jarjar/metadata.json',JSON.stringify({jars:[{identifier:{group:'xaero.lib',artifact:'xaerolib-neoforge-1.21.1'},version:{artifactVersion:'1.1.15'},path:'META-INF/jarjar/lib.jar'}]})],
    ['META-INF/jarjar/lib.jar',lib]
  ]));
  const option=await f.preview(skip),config=path.join(f.dir,'config/xaero/minimap/client.cfg');
  await fs.mkdir(path.dirname(config),{recursive:true});await fs.writeFile(config,'update_notifications=false');
  await assert.rejects(f.api.apply({id,token:option.token}),/未匹配/);
  await fs.writeFile(config,'update_notifications=true');await f.api.apply({id,token:option.token});
  const name=(await fs.readdir(f.mods)).find(n=>n.startsWith('hxz-client-')),entries=await contents(path.join(f.mods,name));
  const cls=[...entries.keys()].filter(k=>k.endsWith('.class'));assert.equal(cls.length,1);
  const source=entries.get('META-INF/hxz-source/'+cls[0].replace('.class','.java')).toString();
  assert.match(source,/screen instanceof TitleScreen && next != null/);
  assert.ok(source.includes(optionalScreen));assert.doesNotMatch(source,/d41d8cd98f00b204/);
  assert.equal(entries.get(cls[0]).readUInt32BE(0),0xcafebabe);
  assert.equal(entries.get(cls[0]).includes(Buffer.from(templateTag)),false);
  const mixin=JSON.parse(entries.get([...entries.keys()].find(k=>k.endsWith('mixins.json'))));
  assert.deepEqual(mixin.client,['SkipOptionalScreen']);assert.equal(mixin.mixins,undefined);
});
test('tooltip rules package a physical-client subscriber and isolate model-authored conditions as reviewed data',async t=>{
  const template=await compileClientPatch(),f=await fixture(t,'neoforge',{template});
  const base={type:'tooltip',item:'workshop_tools:wrench'};
  const replace={...base,operation:'replace',match:'wrench.mode',value:'当前模式'};
  const append={...base,operation:'append',value:'按 Shift 切换',advanced:true};
  const dedupe={...base,operation:'dedupe',match:'配置完成'};
  const option=await f.preview(translation,replace,append,dedupe);
  const rules=option.files.find(e=>e.path.endsWith('/tooltip-rules.json'));
  assert.deepEqual(JSON.parse(rules.content),[replace,append,dedupe].map(({type,...rule})=>rule));
  replace.value='changed after preview';
  const {undoToken}=await f.api.apply({id,token:option.token});
  const [name]=await fs.readdir(f.mods),entries=await contents(path.join(f.mods,name));
  assert.equal(entries.get(rules.path).toString(),rules.content);
  const descriptor=parse(entries.get('META-INF/neoforge.mods.toml').toString());
  assert.equal(descriptor.modLoader,'javafml');
  const sources=[...entries].filter(([k])=>k.endsWith('TooltipRules.java'));
  assert.equal(sources.length,1);
  const source=sources[0][1].toString(),binary=entries.get([...entries.keys()].find(k=>k.endsWith('TooltipRules.class')));
  assert.ok(source.includes('@Mod(value = "'+descriptor.mods[0].modId+'", dist = Dist.CLIENT)'));
  assert.ok(source.includes('@EventBusSubscriber(modid = "'+descriptor.mods[0].modId+'", value = Dist.CLIENT)'));
  assert.ok(binary.includes(Buffer.from(descriptor.mods[0].modId)));
  assert.equal(source.includes('按 Shift'),false);
  assert.equal(binary.includes(Buffer.from(templateTag)),false);
  assert.equal(binary.includes(Buffer.from('按 Shift')),false);
  const combined=renderClientPatch(patch(skip,append),{loader:'neoforge',minecraft:'1.21.1'},template);
  const mixin=JSON.parse(combined.files.find(file=>file.path.endsWith('.mixins.json')).content);
  const listener=combined.classes.find(c=>c.path.endsWith('TooltipRules.class'));
  assert.equal(listener.path.startsWith(mixin.package.replaceAll('.','/')+'/'),false);
  await f.api.undo({id,token:undoToken});
  assert.deepEqual(await fs.readdir(f.mods),[]);
  for(const invalid of [{...append,item:'*'},{...append,item:'minecraft:../stick'},{...append,match:'not allowed'},
    {...append,advanced:'false'},{...replace,match:''},{...dedupe,value:'no'},{...dedupe,operation:'script'}])
    await assert.rejects(f.preview(invalid),/物品/);
  assert.throws(()=>renderClientPatch(patch(append),{minecraft:'1.21.1',loader:'fabric'}),/NeoForge/);
});
