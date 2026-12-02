import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {buffer} from 'node:stream/consumers';
import {createHash} from 'node:crypto';
import yazl from 'yazl';
import {createAssistantModActions} from '../engine/assistant-mod-actions.mjs';
import {undoPublishedMods} from '../engine/assistant-mod-catalog.mjs';

const sha=b=>createHash('sha512').update(b).digest('hex');
async function jar(id,name,depends={}){
  const zip=new yazl.ZipFile(),bytes=buffer(zip.outputStream);
  zip.addBuffer(Buffer.from(JSON.stringify({schemaVersion:1,id,version:'1.0',name,depends})),'fabric.mod.json');
  zip.end();return bytes;
}
async function fixture(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-mod-assistant-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const id='test-instance',root=path.join(home,'game'),base=path.join(root,'versions',id),mods=path.join(base,'mods');
  await fs.mkdir(mods,{recursive:true});
  await fs.writeFile(path.join(base,id+'.json'),JSON.stringify({id,patches:[{id:'game',version:'1.21.1'},{id:'fabric',version:'0.16.10'}]}));
  const state={settings:{gameRoot:root,instanceSettings:{}},instances:[{id}],sessions:[]};
  const releases=new Map(),bodies=new Map();
  async function release(project,version,name,bytes,dependencies=[]){
    const url='https://cdn.modrinth.com/data/'+project+'/versions/'+version+'/'+name;
    bodies.set(url,bytes);
    const r={id:version,project_id:project,status:'listed',version_number:'1.0',game_versions:['1.21.1'],loaders:['fabric'],dependencies,
      files:[{primary:true,filename:name,url,size:bytes.length,hashes:{sha512:sha(bytes)}}]};
    releases.set(version,r);return r;
  }
  const required=await jar('test_core','Core'),plugin=await jar('test_app','Searchable Mod',{test_core:'>=1'});
  await release('Core1','CoreVer','core.jar',required);
  const app=await release('Main1','MainVer','app.jar',plugin,[{dependency_type:'required',project_id:'Core1',version_id:'CoreVer'}]);
  const f={allowed:true,tick:100,home,mods,base,id,state,app,required,plugin,release,bodies};
  const config={home,snapshot:async()=>state,lock:async(id,fn)=>fn(),authorize:async()=>{await f.beforeAuthorize?.();if(!f.allowed)throw Error('权限关闭');},now:()=>f.tick,
    search:async()=>({hits:[{project_id:'Main1',title:'Searchable Mod',project_type:'mod',client_side:'required'}]}),
    versions:async id=>Array.from(releases.values()).filter(r=>r.project_id===id),version:async id=>releases.get(id),
    transfer:async(url,file)=>{await fs.writeFile(file,bodies.get(url));await f.transferred?.(url);}};
  f.api=createAssistantModActions(config);f.restart=()=>createAssistantModActions(config);
  f.options=(kind,query,api=f.api)=>api.options({id,intent:{kind,query}});f.choose=async(kind,query,api=f.api)=>{
    const view=await f.options(kind,query,api);assert.ok(view.options.length,view.message);return {id,token:view.options[0].token};
  };return f;
}

