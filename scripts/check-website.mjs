import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {chromium} from 'playwright-core';
import pkg from '../package.json' with {type:'json'};

const data=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-website-'));
const server=spawn(process.execPath,['apps/website/server/index.mjs'],{
  windowsHide:true,stdio:['ignore','pipe','inherit'],
  env:{...process.env,PORT:'0',HOST:'127.0.0.1',HXZ_NEXT_WEB_DATA:data}
});
const exited=once(server,'exit');
let browser;
try {
  const lines=createInterface({input:server.stdout});
  const [line]=await Promise.race([
    once(lines,'line',{signal:AbortSignal.timeout(20000)}),
    exited.then(([code])=>{throw Error('官网启动失败 '+code);})
  ]);
  const origin=new URL(line.match(/http:\/\/127\.0\.0\.1:\d+/)[0]).origin;
  const health=await fetch(origin+'/health');
  assert.equal((await health.json()).version,pkg.version);
  browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage();
  await page.route('**/api/community/**',route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"暂时离线"}'}));
  for(const width of [360,1280]){
    await page.setViewportSize({width,height:760});
    for(const route of ['/','/worlds/','/worlds/survival/','/worlds/mod-1/','/worlds/mod-2/','/guide/','/community/','/downloads/','/admin/']){
      const response=await page.goto(origin+route);
      assert.equal(response.status(),200,route);
      await page.locator('h1').first().waitFor();
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=1,route+' width '+width+' overflows by '+overflow);
    }
  }
  const credentials=await fs.readFile(path.join(data,'首次登录.txt'),'utf8');
  await page.locator('input[type=password]').fill(credentials.match(/初始密码：([^\r\n]+)/)[1]);
  await page.locator('form button[type=submit],form button').first().click();
  const trigger=page.getByRole('button',{name:'发布更改'});
  await trigger.waitFor();
  await page.setViewportSize({width:360,height:320});
  await trigger.click();
  const dialog=page.getByRole('dialog',{name:'发布到官网？'});
  await dialog.waitFor();
  assert.ok(await dialog.evaluate(el=>el.matches(':modal')&&el.contains(document.activeElement)));
  const bounds=await dialog.boundingBox();
  assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=361&&bounds.y+bounds.height<=321);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.ok(await trigger.evaluate(el=>el===document.activeElement));
  await trigger.click();
  await page.route('**/api/admin/publish',route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"发布暂时不可用"}'}));
  await dialog.getByRole('button',{name:'确认发布'}).click();
  await dialog.getByRole('alert').filter({hasText:'发布暂时不可用'}).waitFor();
  await page.unroute('**/api/admin/publish');
  await dialog.getByRole('button',{name:'确认发布'}).click();
  await dialog.waitFor({state:'hidden'});
  console.log('官网 9 个入口通过窄屏及桌面检查。临时管理员完成发布弹窗的取消、失败提示和重试。');
} finally {
  await browser?.close();
  if(server.exitCode===null)server.kill();
  await exited;
  await fs.rm(data,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}

