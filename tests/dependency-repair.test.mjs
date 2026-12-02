import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {createDependencyRepair} from '../engine/dependency-repair.mjs';
import {launcherAssistant} from '../engine/assistant.mjs';

const id='survival',toml='META-INF/neoforge.mods.toml';
const mod=(id,version)=>`[[mods]]\nmodId='${id}'\nversion='${version}'\n`;
const requirement=`[[dependencies.quest_book]]\nmodId='quest_core'\ntype='required'\nversionRange='[2,3)'\n`;
const project={project_id:'QuestProj',title:'Quest Core',slug:'quest-core',project_type:'mod',versions:['1.21.1'],client_side:'required'};
const release={id:'StableVer',project_id:project.project_id,version_number:'2.2-neoforge',game_versions:['1.21.1'],loaders:['neoforge'],status:'listed',files:[{filename:'quest-core.jar',size:123,hashes:{sha512:'d'.repeat(128)},primary:true}]};
async function jar(body){
  const zip=new yazl.ZipFile(),result=buffer(zip.outputStream);zip.addBuffer(Buffer.from(body),toml);zip.end();return result;
}
async function fixture(t,inject={}){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-repair-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const data=path.join(tmp,'profile'),gameRoot=path.join(tmp,'game'),dir=path.join(gameRoot,'versions',id);
  const settings={gameRoot,instanceSettings:{[id]:{}}},state={settings,instances:[{id,name:'生存'}],sessions:[]};
  async function write(name,body,base=dir){const file=path.join(base,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,body);}
  await write(id+'.json',JSON.stringify({id,patches:[{id:'game',version:'1.21.1'},{id:'neoforge',version:'21.1.252'}]}));
  await write('mods/book.jar',await jar(mod('quest_book','1')+requirement));
  const api=createDependencyRepair({data,snapshot:async()=>state,lock:async(_id,run)=>run(),
    search:async(q,offset,mc,l)=>{assert.deepEqual([q,offset,mc,l],['quest_core',0,'1.21.1','neoforge']);return {hits:[project]};},
    versions:async()=>[release],install:async()=>assert.fail('unexpected installation'),...inject});
  const find=async kind=>{const view=await api.inspect({id});return view.risks.find(r=>r.kind===kind);};
  const choose=async kind=>api.candidates({id,riskId:(await find(kind)).id});
  return {api,dir,id,write,find,choose,state,settings,data};
}

test('install choices belong to a current instance and to an explicitly offered project and version',async t=>{
  let options,write,installed=0;
  const f=await fixture(t,{versions:async()=>[release,{...release,id:'hidden',status:'unlisted'},{...release,id:'WrongMc',game_versions:['1.20']},
    {...release,id:'Fabric',loaders:['fabric']},{...release,id:'Other',project_id:'NotShown'}],
    install:async context=>{installed++;assert.equal(context.candidate.versionId,'StableVer');assert.equal(context.target.loader,'neoforge');
      assert.equal(context.risk.dependencyId,'quest_core');await context.revalidate();await write('mods/new-file.jar',await jar(mod('quest_core','2.1')));}});
  write=f.write;({options}=await f.choose('missing-dependency'));
  assert.deepEqual(options.map(o=>[o.projectId,o.versionId,o.kind]),[['QuestProj','StableVer','install']]);
  await assert.rejects(f.api.apply({id:'other',token:options[0].token}),/其他实例/);
  assert.throws(()=>f.api.apply({id,token:options[0].token,url:'https://example.invalid/arbitrary.jar'}),/参数无效/);
  await assert.rejects(f.api.apply({id,token:'unissued'}),/过期/);
  const result=await f.api.apply({id,token:options[0].token});assert.equal(result.status,'applied');
  assert.equal(result.risks.length,0);assert.equal(installed,1);
  await assert.rejects(f.api.apply({id,token:options[0].token}),/过期/);
});
test('changed or resolved findings, changed isolation, running games and expired choices prevent writes',async t=>{
  let time=100;
  const f=await fixture(t,{now:()=>time});
  const {options}=await f.choose('missing-dependency'),token=options[0].token;
  f.state.sessions=[{instance:id,root:f.settings.gameRoot}];
  await assert.rejects(f.api.apply({id,token}),/关闭/);f.state.sessions=[];
  f.settings.instanceSettings[id].isolated=false;
  await assert.rejects(f.api.apply({id,token}),/共享/);
  await f.write('mods/shared.jar',await jar(mod('quest_book','1')+requirement),f.settings.gameRoot);
  assert.equal((await f.choose('missing-dependency')).status,'manage');
  f.settings.instanceSettings[id].isolated=true;
  await f.write('mods/present.jar',await jar(mod('quest_core','2.1')));
  assert.equal((await f.api.apply({id,token})).status,'resolved');
  await fs.rm(path.join(f.dir,'mods/present.jar'));
  const second=(await f.choose('missing-dependency')).options[0].token;time+=601000;
  await assert.rejects(f.api.apply({id,token:second}),/过期/);
});
test('a version issue offers disabling the precisely identified old library, never its consumer or a multi-mod file',async t=>{
  const f=await fixture(t);
  await f.write('mods/old-name.jar',await jar(mod('quest_core','1.5')));
  const view=await f.choose('dependency-version'),choices=view.options.filter(o=>o.kind==='disable');
  assert.deepEqual(choices.map(o=>o.filename),['old-name.jar']);
  assert.ok(view.options.find(o=>o.kind==='manage'));
  const result=await f.api.apply({id,token:choices[0].token});
  assert.equal(result.status,'applied');assert.ok(result.risks.some(r=>r.kind==='missing-dependency'));
  const restored=await f.api.undo({id,token:result.undoToken});
  assert.equal(restored.status,'restored');assert.ok(restored.risks.some(r=>r.kind==='dependency-version'));
  await f.write('mods/old-name.jar',await jar(mod('quest_core','1.6')+mod('another_lib','1')));
  assert.equal((await f.choose('dependency-version')).status,'manage');
});
test('duplicate choices prove an active file and undo restores only the original bytes and active set',async t=>{
  const f=await fixture(t);
  await f.write('mods/core-old.jar',await jar(mod('quest_core','1.5')));
  await f.write('mods/core.jar',await jar(mod('quest_core','2.1')));
  const pick=async()=> (await f.choose('duplicate-mod')).options.find(o=>o.filename==='core-old.jar').token;
  let token=await pick();await f.write('mods/core-old.jar',await jar(mod('quest_core','1.5')+"displayName='different artifact'\n"));
  await assert.rejects(f.api.apply({id,token}),/改变/);
  token=await pick();const first=await f.api.apply({id,token});
  assert.equal(first.risks.length,0);assert.equal((await f.api.undo({id,token:first.undoToken})).status,'restored');
  const second=await f.api.apply({id,token:await pick()});
  await f.write('mods/other.jar',await jar(mod('another_lib','1')));
  assert.equal((await f.api.undo({id,token:second.undoToken})).status,'manage');
  await fs.rm(path.join(f.dir,'mods/other.jar'));await f.write('.hxz-disabled/mods/core-old.jar',await jar(mod('tampered','1')));
  assert.equal((await f.api.undo({id,token:second.undoToken})).status,'manage');
  await assert.rejects(fs.stat(path.join(f.dir,'mods/core-old.jar')),e=>e.code==='ENOENT');
});
test('canceling shared search returns promptly, prevents a late ticket and leaves the instance unchanged',async t=>{
  let start,releaseSearch;
  const started=new Promise(r=>start=r),pending=new Promise(r=>releaseSearch=r);
  const f=await fixture(t,{search:async()=>{start();return pending;}});
  const query=f.choose('missing-dependency');await started;
  assert.equal(f.api.cancel({id}).cancelled,true);
  await assert.rejects(query,/取消/);releaseSearch({hits:[project]});
  assert.equal((await f.find('missing-dependency')).dependencyId,'quest_core');
});

