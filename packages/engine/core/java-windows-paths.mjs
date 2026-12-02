import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';

const exec=promisify(execFile),glyphCache=new Map(),pending=new Set();
const nonAscii=/[^\x00-\x7f]/u;
const retired='cleanup-pending';
async function unlink(file){try{await fs.unlink(file);}catch(error){if(error.code!=='ENOENT')throw error;}}

// java.exe receives a wide command line, but some Windows JDK launchers convert
// it to the active ANSI code page before the JVM sees it. Probe only characters
// from filesystem paths, never game arguments or account credentials.
async function unsupported(java,version,paths,signal){
  const chars=new Set(paths.join('').match(/[^\x00-\x7f]/gu));
  const key=java+'\0'+version;
  if(!glyphCache.has(key))glyphCache.set(key,new Map());
  const cache=glyphCache.get(key),missing=[...chars].filter(ch=>!cache.has(ch));
  for(let i=0;i<missing.length;i+=256){
    const group=missing.slice(i,i+256);
    const {stderr}=await exec(java.replace(/javaw\.exe$/i,'java.exe'),[
      '-Dsun.stderr.encoding=UTF-8','-Dstderr.encoding=UTF-8','-Dhxz.path.glyphs='+group.join('|'),'-XshowSettings:properties','-version'
    ],{windowsHide:true,timeout:10000,signal,encoding:'utf8'});
    const seen=stderr.match(/^\s*hxz\.path\.glyphs = ([^\r\n]+)$/m)?.[1].split('|');
    for(const [index,ch] of group.entries())cache.set(ch,seen?.[index]===ch);
  }
  return new Set([...chars].filter(ch=>!cache.get(ch)));
}

async function clean(dir){
  // Never recursively delete: directories in this workspace point into the game.
  for(let attempt=0;;attempt++){
    try{
      const info=await fs.lstat(dir);
      if(!info.isDirectory()||info.isSymbolicLink())throw Error('Java 临时目录已被替换：'+dir);
      const entries=await fs.readdir(dir,{withFileTypes:true});
      for(const entry of entries){
        if(entry.name===retired&&entry.isFile())continue;
        if(!/^[df]\d+(?:\.[a-z0-9]+)?$/i.test(entry.name)||!(entry.isFile()||entry.isSymbolicLink()))throw Error('临时路径含有意外文件：'+dir);
      }
      for(const entry of entries)if(entry.name!==retired)await unlink(path.join(dir,entry.name));
      await unlink(path.join(dir,retired));
      await fs.rmdir(dir);pending.delete(dir);return;
    }catch(error){
      if(error.code==='ENOENT'){pending.delete(dir);return;}
      if(!['EBUSY','EACCES','EPERM','ENOTEMPTY'].includes(error.code)||attempt===3)throw error;
      await delay(100*(attempt+1));
    }
  }
}

async function workspace(base){
  const pool=path.join(base,'hxz-java-paths');
  await fs.mkdir(pool,{recursive:true});
  const info=await fs.lstat(pool);
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('Java 临时工作区无效：'+pool);
  // Only retry work explicitly retired by its game session. Other processes
  // can still be playing, including games started by another launcher.
  for(const entry of await fs.readdir(pool,{withFileTypes:true})){
    if(!entry.isDirectory()||entry.isSymbolicLink()||!/^session-[a-z0-9]{6}$/i.test(entry.name))continue;
    const dir=path.join(pool,entry.name);
    const marker=await fs.lstat(path.join(dir,retired)).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(marker?.isFile())await clean(dir).catch(()=>{});
  }
  return fs.mkdtemp(path.join(pool,'session-'));
}

