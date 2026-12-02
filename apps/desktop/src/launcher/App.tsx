import {DesktopNotice} from './DesktopNotice';
import {DesktopGuide} from './DesktopGuide';
import {useTabIndicator} from './useTabIndicator';
import {useWorkspaceNavigation} from './useWorkspaceNavigation';
import {ArchiveSignalMark} from '../ArchiveSignal';
import {useArchiveSignal} from '../linking-effects';
import {WindowButtons} from './WindowButtons';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {createHashRouter,RouterProvider,Routes,Route,Navigate,NavLink,Link,useLocation,useNavigate,useBlocker} from 'react-router-dom';
import {useSnapshot} from 'valtio';
import {AlertCircle,ArrowLeftRight,ArrowRight,Box,Check,ChevronRight,Layers3,Minus,Search,Settings2,Square,UserRound,X} from 'lucide-react';
import {account,desktop,invoke,notify,perform,reload,state,task,ui} from '../model';
import {useAppearance} from '../workspace/appearance';
import {Avatar,Modal,IconButton} from '../ui';
import './desktop-motion.css';
import {FinderMatches} from './micro/FinderMatches';
import {usePressSurfaces} from './micro/surface-motion';
import './micro/player-actions.css';
import {WarmHints} from './micro/WarmHints';
import {LatticeGlyph} from './micro/Feedback';
import {useReducedMotionPreference,PageLoadIndicator,usePageEnter} from '../PageFeedback';
import {PlayerAvatar} from './PlayerAvatar';
import {PageBoundary} from '../PageBoundary';
import {Dialogs,TaskDrawer} from '../Dialogs';
import {useGameSleep} from '../low-resource';
import {isLitePage,liteTabs,pages} from './pages';
import {desktopDestination} from './community-pages';
import {Home} from './Home';
import {PortableSources,CardTravelLayer} from '../PortableCards';
import {Wallpaper} from './Wallpaper';
import {workspaceLayout,workspaceModules} from '../../../../packages/engine/core/desktop-workspace.mjs';
import {version} from '../../../../package.json';
import {CommunitySlot,extension,Extensions,refreshExtension} from './Extensions';
import {OfficialModule} from './Extensions';
import {IssueHelp} from '../IssueHelp';
import {playerError} from '../../../../packages/engine/core/player-errors.mjs';
const Points=lazy(()=>import('./PlayerPoints').then(m=>({default:m.PlayerPoints})));
const LiteTools=lazy(()=>import('./LiteTools').then(m=>({default:m.LiteTools})));
const LiteSettings=lazy(()=>import('./LiteSettings').then(m=>({default:m.LiteSettings})));
const LiteHome=lazy(()=>import('./LiteHome').then(m=>({default:m.LiteHome})));
const Support=lazy(()=>import('./Support').then(m=>({default:m.Support})));
const Updates=lazy(()=>import('../LauncherNews').then(m=>({default:m.LauncherUpdates})));
const Servers=lazy(()=>import('./Servers').then(m=>({default:m.Servers})));
const Playtime=lazy(()=>import('./Playtime').then(m=>({default:m.Playtime})));
const Library=lazy(()=>import('../GameLibrary').then(m=>({default:m.GameLibrary})));
const Resources=lazy(()=>import('../Workshop').then(m=>({default:m.Workshop})));
const InstallCards=lazy(()=>import('../Workshop').then(m=>({default:m.Install})));
const Lobby=lazy(()=>import('../Multiplayer').then(m=>({default:m.MultiplayerPage})));
const Settings=lazy(()=>import('./Preferences').then(m=>({default:m.Preferences})));
const Identity=lazy(()=>import('./Preferences').then(m=>({default:m.Identity})));
const Preflight=lazy(()=>import('./Preflight').then(m=>({default:m.Preflight})));

