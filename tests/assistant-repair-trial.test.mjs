import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildTrialBox} from '../scripts/build-trial-box.mjs';
import {crashFingerprint,compareTrials,sameCrash} from '../engine/repair-trial-probe.mjs';
import {runTrialJvm} from '../engine/assistant-repair-trial.mjs';
import {trialJdk,snapshotTrialJdk} from '../engine/repair-trial-inputs.mjs';
import {clientEntrypoints} from '../engine/repair-trial-class.mjs';

const text='java.lang.IllegalStateException: Tooltip fixture failed\n\tat TRANSFORMER/fixture@1/town.fixture.Fault.tick(Fault.java:11)';
test('evidence ties the specific cause to its frame and requires an independently observed window, stable title and clean exit',()=>{
  const fingerprint=crashFingerprint({summary:text.split('\n')[0],reports:[{path:'crash-a.txt',content:text}]});
  assert.equal(fingerprint.frame,'town.fixture.Fault.tick');
  const baseline={code:1,crashText:text},candidate={code:0,crashText:'',window:true,title:true};
  assert.equal(compareTrials(fingerprint,baseline,candidate).phase,'passed');
  for(const probe of [{window:false},{title:false},{code:1},{crashText:'other failure'}])
    assert.equal(compareTrials(fingerprint,baseline,{...candidate,...probe}).phase,'inconclusive');
  assert.equal(compareTrials(fingerprint,{...baseline,code:0},candidate).phase,'inconclusive');
  assert.equal(compareTrials(fingerprint,baseline,{...candidate,crashText:text}).phase,'failed');
  assert.equal(crashFingerprint({summary:'java.lang.NullPointerException'}),null);
  assert.equal(sameCrash(fingerprint,text.replace('Tooltip fixture failed','Something else')),false);
  assert.equal(sameCrash(fingerprint,text.replace('\n','\nCaused by: java.lang.AssertionError\n')),false);
});

test('Windows broker denies private files, inherited secrets, loopback and child processes, and cancels a running JVM',
  {skip:process.platform!=='win32',timeout:90000},async t=>{
    let jdk;try{jdk=await trialJdk();}catch{jdk=process.env.JAVA_HOME_21_X64||process.env.JAVA_HOME;}
    if(!jdk){t.skip('JDK required for the OS integration fixture');return;}
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-repair-')),build=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-broker-test-'));
    t.after(async()=>{for(const p of [root,build])await fs.rm(p,{recursive:true,force:true,maxRetries:4,retryDelay:100});});
    const broker=await buildTrialBox(build);await promisify(execFile)(broker,['private-root',root],{windowsHide:true});
    const inputs=path.join(root,'inputs'),writable=path.join(root,'work'),controls=path.join(root,'control');
    await Promise.all([inputs,path.join(writable,'tmp'),controls].map(p=>fs.mkdir(p,{recursive:true})));
    const secret=path.join(controls,'private.txt');await fs.writeFile(secret,'isolated');
    const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
    const java=`import java.net.*; import java.nio.file.*; import java.io.*;
public class Guard {
 public static void main(String[] args)throws Exception {
  if(args.length==0){Thread.sleep(30000);return;}
  if(System.getenv("HXZ_TRIAL_PRIVATE_TEST")!=null)throw new Error("inherited environment");
  try {Files.readString(Path.of(args[0]));throw new Error("read private file");} catch(AccessDeniedException expected) {}
  try {Files.writeString(Path.of(args[0]),"changed");throw new Error("wrote private file");} catch(AccessDeniedException expected) {}
  try(Socket s=new Socket()){s.connect(new InetSocketAddress("127.0.0.1",Integer.parseInt(args[1])),1100);throw new Error("loopback available");}catch(IOException expected){}
  try {new ProcessBuilder("cmd.exe","/c","exit").start();throw new Error("child available");}catch(IOException expected){}
  Files.writeString(Path.of("writable-test"),"ok"); System.out.println("TRIAL_ISOLATION_OK");
 }
}`;
    await fs.writeFile(path.join(inputs,'Guard.java'),java);
    await promisify(execFile)(path.join(jdk,'bin','javac.exe'),[path.join(inputs,'Guard.java')],{windowsHide:true});
    const previous=process.env.HXZ_TRIAL_PRIVATE_TEST;process.env.HXZ_TRIAL_PRIVATE_TEST='must not enter JVM';
    t.after(()=>{if(previous===undefined)delete process.env.HXZ_TRIAL_PRIVATE_TEST;else process.env.HXZ_TRIAL_PRIVATE_TEST=previous;});
    const image=await snapshotTrialJdk(jdk,inputs);
    const common={broker,inputs,writable,controls,jdk:image,tool:'java',cwd:writable,seconds:30};
    const r=await runTrialJvm({...common,args:['-cp',inputs,'Guard',secret,String(server.address().port)]});
    assert.equal(r.code,0,r.early);assert.match(r.tail,/TRIAL_ISOLATION_OK/);
    assert.equal(await fs.readFile(secret,'utf8'),'isolated');assert.equal(await fs.readFile(path.join(writable,'writable-test'),'utf8'),'ok');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),1800);
    try{await assert.rejects(runTrialJvm({...common,args:['-cp',inputs,'Guard'],signal:controller.signal}),{name:'AbortError'});}
    finally{clearTimeout(timer);}
});

test('compiled entrypoints and independent auto-subscribers must be physical-client-only',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-trial-classes-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const files=[];
  async function source(name,body){
    const f=path.join(root,...name.split('.'))+'.java';
    await fs.mkdir(path.dirname(f),{recursive:true});
    await fs.writeFile(f,'package '+name.slice(0,name.lastIndexOf('.'))+'; '+body);
    files.push(f);
  }
  const common='net.neoforged.fml.common.',dist='net.neoforged.api.distmarker.Dist';
  const pre='import '+dist+'; import java.lang.annotation.*; @Retention(RetentionPolicy.RUNTIME) ';
  await source(dist,'public enum Dist {CLIENT,DEDICATED_SERVER}');
  await source(common+'Mod',pre+'public @interface Mod {String value(); Dist[] dist() default {Dist.CLIENT,Dist.DEDICATED_SERVER};}');
  await source(common+'EventBusSubscriber',pre+'public @interface EventBusSubscriber {String modid(); Dist[] value() default {Dist.CLIENT,Dist.DEDICATED_SERVER};}');
  const annotations={ClientRepair:'@Mod(value="hxzfix_qa",dist=Dist.CLIENT)',Both:'@Mod("hxzfix_qa")',Wrong:'@Mod(value="other",dist=Dist.CLIENT)',
    Hidden:'@EventBusSubscriber(modid="hxzfix_qa")',Good:'@EventBusSubscriber(modid="hxzfix_qa",value=Dist.CLIENT)',Plain:''};
  for(const [name,annotation] of Object.entries(annotations))await source('qa.'+name,'import '+common+'*;import '+dist+';'+annotation+' public class '+name+' {}');
  const compiler=process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin',process.platform==='win32'?'javac.exe':'javac'):'javac';
  await promisify(execFile)(compiler,['-proc:none','-d',root,...files],{windowsHide:true});
  for(const [name,valid] of Object.entries({ClientRepair:true,Both:false,Wrong:false,Hidden:false,Good:true,Plain:true})){
    const bytes=await fs.readFile(path.join(root,'qa',name+'.class'));
    const check=()=>clientEntrypoints(bytes,'hxzfix_qa',!['Good','Hidden','Plain'].includes(name));
    if(valid)assert.doesNotThrow(check);else assert.throws(check);
  }
});
