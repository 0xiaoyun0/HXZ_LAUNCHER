import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {json,noLinks,writeJSON} from '../packages/engine/core/io.mjs';

const defaults={permissions:{autoCrash:false,logs:false,autoCrashLogs:false,repairs:true,manageMods:false,clientPatches:false,sourceTrials:false,authorExtensions:false},limits:{dailyAuto:3,maxOutput:512}};
function policyWith(previous,patch,{fromDisk=false}={}) {
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('AI 权限设置格式无效');
  if(!fromDisk&&Object.keys(patch).some(k=>!['permissions','limits'].includes(k)))throw Error('未知的 AI 权限设置');
  const permissions={...previous.permissions},limits={...previous.limits};
  for (const [key,value] of Object.entries(patch.permissions||{})) {
    if(fromDisk&&!Object.hasOwn(defaults.permissions,key))continue;
    if (!Object.hasOwn(defaults.permissions,key)||typeof value!=='boolean') throw Error('无效的 AI 权限设置');
    permissions[key]=value;
  }
  for (const [key,value] of Object.entries(patch.limits||{})) {
    if(fromDisk&&!Object.hasOwn(defaults.limits,key))continue;
    if (!(key==='dailyAuto'?[1,3,5]:key==='maxOutput'?[256,512,1024,2048,4096,8192]:[]).includes(value)) throw Error('无效的 AI 用量限制');
    limits[key]=value;
  }
  if (!permissions.logs || !permissions.autoCrash) permissions.autoCrashLogs=false;
  return {permissions,limits};
}
export function assistantPolicy(home) {
  const file=path.join(home,'assistant-policy.json');
  async function stored(){
    try { return await json(file); }
    catch (error) { if (error.code==='ENOENT') return {}; throw Error('AI 权限配置无法读取，请检查本机资料目录'); }
  }
  async function read(){return policyWith(defaults,await stored(),{fromDisk:true});}
  return {read,async update(patch){
    const existing=await stored(),value=policyWith(policyWith(defaults,existing,{fromDisk:true}),patch);
    await writeJSON(file,{...existing,permissions:{...existing.permissions,...value.permissions},limits:{...existing.limits,...value.limits}});
    return value;
  }};
}
function day(value) {
  const date=new Date(value);
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
async function claim(file) {
  try { await fs.writeFile(file,'',{flag:'wx',mode:0o600}); return true; }
  catch (error) { if(error.code==='EEXIST')return false;throw error; }
}
// Exclusive event and daily slot creation work across worker restarts and processes.
export async function claimAutoCrash(home,report,limit,now) {
  if (!Number.isFinite(report.created) || now-report.created>24*3600000 || report.created>now+60000) return '这份报告可以手动分析';
  const base=path.join(home,'assistant-auto-usage'),today=day(now),eventDay=day(report.created);
  const digest=createHash('sha256').update(JSON.stringify([report.id,report.created,report.sessionKey||''])).digest('hex');
  await noLinks(path.join(base,eventDay));await noLinks(path.join(base,today));
  await fs.mkdir(path.join(base,eventDay),{recursive:true}); await fs.mkdir(path.join(base,today),{recursive:true});
  for(const item of await fs.readdir(base,{withFileTypes:true})) {
    if(!item.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(item.name) || item.name>=day(now-7*86400000))continue;
    const folder=path.join(base,item.name);
    await noLinks(folder);
    for(const marker of await fs.readdir(folder).catch(()=>[])) if(/^(?:slot-[1-5]|[a-f0-9]{64})$/.test(marker))
      await fs.unlink(path.join(folder,marker)).catch(()=>{});
    await fs.rmdir(folder).catch(()=>{});
  }
  if (!await claim(path.join(base,eventDay,digest))) return '本次崩溃已经申请过自动分析';
  for (let n=1;n<=limit;n++) if(await claim(path.join(base,today,'slot-'+n)))return '';
  return '今天已达到自动分析次数上限，可以手动分析';
}
