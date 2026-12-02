import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {installedModRisks} from '../packages/engine/core/mod-risks.mjs';
import {installVerifiedDependency} from '../engine/verified-mod-download.mjs';

async function archive(id,version,extra={}) {
  const zip=new yazl.ZipFile(), result=buffer(zip.outputStream);
  zip.addBuffer(Buffer.from(JSON.stringify({schemaVersion:1,id,version,...extra})),'fabric.mod.json');
  zip.end();
  return result;
}
async function fixture(t) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-verified-mod-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const id='test-instance',settings={gameRoot:path.join(tmp,'game'),instanceSettings:{}};
  const base=path.join(settings.gameRoot,'versions',id),mods=path.join(base,'mods'),data=path.join(tmp,'user');
  const target={minecraft:'1.21.1',loader:'fabric',loaderVersion:'0.16.10'};
  const meta={id,patches:[{id:'game',version:target.minecraft},{id:'fabric',version:target.loaderVersion}]};
  await fs.mkdir(mods,{recursive:true});
  await fs.writeFile(path.join(base,id+'.json'),JSON.stringify(meta));
  await fs.writeFile(path.join(mods,'consumer.jar'),await archive('consumer','1.0',{depends:{helper_core:'>=2 <3'}}));
  const scan=()=>installedModRisks(settings,id,meta,{data});
  const [risk]=await scan();
  assert.equal(risk.dependencyId,'helper_core');
  async function install(bytes,{mutateRelease,transfer,revalidate=async()=>{}}={}) {
    const sha512=createHash('sha512').update(bytes).digest('hex'),filename='helper.jar';
    const candidate={projectId:'Mod12345',versionId:'Ver12345',filename,versionNumber:'2.1-fabric',size:bytes.length,sha512};
    const release={id:candidate.versionId,project_id:candidate.projectId,version_number:candidate.versionNumber,
      game_versions:[target.minecraft],loaders:['fabric'],dependencies:[],
      files:[{filename,url:'https://cdn.modrinth.com/data/Mod12345/versions/Ver12345/helper.jar',size:bytes.length,hashes:{sha512},primary:true}]};
    mutateRelease?.(release);
    return installVerifiedDependency({settings,id,target,risk,candidate,data,signal:new AbortController().signal,revalidate},
      {version:async()=>release,download:async(_,file)=>fs.writeFile(file,transfer ?? bytes)});
  }
  return {base,mods,install,settings,scan};
}
test('a verified missing dependency is installed without renaming existing files, and the warning clears',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await f.install(await archive('official_helper','2.1.0',{provides:['helper_core']})),{files:['helper.jar']});
  assert.deepEqual(await f.scan(),[]);
  assert.deepEqual((await fs.readdir(f.mods)).sort(),['consumer.jar','helper.jar']);
});
test('an unrelated JAR, unsatisfied version, corrupted download or new conflict never reaches mods',async t=>{
  const f=await fixture(t), good=await archive('helper_core','2.1.0');
  for(const payload of [await archive('unrelated','2.1.0'),await archive('helper_core','1.0'),
    await archive('helper_core','2.1.0',{breaks:{consumer:'*'}}),await archive('helper_core','2.1.0',{depends:{other_mod:'*'}})])
    await assert.rejects(f.install(payload));
  await assert.rejects(f.install(good,{transfer:Buffer.from('truncated')}),/SHA-512/);
  await assert.rejects(f.install(good,{mutateRelease:r=>{r.files[0].url='https://files.example.test/helper.jar';}}),/来源/);
  await assert.rejects(f.install(good,{mutateRelease:r=>{r.loaders=['neoforge'];}}),/没有适合/);
  await assert.rejects(f.install(good,{mutateRelease:r=>{r.files[0].hashes.sha512='1'.repeat(128);}}),/摘要/);
  await assert.rejects(f.install(good,{mutateRelease:r=>{r.dependencies=[{dependency_type:'required',project_id:'Other123'}];}}),/额外依赖/);
  assert.deepEqual(await fs.readdir(f.mods),['consumer.jar']);
  assert.ok(!(await fs.readdir(f.base)).some(name=>name.startsWith('.hxz-repair-')));
});
test('cancellation, a changed instance, and an existing disabled or newly-created target preserve player files',async t=>{
  const f=await fixture(t),good=await archive('helper_core','2.1.0');
  await assert.rejects(f.install(good,{revalidate:async()=>{throw Error('玩家已取消');}}),/取消/);
  await assert.rejects(f.install(good,{revalidate:async()=>fs.writeFile(path.join(f.mods,'helper.jar'),'other')}),/同名/);
  assert.equal(await fs.readFile(path.join(f.mods,'helper.jar'),'utf8'),'other');
  await fs.rename(path.join(f.mods,'helper.jar'),path.join(f.mods,'helper.jar.disabled'));
  await assert.rejects(f.install(good),/停用/);
  assert.equal(await fs.readFile(path.join(f.mods,'helper.jar.disabled'),'utf8'),'other');
  f.settings.instanceSettings['test-instance']={isolated:false};
  await assert.rejects(f.install(good),/共用模组目录/);
});