function ArcadeExitPrompt({round,stay,leave}:{round:{ranked:()=>boolean;finish:()=>Promise<boolean>};stay:()=>void;leave:()=>void}){
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 async function finish(){
   setBusy(true);
   try{if(await round.finish())leave();else setFailed(true);}
   catch{setFailed(true);}finally{setBusy(false);}
 }
 return <Modal open title="结束本局并离开？" onClose={()=>{if(!busy)stay();}}>
   <p role={failed?'alert':undefined}>{failed?'成绩暂未提交。可以留在本局重试，也可以放弃本次提交。':round.ranked()?'离开前会将本局成绩提交至社区。':'离开前会保存本机最好成绩。'}</p>
   <footer className="modal-actions"><button className="small-action" disabled={busy} onClick={stay}>返回游戏</button>{failed&&<button className="small-action" disabled={busy} onClick={leave}>放弃提交并离开</button>}
   <button className="launch-primary" disabled={busy} onClick={finish}>{busy?'正在结算…':failed?'重试并离开':'结算并离开'}</button></footer>
 </Modal>;
}
function PendingNavigation(){
 const current=useLocation(),[approved,setApproved]=useState('');
 const blocker=useBlocker(({currentLocation,nextLocation,historyAction})=>{
   if(currentLocation.pathname+currentLocation.search===nextLocation.pathname+nextLocation.search)return false;
   const crossing=isLitePage(currentLocation.pathname)!==isLitePage(nextLocation.pathname);
   const desktopEntry=historyAction==='REPLACE'&&nextLocation.state?.desktopEntry===true;
   return !!((ui.layoutUnsaved&&state.settings.confirmUnsaved!==false)||ui.arcadeRound?.hasProgress()||(crossing&&!desktopEntry));
 });
 useEffect(()=>{
   if(blocker.state==='blocked')ui.arcadeRound?.pause();
   else setApproved('');
 },[blocker.state]);
 if(blocker.state!=='blocked')return null;
 const lite=isLitePage(current.pathname),targetLite=isLitePage(blocker.location.pathname);
 if(lite!==targetLite&&approved!==blocker.location.key){
   const from=lite?'极简版':'完整工作台',to=targetLite?'极简版':'完整工作台';
   return <Modal open title="切换工作区" onClose={()=>blocker.reset()}>
     <p className="workspace-change"><span>{from}</span><ArrowRight size={16} aria-hidden/><strong>{to}</strong></p>
     <p>{targetLite?'极简版提供游戏启动、资源下载和运行设置。':'完整工作台提供卡片首页、联机大厅和已启用的扩展。'}两个工作区共用角色和实例。</p>
     <footer className="modal-actions"><button className="small-action" onClick={()=>blocker.reset()}>留在{from}</button><button className="launch-primary" onClick={()=>{
       if((ui.layoutUnsaved&&state.settings.confirmUnsaved!==false)||ui.arcadeRound?.hasProgress())setApproved(blocker.location.key);else blocker.proceed();
     }}>切换到{to}</button></footer>
   </Modal>;
 }
 if(ui.arcadeRound)return <ArcadeExitPrompt round={ui.arcadeRound} stay={()=>blocker.reset()} leave={()=>blocker.proceed()}/>;
 return <Modal open title="保存卡片内容？" onClose={()=>blocker.reset()}><p>这张卡片有正在编辑的内容。</p><footer className="modal-actions"><button className="small-action" onClick={()=>blocker.reset()}>继续编辑</button><button className="small-action" onClick={()=>{ui.layoutUnsaved?.discard();blocker.proceed();}}>放弃更改</button><button className="launch-primary" onClick={()=>perform(async()=>{await ui.layoutUnsaved?.save();blocker.proceed();})}>保存并离开</button></footer></Modal>;
}
function ArcadeRoutes(){
 const {pathname,search}=useLocation(),target=desktopDestination(pathname+search);
 if(target&&target!==pathname+search)return <Navigate replace to={target}/>;
 return <OfficialModule id="arcade"/>;
}
function Finder({close,lite}:{close:()=>void;lite:boolean}){
 const [query,setQuery]=useState(''),s=useSnapshot(state),go=useNavigate(),tokens=query.trim().toLowerCase().split(/\s+/);
 const match=(v:string)=>tokens.every(t=>v.toLowerCase().includes(t));
 const extensions=useSnapshot(extension),active=extensions.active;
 const results=pages.filter(p=>(p.path!=='/music'||extensions.modules.music?.active)&&(p.path!=='/arcade'||extensions.modules.arcade?.active)&&isLitePage(p.path)===lite&&(active||!p.path.startsWith('/community'))&&match(p.label+' '+p.terms)),games=query.trim()?s.instances.filter((g:any)=>match(g.name+' '+g.id+' '+g.version)).slice(0,8):[];
 const open=(path:string)=>{close();go(path);};
 const items=[...results.map(p=>({id:'route:'+p.path,label:p.label,icon:p.icon,path:p.path})),...games.map((g:any)=>({id:'game:'+g.id,label:g.name,icon:Box,path:(lite?'/lite?versions=':'/library?q=')+encodeURIComponent(g.id)}))];
 return <Modal open title={lite?'搜索极简版':'搜索启动器'} onClose={close}><FinderMatches query={query} update={setQuery} items={items} open={open} empty={lite?'极简版中没有匹配的实例或功能。':'没有匹配的实例或功能。'}/></Modal>;
}
function Frame(){
 usePressSurfaces();
 const s=useSnapshot(state),u=useSnapshot(ui),t=useSnapshot(task),role=account(s),navigate=useNavigate(),location=useLocation(),main=usePageEnter(location.pathname+location.search),[finder,setFinder]=useState(false);
 const lite=isLitePage(location.pathname);
 const initialEntry=useRef(location.pathname==='/'&&!window.location.hash.replace(/^#/,''));
 useEffect(()=>{
   if(!s.ready||!initialEntry.current)return;
   initialEntry.current=false;
   if(location.pathname==='/'&&s.settings.liteStartup)navigate('/lite',{replace:true,state:{desktopEntry:true}});
 },[s.ready,s.settings.liteStartup,location.pathname,navigate]);
 const reduced=useReducedMotionPreference();useAppearance(s,(s.settings.animationSpeed??1)===0||reduced,s.settings.animationSpeed??1);const asleep=useGameSleep();
 useEffect(()=>{
   const update=()=>{document.documentElement.toggleAttribute('data-motion-paused',asleep||document.hidden);};
   update();document.addEventListener('visibilitychange',update);
   return()=>{document.removeEventListener('visibilitychange',update);document.documentElement.removeAttribute('data-motion-paused');};
 },[asleep]);
 useEffect(()=>{
   void perform(reload);
   function onKey(event:KeyboardEvent){
     if(!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='k'||event.isComposing)return;
     event.preventDefault();
     if(event.repeat)return;
     const dialog=document.querySelector('[role="dialog"]:not([data-state="closed"]),[role="alertdialog"]:not([data-state="closed"])');
     setFinder(open=>!open&&!dialog);
   }
   window.addEventListener('keydown',onKey);
   return()=>window.removeEventListener('keydown',onKey);
 },[]);
 useEffect(()=>{main.current?.scrollTo(0,0);},[location.pathname]);
 useEffect(()=>{if(!desktop)return;const take=()=>{void invoke('lobby.invitation.take').then(url=>{if(url){ui.roomInvite=url;navigate('/multiplayer');}}).catch(()=>{});};take();return window.launcher?.subscribe(e=>{if(e.type==='open-workspace'){
      if(e.entry==='lite'&&!isLitePage(location.pathname))navigate('/lite',{replace:true,state:{desktopEntry:true}});
    }if(e.type==='room-link')take();if(e.type==='close-busy')notify('游戏或下载正在运行，启动器已最小化。');if(e.type==='file-drop'){
    const target=document.elementFromPoint(e.x/window.devicePixelRatio,e.y/window.devicePixelRatio)?.closest('.instance-files');
    if(target){target.dispatchEvent(new CustomEvent('instance-file-drop',{detail:e.ticket}));return;}
    if(document.querySelector('[role="dialog"]')||!['/','/library','/workshop','/workshop/install'].includes(location.pathname))return;
    void perform(async()=>{const p=await invoke('drop.apply',{ticket:e.ticket,target:'pack'});if(p){ui.pack=p;ui.dialog='import';}});
  }});},[navigate,location.pathname]);
 const ext=useSnapshot(extension),archiveSignal=useArchiveSignal();
 const workspaceNav=useWorkspaceNavigation(!reduced&&(s.settings.animationSpeed??1)>0&&!asleep);
 useEffect(()=>{void perform(refreshExtension);},[]);
 const desktopDestinations=ext.modules.music?.active?['home','music','install']:['home','install'];
 const visible=pages.filter(p=>(ext.active||!p.path.startsWith('/community'))&&(p.path!=='/arcade'||ext.modules.arcade?.active)&&(p.path!=='/music'||ext.modules.music?.active));
 const destination=pages.find(p=>p.path===location.pathname);
 const gate=location.pathname==='/multiplayer'&&!role?.authenticated;
 const shortcutPage=['/community/guild','/community/linking','/music'].includes(location.pathname);
 const selectedTop=location.pathname==='/lite'?'/':shortcutPage?'':location.pathname.startsWith('/community/arcade/')||location.pathname.startsWith('/arcade')?'/arcade':location.pathname.startsWith('/community')?'/community':location.pathname.startsWith('/workshop')?'/workshop':location.pathname==='/servers'?'/multiplayer':location.pathname;
 const liteTab=location.pathname.startsWith('/lite/download')?'/lite/download':location.pathname.startsWith('/lite/settings')?'/lite/settings':'/lite';
 const tabs=lite?liteTabs:visible.filter(p=>p.primary);
 const navRef=useTabIndicator(location.pathname,lite?'lite':'full',s.settings.animationSpeed??1,reduced);
 const roleName=role?.name||'账号';
 const modules=workspaceModules(s.settings.workspaceModules),workspace=workspaceLayout(s.settings.workspaceLayout);
 return <div className="launcher-frame" data-shell={lite?'lite':'full'} data-workspace={workspace.id}><header className="launcher-bar" data-tauri-drag-region>
   <div className="launcher-brand"><Link onClick={e=>workspaceNav.follow(e,lite?'/lite':'/')} to={lite?'/lite':'/'} className="brand-home" aria-label="幻想镇首页" title="返回当前工作区首页">{ext.active&&archiveSignal.enabled?<ArchiveSignalMark/>:<img src="./media/brand/launcher.svg" alt=""/>}<strong>幻想镇</strong></Link></div>
   <div ref={navRef} className="launcher-navigation" data-tauri-drag-region><nav aria-label="主导航">{tabs.map(p=>{
     const active=(lite?liteTab:selectedTop)===p.path;
     return <Link onClick={e=>workspaceNav.follow(e,p.path)} key={p.path} to={p.path} aria-current={active?'page':undefined} className={active?'active':''} aria-label={p.label} data-hint={p.label} data-hint-compact>
       <p.icon size={17} strokeWidth={1.75} aria-hidden/><span>{p.label}</span>{active&&<i className="nav-indicator" aria-hidden/>}
     </Link>;})}</nav>
   {!lite&&modules.shortcuts&&<nav className="bar-shortcuts" aria-label="快捷导航">{visible.filter(p=>['/community/guild','/music','/community/linking'].includes(p.path)).map(p=>
     <NavLink onClick={e=>workspaceNav.follow(e,p.path)} key={p.path} to={p.path} aria-label={p.label} data-hint={p.label} data-hint-compact>
       {({isActive})=><><p.icon size={16} strokeWidth={1.75} aria-hidden/><span>{p.path.endsWith('linking')?'LINKING':p.label}</span>{isActive&&<i className="nav-indicator" aria-hidden/>}</>}
     </NavLink>)}</nav>}
   {!lite&&<div className="bar-spacer" data-tauri-drag-region/>}</div>
   <div className="launcher-tools">
     <IconButton icon={Search} label="搜索实例或功能" data-hint="搜索实例或功能 · Ctrl K" onClick={()=>setFinder(true)}/>
     {!lite&&<><button className={'toolbar-settings'+(location.pathname.startsWith('/settings')?' active':'')} aria-label="设置" title="设置" onClick={()=>workspaceNav.go('/settings')}><Settings2 size={16}/><span>设置</span></button>
     <button className="role-button" aria-label="账号与角色" title={role?.name?'账号与角色 · '+roleName:'账号与角色'} onClick={()=>workspaceNav.go('/account')}>
       <PlayerAvatar role={role} size={26}/><span className="bar-role-name">{roleName}</span>
     </button></>}
   </div>
   <WindowButtons/><PageLoadIndicator/><WarmHints/>
 </header>
 <Wallpaper settings={s.settings} sleeping={asleep||!!s.running}/>
 <main ref={main} className="launcher-content" id="workspace-main">{!asleep&&<DesktopGuide/>}<PageBoundary key={location.pathname.startsWith('/community')?'/community':location.pathname}>{s.error?<section className="launch-page"><h1>无法读取本机资料</h1><IssueHelp issue={playerError(s.error,'state')}/><button onClick={()=>perform(reload)}>重试</button></section>:!s.ready?<p className="launch-page micro-wait" role="status"><LatticeGlyph/>正在读取本机游戏…</p>:asleep?<section className="launch-page"><h1>游戏运行中</h1></section>:gate?<section className="launch-page login-gate"><h1>{destination?.label}</h1><p>{location.pathname==='/multiplayer'?'登录幻想镇账号后，可以创建房间或加入伙伴。':location.pathname==='/guild'?'登录后查看委托与协会进度。':'登录后可以继续阅读和同步档案进度。'}</p><button className="launch-primary" onClick={()=>ui.dialog='account'}>登录账号 <ArrowRight size={16}/></button></section>:
 <Suspense fallback={<p className="launch-page micro-wait" role="status"><LatticeGlyph/>正在打开…</p>}><Routes><Route index element={<Home/>}/><Route path="/points" element={<Points/>}/><Route path="/lite/points" element={<Navigate to="/lite/settings" replace/>}/><Route path="/lite" element={<LiteHome/>}/><Route path="/lite/more" element={<Navigate to="/lite/settings" replace/>}/><Route path="/lite/download/*" element={<LiteTools/>}/><Route path="/lite/settings/*" element={<LiteSettings/>}/><Route path="/lite/account" element={<Navigate to="/lite/settings/account" replace/>}/><Route path="/lite/*" element={<section className="launch-page"><h1>找不到这个极简版页面</h1><Link to="/lite">返回极简启动</Link></section>}/><Route path="/arcade/*" element={<ArcadeRoutes/>}/><Route path="/community/*" element={<CommunitySlot/>}/><Route path="/town" element={<Navigate replace to="/community"/>}/><Route path="/playtime" element={<Playtime/>}/><Route path="/music" element={<OfficialModule id="music"/>}/><Route path="/guild" element={<Navigate replace to="/community/guild"/>}/><Route path="/linking" element={<Navigate replace to="/community/linking"/>}/><Route path="/library" element={<Library/>}/><Route path="/workshop/*" element={<Resources/>}/><Route path="/servers" element={<Servers/>}/><Route path="/support" element={<Support/>}/><Route path="/updates" element={<section className="launch-page"><header className="launch-title"><h1>更新公告</h1></header><Updates/></section>}/><Route path="/multiplayer" element={<Lobby/>}/><Route path="/settings/extensions" element={<Extensions/>}/><Route path="/settings" element={<Settings/>}/><Route path="/account" element={<Identity/>}/><Route path="/check" element={<Preflight/>}/><Route path="*" element={<section className="launch-page"><h1>找不到这个页面</h1><Link to="/">返回首页</Link></section>}/></Routes></Suspense>}</PageBoundary></main>
 <footer className="launcher-status"><span className="status-connection"><i/>{s.running?'游戏运行中':role?.authenticated?'当前角色已登录':'本地工作台'}</span><span id="archive-status-actions"/>{!lite&&modules.miniPlayer&&<OfficialModule id="music" mini/>}<button onClick={()=>ui.tasks=true}>{t.busy?<LatticeGlyph/>:<Layers3 size={14}/>}<span title={t.busy?t.phase:undefined}>{t.busy?t.phase:'任务与日志'}</span></button><span>{version}</span></footer><Suspense fallback={null}><PortableSources render={path=>path==='/'?<Home/>:path==='/music'?<OfficialModule id="music"/>:path==='/workshop/install'?<InstallCards/>:null}/></Suspense>{!lite&&<CardTravelLayer destinations={desktopDestinations}/>}<PendingNavigation/><Dialogs/><TaskDrawer/><Modal open={!!u.issueOpen&&!!u.issue} title="处理建议" onClose={()=>ui.issueOpen=false}>{u.issue&&<IssueHelp issue={u.issue}/>}</Modal>{finder&&<Finder lite={lite} close={()=>setFinder(false)}/>}
 {u.toast&&<DesktopNotice key={u.toastId}/>}</div>;
}
const router=createHashRouter([{path:'*',element:<Frame/>}]);export default function App(){return <RouterProvider router={router}/>;}
