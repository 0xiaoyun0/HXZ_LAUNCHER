import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {inside,noLinks,parallel} from '../packages/engine/core/io.mjs';
import {argfile,snapshotTrial,snapshotTrialJdk,trialJdk,launchArgs} from './repair-trial-inputs.mjs';
import {clientEntrypoints} from './repair-trial-class.mjs';
import {sourceProject} from './assistant-source-project.mjs';
import {probePath,titleProbe,crashFingerprint,sameCrash,compareTrials} from './repair-trial-probe.mjs';

const sha=v=>createHash('sha256').update(v).digest('hex');
const toml=(id,title)=>'modLoader="javafml"\nloaderVersion="[4,5)"\nlicense="All rights reserved"\n[[mods]]\nmodId="'+id+'"\nversion="1.0.0"\ndisplayName='+JSON.stringify(title)+'\n';
async function archive(files){
  const zip=new yazl.ZipFile(),result=buffer(zip.outputStream);
  for(const [key,v] of files)zip.addBuffer(Buffer.from(v),key,{mtime:new Date(2000,0,1),forceDosTimestamp:true});
  zip.end();return result;
}
async function checkedRead(file,limit){
  await noLinks(file);
  const h=await fs.open(file,'r');
  try{const s=await h.stat();if(!s.isFile()||s.nlink!==1||s.size>limit)throw Error('试验返回了异常文件');return await h.readFile();}finally{await h.close();}
}
async function writePrivate(root,relative,value){
  const f=inside(root,relative);await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f,value,{flag:'wx'});return f;
}
async function privateScratch(gameRoot,broker){
  const locations=[os.tmpdir(),path.join(os.homedir(),'AppData','Local','Temp'),path.join(path.parse(gameRoot).root,'Temp')];
  const choices=[];
  for(const location of new Set(locations)){
    try{
      const p=await fs.realpath(location),v=await fs.statfs(p);
      choices.push({p,available:v.bsize*v.bavail});
    }catch{/* A drive need not have a Temp folder. */}
  }
  for(const {p} of choices.sort((a,b)=>b.available-a.available)){
    let dir;
    try{
      dir=await fs.mkdtemp(path.join(p,'hxz-repair-'));
      await promisify(execFile)(broker,['private-root',dir],{windowsHide:true,timeout:15000});
      return dir;
    }catch{if(dir)await fs.rmdir(dir).catch(()=>{});}
  }
  throw Error('无法创建仅供此次试验使用的临时目录，请检查 Windows 临时盘的权限和可用空间。');
}
// The only executable started by Node is the signed-build broker, never a model-supplied Java process.
export async function runTrialJvm({broker,inputs,writable,jdk,tool,args,cwd,controls,seconds,signal}){
  signal?.throwIfAborted();
  const key=randomUUID(),argPath=await writePrivate(inputs,'arguments/'+key+'.txt',argfile(args));
  const control=await fs.mkdtemp(path.join(controls,'phase-'));
  const sys=process.env.SystemRoot,bin=path.join(jdk,'bin'),exe=path.join(bin,tool+'.exe');
  if(!['java','javac'].includes(tool))throw Error('试验工具无效');
  const env={SystemRoot:sys,windir:sys,PATH:[bin,path.join(sys,'System32')].join(';'),TEMP:path.join(writable,'tmp'),TMP:path.join(writable,'tmp'),
    USERPROFILE:writable,LOCALAPPDATA:writable,APPDATA:writable,PROGRAMDATA:path.join(writable,'systemdata')};
  const worker=spawn(broker,[inputs,writable,exe,argPath,cwd,String(seconds),control],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  worker.stdin.end();
  let tail='',early='';const take=chunk=>{const t=chunk.toString();if(early.length<8192)early=(early+t).slice(0,8192);tail=(tail+t).slice(-300000);};
  worker.stdout.on('data',take);worker.stderr.on('data',take);
  const stop=()=>void fs.writeFile(path.join(control,'cancel'),'1').catch(()=>{});
  signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
  const watchdog=setTimeout(stop,(seconds+10)*1000);watchdog.unref();
  const hard=setTimeout(()=>worker.kill(),(seconds+25)*1000);hard.unref();
  try{
    const code=await new Promise((ok,bad)=>{worker.once('error',bad);worker.once('close',ok);});
    signal?.throwIfAborted();
    return {code:code>0x7fffffff?code-0x100000000:code,early,tail,window:await fs.stat(path.join(control,'window')).then(st=>st.isFile(),()=>false)};
  }finally{signal?.removeEventListener('abort',stop);clearTimeout(watchdog);clearTimeout(hard);}
}
function compileMessage(result,base){
  const text=result.early.replaceAll(base,'[试验]').replaceAll(base.replaceAll('\\','/'),'[试验]').replace(/[\x00-\x08\x0b-\x1f]/g,' ').slice(0,1800);
  return text.trim()||'Java 退出码 '+result.code;
}
function unavailableJvm(code){
  const status=new Map([[-1073741515,'隔离 JDK 的本机运行库无法加载。'],[-1073741502,'Windows 无法初始化隔离 JDK 的运行库。'],
    [-1073741816,'Windows 无法建立有效的隔离进程句柄。'],[126,'Windows 隔离进程未能启动。']]).get(code);
  if(!status)return;
  const error=Error(status+' 请检查或重新安装 x64 JDK 21 及 Microsoft Visual C++ 运行库后重试。');error.trialUnavailable=true;throw error;
}
async function compiledClasses(root,project){
  const classes=[],probeFile=probePath+'.class';
  let observer,count=0,total=0;
  async function visit(dir){
    for(const e of await fs.readdir(dir,{withFileTypes:true})){
      if(++count>512)throw Error('补丁生成的类过多');
      const f=path.join(dir,e.name);
      if(e.isDirectory()){await visit(f);continue;}
      if(!e.isFile()||!e.name.endsWith('.class'))throw Error('编译器产物含不支持的文件');
      const name=path.relative(root,f).split(path.sep).join('/');
      const bytes=await checkedRead(f,512*1024);
      if((total+=bytes.length)>2*1024**2)throw Error('补丁编译产物超过上限');
      if(name===probeFile){observer=bytes;continue;}
      if(!name.startsWith(project.folder))throw Error('编译产物必须留在此补丁的 Java 包内');
      clientEntrypoints(bytes,project.modid,name===project.folder+'ClientRepair.class');
      classes.push([name,bytes]);
    }
  }
  await visit(root);
  if(!observer||!classes.some(([p])=>p===project.folder+'ClientRepair.class'))throw Error('缺少观测器或客户端主类');
  const descriptor='META-INF/neoforge.mods.toml';
  let config=toml(project.modid,project.title)+'[[dependencies.'+project.modid+']]\nmodId="minecraft"\ntype="required"\nversionRange="[1.21.1]"\nside="CLIENT"\n';
  if(project.mixins.length){
    const name=project.modid+'.mixins.json';
    config+='[[mixins]]\nconfig="'+name+'"\n';
    classes.push([name,JSON.stringify({required:true,minVersion:'0.8',compatibilityLevel:'JAVA_21',package:project.folder.replaceAll('/','.').slice(0,-1)+'.mixin',client:project.mixins})]);
  }
  classes.push([descriptor,config],...project.files.map(f=>['META-INF/hxz-source/'+f.path,f.content]));
  return {artifact:await archive(classes),observer:await archive([[probeFile,observer],[descriptor,toml('hxz_trial_probe','HXZ title observer')]])};
}
async function reports(game){
  const dir=path.join(game,'crash-reports');await noLinks(dir);
  const list=await fs.readdir(dir,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  const texts=[];
  for(const e of list.filter(e=>e.isFile()&&/^crash-[\w .-]+\.txt$/i.test(e.name)).slice(0,3))
    texts.push((await checkedRead(inside(dir,e.name),8*1024**2)).toString('utf8').slice(0,100000));
  return texts.join('\n');
}
export async function runSourceTrial(request){
  return runIsolatedSourceTrial(request,path.join(import.meta.dirname,'resources','repair-trial','TrialBox.exe'));
}
// The explicit broker argument is for the native acceptance runner. IPC supplies no path.
export async function runIsolatedSourceTrial({gameRoot,id,cwd,metadata,files,title,slug,mixins=[],crash,signal,progress},broker,qaEvidence){
  if(process.platform!=='win32')return {phase:'unavailable',message:'此试验需要 Windows AppContainer 和 x64 JDK 21。'};
  let temp,compiled=false,baseline,candidate,step='快照';
  const signature=crashFingerprint(crash);
  const summarize=r=>r&&({exitCode:r.code,matchedCrash:sameCrash(signature,r.crashText),title:r.title,window:r.window});
  const report=(phase,message,extra={})=>({phase,message,compiled,baseline:summarize(baseline),candidate:summarize(candidate),
    fingerprint:signature?{exception:signature.exception,frame:signature.frame}:null,...extra});
  try{
    const p=sourceProject({kind:'sourcePatch',title,slug:slug||files?.[0]?.path?.split('/')[3],files,mixins});
    const project={...p,folder:'town/hxz/repair/'+p.slug+'/',modid:'hxzfix_'+p.slug},originalJdk=await trialJdk();
    if(!await fs.stat(broker).then(s=>s.isFile(),()=>false))return report('unavailable','此安装包缺少 Windows 隔离试验组件。');
    signal?.throwIfAborted();
    temp=await privateScratch(gameRoot,broker);
    const inputs=path.join(temp,'input'),controls=path.join(temp,'host'),build=path.join(temp,'build'),classes=path.join(build,'classes');
    await Promise.all([inputs,controls,classes,path.join(build,'tmp')].map(p=>fs.mkdir(p,{recursive:true})));
    const jdk=await snapshotTrialJdk(originalJdk,inputs,signal);
    const s=await snapshotTrial({gameRoot,id,cwd,metadata,inputs,signal,progress});
    step='编译';progress?.({label:step,status:'running',detail:'使用实例实际加载器、游戏类和模组依赖编译 Java 源码。'});
    const nonce=randomUUID(),sources=[];
    for(const f of files)sources.push(await writePrivate(inputs,'src/'+f.path,f.content));
    sources.push(await writePrivate(inputs,'src/'+probePath+'.java',titleProbe(nonce)));
    const cp=[...s.extra,...s.libs,s.game,...s.modNames.map(m=>inside(inputs,'mods/'+m))].join(';');
    const compiler=await runTrialJvm({broker,inputs,controls,jdk,writable:build,cwd:build,tool:'java',seconds:120,signal,
      args:['-Xmx768m','-Dfile.encoding=UTF-8','-Duser.language=en','-Dsun.stdout.encoding=UTF-8','-Dsun.stderr.encoding=UTF-8','-Djava.io.tmpdir='+path.join(build,'tmp'),
        '-m','jdk.compiler/com.sun.tools.javac.Main','-proc:none','-implicit:none','-encoding','UTF-8','-source','21','-target','21','-classpath',cp,'-d',classes,...sources]});
    if(compiler.code!==0){unavailableJvm(compiler.code);return report('failed','隔离编译失败：'+compileMessage(compiler,temp));}
    const output=await compiledClasses(classes,project);compiled=true;
    const digest=sha(output.artifact);
    async function launch(label,patched){
      step=label;progress?.({label,status:'running',detail:patched?'用已固定摘要的补丁试启动。':'相同离线身份和模组快照，先重现原始异常。'});
      const game=path.join(temp,patched?'candidate':'baseline'),mods=path.join(game,'mods'),native=path.join(game,'natives');
      await Promise.all([mods,native,path.join(game,'tmp')].map(d=>fs.mkdir(d,{recursive:true})));
      await parallel(s.modNames,async name=>{signal?.throwIfAborted();await fs.copyFile(inside(inputs,'mods/'+name),inside(mods,name));},8);
      for(const f of s.natives)await fs.copyFile(f,path.join(native,path.basename(f)));
      await fs.writeFile(path.join(game,'options.txt'),'onboardAccessibility:false\nfullscreen:false\nrenderDistance:2\n',{flag:'wx'});
      await writePrivate(mods,'hxz-trial-observer.jar',output.observer);
      if(patched)await writePrivate(mods,project.modid+'.jar',output.artifact);
      const run=await runTrialJvm({broker,inputs,controls,jdk,tool:'java',cwd:game,writable:game,args:launchArgs(s,game),seconds:360,signal});
      if(qaEvidence)await qaEvidence(label,run,game);
      if(!run.window)unavailableJvm(run.code);
      if(run.code===123)throw Error('隔离进程达到写入限制或可用磁盘空间过低，已结束此次试启动。');
      return {code:run.code,window:run.window,title:run.tail.includes('HXZ_TITLE_STABLE_'+nonce),crashText:await reports(game)};
    }
    baseline=await launch('原样复现',false);
    if(baseline.code===124)return report('inconclusive','原样副本在六分钟内未结束，无法确认原始崩溃。');
    candidate=await launch('候选试启动',true);
    const verdict=compareTrials(signature,baseline,candidate);
    if(verdict.phase==='passed')await s.recheck();
    return report(verdict.phase,verdict.message,verdict.phase==='passed'?{artifact:output.artifact,digest,recheck:s.recheck}:{});
  }catch(e){
    return report(signal?.aborted?'cancelled':step==='快照'||e.trialUnavailable?'unavailable':'failed',signal?.aborted?'试验已取消。':String(e.message||e).slice(0,1500));
  }finally{
    if(temp)await fs.rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:250}).catch(()=>{});
  }
}
