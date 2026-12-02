import {randomUUID} from 'node:crypto';
import {validateCard} from '../server/shared/card-plugin.mjs';
import {questionText} from './assistant-facts.mjs';

const instructions=[
  '你为玩家创作幻想镇启动器插件。将本次想法写成实际可安装的 API 2 展示卡片。只返回 JSON {"answer":"简短说明","plugin":{...}}。需求不适用时 plugin 为 null，说明原因。',
  'plugin 为 {"format":"hxz-card-v2","manifest":{"apiVersion":2,"id":"小写英文及连字符","name":"名称","version":"1.0.0","author":"本机 AI 助手","description":"用途","permissions":["home.card"]},"card":{"title":"标题","body":"正文","blocks":[]}}。',
  '可组合最多12个内容块：{"type":"text","text":"正文"}，{"type":"metric","metric":"clock 或 instance","label":"名称"}，{"type":"link","label":"按钮","route":"页面"}。页面包括 /、/library、/workshop/install、/community、/community/forum、/community/blueprints、/multiplayer、/guild、/arcade、/music、/linking、/account/backpack、/settings。'
].join('\n');

export function createPluginAuthor({now=Date.now}={}){
  const drafts=new Map(),confirmations=new Map();
  function allowed(perms){if(!perms.authorExtensions)throw Error('请在设置中允许 AI 编写启动器插件');}
  function remember(map,value){
    for(const [k,v] of map)if(v.until<=now())map.delete(k);
    if(map.size>=16)map.delete(map.keys().next().value);
    const token=randomUUID();map.set(token,{...value,until:now()+600000});return token;
  }
  function get(map,key){
    const draft=map.get(key);
    if(!draft||draft.until<=now())throw Error('插件预览已过期，请重新生成');
    return draft;
  }
  return {
    prepare(input,perms){
      allowed(perms);
      const question=questionText(input.question);
      if(!question)throw Error('请描述希望插件出现在首页时可以做什么');
      if(input.pages?.length||input.logAccess?.length)throw Error('创作启动器卡片只发送本次需求');
      return {facts:'希望制作的启动器插件\n'+question,instructions};
    },
    finish(result,perms){
      allowed(perms);
      try{
        const packet=JSON.parse(result.answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1'));
        if(!packet||typeof packet.answer!=='string'||!packet.answer.trim())throw Error();
        if(packet.plugin===null)return {...result,answer:packet.answer,actions:[]};
        const proposed=validateCard(packet.plugin);
        const card=validateCard({...proposed.bundle,manifest:{...proposed.manifest,author:'本机 AI 助手'}});
        return {...result,answer:packet.answer,actions:[{kind:'plugin',title:card.manifest.name,planToken:remember(drafts,{card})}]};
      }catch{return {...result,answer:'插件未通过 API 2 校验。可缩小本次需求，或在 AI 设置中提高回复上限后重试。',actions:[]};}
    },
    preview({planToken},perms){
      allowed(perms);const {card}=get(drafts,planToken);
      return {title:card.manifest.name,author:card.manifest.author,description:card.manifest.description,
        permissions:card.manifest.permissions,files:[{path:card.manifest.id+'.hxzplugin',content:JSON.stringify(card.bundle,null,2)}],
        token:remember(confirmations,{card})};
    },
    async install({token},authorize,save){
      allowed(await authorize());const {card}=get(confirmations,token);
      await save(card.bundle,async()=>{allowed(await authorize());get(confirmations,token);});
      confirmations.delete(token);return {message:'已安装「'+card.manifest.name+'」。可在玩家卡片中核对权限并启用。'};
    },
    clear(){drafts.clear();confirmations.clear();}
  };
}