test('the reviewed installation contains its exact required files and skips identical renamed releases',async t=>{
  const f=await fixture(t);
  const plan=await f.options('add','searchable');
  assert.deepEqual(plan.options[0].files,['core.jar','app.jar']);assert.deepEqual(await fs.readdir(f.mods),[]);
  await f.api.apply({id:f.id,token:plan.options[0].token});
  assert.deepEqual((await fs.readdir(f.mods)).sort(),['app.jar','core.jar']);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'app.jar')),f.plugin);
  await fs.rename(path.join(f.mods,'app.jar'),path.join(f.mods,'renamed.jar'));
  assert.equal((await f.options('add','searchable')).options.length,0);
  await assert.rejects(f.api.apply({id:f.id,token:plan.options[0].token}),/过期/);
});
test('reviewed plans reject substituted metadata, unsupported loaders, untrusted sources, corrupt payloads and undeclared requirements',async t=>{
  const f=await fixture(t);
  const choice=await f.choose('add','app');f.app.dependencies=[];
  await assert.rejects(f.api.apply(choice),/变化/);
  const missing=await f.choose('add','app');await assert.rejects(f.api.apply(missing),/test_core/);
  const file=f.app.files[0],url=file.url;
  file.url='https://elsewhere.invalid/app.jar';assert.equal((await f.options('add','app')).options.length,0);file.url=url;
  f.app.loaders=['quilt'];assert.equal((await f.options('add','app')).options.length,0);f.app.loaders=['fabric'];
  const bad=await f.choose('add','app');f.bodies.set(url,Buffer.from('invalid'));
  await assert.rejects(f.api.apply(bad),/SHA-512/);assert.deepEqual(await fs.readdir(f.mods),[]);
});
test('a stable release remains available alongside new betas and prefers stable unpinned dependencies',async t=>{
  const f=await fixture(t);f.app.version_type='beta';f.app.version_number='2.0-beta';
  const core=await f.release('Core1','StableCore','core-stable.jar',f.required);core.version_type='release';
  const stable=await f.release('Main1','StableApp','app-stable.jar',f.plugin,[{dependency_type:'required',project_id:'Core1'}]);
  stable.version_type='release';
  const view=await f.options('add','app');
  assert.match(view.options[0].detail,/正式版/);assert.deepEqual(view.options[0].files,['core-stable.jar','app-stable.jar']);
  assert.match(view.options[1].detail,/Beta/);
});
test('removal identifies a renamed mod by ID, shows affected mods, and restores after process restart',async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.mods,'different-name.jar'),f.required);await fs.writeFile(path.join(f.mods,'consumer.jar'),f.plugin);
  const view=await f.options('remove','test_core');assert.equal(view.options.length,1);assert.match(view.options[0].detail,/test_app/);
  const remove=await f.api.apply({id:f.id,token:view.options[0].token});assert.ok(remove.undoToken);assert.equal(remove.undoExpiresAt,f.tick+600000);
  assert.deepEqual(await fs.readdir(f.mods),['consumer.jar']);assert.equal((await f.options('remove','test_core')).options.length,0);
  await f.api.undo({id:f.id,token:remove.undoToken});assert.deepEqual(await fs.readFile(path.join(f.mods,'different-name.jar')),f.required);
  await f.api.apply(await f.choose('remove','test_core'));const next=f.restart();
  await next.apply(await f.choose('restore','different-name',next));
  assert.deepEqual(await fs.readFile(path.join(f.mods,'different-name.jar')),f.required);
  assert.equal((await f.options('restore','',next)).options.length,0);
});
test('restoring a legacy disabled file preserves its disabled state and a changed recycle receipt cannot redirect a confirmed write',async t=>{
  const f=await fixture(t);
  await fs.writeFile(path.join(f.mods,'old.jar.disabled'),f.plugin);
  const result=await f.api.apply(await f.choose('remove','old.jar'));
  await f.api.undo({id:f.id,token:result.undoToken});assert.deepEqual(await fs.readFile(path.join(f.mods,'old.jar.disabled')),f.plugin);
  await f.api.apply(await f.choose('remove','old.jar'));const restore=await f.choose('restore','old');
  const bin=path.join(f.base,'.hxz-removed-mods'),[tag]=await fs.readdir(bin),file=path.join(bin,tag,'receipt.json');
  const data=JSON.parse(await fs.readFile(file,'utf8'));data.name='other.jar';await fs.writeFile(file,JSON.stringify(data));
  await assert.rejects(f.api.apply(restore),/改变/);assert.deepEqual(await fs.readdir(f.mods),[]);
});
test('a locked, expired, unauthorized or stale action cannot change files, including permission revocation during download',async t=>{
  const f=await fixture(t);const choice=await f.choose('add','app');
  f.allowed=false;await assert.rejects(f.api.apply(choice),/权限关闭/);f.allowed=true;
  f.state.sessions=[{instance:f.id,root:f.state.settings.gameRoot}];await assert.rejects(f.api.apply(choice),/先关闭/);
  f.state.sessions=[];f.state.settings.instanceSettings[f.id]={isolated:false};await assert.rejects(f.api.apply(choice),/共享/);
  f.state.settings.instanceSettings[f.id]={};f.transferred=()=>{f.allowed=false;};
  await assert.rejects(f.api.apply(choice),/权限关闭/);assert.deepEqual(await fs.readdir(f.mods),[]);
  f.allowed=true;f.transferred=undefined;f.tick+=700000;await assert.rejects(f.api.apply(choice),/过期/);
  const newer=await f.choose('add','app');await fs.writeFile(path.join(f.mods,'other.jar'),f.required);
  await assert.rejects(f.api.apply(newer),/改变/);assert.deepEqual(await fs.readdir(f.mods),['other.jar']);
  await assert.rejects(f.api.apply({...newer,source:'https://elsewhere.invalid'}),/参数无效/);
});
test('undoing an add removes precisely the new files, preserves pre-existing dependencies and blocks edited files or changed dependents',async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.mods,'my-existing-core.jar'),f.required);
  const view=await f.options('add','app');assert.deepEqual(view.options[0].files,['app.jar']);
  const first=await f.api.apply({id:f.id,token:view.options[0].token});await f.api.undo({id:f.id,token:first.undoToken});
  assert.deepEqual(await fs.readdir(f.mods),['my-existing-core.jar']);assert.deepEqual(await fs.readFile(path.join(f.mods,'my-existing-core.jar')),f.required);
  const second=await f.api.apply(await f.choose('add','app'));
  await fs.writeFile(path.join(f.mods,'later-consumer.jar'),await jar('later_app','Later',{test_app:'*'}));
  await assert.rejects(f.api.undo({id:f.id,token:second.undoToken}),/改变/);
  await fs.rm(path.join(f.mods,'later-consumer.jar'));await fs.writeFile(path.join(f.mods,'app.jar'),await jar('test_app','Edited'));
  await assert.rejects(f.api.undo({id:f.id,token:second.undoToken}),/改变/);
  await fs.rename(path.join(f.mods,'app.jar'),path.join(f.mods,'edited.sav'));await fs.writeFile(path.join(f.mods,'app.jar'),f.plugin);
  await assert.rejects(f.api.undo({id:f.id,token:second.undoToken}),/改变/);
});
test('a mid-group failure restores files already unlinked while preserving a concurrently replaced file',async t=>{
  const f=await fixture(t),files=[{name:'a.jar',bytes:f.plugin},{name:'b.jar',bytes:f.required}],owners=[];
  for(const o of files){
    const dest=path.join(f.mods,o.name);await fs.writeFile(dest,o.bytes);const stat=await fs.lstat(dest);
    o.sha512=sha(o.bytes);o.size=o.bytes.length;owners.push([stat.dev,stat.ino,stat.birthtimeMs].join('/'));
  }
  const changed=Buffer.from('new player bytes');
  await assert.rejects(undoPublishedMods({paths:{active:f.mods},target:{minecraft:'1.21.1',loader:'fabric',loaderVersion:'0.16.10'}},files,owners,{
    home:f.home,recheck:async()=>{await fs.rename(path.join(f.mods,'b.jar'),path.join(f.base,'elsewhere.jar'));await fs.writeFile(path.join(f.mods,'b.jar'),changed);}
  }),/发生变化/);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'a.jar')),f.plugin);assert.deepEqual(await fs.readFile(path.join(f.mods,'b.jar')),changed);
});

