import {useEffect,useRef,useState} from 'react';
import {invoke,state,ui} from '../model';
import {AssistantEntry} from './Assistant';
import {AssistantRepairs} from './AssistantRepairs';
import {ModWorkbenchEntry,type ModAssistantPlan} from './ModWorkbench';

type Crash={id:string;created:number};
type Permissions={hasKey:boolean;permissions?:{autoCrash?:boolean;repairs?:boolean;manageMods?:boolean;clientPatches?:boolean;sourceTrials?:boolean}};
type Usage={input?:number;output?:number;calls:number};
type Result={status:'done';answer:string;actions?:ModAssistantPlan['actions'];usage?:Usage;reads?:{label:string}[]}|{status:'skipped';reason:string};
type Failure={reason:string};
type Dependency={modId:string;dependencyId:string;relation:string;installedVersion?:string|null};
type Risk={id:string;kind:string;dependencyId?:string;matched?:{id:string}[]};
type Suggestion={answer:string;actions?:ModAssistantPlan['actions'];usage?:Usage;sources:string[];related:string[];other:boolean};
type Attempt={result:Promise<Suggestion|Failure>;pending:boolean;cancelled:boolean;deferred:boolean;readers:number};
type Phase='checking'|'manual'|'asking'|'ready'|'deferred'|'review'|'adopted';

// A dialog can close and reopen for the same crash. Reuse its existing request and result.
const attempts=new Map<string,Attempt>();
function requestOnce(key:string,crash:Crash,mayRepair:boolean,dependencies:readonly Dependency[]){
  const previous=attempts.get(key);
  if(previous)return previous;
  const attempt:Attempt={result:Promise.resolve({reason:''}),pending:true,cancelled:false,deferred:false,readers:0};
  attempts.set(key,attempt);
  for(const [old,entry] of attempts){
    if(attempts.size<=12)break;
    if(!entry.pending&&!entry.readers)attempts.delete(old);
  }
  attempt.result=(async()=>{
    const result=await invoke<Result>('assistant.autoCrash',crash);
    if(attempt.cancelled)return {reason:'已取消本次自动分析。'};
    if(result.status==='skipped')return {reason:result.reason};
    if(!result.answer?.trim())return {reason:'模型没有返回建议，可手动重试。'};
    let related:string[]=[],other=false;
    if(mayRepair){
      const inspection=await invoke<{running:boolean;shared:boolean;risks:Risk[]}>('instance.mod-repair.inspect',{id:crash.id}).catch(()=>null);
      if(inspection&&!inspection.running&&!inspection.shared){
        related=inspection.risks.filter(r=>dependencies.some(d=>d.relation==='requires'&&r.dependencyId===d.dependencyId&&
          r.matched?.some(m=>m.id===d.modId)&&(d.installedVersion===null?r.kind==='missing-dependency':r.kind==='dependency-version'))).map(r=>r.id);
        other=inspection.risks.length>related.length;
      }
    }
    return {answer:result.answer,actions:result.actions?.filter(action=>action.kind==='sourcePatch'),usage:result.usage,sources:[...new Set(result.reads?.map(row=>row.label))],related,other};
  })().catch((error:Error)=>({reason:error.message||'自动分析未能完成，可手动重试。'})).finally(()=>{attempt.pending=false;});
  return attempt;
}
function cancel(attempt:Attempt,crash:Crash){
  if(!attempt.pending||attempt.cancelled)return;
  attempt.cancelled=true;
  void invoke('assistant.cancelAuto',crash).catch(()=>{});
}

