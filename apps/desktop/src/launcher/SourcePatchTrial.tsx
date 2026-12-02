import {useEffect,useRef,useState} from 'react';
import {useSnapshot} from 'valtio';
import {account,invoke,state} from '../model';

type Phase='ready'|'running'|'passed'|'inconclusive'|'failed'|'unavailable'|'cancelled';
type StepStatus='pending'|'running'|'passed'|'failed'|'skipped';
type TrialReport={phase:Phase;message:string;steps:{label:string;status:StepStatus;detail?:string}[];installToken?:string};
const phaseLabel:Record<Phase,string>={ready:'准备试验',running:'正在试验',passed:'已验证这次修复',inconclusive:'尚未验证修复有效',failed:'试验未通过',unavailable:'试验环境不可用',cancelled:'已取消试验'};
const stepLabel:Record<StepStatus,string>={pending:'等待',running:'进行中',passed:'通过',failed:'失败',skipped:'未执行'};
const stop=(id:string,token:string)=>invoke<TrialReport>('assistant.trial.cancel',{id,token});

export function SourcePatchTrial({id,token,disabled,onInstall,onDiscard,onRevise}:{id:string;token:string;disabled:boolean;onInstall:(token:string)=>void;onDiscard:()=>void;onRevise:()=>void}){
  const role=account(useSnapshot(state)),canStart=!!(role?.authenticated&&role?.uuid);
  const [report,setReport]=useState<TrialReport|null>(null),[busy,setBusy]=useState<'start'|'stop'|null>(null),[error,setError]=useState('');
  const live=useRef(true),active=useRef(false),sequence=useRef(0),operation=useRef(false);
  useEffect(()=>{
    live.current=true;
    return ()=>{live.current=false;sequence.current++;if(active.current)void stop(id,token).catch(()=>{});};
  },[id,token]);
  function accept(reply:TrialReport){
    if(!Object.hasOwn(phaseLabel,reply?.phase)||!Array.isArray(reply.steps))throw Error('无法读取试验结果，请重新查询。');
    active.current=reply.phase==='running';
    setReport(reply);
  }
  async function start(){
    if(operation.current||active.current||disabled||!canStart)return;
    operation.current=true;active.current=true;setReport(null);setBusy('start');setError('');const n=++sequence.current;
    try{
      const reply=await invoke<TrialReport>('assistant.trial.start',{id,token});
      if(live.current&&sequence.current===n)accept(reply);
      else if(!live.current&&reply.phase==='running')void stop(id,token).catch(()=>{});
    }catch(e){if(live.current&&sequence.current===n)setError((e as Error).message);}
    finally{if(live.current&&sequence.current===n){setBusy(null);operation.current=false;}}
  }
  async function refresh(){
    const n=sequence.current;
    try{
      const reply=await invoke<TrialReport>('assistant.trial.status',{id,token});
      if(live.current&&n===sequence.current){accept(reply);setError('');}
    }catch(e){if(live.current&&n===sequence.current)setError((e as Error).message);}
  }
  useEffect(()=>{
    if(report?.phase!=='running'||busy||error)return;
    const timeout=window.setTimeout(()=>void refresh(),1000);
    return ()=>window.clearTimeout(timeout);
  },[report,busy,error]);
  async function cancel(){
    if(operation.current||!active.current)return;
    operation.current=true;setBusy('stop');setError('');const n=++sequence.current;
    try{const result=await stop(id,token);if(live.current&&sequence.current===n)accept(result);}
    catch(e){if(live.current&&sequence.current===n)setError((e as Error).message);}
    finally{if(live.current&&sequence.current===n){operation.current=false;setBusy(null);}}
  }
  const running=active.current;
  return <section className="assistant-trial" aria-label="隔离试验">
    <h3>隔离试验</h3>
    {!report&&<p>先用当前实例的模组复现崩溃，再在相同条件下试启动补丁。只有复现与修复都得到验证后，才能安装到游戏实例。</p>}
    {!canStart&&<p className="assistant-note">请先登录并选择游戏角色。隔离试验使用独立的离线身份。</p>}
    {report&&<><p role="status"><strong>{phaseLabel[report.phase]}</strong>{report.message&&<span> · {report.message}</span>}</p>
      {report.steps.length>0&&<ol className="assistant-trial-steps">{report.steps.map((step,i)=><li key={i} data-status={step.status}>
        <strong>{step.label}</strong><span>{stepLabel[step.status]}</span>{step.detail&&<small>{step.detail}</small>}</li>)}</ol>}</>}
    {error&&<p role="alert" className="inline-error">{error}</p>}
    {report?.phase==='passed'&&report.installToken&&<p className="assistant-note">安装后，补丁随正式游戏运行，拥有普通客户端模组的文件和网络权限。</p>}
    <div className="assistant-actions">
      {!running&&report?.phase!=='passed'&&<button className={report?'small-action':'launch-primary'} type="button" onClick={start} disabled={disabled||!!busy||!canStart}>
        {report&&report.phase!=='ready'?'重新试验':'开始隔离试验'}</button>}
      {running&&!!error&&<button className="small-action" type="button" onClick={refresh} disabled={!!busy}>重新查询进度</button>}
      {running&&<button className="small-action" type="button" disabled={!!busy} onClick={cancel}>{busy==='start'?'正在准备试验…':busy==='stop'?'正在取消…':'取消试验'}</button>}
      {(report?.phase==='failed'||report?.phase==='inconclusive')&&<button className="small-action" type="button" disabled={disabled||!!busy} onClick={onRevise}>根据试验结果改稿</button>}
      {report?.phase==='passed'&&report.installToken&&<button className="launch-primary" type="button" disabled={disabled||!!busy}
        onClick={()=>onInstall(report.installToken!)}>确认安装已验证补丁</button>}
      {(!running||!!error)&&<button className="small-action" type="button" disabled={disabled||!!busy} onClick={onDiscard}>放弃这项改动</button>}
    </div>
  </section>;
}