test('an in-place edit during removal is returned to the player under its original name',async t=>{
  const f=await fixture(t),source=path.join(f.mods,'qa.jar'),bin=path.join(f.base,'.hxz-removed-mods');
  await fs.writeFile(source,f.plugin);const choice=await f.choose('remove','qa');
  const changed=await jar('test_app','Player edit');
  let raced=false;
  f.beforeAuthorize=async()=>{
    if(!raced&&(await fs.readdir(bin).catch(()=>[])).length){raced=true;await fs.writeFile(source,changed);}
  };
  await assert.rejects(f.api.apply(choice),/发生变化/);assert.ok(raced);assert.deepEqual(await fs.readFile(source),changed);
  assert.deepEqual(await fs.readdir(bin),[]);
});
test('an in-place edit while undoing a group preserves the edit and restores earlier members',async t=>{
  const f=await fixture(t),installed=await f.api.apply(await f.choose('add','app'));
  assert.equal(installed.undoExpiresAt,f.tick+600000);
  const bin=path.join(f.base,'.hxz-removed-mods'),changed=await jar('test_app','Updated by another launcher');
  let raced=false;
  f.beforeAuthorize=async()=>{
    if(!raced&&(await fs.readdir(bin).catch(()=>[])).length===2){raced=true;await fs.writeFile(path.join(f.mods,'app.jar'),changed);}
  };
  await assert.rejects(f.api.undo({id:f.id,token:installed.undoToken}),/发生变化/);assert.ok(raced);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'core.jar')),f.required);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'app.jar')),changed);
  assert.deepEqual(await fs.readdir(bin),[]);
});
test('a publication collision preserves both an in-place edit to the preceding member and the independently created target',async t=>{
  const f=await fixture(t),add=await f.choose('add','app');
  const changed=await jar('test_core','Player edited core'),independent=await jar('another_app','Player supplied app');
  let raced=false;
  f.beforeAuthorize=async()=>{
    if(!raced&&(await fs.readdir(f.mods)).includes('core.jar')){
      raced=true;await fs.writeFile(path.join(f.mods,'core.jar'),changed);await fs.writeFile(path.join(f.mods,'app.jar'),independent);
    }
  };
  await assert.rejects(f.api.apply(add),/已保留同时被更改的文件/);assert.ok(raced);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'core.jar')),changed);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'app.jar')),independent);
});
test('fresh consent recovers modified recycle contents after restart and same-name collisions never overwrite either copy',async t=>{
  const f=await fixture(t),source=path.join(f.mods,'qa.jar'),bin=path.join(f.base,'.hxz-removed-mods');
  await fs.writeFile(source,f.plugin);const removed=await f.api.apply(await f.choose('remove','qa'));
  const [tag]=await fs.readdir(bin),payload=path.join(bin,tag,'removed.jar'),changed=await jar('test_app','Edited while open');
  await fs.writeFile(payload,changed);await assert.rejects(f.api.undo({id:f.id,token:removed.undoToken}),/改变/);
  await fs.writeFile(source,f.required);
  const next=f.restart();const view=await f.options('restore','qa',next);
  assert.match(view.options[0].detail,/回收后文件内容已变化/);
  await assert.rejects(next.apply({id:f.id,token:view.options[0].token}),/已有同名文件/);
  assert.deepEqual(await fs.readFile(source),f.required);assert.deepEqual(await fs.readFile(payload),changed);
  await fs.rename(source,path.join(f.mods,'core.jar'));
  await next.apply(await f.choose('restore','qa',next));assert.deepEqual(await fs.readFile(source),changed);
  assert.deepEqual(await fs.readFile(path.join(f.mods,'core.jar')),f.required);assert.deepEqual(await fs.readdir(bin),[]);
});
