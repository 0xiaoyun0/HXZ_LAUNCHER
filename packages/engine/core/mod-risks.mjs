import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import yauzl from 'yauzl';
import {inside,json,noLinks,parallel,writeJSON} from './io.mjs';
import {instanceTarget} from './mod-plan.mjs';
import {loaderVersion} from './room-instance.mjs';
import {fabricManifest,neoForgeManifest,matchesModVersion} from './mod-compat-manifest.mjs';
import {declaredModRisks,dependencyOverrides} from './mod-compatibility.mjs';
import {hasPinnedModSource} from './mod-source-evidence.mjs';
import {modRiskRules} from './mod-risk-rules.mjs';

const toml = 'META-INF/neoforge.mods.toml', jarjar = 'META-INF/jarjar/metadata.json';
const inventoryVersion = 3;
const indexLimit=16*1024*1024;
const nestedLimit=32*1024*1024;
const digest = text => createHash('sha256').update(text).digest('hex');
const cachePath = (data,dir,kind) => data && path.join(data,'cache','mod-risks',digest(dir)+'.'+kind+'.json');

// yauzl asks for two small reads per directory entry. Read ahead once per block
// so a cold modpack scan reads the ZIP index without seeking for every class.
export class MetadataReader extends yauzl.RandomAccessReader {
  constructor(file,size){super();this.file=file;this.size=size;this.start=0;this.page=Buffer.alloc(0);}
  read(buffer,offset,length,position,callback){
    if(!Number.isSafeInteger(position)||position<0||position>this.size){
      queueMicrotask(()=>callback(Error('无效的模组 ZIP 目录位置')));return;
    }
    const copy=()=>this.page.copy(buffer,offset,position-this.start,position-this.start+length);
    if(position>=this.start && position+length<=this.start+this.page.length){
      queueMicrotask(()=>callback(null,copy()));
      return;
    }
    const page=Buffer.allocUnsafe(Math.min(Math.max(length,65536),this.size-position));
    this.file.read(page,0,page.length,position).then(({bytesRead})=>{
      this.page=page.subarray(0,bytesRead);this.start=position;callback(null,copy());
    },callback);
  }
  _readStreamForRange(start,end){
    const file=this.file;
    return Readable.from((async function*(){
      for(let offset=start;offset<end;){
        const buffer=Buffer.allocUnsafe(Math.min(65536,end-offset));
        const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
        if(!bytesRead)throw Error('模组文件已改变');
        offset+=bytesRead;yield buffer.subarray(0,bytesRead);
      }
    })());
  }
}

async function bytes(zip,entry,limit){
  if(!entry || entry.uncompressedSize>limit)throw Error('模组元数据过大或缺失');
  const chunks=[];
  for await(const part of await zip.openReadStreamPromise(entry))chunks.push(part);
  return Buffer.concat(chunks);
}
const fabricFile='fabric.mod.json', header='META-INF/MANIFEST.MF';
async function archiveDeclarations(zip,loader,libraries,budget,depth=0){
  if(zip.entryCount>65000)throw Error('模组目录过大');
  const entries=new Map();
  for await(const entry of zip.eachEntry()){
    if([toml,jarjar,header,fabricFile].includes(entry.fileName)||entry.fileName.endsWith('.jar'))
      entries.set(entry.fileName,entry);
  }
  const record={mods:[],nestedMods:[],bundled:[],uncertain:false};
  const read=async(name,limit=256*1024)=>(await bytes(zip,entries.get(name),limit)).toString();
  let children=[];
  if(loader==='fabric'){
    if(!entries.has(fabricFile))return record;
    const descriptor=fabricManifest(await read(fabricFile));
    record.mods=descriptor.mods;children=descriptor.nested.map(file=>({path:file}));
  }else{
    if(entries.has(toml)){
      const body=await read(toml);
      const manifest=body.includes('${file.jarVersion}')&&entries.has(header)?await read(header):'';
      const version=manifest.match(/^Implementation-Version:[ \t]*(.+)$/im)?.[1]?.trim();
      record.mods=neoForgeManifest(body,version);
    }
    if(entries.has(jarjar))children=JSON.parse(await read(jarjar)).jars;
  }
  for(const dep of children){
    const entry=entries.get(dep.path);
    const lib=libraries.find(l=>dep.identifier?.group===l.group&&dep.identifier?.artifact===l.artifact);
    const declared=dep.version?.artifactVersion;
    let confirmed=false;
    try{
      if(!entry||depth>=4||entry.uncompressedSize>nestedLimit||entry.uncompressedSize>budget.remaining||budget.count++>=128)
        throw Error('嵌套模组超过检查范围');
      budget.remaining-=entry.uncompressedSize;
      const inner=await yauzl.fromBufferPromise(await bytes(zip,entry,nestedLimit),{autoClose:false});
      try{
        const child=await archiveDeclarations(inner,loader,libraries,budget,depth+1);
        record.nestedMods.push(...child.mods,...child.nestedMods);
        record.bundled.push(...child.bundled);
        if(child.uncertain)record.uncertain=true;
        confirmed=lib&&child.mods.some(m=>m.id===lib.id&&m.version===declared);
      }finally{inner.close();}
    }catch{record.uncertain=true;}
    if(lib)record.bundled.push({id:lib.id,version:confirmed?declared:null});
  }
  return record;
}
async function rangeDigest(handle,start,end){
  const sum=createHash('sha256'),block=Buffer.allocUnsafe(Math.min(65536,end-start));
  for(let pos=start;pos<end;){
    const {bytesRead}=await handle.read(block,0,Math.min(block.length,end-pos),pos);
    if(!bytesRead)throw Error('模组文件已改变');
    sum.update(block.subarray(0,bytesRead));pos+=bytesRead;
  }
  return sum.digest('hex');
}

