import fs from 'node:fs/promises';
import path from 'node:path';
import {constants} from 'node:fs';
import {inside,noLinks,parallel} from '../packages/engine/core/io.mjs';
import {allowed,maven} from '../packages/engine/core/minecraft.mjs';
import {nativeArtifactAllowed} from '../packages/engine/core/platform.mjs';

const winPath=v=>v.replaceAll('\\','/');
const safeVersion=v=>typeof v==='string'&&/^[0-9][a-z0-9.+_-]{0,70}$/i.test(v);
const safeLibrary=v=>typeof v==='string'&&v.length<=300&&v.endsWith('.jar')&&v.split('/').every(s=>/^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(s)&&!s.endsWith('.'));
export function argfile(args){
  if(args.some(s=>typeof s!=='string'||/[\r\n"\0]/.test(s)))throw Error('试验参数含无效字符');
  return args.map(s=>'"'+winPath(s)+'"').join('\n');
}
export async function trialJdk(){
  const bases=[process.env.ProgramW6432,process.env.ProgramFiles].filter(Boolean);
  for(const base of new Set(bases))for(const vendor of ['Java','Eclipse Adoptium','Microsoft','Zulu','BellSoft']){
    const dir=path.join(base,vendor);
    const entries=await fs.readdir(dir,{withFileTypes:true}).catch(()=>[]);
    for(const entry of entries.filter(e=>e.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))){
      const home=path.join(dir,entry.name);
      const meta=await fs.readFile(path.join(home,'release'),'utf8').catch(()=>'');
      if(!/^JAVA_VERSION="21[."]/m.test(meta)||!/^OS_ARCH="(?:amd64|x86_64)"/m.test(meta))continue;
      if(await fs.stat(path.join(home,'bin','javac.exe')).then(s=>s.isFile(),()=>false))return home;
    }
  }
  throw Error('隔离编译需要本机已安装的 Windows x64 JDK 21。请安装到 Program Files 后重试。');
}
// A JDK installed in a CI tool cache or a user's runtime directory might not be
// readable to AppContainers. Grant only the immutable snapshot to the trial SID.
export async function snapshotTrialJdk(home,inputs,signal){
  const target=path.join(inputs,'jdk'),rows=[];let size=0;
  // Omit management/proxy settings, custom trust stores and a user's JMX passwords.
  const runtimeFiles=/^(?:release|bin\/(?:[^/]+\/)*(?:[^/]+\.dll|java\.exe)|lib\/(?:modules|jvm\.cfg|ct\.sym|classlist|jrt-fs\.jar|fontconfig\.bfc|psfont[^/]*\.properties|tzdb\.dat|tzmappings|security\/(?:default\.policy|public_suffix_list\.dat|blocked\.certs))|conf\/(?:sound\.properties|security\/(?:java\.security|java\.policy|policy\/(?:limited|unlimited)\/\w+\.policy)))$/i;
  async function list(relative){
    signal?.throwIfAborted();
    const file=inside(home,relative);await noLinks(file);const st=await fs.lstat(file);
    if(st.isDirectory()){
      await fs.mkdir(inside(target,relative),{recursive:true});
      for(const entry of await fs.readdir(file,{withFileTypes:true})){
        if(entry.isSymbolicLink()||/\.(?:pdb|debuginfo|diz)$/i.test(entry.name)||entry.name==='src.zip')continue;
        await list(relative+'/'+entry.name);
      }
    }else if(st.isFile()&&runtimeFiles.test(relative)){
      if((size+=st.size)>900*1024**2||rows.length>=4000)throw Error('JDK 运行镜像超出试验上限');
      rows.push(relative);
    }
  }
  for(const tree of ['bin','lib','conf','release'])await list(tree);
  const drive=await fs.statfs(inputs);
  if(drive.bavail*drive.bsize<size+384*1024**2)throw Error('试验盘没有足够空间复制专用 JDK 运行镜像。');
  await parallel(rows,async rel=>{signal?.throwIfAborted();await fs.copyFile(inside(home,rel),inside(target,rel),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);},10);
  return target;
}

// Only catalogued artifacts enter this read-only snapshot. No launcher account,
// world, options, server list, arbitrary config or executable pre-launch hook.
export async function snapshotTrial({gameRoot,id,cwd,metadata:v,inputs,signal,progress}){
  const copies=new Map(),modNames=[],libs=[],root=path.join(inputs,'game');
  const vArgs=(v.arguments?.game||[]).filter(x=>typeof x==='string');
  function option(key){const i=vArgs.lastIndexOf(key);return i>=0?vArgs[i+1]:null;}
  const neo=option('--fml.neoForgeVersion'),form=option('--fml.neoFormVersion'),fml=option('--fml.fmlVersion');
  const launchTarget=option('--launchTarget');
  if(v.mainClass!=='cpw.mods.bootstraplauncher.BootstrapLauncher'||option('--fml.mcVersion')!=='1.21.1'||
    ![neo,form,fml].every(safeVersion)||!['forgeclient','neoforgeclient'].includes(launchTarget))throw Error('目前隔离试启动支持本机已完整启动过的 NeoForge 1.21.1 实例。');
  function add(source,dest){if(!copies.has(dest))copies.set(dest,source);return dest;}
  for(const l of v.libraries||[]){
    if(!allowed(l.rules,{},'x64')||!nativeArtifactAllowed(l,'x64')||(!l.downloads?.artifact&&l.downloads))continue;
    const file=l.downloads?.artifact?.path||maven(l.name);
    if(!safeLibrary(file))throw Error('实例库路径无效');
    libs.push(add(inside(gameRoot,'libraries/'+file),inside(root,'libraries/'+file)));
  }
  const extra=[
    'net/neoforged/neoforge/'+neo+'/neoforge-'+neo+'-client.jar',
    'net/neoforged/neoforge/'+neo+'/neoforge-'+neo+'-universal.jar',
    ...['srg','extra'].map(part=>'net/minecraft/client/1.21.1-'+form+'/client-1.21.1-'+form+'-'+part+'.jar')
  ].map(name=>add(inside(gameRoot,'libraries/'+name),inside(root,'libraries/'+name)));
  const versionDir=inside(gameRoot,'versions/'+id);
  const original=await fs.stat(inside(versionDir,id+'.jar')).then(()=>id,()=>v.jar||v.id||id);
  const game=add(inside(gameRoot,'versions/'+original+'/'+original+'.jar'),path.join(root,'versions','trial','trial.jar'));
  const indexId=v.assetIndex?.id;
  if(!safeVersion(indexId))throw Error('缺少离线试启动需要的资源索引');
  const indexPath=inside(gameRoot,'assets/indexes/'+indexId+'.json');
  await noLinks(indexPath);
  if((await fs.stat(indexPath)).size>24*1024**2)throw Error('资源索引超出上限');
  const index=JSON.parse(await fs.readFile(indexPath,'utf8'));
  const objects=Object.values(index.objects||{});
  if(objects.length>70000||objects.length===0)throw Error('资源索引不完整或超出上限');
  add(indexPath,inside(root,'assets/indexes/'+indexId+'.json'));
  for(const obj of objects){
    if(!/^[a-f0-9]{40}$/.test(obj?.hash))throw Error('资源索引含无效摘要');
    const rel='assets/objects/'+obj.hash.slice(0,2)+'/'+obj.hash;
    add(inside(gameRoot,rel),inside(root,rel));
  }
  const mods=path.join(cwd,'mods');
  await noLinks(mods);
  for(const entry of await fs.readdir(mods,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
    if(!/\.jar$/i.test(entry.name))continue;
    if(!entry.isFile())throw Error('模组目录内含链接或不支持的 JAR，请检查后重试');
    add(inside(mods,entry.name),inside(inputs,'mods/'+entry.name));modNames.push(entry.name);
  }
  if(modNames.length>2500)throw Error('试验模组数量超过本机试验上限');
  let jvm=v.arguments?.jvm||[];
  const pos=jvm.lastIndexOf('-p'),modulePath=jvm[pos+1];
  if(pos===-1||typeof modulePath!=='string')throw Error('无法复用此实例的 NeoForge 启动依赖');
  const moduleFiles=modulePath.split('${classpath_separator}').map(s=>{
    if(!s.startsWith('${library_directory}/'))throw Error('启动模块目录格式不受支持');
    const rel=s.slice('${library_directory}/'.length);
    if(!safeLibrary(rel))throw Error('无效的启动模块');
    return add(inside(gameRoot,'libraries/'+rel),inside(root,'libraries/'+rel));
  });
  const nativeRoot=path.join(versionDir,'.hxzl','natives-x64');
  await noLinks(nativeRoot);
  const natives=[];
  for(const e of await fs.readdir(nativeRoot,{withFileTypes:true}).catch(()=>[])){
    if(e.isFile()&&/\.dll$/i.test(e.name))natives.push(add(inside(nativeRoot,e.name),inside(inputs,'natives/'+e.name)));
  }
  progress?.({label:'快照',status:'running',detail:modNames.length+' 个启用模组，复制本地游戏资源和依赖。'});
  let bytes=0,repeatBytes=0;const checkedParents=new Map(),created=new Map(),rechecks=[],copyStats=new Map();
  const identity=s=>[s.dev,s.ino,s.size,s.birthtimeMs,s.mtimeMs,s.ctimeMs].join('/');
  function once(map,dir,fn){if(!map.has(dir))map.set(dir,fn(dir));return map.get(dir);}
  await parallel([...copies],async ([dest,src])=>{
    signal?.throwIfAborted();
    await once(checkedParents,path.dirname(src),dir=>noLinks(dir));
    const st=await fs.lstat(src).catch(()=>{throw Error('离线试验缺少本地文件 '+path.basename(src)+'，请先完成正常实例安装');});
    if(!st.isFile()||st.size>1024**3||(bytes+=st.size)>12*1024**3)throw Error('实例快照包含不支持的文件或超过 12 GiB');
    if(dest.startsWith(path.join(inputs,'mods')+path.sep)||dest.startsWith(path.join(inputs,'natives')+path.sep))repeatBytes+=st.size;
    copyStats.set(dest,st);
  },12);
  const drive=await fs.statfs(inputs),available=drive.bavail*drive.bsize,required=bytes+repeatBytes*2+768*1024**2;
  if(available<required)throw Error('离线试验需要约 '+Math.ceil(required/1024**3)+' GiB 可用空间，当前临时盘剩余 '+(available/1024**3).toFixed(1)+' GiB。');
  await parallel([...copies],async ([dest,src])=>{
    signal?.throwIfAborted();
    const st=copyStats.get(dest);
    await once(created,path.dirname(dest),dir=>fs.mkdir(dir,{recursive:true}));
    await fs.copyFile(src,dest,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);
    const end=await fs.lstat(src);
    if(!end.isFile()||identity(end)!==identity(st))throw Error('快照期间实例文件发生变化，请稍后重试。');
    if(dest===game||dest.startsWith(path.join(root,'libraries')+path.sep)||dest.startsWith(path.join(inputs,'natives')+path.sep)||src===indexPath)
      rechecks.push({src,identity:identity(st)});
  },12);
  async function recheck(){
    await parallel(rechecks,async item=>{
      await noLinks(item.src);
      if(identity(await fs.lstat(item.src))!==item.identity)throw Error('已验证的游戏运行时发生变化，请重新试验。');
    },12);
  }
  return {root,game,indexId,libs,extra,modNames,natives,moduleFiles,neo,form,fml,launchTarget,inputs,recheck};
}
export function launchArgs(s,cwd,megabytes=3072){
  const native=path.join(cwd,'natives'),lib=path.join(s.root,'libraries'),assets=path.join(s.root,'assets');
  return ['-Xmx'+megabytes+'M','-Dfile.encoding=UTF-8','-Duser.home='+cwd,'-Djava.io.tmpdir='+path.join(cwd,'tmp'),
    '-Djava.library.path='+native,'-Djna.tmpdir='+native,'-Dorg.lwjgl.system.SharedLibraryExtractPath='+native,'-Dio.netty.native.workdir='+native,
    '-Dminecraft.launcher.brand=HXZ','-Dminecraft.launcher.version=trial','-DignoreList=client-extra,trial.jar','-DlibraryDirectory='+lib,
    '-p',s.moduleFiles.join(';'),'--add-modules','ALL-MODULE-PATH','--add-opens','java.base/java.util.jar=cpw.mods.securejarhandler',
    '--add-opens','java.base/java.lang.invoke=cpw.mods.securejarhandler','--add-exports','java.base/sun.security.util=cpw.mods.securejarhandler',
    '--add-exports','jdk.naming.dns/com.sun.jndi.dns=java.naming','-cp',[...s.libs,s.game].join(';'),'cpw.mods.bootstraplauncher.BootstrapLauncher',
    '--username','HXZTrial','--version','trial','--gameDir',cwd,'--assetsDir',assets,'--assetIndex',s.indexId,'--uuid','00000000000000000000000000000001',
    '--accessToken','0','--clientId','0','--xuid','0','--userType','mojang','--versionType','release','--width','640','--height','480',
    '--fml.neoForgeVersion',s.neo,'--fml.fmlVersion',s.fml,'--fml.mcVersion','1.21.1','--fml.neoFormVersion',s.form,'--launchTarget',s.launchTarget];
}
