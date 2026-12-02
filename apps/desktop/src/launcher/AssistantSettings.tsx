import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {useLocation} from 'react-router-dom';
import {invoke} from '../model';
import {AssistantEntry,type AssistantStatus,type AssistantPolicy,type GuideTopic} from './Assistant';
import {ChoiceGroup} from './ChoiceControls';
import {SettingsSection} from './SettingsSection';

export function AssistantSettings(){
  const location=useLocation();
  const [status,setStatus]=useState<AssistantStatus|null>(null);
  const [endpoint,setEndpoint]=useState(''),[model,setModel]=useState('');
  const [pending,setPending]=useState(true),[feedback,setFeedback]=useState(''),[error,setError]=useState('');
  const [confirmClear,setConfirmClear]=useState(false);
  const [topic,setTopic]=useState<GuideTopic>('memory'),[question,setQuestion]=useState('');
  const input=useRef<HTMLInputElement>(null),logsInput=useRef<HTMLInputElement>(null),modsInput=useRef<HTMLInputElement>(null),extensionsInput=useRef<HTMLInputElement>(null),generation=useRef(0),saving=useRef(false);
  const [policyFeedback,setPolicyFeedback]=useState(''),[policyFailure,setPolicyFailure]=useState('');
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
    if(status&&location.state?.focusAssistantPolicy)logsInput.current?.focus();
    if(status&&location.state?.focusAssistantMods)modsInput.current?.focus();
    if(status&&location.state?.focusAssistantExtensions)extensionsInput.current?.focus();
  },[!!status,location.key,location.state?.focusAssistantKey,location.state?.focusAssistantPolicy,location.state?.focusAssistantMods,location.state?.focusAssistantExtensions]);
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
      adopt(data);setFeedback(forget?'密钥已移除，服务地址和模型已恢复默认，自动崩溃分析已关闭。':'AI 服务设置已保存。');
    }catch(e){
      if(token===generation.current){
        const message=(e as Error).message;
        setError(key?message.split(key).join('［密钥已隐藏］'):message);
      }
    }finally{if(token===generation.current){saving.current=false;setPending(false);}}
  }
  function submit(event:FormEvent){event.preventDefault();void persist();}
  async function policy(patch:{permissions?:Partial<AssistantPolicy['permissions']>;limits?:Partial<AssistantPolicy['limits']>}){
    if(!status||saving.current)return;
    const token=++generation.current;saving.current=true;setPending(true);setPolicyFailure('');setPolicyFeedback('');
    const permissions={...status.permissions,...patch.permissions};
    if(!permissions.logs||!permissions.autoCrash)permissions.autoCrashLogs=false;
    setStatus({...status,permissions,limits:{...status.limits,...patch.limits}});
    try{
      const updated=await invoke<AssistantStatus>('assistant.policy',patch);
      if(token===generation.current){setStatus(updated);setPolicyFeedback('权限与用量设置已保存。');}
    }catch(e){if(token===generation.current){setStatus(status);setPolicyFailure((e as Error).message);}}
    finally{if(token===generation.current){saving.current=false;setPending(false);}}
  }
  const permissions=status?.permissions,limits=status?.limits;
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
          <p className="assistant-note">支持兼容 Chat Completions 的服务。手动咨询时可以先预览资料和接收地址。</p>
          <div className="assistant-actions"><button className="launch-primary" type="submit" disabled={pending}>保存配置</button>
            {status.hasKey&&!confirmClear&&<button className="small-action" type="button" disabled={pending} onClick={()=>setConfirmClear(true)}>清除服务配置</button>}</div>
        </>}
        {!status&&pending&&<p className="assistant-note" role="status">正在读取服务设置…</p>}
        {error&&<p className="inline-error" role="alert">{error}</p>}
        {feedback&&<p className="assistant-note" role="status">{feedback}</p>}
        {!status&&!pending&&<div className="assistant-actions"><button className="small-action" type="button" onClick={read}>重新读取设置</button>
          {!confirmClear&&<button className="small-action" type="button" onClick={()=>setConfirmClear(true)}>清除无法读取的配置</button>}</div>}
        {confirmClear&&<div className="assistant-actions"><p className="assistant-note">移除此设备上的密钥、恢复默认服务地址和模型，并关闭自动崩溃分析？</p>
          <button className="small-action" type="button" onClick={()=>setConfirmClear(false)}>保留配置</button>
          <button className="small-action" type="button" onClick={()=>persist(true)}>确认清除</button></div>}
      </form>
    </SettingsSection>
    {permissions&&limits&&<SettingsSection title="权限与用量"><div className="assistant-guide">
      <label className="assistant-policy-option"><input type="checkbox" disabled={pending} checked={permissions.autoCrash}
        onChange={e=>policy({permissions:{autoCrash:e.target.checked}})}/><span><strong>游戏崩溃后自动分析</strong>
        <small>回到启动器后，每次崩溃最多发送一次摘要，可能产生模型费用。已发出的请求计入当日次数，失败后可手动重试。</small></span></label>
      <label className="assistant-policy-option"><input type="checkbox" ref={logsInput} disabled={pending} checked={permissions.logs}
        onChange={e=>policy({permissions:{logs:e.target.checked}})}/><span><strong>允许在助手内查阅诊断日志</strong>
        <small>可预览脱敏页，再选定发送范围。手动授权模型查阅日志时，最多追加两次模型请求。</small></span></label>
      <label className="assistant-policy-option"><input type="checkbox" disabled={pending||!permissions.logs||!permissions.autoCrash} checked={permissions.autoCrash&&permissions.logs&&permissions.autoCrashLogs}
        onChange={e=>policy({permissions:{autoCrashLogs:e.target.checked}})}/><span><strong>自动分析时附上本次崩溃日志片段</strong>
        <small>需同时开启自动分析和诊断日志访问。每次仅随摘要附上一小段相关日志。</small></span></label>
      <label className="assistant-policy-option"><input type="checkbox" disabled={pending} checked={permissions.repairs}
        onChange={e=>policy({permissions:{repairs:e.target.checked}})}/><span><strong>允许确认后修复模组依赖</strong>
        <small>在本机核对文件或候选版本，确认后再更改。无需 AI 密钥。</small></span></label>
      <label className="assistant-policy-option"><input type="checkbox" ref={modsInput} disabled={pending} checked={!!permissions.manageMods}
        onChange={e=>policy({permissions:{manageMods:e.target.checked}})}/><span><strong>允许助手管理实例模组</strong>
        <small>可按名称或 AI 方案安装、移除及恢复模组。每次变更都需要你确认。</small></span></label>
      <label className="assistant-policy-option"><input type="checkbox" disabled={pending} checked={!!permissions.clientPatches}
        onChange={e=>policy({permissions:{clientPatches:e.target.checked}})}/><span><strong>允许助手生成客户端修复模组</strong>
        <small>可按已支持的规则修复译名、模型、物品提示等。先查看文件，再决定是否安装。</small></span></label>
      <label className="assistant-policy-option"><input type="checkbox" disabled={pending} checked={!!permissions.sourceTrials}
        onChange={e=>policy({permissions:{sourceTrials:e.target.checked}})}/><span><strong>允许编写源码并隔离试验</strong>
        <small>可在隔离实例验证修复源码。同时允许自动分析并附日志时，可随分析生成草稿，每次最多输出 1024 token。安装前由你确认。</small></span></label>
      <label className="assistant-policy-option"><input ref={extensionsInput} type="checkbox" disabled={pending} checked={!!permissions.authorExtensions}
        onChange={e=>policy({permissions:{authorExtensions:e.target.checked}})}/><span><strong>允许助手编写启动器卡片插件</strong>
        <small>在扩展设置中描述需要的卡片。安装后由你启用。</small></span></label>
      <div className="assistant-field"><strong>每日自动分析上限</strong><ChoiceGroup label="每日自动分析上限" disabled={pending} value={String(limits.dailyAuto)}
        options={[[ '1','1 次'],['3','3 次'],['5','5 次']]} onChange={v=>policy({limits:{dailyAuto:Number(v)}})}/></div>
      <div className="assistant-field"><strong>每次请求的最大输出</strong><ChoiceGroup label="每次请求的最大输出" disabled={pending} value={String(limits.maxOutput)}
        options={['256','512','1024','2048','4096','8192'].map(n=>[n,n+' token'])} onChange={v=>policy({limits:{maxOutput:Number(v)}})}/>
        <small className="assistant-note">较长的源码可能需要更高的输出上限，实际输出越长费用通常越高。</small></div>
      <p className="assistant-note">AI 服务商可能向你的 API 账户收费。发送的摘要、日志和生成的回复都可能计费，单价取决于模型。取消前已处理的内容也可能产生费用。</p>
      {policyFeedback&&<p role="status" className="assistant-note">{policyFeedback}</p>}
      {policyFailure&&<p role="alert" className="inline-error">{policyFailure}</p>}
    </div></SettingsSection>}
    <SettingsSection title="手动排查与资料查询">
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