export async function windowsJavaPaths(command,root,{signal,onLog=()=>{}}={}){
  signal?.throwIfAborted();
  const direct={args:command.args,cwd:command.cwd,close:async()=>{}};
  if(process.platform!=='win32')return direct;
  // Retry a previously locked temp file after the old game has finished.
  for(const dir of [...pending])await clean(dir).catch(()=>{});
  if(!nonAscii.test(command.cwd)&&!command.args.some(arg=>nonAscii.test(arg)))return direct;
  const cpIndex=command.args.findIndex(v=>v==='-cp'||v==='-classpath'||v==='--class-path');
  const normalize=s=>path.normalize(s).toLowerCase();
  const classFiles=new Set((cpIndex<0?'':command.args[cpIndex+1]||'').split(';').filter(path.isAbsolute).map(normalize));
  const base=normalize(path.resolve(root)), candidates=new Map([[normalize(command.cwd),command.cwd]]);
  function findPath(segment){
    const match=/(?:^|[=:])([a-z]:[\\/].*|\\\\[^\\/]+[\\/].*)$/i.exec(segment);
    if(!match)return;
    const value=match[1],key=normalize(value),relative=path.relative(base,key);
    if((!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))||classFiles.has(key))return value;
  }
  for(const arg of command.args)for(const segment of arg.split(';')){
    const file=findPath(segment);if(file)candidates.set(normalize(file),file);
  }
  if(![...candidates.values()].some(p=>nonAscii.test(p)))return direct;
  const bases=[os.tmpdir(),root,process.env.LOCALAPPDATA,process.env.SystemRoot&&path.join(process.env.SystemRoot,'Temp')].filter(Boolean);
  const bad=await unsupported(command.command,command.javaVersion,[...candidates.values(),...bases],signal);
  const affected=value=>[...value].some(ch=>bad.has(ch));
  if(![...candidates.values()].some(affected))return direct;
  let temp;
  for(const dir of new Set(bases)){
    if(affected(dir))continue;
    try{temp=await workspace(dir);break;}catch(error){
      if(!['ENOENT','EACCES','EPERM','EROFS','ENOTDIR'].includes(error.code))throw error;
    }
  }
  if(!temp)throw Error('当前 Java 无法读取实例路径，也没有可写的兼容临时目录。请在设置中选择可写的英文游戏目录。');
  const dirs=new Map(),mapped=new Map();
  let closed=false,seq=0;
  async function close(){
    if(closed)return;closed=true;
    try{await clean(temp);}catch(error){
      pending.add(temp);
      if((await fs.lstat(temp).catch(()=>null))?.isDirectory())await fs.writeFile(path.join(temp,retired),'',{flag:'wx'}).catch(()=>{});
      onLog('[Java] 临时路径将在下次启动时重试清理：'+error.message);
    }
  }
  try{
    for(const [key,file] of candidates){
      signal?.throwIfAborted();
      if(!affected(file))continue;
      let parent=file,suffix=[];
      while(!affected(path.basename(parent))&&path.dirname(parent)!==parent){
        suffix.unshift(path.basename(parent));parent=path.dirname(parent);
      }
      // If the JAR name itself is not encodable a junction to its parent is
      // insufficient. Prefer a hard link, copying only for cross-volume/ACL cases.
      if(!suffix.length&&(await fs.stat(file).catch(e=>{if(e.code!=='ENOENT')throw e;}))?.isFile()){
        const ext=path.extname(file);
        const dest=path.join(temp,'f'+(++seq)+(/^\.[a-z0-9]+$/i.test(ext)?ext:''));
        try{await fs.link(file,dest);}catch(error){
          if(!['EXDEV','EPERM','EACCES','ENOTSUP','EMLINK'].includes(error.code))throw error;
          await fs.copyFile(file,dest,fs.constants.COPYFILE_EXCL);
        }
        mapped.set(key,dest);continue;
      }
      const dirKey=normalize(parent);
      if(!dirs.has(dirKey)){
        const dest=path.join(temp,'d'+(++seq));
        await fs.symlink(parent,dest,'junction');dirs.set(dirKey,dest);
      }
      mapped.set(key,path.join(dirs.get(dirKey),...suffix));
    }
    const args=command.args.map(arg=>arg.split(';').map(segment=>{
      const file=findPath(segment),replacement=file&&mapped.get(normalize(file));
      return replacement?segment.slice(0,-file.length)+replacement:segment;
    }).join(';'));
    signal?.throwIfAborted();
    return {args,cwd:mapped.get(normalize(command.cwd))||command.cwd,close};
  }catch(error){await close();throw error;}
}
