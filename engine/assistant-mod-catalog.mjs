import fs from 'node:fs/promises';
import path from 'node:path';
import {modPlan} from '../packages/engine/core/mod-plan.mjs';
import {localRelease,embeddedResource} from '../packages/engine/core/resource-inventory.mjs';
import {assessModChange} from '../packages/engine/core/mod-risks.mjs';
import {hash,inside,noLinks} from '../packages/engine/core/io.mjs';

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

export async function publishMods(c,plan,items,{home,transfer,recheck,inventory}){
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
      additions.push({file,name:f.name});
    }
    const impact=await assessModChange({base,target:c.target,data:home,additions});
    if(impact.risks.length)throw Error('安装将引入新的依赖或冲突：'+impact.risks[0].detail);
    await recheck();
    await noLinks(c.paths.active);
    await fs.mkdir(c.paths.active,{recursive:true});
    for(const item of additions){
      await noLinks(c.paths.active);
      const dest=inside(c.paths.active,item.name);
      // Same-volume links publish complete bytes and cannot replace an existing file.
      const owner=identity(await fs.lstat(item.file));
      await fs.link(item.file,dest);
      published.push({dest,source:item.file,owner});
    }
  }catch(error){
    for(const {dest,source} of published.reverse()){
      const original=await fs.stat(source),current=await fs.lstat(dest).catch(()=>null);
      if(current?.isFile()&&current.dev===original.dev&&current.ino===original.ino)await fs.unlink(dest);
    }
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

// Keep a same-volume link to each file before unlinking any. If an OS operation
// fails midway (e.g. another process holds a file), restore the originals.
export async function undoPublishedMods(c,files,owners,{home,recheck}){
  const base=path.dirname(c.paths.active),affected=await assessModChange({base,target:c.target,data:home,remove:files.map(f=>f.name)});
  if(affected.risks.length)throw Error('撤回会影响其他模组：'+affected.risks[0].detail+'。可在移除预览中逐项核对。');
  const backup=await fs.mkdtemp(path.join(base,'.hxz-mod-undo-')),copies=[],removed=[];
  let cleanup=true;
  try{
    for(const [i,f] of files.entries()){
      const source=inside(c.paths.active,f.name),copy=inside(backup,f.name);
      await noLinks(source);
      const s=await fs.lstat(source);
      if(!s.isFile()||identity(s)!==owners[i]||s.size!==f.size||await hash(source,'sha512')!==f.sha512)
        throw Error('安装后的文件已改变，已取消整组撤回');
      await fs.link(source,copy);copies.push({source,copy,owner:owners[i]});
    }
    await recheck();
    for(const entry of copies){
      if(identity(await fs.lstat(entry.source))!==entry.owner)throw Error('实例文件在撤回期间发生变化');
      await fs.unlink(entry.source);removed.push(entry);
    }
  }catch(error){
    for(const e of removed.reverse()){
      try{await fs.link(e.copy,e.source);}catch{cleanup=false;}
    }
    if(!cleanup)throw Error('文件正被其他程序更改，部分原件已保存在实例目录的 '+path.basename(backup)+' 中。');
    throw error;
  }finally{
    if(cleanup){for(const e of copies)await fs.rm(e.copy,{force:true}).catch(()=>{});await fs.rmdir(backup).catch(()=>{});}
  }
}
