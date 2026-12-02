const simpleName=/^[A-Z][A-Za-z0-9_]{0,79}$/;
const reserved=/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
export const sourceInstructions=[
  '如果证据指向客户端问题，可以为这次崩溃独立编写 Java 源码，无需套用已有资源修复。请根据实际异常和已安装依赖解释因果关系。服务端错误或无法判断时，给出进一步排查方法，actions 返回空数组。',
  '源码方案格式 {"kind":"sourcePatch","title":"名称","slug":"英文标识","files":[{"path":"town/hxz/repair/<slug>/ClientRepair.java","content":"完整 Java 源码"}],"mixins":[]}。slug 用小写字母开头，2 至 31 个小写字母、数字或下划线。',
  '目标 Minecraft 1.21.1 NeoForge、Java 21、官方 Mojang 命名。入口类 town.hxz.repair.<slug>.ClientRepair 标注 @Mod(value="hxzfix_<slug>",dist=Dist.CLIENT)。可以自定义客户端事件、算法、辅助类。Mixin 位于同包的 .mixin 子包，只在 mixins 数组列短类名。编译和启动命令由启动器负责。返回可编译的完整文件。'
].join('\n');

export function sourceProject(value){
  if(!value||value.kind!=='sourcePatch'||Object.keys(value).some(k=>!['kind','title','slug','files','mixins'].includes(k))||
    typeof value.title!=='string'||!value.title.trim()||value.title.length>70||/[\x00-\x1f]/.test(value.title)||
    typeof value.slug!=='string'||!/^[a-z][a-z0-9_]{1,30}$/.test(value.slug)||reserved.test(value.slug)||
    !Array.isArray(value.files)||value.files.length<1||value.files.length>24||!Array.isArray(value.mixins)||value.mixins.length>8)
    throw Error('源码方案缺少有效的项目名称、Java 文件或客户端入口');
  const root='town/hxz/repair/'+value.slug+'/',names=new Set();
  let size=0;
  for(const file of value.files){
    if(!file||Object.keys(file).sort().join(',')!=='content,path'||typeof file.path!=='string'||!file.path.startsWith(root)||
      file.path.length>180||! /^(?:[A-Za-z][A-Za-z0-9_]*\/)*[A-Za-z][A-Za-z0-9_]*\.java$/.test(file.path)||
      file.path.slice(0,-5).split('/').some(n=>reserved.test(n))||names.has(file.path.toLowerCase())||
      typeof file.content!=='string'||!file.content.trim()||file.content.includes('\0'))throw Error('源码方案包含无效或重名的 Java 文件');
    size+=Buffer.byteLength(file.content);names.add(file.path.toLowerCase());
  }
  if(size>96000||!value.files.some(f=>f.path===root+'ClientRepair.java')||new Set(value.mixins).size!==value.mixins.length||
    value.mixins.some(name=>typeof name!=='string'||!simpleName.test(name)||!value.files.some(f=>f.path===root+'mixin/'+name+'.java')))
    throw Error('源码不完整或超出单次试验的大小限制');
  return {kind:'sourcePatch',title:value.title.trim(),slug:value.slug,files:value.files,mixins:value.mixins};
}
