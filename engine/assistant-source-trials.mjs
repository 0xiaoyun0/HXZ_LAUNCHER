import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {noLinks,hash,parallel} from '../packages/engine/core/io.mjs';
import {instanceFilePaths} from '../packages/engine/core/instance-files.mjs';
import {readVersion} from '../packages/engine/core/minecraft.mjs';
import {instanceTarget} from '../packages/engine/core/mod-plan.mjs';
import {loaderVersion} from '../packages/engine/core/room-instance.mjs';
import {sourceProject} from './assistant-source-project.mjs';
import {logSanitizer} from './assistant-log-privacy.mjs';

export function sourceTrialContext(snapshot,latest){
  return async(id,created)=>{
    const [state,crash]=await Promise.all([snapshot(),latest()]);
    if(!state.instances.some(i=>i.id===id)||!crash||crash.id!==id||crash.created!==created)throw Error('崩溃或实例已变化，请重新打开诊断');
    const gameRoot=path.resolve(state.settings.gameRoot),paths=await instanceFilePaths(state.settings,id,'mods'),cwd=path.dirname(paths.active);
    if(paths.shared||!crash.cwd||path.relative(cwd,path.resolve(crash.cwd))!=='')throw Error('试验需要与崩溃记录对应的独立实例');
    const metadata=await readVersion(gameRoot,id),target=instanceTarget(metadata);
    if(target.loader!=='neoforge'||target.minecraft!=='1.21.1')throw Error('当前源码试验支持 Minecraft 1.21.1 的 NeoForge 客户端');
    if(state.sessions?.some(s=>s.instance===id&&s.root&&path.relative(gameRoot,path.resolve(s.root))===''))throw Error('请先退出本实例的游戏');
    return {id,crash,gameRoot,cwd,metadata,loader:loaderVersion(metadata,target.loader),javaPath:state.settings.instanceSettings?.[id]?.javaPath||state.settings.javaPath};
  };
}

