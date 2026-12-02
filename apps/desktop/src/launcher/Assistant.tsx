import {useCallback,useEffect,useRef,useState} from 'react';
import {useLocation,useNavigate} from 'react-router-dom';
import {ArrowRight,MessageCircle} from 'lucide-react';
import {invoke,ui} from '../model';
import {Modal} from '../ui';
import {AssistantRepairs,type LocalTarget} from './AssistantRepairs';
import {AssistantLogBrowser,logRange,type LogContext,type LogSelection} from './AssistantLogBrowser';
import './assistant.css';

export type AssistantPolicy={permissions:{autoCrash:boolean;logs:boolean;autoCrashLogs:boolean;repairs:boolean;manageMods:boolean;clientPatches:boolean;sourceTrials:boolean;authorExtensions:boolean};limits:{dailyAuto:number;maxOutput:number}};
export type AssistantStatus={endpoint:string;model:string;hasKey:boolean}&AssistantPolicy;
export type GuideTopic='memory'|'mods'|'updates';
type Request=LogContext&{topic?:GuideTopic;question?:string};
type Preview={ticket:string;text:string;endpoint:string;model:string;localTarget?:LocalTarget;logScope?:{count:number;labels:string[]}};
type Reply={answer:string;reads?:{label:string;start:number;end:number;total:number}[];usage?:{input?:number;output?:number;calls:number}};
type Phase='preparing'|'preview'|'asking'|'answer'|'failed'|'stale';

function discard(ticket:string) {
  if(ticket)void invoke('assistant.cancel',{ticket}).catch(()=>{});
}