export function CrashAssistant({id,created,dependencies=[],onWriting}:{id:string;created:number;dependencies?:readonly Dependency[];onWriting:(value:boolean)=>void}){
  const [phase,setPhase]=useState<Phase>('checking'),[suggestion,setSuggestion]=useState<Suggestion|null>(null);
  const [changed,setChanged]=useState(false),[reason,setReason]=useState('');
  const [canPlan,setCanPlan]=useState(false);
  const crashEvidence=useRef(dependencies);
  const handle=useRef<Attempt|null>(null);
  useEffect(()=>{
    let alive=true,permission:Permissions|undefined;
    const crash={id,created},key=JSON.stringify([id,created]);
    function start(){
      if(!alive||handle.current||!permission?.hasKey||!permission.permissions?.autoCrash||
        document.visibilityState!=='visible'||!document.hasFocus())return;
      const attempt=requestOnce(key,crash,!!permission.permissions.repairs,crashEvidence.current);
      handle.current=attempt;attempt.readers++;
      if(attempt.cancelled){setReason('已取消本次自动分析。');setPhase('manual');return;}
      if(attempt.pending)setPhase('asking');
      void attempt.result.then(value=>{
        if(!alive)return;
        if(attempt.cancelled||'reason' in value){setReason('reason' in value&&!attempt.cancelled?value.reason:'已取消本次自动分析。');setPhase('manual');return;}
        setSuggestion({...value,related:permission?.permissions?.repairs?value.related:[]});
        setPhase(attempt.deferred?'deferred':'ready');
      });
    }
    async function read(){
      if(id&&Number.isFinite(created)){
        try{permission=await invoke<Permissions>('assistant.status');}catch(e){if(alive)setReason((e as Error).message);}
      }
      if(!alive)return;
      setCanPlan(!!(permission?.hasKey&&(permission.permissions?.manageMods||permission.permissions?.clientPatches||permission.permissions?.sourceTrials)));
      if(!permission?.hasKey||!permission.permissions?.autoCrash)setPhase('manual');
      else start();
    }
    window.addEventListener('focus',start);document.addEventListener('visibilitychange',start);
    void read();
    return()=>{
      alive=false;window.removeEventListener('focus',start);document.removeEventListener('visibilitychange',start);
      const attempt=handle.current;
      handle.current=null;
      if(attempt){attempt.readers--;queueMicrotask(()=>{if(!attempt.readers)cancel(attempt,crash);});}
    };
  },[id,created]);
  const planEntry=canPlan&&<ModWorkbenchEntry id={id} name={state.instances.find((game:any)=>game.id===id)?.name||id}
    root={state.settings.gameRoot} fromCrash label={suggestion?.actions?.length?'查看修复源码':'为这次崩溃拟定修复'}
    initialPlan={suggestion?.actions?.length?{answer:suggestion.answer,actions:suggestion.actions,usage:suggestion.usage}:undefined} onChanged={()=>setChanged(true)}/>;
  if(phase==='checking')return null;
  if(phase==='manual')return <div className="assistant-actions">{reason&&<p role="status" className="assistant-note">{reason}</p>}
    <AssistantEntry mode="crash" id={id} created={created}/>{planEntry}</div>;
  if(phase==='deferred')return <button type="button" className="small-action" onClick={()=>{
    if(handle.current)handle.current.deferred=false;setPhase('ready');
  }}>再看 AI 建议</button>;
  function defer(){if(handle.current)handle.current.deferred=true;setPhase('deferred');}
  return <section className="assistant-repair" aria-label="AI 崩溃建议">
    <h3>AI 崩溃建议</h3>
    {phase==='asking'?<><p role="status">正在分析这次游戏异常…</p><button type="button" className="small-action" onClick={()=>{
      if(handle.current)cancel(handle.current,{id,created});setReason('已取消本次自动分析。');setPhase('manual');
    }}>取消自动分析</button></>:suggestion&&<>
      <div className="assistant-document" tabIndex={0} aria-label="这次崩溃的建议">{suggestion.answer}</div>
      {suggestion.sources.length>0&&<p className="assistant-note">本次附上的日志节选 · {suggestion.sources.join('、')}</p>}
      {suggestion.usage&&<p className="assistant-note">模型请求 {suggestion.usage.calls} 次{typeof suggestion.usage.input==='number'&&' · 输入 '+suggestion.usage.input+' token'}{typeof suggestion.usage.output==='number'&&' · 输出 '+suggestion.usage.output+' token'}</p>}
      {suggestion.other&&<p className="assistant-note">实例复检另有模组问题，与这次崩溃的关联尚未确认。可在启动前检查中单独查看。</p>}
      {phase==='ready'&&<div className="assistant-actions"><button type="button" className="launch-primary" onClick={()=>setPhase(suggestion.related.length?'review':'adopted')}>
        {suggestion.related.length?'同意并查看修复选项':'采纳建议'}</button>{planEntry}<button type="button" className="small-action" onClick={defer}>暂不处理</button></div>}
      {phase==='adopted'&&<div className="assistant-actions"><p role="status">已采纳。可按上面的步骤手动排查。</p>{planEntry}</div>}
      {phase==='review'&&<div className="assistant-flow" style={{justifySelf:'stretch'}}><AssistantRepairs target={{id}} riskIds={suggestion.related} initialReview onWriting={onWriting} onChanged={()=>setChanged(true)}
        manage={()=>{ui.instance=id;ui.dialog='mods';}}/>{changed&&<p role="status">实例文件已有更改。再次启动可验证修复结果。</p>}</div>}
    </>}
  </section>;
}
