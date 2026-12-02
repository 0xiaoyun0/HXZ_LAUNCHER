import {invoke,perform} from '../model';
import {useState} from 'react';

type EvidenceLink = {label:string; url:string};
export type ModRisk = {
  id:string;
  title:string;
  detail:string;
  action:string;
  matched:readonly {id:string; version:string}[];
  files?:readonly string[];
  configPaths?:readonly string[];
  evidence:readonly EvidenceLink[];
  fix?:EvidenceLink|null;
};

function SourceLink({item}:{item:EvidenceLink}) {
  return <a href={item.url} onClick={event=>{
    event.preventDefault();
    void perform(()=>invoke('external.open',{url:item.url}));
  }}>{item.label}</a>;
}

export function ModRiskNotice({risk,instance}:{risk:ModRisk; instance?:string}) {
  return <section aria-label={risk.title} className="mod-risk-notice">
    <h3>{risk.title}</h3>
    <p>{risk.detail}</p>
    <ul aria-label="匹配的已安装版本" className="mod-risk-versions">
      {risk.matched.map((mod,index)=><li key={mod.id+'-'+index}>{mod.id} {mod.version}</li>)}
    </ul>
    <p>{risk.action}</p>
    {!!risk.files?.length&&<ul className="mod-risk-file-list" aria-label="涉及的模组文件">
      {risk.files.map(file=><li key={file}><code>{file}</code></li>)}
    </ul>}
    {!!risk.configPaths?.length&&<div className="mod-risk-paths">
      {risk.configPaths.map(file=><code key={file}>{file}</code>)}
      {instance&&<button className="small-action" onClick={()=>void perform(()=>invoke('instance.folder',{id:instance,kind:'config'}))}>打开配置目录</button>}
    </div>}
    {(risk.evidence.length>0 || risk.fix)&&<div className="mod-risk-sources">
      {risk.evidence.map(item=><SourceLink key={item.url} item={item}/>)}
      {risk.fix&&<SourceLink item={risk.fix}/>}
    </div>}
  </section>;
}

export function ModRiskReview({risks,instance}:{risks:readonly ModRisk[]; instance?:string}) {
  const [index,setIndex]=useState(0);
  const active=Math.min(index,risks.length-1);
  if (active<0) return null;
  return <div className="mod-risk-review">
    {risks.length>1&&<nav aria-label="切换兼容提醒">
      <span aria-live="polite">第 {active+1} 项，共 {risks.length} 项提醒</span>
      <button className="small-action" disabled={active===0} onClick={()=>setIndex(active-1)}>上一项</button>
      <button className="small-action" disabled={active===risks.length-1} onClick={()=>setIndex(active+1)}>下一项</button>
    </nav>}
    <ModRiskNotice risk={risks[active]} instance={instance}/>
  </div>;
}