function Analysis({mode,id,created,taskId,topic,question,onClose,onRepair}:Request & {onClose:()=>void;onRepair:()=>void}){
  const {pathname}=useLocation(),navigate=useNavigate();
  const [preview,setPreview]=useState<Preview|null>(null),[phase,setPhase]=useState<Phase>('preparing');
  const [status,setStatus]=useState<AssistantStatus|null>(null),[reply,setReply]=useState<Reply|null>(null),[error,setError]=useState('');
  const [stale,setStale]=useState(''),selection=useRef<LogSelection>({pages:[],logAccess:[]});
  const [localTarget,setLocalTarget]=useState<LocalTarget|null>(null),[writing,setWriting]=useState(false);
  const [closeHint,setCloseHint]=useState('');
  const serial=useRef(0),active=useRef(''),sending=useRef(false),localWrite=useRef(false);
  const markWriting=useCallback((value:boolean)=>{localWrite.current=value;setWriting(value);setCloseHint('');},[]);
  const invalidate=useCallback(()=>{
    serial.current++;
    discard(active.current);active.current='';sending.current=false;
  },[]);
  const prepare=useCallback(async()=>{
    invalidate();
    const token=serial.current;
    setReply(null);setPreview(null);setError('');setPhase('preparing');
    try{
      const status=await invoke<AssistantStatus>('assistant.status');
      if(serial.current!==token)return;
      setStatus(status);
      const {pages,logAccess}=selection.current;
      const data=await invoke<Preview>('assistant.preview',{mode,id,created,taskId,topic,question,...(pages.length&&{pages}),...(logAccess.length&&{logAccess})});
      if(serial.current!==token){discard(data.ticket);return;}
      active.current=data.ticket;
      setPreview(data);setLocalTarget(mode==='guide'?null:data.localTarget||null);
      setPhase('preview');
    }catch(e){
      if(serial.current!==token)return;
      invalidate();setError((e as Error).message);setPhase('failed');
    }
  },[mode,id,created,taskId,topic,question,invalidate]);
  useEffect(()=>{void prepare();return invalidate;},[prepare,invalidate]);
  async function ask(){
    if(phase!=='preview'||!status?.hasKey||!active.current||sending.current)return;
    const token=serial.current;
    sending.current=true;setError('');setPhase('asking');
    try{
      const response=await invoke<Reply>('assistant.ask',{ticket:active.current});
      if(serial.current!==token)return;
      setReply(response);setPhase('answer');
    }catch(e){
      if(serial.current!==token)return;
      setError((e as Error).message);setPhase('failed');
    }finally{if(serial.current===token)sending.current=false;}
  }
  function close(){
    if(localWrite.current){setCloseHint('正在更改实例文件，操作结束后可关闭。');return;}
    invalidate();onClose();
  }
  function changed(){
    invalidate();setReply(null);setPreview(null);setPhase('stale');setStale('实例文件已更改，请重新预览最新的检查结果。');setError('');onRepair();
  }
  function chooseLogs(value:LogSelection){
    selection.current=value;invalidate();setPreview(null);setPhase('stale');setStale('日志页或授权范围已更改，请重新预览后发送。');setError('');
  }
  function manage(){
    if(!localTarget||localWrite.current)return;
    close();ui.instance=localTarget.id;ui.dialog='mods';
  }
  function configure(focusKey=true){
    if(localWrite.current)return;
    close();
    if(ui.dialog==='crash')ui.dialog='';ui.tasks=false;
    navigate(pathname.startsWith('/lite/')||pathname==='/lite'?'/lite/settings/assistant':'/settings?section=assistant',
      {state:{focusAssistantKey:focusKey,focusAssistantPolicy:!focusKey}});
  }
  return <Modal open onClose={close} title={mode==='guide'?'启动器资料助手':mode==='crash'?'AI 异常分析':mode==='task'?'任务失败排查':'AI 实例分析'} wide>
    <div className="assistant-flow">
      {phase==='preparing'&&<p role="status">正在生成本地预览…</p>}
      {localTarget&&status?.permissions?.repairs&&<AssistantRepairs key={localTarget.id} target={localTarget} onChanged={changed} onWriting={markWriting} manage={manage}/>}
      {status&&(status.permissions?.logs?<AssistantLogBrowser context={{mode,id,created,taskId}} locked={writing||phase==='asking'} onChange={chooseLogs}/>:
        <p className="assistant-actions assistant-note">诊断日志访问已关闭。<button type="button" className="small-action" disabled={writing} onClick={()=>configure(false)}>设置日志访问</button></p>)}
      {preview&&<div className="assistant-destination"><span>接收服务</span><strong>{preview.endpoint}</strong><span>模型</span><strong>{preview.model}</strong></div>}
      {preview&&(phase==='preview'||phase==='asking')&&<><h3>将发送的内容</h3><pre className="assistant-document" tabIndex={0} aria-label="将发送的内容">{preview.text}</pre></>}
      {!!preview?.logScope?.count&&<div className="assistant-log-consent"><strong>本次允许模型查阅 {preview.logScope.count} 个来源</strong><p>{preview.logScope.labels.join('、')}</p><p>确认后，模型可按需读取这些来源的更多脱敏片段，最多追加两次模型请求。</p></div>}
      {phase==='preview'&&!status?.hasKey&&<p role="status">预览已就绪。请先配置服务密钥，再重新预览并发送。</p>}
      {phase==='preview'&&status?.hasKey&&<p className="assistant-note">确认后将发送给所选模型服务，服务商可能按用量收费。</p>}
      {phase==='asking'&&<p role="status">正在等待模型回复…</p>}
      {phase==='stale'&&<p role="status">{stale}</p>}
      {closeHint&&<p role="status">{closeHint}</p>}
      {phase==='failed'&&<p role="alert" className="inline-error">{error}</p>}
      {reply&&<><h3>模型回复</h3><div className="assistant-document" tabIndex={0} aria-label="模型回复">{reply.answer}</div>
        {!!reply.reads?.length&&<div className="assistant-log-view"><strong>模型实际查阅的片段</strong><p className="assistant-note">下列字节范围对应片段所在的日志页。</p><ul>{reply.reads.map((read,i)=><li key={i}>{read.label} · {logRange(read)}</li>)}</ul></div>}
        {reply.usage&&<p className="assistant-note">模型请求 {reply.usage.calls} 次{typeof reply.usage.input==='number'&&' · 输入 '+reply.usage.input+' token'}{typeof reply.usage.output==='number'&&' · 输出 '+reply.usage.output+' token'}</p>}</>}
      <footer className="modal-actions">
        <button type="button" className="small-action" disabled={writing} onClick={close}>{phase==='asking'?'取消请求':'关闭'}</button>
        {(phase==='failed'||phase==='stale')&&<button type="button" className="small-action" disabled={writing} onClick={prepare}>重新预览</button>}
        {phase==='preview'&&(status?.hasKey?<button type="button" className="launch-primary" disabled={writing} onClick={ask}>确认发送<ArrowRight size={16}/></button>:
          <button type="button" className="launch-primary" disabled={writing} onClick={()=>configure()}>配置 AI 服务</button>)}
      </footer>
    </div>
  </Modal>;
}

export function AssistantEntry({mode,id,created,taskId,topic,question,label,disabled=false,onRepair}:Request & {label?:string;disabled?:boolean;onRepair?:()=>void}){
  const [open,setOpen]=useState(false),dirty=useRef(false);
  return <><button type="button" className="small-action" disabled={disabled} onClick={()=>setOpen(true)}>
    <MessageCircle size={16}/>{label||'AI 辅助分析'}
  </button>{open&&<Analysis key={JSON.stringify([mode,id,created,taskId,topic,question])} mode={mode} id={id} created={created} taskId={taskId} topic={topic} question={question} onRepair={()=>{dirty.current=true;}} onClose={()=>{
    setOpen(false);if(dirty.current){dirty.current=false;onRepair?.();}
  }}/>}</>;
}
