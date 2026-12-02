import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {instanceFilePaths} from '../packages/engine/core/instance-files.mjs';
import {inside,noLinks,hash} from '../packages/engine/core/io.mjs';
import {readVersion} from '../packages/engine/core/minecraft.mjs';
import {instanceTarget} from '../packages/engine/core/mod-plan.mjs';
import {loaderVersion} from '../packages/engine/core/room-instance.mjs';
import {installedModRisks,assessModChange} from '../packages/engine/core/mod-risks.mjs';
import {clientPatchJava,optionalScreen,templateTag} from './client-patch-java.mjs';
import {clientTooltipJava,clientTooltipPackage} from './client-tooltip-java.mjs';
import {captureMod} from './assistant-mod-catalog.mjs';

const sum=value=>createHash('sha256').update(value).digest('hex');
const identity=st=>[st.dev,st.ino,st.birthtimeMs].join('/');
const json=value=>JSON.stringify(value,null,2)+'\n';
const reserved=/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const safeText=value=>typeof value==='string'&&value.length>0&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value);
function fields(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))
    throw Error('修复方案含有无法识别的字段，请重新生成');
}
function resourceName(name){
  return typeof name==='string'&&name.length<=100&&name.split('/').every(s=>/^[a-z0-9_][a-z0-9_.-]*$/.test(s)&&!s.endsWith('.')&&!reserved.test(s));
}
function namespace(name){return typeof name==='string'&&/^[a-z0-9_][a-z0-9_-]{0,63}$/.test(name)&&!reserved.test(name);}
function tooltipRule(edit){
  fields(edit,['type','item','operation','match','value','advanced']);
  const id=typeof edit.item==='string'?edit.item.split(':'):[];
  if(id.length!==2||!namespace(id[0])||!resourceName(id[1]))throw Error('物品提示必须指定一个完整物品 ID');
  const text=value=>safeText(value)&&value.trim().length>0&&value.length<=256;
  const required={append:['value'],replace:['match','value'],dedupe:['match']};
  const keys=typeof edit.operation==='string'&&Object.hasOwn(required,edit.operation)?required[edit.operation]:null;
  if(!keys||keys.some(k=>!text(edit[k]))||['match','value'].some(k=>!keys.includes(k)&&Object.hasOwn(edit,k))||
    (Object.hasOwn(edit,'advanced')&&typeof edit.advanced!=='boolean'))throw Error('请提供有效的物品提示操作、精确文本及高级提示条件');
  const rule={item:edit.item,operation:edit.operation};
  for(const k of keys)rule[k]=edit[k];
  if(Object.hasOwn(edit,'advanced'))rule.advanced=edit.advanced;
  return rule;
}
function validate(intent){
  fields(intent,['kind','title','edits']);
  if(intent.kind!=='patch'||!safeText(intent.title)||intent.title.trim().length===0||intent.title.length>70||
    !Array.isArray(intent.edits)||!intent.edits.length||intent.edits.length>32)throw Error('请提供补丁名称与 1 至 32 项客户端修复');
  const resources=new Map(),names=new Set(),tooltips=[];
  let skip=false;
  for(const edit of intent.edits){
    if(edit?.type==='tooltip'){
      tooltips.push(tooltipRule(edit));continue;
    }
    if(edit?.type==='skipOptionalScreen'){
      fields(edit,['type','className']);
      if(edit.className!==optionalScreen||skip)throw Error('只有已核实的 Xaero 更新提示可以跳过');
      skip=true;continue;
    }
    if(!namespace(edit?.namespace))throw Error('客户端资源命名空间无效');
    names.add(edit.namespace);
    if(edit.type==='translation'){
      fields(edit,['type','namespace','locale','key','value']);
      if(typeof edit.locale!=='string'||!/^[a-z]{2,3}_[a-z0-9]{2,8}$/.test(edit.locale)||
        typeof edit.key!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,179}$/.test(edit.key)||
        !safeText(edit.value)||edit.value.length>512)throw Error('翻译需要有效的语言、翻译键和最多 512 字的文本');
      const file='assets/'+edit.namespace+'/lang/'+edit.locale+'.json',values=resources.get(file)||Object.create(null);
      if(Object.hasOwn(values,edit.key))throw Error('同一个翻译键只能设置一次');
      values[edit.key]=edit.value;resources.set(file,values);
    }else if(edit.type==='itemModel'){
      fields(edit,['type','namespace','item','texture']);
      const parts=typeof edit.texture==='string'?edit.texture.split(':'):[];
      if(!resourceName(edit.item)||parts.length!==2||!namespace(parts[0])||!resourceName(parts[1]))
        throw Error('物品模型需要资源名与已有纹理的完整标识');
      const file='assets/'+edit.namespace+'/models/item/'+edit.item+'.json';
      if(resources.has(file))throw Error('同一物品模型只能设置一次');
      resources.set(file,{parent:'minecraft:item/generated',textures:{layer0:edit.texture}});
    }else throw Error('支持翻译、物品模型、物品提示和已核实的可选弹窗修复');
  }
  return {resources,names,skip,tooltips,title:intent.title.trim()};
}
function compileEntry(template,name,tag,base){
  if(!template?.[name])throw Error('此构建缺少已编译的客户端修复模板，请更新启动器');
  const bytes=Buffer.from(template[name],'base64'),needle=Buffer.from(templateTag);
  let at=bytes.indexOf(needle);
  if(at<0||bytes.readUInt32BE(0)!==0xcafebabe)throw Error('客户端模板校验失败');
  while(at>=0){bytes.write(tag,at,tag.length,'ascii');at=bytes.indexOf(needle,at+tag.length);}
  return {path:base+name+'.class',bytes};
}
export function renderClientPatch(intent,target,template){
  const {resources,names,skip,tooltips,title}=validate(intent);
  if(target.minecraft!=='1.21.1'||!['fabric','neoforge'].includes(target.loader))throw Error('客户端补丁目前支持 Minecraft 1.21.1 的 NeoForge 与 Fabric 实例');
  if(skip&&target.loader!=='neoforge')throw Error('这项可选弹窗修复仅适用于指定的 NeoForge 1.21.1 组合');
  if(tooltips.length&&target.loader!=='neoforge')throw Error('物品提示规则需要 NeoForge 1.21.1');
  const files=new Map([...resources].sort(([a],[b])=>a.localeCompare(b)).map(([p,v])=>[p,json(v)]));
  const identity=[target.loader,target.minecraft,title,skip,[...files]];
  if(tooltips.length)identity.push(tooltips);
  const tag=sum(JSON.stringify(identity)).slice(0,16);
  const mod='zzhxzfix_'+tag,filename='hxz-client-'+tag+'.jar';
  files.set('pack.mcmeta',json({pack:{pack_format:34,description:title}}));
  const classes=[];
  if(target.loader==='fabric'){
    files.set('fabric.mod.json',json({schemaVersion:1,id:mod,name:title,version:'1.0.0',environment:'client',
      depends:{minecraft:'1.21.1','fabric-resource-loader-v0':'*'}}));
  }else{
    const dependencies=[...names].filter(n=>/^[a-z][a-z0-9_]{1,63}$/.test(n)&&!['minecraft','neoforge'].includes(n)).sort();
    let descriptor='modLoader="'+(tooltips.length?'javafml':'lowcodefml')+'"\nloaderVersion="[4,5)"\nlicense="All rights reserved"\n'+
      '[[mods]]\nmodId="'+mod+'"\nversion="1.0.0"\ndisplayName='+JSON.stringify(title)+'\n'+
      '[[dependencies.'+mod+']]\nmodId="minecraft"\ntype="required"\nversionRange="[1.21.1]"\nside="CLIENT"\n';
    for(const id of dependencies)descriptor+='[[dependencies.'+mod+']]\nmodId="'+id+'"\ntype="optional"\nversionRange=""\nordering="AFTER"\nside="CLIENT"\n';
    if(tooltips.length){
      // Mixin owns its entire package and prevents FML from loading ordinary classes there.
      const base=clientTooltipPackage(tag).replaceAll('.','/')+'/';
      classes.push(compileEntry(template,'TooltipRules',tag,base));
      files.set('META-INF/hxz-source/'+base+'TooltipRules.java',clientTooltipJava(tag));
      files.set(base+'tooltip-rules.json',json(tooltips));
    }
    if(skip){
      const packageName='town.hxz.patch.p'+tag,base=packageName.replaceAll('.','/')+'/';
      classes.push(compileEntry(template,'SkipOptionalScreen',tag,base));
      files.set('META-INF/hxz-source/'+base+'SkipOptionalScreen.java',clientPatchJava(tag));
      const mixin=mod+'.mixins.json';
      files.set(mixin,json({required:false,minVersion:'0.8',package:packageName,compatibilityLevel:'JAVA_21',client:['SkipOptionalScreen']}));
      descriptor+='[[mixins]]\nconfig="'+mixin+'"\n';
    }
    files.set('META-INF/neoforge.mods.toml',descriptor);
  }
  return {filename,mod,title,skip,tooltips:tooltips.length,files:[...files].map(([path,content])=>({path,content})),classes};
}
async function jar(plan){
  const zip=new yazl.ZipFile(),result=buffer(zip.outputStream);
  const options={mtime:new Date(2000,0,1),forceDosTimestamp:true};
  for(const file of plan.files)zip.addBuffer(Buffer.from(file.content),file.path,options);
  for(const compiled of plan.classes)zip.addBuffer(compiled.bytes,compiled.path,options);
  zip.end();return result;
}
async function absent(file){
  await noLinks(file);
  try{await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return;throw e;}
  throw Error('实例中已存在相同名称的补丁，请先核对现有模组');
}
export function createAssistantClientPatch({home,snapshot,lock,authorize,now=Date.now,
  template=typeof __HXZ_CLIENT_PATCH_CLASS__!=='undefined'?__HXZ_CLIENT_PATCH_CLASS__:null}){
  const tickets=new Map();
  function remember(entry,minutes){
    for(const [key,item] of tickets)if(item.expires<=now())tickets.delete(key);
    if(tickets.size>=64)tickets.delete(tickets.keys().next().value);
    const key=randomUUID();tickets.set(key,{...entry,expires:now()+minutes*60000});return key;
  }
  function ticket(input,action){
    fields(input,['id','token']);
    const saved=tickets.get(input.token);
    if(!saved||saved.id!==input.id||saved.action!==action||saved.expires<=now())throw Error('这项操作已失效，请重新预览对应实例');
    return saved;
  }
  async function context(id){
    const state=await snapshot(),settings=state.settings;
    if(typeof id!=='string'||!id||id.length>240||!state.instances?.some(i=>i.id===id))throw Error('请先选择已安装的实例');
    const paths=await instanceFilePaths(settings,id,'mods'),root=path.resolve(settings.gameRoot);
    if(paths.shared)throw Error('此实例使用共享模组目录，请为实例启用隔离后重试');
    if(state.sessions?.some(s=>s.instance===id&&s.root&&path.resolve(s.root).toLowerCase()===root.toLowerCase()))throw Error('请先关闭此实例的游戏');
    const metadata=await readVersion(root,id);
    const target=instanceTarget(metadata);
    return {root,paths,settings,metadata,target:{...target,loaderVersion:loaderVersion(metadata,target.loader)}};
  }
  async function checkSkip(plan,c,id){
    if(plan.skip&&!(await installedModRisks(c.settings,id,c.metadata,{data:home})).some(r=>r.id==='xaero-screen-update'))
      throw Error('此实例未匹配已核实的 Xaero / NeoForge 版本与提示设置，此回避补丁不适用');
  }
  function bind(c,saved){
    if(c.root!==saved.root||c.target.loader!==saved.loader||c.target.minecraft!=='1.21.1')throw Error('游戏目录或加载器已变化，请重新预览');
  }
  return {
    // Internal handoff from a completed native trial. The renderer can only present its ticket.
    async acceptTrial({id,title,bytes,recheck}){
      if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>8*1024*1024)throw Error('隔离试验没有可安装的编译产物');
      const c=await context(id),filename='hxz-trial-'+sum(bytes).slice(0,24)+'.jar';
      return remember({action:'apply',id,root:c.root,loader:c.target.loader,bytes:Buffer.from(bytes),recheck,plan:{filename,title}},10);
    },
    clear(){tickets.clear();},
    async preview(input){
      fields(input,['id','intent']);
      const {id,intent}=input,c=await context(id),plan=renderClientPatch(intent,c.target,template);
      await checkSkip(plan,c,id);
      const warnings=['生成到本实例的 mods，重启游戏生效。'];
      if(c.target.loader==='fabric')warnings.push('需要已启用 Fabric API 的资源加载模块。');
      if(plan.files.some(f=>f.path.includes('/models/')))warnings.push('物品模型引用的纹理必须已存在。');
      if(plan.skip)warnings.push('从标题画面打开 Xaero 更新提示时会留在标题画面，其他画面仍可打开。游戏运行时会重新核对适用版本。');
      if(plan.tooltips)warnings.push('只调整指定物品在客户端显示的提示，保留物品名称和交互文本。规则按预览顺序执行。');
      if(plan.files.some(f=>f.path.startsWith('assets/')))warnings.push('高优先级的玩家资源包可以覆盖这些资源。');
      const token=remember({action:'apply',id,root:c.root,loader:c.target.loader,plan},10);
      const files=plan.files.map(file=>({...file}));
      for(const compiled of plan.classes)files.push({path:compiled.path,content:'由预览中的固定 Java 源码模板编译 · SHA-256 '+sum(compiled.bytes)});
      return {message:warnings.join(' '),options:[{token,title:plan.title,detail:plan.filename+' · '+c.target.loader+' 1.21.1',files}]};
    },
    async apply(input){
      const {id}=input,saved=ticket(input,'apply');
      await authorize();
      return lock(id,async()=>{
        ticket(input,'apply');
        const c=await context(id);bind(c,saved);await checkSkip(saved.plan,c,id);
        const {plan}=saved,base=path.dirname(c.paths.active),name=plan.filename;
        const output=inside(c.paths.active,name),inactive=inside(c.paths.disabled,name);
        await absent(output);await absent(inactive);await absent(output+'.disabled');
        const bytes=saved.bytes||await jar(plan),digest=createHash('sha512').update(bytes).digest('hex'),tmp=path.join(base,'.hxz-client-'+randomUUID()+'.tmp');
        await fs.writeFile(tmp,bytes,{flag:'wx'});
        try{
          const simulation=await assessModChange({base,target:c.target,data:home,additions:[{file:tmp,name}]});
          if(simulation.risks.length)throw Error('补丁会引入依赖或模组冲突：'+simulation.risks.map(r=>r.title).slice(0,3).join('、'));
          // A generated NeoForge patch has no external dependencies. Connector
          // makes a general inventory partial, including in the official modpack.
          // Fabric needs positive identification of its resource-loading dependency.
          if(simulation.partial&&c.target.loader==='fabric')throw Error('无法完整核对 Fabric 资源加载模块，请先检查实例的模组清单');
          const fresh=await context(id);bind(fresh,saved);await checkSkip(plan,fresh,id);
          if(saved.recheck)await saved.recheck();
          await authorize();
          await fs.mkdir(c.paths.active,{recursive:true});await absent(output);await absent(inactive);await absent(output+'.disabled');
          await noLinks(tmp);
          const staged=await fs.lstat(tmp);
          if(!staged.isFile()||staged.nlink!==1||staged.size!==bytes.length||await hash(tmp,'sha512')!==digest)throw Error('待安装补丁已变化，请重新生成');
          await fs.link(tmp,output);
          tickets.delete(input.token);
          const undoToken=remember({action:'undo',id,root:c.root,loader:c.target.loader,name,digest,owner:identity(staged),size:bytes.length},30);
          return {message:'已安装 '+name+'。下次启动生效。',undoToken,undoExpiresAt:tickets.get(undoToken).expires};
        }finally{await fs.unlink(tmp).catch(()=>{});}
      });
    },
    async undo(input){
      const saved=ticket(input,'undo');
      await authorize();
      return lock(input.id,async()=>{
        ticket(input,'undo');
        const c=await context(input.id);bind(c,saved);
        const file=inside(c.paths.active,saved.name);
        await noLinks(file);
        const stat=await fs.lstat(file).catch(()=>null);
        if(!stat?.isFile()||stat.nlink!==1||stat.size!==saved.size||identity(stat)!==saved.owner)throw Error('补丁文件已被改动或移动，请在模组管理中核对');
        await captureMod(c,{source:file,name:saved.name,state:'active',digest:saved.digest,owner:saved.owner,beforeCapture:authorize});
        tickets.delete(input.token);
        return {message:'已撤回本次生成的 '+saved.name+'，可在模组回收区恢复。'};
      });
    }
  };
}