// This cost is paid for an explicitly requested trial and install, never during ordinary game startup.
export async function trialFingerprint({cwd,metadata,gameRoot,id},signal){
  const mods=path.join(cwd,'mods');await noLinks(mods);
  const entries=await fs.readdir(mods,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  const active=entries.filter(e=>/\.jar$/i.test(e.name));
  if(active.length>10000)throw Error('实例文件清单过大');
  const rows=[];
  await parallel(active,async entry=>{
    signal?.throwIfAborted();
    if(!entry.isFile())throw Error('试验无法核验链接或特殊模组文件');
    const file=path.join(mods,entry.name);await noLinks(file);
    rows.push([entry.name,await hash(file,'sha256')]);
  },4);
  rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return createHash('sha256').update(JSON.stringify([gameRoot,id,cwd,metadata,rows])).digest('hex');
}

export function createSourceTrials({context,authorize,run,installer,now=Date.now,fingerprint=trialFingerprint}){
  const entries=new Map();let active=null;
  const ttl=15*60000;
  function prune(){
    for(const [key,entry] of entries)if(entry!==active&&entry.expires<=now())entries.delete(key);
  }
  function find({id,token}){
    prune();const entry=entries.get(token);
    if(!entry||entry.id!==id)throw Error('这次试验已过期，请重新预览源码');
    return entry;
  }
  function output(entry){
    return {phase:entry.phase,message:entry.message,steps:[...entry.steps.values()],...(entry.installToken&&{installToken:'s:'+entry.installToken})};
  }
  function summarize(entry,result){
    const record=(label,status,detail)=>entry.steps.set(label,{label,status,detail});
    if(result.compiled===true)record('编译','passed','源码已编译为客户端 JAR。');
    for(const [label,run] of [['原样复现',result.baseline],['候选试启动',result.candidate]]){
      if(!run)continue;
      const passed=label==='原样复现'?run.matchedCrash&&run.exitCode!==0:run.exitCode===0&&run.title&&run.window&&!run.matchedCrash;
      record(label,passed?'passed':'failed',['退出码 '+run.exitCode,run.matchedCrash?'出现原异常':'未观察到原异常',
        run.title?'标题画面已稳定':'未验证标题画面',run.window?'已检测到窗口':'未检测到窗口'].join(' · '));
    }
    if(result.fingerprint)record('对照的异常','passed',[result.fingerprint.exception,result.fingerprint.frame].filter(Boolean).join(' · '));
    if(result.digest)record('试验产物','passed','SHA-256 '+result.digest);
    for(const step of entry.steps.values())if(step.status==='running'){
      if(step.label==='快照'&&result.compiled)step.status='passed';
      else step.status=result.phase==='passed'?'passed':'skipped';
    }
  }
  async function check(entry,signature,signal){
    signal?.throwIfAborted();await authorize();
    if(entries.get(entry.token)!==entry)throw Error('试验授权已失效');
    const current=await context(entry.id,entry.created);
    if(signature&&(await fingerprint(current,signal))!==signature)throw Error('实例的版本或模组已改变，请重新试验');
    signal?.throwIfAborted();return current;
  }
  async function execute(entry,controller){
    const {signal}=controller;
    try{
      const state=await check(entry,null,signal);
      const signature=await fingerprint(state,signal);
      const progress=step=>{
        if(signal.aborted||entry.phase!=='running'||!step||typeof step.label!=='string')return;
        entry.steps.set(step.label,{label:step.label,status:step.status,detail:String(step.detail||'').slice(0,3500)});
      };
      const result=await run({...state,...entry.project,project:entry.project,signal,progress});
      signal.throwIfAborted();
      summarize(entry,result);
      if(result.phase==='passed'){
        await check(entry,signature,signal);
        const token=await installer.acceptTrial({id:entry.id,title:entry.project.title,bytes:result.artifact,
          recheck:async()=>{await check(entry,signature);await result.recheck?.();}});
        signal.throwIfAborted();entry.installToken=token;
      }
      entry.phase=['passed','unavailable','inconclusive','cancelled'].includes(result.phase)?result.phase:'failed';
      entry.message=result.message;
    }catch(error){
      entry.phase=signal.aborted?'cancelled':'failed';
      entry.message=signal.aborted?'已取消试验。正式实例没有安装本次补丁。':String(error.message||'试验失败');
    }finally{
      entry.expires=now()+ttl;entry.controller=null;if(active===entry)active=null;
    }
  }
  return {
    async preview({id,intent}){
      await authorize();const {crashCreated,...source}=intent,project=sourceProject(source);
      await context(id,crashCreated);prune();
      if(entries.size>=12)for(const [key,entry] of entries){if(entry!==active){entries.delete(key);break;}}
      const token=randomUUID();
      entries.set(token,{token,id,project,created:crashCreated,phase:'ready',message:'已准备隔离试验',steps:new Map(),expires:now()+ttl});
      return {message:'先在离线隔离环境编译并对照复现崩溃。验证通过后，可选择将同一份 JAR 安装到此实例。',options:[{
        title:project.title,detail:'NeoForge 1.21.1 · Java 21 · '+project.files.length+' 个源码文件',token,files:project.files}]};
    },
    async start(input){
      await authorize();const entry=find(input);
      if(entry.phase==='running'||entry.phase==='passed')return output(entry);
      if(active)throw Error('已有另一次隔离试验正在运行');
      active=entry;entry.controller=new AbortController();entry.phase='running';entry.message='正在准备隔离实例';entry.steps.clear();
      void execute(entry,entry.controller);return output(entry);
    },
    async status(input){await authorize();return output(find(input));},
    async revision({id,token,created},includeDiagnostics){
      await authorize();const entry=find({id,token});
      if(entry.created!==created||!['failed','inconclusive'].includes(entry.phase))throw Error('只能用本次崩溃已结束的试验改稿');
      await check(entry);
      const lines=['前一版隔离试验',entry.phase==='failed'?'试验失败':'未证实修复'];
      if(includeDiagnostics){
        const clean=logSanitizer([id]);
        const details=[entry.message,...[...entry.steps.values()].map(s=>s.label+' · '+s.status+' · '+s.detail)].join('\n');
        lines.push(details.split(/\r?\n/).map(clean).filter(Boolean).join('\n').slice(0,2200));
      }else lines.push('详细编译与试验日志未获授权。');
      const source=entry.project.files.map(f=>f.path+'\n'+f.content).join('\n');
      lines.push('待修改的上次源码',source.slice(0,10000));
      if(source.length>10000)lines.push('前一版源码已节选。请重新交付完整文件。');
      return lines.join('\n');
    },
    async cancel(input){const entry=find(input);entry.controller?.abort();return output(entry);},
    apply:args=>installer.apply(args),undo:args=>installer.undo(args),
    clear(){active?.controller?.abort();entries.clear();installer.clear();}
  };
}
