import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parse} from 'smol-toml';
import {noLinks} from './io.mjs';
import {matchesModVersion} from './mod-compat-manifest.mjs';
import {resolveModSourceEvidence} from './mod-source-evidence.mjs';

// Pack authors can replace dependency declarations in these loader settings.
// Leave overridden consumers to the loader, including overrides we cannot read.
export async function dependencyOverrides(base,loader){
  const file=path.join(base,'config',loader==='fabric'?'fabric_loader_dependencies.json':'fml.toml');
  try{
    await noLinks(file);
    const stat=await fs.stat(file);
    if(!stat.isFile()||stat.size>1024*1024)return null;
    const raw=await fs.readFile(file,'utf8');
    const overrides=loader==='fabric'?JSON.parse(raw).overrides:parse(raw).dependencyOverrides;
    return new Set(Object.keys(overrides||{}));
  }catch(error){return error.code==='ENOENT'?new Set():null;}
}
function references(mods){
  const links=new Map();
  for(const mod of mods){
    const info=resolveModSourceEvidence(mod);
    if(!info)continue;
    for(const item of [info.source,...info.declaredURLs].filter(Boolean))
      links.set(item.url,{label:mod.id+' · '+item.label,url:item.url});
  }
  return [...links.values()];
}

export function declaredModRisks(rows,target,overrides){
  const primary=rows.flatMap(row=>row.mods.map(mod=>({...mod,file:row.file,sha256:row.sha256})));
  const nested=rows.flatMap(row=>row.nestedMods.map(mod=>({...mod,file:row.file,nested:true})));
  const provide=new Map(),results=[];
  const builtin=target.loader==='fabric'
    ?[{id:'minecraft',version:target.minecraft},{id:'fabricloader',version:target.loaderVersion},{id:'java',version:''}]
    :[{id:'minecraft',version:target.minecraft},{id:'neoforge',version:target.loaderVersion}];
  for(const mod of [...primary,...nested,...builtin]){
    for(const key of new Set([mod.id,...(mod.aliases||[])])){
      if(!provide.has(key))provide.set(key,[]);
      provide.get(key).push(mod);
    }
  }
  const seen=new Set();
  function note(kind,title,detail,action,mods,declaration){
    const files=[...new Set(mods.map(m=>m.file).filter(Boolean))].sort();
    const versions=new Map();
    for(const mod of mods){
      if(!versions.has(mod.id))versions.set(mod.id,new Set());
      if(mod.version)versions.get(mod.id).add(mod.version);
    }
    const matched=[...versions].sort(([a],[b])=>a.localeCompare(b)).map(([id,values])=>({id,version:[...values].sort().join(' / ')}));
    const key=JSON.stringify([kind,declaration,mods.map(m=>[m.id,m.version,m.file]).sort(),files]);
    const fingerprint=createHash('sha256').update(key).digest('hex');
    if(seen.has(fingerprint))return;
    seen.add(fingerprint);
    results.push({id:kind+'-'+fingerprint.slice(0,16),kind,title,detail,action,files,matched,
      dependencyId:declaration.id,requirement:declaration.range,relation:declaration.kind,
      evidence:references(mods),configPaths:[],fix:null,fingerprint});
  }
  for(const [id,list] of provide){
    const copies=list.filter(mod=>!mod.nested&&mod.file&&mod.id===id);
    if(new Set(copies.map(m=>m.file)).size>1)note('duplicate-mod','多个模组文件声明同一 ID',
      id+' 出现在多个启用的文件中：'+copies.map(m=>m.file+'（'+(m.version||'版本未知')+'）').sort().join('、')+'。',
      '在实例模组页核对文件，保留适用于整合包的版本。',copies,{id,range:null,kind:'duplicate'});
  }
  if(!overrides)return results;
  // Nested JARs are loader candidates. They satisfy possible providers; their mere
  // presence does not prove that they will load or make their own dependencies mandatory.
  const incomplete=rows.some(row=>row.uncertain)||provide.has('connector');
  for(const mod of primary){
    if(overrides.has(mod.id))continue;
    for(const dep of mod.dependencies){
      if(dep.id===mod.id)continue;
      const candidates=provide.get(dep.id)||[];
      const range=Array.isArray(dep.range)?dep.range.join(' 或 '):dep.range;
      const title=dep.id+' '+range,related=[mod,...candidates];
      if(dep.kind==='required'&&!candidates.length){
        if(!incomplete)note('missing-dependency','缺少必需模组',mod.id+' 声明需要 '+title+'，当前未找到已启用的提供者。',
          '安装适配此实例的依赖版本，或恢复整合包原有模组。',[mod],dep);
        continue;
      }
      if(!candidates.length)continue;
      const answers=candidates.map(m=>matchesModVersion(target.loader,m.version,dep.range));
      if(dep.kind==='required'&&!incomplete&&answers.every(a=>a===false)){
        note('dependency-version','已安装版本不满足依赖',mod.id+' 需要 '+title+'，已找到的版本均不在声明范围内。',
          '核对依赖版本与加载器，选择满足整合包要求的一组版本。',related,dep);
      }else if(dep.kind!=='required'&&answers.every(a=>a===true)&&candidates.some(m=>!m.nested)){
        const soft=dep.kind==='discouraged';
        note(soft?'declared-conflict':'incompatible',soft?'作者提示模组组合可能冲突':'模组声明了不兼容组合',
          mod.id+(soft?' 的清单建议避免与 ':' 的清单声明不能与 ')+title+' 同时加载。',
          '在实例模组页核对这两个模组，先停用其中一个或选择声明兼容的版本。',related,dep);
      }
    }
  }
  return results.sort((a,b)=>a.id.localeCompare(b.id));
}
