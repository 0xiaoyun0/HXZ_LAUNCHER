import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {modVersion,modVersions,searchMods} from '../packages/engine/core/catalog.mjs';
import {download,hash,inside,json,noLinks,parallel} from '../packages/engine/core/io.mjs';
import {createResourceInventory} from '../packages/engine/core/resource-inventory.mjs';
import {instanceFilePaths,resolveEntry} from '../packages/engine/core/instance-files.mjs';
import {readVersion} from '../packages/engine/core/minecraft.mjs';
import {instanceTarget} from '../packages/engine/core/mod-plan.mjs';
import {loaderVersion} from '../packages/engine/core/room-instance.mjs';
import {assessModChange} from '../packages/engine/core/mod-risks.mjs';
import {captureMod,matchingRelease,publishMods,reviewedFiles,undoPublishedMods} from './assistant-mod-catalog.mjs';

const stale=()=>Error('实例、目录或模组文件已改变，请重新预览');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const safeName=name=>typeof name==='string'&&name.length<=240&&/\.jar$/i.test(name)&&!/[\\/:\x00-\x1f]/.test(name);
function keys(object,allowed){
  if(!object||typeof object!=='object'||Array.isArray(object)||Object.keys(object).some(k=>!allowed.includes(k)))throw Error('模组操作参数无效');
}
function includes(query,...values){return values.some(v=>typeof v==='string'&&v.toLowerCase().includes(query.toLowerCase()));}
function signature(items){
  return createHash('sha256').update(JSON.stringify(items.map(i=>[i.key,i.digest||null,i.size]).sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
}
function memoized(fn){
  const cache=new Map();return id=>{if(!cache.has(id))cache.set(id,fn(id));return cache.get(id);};
}
async function restoreNoReplace(from,to,digest){
  await noLinks(from);await noLinks(to);
  await fs.mkdir(path.dirname(to),{recursive:true});
  const expected=await fs.lstat(from);
  if(!expected.isFile()||await hash(from,'sha512')!==digest)throw stale();
  await fs.link(from,to).catch(error=>{if(error.code==='EEXIST')throw Error('目标文件已经存在，请重新检查');throw error;});
  const atTarget=await fs.lstat(to),atSource=await fs.lstat(from);
  const matches=stat=>stat.isFile()&&stat.dev===expected.dev&&stat.ino===expected.ino&&stat.birthtimeMs===expected.birthtimeMs;
  if(!matches(atTarget)||!matches(atSource)||await hash(to,'sha512')!==digest)
    throw Error('恢复时文件发生变化，已保留回收区副本。请核对当前模组和回收记录。');
  try{await fs.unlink(from);return true;}catch{return false;} // The restored file and its receipt remain available if cleanup is busy.
}
function location(paths,item){
  const name=item.state==='legacy'?item.name+'.disabled':item.name;
  return inside(item.state==='disabled'?paths.disabled:paths.active,name);
}
const bin=c=>path.join(path.dirname(c.paths.active),'.hxz-removed-mods');
async function receipt(c,tag){
  if(!uuid.test(tag))throw stale();
  const dir=inside(bin(c),tag),record=path.join(dir,'receipt.json'),payload=path.join(dir,'removed.jar');
  await noLinks(record);await noLinks(payload);
  const value=await json(record);
  if(!safeName(value.name)||!['active','legacy','disabled'].includes(value.state)||!/^[a-f0-9]{128}$/.test(value.digest)||
    !(await fs.lstat(payload)).isFile())throw stale();
  return {dir,payload,...{name:value.name,state:value.state,digest:value.digest}};
}

export function createAssistantModActions({home,snapshot,lock,authorize,search=searchMods,versions=modVersions,version=modVersion,transfer=download,now=Date.now}){
  const tickets=new Map(),inventory=createResourceInventory(home),active=new Set();
  async function context(id){
    if(typeof id!=='string'||!id||id.length>255||/[\\/:\x00-\x1f]|[. ]$/.test(id))throw Error('请选择一个已安装的实例');
    const {settings,instances,sessions}=await snapshot();
    if(!instances?.some(i=>i.id===id)||!settings?.gameRoot)throw Error('此实例已移动或尚未安装');
    const root=path.resolve(settings.gameRoot),paths=await instanceFilePaths(settings,id,'mods');
    if(paths.shared)throw Error('此实例使用共享模组目录，请在实例管理中核对影响范围');
    if(sessions?.some(g=>g.instance===id&&g.root&&path.resolve(g.root).toLowerCase()===root.toLowerCase()))throw Error('请先关闭这个实例的游戏');
    const meta=await readVersion(root,id),target=instanceTarget(meta);
    target.loaderVersion=loaderVersion(meta,target.loader);
    const {items}=await inventory.scan(settings,id,'mod');
    return {id,root,settings,paths,target,items,stamp:signature(items)};
  }
  function issue(c,action){
    for(const [k,v] of tickets)if(v.expires<=now())tickets.delete(k);
    if(tickets.size>=256)tickets.delete(tickets.keys().next().value);
    const token=randomUUID();
    tickets.set(token,{...action,id:c.id,root:c.root,platform:JSON.stringify(c.target),stamp:c.stamp,expires:now()+10*60_000});
    return token;
  }
  function validate(c,t){
    if(t.expires<=now())throw Error('这项操作已过期，请重新预览');
    if(c.id!==t.id||c.root!==t.root||JSON.stringify(c.target)!==t.platform||c.stamp!==t.stamp)throw stale();
  }
  function undoReceipt(c,action){
    const undoToken=issue(c,{...action,undo:true});
    return {undoToken,undoExpiresAt:tickets.get(undoToken).expires};
  }
  async function additionOptions(c,query){
    if(!c.target.loader)throw Error('这个实例使用原版 Minecraft，请先选择安装了模组加载器的实例');
    const found=await search(query,0,c.target.minecraft,c.target.loader);
    const projects=(found?.hits||[]).filter(hit=>/^[a-zA-Z0-9]{1,32}$/.test(hit.project_id)&&hit.project_type==='mod'&&hit.client_side!=='unsupported').slice(0,5);
    const catalog={version:memoized(version),versions:memoized(versions)},choices=[],unavailable=[];
    await parallel(projects,async(project,i)=>{
      const group=choices[i]=[];
      try{
        const matches=(await catalog.versions(project.project_id)).filter(r=>matchingRelease(r,project.project_id,c.target));
        const stable=matches.find(r=>r.version_type==='release');
        const releases=[...new Set([...(stable?[stable]:[]),...matches])].slice(0,2);
        for(const release of releases){
          try{
            const files=await reviewedFiles(c.target,c.items,project.project_id,release.id,catalog);
            if(!files.length){unavailable.push(project.title+' 的这组文件已安装');continue;}
            const names=files.map(f=>f.name);
            group.push({token:issue(c,{kind:'add',files,project:project.project_id,release:release.id}),
              title:project.title+' · '+release.version_number,detail:[c.target.minecraft,c.target.loader,
                {release:'正式版',beta:'Beta',alpha:'Alpha'}[release.version_type],'写入 '+files.length+' 个文件'].filter(Boolean).join(' · '),files:names});
          }catch(e){unavailable.push(e.message);}
        }
      }catch(e){unavailable.push(e.message);}
    },2);
    const options=choices.flat();
    return {options,message:options.length?'请选择要安装的项目和版本，清单包含本次需要安装的依赖。':
      (unavailable[0]||'没有找到匹配此 Minecraft 版本和加载器的模组。')};
  }
  async function removeOptions(c,query){
    const results=c.items.filter(i=>i.digest&&includes(query,i.name,i.slug,i.title)).slice(0,12),options=[];
    for(const i of results){
      const assessment=i.enabled?await assessModChange({base:path.dirname(c.paths.active),target:c.target,data:home,remove:i.name}):{risks:[],partial:false};
      const warnings=assessment.risks.map(r=>r.detail);
      if(assessment.partial)warnings.push('部分依赖声明无法自动核对');
      const detail=[i.enabled?'已启用':'已停用',i.slug,i.version,'移至本实例的模组回收区',...warnings].filter(Boolean).join(' · ');
      options.push({token:issue(c,{kind:'remove',key:i.key,digest:i.digest,impact:assessment.risks.map(r=>r.id).sort().join(',')}),
        title:i.title||i.name,detail,files:[i.name]});
    }
    return {options,message:options.length?'移除所选文件后仍可在本实例恢复。':'没有找到与名称、文件名或模组 ID 匹配的本地文件。'};
  }
  async function restoreOptions(c,query){
    const directory=bin(c);await noLinks(directory);
    const entries=await fs.readdir(directory,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    const options=[];
    for(const entry of entries){
      if(!entry.isDirectory()||!uuid.test(entry.name))continue;
      const saved=await receipt(c,entry.name).catch(()=>null);
      if(!saved||!includes(query,saved.name))continue;
      const digest=await hash(saved.payload,'sha512'),impact=await restoringImpact(c,saved);
      const changed=digest!==saved.digest?'回收后文件内容已变化，确认将恢复当前这份文件（SHA-512 '+digest.slice(0,16)+'…）':'';
      options.push({token:issue(c,{kind:'restore',tag:entry.name,recordedDigest:saved.digest,digest,name:saved.name,state:saved.state,impact}),title:saved.name,
        detail:[saved.state==='active'?'恢复到启用列表':'恢复为停用状态',changed,impact].filter(Boolean).join(' · '),files:[saved.name]});
      if(options.length===12)break;
    }
    return {options,message:options.length?'请选择要恢复的文件。':'回收区中没有匹配的文件。'};
  }
  async function restoringImpact(c,saved){
    if(saved.state!=='active')return '';
    try{
      const assessment=await assessModChange({base:path.dirname(c.paths.active),target:c.target,data:home,additions:[{file:saved.payload,name:saved.name}]});
      return [...assessment.risks.map(r=>r.detail),...(assessment.partial?['部分依赖声明无法自动核对']:[])].join(' · ');
    }catch{return '无法读取完整的模组声明，恢复后请执行启动前检查';}
  }
  async function execute(input,undo){
    keys(input,['id','token']);const {id,token}=input,t=tickets.get(token);
    if(!t||t.id!==id||!!t.undo!==undo||t.expires<=now())throw Error('这项操作已过期或属于另一实例，请重新预览');
    const permission=t.kind==='add'&&undo?'remove':t.kind;
    await authorize(permission);
    if(active.has(id))throw Error('这个实例已有操作进行中');
    active.add(id);
    try{return await lock(id,async()=>{
      const c=await context(id);validate(c,t);
      const recheck=async()=>{validate(await context(id),t);await authorize(permission);};
      if(t.kind==='add'){
        if(undo){
          await undoPublishedMods(c,t.files,t.owners,{home,recheck,authorize:()=>authorize(permission)});tickets.delete(token);
          return {message:'已撤回本次安装的 '+t.files.length+' 个文件，可从本实例的模组回收区恢复。'};
        }
        const files=await reviewedFiles(c.target,c.items,t.project,t.release,{versions,version});
        if(JSON.stringify(files)!==JSON.stringify(t.files))throw Error('目录版本或依赖清单已变化，请重新预览');
        const owners=await publishMods(c,files,c.items,{home,transfer,recheck,authorize:()=>authorize(permission),inventory});
        const fresh={...c,stamp:signature([...c.items,...files.map(f=>({key:'active/'+f.name,digest:f.sha512,size:f.size}))])};
        tickets.delete(token);return {message:'已安装 '+files.map(f=>f.name).join('、')+'。',
          ...undoReceipt(fresh,{kind:'add',files,owners})};
      }
      if(t.kind==='restore'){
        const saved=await receipt(c,t.tag);
        if(saved.name!==t.name||saved.state!==t.state||saved.digest!==(t.recordedDigest||t.digest)||await hash(saved.payload,'sha512')!==t.digest)throw stale();
        if(c.items.some(i=>i.name.toLowerCase()===saved.name.toLowerCase()))throw Error('实例中已有同名文件，回收的文件仍在 .hxz-removed-mods/'+t.tag+'/removed.jar，请先核对');
        if(!t.undo&&await restoringImpact(c,saved)!==t.impact)throw stale();
        await recheck();const cleared=await restoreNoReplace(saved.payload,location(c.paths,saved),t.digest);
        if(cleared){await fs.rm(path.join(saved.dir,'receipt.json'),{force:true}).catch(()=>{});await fs.rmdir(saved.dir).catch(()=>{});}
        tickets.delete(token);return {message:'已恢复 '+saved.name+'。'};
      }
      const entry=await resolveEntry(c.paths,t.key);
      if(await hash(entry.file,'sha512')!==t.digest)throw stale();
      if(entry.enabled){
        const assessment=await assessModChange({base:path.dirname(c.paths.active),target:c.target,data:home,remove:entry.name});
        if(assessment.risks.map(r=>r.id).sort().join(',')!==t.impact)throw stale();
      }
      const state=t.key.split('/')[0],owner=[entry.stat.dev,entry.stat.ino,entry.stat.birthtimeMs].join('/');
      await recheck();
      const {tag}=await captureMod(c,{source:entry.file,name:entry.name,state,digest:t.digest,owner,beforeCapture:()=>authorize(permission)});
      tickets.delete(token);
      const fresh={...c,stamp:signature(c.items.filter(i=>i.key!==t.key))};
      return {message:'已移除 '+entry.name+'，可从本实例的模组回收区恢复。',...undoReceipt(fresh,{kind:'restore',tag,digest:t.digest,name:entry.name,state})};
    });}finally{active.delete(id);}
  }
  return {
    async options(input){
      keys(input,['id','intent']);const {id,intent}=input;keys(intent,['kind','query']);
      if(!['add','remove','restore'].includes(intent.kind)||typeof intent.query!=='string'||intent.query.length>120||
        /[\x00-\x1f]/.test(intent.query)||(!intent.query.trim()&&intent.kind!=='restore'))throw Error('请输入要查找的模组名称或 ID');
      await authorize(intent.kind);
      const c=await context(id),q=intent.query.trim();
      if(intent.kind==='add')return additionOptions(c,q);
      return intent.kind==='remove'?removeOptions(c,q):restoreOptions(c,q);
    },
    apply:input=>execute(input,false),undo:input=>execute(input,true)
  };
}