async function inspectJar(file,size,libraries,loader,review){
  const handle=await fs.open(file,'r');
  try{
    const reader=new MetadataReader(handle,size);
    const zip=await yauzl.fromRandomAccessReaderPromise(reader,size,{autoClose:false});
    try{
      const declarations=()=>archiveDeclarations(zip,loader,libraries,{remaining:64*1024*1024,count:0});
      if(!review)return await declarations();
      // Before the first lazy entry, yauzl's cursor is the start of the complete
      // central directory, including ZIP64 archives. Its records include each
      // entry's name, lengths and decoded CRC, including the nested JAR itself.
      const start=zip.readEntryCursor;
      let stamp=null;
      if(Number.isSafeInteger(start)&&start>=0&&start<size&&size-start<=indexLimit){
        stamp=start>=reader.start&&reader.start+reader.page.length>=size
          ?digest(reader.page.subarray(start-reader.start,size-reader.start)):await rangeDigest(handle,start,size);
      }
      let row=review.previous;
      if(!stamp||row?.stamp!==stamp){
        const parsed=await declarations();
        row={...parsed,stamp:stamp||digest(JSON.stringify(parsed))};
      }
      if(row.mods.some(hasPinnedModSource)||review.related.some(s=>row.mods.some(m=>m.id===s.id&&m.version===s.version))){
        // An exact upstream commit link requires verification of every byte.
        const sha256=await rangeDigest(handle,0,size);
        if(sha256!==row.sha256)row={...row,sha256};
      }
      return row;
    }
    finally{zip.close();}
  }finally{await handle.close();}
}
export async function readInstalledModJar(file,loader){
  await noLinks(file);
  const stat=await fs.lstat(file);
  if(!stat.isFile()||!['neoforge','fabric'].includes(loader))throw Error('不能核验此加载器的模组文件');
  return inspectJar(file,stat.size,[],loader);
}

