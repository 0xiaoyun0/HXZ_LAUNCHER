import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {hash,parallel} from '../packages/engine/core/io.mjs';
import {readVersion} from '../packages/engine/core/minecraft.mjs';
import {instanceTarget} from '../packages/engine/core/mod-plan.mjs';
import {loaderVersion} from '../packages/engine/core/room-instance.mjs';
import {installedModRisks,readInstalledModJar} from '../packages/engine/core/mod-risks.mjs';
import {matchesModVersion} from '../packages/engine/core/mod-compat-manifest.mjs';
import {instanceFilePaths,resolveEntry,toggleInstanceFile} from '../packages/engine/core/instance-files.mjs';
import {modVersions,searchMods} from '../packages/engine/core/catalog.mjs';

const dependencies=new Set(['missing-dependency','dependency-version']);
const conflicts=new Set(['duplicate-mod','incompatible','declared-conflict']);
const publicId=value=>typeof value==='string'&&/^[\w-]{1,100}$/.test(value);
const catalogId=value=>typeof value==='string'&&/^[A-Za-z0-9]{1,32}$/.test(value);
const stamp=s=>[s.size,s.ctimeMs,s.mtimeMs,s.ino].join(':');
function whileRequested(promise,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const aborted=()=>reject(Error('已取消本次查询'));
    signal.addEventListener('abort',aborted,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',aborted));
  });
}
function request(input,allowed){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k))||
    typeof input.id!=='string'||!input.id||input.id.length>255||/[\\/:\x00-\x1f]/.test(input.id)||['.','..'].includes(input.id))throw Error('实例修复参数无效');
  return input.id;
}
function response(c,status,message,extra={}){
  return {instance:c.instance,risks:c.risks,shared:c.shared,running:c.running,incomplete:c.incomplete,status,message,...extra};
}
function fileStamp(file,stat){return file+'\0'+stamp(stat);}
async function activeState(dir,exclude=''){
  const rows=[];
  for(const item of await fs.readdir(dir,{withFileTypes:true})){
    if(!/\.jar$/i.test(item.name)||item.name===exclude)continue;
    rows.push(fileStamp(item.name,await fs.lstat(path.join(dir,item.name))));
  }
  return createHash('sha256').update(rows.sort().join('\n')).digest('hex');
}
function indexFile(release){
  const jars=(release.files||[]).filter(f=>typeof f.filename==='string'&&/^[-\w .+()]+\.jar$/i.test(f.filename)&&
    /^[a-f0-9]{128}$/i.test(f.hashes?.sha512)&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=256*1024**2);
  return jars.find(f=>f.primary)||jars[0];
}
const guidance='请在这个实例的模组管理中核对现有文件，选择保留的版本。';

