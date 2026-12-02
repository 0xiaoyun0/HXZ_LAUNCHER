import {ModRiskNotice,type ModRisk} from './ModRiskNotice';
import {AssistantEntry} from './Assistant';
import {StatusMark,LatticeGlyph} from './micro/Feedback';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Link,useNavigate,useSearchParams} from 'react-router-dom';
import {useSnapshot} from 'valtio';
import {ArrowLeft,CheckCircle2,CircleHelp,Info,RefreshCw,TriangleAlert} from 'lucide-react';
import {account,chooseRoot,invoke,perform,selected,state,ui} from '../model';
type Row={id:string;title:string;status:'ok'|'needs'|'info'|'unknown'|'warning';detail:string;action?:string};
const symbols={ok:CheckCircle2,needs:TriangleAlert,info:Info,unknown:CircleHelp,warning:TriangleAlert};
export function Preflight(){
 const s=useSnapshot(state),[query]=useSearchParams(),navigate=useNavigate(),id=query.get('id')||selected(s)?.id,role=account(s);
 const [result,setResult]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),generation=useRef(0);
 const run=useCallback(async()=>{const token=++generation.current;setError('');setResult(null);if(!id){setBusy(false);return;}setBusy(true);try{const v=await invoke('instance.preflight',{id});if(token===generation.current)setResult(v);}catch(e:any){if(token===generation.current)setError(e.message);}finally{if(token===generation.current)setBusy(false);}},[id,s.settings.gameRoot,s.settings.javaPath,role?.id,role?.uuid]);
 useEffect(()=>{void run();return()=>{generation.current++;};},[run]);
 const needsDiagnosis=!!error||!!result?.risks?.length||result?.checks?.some((row:Row)=>
   row.status==='warning'||row.status==='needs'&&row.id!=='account'||row.id==='mod-risk-scan'&&row.status==='unknown');
 const labels:Record<string,string>={memory:'内存设置',directory:'选择目录',java:'Java 设置',account:role?.authenticated?'管理角色':'登录账号',library:'查看实例',install:'查看安装选项'};
 const act=(key:string)=>perform(async()=>{if(key==='directory'){if(await chooseRoot())await run();}else if(key==='account'){if(role?.authenticated)navigate('/account');else ui.dialog='account';}else if(key==='java'||key==='memory')navigate('/settings?tab=game');else navigate('/library?q='+encodeURIComponent(id||''));});
 return <section className="launch-page"><Link className="quiet-link" to="/">〈 返回首页</Link><header className="launch-title"><div><h1>启动前检查</h1><p>{result?.name||id||'先在游戏库选择实例'}</p></div><div className="assistant-actions"><button className="small-action" onClick={run} disabled={busy||!id}><RefreshCw size={15}/>重新检查</button>{id&&!busy&&needsDiagnosis&&<AssistantEntry key={id} mode="instance" id={id} onRepair={run}/>}</div></header>
 {busy&&<p className="micro-wait" role="status"><LatticeGlyph/>正在读取本机文件并匹配 Java…</p>}{error&&<p className="inline-error" role="alert">{error}</p>}
 {result&&<div className="check-list">{result.checks.map((c:Row)=>{const Icon=symbols[c.status];
   if(c.action==='mod-risk'){
     const risk:ModRisk|undefined=result.risks?.find((item:ModRisk)=>c.id==='mod-risk-'+item.id);
     if(risk)return <div key={c.id} className="check-row warning"><TriangleAlert size={19} aria-hidden="true"/><ModRiskNotice risk={risk} instance={result.instance}/></div>;
   }
   return <div key={c.id} className={'check-row '+c.status}>{c.status==='ok'?<StatusMark status="done"/>:<Icon size={19}/>}<div><strong>{c.title}</strong><p>{c.detail}</p></div>{c.action&&c.status!=='ok'&&c.status!=='unknown'&&<button className="small-action" onClick={()=>act(c.action!)}>{labels[c.action]}</button>}</div>;})}</div>}
 </section>;
}
