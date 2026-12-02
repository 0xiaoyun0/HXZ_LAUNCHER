import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import yazl from 'yazl';
import {switchWorkspace} from './check-desktop-lite.mjs';
import {checkTrialControls} from './check-assistant-trial-ui.mjs';

const {version}=JSON.parse(await fs.readFile('package.json','utf8'));
const dist=path.resolve(process.env.HXZ3_TEST_DIST||path.join('release',version,'windows-x64'));
const exe=path.join(dist,'幻想镇 3rd.exe');
await fs.access(exe);
const home=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-mod-workbench-')),gameRoot=path.join(home,'game');
const id='本机测试 · 客户端模组',versionDir=path.join(gameRoot,'versions',id),mods=path.join(versionDir,'mods');
const existingFile='renamed-workshop.jar',question='移除 workshop_tools，并生成客户端修复模组，把扳手译作工坊扳手，给 workshop_tools:wrench 追加悬停提示「右击使用」。';
const edit={type:'translation',namespace:'workshop_tools',locale:'zh_cn',key:'item.workshop_tools.wrench',value:'工坊扳手'};
const tooltip={type:'tooltip',item:'workshop_tools:wrench',operation:'append',value:'右击使用'};
const actions=[{kind:'remove',query:'workshop_tools'},{kind:'patch',title:'工坊扳手中文修复',edits:[edit,tooltip]}];
const calls=[];
let rejectPlan=false;
const model=http.createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks));
  calls.push(body);res.setHeader('Content-Type','application/json');
  const isPlugin=body.messages.some(m=>m.role==='user'&&m.content.includes('晨间游戏助手'));
  const result=isPlugin?{answer:'请核对这张卡片的声明和用途。',plugin:{format:'hxz-card-v2',
    manifest:{id:'morning-workbench',version:'1.0.0',apiVersion:2,name:'晨间游戏助手',author:'测试',description:'显示当前实例和时间',permissions:['home.card']},
    card:{title:'晨间游戏助手',body:'本地测试卡片',blocks:[{type:'metric',metric:'instance',label:'目标实例'},{type:'metric',metric:'clock',label:'本地时间'},
      {type:'link',label:'查看游戏库',route:'/library'},{type:'link',label:'前往音乐播放器',route:'/music'}]}}}:
    {answer:'本机模拟方案。可分别核对待移除的模组，以及修复包中的中文翻译。',actions};
  res.end(JSON.stringify({choices:[{message:{content:rejectPlan&&!isPlugin?'不是可执行方案':JSON.stringify(result)}}],usage:{prompt_tokens:24,completion_tokens:9}}));
});
model.listen(0,'127.0.0.1');await once(model,'listening');
const endpoint='http://127.0.0.1:'+model.address().port+'/v1',fakeKey='local-workbench-fixture-key';
async function jar(){
  const archive=new yazl.ZipFile(),parts=[];
  archive.outputStream.on('data',c=>parts.push(c));const done=once(archive.outputStream,'end');
  archive.addBuffer(Buffer.from('modLoader="javafml"\nloaderVersion="[1,)"\nlicense="MIT"\n[[mods]]\nmodId="workshop_tools"\nversion="1.0.2"\ndisplayName="Workshop Tools"'),'META-INF/neoforge.mods.toml');
  archive.addBuffer(Buffer.from('{"item.workshop_tools.wrench":"Workshop wrench"}'),'assets/workshop_tools/lang/en_us.json');
  archive.end();await done;return Buffer.concat(parts);
}
let proc,browser,page;
async function capture(name){
  if(!process.env.HXZ3_TEST_ARTIFACTS)return;
  const output=path.resolve(process.env.HXZ3_TEST_ARTIFACTS);await fs.mkdir(output,{recursive:true});
  await page.screenshot({path:path.join(output,name+'.png')});
}
try{
  await fs.mkdir(mods,{recursive:true});
  const bytes=await jar();const existing=path.join(mods,existingFile);
  await fs.writeFile(existing,bytes);
  await fs.writeFile(path.join(versionDir,id+'.json'),JSON.stringify({id,mainClass:'net.minecraft.client.main.Main',
    patches:[{id:'game',version:'1.21.1'},{id:'neoforge',version:'21.1.250'}]}));
  await fs.writeFile(path.join(versionDir,id+'.jar'),bytes);
  await fs.writeFile(path.join(home,'settings.json'),JSON.stringify({gameRoot,selectedInstance:id,onboardingDone:true,autoReportErrors:false,gameSleep:false}));
  const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  proc=spawn(exe,[],{windowsHide:true,stdio:'ignore',env:{...process.env,HXZ3_HOME:home,HXZ3_QA_INSTANCE:'1',HXZ3_QA_BACKGROUND:'1',
    APPDATA:path.join(home,'roaming'),WEBVIEW2_USER_DATA_FOLDER:path.join(home,'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port+' --remote-debugging-address=127.0.0.1'}});
  for(let n=0;n<160&&!page;n++){
    try{browser??=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:700});page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('tauri.localhost'));}catch{}
    if(!page)await wait(150);
  }
  assert.ok(page,'无法连接临时实例的原生窗口');page.setDefaultTimeout(20000);
  await page.waitForFunction(()=>typeof window.launcher?.invoke==='function');
  const nav=page.getByRole('navigation',{name:'主导航'});
  const workbench=page.getByRole('dialog',{name:'模组助手',exact:true});
  const button=(label)=>workbench.getByRole('button',{name:label,exact:true});
  async function openFull(){
    await nav.getByRole('link',{name:'游戏库',exact:true}).click();
    await page.getByRole('button',{name:'管理 '+id,exact:true}).click();
    await page.getByRole('navigation',{name:'实例操作'}).getByRole('button',{name:'模组',exact:true}).click();
    await page.getByRole('button',{name:'模组助手',exact:true}).click();await workbench.waitFor();
  }
  await openFull();
  await button('设置助手权限').click();
  const setPermission=async(label,key)=>{
    const input=page.getByRole('checkbox',{name:new RegExp(label)});
    assert.equal(await input.isChecked(),false);await input.click();
    await page.waitForFunction(async key=>(await window.launcher.invoke('assistant.status')).value.permissions[key]===true,key);
  };
  await setPermission('允许助手管理实例模组','manageMods');
  await setPermission('允许助手生成客户端修复模组','clientPatches');
  await setPermission('允许编写源码并隔离试验','sourceTrials');
  await setPermission('允许助手编写启动器卡片插件','authorExtensions');
  await page.getByRole('radiogroup',{name:'每次请求的最大输出'}).getByRole('radio',{name:'4096 token'}).check();
  await page.waitForFunction(async()=>(await window.launcher.invoke('assistant.status')).value.limits.maxOutput===4096);
  await page.getByLabel('服务地址',{exact:true}).fill(endpoint);
  await page.getByLabel('模型名称',{exact:true}).fill('local-fixture');
  await page.getByLabel('API 密钥',{exact:true}).fill(fakeKey);
  await page.getByRole('button',{name:'保存配置',exact:true}).click();
  await openFull();await workbench.getByRole('textbox',{name:'希望怎样调整这个实例？'}).fill(question);
  await button('预览发送内容').click();
  const preview=await workbench.getByLabel('将发送的内容').innerText();
  assert.ok(preview.includes('workshop_tools')&&preview.includes(question));
  assert.ok(!preview.includes(home)&&!preview.includes(fakeKey));assert.equal(calls.length,0);
  await button('确认发送').click();await button('移除 workshop_tools').click();
  assert.equal(calls.length,1);assert.equal(calls[0].messages.find(m=>m.role==='user').content,preview);
  await button('放弃这项改动').click();assert.deepEqual(await fs.readFile(existing),bytes);
  await button('移除 workshop_tools').click();await button('确认移除').click();
  await button('撤销这项改动').waitFor();await assert.rejects(fs.access(existing));
  await button('撤销这项改动').click();await button('撤销这项改动').waitFor({state:'hidden'});assert.deepEqual(await fs.readFile(existing),bytes);
  await button('工坊扳手中文修复').click();
  const files=workbench.getByRole('region',{name:'文件预览'});
  await files.getByRole('button',{name:/assets\/workshop_tools\/lang\/zh_cn\.json/}).click();
  assert.match(await files.getByLabel(/文件内容/).innerText(),/工坊扳手/);
  await files.getByRole('button',{name:/TooltipRules\.java$/}).click();
  assert.match(await files.getByLabel(/文件内容/).innerText(),/ItemTooltipEvent/);
  await files.getByRole('button',{name:/tooltip-rules\.json$/}).click();
  const rules=JSON.parse(await files.getByLabel(/文件内容/).innerText());
  assert.ok(rules.some(rule=>rule.item==='workshop_tools:wrench'&&rule.operation==='append'&&rule.value==='右击使用'));
  assert.deepEqual(await fs.readdir(mods),[existingFile]);
  await button('确认安装修复模组').scrollIntoViewIfNeeded();
  await capture('client-patch-preview');
  await button('确认安装修复模组').click();await button('撤销这项改动').waitFor();
  assert.equal((await fs.readdir(mods)).filter(n=>n.endsWith('.jar')).length,2);
  await button('移除 workshop_tools').click();await button('确认移除').click();
  const undos=workbench.getByRole('region',{name:'可撤销的改动'});
  const removed=undos.locator('.assistant-repair-undo').filter({hasText:'移除模组'});
  await removed.getByRole('button').waitFor();assert.equal(await button('撤销这项改动').count(),2);
  await removed.getByRole('button').click();await removed.waitFor({state:'hidden'});
  assert.deepEqual(await fs.readFile(existing),bytes);
  await button('撤销这项改动').click();await button('撤销这项改动').waitFor({state:'hidden'});
  assert.deepEqual((await fs.readdir(mods)).filter(n=>n.endsWith('.jar')),[existingFile]);
  const input=workbench.getByRole('textbox',{name:'希望怎样调整这个实例？'});
  await input.fill('模组方案格式错误时应该怎样处理？');rejectPlan=true;
  await button('预览发送内容').click();await button('确认发送').click();
  await workbench.getByRole('region',{name:'AI 方案'}).waitFor();
  assert.equal(await workbench.getByRole('region',{name:'AI 方案'}).getByRole('button').count(),0);
  assert.equal(calls.length,2);
  await button('关闭').click();await page.getByRole('button',{name:'返回游戏库'}).click();await switchWorkspace(page,true);
  await nav.getByRole('link',{name:'下载',exact:true}).click();await page.getByRole('link',{name:'模组与资源'}).click();
  await page.getByRole('button',{name:'模组助手',exact:true}).click();
  await workbench.getByRole('radio',{name:'按名称查找'}).check();
  await workbench.getByRole('radio',{name:'移除',exact:true}).check();
  await workbench.getByLabel('查找此实例的模组').fill('workshop_tools');await button('查找候选').click();await button('确认移除').click();
  await button('撤销这项改动').waitFor();await button('关闭').click();
  await page.getByRole('button',{name:'模组助手',exact:true}).click();
  await workbench.getByRole('radio',{name:'按名称查找'}).check();
  await workbench.getByRole('radio',{name:'恢复已移除'}).check();
  await workbench.getByLabel('查找已移除的模组').fill('workshop');await button('查找候选').click();await button('确认恢复').click();
  await workbench.getByRole('region',{name:'操作确认'}).waitFor({state:'hidden'});assert.deepEqual(await fs.readFile(existing),bytes);assert.equal(calls.length,2);
  await button('关闭').click();await switchWorkspace(page,false);
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('link',{name:'扩展',exact:true}).click();
  await page.getByRole('button',{name:'请 AI 编写卡片'}).click();
  const author=page.getByRole('dialog',{name:'编写卡片插件'}),ab=name=>author.getByRole('button',{name,exact:true});
  await author.getByRole('textbox').fill('创建晨间游戏助手，显示当前实例与时间，附带游戏库和音乐入口。');
  await ab('预览发送内容').click();assert.equal(calls.length,2);
  const data=await author.getByLabel('将发送的内容').innerText();assert.ok(!data.includes(id)&&!data.includes(fakeKey));
  await ab('确认发送').click();await ab('晨间游戏助手').click();
  const contents=JSON.parse(await author.getByLabel(/文件内容/).textContent());
  assert.equal(contents.manifest.author,'本机 AI 助手');assert.equal(contents.card.blocks.length,4);
  const items=()=>page.evaluate(async()=>(await window.launcher.invoke('plugins.list')).value.items);
  assert.equal((await items()).length,0);
  await ab('放弃安装').click();assert.equal((await items()).length,0);
  await ab('晨间游戏助手').click();await ab('安装并保持停用').click();await ab('返回扩展设置').click();
  assert.equal((await items())[0].enabled,false);
  const row=page.locator('.setting-line').filter({hasText:'晨间游戏助手'});
  await row.getByRole('button',{name:'启用',exact:true}).click();await page.getByRole('button',{name:'允许在首页显示'}).click();
  await nav.getByRole('link',{name:'游戏',exact:true}).click();
  const card=page.locator('.player-card-content').filter({hasText:'本地测试卡片'});await card.waitFor();
  assert.match(await card.innerText(),/目标实例/);assert.ok((await card.innerText()).includes(id));assert.match(await card.locator('time').innerText(),/\d{1,2}:\d{2}/);
  assert.ok(await card.getByRole('button',{name:'前往音乐播放器'}).isDisabled());await card.getByRole('link',{name:'查看游戏库'}).click();
  assert.equal(new URL(page.url()).hash,'#/library');assert.equal(calls.length,3);
  await checkTrialControls(page,id,capture);
  console.log('Windows 原生模组助手、AI 卡片生成、停用安装、启用后多块首页及原生隔离试验显示流程通过。试验阶段/安装回执使用本机 UI 夹具。');
}catch(e){
  if(page){await capture('mod-workbench-failure').catch(()=>{});console.error(await page.locator('body').innerText().then(s=>s.slice(-1600)).catch(()=>''));}
  throw e;
}finally{
  await page?.evaluate(()=>window.launcher.invoke('window.control',{action:'close'})).catch(()=>{});
  await browser?.close().catch(()=>{});if(proc&&proc.exitCode===null){proc.kill();await Promise.race([once(proc,'exit'),wait(3000)]);}
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:400});
}