export function createDependencyRepair({data,snapshot,lock,install,authorize=async()=>{},search=searchMods,versions=modVersions,now=Date.now}){
  const tickets=new Map(),working=new Map();
  async function context(id){
    const state=await snapshot(),settings=state.settings,game=state.instances?.find(i=>i.id===id);
    if(!game||!settings?.gameRoot)throw Error('此实例已移走，请重新选择实例');
    const paths=await instanceFilePaths(settings,id,'mods');
    const metadata=await readVersion(settings.gameRoot,id),baseTarget=instanceTarget(metadata);
    const target={...baseTarget,loaderVersion:loaderVersion(metadata,baseTarget.loader)};
    let incomplete=false;
    const risks=(await installedModRisks(settings,id,metadata,{data,onError:()=>{incomplete=true;}}))
      .filter(r=>dependencies.has(r.kind)||conflicts.has(r.kind));
    const root=path.resolve(settings.gameRoot);
    const running=(state.sessions||[]).some(s=>s.instance===id&&typeof s.root==='string'&&path.resolve(s.root).toLowerCase()===root.toLowerCase());
    return {settings,root,paths,instance:{id,name:game.name||id},target,risks,shared:paths.shared,running,incomplete};
  }
  function issue(c,risk,payload,duration=10*60_000){
    for(const [key,ticket] of tickets)if(ticket.expires<=now())tickets.delete(key);
    if(tickets.size>=512)tickets.delete(tickets.keys().next().value);
    const token=randomUUID();
    tickets.set(token,{root:c.root,id:c.instance.id,target:JSON.stringify(c.target),riskId:risk?.id,expires:now()+duration,...payload});
    return token;
  }
  function ticketFor(id,token,undo){
    const ticket=tickets.get(token);
    if(!ticket||ticket.id!==id||ticket.expires<=now()||(ticket.kind==='undo')!==undo)throw Error('这项选择已过期或属于其他实例，请重新检查');
    return ticket;
  }
  function bound(c,ticket){
    if(c.root!==ticket.root||JSON.stringify(c.target)!==ticket.target)throw Error('游戏目录或实例版本已改变，请重新检查');
    if(c.shared||c.running)throw Error(c.shared?'请在实例管理中处理共享模组目录':'请先关闭这个实例的游戏');
  }
  function inProgress(id,operation){
    if(working.has(id))throw Error('这个实例正在处理另一项操作');
    const controller=new AbortController();working.set(id,controller);
    return Promise.resolve().then(()=>operation(controller.signal)).finally(()=>working.delete(id));
  }
  async function localChoices(c,risk,signal){
    const options=[];
    for(const relative of risk.files||[]){
      signal.throwIfAborted();
      if(!/^mods\/[^/\\]+\.jar$/i.test(relative))continue;
      const key='active/'+relative.slice(5),item=await resolveEntry(c.paths,key);
      const archive=await readInstalledModJar(item.file,c.target.loader);
      const replacing=risk.kind==='dependency-version';
      if(replacing&&(archive.uncertain||archive.mods.length!==1||archive.nestedMods.length))continue;
      const implicated=archive.mods.filter(m=>replacing
        ?(m.id===risk.dependencyId||m.aliases.includes(risk.dependencyId))&&matchesModVersion(c.target.loader,m.version,risk.requirement)===false
        :risk.matched.some(known=>known.id===m.id));
      if(!implicated.length||!item.stat.isFile())continue;
      const detail=implicated.map(m=>m.id+' '+m.version).join('、')+(replacing?' · 停用后重新检查并安装所需版本':'');
      const digest=await hash(item.file,'sha512');signal.throwIfAborted();
      const token=issue(c,risk,{kind:'disable',key,digest,stamp:stamp(item.stat)});
      options.push({kind:'disable',token,title:'停用 '+item.name,detail,filename:item.name});
    }
    return options;
  }
  async function onlineChoices(c,risk,signal,writable){
    const {minecraft,loader}=c.target;
    const result=await whileRequested(search(risk.dependencyId,0,minecraft,loader),signal);
    signal.throwIfAborted();
    const normalize=value=>String(value||'').toLowerCase().replace(/[-_\s]/g,'');
    const named=hit=>[hit.slug,hit.title].some(value=>normalize(value)===normalize(risk.dependencyId));
    const hits=(result?.hits||[]).filter(hit=>catalogId(hit.project_id)&&hit.project_type==='mod'&&hit.client_side!=='unsupported'&&
      typeof hit.title==='string'&&(!hit.versions||hit.versions.includes(minecraft))).sort((a,b)=>Number(named(b))-Number(named(a))).slice(0,5);
    const groups=new Array(hits.length);let unavailable=0;
    await parallel(hits,async(hit,index)=>{
      signal.throwIfAborted();
      groups[index]=[];
      let releases;
      try{releases=await whileRequested(versions(hit.project_id,{signal}),signal);}
      catch{signal.throwIfAborted();unavailable++;return;}
      signal.throwIfAborted();
      const available=[];
      for(const release of releases){
        if(release.project_id!==hit.project_id||!catalogId(release.id)||typeof release.version_number!=='string'||
          (release.status&&release.status!=='listed')||!release.game_versions?.includes(minecraft)||!release.loaders?.includes(loader))continue;
        const file=indexFile(release);
        if(!file)continue;
        const candidate={title:hit.title.slice(0,150),projectId:hit.project_id,versionId:release.id,
          versionNumber:release.version_number.slice(0,150),filename:file.filename,sha512:file.hashes.sha512.toLowerCase(),size:file.size};
        const match=matchesModVersion(loader,release.version_number,risk.requirement);
        available.push({candidate,rank:match===true?0:match===null?1:2});
      }
      // A project's display version can differ from the embedded mod version.
      // Rank that hint for discovery; only the staged JAR can certify the constraint.
      for(const {candidate} of available.sort((a,b)=>a.rank-b.rank).slice(0,3)){
        const token=writable?issue(c,risk,{kind:'install',candidate}):undefined;
        groups[index].push({kind:writable?'install':'manage',token,title:candidate.title,detail:minecraft+' · '+loader,
          projectId:candidate.projectId,versionId:candidate.versionId,versionNumber:candidate.versionNumber,filename:candidate.filename});
      }
    },2);
    if(hits.length&&unavailable===hits.length)throw Error('暂时无法读取候选项目的版本列表，请稍后重试');
    return groups.flat();
  }
  async function choose(id,riskId,signal){
    const c=await context(id),risk=c.risks.find(r=>r.id===riskId);
    signal.throwIfAborted();
    if(!risk)return response(c,c.incomplete?'manage':'resolved',c.incomplete?'部分文件无法核对。'+guidance:'当前检查已找不到这项风险。',{options:[]});
    const writable=!c.running&&!c.shared,canInstall=writable&&!c.incomplete&&risk.kind==='missing-dependency';
    const options=writable&&(conflicts.has(risk.kind)||risk.kind==='dependency-version')?await localChoices(c,risk,signal):[];
    let offline=false;
    if(dependencies.has(risk.kind)){
      try{options.push(...await onlineChoices(c,risk,signal,canInstall));}
      catch(error){signal.throwIfAborted();if(!options.length)throw error;offline=true;}
    }
    signal.throwIfAborted();
    if(options.some(o=>o.token))
      return response(c,'ready',canInstall?'选择候选后，将先核验安装包声明的模组 ID 和版本。':
        (offline?'在线候选暂不可用。':'')+(risk.kind==='dependency-version'?'可以先停用旧依赖，再按复检结果安装所需版本。':'请选择要停用的一个文件。'),{risk,options});
    const reason=c.shared?'此实例使用共享模组目录。':c.running?'这个实例正在运行。':c.incomplete?'部分模组未能完成检查。':
      risk.kind==='dependency-version'?'替换已安装版本需要先处理旧文件。':'暂未找到能直接处理的候选。';
    return response(c,'manage',reason+guidance,{risk,options});
  }
  async function after(c,status,message,extra){
    // The mutation has completed. A refresh race must not turn success into a second write on retry.
    try{return response(await context(c.instance.id),status,message,extra);}
    catch{return response({...c,risks:[],incomplete:true},status,message+' 请重新打开实例预检。',extra);}
  }
  async function apply(id,token,undo,signal){
    await authorize();
    const saved=ticketFor(id,token,undo);
    return lock(id,async()=>{
      const c=await context(id);bound(c,saved);signal.throwIfAborted();
      if(undo){
        const item=await resolveEntry(c.paths,saved.key).catch(()=>null);
        if(!item)return response(c,'manage','上次停用的文件已移走。'+guidance);
        if(await hash(item.file,'sha512')!==saved.digest||await activeState(c.paths.active)!==saved.active)
          return response(c,'manage','停用后的文件或启用列表已经改变。'+guidance);
        signal.throwIfAborted();
        await authorize();signal.throwIfAborted();
        await toggleInstanceFile(c.settings,id,'mods',saved.key);tickets.delete(token);
        return after(c,'restored','已恢复刚才停用的模组。');
      }
      const risk=c.risks.find(r=>r.id===saved.riskId);
      if(!risk){tickets.delete(token);return response(c,c.incomplete?'manage':'resolved',c.incomplete?'部分文件无法核对。'+guidance:'这项风险已解决或条件已变化，请查看当前检查结果。');}
      if(saved.kind==='disable'){
        if(!risk.files?.includes('mods/'+saved.key.slice(7)))throw Error('这个文件已不属于该风险，请重新选择');
        const item=await resolveEntry(c.paths,saved.key);
        if(stamp(item.stat)!==saved.stamp)throw Error('所选文件已改变，请重新选择');
        const [digest,active]=await Promise.all([hash(item.file,'sha512'),activeState(c.paths.active,item.name)]);
        if(digest!==saved.digest||stamp((await resolveEntry(c.paths,saved.key)).stat)!==saved.stamp)throw Error('所选文件已改变，请重新选择');
        signal.throwIfAborted();
        await authorize();signal.throwIfAborted();
        await toggleInstanceFile(c.settings,id,'mods',saved.key);tickets.delete(token);
        const undoToken=issue(c,null,{kind:'undo',key:'disabled/'+item.name,digest,active},30*60_000);
        return after(c,'applied','已停用 '+item.name+'。',{undoToken});
      }
      if(c.incomplete||risk.kind!=='missing-dependency')return response(c,'manage',guidance);
      const revalidate=async()=>{
        signal.throwIfAborted();const fresh=await context(id);bound(fresh,saved);
        if(fresh.incomplete||!fresh.risks.some(r=>r.id===risk.id))
          throw Object.assign(Error('依赖或实例内容已改变，请重新检查。'),{code:'MOD_REPAIR_MANAGE'});
        await authorize();
        signal.throwIfAborted();
      };
      try{
        await install({settings:c.settings,id,target:c.target,risk,candidate:saved.candidate,data,signal,revalidate});
      }catch(error){
        if(error.code==='MOD_REPAIR_MANAGE')return response(c,'manage',error.message);
        throw error;
      }
      tickets.delete(token);return after(c,'applied','已将核验通过的依赖安装到此实例。');
    });
  }
  return {
    async inspect(input){const c=await context(request(input,['id']));return response(c,'ready','');},
    candidates(input){const id=request(input,['id','riskId']);if(!publicId(input.riskId))throw Error('请先选择当前检查中的风险');return inProgress(id,s=>choose(id,input.riskId,s));},
    apply(input){const id=request(input,['id','token']);return inProgress(id,s=>apply(id,input.token,false,s));},
    undo(input){const id=request(input,['id','token']);return inProgress(id,s=>apply(id,input.token,true,s));},
    cancel(input){const id=request(input,['id']);const job=working.get(id);job?.abort(Error('已取消本次实例操作'));return {cancelled:!!job};}
  };
}
