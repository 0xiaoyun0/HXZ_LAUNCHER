import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {useLocation} from 'react-router-dom';
import {invoke} from '../model';
import {AssistantEntry,type AssistantStatus,type GuideTopic} from './Assistant';
import {ChoiceGroup} from './ChoiceControls';
import {SettingsSection} from './SettingsSection';

export function AssistantSettings(){
  const location=useLocation();
  const [status,setStatus]=useState<AssistantStatus|null>(null);
  const [endpoint,setEndpoint]=useState(''),[model,setModel]=useState('');
  const [pending,setPending]=useState(true),[feedback,setFeedback]=useState(''),[error,setError]=useState('');
  const [confirmClear,setConfirmClear]=useState(false);
  const [topic,setTopic]=useState<GuideTopic>('memory'),[question,setQuestion]=useState('');
  const input=useRef<HTMLInputElement>(null),generation=useRef(0),saving=useRef(false);
  const adopt=useCallback((data:AssistantStatus)=>{
    setStatus(data);setEndpoint(data.endpoint);setModel(data.model);
  },[]);
  const read=useCallback(async()=>{
    const token=++generation.current;
    setPending(true);setError('');
    try{const data=await invoke<AssistantStatus>('assistant.status');if(token===generation.current)adopt(data);}
    catch(e){if(token===generation.current)setError((e as Error).message);}
    finally{if(token===generation.current)setPending(false);}
  },[adopt]);
  useEffect(()=>{void read();return()=>{generation.current++;};},[read]);
  useEffect(()=>{const field=input.current;return()=>{if(field)field.value='';};},[!!status]);
  useEffect(()=>{
    if(status&&location.state?.focusAssistantKey)input.current?.focus();
  },[!!status,location.key,location.state?.focusAssistantKey]);
  const newService=!!status&&endpoint.trim()!==status.endpoint;
  async function persist(forget=false){
    if((!status&&!forget)||saving.current)return;
    const field=input.current;
    const key=forget?undefined:field?.value.trim();
    if(!forget&&(!status.hasKey||newService)&&!key){
      field?.focus();setError('请输入此服务的 API 密钥。');return;
    }
    saving.current=true;const token=++generation.current;
    setPending(true);setError('');setFeedback('');setConfirmClear(false);
    if(field)field.value='';
    try{
      const data=forget?await invoke<AssistantStatus>('assistant.forget'):
        await invoke<AssistantStatus>('assistant.save',{endpoint:endpoint.trim(),model:model.trim(),...(key?{key}:{})});
      if(token!==generation.current)return;
      adopt(data);setFeedback(forget?'密钥已移除，服务地址和模型已恢复默认。':'AI 服务设置已保存。');
    }catch(e){
      if(token===generation.current){
        const message=(e as Error).message;
        setError(key?message.split(key).join('［密钥已隐藏］'):message);
      }
    }finally{if(token===generation.current){saving.current=false;setPending(false);}}
  }
  function submit(event:FormEvent){event.preventDefault();void persist();}
  return <>
    <SettingsSection title="AI 服务">
      <form className="assistant-form" onSubmit={submit} autoComplete="off">
        {status&&<>
          <div className="assistant-fields">
            <label className="assistant-field"><span>服务地址</span><input type="url" value={endpoint} required maxLength={512} spellCheck={false}
              disabled={pending} onChange={e=>{setEndpoint(e.target.value);setFeedback('');}}/></label>
            <label className="assistant-field"><span>模型名称</span><input value={model} required maxLength={149} spellCheck={false}
              disabled={pending} onChange={e=>{setModel(e.target.value);setFeedback('');}}/></label>
          </div>
          <label className="assistant-field"><span>API 密钥</span><input type="password" ref={input} autoComplete="new-password" spellCheck={false}
            disabled={pending} required={!status.hasKey||newService} placeholder={newService?'请输入新服务的密钥':status.hasKey?'已保存，留空以继续使用':'输入服务商提供的密钥'}/></label>
          <p className="assistant-note">支持兼容 Chat Completions 的服务。每次发送前都可以查看资料和接收地址。</p>
          <div className="assistant-actions"><button className="launch-primary" type="submit" disabled={pending}>保存配置</button>
            {status.hasKey&&!confirmClear&&<button className="small-action" type="button" disabled={pending} onClick={()=>setConfirmClear(true)}>清除服务配置</button>}</div>
        </>}
        {!status&&pending&&<p className="assistant-note" role="status">正在读取服务设置…</p>}
        {error&&<p className="inline-error" role="alert">{error}</p>}
        {feedback&&<p className="assistant-note" role="status">{feedback}</p>}
        {!status&&!pending&&<div className="assistant-actions"><button className="small-action" type="button" onClick={read}>重新读取设置</button>
          {!confirmClear&&<button className="small-action" type="button" onClick={()=>setConfirmClear(true)}>清除无法读取的配置</button>}</div>}
        {confirmClear&&<div className="assistant-actions"><p className="assistant-note">移除此设备上的密钥，并恢复默认服务地址和模型？</p>
          <button className="small-action" type="button" onClick={()=>setConfirmClear(false)}>保留配置</button>
          <button className="small-action" type="button" onClick={()=>persist(true)}>确认清除</button></div>}
      </form>
    </SettingsSection>
    <SettingsSection title="查询启动器资料">
      <div className="assistant-guide">
        <ChoiceGroup label="资料主题" value={topic} options={[[ 'memory','内存与 Java'],['mods','模组兼容'],['updates','下载与更新']]}
          onChange={value=>setTopic(value as GuideTopic)}/>
        <label className="assistant-field"><span>想了解什么（选填）</span><textarea rows={2} maxLength={320} value={question}
          placeholder="例如，怎样给当前实例单独设置内存？" onChange={event=>setQuestion(event.target.value)}/></label>
        <div className="assistant-actions"><AssistantEntry mode="guide" topic={topic} question={question.trim()||undefined} label="预览查询内容"/></div>
      </div>
    </SettingsSection>
  </>;
}
