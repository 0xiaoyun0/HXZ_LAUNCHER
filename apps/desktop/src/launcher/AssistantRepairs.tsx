import {useEffect,useId,useRef,useState} from 'react';
import {invoke} from '../model';

export type LocalTarget={id:string;name?:string};
type Risk={id:string;kind?:string;title:string;detail:string;files?:string[];requirement?:string|string[]};
type Option={kind:'install'|'disable'|'manage';token?:string;title:string;detail:string;versionNumber?:string;filename?:string};
type Inspection={instance:LocalTarget;risks:Risk[];shared:boolean;running:boolean;incomplete?:boolean};
type Choices=Inspection&{status:'ready'|'manage'|'resolved';message:string;options:Option[]};
type Outcome=Inspection&{status:'applied'|'restored'|'manage'|'resolved';message:string;undoToken?:string};
type Operation='inspect'|'candidates'|'apply'|'undo';
type Undo={token:string;id:string;file:string;expires:number};
const recentDisables=new Map<string,Undo>();

function undosFor(id:string){
  for(const item of recentDisables.values())if(item.expires<=Date.now())recentDisables.delete(item.token);
  return [...recentDisables.values()].filter(item=>item.id===id).reverse();
}
const canRepair=(risk:Risk)=>['missing-dependency','dependency-version','duplicate-mod','incompatible','declared-conflict'].includes(risk.kind||'');

