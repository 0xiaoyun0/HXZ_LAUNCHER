import fs from 'node:fs/promises';
import path from 'node:path';
import {createHmac,randomBytes} from 'node:crypto';
import {createGunzip} from 'node:zlib';
import {setImmediate as yieldIO} from 'node:timers/promises';
import {noLinks} from '../packages/engine/core/io.mjs';
import {logSanitizer} from './assistant-log-privacy.mjs';

const pageBytes=8192, lineLimit=24*1024, archiveLimit=256*1024*1024, outboxLimit=32*1024*1024;
const safeId=id=>typeof id==='string'&&id.length>0&&id.length<=255&&!/[\\/:\x00-\x1f]|[. ]$/.test(id)&&!['.','..'].includes(id);
const unavailable=()=>Error('这份日志已移走或已轮换，请刷新日志列表');
const stamp=s=>[s.dev,s.ino,s.birthtimeMs].join(',');
const publicFile=s=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1;
const dates=/^\d{4}-\d{2}-\d{2}-\d{1,7}\.log(?:\.gz)?$/i;
const gameCrash=/^crash-\d{4}-\d\d-\d\d_\d\d[.-]\d\d[.-]\d\d(?:-(?:client|server|fml))?\.txt$/i;
function classify(folder,name){
  if(folder==='hxzup')return ['update.log','update.previous.log'].includes(name)?['update','HXZ UP · '+name]:null;
  if(folder==='kubejs')return ['client.log','server.log','startup.log'].includes(name)?['game','KubeJS · '+name]:null;
  if(gameCrash.test(name))return ['crash',name];
  if(/^hs_err_pid\d{1,12}\.log$/i.test(name))return ['jvm','JVM · '+name];
  if(folder!=='logs')return null;
  if(/^(?:latest\.log|debug(?:-\d{1,7})?\.log(?:\.gz)?|fml-client-(?:latest|\d{1,4})\.log(?:\.gz)?|I18nUpdateMod\.log|JadeErrorOutput\.txt)$/i.test(name)||dates.test(name))return ['game',name];
  return null;
}
function safeRoot(root){return typeof root==='string'&&path.isAbsolute(root)&&!/^[/\\]{2}/.test(root);}
function outboxText(raw,id){
  const events=JSON.parse(raw);
  if(!Array.isArray(events))throw Error('错误报告队列格式无法读取');
  return events.slice(-200).filter(e=>e&&(!e.context?.instance||e.context.instance===id)).map(e=>{
    const date=e.context?.clientTime, time=typeof date==='string'&&/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(date)?date+' ':'';
    return time+String(e.message||'')+'\n'+String(e.detail||'');
  }).join('\n');
}

