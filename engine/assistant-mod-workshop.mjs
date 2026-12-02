import {requireModPermission,validModQuery} from './assistant-mod-planner.mjs';

// The WebView carries opaque tickets. Only the issuing engine can apply them.
export function createModWorkshop({assistant,mods,patches,trials}){
  async function options(input){
    const {id,planToken,intent:direct}=input||{};
    if(typeof id!=='string'||!id||Boolean(planToken)===Boolean(direct))throw Error('请选择一个实例和一项操作');
    let intent;
    if(planToken){
      intent=await assistant.resolveModPlan(id,planToken);
    }else{
      if(!['add','remove','restore'].includes(direct?.kind)||Object.keys(direct).some(k=>!['kind','query'].includes(k))||
        !(validModQuery(direct.query)||(direct.kind==='restore'&&direct.query==='')))throw Error('请按模组名称或项目 ID 查找');
      intent=direct;
    }
    await authorize(intent.kind);
    const patch=intent.kind==='patch',source=intent.kind==='sourcePatch';
    const choices=await (source?trials.preview:patch?patches.preview:mods.options)({id,intent});
    // A plan may have expired, or the user may have changed the workspace while searching.
    if(planToken)await assistant.resolveModPlan(id,planToken);
    await authorize(intent.kind);
    return {...choices,options:choices.options.map(choice=>({...choice,token:source?choice.token:(patch?'p:':'m:')+choice.token}))};
  }
  function route(input,method){
    const {id,token}=input||{};
    if(typeof id!=='string'||typeof token!=='string'||!/^([mps]):[\w-]{1,100}$/.test(token))throw Error('请先预览并选择具体文件');
    const patch=token.startsWith('p:'),source=token.startsWith('s:'),engine=source?trials:patch?patches:mods;
    return authorize(source?'sourcePatch':patch?'patch':'manage').then(()=>engine[method]({id,token:token.slice(2)})).then(result=>
      result.undoToken?{...result,undoToken:token.slice(0,2)+result.undoToken}:result);
  }
  async function authorize(kind){requireModPermission(await assistant.permissions(),kind);}
  return {options,apply:input=>route(input,'apply'),undo:input=>route(input,'undo')};
}
