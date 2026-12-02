import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {useSnapshot} from 'valtio';
import {state} from '../model';
import {desktopDestination} from './community-pages';
import {extension} from './Extensions';
import './player-card.css';

type Block={type:'text';text:string}|{type:'metric';label:string;metric:'instance'|'clock'}|{type:'link';label:string;route:string};
type Card={title:string;body?:string;route?:string;blocks?:Block[]};

function LocalTime(){
  const [time,setTime]=useState(()=>new Date());
  useEffect(()=>{
    let timer:number;
    function refresh(){
      window.clearTimeout(timer);
      if(document.hidden)return;
      const next=new Date();setTime(next);
      timer=window.setTimeout(refresh,60000-next.getTime()%60000);
    }
    refresh();document.addEventListener('visibilitychange',refresh);
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',refresh);};
  },[]);
  return <time dateTime={time.toISOString()}>{time.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</time>;
}
function InstanceName(){
  const s=useSnapshot(state);
  return <>{s.instances.find(game=>game.id===s.settings.selectedInstance)?.name||'尚未选择实例'}</>;
}
function Destination({route,label}:{route:string;label:string}){
  const e=useSnapshot(extension);
  const to=route==='/workshop/install'?route:desktopDestination(route);
  if(!to)return null;
  const missing=to.startsWith('/community')&&!e.active?'社区':to==='/music'&&!e.modules.music?.active?'音乐播放器':to==='/arcade'&&!e.modules.arcade?.active?'小游戏':null;
  return missing?<span className="player-card-link"><button type="button" className="small-action" disabled>{label}</button><small>{missing}扩展未启用</small></span>:
    <Link className="small-action" to={to}>{label}</Link>;
}
export function PlayerCardContent({card}:{card:Card}){
  return <div className="player-card-content">
    {card.body&&<p>{card.body}</p>}
    {Array.isArray(card.blocks)&&card.blocks.map((block,i)=>block.type==='text'?<p key={i}>{block.text}</p>:
      block.type==='link'?<Destination key={i} route={block.route} label={block.label}/>:
      block.type==='metric'?<dl key={i}><dt>{block.label}</dt><dd>{block.metric==='clock'?<LocalTime/>:<InstanceName/>}</dd></dl>:null)}
    {card.route&&<Destination route={card.route} label={'打开'+card.title}/>}
  </div>;
}
