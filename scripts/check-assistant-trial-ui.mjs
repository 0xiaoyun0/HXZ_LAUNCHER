import assert from 'node:assert/strict';

// Run inside the temporary WebView only. Engine/VM tests separately exercise
// real compilation and boot. Here every phase is deterministic, including
// inconclusive baselines, UI cancellation and an offline test identity.
export async function checkTrialControls(page,id,capture){
  await page.addInitScript(({id})=>{
    let bridge;
    const listeners=new Set(),ticket='test-only-source',stamp=Date.now();
    const reply={kind:'sourcePatch',title:'修复本次渲染异常',planToken:'test-only-draft'};
    const fixture=window.trialFixture={calls:[],outcome:'inconclusive',running:false,
      crash(){for(const fn of listeners)fn({type:'game-crash',report:{id,created:stamp,code:1,summary:'测试渲染异常',issue:{code:'game-crash',title:'游戏异常退出',message:'测试错误'},dependencies:[]}});}};
    function result(phase){
      const passed=phase==='passed',running=phase==='running';
      return {phase,message:running?'正在启动基线实例':passed?'复现目标崩溃后，候选实例到达相同检查点。':'基线未复现目标崩溃。',
        steps:[{label:'编译源码',status:'passed',detail:'JDK 21'},{label:'基线复现',status:running?'running':passed?'passed':'failed'},
          {label:'带补丁试启动',status:passed?'passed':'skipped'}],...(passed&&{installToken:'verified-test-only'})};
    }
    Object.defineProperty(window,'launcher',{configurable:true,get:()=>bridge,set:native=>{
      bridge={...native,subscribe(fn){listeners.add(fn);const dispose=native.subscribe(fn);return ()=>{listeners.delete(fn);dispose?.();};},
        async invoke(a,b={}){
          if(a==='state'){
            const out=await native.invoke(a,b);if(!out.ok||sessionStorage.getItem('trial-role')==='guest')return out;
            const acc={id:'trial-ui-role',name:'本地验证角色',uuid:'abc123',authenticated:true};
            return {...out,value:{...out.value,accounts:[acc],settings:{...out.value.settings,selectedAccount:acc.id}}};
          }
          const wrapped=value=>({ok:true,value});
          if(a==='assistant.status')return wrapped({hasKey:true,permissions:{logs:true,autoCrash:true,autoCrashLogs:true,sourceTrials:true},limits:{dailyAuto:1,maxOutput:4096}});
          if(a.startsWith('assistant.'))fixture.calls.push(a);
          if(a==='assistant.autoCrash')return wrapped({status:'done',answer:'已准备源码草稿。',usage:{calls:1},actions:[reply]});
          if(a==='assistant.preview'){
            if(b.trialToken!==ticket||b.created!==stamp||!b.includeCrash)throw Error('改稿缺少本次试验或崩溃凭据');
            return wrapped({ticket:'revision',endpoint:'http://127.0.0.1',model:'本地夹具',text:'基线未复现目标异常。'});
          }
          if(a==='assistant.ask')return wrapped({answer:'修改后仍须重新试验。',actions:[reply],usage:{calls:1}});
          if(a==='assistant.mods.options')return wrapped({message:'查看生成的客户端源码',options:[{token:ticket,title:'渲染修复',detail:'NeoForge 1.21.1',
            files:[{path:'town/hxz/repair/fixture_test/ClientRepair.java',content:'// 仅用以验证界面显示的 Java 草稿'}]}]});
          if(a==='assistant.trial.start'){fixture.running=true;return wrapped(result('running'));}
          if(a==='assistant.trial.status'){const r=result(fixture.outcome);fixture.running=r.phase==='running';return wrapped(r);}
          if(a==='assistant.trial.cancel'){fixture.running=false;return wrapped(result('cancelled'));}
          if(a==='assistant.mods.apply'){
            if(b.token!=='verified-test-only')throw Error('界面提交了未验证的票据');
            return wrapped({message:'模拟安装回执，未写入实例。'});
          }
          return native.invoke(a,b);
        }};
    }});
  },{id});
  await page.reload();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  const trigger=async()=>{
    await page.getByRole('navigation',{name:'主导航'}).waitFor();
    await page.waitForFunction(()=>typeof window.launcher?.invoke==='function');
    await page.evaluate(()=>window.trialFixture.crash());
    await page.getByRole('button',{name:'查看修复源码',exact:true}).click();
  };
  const box=page.getByRole('dialog',{name:'模组助手',exact:true}),button=name=>box.getByRole('button',{name,exact:true});
  const trial=box.getByRole('region',{name:'隔离试验'}),install=button('确认安装已验证补丁');
  const actions=()=>page.evaluate(()=>window.trialFixture.calls);
  await trigger();await button('开始隔离试验').waitFor();
  assert.ok(!(await actions()).includes('assistant.ask'));assert.equal(await install.count(),0);
  await button('开始隔离试验').click();await trial.getByText('尚未验证修复有效').waitFor();assert.equal(await install.count(),0);
  await capture('source-trial-inconclusive');
  await button('根据试验结果改稿').click();await box.getByLabel('将发送的内容').waitFor();
  assert.equal((await actions()).filter(a=>a==='assistant.ask').length,0);
  await button('确认发送').click();await button('修复本次渲染异常').click();assert.equal(await install.count(),0);
  await page.evaluate(()=>window.trialFixture.outcome='running');
  await button('开始隔离试验').click();await button('取消试验').click();await trial.getByText('已取消试验').waitFor();assert.equal(await install.count(),0);
  await button('放弃这项改动').click();await button('修复本次渲染异常').click();
  await page.evaluate(()=>window.trialFixture.outcome='passed');
  await button('开始隔离试验').click();await install.waitFor();
  assert.match(await trial.innerText(),/普通客户端模组的文件和网络权限/);
  assert.equal((await actions()).filter(a=>a==='assistant.mods.apply').length,0);
  await install.click();await box.getByText('模拟安装回执，未写入实例。').waitFor();
  assert.equal((await actions()).filter(a=>a==='assistant.mods.apply').length,1);
  await button('关闭').click();await page.evaluate(()=>sessionStorage.setItem('trial-role','guest'));await page.reload();
  await trigger();await button('开始隔离试验').waitFor();assert.ok(await button('开始隔离试验').isDisabled());
  assert.equal((await actions()).filter(a=>a==='assistant.trial.start').length,0);
  await cdp.detach();
}