test('disabled repair permission rejects active and undo tickets, including revocation while waiting for the instance lock',async t=>{
  let assistant,changeBeforeWrite=false;
  const f=await fixture(t,{
    authorize:async()=>{if(!(await assistant.permissions()).repairs)throw Error('本机修复权限已关闭');},
    lock:async(_id,operation)=>{
      if(changeBeforeWrite){changeBeforeWrite=false;await assistant.policy({permissions:{repairs:false}});}
      return operation();
    }
  });
  assistant=launcherAssistant({home:f.data});
  const original=await jar(mod('quest_core','1.5')), filename='old.jar';
  const active=path.join(f.dir,'mods',filename),disabled=path.join(f.dir,'.hxz-disabled','mods',filename);
  await f.write('mods/'+filename,original);await f.write('mods/new.jar',await jar(mod('quest_core','2.2')));
  const pick=async()=>(await f.choose('duplicate-mod')).options.find(o=>o.filename===filename).token;
  const first=await pick();
  await assistant.policy({permissions:{repairs:false}});
  await assert.rejects(f.api.apply({id,token:first}),/权限已关闭/);
  assert.deepEqual(await fs.readFile(active),original);await assert.rejects(fs.stat(disabled),{code:'ENOENT'});
  await assistant.policy({permissions:{repairs:true}});
  changeBeforeWrite=true;
  await assert.rejects(f.api.apply({id,token:await pick()}),/权限已关闭/);
  assert.deepEqual(await fs.readFile(active),original);await assert.rejects(fs.stat(disabled),{code:'ENOENT'});
  await assistant.policy({permissions:{repairs:true}});
  const stopped=await f.api.apply({id,token:await pick()});assert.equal(stopped.status,'applied');
  await assistant.policy({permissions:{repairs:false}});
  await assert.rejects(f.api.undo({id,token:stopped.undoToken}),/权限已关闭/);
  await assert.rejects(fs.stat(active),{code:'ENOENT'});assert.deepEqual(await fs.readFile(disabled),original);
  await assistant.policy({permissions:{repairs:true}});
  changeBeforeWrite=true;
  await assert.rejects(f.api.undo({id,token:stopped.undoToken}),/权限已关闭/);
  await assert.rejects(fs.stat(active),{code:'ENOENT'});assert.deepEqual(await fs.readFile(disabled),original);
});

test('revoking local repair permission during a pending install prevents the verified candidate from being activated',async t=>{
  let assistant,publish=0;
  const f=await fixture(t,{
    authorize:async()=>{if(!(await assistant.permissions()).repairs)throw Error('本机修复权限已关闭');},
    install:async({revalidate})=>{
      await assistant.policy({permissions:{repairs:false}});
      await revalidate();
      publish++;
    }
  });
  assistant=launcherAssistant({home:f.data});
  const {options}=await f.choose('missing-dependency');
  await assert.rejects(f.api.apply({id,token:options[0].token}),/权限已关闭/);
  assert.equal(publish,0);assert.deepEqual(await fs.readdir(path.join(f.dir,'mods')),['book.jar']);
  assert.ok(await f.find('missing-dependency'));
});
