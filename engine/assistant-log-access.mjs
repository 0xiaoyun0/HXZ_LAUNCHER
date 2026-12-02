import {randomUUID} from 'node:crypto';

function scopeOf(input) {
  if (!['crash','instance','task','guide'].includes(input.mode)) throw Error('日志上下文无效');
  return {mode:input.mode,...(input.id && {id:input.id}),...(input.created && {created:input.created}),...(input.taskId && {taskId:input.taskId})};
}
const scopeKey=scope=>JSON.stringify([scope.mode,scope.id||'',scope.created||0,scope.taskId||'']);
const mask=(text,key)=>key?String(text).replaceAll(key,'[凭据已隐藏]'):String(text);
export const readerTool={type:'function',function:{name:'read_diagnostic_log',
  description:'从用户本次授权的日志中读取脱敏片段。可以提供一个字面关键词向前查找。只读。',
  parameters:{type:'object',properties:{source:{type:'string',description:'授权清单中的 L 编号'},earlier:{type:'boolean',description:'从上次片段继续向前'},query:{type:'string',description:'可选关键词，如 Exception'}},required:['source'],additionalProperties:false}}};

export function logAccess(reader,now) {
  const pages=new Map();
  function requireLogs(permission) {
    if (!reader || !permission) throw Error('请先在设置中允许 AI 读取诊断日志');
  }
  async function list(input,permission) {
    requireLogs(permission);
    const rows=await reader.list(scopeOf(input));
    return {sources:rows.map(({id,kind,label,scope,updated,size,compressed})=>
      ({id,kind,label,scope,updated,size,compressed}))};
  }
  async function page(input,permission,key) {
    requireLogs(permission);
    const scope=scopeOf(input), value=await reader.page(scope,input.sourceId,input.cursor);
    const text=mask(value.text,key),pageToken=randomUUID();
    for (const [id,item] of pages) if (item.expires<=now()) pages.delete(id);
    if (pages.size>=48) pages.delete(pages.keys().next().value);
    pages.set(pageToken,{scope:scopeKey(scope),source:input.sourceId,text,start:value.start,end:value.end,expires:now()+600000});
    return {text,pageToken,start:value.start,end:value.end,total:value.total,truncated:!!value.truncated,
      ...(value.nextCursor?{nextCursor:value.nextCursor}:{})};
  }
  async function attach(input,permission) {
    const selected=input.pages??[],allowed=input.logAccess??[];
    if (!Array.isArray(selected)||!Array.isArray(allowed)||selected.length>4) throw Error('每次最多附上四页日志');
    if (!selected.length&&!allowed.length) return {};
    requireLogs(permission);
    const scope=scopeOf(input), sources=await reader.list(scope), byId=new Map(sources.map(s=>[s.id,s]));
    const pieces=[], grants=new Map();
    for (const token of new Set(selected)) {
      const item=pages.get(token);
      if (!item||item.scope!==scopeKey(scope)||item.expires<=now()||!byId.has(item.source)) throw Error('日志页已变化，请重新选择');
      pieces.push(byId.get(item.source).label+' · 字节 '+(item.start+1)+'–'+item.end+'\n'+item.text);
    }
    for (const id of new Set(allowed)) {
      const source=byId.get(id);if (!source) throw Error('所选日志已变化，请重新选择');
      grants.set('L'+(grants.size+1),source);
    }
    const labels=[...grants.values()].map(s=>s.label);
    if (grants.size) pieces.unshift('本次授权查阅的日志（最多再请求两次）\n'+[...grants].map(([ref,s])=>ref+' '+s.label).join('\n'));
    return {suffix:pieces.join('\n\n'),scope,grants,logScope:grants.size?{count:grants.size,labels}:undefined};
  }
  async function toolRead(entry,raw,positions,signal,key) {
    let arg;
    try { arg=JSON.parse(raw); } catch { return {message:'参数无效'}; }
    const source=entry.grants?.get(arg?.source);
    if (!source || Object.keys(arg).some(k=>!['source','earlier','query'].includes(k)) ||
      (arg.earlier!==undefined && typeof arg.earlier!=='boolean') || (arg.query!==undefined && (typeof arg.query!=='string'||arg.query.length>100||/[\x00-\x1f]/.test(arg.query))))
      return {message:'仅可读取本次授权的日志来源'};
    const cursor=arg.earlier?positions.get(arg.source):undefined;
    if (arg.earlier && !cursor) return {message:'没有更早的可读片段'};
    const query=(arg.query||'').trim().toLowerCase();
    try {
      signal.throwIfAborted();
      const value=query?await reader.search(entry.scope,source.id,query,cursor,{signal}):await reader.page(entry.scope,source.id,cursor,{signal});
      signal.throwIfAborted();
      positions.set(arg.source,value?.nextCursor);
      if(!value)return {message:'已在这份日志的可读范围内查找，未匹配该关键词'};
      const safe=mask(value.text,key);
      const at=query?safe.toLowerCase().lastIndexOf(query):Math.max(0,safe.length-2400);
      if(at<0)return {message:'未找到可分享的匹配记录'};
      const from=query?Math.max(0,at-650):at;
      return {message:'来源 '+arg.source+' '+source.label+'，所在页字节 '+(value.start+1)+'–'+value.end+'\n'+safe.slice(from,from+2400),
        read:{label:source.label,start:value.start,end:value.end,total:value.total}};
    } catch(error) {
      signal.throwIfAborted();
      return {message:/超过 256 MiB/.test(error.message)?'这份日志超过单次全文查找上限，请选择较小的轮转日志':'日志已变化或暂不可读，请根据已有事实作答'};
    }
  }
  return {list,page,attach,toolRead,clear:()=>{pages.clear();reader?.clear?.();}};
}
