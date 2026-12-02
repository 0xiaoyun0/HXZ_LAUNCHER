import {useCallback,useEffect,useRef,useState} from 'react';
import {useLocation,useNavigate} from 'react-router-dom';
import {ArrowRight,MessageCircle} from 'lucide-react';
import {invoke,ui} from '../model';
import {Modal} from '../ui';
import './assistant.css';

export type AssistantStatus={endpoint:string;model:string;hasKey:boolean};
export type GuideTopic='memory'|'mods'|'updates';
type Request={mode:'crash'|'instance'|'guide';id?:string;created?:number;topic?:GuideTopic;question?:string};
type Preview={ticket:string;text:string;endpoint:string;model:string};
type Phase='preparing'|'preview'|'asking'|'answer'|'failed';

function discard(ticket:string) {
  if(ticket)void invoke('assistant.cancel',{ticket}).catch(()=>{});
}

function Analysis({mode,id,created,topic,question,onClose}:Request & {onClose:()=>void}){
  const {pathname}=useLocation(),navigate=useNavigate();
  const [preview,setPreview]=useState<Preview|null>(null),[phase,setPhase]=useState<Phase>('preparing');
  const [hasKey,setHasKey]=useState(false),[answer,setAnswer]=useState(''),[error,setError]=useState('');
  const serial=useRef(0),active=useRef(''),sending=useRef(false);
  const invalidate=useCallback(()=>{
    serial.current++;
    discard(active.current);active.current='';sending.current=false;
  },[]);
  const prepare=useCallback(async()=>{
    invalidate();
    const token=serial.current;
    setAnswer('');setPreview(null);setHasKey(false);setError('');setPhase('preparing');
    try{
      const data=await invoke<Preview>('assistant.preview',{mode,id,created,topic,question});
      if(serial.current!==token){discard(data.ticket);return;}
      active.current=data.ticket;
      const status=await invoke<AssistantStatus>('assistant.status');
      if(serial.current!==token)return;
      setPreview(data);setHasKey(status.hasKey);setPhase('preview');
    }catch(e){
      if(serial.current!==token)return;
      invalidate();setError((e as Error).message);setPhase('failed');
    }
  },[mode,id,created,topic,question,invalidate]);
  useEffect(()=>{void prepare();return invalidate;},[prepare,invalidate]);
  async function ask(){
    if(phase!=='preview'||!hasKey||!active.current||sending.current)return;
    const token=serial.current;
    sending.current=true;setError('');setPhase('asking');
    try{
      const response=await invoke<{answer:string}>('assistant.ask',{ticket:active.current});
      if(serial.current!==token)return;
      setAnswer(response.answer);setPhase('answer');
    }catch(e){
      if(serial.current!==token)return;
      setError((e as Error).message);setPhase('failed');
    }finally{if(serial.current===token)sending.current=false;}
  }
  function close(){invalidate();onClose();}
  function configure(){
    close();
    if(ui.dialog==='crash')ui.dialog='';
    navigate(pathname.startsWith('/lite/')||pathname==='/lite'?'/lite/settings/assistant':'/settings?section=assistant',
      {state:{focusAssistantKey:true}});
  }
  return <Modal open onClose={close} title={mode==='guide'?'启动器资料助手':mode==='crash'?'AI 异常分析':'AI 实例分析'} wide>
    <div className="assistant-flow">
      {phase==='preparing'&&<p role="status">正在生成本地预览…</p>}
      {preview&&<div className="assistant-destination"><span>接收服务</span><strong>{preview.endpoint}</strong><span>模型</span><strong>{preview.model}</strong></div>}
      {preview&&(phase==='preview'||phase==='asking')&&<><h3>将发送的内容</h3><pre className="assistant-document" tabIndex={0} aria-label="将发送的内容">{preview.text}</pre></>}
      {phase==='preview'&&!hasKey&&<p role="status">预览已就绪。请先配置服务密钥，再重新预览并发送。</p>}
      {phase==='asking'&&<p role="status">正在等待模型回复…</p>}
      {phase==='failed'&&<p role="alert" className="inline-error">{error}</p>}
      {phase==='answer'&&<><h3>模型回复</h3><div className="assistant-document" tabIndex={0} aria-label="模型回复">{answer}</div></>}
      <footer className="modal-actions">
        <button type="button" className="small-action" onClick={close}>{phase==='asking'?'取消请求':'关闭'}</button>
        {phase==='failed'&&<button type="button" className="small-action" onClick={prepare}>重新预览</button>}
        {phase==='preview'&&(hasKey?<button type="button" className="launch-primary" onClick={ask}>确认发送<ArrowRight size={16}/></button>:
          <button type="button" className="launch-primary" onClick={configure}>配置 AI 服务</button>)}
      </footer>
    </div>
  </Modal>;
}

export function AssistantEntry({mode,id,created,topic,question,label,disabled=false}:Request & {label?:string;disabled?:boolean}){
  const [open,setOpen]=useState(false);
  return <><button type="button" className="small-action" disabled={disabled} onClick={()=>setOpen(true)}>
    <MessageCircle size={16}/>{label||'AI 辅助分析'}
  </button>{open&&<Analysis mode={mode} id={id} created={created} topic={topic} question={question} onClose={()=>setOpen(false)}/>}</>;
}
