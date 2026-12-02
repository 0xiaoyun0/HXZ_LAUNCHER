import {parse as parseToml} from 'smol-toml';
import semver from 'semver';

const validId = id => typeof id==='string' && /^[a-z][a-z0-9_-]{1,63}$/.test(id);
const links = entries => entries.filter(([,url])=>typeof url==='string'&&url.length<=2048)
  .map(([kind,url])=>({kind,url}));
function conditions(map,kind){
  return Object.entries(map||{}).filter(([id,range])=>validId(id)&&
    (typeof range==='string'||Array.isArray(range)&&range.every(v=>typeof v==='string')))
    .map(([id,range])=>({id,range,kind}));
}

export function fabricManifest(body){
  const value=JSON.parse(body);
  if(value.schemaVersion!==1 || !validId(value.id))throw Error('未支持的 Fabric 模组清单');
  if(value.environment==='server')return {mods:[],nested:[]};
  if(![undefined,'*','client'].includes(value.environment))throw Error('未知的 Fabric 运行侧');
  const aliases=value.provides||[];
  if(!Array.isArray(aliases)||!aliases.every(validId))throw Error('未知的 Fabric 替代声明');
  const dependencies=[...conditions(value.depends,'required'),...conditions(value.breaks,'incompatible'),...conditions(value.conflicts,'discouraged')];
  const contact=value.contact||{};
  return {mods:[{id:value.id,version:typeof value.version==='string'?value.version:'',aliases,dependencies,
    sourceURLs:links([['source',contact.sources],['issues',contact.issues],['homepage',contact.homepage]])}],
    nested:(value.jars||[]).map(j=>j.file)};
}

export function neoForgeManifest(body,implementationVersion=''){
  const value=parseToml(body);
  if(!Array.isArray(value.mods)||value.mods.some(m=>!validId(m.modId)))throw Error('无法确认 NeoForge 模组身份');
  return value.mods.map(mod=>{
    const dependencies=[];
    for(const dep of value.dependencies?.[mod.modId]||[]){
      if(!validId(dep.modId)||![undefined,'CLIENT','BOTH'].includes(dep.side))continue;
      const kind=dep.type??(dep.mandatory===false?'optional':'required');
      if(!['required','incompatible','discouraged'].includes(kind))continue;
      if(dep.versionRange!==undefined && typeof dep.versionRange!=='string')continue;
      dependencies.push({id:dep.modId,kind,range:dep.versionRange??'*'});
    }
    const declared=mod.version==='${file.jarVersion}'?implementationVersion:mod.version;
    const version=typeof declared==='string'&&!declared.includes('${')?declared:'';
    return {id:mod.modId,version,aliases:[],dependencies,
      sourceURLs:links([['issues',value.issueTrackerURL],['homepage',mod.displayURL],['homepage',mod.modUrl]])};
  });
}

function numeric(value){return /^\d{1,15}(?:\.\d{1,15}){0,7}$/.test(value)?value.split('.').map(Number):null;}
function numericCompare(a,b){
  for(let i=0;i<Math.max(a.length,b.length);i++){
    const diff=(a[i]||0)-(b[i]||0);
    if(diff)return Math.sign(diff);
  }
  return 0;
}
function mavenVersion(version,range){
  if(range==='*'||range==='')return true;
  const exact=/^\[([^,\[\]()]+)\]$/.exec(range);
  if(exact&&version===exact[1].trim())return true;
  const v=numeric(version);
  if(!v)return null; // Qualifiers require Maven's full ComparableVersion semantics.
  if(exact){const n=numeric(exact[1].trim());return n?numericCompare(v,n)===0:null;}
  const intervals=[...range.matchAll(/([\[(])\s*([\d.]*)\s*,\s*([\d.]*)\s*([\])])/g)];
  if(!intervals.length||intervals.map(m=>m[0]).join(',')!==range.replace(/\s*,\s*(?=[[(])/g,','))return null;
  for(const [,left,lower,upper,right] of intervals){
    const lo=lower&&numeric(lower),hi=upper&&numeric(upper);
    if((lower&&!lo)||(upper&&!hi)||(!lo&&!hi))return null;
    if(lo){const order=numericCompare(v,lo);if(order<0||order===0&&left==='(')continue;}
    if(hi){const order=numericCompare(v,hi);if(order>0||order===0&&right===')')continue;}
    return true;
  }
  return false;
}
function fabricVersion(version,range){
  if(range==='*'||range===version)return true;
  const actual=numeric(version);
  if(!actual||actual.length>3)return null;
  const pad=parts=>[...parts,...Array(3-parts.length).fill(0)].join('.');
  const terms=[];
  for(const term of range.split(/\s+/)){
    if(/^(\d+\.){1,2}[xX*]$/.test(term)){terms.push(term);continue;}
    const match=/^(>=|<=|>|<|=|\^|~)?(\d+(?:\.\d+){0,2})$/.exec(term);
    if(!match)return null;
    const parts=numeric(match[2]);
    if(!parts || (match[1]==='^'&&parts[0]===0)||(match[1]==='~'&&parts.length<2))return null;
    terms.push((match[1]||'=')+pad(parts));
  }
  const predicate=semver.validRange(terms.join(' '));
  return predicate?semver.satisfies(pad(actual),predicate):null;
}
export function matchesModVersion(loader,version,range){
  const predicates=Array.isArray(range)?range:[range];
  if(!predicates.length)return null;
  const decisions=predicates.map(p=>typeof p==='string'&&p.length<=256
    ?(loader==='fabric'?fabricVersion:mavenVersion)(version,p.trim()):null);
  return decisions.includes(true)?true:decisions.includes(null)?null:false;
}
