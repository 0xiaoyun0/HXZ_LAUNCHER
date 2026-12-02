import {invoke,perform} from '../model';

type EvidenceLink = {label:string; url:string};
export type ModRisk = {
  id:string;
  title:string;
  detail:string;
  action:string;
  matched:readonly {id:string; version:string}[];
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
      {risk.matched.map(mod=><li key={mod.id}>{mod.id} {mod.version}</li>)}
    </ul>
    <p>{risk.action}</p>
    {!!risk.configPaths?.length&&<div className="mod-risk-paths">
      {risk.configPaths.map(file=><code key={file}>{file}</code>)}
      {instance&&<button className="small-action" onClick={()=>void perform(()=>invoke('instance.folder',{id:instance,kind:'config'}))}>打开配置目录</button>}
    </div>}
    <div className="mod-risk-sources">
      {risk.evidence.map(item=><SourceLink key={item.url} item={item}/>)}
      {risk.fix&&<SourceLink item={risk.fix}/>}
    </div>
  </section>;
}
