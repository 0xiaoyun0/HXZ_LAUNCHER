import {downloadUpdate} from './update-download.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {VERSION} from './version.mjs';
import {ROOT,SOURCES,updateManifest,newer} from './update-trust.mjs';
import {unpackUpdate} from './update-archive.mjs';
export function communityUpdates({data,admin,send,body}){
 const lifetime=new AbortController();
 const root=path.join(data,'.updates'),settingsFile=path.join(root,'settings.json');let options={autoCheck:true,autoApply:false,hour:4},state={current:VERSION,stage:'idle',available:null,error:'',checked:0},busy=null,disposed=false;
 let settingsRecord={},saving=Promise.resolve(),nextCheck=0;
 function saveOptions(input){
   if(typeof input.autoCheck!=='boolean'||typeof input.autoApply!=='boolean'||!Number.isInteger(input.hour)||input.hour<0||input.hour>23)throw Error('更新设置无效');
   const next={autoCheck:input.autoCheck,autoApply:input.autoApply,hour:input.hour};
   const task=saving.then(async()=>{
     const record={...settingsRecord,...next};
     await write(settingsFile,record);
     settingsRecord=record;options=next;
     return next;
   });
   saving=task.catch(()=>{});
   return task;
 }
 const write=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file+'.tmp',JSON.stringify(value),{mode:0o600});await fs.rename(file+'.tmp',file);};
 async function bounded(url,max,timeout){const r=await fetch(url,{signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(timeout)]),headers:{'Cache-Control':'no-cache'}});if(!r.ok){await r.body?.cancel();throw Error('更新节点 HTTP '+r.status);}const chunks=[];let size=0;for await(const chunk of r.body){size+=chunk.length;if(size>max)throw Error('更新文件超出允许大小');chunks.push(chunk);}return Buffer.concat(chunks);}
 async function check(){
   if(state.stage==='applying')throw Error('服务端正在切换版本，请稍后重试');
   if(busy){
     if(state.stage==='checking')return busy;
     throw Error('已有更新任务正在进行');
   }
   const ready=state.stage==='ready'?state.available:null;
   busy=(async()=>{
     state={...state,stage:'checking',error:''};
     let envelope,manifest,lastError;
     for(const prefix of SOURCES){
       lifetime.signal.throwIfAborted();
       try{
         envelope=JSON.parse(await bounded(prefix+ROOT+'/latest/download/community-update.json?t='+Date.now(),256000,6000));
         manifest=updateManifest(envelope);break;
       }catch(error){lastError=error;}
     }
     if(!manifest){
       if(lastError instanceof TypeError||lastError?.name==='TimeoutError')throw Error('暂时无法连接更新源，请检查网络后重试',{cause:lastError});
       throw lastError;
     }
     if(manifest.minimumNode>Number(process.versions.node.split('.')[0]))throw Error('请先升级服务端 Node.js 至 '+manifest.minimumNode);
     const sameReady=ready?.version===manifest.version&&ready.file.sha512===manifest.file.sha512;
     await write(path.join(root,'manifest.json'),envelope);
     if(!sameReady)await fs.rm(path.join(root,'ready.json'),{force:true});
     nextCheck=Date.now()+6*3600000;
     state={...state,available:newer(manifest.version,VERSION)?manifest:null,stage:sameReady?'ready':'idle',checked:Date.now(),error:''};
     return state;
   })().catch(error=>{
     nextCheck=Date.now()+5*60000;
     state={...state,stage:ready?'ready':'error',checked:Date.now(),error:error.message};
     throw error;
   }).finally(()=>busy=null);
   return busy;
 }
 async function download(){if(busy||state.stage==='applying')throw Error('已有更新任务正在进行');busy=(async()=>{const envelope=JSON.parse(await fs.readFile(path.join(root,'manifest.json'),'utf8')),manifest=updateManifest(envelope);if(!newer(manifest.version,VERSION))throw Error('当前已是此版本');state={...state,stage:'downloading',error:''};let error;for(const prefix of SOURCES){let target;try{lifetime.signal.throwIfAborted();const file=await downloadUpdate(prefix+ROOT+'/download/v'+manifest.version+'/'+manifest.file.url,path.join(root,manifest.file.url+'.part'),manifest,{signal:lifetime.signal,onProgress:(received,total)=>state={...state,received,total}});target=path.join(root,'releases',manifest.version+'-'+Date.now());await unpackUpdate(file,target);await write(path.join(root,'ready.json'),{target,envelope});state={...state,stage:'ready',available:manifest};return state;}catch(e){error=e;if(target&&path.resolve(target).startsWith(path.resolve(root,'releases')+path.sep))await fs.rm(target,{recursive:true,force:true});if(lifetime.signal.aborted)throw e;}}throw error;})().catch(e=>{nextCheck=Date.now()+5*60000;state={...state,stage:'error',error:e.message};throw e;}).finally(()=>busy=null);return busy;}
 async function apply(){if(!process.send||!process.env.HXZ_SUPERVISED)throw Error('请使用新版启动脚本启动服务，以启用备份和自动重启');if(state.stage!=='ready')throw Error('请先下载并校验更新');state={...state,stage:'applying'};process.send({type:'hxz-update-apply'});return {ok:true,message:'正在备份数据并切换版本，客户端将自动重连'};}
 const receive=v=>{if(v?.type==='hxz-update-failed')state={...state,stage:'error',error:String(v.message||'更新未完成，原服务继续运行')};};process.on('message',receive);
 const init=(async()=>{
   try{
     const stored=JSON.parse(await fs.readFile(settingsFile,'utf8'));
     options={
       autoCheck:stored.autoCheck!==false,
       autoApply:stored.autoApply===true,
       hour:Number.isInteger(stored.hour)&&stored.hour>=0&&stored.hour<24?stored.hour:4
     };
     settingsRecord=stored;
   }catch{ /* First run or unusable settings: start with defaults. */ }
   try{
     const ready=JSON.parse(await fs.readFile(path.join(root,'ready.json'),'utf8'));
     const manifest=updateManifest(ready.envelope);
     if(!newer(manifest.version,VERSION)||!path.resolve(ready.target).startsWith(path.resolve(root,'releases')+path.sep))return;
     const pkg=JSON.parse(await fs.readFile(path.join(ready.target,'package.json'),'utf8'));
     const cached=updateManifest(JSON.parse(await fs.readFile(path.join(root,'manifest.json'),'utf8')));
     if(pkg.version===manifest.version&&cached.file.sha512===manifest.file.sha512&&cached.version===manifest.version){
       state={...state,stage:'ready',available:manifest};
     }
   }catch{ /* A partial download is rechecked before it can become ready. */ }
 })();

 const maintenanceClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'});
 const timer=setInterval(async()=>{
   await init;
   if(disposed||busy||state.stage==='applying')return;
   if(options.autoCheck&&Date.now()>=nextCheck)await check().catch(()=>{});
   if(!options.autoApply||!state.available||state.error||disposed||busy)return;
   if(options.hour!==Number(maintenanceClock.format(new Date())))return;
   if(state.stage!=='ready')await download().catch(()=>{});
   if(options.autoApply&&state.stage==='ready'&&!disposed){
     await apply().catch(e=>{state.error=e.message;});
   }
 },60000);
 timer.unref();

 async function route(req,res,url){
   if(url.pathname!=='/api/admin/updates')return false;
   admin(req);
   await init;
   if(req.method==='GET'){
     const last=await fs.readFile(path.join(root,'last-result.json'),'utf8').then(JSON.parse).catch(()=>null);
     send(res,200,{...state,options,supervised:!!process.env.HXZ_SUPERVISED,last});
     return true;
   }
   if(req.method!=='POST')throw Error('不支持的更新操作');
   const input=await body(req);
   let value;
   switch(input.action){
     case 'check':value=await check();break;
     case 'download':
       if(busy||state.stage==='applying')throw Error('已有更新任务正在进行');
       void download().catch(()=>{});
       value={accepted:true};break;
     case 'apply':value=await apply();break;
     case 'settings':value=await saveOptions(input);break;
     default:throw Error('未知更新操作');
   }
   send(res,200,value);
   return true;
 }
 return {route,close(){disposed=true;process.off('message',receive);lifetime.abort();clearInterval(timer);}};
}
