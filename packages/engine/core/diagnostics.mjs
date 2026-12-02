import fs from 'node:fs/promises';
import path from 'node:path';
import {gameCrashIssue} from './player-errors.mjs';
export function errorEvidence(text){
 const lines=text.split(/\r?\n/);
 // Keep exception context, not a tail of every line containing the word "error".
 const findings=[];
 for(let i=0;i<lines.length;i++){
  if(/\bWARN(?:ING)?\b|Attempt to query job object information failed/i.test(lines[i]))continue;
  if(/Exception in thread|^Caused by:|\bFATAL\b|\bERROR\b|^Description:|OutOfMemoryError|UnsupportedClassVersionError|InvalidPathException|ModLoadingException|Agent_OnLoad|Error opening zip|architecture mismatch|Connection refused|UnknownHostException|Connection timed out|Disconnected|Failed to connect/i.test(lines[i])){
   findings.push(lines.slice(Math.max(0,i-1),Math.min(lines.length,i+5)).join('\n'));i+=3;
  }
 }
 return [...new Set(findings)].slice(0,8).join('\n\n');
}
export function redactDiagnostic(text,secrets=[]){for(const secret of secrets)if(secret)text=text.split(secret).join('[凭据已隐藏]');return text.replace(/((?:accessToken|clientToken|authorization|password|refreshToken)["'\s:=]+)(?:Bearer\s+)?[^\s,"'}]+/gi,'$1[已隐藏]').replace(/(--accessToken\s+)\S+/g,'$1[已隐藏]').replace(/([?&](?:token|key|auth)=)[^&\s]+/gi,'$1[已隐藏]');}
export function crashHints(text,code,issue=gameCrashIssue(text,code)){const hints=[];for(const [pattern,message] of [
 [/Error opening zip file or JAR manifest missing.*\?{2,}/i,'外置登录组件路径编码损坏：日志路径出现连续问号，Java 未能加载 agent，游戏尚未启动。更新启动器以使用相对路径；重新安装模组或调整内存不能解决此错误。'],
 [/Error opening zip file or JAR manifest missing(?!.*\?{2,})|agent library failed Agent_OnLoad/i,'Java 登录组件加载失败：检查日志中 agent 文件是否存在、完整或被安全软件隔离，使用启动器重新校验组件。'],
 [/Platform\/architecture mismatch|windows\/x86[\s\S]*Windows amd64|Windows amd64[\s\S]*windows\/x86/i,'Java 与本机库位数不一致：64 位 Java 必须配套 x64 本机库。重新校验游戏依赖；无需删除存档。'],
 [/UnknownHostException|ENOTFOUND|EAI_AGAIN/i,'域名解析失败：核对服务器地址，检查本机 DNS；仅此错误不能证明服务器停服。'],
 [/Connection refused|ECONNREFUSED/i,'目标端口拒绝连接：核对服务器端口，请管理员确认服务已启动且端口开放。'],
 [/Connection timed out|ETIMEDOUT|ReadTimeoutException/i,'连接或读取超时：可能是线路、网络拥塞或服务端无响应；尝试备用入口，并向管理员提供发生时间和目标地址。'],
 [/Outdated client|Outdated server|Incompatible client|mismatched mod|Failed to synchronize registry|Registry remapping failed/i,'客户端与服务器版本或模组注册表不一致：校验并更新同一服务器整合包，向管理员确认服务端版本。'],
 [/OutOfMemoryError|Could not reserve enough space|Native memory allocation/i,'内存分配失败：关闭后台程序，调整实例内存；32位Java通常只能使用约1–1.5GB。'],[/UnsupportedClassVersionError|class file version|requires Java/i,'Java版本不匹配：在实例配置中自动匹配该游戏要求的Java，或选择对应主版本。'],[/Mixin.*(?:failed|error)|ModLoadingException|Missing.*depend|Incompatible.*mod/i,'模组或依赖可能不兼容：检查证据中的模组名称与必需依赖，保留备份后逐项排查。'],[/Invalid session|AuthenticationException|Failed to verify username/i,'账号认证失败：重新登录皮肤站账号并选择角色；离线模式不能进入要求在线认证的服务器。']])if(pattern.test(text))hints.push(message);if(['graphics','mixin','classLinkage','renderEntity'].includes(issue.code))hints.push(issue.message);if((Number(code)>>>0)===0xc0000005)hints.push('Java或本机库发生访问冲突：检查JVM崩溃报告，尝试同版本其他发行版Java与显卡驱动。');if(!hints.length)hints.push('日志不足以确认原因。请把本次错误证据和诊断报告提交反馈；服务器内部故障需管理员结合服务端日志确认。');return hints;}
const modId='[a-z][a-z0-9_-]{0,63}';
const releaseVersion='[0-9][A-Za-z0-9.+_-]{0,63}';
const requirement='(?:any|(?:above|below) '+releaseVersion+'|'+releaseVersion+'(?: or (?:above|below)(?:, and (?:above|below) '+releaseVersion+')?)?)';
const dependencyFailure=new RegExp('^Failure message: Mod ('+modId+') (requires|only supports) ('+modId+') ('+requirement+')$');
const currentDependency=new RegExp('^Currently, ('+modId+') is (not installed|'+releaseVersion+')$');

// Forge and NeoForge put actionable failures after the exception, in one section per issue.
function loaderFailures(lines) {
 const summaries=[],dependencies=[];
 let mod='',detailCount=0,sectionCount=0,dependency;
 for(const line of lines) {
  if(line.startsWith('-- ')){
   if(/^-- (?:System Details|Mod List) --$/i.test(line))break;
   mod=/^-- (?:Mod loading issue for:|MOD)\s+([\w.-]+) --$/i.exec(line)?.[1]||'';
   detailCount=0;dependency=undefined;
   if(mod)sectionCount++;
   continue;
  }
  if(!mod||sectionCount>12||detailCount>=4)continue;
  const detail=line.trim();
  if(!/^(?:Failure message:|Exception message:|Currently,)/i.test(detail))continue;
  if(/^Exception message:\s*(?:<No associated exception found>|MISSING EXCEPTION MESSAGE|null)\s*$/i.test(detail))continue;
  if(detail.startsWith('Failure message:')){
   dependency=undefined;
   const match=dependencyFailure.exec(detail);
   if(match && match[1]===mod && dependencies.length<12){
    dependency={modId:mod,dependencyId:match[3],relation:match[2]==='requires'?'requires':'supports',requirement:match[4]};
    dependencies.push(dependency);
   }
  }else if(dependency){
   const current=currentDependency.exec(detail);
   if(current?.[1]===dependency.dependencyId)dependency.installedVersion=current[2]==='not installed'?null:current[2];
  }
  if(!detailCount)summaries.push('模组 '+mod);
  summaries.push(detail.slice(0,500));detailCount++;
 }
 if(sectionCount>12)summaries.push('另有 '+(sectionCount-12)+' 项，请查看完整报告。');
 return {summaries,dependencies};
}

// Do not include world positions, named players or the renderer/mod inventory.
function reportSubject(lines, description) {
 const block=/\bblock entity\b/i.test(description),entity=/\bentity\b/i.test(description);
 if(!entity)return '';
 let section=false;
 for(const line of lines){
  if(line.startsWith('-- ')){
   section=block?/^-- Block [Ee]ntity (?:Details|being (?:ticked|rendered)) --$/i.test(line)
    :/^-- Entity (?:being (?:ticked|rendered)|Details) --$/i.test(line);
  }else if(section){
   const id=/^\s*(?:Name|Entity Type):\s*([a-z0-9_.-]+:[a-z0-9_./-]+)(?:\s|$)/.exec(line)?.[1];
   if(id)return (block?'方块实体: ':'实体类型: ')+id;
  }
 }
 return '';
}

function minecraftCause(text, dedicated) {
 const marker = text.lastIndexOf('---- Minecraft Crash Report ----');
 if (!dedicated && marker < 0) return '';
 const lines = (marker >= 0 ? text.slice(marker) : text).split(/\r?\n/);
 const start = lines.findIndex(line => /^Description:\s*\S/.test(line));
 if (start < 0) return '';
 const evidence = [lines[start].slice(0, 400)];
 for (let i=start+1;i<lines.length;i++) {
  const line=lines[i];
  if (/^(?:-- |A detailed walkthrough|_{3,}|-{6,})/.test(line)) break;
  if (/^(?:Caused by:|(?:[\w$]+\.)+[\w$]+(?:Exception|Error|WindowInitFailed)\b)/.test(line)){
   if(evidence.length>=14)evidence.splice(2,1);
   evidence.push(line.slice(0, 500));
  }
 }
 const failures=/^Description:\s*Mod loading/i.test(evidence[0])?loaderFailures(lines):null;
 if(failures)evidence.push(...failures.summaries);
 const subject=reportSubject(lines,evidence[0]);if(subject)evidence.push(subject);
 const screen = lines.find(line => /^\s*Screen name:\s*[\w.$]+\s*$/.test(line));
 if (screen) evidence.push(screen.trim().slice(0, 220));
 return {summary:evidence.join('\n'),dependencies:failures?.dependencies||[]};
}

function processCause(text) {
 let fatal = [], jvm = '', graphics = '', inFatal = false;
 const explicitJvm = /^(?:Error occurred during initialization of VM|(?:Error:\s*)?(?:could not reserve|invalid (?:maximum|initial) heap|Could not find or load main class|Error opening zip file or JAR manifest missing)|FATAL ERROR in native method:|agent library failed Agent_OnLoad|Unexpected error .*AddToSystemClassLoaderSearch)/i;
 for (const raw of text.split(/\r?\n/)) {
  const line = raw.trim();
  if(/^GLFW error (?:65542|65543|65544|65545):/i.test(line))graphics=line.slice(0,500);
  if (explicitJvm.test(line) && jvm.length < 2000) jvm += line.slice(0, 500) + '\n';
  if (/Exception in thread "(?:main|Render thread|Server thread|Client thread)"|(?:\/FATAL\]|\[FATAL\]|level="FATAL")/i.test(line)) {
   fatal = [line.slice(0, 600)]; inFatal = true;
  } else if (inFatal && /^(?:Caused by:|(?:[\w$]+\.)+[\w$]+(?:Exception|Error)\b)/.test(line)) {
   if (fatal.length < 16) fatal.push(line.slice(0, 500));
  } else if (/\/(?:WARN|INFO|ERROR|DEBUG)\]|\[(?:WARN|INFO|ERROR|DEBUG)\]|level="(?:WARN|INFO|ERROR|DEBUG)"/i.test(line)) {
   inFatal = false;
  }
 }
 return jvm.trim() || fatal.join('\n') || graphics;
}
async function readLog(file, fromStart) {
 const stat = await fs.lstat(file);
 if (!stat.isFile() || stat.isSymbolicLink()) throw Error('非普通日志文件');
 const handle = await fs.open(file, 'r');
 try {
  const buffer = Buffer.alloc(Math.min(stat.size, 256*1024));
  const {bytesRead} = await handle.read(buffer, 0, buffer.length, fromStart ? 0 : Math.max(0, stat.size-buffer.length));
  return buffer.toString('utf8', 0, bytesRead);
 } finally { await handle.close(); }
}
export async function crashReport({cwd,id,started,code,signal,logs,secrets,java,sessionKey,version}){
 const files=[];
 for(const directory of [cwd,path.join(cwd,'crash-reports'),path.join(cwd,'logs')]){try{const stat=await fs.lstat(directory);if(!stat.isDirectory()||stat.isSymbolicLink())continue;for(const entry of await fs.readdir(directory)){if(!/^(?:crash-.*\.txt|hs_err_pid\d+\.log|latest\.log|debug\.log)$/.test(entry))continue;const file=path.join(directory,entry),info=await fs.lstat(file);if(info.isFile()&&!info.isSymbolicLink()&&info.mtimeMs>=started-3000)files.push({file,mtime:info.mtimeMs});}}catch{}}
 files.sort((a,b)=>b.mtime-a.mtime);
 const reports=[];
 for(const item of files.slice(0,5)){
  try{
   const content=redactDiagnostic(await readLog(item.file,/^(?:crash-|hs_err_)/.test(path.basename(item.file))),secrets);
   reports.push({path:item.file,content});
  }catch{}
 }
 const log=redactDiagnostic(logs.join('\n'),secrets);
 const primary=reports.filter(r=>path.basename(r.path).startsWith('crash-'));
 const streams=[log,...reports.filter(r=>!primary.includes(r)).map(r=>r.content)];
 const cause=primary.map(r=>minecraftCause(r.content,true)).find(Boolean)
   ||streams.map(text=>minecraftCause(text,false)).find(Boolean);
 const summary=cause?.summary||streams.map(processCause).find(Boolean)||'';
 const mixinOwners=new Set();
 for(const line of summary.split('\n')){
  if(!/\b(?:MixinApplyError|MixinTransformerError|InvalidInjectionException|InvalidMixinException|InjectionError)\b/.test(line))continue;
  const owner=/\bfrom mod ([a-z][a-z0-9_-]{0,63})(?=\]|->|\s|$)/.exec(line);
  if(owner && mixinOwners.size<12)mixinOwners.add(owner[1]);
 }
 const issue=gameCrashIssue(summary,code);
 return {id,code,sessionKey,signal:signal||'',version,cwd,java,created:Date.now(),issue,hints:crashHints(summary,code,issue),reports,log,summary,dependencies:cause?.dependencies||[],mixinOwners:[...mixinOwners]};
}
export function diagnosticText(report){return [['HXZ Launcher',report.version,'· 游戏异常诊断'].filter(Boolean).join(' '),'实例: '+report.id,'退出码: '+report.code+' · 信号: '+report.signal,'Java: '+report.java,report.issue?.title,report.summary,'提示（推测，不代表确定原因）:',...report.hints,'','启动器日志:',report.log,...report.reports.flatMap(r=>['','报告: '+path.basename(r.path),r.content])].join('\n');}