export function AssistantRepairs({target,manage,onChanged,onWriting,initialReview=false,riskIds}:{
  target:LocalTarget;manage:()=>void;onChanged:()=>void;onWriting:(v:boolean)=>void;initialReview?:boolean;riskIds?:readonly string[];
}){
  const {id}=target,group=useId();
  const [report,setReport]=useState<Inspection|null>(null),[index,setIndex]=useState(0);
  const [choices,setChoices]=useState<Choices|null>(null),[token,setToken]=useState('');
  const [operation,setOperation]=useState<Operation|null>(null),[cancelling,setCancelling]=useState(false);
  const [notice,setNotice]=useState(''),[error,setError]=useState(''),[undos,setUndos]=useState(()=>undosFor(id));
  const sequence=useRef(0),active=useRef<Operation|null>(null),stopRequested=useRef(false),reviewed=useRef(false);
  useEffect(()=>()=>{++sequence.current;if(active.current==='candidates'||active.current==='apply')
    void invoke('instance.mod-repair.cancel',{id}).catch(()=>{});active.current=null;onWriting(false);},[id,onWriting]);
  const visible=(risk:Risk)=>canRepair(risk)&&(!riskIds||riskIds.includes(risk.id));
  const risks=report?.risks.filter(visible)||[],risk=risks[index],name=report?.instance.name||target.name||id;
  const selected=choices?.options.find(item=>item.token&&item.token===token);
  const scope=report?.shared?'共用此游戏目录的所有实例':'仅此实例';
  function clearChoices(){setChoices(null);setToken('');}
  async function run<T>(op:Operation,args:object,done:(data:T)=>void){
    if(active.current)return;
    const current=++sequence.current;
    active.current=op;stopRequested.current=false;setCancelling(false);setOperation(op);setError('');setNotice('');
    if(op==='apply'||op==='undo')onWriting(true);
    try{
      const data=await invoke<T>('instance.mod-repair.'+op,{id,...args});
      if(sequence.current===current)done(data);
    }catch(e){
      if(sequence.current===current){
        clearChoices();
        const message=(e as Error).message;
        if(stopRequested.current&&/取消|abort/i.test(message))setNotice(op==='candidates'?'已取消查看处理选项。':'操作已取消，可重新检查实例。');
        else setError(message);
      }
    }finally{
      if(sequence.current===current){active.current=null;setOperation(null);setCancelling(false);onWriting(false);}
    }
  }
  function inspect(){
    clearChoices();setReport(null);setIndex(0);setUndos(undosFor(id));
    void run<Inspection>('inspect',{},setReport);
  }
  function updateRisks(data:Inspection,keep?:string){
    setReport(data);
    setIndex(Math.max(0,data.risks.filter(visible).findIndex(item=>item.id===keep)));
  }
  useEffect(()=>{if(initialReview)inspect();},[id,initialReview]);
  useEffect(()=>{
    if(initialReview&&report&&!reviewed.current&&!operation){
      reviewed.current=true;
      if(risks.length===1&&!report.running&&!report.shared)void candidates(true);
    }
  },[initialReview,report,operation,risks.length]);
  function candidates(preselect=false){
    if(!risk)return;
    clearChoices();
    void run<Choices>('candidates',{riskId:risk.id},data=>{
      updateRisks(data,risk.id);
      if(stopRequested.current){setNotice('已取消查看处理选项。');return;}
      setNotice(data.message);
      if(data.status!=='resolved'){
        setChoices(data);
        const writable=data.options.filter(o=>o.token&&o.kind!=='manage');
        if(preselect&&writable.length===1)setToken(writable[0].token!);
      }
    });
  }
  function apply(){
    if(!selected?.token||selected.kind==='manage')return;
    void run<Outcome>('apply',{token:selected.token},data=>{
      clearChoices();updateRisks(data);setNotice(data.message);
      if(data.status==='applied'){
        if(data.undoToken){recentDisables.set(data.undoToken,{token:data.undoToken,id,file:selected.filename||selected.title,expires:Date.now()+30*60_000});setUndos(undosFor(id));}
        onChanged();
      }
    });
  }
  function undo(item:Undo){
    void run<Outcome>('undo',{token:item.token},data=>{
      clearChoices();updateRisks(data);setNotice(data.message);
      if(data.status==='restored'){recentDisables.delete(item.token);setUndos(undosFor(id));onChanged();}
    });
  }
  async function cancel(){
    if(stopRequested.current||!['candidates','apply'].includes(active.current||''))return;
    const current=sequence.current;
    stopRequested.current=true;setCancelling(true);
    try{
      const result=await invoke<{cancelled:boolean}>('instance.mod-repair.cancel',{id});
      if(sequence.current===current&&active.current)setNotice(result.cancelled?'正在取消…':'操作正在收尾，请稍候。');
    }catch(e){if(sequence.current===current&&active.current){stopRequested.current=false;setCancelling(false);setError((e as Error).message);}}
  }
  function move(next:number){clearChoices();setNotice('');setError('');setIndex(next);}
  const writable=choices?.options.filter(item=>item.kind!=='manage'&&item.token)||[];
  const references=choices?.options.filter(item=>item.kind==='manage')||[];
  const dependency=risk?.kind==='missing-dependency'||risk?.kind==='dependency-version';
  return <section className="assistant-repair" aria-labelledby={group+'-heading'}>
    <header className="assistant-repair-head"><div><h3 id={group+'-heading'}>本机模组检查</h3><p>{name}</p></div>
      <button type="button" className="small-action" onClick={inspect} disabled={!!operation}>{report||error?'重新检查':'检查依赖与冲突'}</button></header>
    {report&&<div className="assistant-repair-result">
      {risk?<><div className="assistant-repair-head"><strong>{risk.title}</strong>{risks.length>1&&<nav className="assistant-actions" aria-label="切换待处理问题">
        <button type="button" className="small-action" disabled={!!operation||!index} onClick={()=>move(index-1)}>上一项</button>
        <span aria-live="polite">{index+1} / {risks.length}</span>
        <button type="button" className="small-action" disabled={!!operation||index===risks.length-1} onClick={()=>move(index+1)}>下一项</button></nav>}</div>
        <p>{risk.detail}</p>{!!risk.files?.length&&<ul aria-label="涉及的模组文件">{risk.files.map(file=><li key={file}><code>{file}</code></li>)}</ul>}
        {report.running&&<p className="assistant-note">游戏正在运行。退出此实例的游戏后，可在这里更改文件。</p>}
        {report.shared&&<p className="assistant-note">此目录由多个实例共用，请在模组管理中核对影响范围。</p>}
        {!choices&&(dependency||!report.running&&!report.shared)&&<button type="button" className="small-action" onClick={()=>candidates()} disabled={!!operation}>
          {dependency?'查询可用版本':'查看处理选项'}</button>}
      </>:!report.incomplete&&<p role="status">{riskIds?'重新检查时已没有发现这次建议涉及的问题。':'本次检查没有发现可在这里处理的依赖或冲突。'}</p>}
      {report.incomplete&&<p className="assistant-note">有文件未能完成检查，请在实例模组管理中核对。</p>}
      {!!references.length&&<div className="assistant-repair-references"><strong>可供手动核对的版本</strong><ul>
        {references.map((item,n)=><li key={n}>{item.title} {item.versionNumber} · <code>{item.filename}</code></li>)}</ul></div>}
      {!!writable.length&&<fieldset className="assistant-repair-options" disabled={!!operation}><legend>选择要处理的项目</legend>
        {writable.map(item=><label key={item.token}><input type="radio" name={group} value={item.token} checked={token===item.token} onChange={()=>setToken(item.token!)}/>
          <span><strong>{item.title}</strong>{item.versionNumber&&<span>版本 {item.versionNumber}</span>}{item.filename&&item.filename!==item.title&&<code>{item.filename}</code>}<span>{item.detail}</span></span></label>)}
      </fieldset>}
      {selected&&<div className="assistant-repair-confirm"><strong>{selected.kind==='disable'?'停用文件':'安装模组'} · {name}</strong>
        <code>{selected.filename||selected.title}</code><span>影响范围 · {scope}</span>
        <div className="assistant-actions"><button type="button" className="small-action" disabled={!!operation} onClick={()=>{clearChoices();setNotice('已取消选择。');}}>取消选择</button>
          <button type="button" className="launch-primary" disabled={!!operation} onClick={apply}>{selected.kind==='disable'?'确认停用':'确认安装'}</button></div></div>}
    </div>}
    {undos.map(item=><div className="assistant-repair-undo" key={item.token}><code>{item.file}</code>
      <button type="button" className="small-action" disabled={!!operation} onClick={()=>undo(item)}>撤回停用</button></div>)}
    {operation&&<div className="assistant-actions"><span role="status">{{inspect:'正在检查本机文件…',candidates:'正在查找处理选项…',apply:'正在应用更改…',undo:'正在恢复文件…'}[operation]}</span>
      {(operation==='candidates'||operation==='apply')&&<button type="button" className="small-action" disabled={cancelling} onClick={cancel}>取消操作</button>}</div>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className="inline-error">{error}</p>}
    {(report||error||undos.length>0)&&<button type="button" className="small-action" disabled={!!operation} onClick={manage}>管理此实例的模组</button>}
  </section>;
}