// Emit complete records across UTF-8 and read buffer boundaries. Discard an
// oversized record as a unit instead of sending the unlabelled end of a secret.
async function* records(stream,compressed,signal){
  const decoder=new TextDecoder();let pending='',discard=false,total=0;
  for await(const chunk of stream){
    signal?.throwIfAborted();total+=chunk.length;
    if(compressed&&total>archiveLimit)throw Error('此压缩日志展开超过 256 MiB，请从游戏目录查看');
    const pieces=decoder.decode(chunk,{stream:true}).split('\n');
    for(let i=0;i<pieces.length;i++){
      const whole=i<pieces.length-1;
      if(!discard){pending+=pieces[i];if(pending.length>lineLimit){pending='';discard=true;}}
      if(whole){yield discard?null:pending;pending='';discard=false;}
    }
  }
  if(discard)yield null;else if(pending)yield pending+decoder.decode();
}
async function* sourceRecords(item,signal){
  if(!item.file){
    for(const entry of item.lines()){
      signal?.throwIfAborted();
      for(const line of String(entry).split(/\r?\n/))yield line.length<=lineLimit?line:null;
    }
    return;
  }
  let file,stream,unzip;
  try{
    await noLinks(item.file);
    file=await fs.open(item.file,'r');
    const opened=await file.stat(),named=await fs.lstat(item.file);
    await noLinks(item.file);
    if(!publicFile(opened)||!publicFile(named)||stamp(opened)!==item.identity||stamp(named)!==item.identity)throw unavailable();
    if(item.queue){
      if(opened.size>outboxLimit)throw Error('错误报告队列超过 32 MiB，请从帮助与反馈检查');
      // Bound allocation even if another writer grows the file after fstat.
      const raw=Buffer.alloc(opened.size);let cursor=0;
      while(cursor<raw.length){signal?.throwIfAborted();const {bytesRead}=await file.read(raw,cursor,raw.length-cursor,cursor);if(!bytesRead)break;cursor+=bytesRead;}
      for(const line of outboxText(raw.subarray(0,cursor).toString('utf8'),item.instanceId).split(/\r?\n/))yield line.length<=lineLimit?line:null;
    }else if(item.size){
      stream=file.createReadStream({autoClose:false,start:0,end:item.size-1,signal});
      if(item.compressed){unzip=createGunzip();stream.on('error',err=>unzip.destroy(err));stream.pipe(unzip);}
      yield* records(unzip||stream,item.compressed,signal);
    }
  }catch(error){
    if(signal?.aborted)throw signal.reason;
    if(error.code==='ENOENT'||error.code==='EACCES')throw unavailable();
    if(error.code?.startsWith('Z_'))throw Error('此历史日志压缩文件已损坏，请选择相邻时段');
    if(error instanceof SyntaxError)throw Error('错误报告队列格式无法读取');
    throw error;
  }finally{unzip?.destroy();stream?.destroy();if(file)await file.close();}
}

