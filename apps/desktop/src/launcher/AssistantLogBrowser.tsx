import {useEffect,useRef,useState} from 'react';
import {invoke} from '../model';

export type LogContext={mode:'crash'|'instance'|'guide'|'task';id?:string;created?:number;taskId?:string};
export type LogSelection={pages:string[];logAccess:string[]};
type Source={id:string;label:string;updated:number;size?:number;kind?:string;scope?:string};
type LogPage={text:string;start:number;end:number;total:number;nextCursor?:string;truncated:boolean;pageToken:string};
type Attachment={token:string;key:string;sourceId:string;label:string;range:string};
const maxPages=4,perView=6;
const day=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const modified=(t:number)=>{const d=new Date(t);return t&&Number.isFinite(d.getTime())?day(d)+' '+d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'';};
const scopeNames:Record<string,string>={launcher:'启动器',instance:'当前实例',shared:'共享游戏目录'};
export function logRange({start,end,total}:{start:number;end:number;total:number}){
  const fmt=(v:number)=>v.toLocaleString('zh-CN');
  return total&&end>start?'脱敏文本第 '+fmt(start+1)+' ～ '+fmt(end)+' 字节 / 共 '+fmt(total)+' 字节':'空日志';
}

export function AssistantLogBrowser({context,onChange,locked}:{context:LogContext;onChange:(value:LogSelection)=>void;locked:boolean}){
  const [open,setOpen]=useState(false),[sources,setSources]=useState<Source[]|null>(null);
  const [filter,setFilter]=useState(''),[batch,setBatch]=useState(0),[active,setActive]=useState<Source|null>(null);
  const [page,setPage]=useState<LogPage|null>(null),[history,setHistory]=useState<(string|undefined)[]>([]);
  const [pending,setPending]=useState(''),[error,setError]=useState('');
  const [attachments,setAttachments]=useState<Attachment[]>([]),[allowed,setAllowed]=useState<string[]>([]);
  const request=useRef(0);
  const documentView=useRef<HTMLPreElement>(null),keyboardSource=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>()=>{++request.current;},[]);
  useEffect(()=>{
    if(page&&keyboardSource.current===document.activeElement)documentView.current?.focus();
    if(page)keyboardSource.current=null;
  },[page]);
  const update=(next:Attachment[],access:string[])=>{setAttachments(next);setAllowed(access);onChange({pages:next.map(a=>a.token),logAccess:access});};
  async function loadSources(){
    const seq=++request.current;setPending('正在读取日志目录…');setError('');
    setActive(null);setPage(null);setHistory([]);
    try{
      const data=await invoke<{sources:Source[]}>('assistant.logs',context);
      if(seq!==request.current)return;
      setSources(data.sources);setBatch(0);
      const valid=new Set(data.sources.map(s=>s.id));
      const included=attachments.filter(a=>valid.has(a.sourceId)),access=allowed.filter(s=>valid.has(s));
      if(included.length!==attachments.length||access.length!==allowed.length)update(included,access);
    }catch(e){if(seq===request.current)setError((e as Error).message);}
    finally{if(seq===request.current)setPending('');}
  }
  async function read(source:Source,cursors:(string|undefined)[],sourceButton:HTMLButtonElement|null=null){
    const seq=++request.current;setPending('正在读取并脱敏…');setError('');
    keyboardSource.current=sourceButton;
    setActive(source);setPage(null);setHistory(cursors);
    try{
      const data=await invoke<LogPage>('assistant.logPage',{...context,sourceId:source.id,cursor:cursors.at(-1)});
      if(seq===request.current)setPage(data);
    }catch(e){if(seq===request.current)setError((e as Error).message);}
    finally{if(seq===request.current)setPending('');}
  }
  function toggle(){
    if(open){++request.current;setPending('');setOpen(false);}
    else{setOpen(true);if(sources===null)void loadSources();}
  }
  const shown=(sources||[]).filter(source=>[source.label,modified(source.updated),scopeNames[source.scope||'']].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(shown.length/perView)),current=Math.min(batch,pages-1);
  const key=active&&page?JSON.stringify([active.id,page.start,page.end,page.total]):'';
  const included=attachments.some(a=>a.key===key);
  const busy=!!pending,selectionLocked=locked||pending==='正在读取日志目录…';
  return <section className="assistant-logs" aria-label="诊断日志">
      <div className="assistant-repair-head"><div className="assistant-actions"><button type="button" className="small-action" aria-expanded={open} onClick={toggle}>{open?'收起诊断日志':'查看诊断日志'}</button>
        {open&&sources&&<button type="button" className="small-action" disabled={locked||busy} onClick={loadSources}>刷新来源</button>}</div>
      {(attachments.length>0||allowed.length>0)&&<small>已附 {attachments.length} 页 · 可查阅 {allowed.length} 个来源</small>}</div>
    {open&&<>
      {sources&&sources.length>0&&<>
        <label className="assistant-field"><span>筛选日志来源</span><input type="search" placeholder="日志名称或日期（年-月-日）" value={filter} onChange={e=>{setFilter(e.target.value);setBatch(0);}}/></label>
        <ul className="assistant-log-sources">{shown.slice(current*perView,(current+1)*perView).map(source=><li key={source.id}>
          <button type="button" className="assistant-log-source" aria-pressed={active?.id===source.id} onClick={e=>read(source,[undefined],e.detail===0?e.currentTarget:null)}>
            <strong>{source.label}</strong><small>{[scopeNames[source.scope||''],modified(source.updated),typeof source.size==='number'?source.size.toLocaleString('zh-CN')+' 字节':''].filter(Boolean).join(' · ')}</small></button>
          <label className="assistant-log-check"><input type="checkbox" disabled={selectionLocked} aria-label={'允许 AI 查阅 '+source.label} checked={allowed.includes(source.id)}
            onChange={e=>update(attachments,e.target.checked?[...allowed,source.id]:allowed.filter(v=>v!==source.id))}/>允许查阅</label></li>)}</ul>
        {!shown.length&&<p role="status">没有匹配的来源。</p>}
        {pages>1&&<nav className="assistant-actions" aria-label="日志来源分页"><button type="button" className="small-action" disabled={!current} onClick={()=>setBatch(current-1)}>上一组</button>
          <span>{current+1} / {pages}</span><button type="button" className="small-action" disabled={current+1>=pages} onClick={()=>setBatch(current+1)}>下一组</button></nav>}
        <div className="assistant-log-consent"><strong>允许 AI 本次按需查阅</strong>
          <p>确认发送后，模型可从勾选的来源继续读取脱敏片段，并直接发送给下方的接收服务。只想发送预览中的几页时，请将来源留空。</p>
          <div className="assistant-actions"><button type="button" className="small-action" disabled={selectionLocked||allowed.length===sources.length} onClick={()=>update(attachments,sources.map(s=>s.id))}>全选全部 {sources.length} 个来源</button>
            <button type="button" className="small-action" disabled={selectionLocked||!allowed.length} onClick={()=>update(attachments,[])}>清除查阅授权</button></div></div>
      </>}
      {sources?.length===0&&<p role="status">当前没有可读取的诊断日志。</p>}
      {pending&&<p role="status">{pending}</p>}
      {error&&<div className="assistant-actions"><p role="alert" className="inline-error">{error}</p>
        <button type="button" className="small-action" onClick={()=>active?read(active,history.length?history:[undefined]):loadSources()}>重试读取</button></div>}
      {page&&active&&<div className="assistant-log-view">
        <h3>{active.label}</h3><p>{logRange(page)} · {history.length===1?'最新一页':'从最新起第 '+history.length+' 页'}</p>
        {page.truncated&&<p className="assistant-note">读取时有超长日志行被省略。</p>}
        <pre className="assistant-document" ref={documentView} tabIndex={0} aria-label="本机脱敏日志">{page.text||'本页没有可显示的文本。'}</pre>
        <nav className="assistant-actions" aria-label="切换日志片段">
          <button type="button" className="small-action" disabled={busy||history.length<2} onClick={()=>read(active,history.slice(0,-1))}>更新一页</button>
          <button type="button" className="small-action" disabled={busy||!page.nextCursor} onClick={()=>read(active,[...history,page.nextCursor!])}>更早一页</button>
          <button type="button" className="small-action" disabled={locked||included||!page.text||attachments.length>=maxPages}
            onClick={()=>update([...attachments,{token:page.pageToken,key,sourceId:active.id,label:active.label,range:logRange(page)}],allowed)}>{included?'本页已附上':'将本页加入预览'}</button>
        </nav></div>}
      {attachments.length>0&&<div className="assistant-log-view"><h3>已选日志页（{attachments.length} / {maxPages}）</h3>
        <ul className="assistant-log-sources">{attachments.map(item=><li key={item.key}><div><strong>{item.label}</strong><small>{item.range}</small></div>
          <button type="button" className="small-action" disabled={selectionLocked} aria-label={'移除 '+item.label+' '+item.range} onClick={()=>update(attachments.filter(v=>v.key!==item.key),allowed)}>移除</button></li>)}</ul></div>}
    </>}
  </section>;
}
