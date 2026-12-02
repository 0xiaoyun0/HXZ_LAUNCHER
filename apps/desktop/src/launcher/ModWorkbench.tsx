import {useEffect,useId,useRef,useState} from 'react';
import {useLocation,useNavigate} from 'react-router-dom';
import {MessageCircle} from 'lucide-react';
import {useSnapshot} from 'valtio';
import {invoke,ui} from '../model';
import {Button,Modal} from '../ui';
import type {AssistantStatus} from './Assistant';
import {AssistantLogBrowser,logRange,type LogSelection} from './AssistantLogBrowser';
import {ChoiceGroup} from './ChoiceControls';
import {AssistantFilePreview,type FileView} from './AssistantFilePreview';
import {SourcePatchTrial} from './SourcePatchTrial';
import './assistant.css';

type SearchKind='add'|'remove'|'restore';
type Kind=SearchKind|'patch'|'sourcePatch';
type Action={kind:Kind;title:string;planToken:string};
type Preview={ticket:string;text:string;endpoint:string;model:string;trialToken?:string;logScope?:{count:number;labels:string[]}};
export type ModAssistantPlan={answer:string;actions?:Action[];usage?:{input?:number;output?:number;calls:number};reads?:{label:string;start:number;end:number;total:number}[]};
type Option={token:string;title:string;detail:string;filename?:string;files?:(FileView|string)[]};
type Choices={message:string;options:Option[]};
type Outcome={message:string;undoToken?:string;undoExpiresAt?:number};
type History={token:string;title:string;expiresAt:number};
type Selection={kind:Kind;data:Choices};
type Busy='status'|'preview'|'ask'|'options'|'apply'|'undo';
const labels:Record<Kind,string>={add:'安装模组',remove:'移除模组',restore:'恢复模组',patch:'安装客户端修复模组',sourcePatch:'客户端源码修复'};
const verbs:Record<Exclude<Kind,'sourcePatch'>,string>={add:'确认安装',remove:'确认移除',restore:'确认恢复',patch:'确认安装修复模组'};
const history=new Map<string,History[]>();
const currentHistory=(key:string)=>(history.get(key)||[]).filter(item=>item.expiresAt>Date.now());
const cancelTicket=(ticket:string)=>{if(ticket)void invoke('assistant.cancel',{ticket}).catch(()=>{});};

type EntryProps={id:string;name:string;root:string;disabled?:boolean;onChanged:()=>void;fromCrash?:boolean;label?:string;initialPlan?:ModAssistantPlan};
export function ModWorkbenchEntry({id,name,root,disabled,onChanged,fromCrash=false,label='模组助手',initialPlan}:EntryProps){
  const [open,setOpen]=useState(false);
  return <><Button icon={MessageCircle} disabled={disabled} onClick={()=>setOpen(true)}>{label}</Button>
    {open&&<Workbench key={JSON.stringify([root,id])} id={id} name={name} historyKey={JSON.stringify([root,id])} fromCrash={fromCrash} initialPlan={initialPlan} onChanged={onChanged} close={()=>setOpen(false)}/>}
  </>;
}

