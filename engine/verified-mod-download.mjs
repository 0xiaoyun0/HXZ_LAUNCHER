import fs from 'node:fs/promises';
import path from 'node:path';
import {download,hash,inside,noLinks,remoteJSON} from '../packages/engine/core/io.mjs';
import {instanceFilePaths} from '../packages/engine/core/instance-files.mjs';
import {modPlan} from '../packages/engine/core/mod-plan.mjs';
import {validateModAddition} from '../packages/engine/core/mod-risks.mjs';

const manage = message=>Object.assign(Error(message),{code:'MOD_REPAIR_MANAGE'});
const maxSize=256*1024*1024;
const source={
  version:(id,signal)=>remoteJSON('https://api.modrinth.com/v2/version/'+id,{signal}),
  download
};
async function checkNames(paths,filename) {
  for (const file of [inside(paths.active,filename),inside(paths.active,filename+'.disabled'),inside(paths.disabled,filename)]) {
    await noLinks(file);
    try { await fs.lstat(file); }
    catch (error) { if (error.code==='ENOENT') continue; throw error; }
    throw manage('实例中已有同名的启用或停用文件，请在实例管理中核对');
  }
}

export async function installVerifiedDependency({settings,id,target,risk,candidate,data,signal,revalidate},provider=source) {
  if (risk.kind!=='missing-dependency' || !['neoforge','fabric'].includes(target.loader))
    throw manage('现有模组的版本更换需要在实例管理中确认');
  const paths=await instanceFilePaths(settings,id,'mods');
  if (paths.shared) throw manage('此实例共用模组目录，请在实例管理中确认影响范围');
  if (![candidate.versionId,candidate.projectId].every(v=>typeof v==='string'&&/^[A-Za-z0-9]{1,32}$/.test(v)))
    throw Error('候选版本记录失效，请重新查询');
  signal?.throwIfAborted();
  const release=await provider.version(candidate.versionId,signal);
  if ((release.status && release.status!=='listed') || release.id!==candidate.versionId || release.project_id!==candidate.projectId ||
      release.version_number!==candidate.versionNumber || ['server_only','dedicated_server_only'].includes(release.environment))
    throw Error('发布版本信息已变更，请重新查询');
  if ((release.dependencies||[]).some(d=>d.dependency_type==='required' || d.dependency_type==='incompatible'))
    throw manage('该版本还有额外依赖或互斥项目，请到实例管理核对完整的安装计划');
  const [file]=await modPlan(target,candidate.projectId,candidate.versionId,{version:async()=>release});
  const address=new URL(file.url), name=file.filename;
  if (address.origin!=='https://cdn.modrinth.com' || !address.pathname.startsWith('/data/'+candidate.projectId+'/') ||
      address.search || address.hash || name!==candidate.filename || name.length>180 ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name) ||
      file.size!==candidate.size || file.hashes.sha512.toLowerCase()!==candidate.sha512.toLowerCase())
    throw Error('候选文件的来源或摘要已变更，请重新查询');
  const base=path.dirname(paths.active);
  await checkNames(paths,name);
  const staging=await fs.mkdtemp(path.join(base,'.hxz-repair-'));
  const staged=path.join(staging,'payload');
  let published=false;
  try {
    await provider.download(file.url,staged,{size:file.size,sha512:file.hashes.sha512,maxSize,signal});
    await noLinks(staged);
    const stat=await fs.lstat(staged);
    if (!stat.isFile() || stat.size!==file.size || await hash(staged,'sha512')!==candidate.sha512.toLowerCase())
      throw Error('下载文件未通过 SHA-512 校验，请重新下载');
    signal?.throwIfAborted();
    try { await validateModAddition({base,staged,target,risk,filename:name,data}); }
    catch (error) { throw manage(error.message); }
    await revalidate();
    await checkNames(paths,name);
    signal?.throwIfAborted();
    // Staging lives on the destination volume. link publishes complete verified bytes and
    // refuses a concurrently-created destination. A failed publish leaves no active JAR.
    try { await fs.link(staged,inside(paths.active,name)); }
    catch (error) {
      if (error.code==='EEXIST') throw manage('已有同名文件，请重新检查实例');
      if (['ENOTSUP','EOPNOTSUPP','EPERM','EXDEV','EINVAL','ENOSYS'].includes(error.code))
        throw manage('当前游戏目录不支持安全写入，请在实例管理中安装');
      throw error;
    }
    published=true;
    return {files:[name]};
  } finally {
    if (path.dirname(staging)===path.resolve(base) && path.basename(staging).startsWith('.hxz-repair-')) {
      try {
        await noLinks(staging);
        await fs.rm(staging,{recursive:true,force:true,maxRetries:3,retryDelay:100});
      } catch (error) {
        // An inactive temporary hard link can be cleaned later. The installed file is already usable.
        if (!published) throw error;
      }
    }
  }
}
