import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {modPlan} from '../packages/engine/core/mod-plan.mjs';
import {localRelease,embeddedResource} from '../packages/engine/core/resource-inventory.mjs';
import {assessModChange} from '../packages/engine/core/mod-risks.mjs';
import {hash,inside,noLinks,writeJSON} from '../packages/engine/core/io.mjs';

const catalogId=id=>typeof id==='string'&&/^[a-zA-Z0-9]{1,32}$/.test(id);
const identity=s=>[s.dev,s.ino,s.birthtimeMs].join('/');
const isListed=r=>r&&(!r.status||r.status==='listed')&&!['server_only','dedicated_server_only'].includes(r.environment);
export const matchingRelease=(r,project,target)=>isListed(r)&&catalogId(r.id)&&r.project_id===project&&
  typeof r.version_number==='string'&&r.game_versions?.includes(target.minecraft)&&r.loaders?.includes(target.loader);

// Resolve dependencies locally from Modrinth's declarations. Only this immutable
// description is eligible for a ticket; every field is reconstructed at apply.
export async function reviewedFiles(target,items,project,release,catalog){
  if(!catalogId(project)||!catalogId(release))throw Error('目录项目或版本标识无效');
  const conflicts=new Map();
  const check=r=>{
    if(!isListed(r)||!catalogId(r.project_id)||!catalogId(r.id))throw Error('版本已下架或仅适用于服务端');
    for(const dep of r.dependencies||[]){
      if(dep.dependency_type==='incompatible'){
        if(!(catalogId(dep.project_id)||catalogId(dep.version_id)))throw Error('有未标明的互斥项目，请在模组管理中核对');
        conflicts.set(dep.version_id||dep.project_id,dep);
      }
      if(dep.dependency_type==='required'&&!(catalogId(dep.project_id)||catalogId(dep.version_id)))throw Error('依赖项目未在目录中标明');
    }
    return r;
  };
  let preferStable=false;
  const files=await modPlan(target,project,release,{
    version:async id=>{if(!catalogId(id))throw Error('依赖版本标识无效');const r=check(await catalog.version(id));if(r.id!==id)throw Error('目录返回了其他版本');
      if(id===release)preferStable=r.version_type==='release';return r;},
    versions:async id=>{
      if(!catalogId(id))throw Error('依赖项目标识无效');
      const compatible=(await catalog.versions(id)).filter(r=>matchingRelease(r,id,target));
      const choice=(preferStable&&compatible.find(r=>r.version_type==='release'))||compatible[0];
      return choice?[check(choice)]:[];
    }
  });
  if(conflicts.size>32)throw Error('互斥项目过多，请从资源页核对');
  const enabled=items.filter(i=>i.enabled),digests=new Set(enabled.map(i=>i.digest));
  for(const dep of conflicts.values()){
    const matches=(p,v)=>dep.version_id?v===dep.version_id:p===dep.project_id;
    if(files.some(f=>matches(f.projectId,f.versionId))||enabled.some(i=>matches(i.project,i.release)))
      throw Error('此版本与计划中或当前已启用的项目互斥，请先核对 '+(dep.project_id||dep.version_id));
    if(!enabled.some(i=>!i.project))continue;
    const releases=catalogId(dep.version_id)?[await catalog.version(dep.version_id)]:await catalog.versions(dep.project_id);
    if(releases.some(r=>matches(r.project_id,r.id)&&r.files?.some(f=>digests.has(f.hashes?.sha512?.toLowerCase()))))
      throw Error('当前实例含有该版本声明的互斥模组，请先核对 '+(dep.project_id||dep.version_id));
  }
  const needs=[];
  for(const f of files){
    const url=new URL(f.url),digest=f.hashes.sha512.toLowerCase();
    if(url.origin!=='https://cdn.modrinth.com'||url.username||url.password||url.search||url.hash||
      !url.pathname.startsWith('/data/'+f.projectId+'/')||decodeURIComponent(url.pathname.split('/').at(-1))!==f.filename||
      f.filename.length>180||/^(CON|NUL|PRN|AUX|COM[1-9]|LPT[1-9])(\.|$)/i.test(f.filename))throw Error('目录文件地址或文件名未通过核验');
    const local=localRelease(items,f.projectId,digest);
    if(local?.state==='installed')continue;
    if(local?.state==='disabled')throw Error('已停用同一版本，可在模组管理中启用 '+local.item.name);
    if(local?.state==='other'&&local.item.enabled)throw Error('已有其他版本，请先核对 '+local.item.name);
    if(items.some(i=>i.name.toLowerCase()===f.filename.toLowerCase()))throw Error('已有同名文件 '+f.filename+'，请先核对');
    needs.push({name:f.filename,project:f.projectId,release:f.versionId,version:f.versionNumber,size:f.size,sha512:digest,url:f.url});
  }
  if(needs.reduce((total,f)=>total+f.size,0)>512*1024**2)throw Error('这组依赖超过 512 MiB，请从资源页安装');
  return needs;
}