export function createAssistantLogReader({home,context}){
  const secret=randomBytes(32);
  const sign=(...parts)=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('base64url').slice(0,30);
  // Historical search walks adjacent pages. Cache only the sanitized bytes of
  // an explicitly opened source, in RAM, and free them if permission is revoked.
  const cache=new Map();let cacheBytes=0,cacheEpoch=0;
  function forget(id){
    const hit=cache.get(id);if(!hit)return;
    clearTimeout(hit.timer);cacheBytes-=hit.bytes;cache.delete(id);
  }
  function remember(key,chunks,bytes){
    forget(key);while(cache.size&&(cache.size>=6||cacheBytes+bytes>16*1024*1024))forget(cache.keys().next().value);
    const timer=setTimeout(()=>forget(key),60000);timer.unref?.();
    cache.set(key,{chunks,bytes,timer});cacheBytes+=bytes;
  }
  async function inventory(scope,signal){
    signal?.throwIfAborted();
    if(!scope||!['guide','instance','crash','task'].includes(scope.mode)||(scope.id!=null&&scope.id!==''&&!safeId(scope.id)))throw Error('日志范围无效');
    let c=await context(scope.id||undefined,scope);
    if(scope.mode==='task'&&c.failed?.root&&c.failed.root!==c.gameRoot)throw Error('失败任务的游戏目录已切换，请切回原目录再查看日志');
    if(scope.mode==='task'&&!scope.id&&c.failed?.id&&c.instance?.id!==c.failed.id)c=await context(c.failed.id,scope);
    const id=c.instance?.id;
    if(scope.id&&id&&scope.id!==id)throw Error('已切换实例，请重新选择日志');
    if(scope.mode==='crash'&&(!c.crash||(scope.id&&scope.id!==c.crash.id)||(scope.created&&scope.created!==c.crash.created)))throw Error('本次崩溃记录已变更，请重新打开');
    if(scope.mode==='task'&&((scope.taskId&&scope.taskId!==c.failed?.key)||(c.failed?.id&&(scope.id||id)&&c.failed.id!==(scope.id||id))))throw Error('最近失败的任务已变化，请重新打开');
    const match=scope.id||(scope.mode==='task'&&c.failed?.id)||id,scopeKey=sign(scope.mode,match||'',scope.created||0,
      scope.mode==='task'?c.failed?.key:scope.taskId,c.gameRoot||''),rows=[];
    function push(key,details){
      const row={...details,id:sign(scopeKey,key)};
      rows.push(row);
    }
    function memory(key,kind,label,data,lines,extra={}){
      if(!data)return;
      const modified=data.modified||data.created||0;
      push(key+':'+(data.key||data.created||0),{kind,label,scope:'launcher',updated:modified,size:null,compressed:false,
        revision:String(data.revision??modified),lines,...extra});
    }
    if(c.task?.lines?.length)memory('task','task','启动器任务与游戏进程输出',c.task,()=>c.task.lines);
    if(c.failed&&(!c.failed.id||c.failed.id===match)&&(!c.failed.root||c.failed.root===c.gameRoot)){
      memory('failed','task','最近一次任务失败',c.failed,()=>c.failed.lines);
    }
    if(c.update){
      const info=c.update;
      memory('app-update','update','启动器更新状态',{modified:0},()=>[
        '更新状态 '+String(info.phase||''),'版本 '+String(info.version||''),'进度 '+(Number(info.percent)||0)+'%'
      ],{revision:sign(info.phase,info.version,info.percent)});
    }
    if(c.crash&&c.crash.id===match){
      memory('crash','crash','本次游戏崩溃诊断与进程输出',c.crash,()=>[c.crash.log||'',c.crash.summary||''],
        {scope:'instance',currentCrash:scope.mode==='crash'&&scope.id===c.crash.id&&scope.created===c.crash.created});
    }
    async function addFile(file,kind,label,owner,extra={}){
      const s=await fs.lstat(file).catch(()=>null);if(!s||!publicFile(s))return;
      push(file+':'+stamp(s),{kind,label,scope:owner,file,identity:stamp(s),updated:Math.floor(s.mtimeMs),size:s.size,
        compressed:file.toLowerCase().endsWith('.gz'),revision:sign(s.size,s.mtimeMs,s.ctimeMs),...extra});
    }
    if(safeRoot(home)){
      const queue=path.join(home,'error-outbox.json');
      try{await noLinks(queue);await addFile(queue,'errors','待上报的启动器错误','launcher',{queue:true,instanceId:match});}catch{}
    }
    async function folder(dir,tag,owner){
      try{await noLinks(dir);const st=await fs.lstat(dir);if(!st.isDirectory())return;}catch{return;}
      const entries=await fs.opendir(dir).catch(()=>null);if(!entries)return;
      for await(const entry of entries){
        signal?.throwIfAborted();
        const meta=entry.isFile()&&classify(tag,entry.name);
        if(meta)await addFile(path.join(dir,entry.name),meta[0],meta[1],owner);
      }
    }
    if(safeRoot(c.gameRoot)&&safeId(id)){
      const instance=path.join(c.gameRoot,'versions',id),shared=c.instance.isolated===false;
      const cwd=shared?c.gameRoot:instance,owner=shared?'shared':'instance';
      await Promise.all([folder(cwd,'root',owner),folder(path.join(cwd,'logs'),'logs',owner),
        folder(path.join(cwd,'logs','kubejs'),'kubejs',owner),folder(path.join(cwd,'crash-reports'),'crash',owner),
        folder(path.join(instance,'updater','.updater'),'hxzup','instance')]);
    }
    rows.sort((a,b)=>b.updated-a.updated||a.kind.localeCompare(b.kind)||a.label.localeCompare(b.label));
    return {rows,privateValues:c.privateValues||[]};
  }
  async function read(scope,sourceId,cursor,signal,query=''){
      if(typeof sourceId!=='string'||!/^[\w-]{30}$/.test(sourceId))throw unavailable();
      const {rows,privateValues}=await inventory(scope,signal),item=rows.find(row=>row.id===sourceId);
      if(!item)throw unavailable();
      if(query&&item.size>archiveLimit)throw Error('此文件超过 256 MiB 的全文查找上限，请在游戏目录查看');
      let before=Infinity,advertisedTotal;
      if(cursor!=null&&cursor!==''){
        const m=typeof cursor==='string'&&/^(\d{1,16})\.(\d{1,16})\.([\w-]{30})$/.exec(cursor);
        if(!m||m[3]!==sign(sourceId,item.revision,m[1],m[2]))throw Error('日志内容已变化，请从最新一页重新阅读');
        before=Number(m[1]);advertisedTotal=Number(m[2]);
      }
      const cacheKey=sign(sourceId,item.revision,privateValues),epoch=cacheEpoch;
      function result(text,start,end,total,truncated){
        return {text,start,end,total,truncated,...(start?{nextCursor:start+'.'+total+'.'+sign(sourceId,item.revision,String(start),String(total))}:{})};
      }
      const hit=cache.get(cacheKey);
      if(hit){
        if(query){
          let n=0;
          for(const [end,p] of [...hit.chunks].reverse()){
            if(end>before)continue;
            if(++n%32===0)await yieldIO();
            signal?.throwIfAborted();
            const text=p.data.toString('utf8');
            if(text.toLowerCase().includes(query))return result(text,p.start,end,hit.bytes,p.truncated);
          }
          return null;
        }
        const end=before===Infinity?hit.bytes:before,page=hit.chunks.get(end);
        if(!page)throw unavailable();
        return result(page.data.toString('utf8'),page.start,end,hit.bytes,page.truncated);
      }
      const clean=logSanitizer(privateValues);let offset=0,start=0,bytes=0,lines=[],truncated=false;
      let chunks=before===Infinity?new Map():null,match;
      function keepPage(){
        if(!chunks&&!query)return;
        const text=lines.join('');
        if(chunks)chunks.set(offset,{data:Buffer.from(text),start,truncated});
        if(query&&text.toLowerCase().includes(query))match={text,start,end:offset,truncated};
      }
      for await(const input of sourceRecords(item,signal)){
        signal?.throwIfAborted();
        const line=clean(input);
        if(input===null||line.endsWith('[超长日志行后段已省略]'))truncated=true;
        if(!line)continue;
        const value=line+'\n',n=Buffer.byteLength(value);
        if(bytes&&bytes+n>pageBytes){keepPage();lines=[];start=offset;bytes=0;}
        lines.push(value);offset+=n;bytes+=n;
        if(chunks&&offset>8*1024*1024)chunks=null;
        if(offset>=before)break;
      }
      const total=advertisedTotal??offset;
      if(before!==Infinity&&offset!==before)throw unavailable();
      keepPage();
      if(chunks&&epoch===cacheEpoch)remember(cacheKey,chunks,offset);
      if(query)return match?result(match.text,match.start,match.end,total,match.truncated):null;
      return result(lines.join(''),start,offset,total,truncated);
  }
  return {
    clear(){cacheEpoch++;for(const key of cache.keys())forget(key);},
    async list(scope,{signal}={}){
      const {rows}=await inventory(scope,signal);
      return rows.map(({id,kind,label,updated,size,compressed,scope,currentCrash})=>({id,kind,label,updated,size,compressed,scope,...(currentCrash?{currentCrash}: {})}));
    },
    page:(scope,sourceId,cursor,{signal}={})=>read(scope,sourceId,cursor,signal),
    async search(scope,sourceId,query,cursor,{signal}={}){
      if(typeof query!=='string'||!query.trim()||query.length>100||/[\x00-\x1f]/.test(query))throw Error('请输入单行关键词，最多 100 个字符');
      return read(scope,sourceId,cursor,signal,query.trim().toLowerCase());
    }
  };
}