function Workbench({id,name,historyKey,onChanged,close,fromCrash,initialPlan}:{id:string;name:string;historyKey:string;onChanged:()=>void;close:()=>void;fromCrash:boolean;initialPlan?:ModAssistantPlan}){
  const {pathname}=useLocation(),navigate=useNavigate(),group=useId();
  const currentCrash=useSnapshot(ui).crash,hasCrash=currentCrash?.id===id;
  const [status,setStatus]=useState<AssistantStatus|null>(null),[mode,setMode]=useState<'ai'|'name'>('ai');
  const [kind,setKind]=useState<SearchKind>('add'),[question,setQuestion]=useState(fromCrash?'结合这次崩溃的日志和已装模组，编写针对本次问题的客户端修复模组，并在隔离实例中验证。':''),[query,setQuery]=useState('');
  const [includeCrash,setIncludeCrash]=useState(fromCrash);
  const logs=useRef<LogSelection>({pages:[],logAccess:[]});
  const [busy,setBusy]=useState<Busy|null>('status'),[preview,setPreview]=useState<Preview|null>(null),[plan,setPlan]=useState<ModAssistantPlan|null>(initialPlan||null);
  const firstAction=useRef(initialPlan?.actions?.length===1?initialPlan.actions[0]:undefined);
  const [choices,setChoices]=useState<Selection|null>(null),[selected,setSelected]=useState('');
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[undos,setUndos]=useState(()=>currentHistory(historyKey));
  const sequence=useRef(0),running=useRef<Busy|null>(null),ticket=useRef('');
  const previewHeading=useRef<HTMLHeadingElement>(null),planHeading=useRef<HTMLHeadingElement>(null),choicesHeading=useRef<HTMLHeadingElement>(null);
  const option=choices?.data.options.find(o=>o.token===selected);
  const isWriting=()=>running.current==='apply'||running.current==='undo';

  function invalidate(){
    sequence.current++;running.current=null;
    cancelTicket(ticket.current);ticket.current='';
  }
  function edit(){
    invalidate();setBusy(null);setPreview(null);setPlan(null);setChoices(null);setSelected('');setError('');setNotice('');
  }
  async function run<T>(op:Busy,fn:()=>Promise<T>,done:(result:T)=>void,stale?:(value:T)=>void){
    if(running.current)return;
    const n=++sequence.current;
    running.current=op;setBusy(op);setError('');setNotice('');
    try{
      const value=await fn();
      if(n===sequence.current)done(value);else stale?.(value);
    }catch(e){
      if(n===sequence.current)setError((e as Error).message);
    }finally{
      if(n===sequence.current){running.current=null;setBusy(null);}
    }
  }
  function getStatus(){void run('status',()=>invoke<AssistantStatus>('assistant.status'),setStatus);}
  useEffect(()=>{getStatus();return invalidate;},[]);
  useEffect(()=>{
    const action=firstAction.current;
    if(status&&action){
      firstAction.current=undefined;
      if(status.permissions.sourceTrials&&action.kind==='sourcePatch')getOptions(action);
    }
  },[status]);
  useEffect(()=>{if(preview)previewHeading.current?.focus();},[preview]);
  useEffect(()=>{if(plan)planHeading.current?.focus();},[plan]);
  useEffect(()=>{if(choices)choicesHeading.current?.focus();},[choices]);
  function leave(){if(isWriting()){setNotice('正在写入实例，完成后可关闭。');return;}invalidate();close();}
  function configure(key=false){
    leave();if(ui.dialog==='mods'||ui.dialog==='crash')ui.dialog='';
    navigate(pathname.startsWith('/lite')?'/lite/settings/assistant':'/settings?section=assistant',
      {state:key?{focusAssistantKey:true}:{focusAssistantMods:true}});
  }
  function prepare(trialToken?:string){
    edit();
    void run('preview',()=>invoke<Preview>('assistant.preview',{mode:'modwork',id,question:question.trim(),includeCrash:hasCrash&&includeCrash,
      ...(hasCrash&&includeCrash&&{created:currentCrash.created}),...(trialToken&&{trialToken}),...logs.current}),p=>{
      ticket.current=p.ticket;setPreview({...p,trialToken});
    },p=>cancelTicket(p.ticket));
  }
  function ask(){
    if(!ticket.current)return;
    void run('ask',()=>invoke<ModAssistantPlan>('assistant.ask',{ticket:ticket.current}),p=>{
      ticket.current='';setPreview(null);setPlan(p);
    });
  }
  function getOptions(action?:Action){
    setChoices(null);setSelected('');
    const request=action?{id,planToken:action.planToken}:{id,intent:{kind,query:query.trim()}};
    void run('options',()=>invoke<Choices>('assistant.mods.options',request),data=>{
      setChoices({kind:action?.kind||kind,data});
      if(data.options.length===1)setSelected(data.options[0].token);
    });
  }
  function record(next:History[]){
    if(next.length)history.set(historyKey,next);else history.delete(historyKey);
    setUndos(next);
  }
  useEffect(()=>{
    if(!undos.length)return;
    const nextExpiry=Math.min(...undos.map(item=>item.expiresAt));
    const timer=window.setTimeout(()=>record(currentHistory(historyKey)),Math.max(0,nextExpiry-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[historyKey,undos]);
  function apply(verifiedToken?:string){
    if(!option||!choices||(choices.kind==='sourcePatch'&&!verifiedToken))return;
    const title=labels[choices.kind]+' · '+option.title;
    void run('apply',()=>invoke<Outcome>('assistant.mods.apply',{id,token:verifiedToken||option.token}),result=>{
      const previous=currentHistory(historyKey);
      if(result.undoToken&&result.undoExpiresAt){
        record([{token:result.undoToken,title,expiresAt:result.undoExpiresAt},...previous]);
      }
      setNotice(result.message);setChoices(null);setSelected('');onChanged();
    });
  }
  function undo(item:History){
    void run('undo',()=>invoke<Outcome>('assistant.mods.undo',{id,token:item.token}),result=>{
      record(currentHistory(historyKey).filter(u=>u.token!==item.token));
      setNotice(result.message);setChoices(null);setSelected('');onChanged();
    });
  }
  const manage=!!status?.permissions.manageMods,patch=!!status?.permissions.clientPatches,source=!!status?.permissions.sourceTrials;
  const pendingText=busy&&{status:'正在读取助手权限…',preview:'正在准备本机摘要…',ask:'模型正在拟定方案…',
    options:kind==='add'&&mode==='name'?'正在查询兼容版本…':'正在核对实例与候选文件…',apply:'正在核验并写入实例…',undo:'正在撤销改动…'}[busy];
  return <Modal open title="模组助手" description={'当前实例 · '+name} onClose={leave} wide>
    <div className="assistant-flow mod-workbench">
      <ChoiceGroup label="操作方式" options={[[ 'ai','请 AI 拟方案'],['name','按名称查找']]} value={mode} disabled={!!busy}
        onChange={v=>{edit();logs.current={pages:[],logAccess:[]};setMode(v as typeof mode);}}/>
      {status&&mode==='ai'&&<>
        <label className="assistant-field"><span>希望怎样调整这个实例？</span>
          <textarea rows={2} maxLength={320} disabled={!!busy} value={question} onChange={e=>{edit();setQuestion(e.target.value);}}
            placeholder="例如，给我找一个查看合成表的模组，或者修复工坊扳手的中文名称。"/></label>
        {source&&hasCrash?<p className="assistant-note">附上崩溃摘要后，助手可结合已装模组编写修复源码。查看源码后可进行隔离试验。</p>:
          patch&&<p className="assistant-note">Minecraft 1.21.1 的 Fabric 和 NeoForge 实例可修复译名与物品模型。NeoForge 还支持调整物品的悬停提示。</p>}
        {hasCrash&&<label className="assistant-log-check"><input type="checkbox" checked={includeCrash} disabled={!!busy}
          onChange={e=>{edit();logs.current={pages:[],logAccess:[]};setIncludeCrash(e.target.checked);}}/>附上此实例最近一次崩溃的摘要</label>}
        {status.permissions.logs&&<AssistantLogBrowser key={hasCrash&&includeCrash?'crash':'instance'} context={hasCrash&&includeCrash?{mode:'crash',id,created:currentCrash.created}:{mode:'instance',id}} locked={!!busy}
          onChange={next=>{edit();logs.current=next;}}/>}
        {!status.hasKey&&<p className="assistant-actions assistant-note">需配置模型服务，也可以按名称查找模组。
          <button type="button" className="small-action" onClick={()=>configure(true)}>配置 AI 服务</button></p>}
        {(!manage||!patch||(hasCrash&&!source))&&<p className="assistant-actions assistant-note">{hasCrash&&!source?'源码修复试验权限已关闭。':!manage&&!patch?'模组管理与资源修复权限均已关闭。':!manage?'模组管理权限已关闭。':'资源修复权限已关闭。'}
          <button type="button" className="small-action" onClick={()=>configure()}>设置助手权限</button></p>}
        {status.hasKey&&(manage||patch||source)&&!preview&&!plan&&<div className="assistant-actions">
          <button type="button" className="small-action" disabled={!!busy||!question.trim()} onClick={()=>prepare()}>预览发送内容</button></div>}
        {preview&&<section className="assistant-flow" aria-label="发送预览">
          <h3 tabIndex={-1} ref={previewHeading}>发送预览</h3>
          <div className="assistant-destination"><span>接收服务</span><strong>{preview.endpoint}</strong><span>模型</span><strong>{preview.model}</strong></div>
          <pre className="assistant-document" tabIndex={0} aria-label="将发送的内容">{preview.text}</pre>
          {preview.logScope&&<p className="assistant-note">本次允许查阅 {preview.logScope.count} 个日志来源（{preview.logScope.labels.join('、')}），最多追加两次模型请求。</p>}
          <div className="assistant-actions"><button type="button" className="launch-primary" disabled={!!busy} onClick={ask}>确认发送</button>
            {error&&<button type="button" className="small-action" disabled={!!busy} onClick={()=>prepare(preview.trialToken)}>重新预览</button>}
            <span className="assistant-note">本次请求可能产生模型费用。</span></div></section>}
        {plan&&<section className="assistant-flow" aria-label="AI 方案"><h3 tabIndex={-1} ref={planHeading}>AI 方案</h3><div className="assistant-document" tabIndex={0}>{plan.answer}</div>
          {plan.usage&&<p className="assistant-note">模型请求 {plan.usage.calls} 次{typeof plan.usage.input==='number'&&' · 输入 '+plan.usage.input+' token'}{typeof plan.usage.output==='number'&&' · 输出 '+plan.usage.output+' token'}</p>}
          {!!plan.reads?.length&&<ul>{plan.reads.map((row,i)=><li key={i}>{row.label} · {logRange(row)}</li>)}</ul>}
          {!!plan.actions?.length&&<div className="mod-work-actions">{plan.actions.map(action=><button type="button" className="small-action" key={action.planToken}
            disabled={!!busy} onClick={()=>getOptions(action)}>{action.title}</button>)}</div>}
          {fromCrash&&<button type="button" className="small-action" disabled={!!busy} onClick={edit}>重新拟定方案</button>}</section>}
      </>}
      {status&&mode==='name'&&<>
        <ChoiceGroup label="模组操作" value={kind} disabled={!!busy} options={[[ 'add','安装'],['remove','移除'],['restore','恢复已移除']]}
          onChange={v=>{edit();setKind(v as SearchKind);}}/>
        {manage?<form className="assistant-flow" onSubmit={e=>{e.preventDefault();if(!busy&&(kind==='restore'||query.trim()))getOptions();}}>
          <label className="assistant-field"><span>{kind==='add'?'在线查找兼容模组':kind==='remove'?'查找此实例的模组':'查找已移除的模组'}</span>
            <input type="search" value={query} maxLength={100} disabled={!!busy} onChange={e=>{edit();setQuery(e.target.value);}}
              placeholder={kind==='add'?'名称或项目 ID':kind==='restore'?'留空以查看所有已移除的模组':'模组名或文件名'}/></label>
          <div className="assistant-actions"><button type="submit" className="small-action" disabled={!!busy||(kind!=='restore'&&!query.trim())}>查找候选</button>
            <span className="assistant-note">{kind==='add'?'从 Modrinth 查询，免模型费用。':'仅在本机查询。'}</span></div></form>:
          <p className="assistant-actions assistant-note">模组管理权限已关闭。<button type="button" className="small-action" onClick={()=>configure()}>设置助手权限</button></p>}
      </>}
      {choices&&<section className="assistant-flow" aria-label="操作确认"><h3 tabIndex={-1} ref={choicesHeading}>{labels[choices.kind]}</h3><p>{choices.data.message}</p>
        {!!choices.data.options.length&&<fieldset className="assistant-repair-options"><legend>选择要处理的文件</legend>
          {choices.data.options.map(o=><label key={o.token}><input type="radio" name={group} disabled={!!busy} checked={o.token===selected}
            onChange={()=>{setSelected(o.token);setError('');}}/><span><strong>{o.title}</strong><small>{o.detail}</small>{o.filename&&<code>{o.filename}</code>}</span></label>)}</fieldset>}
        {option&&<AssistantFilePreview key={option.token} files={option.files||[]}/>}
        {option&&choices.kind==='sourcePatch'?<SourcePatchTrial key={option.token} id={id} token={option.token} disabled={!!busy}
          onInstall={apply} onRevise={()=>prepare(option.token)} onDiscard={()=>{setChoices(null);setSelected('');setError('');}}/>:option&&choices.kind!=='sourcePatch'&&
        <div className="assistant-actions"><button type="button" className="launch-primary" disabled={!!busy} onClick={()=>apply()}>{verbs[choices.kind]}</button>
          <button type="button" className="small-action" disabled={!!busy} onClick={()=>{setChoices(null);setSelected('');setError('');}}>放弃这项改动</button></div>}</section>}
      {undos.length>0&&<section className="assistant-flow" aria-label="可撤销的改动"><h3>可撤销的改动</h3>
        {undos.map(u=><div className="assistant-repair-undo" key={u.token}><span>{u.title} · {new Date(u.expiresAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})} 前可撤销</span><button type="button" className="small-action" disabled={!!busy} onClick={()=>undo(u)}>撤销这项改动</button></div>)}</section>}
      {pendingText&&<div className="assistant-actions" role="status">{pendingText}{busy==='ask'&&<button type="button" className="small-action" onClick={edit}>取消请求</button>}</div>}
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert" className="inline-error">{error}</p>}
      {!status&&!busy&&<div className="assistant-actions"><button type="button" className="small-action" onClick={getStatus}>重试读取权限</button></div>}
    </div>
  </Modal>;
}