export async function publishMods(c,plan,items,{home,transfer,recheck,authorize,inventory}){
  const base=path.dirname(c.paths.active),stage=await fs.mkdtemp(path.join(base,'.hxz-mod-install-'));
  const published=[],additions=[];
  try{
    const slugs=new Set(items.filter(i=>i.enabled&&i.slug).map(i=>i.slug));
    for(const f of plan){
      const file=inside(stage,f.name);
      await transfer(f.url,file,{size:f.size,sha512:f.sha512,maxSize:256*1024**2});
      await noLinks(file);
      const stat=await fs.lstat(file);
      if(!stat.isFile()||stat.size!==f.size||await hash(file,'sha512')!==f.sha512)throw Error(f.name+' 未通过 SHA-512 校验');
      const {slug}=await embeddedResource(file,'mod');
      if(slug&&slugs.has(slug))throw Error('同一模组 ID 已存在：'+slug+'。请先核对已有版本');
      if(slug)slugs.add(slug);
      additions.push({file,name:f.name,digest:f.sha512});
    }
    const impact=await assessModChange({base,target:c.target,data:home,additions});
    if(impact.risks.length)throw Error('安装将引入新的依赖或冲突：'+impact.risks[0].detail);
    await recheck();
    await noLinks(c.paths.active);
    await fs.mkdir(c.paths.active,{recursive:true});
    for(const item of additions){
      if(authorize)await authorize();
      await noLinks(c.paths.active);
      const dest=inside(c.paths.active,item.name);
      // Same-volume links publish complete bytes and cannot replace an existing file.
      const owner=identity(await fs.lstat(item.file));
      await fs.link(item.file,dest);
      published.push({dest,name:item.name,digest:item.digest,owner});
    }
  }catch(error){
    const retained=[];
    for(const {dest,name,digest,owner} of published.reverse()){
      try{
        const current=await fs.lstat(dest);
        if(current.isFile()&&identity(current)===owner)await captureMod(c,{source:dest,name,state:'active',digest,owner});
      }catch(rollback){if(rollback.code!=='ENOENT')retained.push(name+'：'+rollback.message);}
    }
    if(retained.length)throw Error('安装未完成，已保留同时被更改的文件。'+retained.join('；'));
    if(error.code==='EEXIST')throw Error('实例中新出现了同名文件，请重新预览');
    if(['ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'].includes(error.code))throw Error('此文件系统不支持原子安装，请从资源页操作');
    throw error;
  }finally{
    // This operation owns only the downloads it created.
    for(const f of plan)await fs.rm(inside(stage,f.name),{force:true}).catch(()=>{});
    await fs.rmdir(stage).catch(()=>{});
  }
  for(const f of plan)await inventory.record(f.sha512,{project_id:f.project,id:f.release,version_number:f.version}).catch(()=>{});
  return published.map(p=>p.owner);
}

async function releaseRecord(item){
  await fs.rm(path.join(item.dir,'receipt.json'),{force:true}).catch(()=>{});await fs.rmdir(item.dir).catch(()=>{});
}
async function verifyCaptured(item){
  await noLinks(item.payload);
  const before=await fs.lstat(item.payload);
  if(!before.isFile()||(item.owner&&identity(before)!==item.owner)||await hash(item.payload,'sha512')!==item.digest)
    throw Error('模组文件已改变，内容或身份发生变化');
  const after=await fs.lstat(item.payload);
  if(identity(before)!==identity(after)||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('文件仍在被更改');
}
async function returnCaptured(item){
  // Never replace a file the player or another launcher created in the meantime.
  try{
    await noLinks(item.source);await noLinks(item.payload);
    await fs.link(item.payload,item.source);
  }catch{
    throw Error('原路径已被占用或无法写回。已保留原件，位置为实例目录下的 .hxz-removed-mods/'+item.tag+'/removed.jar，可从模组回收区重新预览。');
  }
  try{await fs.unlink(item.payload);await releaseRecord(item);}catch{/* Keep the receipt while its backup still exists. */}
}

// Rename into a fresh private directory before deciding which bytes were moved.
// A second launcher may replace the visible filename after the original preview.
export async function captureMod(c,{source,name,state,digest,owner,beforeCapture}){
  const root=path.join(path.dirname(c.paths.active),'.hxz-removed-mods'),tag=randomUUID(),dir=inside(root,tag);
  const item={tag,dir,source,name,state,digest,owner,payload:path.join(dir,'removed.jar')};
  await noLinks(root);await fs.mkdir(root,{recursive:true});await fs.mkdir(dir);
  try{
    await writeJSON(path.join(dir,'receipt.json'),{name,state,digest});
    if(beforeCapture)await beforeCapture();
    await noLinks(source);await noLinks(dir);await fs.rename(source,item.payload);
  }catch(error){await releaseRecord(item);throw error;}
  try{await verifyCaptured(item);}
  catch(error){await returnCaptured(item);throw Error(error.message+'，文件已放回原处，请重新预览。');}
  return item;
}

// Successful undos remain recoverable even if another process still holds an
// open file handle. A mid-group failure atomically returns the captured names.
export async function undoPublishedMods(c,files,owners,{home,recheck,authorize}){
  const base=path.dirname(c.paths.active),affected=await assessModChange({base,target:c.target,data:home,remove:files.map(f=>f.name)});
  if(affected.risks.length)throw Error('撤回会影响其他模组：'+affected.risks[0].detail+'。可在移除预览中逐项核对。');
  const moved=[];
  await recheck();
  try{
    for(const [i,f] of files.entries()){
      moved.push(await captureMod(c,{source:inside(c.paths.active,f.name),name:f.name,state:'active',digest:f.sha512,owner:owners[i],beforeCapture:authorize}));
    }
    for(const item of moved)await verifyCaptured(item);
  }catch(error){
    let kept;
    for(const item of moved.reverse())try{await returnCaptured(item);}catch(cause){kept=cause;}
    throw kept||error;
  }
}
