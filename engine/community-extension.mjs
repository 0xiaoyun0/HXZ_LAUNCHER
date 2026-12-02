import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {extractNative} from '../packages/engine/core/io.mjs';
import {RELEASE_ROOT,UPDATE_SOURCES} from '../packages/engine/core/update-sources.mjs';

class PackageSourceError extends Error {}

function packageUrls(url) {
  const root = RELEASE_ROOT + '/download/';
  if (!url.startsWith(root) || !/^v[\w.-]+\/[\w.-]+\.zip$/.test(url.slice(root.length))) return [url];
  return [url, ...UPDATE_SOURCES.filter(source => source.prefix).map(source => source.prefix + url)];
}

export function communityExtension({home,definition,id="community",choose,emit=()=>{},fetcher=fetch}){
  if(!['community','music','arcade'].includes(id))throw Error('未知扩展');
  const label={community:'社区',music:'音乐播放器',arcade:'小游戏'}[id];
  const base=path.join(home,'extensions',id),marker=path.join(base,'enabled.json');
  const final=path.join(base,definition.sha256);
  let busy=false;
  async function mark(hash){
    const tmp=path.join(base,'.enabled-'+randomUUID());
    try{await fs.writeFile(tmp,JSON.stringify({sha256:hash,...(!hash?{remove:true}:{})}));await fs.rename(tmp,marker);}
    finally{await fs.rm(tmp,{force:true});}
  }
  async function saveArchive(openInput, archive, onNetworkChunk) {
    async function* checkedBytes() {
      const hash = createHash('sha256');
      let count = 0, percent = 0;
      const input = openInput();
      try {
        for await (const chunk of input) {
          onNetworkChunk?.();
          count += chunk.length;
          if (count > definition.size) throw new PackageSourceError('扩展包校验失败');
          hash.update(chunk);
          const next = Math.min(99, Math.floor(100 * count / definition.size));
          if (next !== percent) {
            percent = next;
            emit({type:'extension-progress', id, percent});
          }
          yield chunk;
        }
      } catch (error) {
        if (!onNetworkChunk || error instanceof PackageSourceError) throw error;
        throw new PackageSourceError('扩展包下载中断', {cause:error});
      } finally {
        input.destroy();
      }
      if (onNetworkChunk && count < definition.size) throw new PackageSourceError('扩展包下载中断');
      if (count !== definition.size || hash.digest('hex') !== definition.sha256) {
        throw new PackageSourceError('扩展包校验失败，请下载与当前启动器匹配的插件');
      }
    }
    await fs.writeFile(archive, checkedBytes(), {flag:'wx'});
    emit({type:'extension-progress', id, percent:100});
  }
  async function downloadFrom(url, archive) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer = setTimeout(abort, 8000);
    try {
      let response;
      try {
        response = await fetcher(url, {signal:controller.signal, redirect:'follow', credentials:'omit'});
      } catch (error) {
        throw new PackageSourceError('暂时无法连接下载源', {cause:error});
      }
      if (url.startsWith('https:') && response.url && !response.url.startsWith('https:')) {
        await response.body?.cancel();
        throw new PackageSourceError('扩展包下载中断：附件未使用 HTTPS');
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new PackageSourceError('扩展包下载中断（HTTP ' + response.status + '）');
      }
      clearTimeout(timer);
      timer = setTimeout(abort, 45000);
      await saveArchive(() => Readable.fromWeb(response.body, {signal:controller.signal}), archive, () => timer.refresh());
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  async function downloadArchive(archive) {
    let failure;
    for (const url of packageUrls(definition.url)) {
      emit({type:'extension-progress', id, percent:0});
      try {
        await downloadFrom(url, archive);
        return;
      } catch (error) {
        if (!(error instanceof PackageSourceError)) throw error;
        failure = error;
        await fs.rm(archive, {force:true});
      }
    }
    throw Error(failure.message + '。请稍后重试，也可从本地安装当前版本的扩展包。', {cause:failure});
  }
  return async action=>{
    if(busy)throw Error('正在处理扩展，请稍候');
    busy=true;let staging;
    try{
      await fs.mkdir(base,{recursive:true});
      if(action==='extension.disable'){await mark('');return {changed:true};}
      if(!['extension.install','extension.import'].includes(action))throw Error('不支持此扩展操作');
      let file;
      if(action==='extension.import'){
        const result=await choose({title:'选择'+label+'扩展包',properties:['openFile'],filters:[{name:label+'扩展',extensions:['zip']}]});
        file=result.filePaths?.[0];if(!file)return {changed:false};
      }
      staging=await fs.mkdtemp(path.join(base,'stage-'));
      const archive=path.join(staging,'package.zip'),folder=path.join(staging,'assets');
      if(file)await saveArchive(() => createReadStream(file),archive);
      else await downloadArchive(archive);
      await extractNative(archive,folder);
      // The marker is committed last. Any cancellation, failed transfer or extraction leaves the previous choice intact.
      if(!(await fs.stat(final).catch(()=>null))?.isDirectory())await fs.rename(folder,final);
      else{
        // Restore damaged cached assets atomically, even when re-enabling a previously disabled plugin.
        const restore=async(relative='')=>{for(const item of await fs.readdir(path.join(folder,relative),{withFileTypes:true})){
          const name=path.join(relative,item.name),to=path.join(final,name);
          if(item.isDirectory()){await fs.mkdir(to,{recursive:true});await restore(name);}
          else await fs.rename(path.join(folder,name),to);
        }};await restore();
      }
      await mark(definition.sha256);return {changed:true};
    }finally{
      if(staging&&path.dirname(staging)===base)await fs.rm(staging,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
      busy=false;
    }
  };
}