async function configured(base,mod){
  if(!mod.config)return true;
  for(const relative of [mod.config,mod.template].filter(Boolean)){
    try{
      const file=inside(base,relative);await noLinks(file);
      const stat=await fs.stat(file);
      if(!stat.isFile()||stat.size>256*1024)return false;
      const values=[];
      for(const raw of (await fs.readFile(file,'utf8')).split(/\r?\n/)){
        const line=raw.replace(/[#;].*$/,'').trim();
        if(!line)continue;
        const split=line.indexOf('=');
        if(split<1)return false;
        if(line.slice(0,split).trim()===mod.key)values.push(line.slice(split+1).trim());
      }
      return values.length===0 ? mod.defaultValue : values.length===1 && values[0]==='true';
    }catch(error){if(error.code!=='ENOENT')return false;}
  }
  return mod.defaultValue;
}

async function inventory(base,rules,data,loader){
  const dir=path.join(base,'mods');await noLinks(dir);
  const entries=await fs.readdir(dir,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  const files=entries.filter(e=>e.isFile()&&/\.jar$/i.test(e.name));
  if(files.length>10000)throw Error('模组数量超过本次检查范围');
  const libraries=rules.map(rule=>rule.library).filter(Boolean);
  const related=rules.flatMap(rule=>rule.relatedSources||[]);
  const key=digest(JSON.stringify([inventoryVersion,loader,libraries,related.map(s=>[s.id,s.version])]));
  const cache=cachePath(data,dir,'metadata'),old=cache?await json(cache).catch(()=>null):null;
  const next=Object.create(null),rows=[];
  if(entries.some(e=>e.isSymbolicLink()&&/\.jar$/i.test(e.name)))
    rows.push({mods:[],nestedMods:[],bundled:[],uncertain:true,unreadable:true});
  let changed=!old||old.key!==key||Object.keys(old.files||{}).length!==files.length;
  await parallel(files,async entry=>{
    const file=path.join(dir,entry.name),stat=await fs.lstat(file);
    if(!stat.isFile())return;
    const previous=old?.key===key?old.files?.[entry.name]:null;
    let row;
    try{row=await inspectJar(file,stat.size,libraries,loader,{previous,related});}
    catch{row={mods:[],nestedMods:[],bundled:[],uncertain:true,unreadable:true};}
    if(row!==previous)changed=true;
    next[entry.name]=row;rows.push({...row,file:'mods/'+entry.name});
  },6);
  if(cache&&changed&&!rows.some(row=>row.uncertain))await writeJSON(cache,{key,files:next}).catch(()=>{});
  return rows;
}

export async function installedModRisks(settings,id,metadata,{data,rules=modRiskRules,onError,onInventory}={}){
  const target=instanceTarget(metadata),loader=loaderVersion(metadata,target.loader);
  const relevant=rules.filter(r=>r.platform.minecraft===target.minecraft&&r.platform.loader===target.loader&&r.platform.loaderVersion===loader);
  if(!['neoforge','fabric'].includes(target.loader))return [];
  try{
    const instance=inside(settings.gameRoot,'versions/'+id);
    const base=settings.instanceSettings?.[id]?.isolated===false?settings.gameRoot:instance;
    await noLinks(instance);
    if(!(await fs.stat(path.join(instance,id+'.json'))).isFile())return [];
    const rows=await inventory(base,relevant,data,target.loader);
    onInventory?.(rows);
    const overrides=await dependencyOverrides(base,target.loader);
    if(rows.some(row=>row.uncertain)||!overrides)onError?.(Error('部分模组清单或加载器设置未能完整核对'));
    const results=declaredModRisks(rows,{...target,loaderVersion:loader},overrides);
    for(const rule of relevant){
      const lib=rule.library;
      if(lib && rows.some(r=>r.unreadable||r.mods.some(m=>m.id===lib.id)||r.bundled.some(m=>m.id===lib.id&&m.version!==lib.version)))continue;
      const matches=[];
      for(const mod of rule.mods){
        const owners=rows.filter(r=>r.mods.some(m=>m.id===mod.id));
        if(owners.length!==1||!owners[0].mods.some(m=>m.id===mod.id&&m.version===mod.version))continue;
        if(lib&&!owners[0].bundled.some(m=>m.id===lib.id&&m.version===lib.version))continue;
        if(await configured(base,mod))matches.push({mod,stamp:owners[0].stamp});
      }
      if(!matches.length)continue;
      const matched=matches.map(({mod:{id,version}})=>({id,version}));
      if(lib)matched.push({id:lib.id,version:lib.version});
      const references=(rule.relatedSources||[]).filter(source=>{
        const owners=rows.filter(r=>r.mods.some(m=>m.id===source.id));
        return owners.length===1&&owners[0].sha256===source.sha256&&owners[0].mods.some(m=>m.id===source.id&&m.version===source.version);
      }).map(source=>source.source);
      results.push({id:rule.id,title:rule.title,detail:rule.detail,action:rule.action,matched,configPaths:matches.map(m=>m.mod.config).filter(Boolean),
        evidence:[...rule.evidence,...matches.map(m=>m.mod.release).filter(Boolean),...references],fix:rule.fix,
        fingerprint:digest(JSON.stringify([rule.id,rule.revision,matched,matches.map(m=>m.stamp)]))});
    }
    return results;
  }catch(error){if(error.code!=='ENOENT')onError?.(error);return [];} // An advisory must never prevent launching.
}

export async function confirmModRisks(data,instance,risks,ask,{incomplete=false}={}){
  if(incomplete&&!risks.length)return true;
  const file=cachePath(data,instance,'ack');
  const previous=await json(file).catch(()=>null);
  const known=new Set(typeof previous?.accepted==='string'?previous.accepted.split('.').filter(Boolean):[]);
  const unconfirmed=risks.filter(r=>!known.has(r.fingerprint));
  if(unconfirmed.length&&!await ask(unconfirmed))return false;
  const next=incomplete?known:new Set();
  for(const risk of risks)next.add(risk.fingerprint);
  const accepted=[...next].sort().join('.');
  if(accepted!==previous?.accepted&&(accepted||previous))await writeJSON(file,{accepted}).catch(()=>{});
  return true;
}

// Compare the same declarations the preflight uses before making a staged JAR visible to Minecraft.
export async function assessModChange({base,target,data,remove,additions=[]}){
  if(!['fabric','neoforge'].includes(target.loader))return {risks:[],partial:true};
  const rules=modRiskRules.filter(r=>r.platform.minecraft===target.minecraft&&r.platform.loader===target.loader&&r.platform.loaderVersion===target.loaderVersion);
  const rows=await inventory(base,rules,data,target.loader),overrides=await dependencyOverrides(base,target.loader);
  const before=declaredModRisks(rows,target,overrides);
  const excluded=new Set((Array.isArray(remove)?remove:remove?[remove]:[]).map(name=>'mods/'+name));
  const next=rows.filter(r=>!excluded.has(r.file));
  for(const {file,name} of additions){
    const record=await readInstalledModJar(file,target.loader);
    if(!record.mods.length||record.uncertain)throw Error('不能核实 '+name+' 的客户端加载器声明，请在实例管理中核对');
    next.push({...record,file:'mods/'+name});
  }
  const known=new Set(before.map(r=>r.fingerprint));
  return {risks:declaredModRisks(next,target,overrides).filter(r=>!known.has(r.fingerprint)),
    partial:!overrides||next.some(row=>row.uncertain||row.mods.some(mod=>mod.id==='connector'))};
}

export async function validateModAddition({base,target,risk,staged,filename,data}) {
  const addition=await readInstalledModJar(staged,target.loader);
  const provides=addition.mods.filter(mod=>mod.id===risk.dependencyId || mod.aliases.includes(risk.dependencyId));
  if (addition.uncertain || provides.length!==1 || matchesModVersion(target.loader,provides[0].version,risk.requirement)!==true)
    throw Error('下载文件未能证明它提供所需的模组 ID 和版本。请在实例管理中核对。');
  const rules=modRiskRules.filter(r=>r.platform.minecraft===target.minecraft && r.platform.loader===target.loader && r.platform.loaderVersion===target.loaderVersion);
  const rows=await inventory(base,rules,data,target.loader), overrides=await dependencyOverrides(base,target.loader);
  if (!overrides || rows.some(row=>row.uncertain) || rows.some(row=>[...row.mods,...row.nestedMods].some(m=>m.id==='connector')))
    throw Error('此实例的依赖声明无法完整核对，请在实例管理中处理');
  const before=declaredModRisks(rows,target,overrides);
  if (!before.some(r=>r.id===risk.id)) throw Error('原依赖问题已改变，请重新检查');
  const after=declaredModRisks([...rows,{...addition,file:'mods/'+filename}],target,overrides);
  if (after.some(r=>r.id===risk.id)) throw Error('此文件无法解决已选的依赖问题，请检查其他版本');
  const known=new Set(before.map(r=>r.id));
  if (after.some(r=>!known.has(r.id))) throw Error('此版本会引入另一项依赖或冲突，请在实例管理中处理');
}
