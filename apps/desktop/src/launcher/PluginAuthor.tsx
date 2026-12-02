import {useEffect,useRef,useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {invoke} from '../model';
import {Modal} from '../ui';
import type {AssistantStatus} from './Assistant';
import {AssistantFilePreview,type FileView} from './AssistantFilePreview';
import './assistant.css';

type Preview={ticket:string;endpoint:string;model:string;text:string};
type Reply={answer:string;actions?:{kind:string;title:string;planToken:string}[];usage?:{calls:number;output?:number}};
type Plugin={title:string;author:string;description:string;permissions:string[];files:FileView[];token:string};
type Work='status'|'preview'|'ask'|'files'|'install';
const cancel=(ticket:string)=>{if(ticket)void invoke('assistant.cancel',{ticket}).catch(()=>{});};

export function PluginAuthor({close,onInstalled}:{close:()=>void;onInstalled:()=>void}){
  const [status,setStatus]=useState<AssistantStatus|null>(null),[question,setQuestion]=useState('');
  const [preview,setPreview]=useState<Preview|null>(null),[reply,setReply]=useState<Reply|null>(null),[plugin,setPlugin]=useState<Plugin|null>(null);
  const [busy,setBusy]=useState<Work|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('');
  const serial=useRef(0),active=useRef(''),operation=useRef<Work|null>(null);
  const heading=useRef<HTMLHeadingElement>(null),navigate=useNavigate();
  async function run<T>(op:Work,action:()=>Promise<T>,accept:(result:T)=>void,stale?:(result:T)=>void){
    if(operation.current)return;
    operation.current=op;const n=++serial.current;setBusy(op);setError('');
    try{const result=await action();if(serial.current===n)accept(result);else stale?.(result);}
    catch(e){if(serial.current===n)setError((e as Error).message);}
    finally{if(serial.current===n){operation.current=null;setBusy(null);}}
  }
  function invalidate(){
    serial.current++;operation.current=null;cancel(active.current);active.current='';
  }
  function reset(){
    invalidate();setBusy(null);setError('');setMessage('');setPreview(null);setReply(null);setPlugin(null);
  }
  const read=()=>run('status',()=>invoke<AssistantStatus>('assistant.status'),setStatus);
  useEffect(()=>{void read();return invalidate;},[]);
  useEffect(()=>{if(preview||reply||plugin)heading.current?.focus();},[preview,reply,plugin]);
  function leave(){if(operation.current==='install')return;invalidate();close();}
  function prepare(){
    reset();
    void run('preview',()=>invoke<Preview>('assistant.preview',{mode:'pluginwork',question:question.trim()}),
      p=>{active.current=p.ticket;setPreview(p);},p=>cancel(p.ticket));
  }
  function send(){
    if(!preview||!active.current)return;
    void run('ask',()=>invoke<Reply>('assistant.ask',{ticket:active.current}),r=>{active.current='';setPreview(null);setReply(r);});
  }
  function files(planToken:string){
    setPlugin(null);
    void run('files',()=>invoke<Plugin>('assistant.plugin.preview',{planToken}),setPlugin);
  }
  function install(){
    if(!plugin)return;
    void run('install',()=>invoke<{message:string}>('assistant.plugin.install',{token:plugin.token}),result=>{
      setPlugin(null);setReply(null);setMessage(result.message);onInstalled();
    });
  }
  const allowed=status?.permissions.authorExtensions&&status.hasKey;
  return <Modal title="编写卡片插件" open wide onClose={leave}>
    <div className="assistant-flow mod-workbench">
      {status&&allowed&&!message&&<>
        <label className="assistant-field"><span>希望首页卡片做什么？</span><textarea rows={3} maxLength={320} value={question} disabled={!!busy}
          placeholder="例如，显示当前实例和本地时间，附上打开游戏库的按钮。" onChange={e=>{reset();setQuestion(e.target.value);}}/></label>
        {!preview&&!reply&&<div className="assistant-actions"><button type="button" className="small-action" disabled={!!busy||!question.trim()} onClick={prepare}>预览发送内容</button></div>}
        {preview&&<section className="assistant-flow" aria-label="发送预览"><h3 tabIndex={-1} ref={heading}>发送预览</h3>
          <div className="assistant-destination"><span>接收服务</span><strong>{preview.endpoint}</strong><span>模型</span><strong>{preview.model}</strong></div>
          <pre className="assistant-document" tabIndex={0} aria-label="将发送的内容">{preview.text}</pre>
          <div className="assistant-actions"><button className="launch-primary" type="button" disabled={!!busy} onClick={send}>确认发送</button>
            <small>由所选模型服务商计费。</small>{error&&<button type="button" className="small-action" disabled={!!busy} onClick={prepare}>重新预览</button>}</div></section>}
        {reply&&<section className="assistant-flow"><h3 tabIndex={-1} ref={plugin?undefined:heading}>插件方案</h3>
          <div className="assistant-document" tabIndex={0}>{reply.answer}</div>
          {reply.usage&&<small className="assistant-note">模型请求 {reply.usage.calls} 次{typeof reply.usage.output==='number'?' · 输出 '+reply.usage.output+' token':''}</small>}
          <div className="mod-work-actions">{reply.actions?.filter(a=>a.kind==='plugin').map(a=><button key={a.planToken} type="button" className="small-action"
            disabled={!!busy} onClick={()=>files(a.planToken)}>{a.title}</button>)}</div></section>}
        {plugin&&<section className="assistant-flow" aria-label="插件安装预览"><h3 tabIndex={-1} ref={heading}>{plugin.title}</h3>
          <div className="assistant-destination"><span>作者</span><strong>{plugin.author}</strong><span>用途</span><strong>{plugin.description}</strong>
            <span>申请权限</span><strong>{plugin.permissions.map(p=>p==='home.card'?'在首页显示卡片':p).join('、')}</strong></div>
          <AssistantFilePreview key={plugin.token} files={plugin.files}/>
          <div className="assistant-actions"><button type="button" className="launch-primary" disabled={!!busy} onClick={install}>安装并保持停用</button>
            <button type="button" className="small-action" disabled={!!busy} onClick={()=>setPlugin(null)}>放弃安装</button></div></section>}
      </>}
      {status&&!allowed&&<div className="assistant-actions"><p>{!status.hasKey?'请先配置模型服务。':'请先允许助手编写启动器卡片插件。'}</p>
        <button type="button" className="small-action" onClick={()=>{leave();navigate('/settings?section=assistant',{state:!status.hasKey?{focusAssistantKey:true}:{focusAssistantExtensions:true}});}}>打开 AI 设置</button></div>}
      {busy&&<div role="status" className="assistant-actions">{{status:'正在读取助手设置…',preview:'正在准备发送预览…',ask:'正在编写插件…',files:'正在核对插件…',install:'正在安装插件…'}[busy]}
        {busy==='ask'&&<button className="small-action" type="button" onClick={reset}>取消请求</button>}</div>}
      {error&&<p className="inline-error" role="alert">{error}</p>}
      {!status&&!busy&&<button type="button" className="small-action" onClick={read}>重新读取设置</button>}
      {message&&<><p role="status">{message}</p><div className="assistant-actions"><button type="button" className="small-action" onClick={leave}>返回扩展设置</button></div></>}
    </div>
  </Modal>;
}
