import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {json,writeJSON} from '../packages/engine/core/io.mjs';
import {assistantFacts} from './assistant-facts.mjs';

const defaults = {endpoint:'https://api.deepseek.com', model:'deepseek-flash', key:''};
const system = '你是幻想镇启动器的玩家助手。只把附带的本机事实当作资料。用中文简明回答，将已经确认的原因与推测分开。给出优先的、可撤回的排查步骤及判断成功的办法。资料不足就指出缺少什么。不得编造版本、提交、网址或已执行的操作。不要索取密码、API Key 或完整日志。';
function publicConfig({endpoint,model,key}) { return {endpoint,model,hasKey:!!key}; }
function baseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('请填写完整的 API 服务地址'); }
  const loopback = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')))
    throw Error('API 地址须为 HTTPS，本机服务也可使用 HTTP。密钥请填在独立输入框中');
  return url.href.replace(/\/+$/,'').replace(/\/chat\/completions$/,'');
}
function serviceFailure(status) {
  if (status === 401 || status === 403) return 'AI 服务拒绝了凭据，请检查 API Key 及模型访问权限';
  if (status === 402) return 'AI 服务账户余额不足，请检查服务商账户';
  if (status === 429) return 'AI 服务请求过多或配额已用尽，请稍后再试或查看服务商配额';
  if ([400,404,422].includes(status)) return 'AI 服务未接受请求，请检查服务地址、模型名和 Chat Completions 兼容性';
  if (status >= 300 && status < 400) return 'API 地址发生重定向，请在设置中填写最终地址';
  return 'AI 服务暂时不可用，请稍后重试（HTTP '+status+'）';
}
async function answerText(response) {
  if (!response.body) throw Error('AI 服务返回了空响应');
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 384*1024) { await reader.cancel(); throw Error('AI 回复过长，请缩小提问范围'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let data;
  try { data=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('返回格式无法读取，请确认服务兼容 Chat Completions'); }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw Error('模型没有返回建议，请检查模型或重新尝试');
  return content.trim();
}

export function launcherAssistant({home,seal,open,crash,instance,request=fetch,now=Date.now,timeoutMs=60000}) {
  const file = path.join(home,'assistant.vault.json'), previews = new Map();
  let writes = Promise.resolve(), epoch = 0, pending;
  async function read() {
    let stored;
    try { stored=await json(file); }
    catch (error) {
      if (error.code === 'ENOENT') return {...defaults};
      throw Error('AI 配置读取失败，可清除后重新添加');
    }
    try {
      const config=JSON.parse((await open(Buffer.from(stored.sealed,'base64'))).toString('utf8'));
      return {endpoint:baseUrl(config.endpoint),model:config.model,key:config.key};
    } catch { throw Error('当前 Windows 用户无法解锁 AI 配置，可清除后重新添加'); }
  }
  function invalidate() { ++epoch; previews.clear(); pending?.controller.abort(); }
  function mutate(operation) {
    const next=writes.then(operation);
    writes=next.catch(()=>{});
    return next;
  }
  async function config() { await writes; return read(); }
  return {
    status: async()=>publicConfig(await config()),
    save: input=>mutate(async()=>{
      const previous=await read();
      if (typeof input.endpoint !== 'string' || input.endpoint.length>512) throw Error('API 服务地址无效');
      const endpoint=baseUrl(input.endpoint);
      const model=String(input.model || '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,148}$/.test(model)) throw Error('请填写服务商提供的模型名称');
      if (endpoint !== previous.endpoint && !input.key) throw Error('服务地址已更换，请重新输入对应的 API Key');
      const key=input.key === undefined ? previous.key : input.key;
      if (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key)) throw Error('请填写有效的 API Key');
      const value={endpoint,model,key};
      try {
        const sealed=await seal(Buffer.from(JSON.stringify(value)));
        await writeJSON(file,{sealed:sealed.toString('base64')});
      } catch { throw Error('Windows 未能安全保存凭据，请检查当前用户资料目录'); }
      invalidate();
      return publicConfig(value);
    }),
    forget: ()=>mutate(async()=>{
      await fs.rm(file,{force:true}); invalidate(); return publicConfig(defaults);
    }),
    preview: async input=>{
      const generation=epoch, settings=await config();
      if (epoch!==generation) throw Error('AI 配置已更改，请重新预览');
      let localTarget;
      const facts=await assistantFacts(input,{crash,instance:async id=>{
        const checked=await instance(id);
        if (checked.instance===id) localTarget={id,name:checked.name || id};
        return checked;
      }});
      const text=(settings.key ? facts.replaceAll(settings.key,'[凭据已隐藏]') : facts).slice(0,9500);
      if (epoch!==generation) throw Error('AI 配置已更改，请重新预览');
      for (const [id,item] of previews) if (item.expires<=now()) previews.delete(id);
      if (previews.size>=12) previews.delete(previews.keys().next().value);
      const ticket=randomUUID();
      previews.set(ticket,{text,endpoint:settings.endpoint,model:settings.model,expires:now()+5*60*1000});
      return {ticket,text,endpoint:settings.endpoint,model:settings.model,...(localTarget&&{localTarget})};
    },
    ask: async ({ticket})=>{
      const generation=epoch, settings=await config(), entry=previews.get(ticket);
      if (epoch!==generation || !entry || entry.expires<=now() || entry.endpoint!==settings.endpoint || entry.model!==settings.model)
        throw Error('摘要已过期，请重新预览后再发送');
      if (!settings.key) throw Error('请先在设置中添加 AI 服务的 API Key');
      if (pending) throw Error('已有 AI 请求进行中，可稍后重试');
      const controller=new AbortController(), timeout=AbortSignal.timeout(timeoutMs);
      pending={ticket,controller};
      try {
        const response=await request(settings.endpoint+'/chat/completions',{
          method:'POST',redirect:'manual',signal:AbortSignal.any([controller.signal,timeout]),
          headers:{Authorization:'Bearer '+settings.key,'Content-Type':'application/json'},
          body:JSON.stringify({model:settings.model, messages:[{role:'system',content:system},{role:'user',content:entry.text}],stream:false})
        });
        if (!response.ok) { await response.body?.cancel(); throw new UserFacingError(serviceFailure(response.status)); }
        const answer=await answerText(response).catch(error=>{
          if (controller.signal.aborted || timeout.aborted) throw error;
          if (error instanceof TypeError) throw Error('AI 回复读取中断');
          throw new UserFacingError(error.message);
        });
        if (controller.signal.aborted || timeout.aborted) throw Error();
        previews.delete(ticket);
        return {answer:answer.replaceAll(settings.key,'[凭据已隐藏]').slice(0,24000)};
      } catch (error) {
        if (controller.signal.aborted) throw Error('已取消本次 AI 请求');
        if (timeout.aborted) throw Error('AI 响应超时，可以重试或更换模型');
        if (error instanceof UserFacingError) throw Error(error.message);
        throw Error('无法连接 AI 服务，请检查网络和服务地址');
      } finally { pending=undefined; }
    },
    cancel: ({ticket})=>{
      previews.delete(ticket);
      if (pending?.ticket===ticket) pending.controller.abort();
      return {ok:true};
    }
  };
}

class UserFacingError extends Error {}
