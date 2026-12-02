import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {prepareLaunch} from '../core/minecraft.mjs';
import {windowsJavaPaths} from '../core/java-windows-paths.mjs';

const exec=promisify(execFile);
test('Java 17 opens Unicode instances, native directories and external classpath JARs through independent launch sessions',{skip:process.platform!=='win32'},async t=>{
  const jdk=process.env.JAVA_HOME_17_X64||path.join(process.env.ProgramFiles||'C:/Program Files','Java','jdk-17');
  const java=path.join(jdk,'bin/java.exe');
  if(!await fs.stat(java).then(s=>s.isFile(),()=>false)){t.skip('JDK 17 is not installed');return;}
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-jvm-test-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const tool=(binary,args,cwd=temp)=>exec(path.join(jdk,'bin',binary+'.exe'),args,{cwd,windowsHide:true});
  await fs.writeFile(path.join(temp,'AccountAgent.java'),'public class AccountAgent {public static void premain(String server){System.setProperty("agent.ready",server);}}');
  await fs.writeFile(path.join(temp,'MANIFEST.MF'),'Premain-Class: AccountAgent\r\n\r\n');
  await fs.writeFile(path.join(temp,'Helper.java'),'public class Helper {static String value(){return "verified";}}');
  await fs.writeFile(path.join(temp,'PathProbe.java'),`import java.nio.file.*;
    public class PathProbe {
      public static void main(String[] args) throws Exception {
        var game=Path.of(args[0]); var assets=Path.of(args[1]); var natives=Path.of(System.getProperty("java.library.path"));
        if(!"https://skin.test/api".equals(System.getProperty("agent.ready"))) throw new AssertionError("agent");
        if(!Files.isSameFile(game,Path.of(".")) || !Files.isDirectory(natives) || !Files.exists(assets.resolve("ready"))) throw new AssertionError("paths");
        Files.writeString(game.resolve("played.txt"),Helper.value());
        System.out.println("READY");
        if(Boolean.getBoolean("hold"))Thread.sleep(60000);
      }
    }`);
  await tool('javac',['Helper.java','PathProbe.java','AccountAgent.java']);
  await tool('jar',['cfm','agent.jar','MANIFEST.MF','AccountAgent.class']);
  await tool('jar',['cf','helper.jar','Helper.class']);
  await tool('jar',['cf','game.jar','PathProbe.class']);
  async function prepare(root,id,external){
    const instance=path.join(root,'versions',id),assets=path.join(root,'assets'),lib=path.join(root,'libraries/example');
    await fs.mkdir(instance,{recursive:true});await fs.mkdir(assets,{recursive:true});
    await fs.mkdir(path.dirname(lib),{recursive:true});
    if(external){
      await fs.mkdir(external);await fs.symlink(external,lib,'junction');
    }else await fs.mkdir(lib);
    await fs.copyFile(path.join(temp,'helper.jar'),path.join(lib,'helper.jar'));
    await fs.copyFile(path.join(temp,'game.jar'),path.join(instance,id+'.jar'));
    await fs.writeFile(path.join(assets,'ready'),'ready');
    await fs.writeFile(path.join(instance,id+'.json'),JSON.stringify({
      id,javaVersion:{majorVersion:17},mainClass:'PathProbe',libraries:[{name:'example:test:1',downloads:{artifact:{path:'example/helper.jar',url:''}}}],
      arguments:{game:['${game_directory}','${assets_root}']}
    }));
    return prepareLaunch({root,id,java,settings:{memoryMB:512},account:{name:'fixture',uuid:'fixture',accessToken:'fixture'},
      authAgent:path.join(temp,'agent.jar'),authServer:'https://skin.test/api'});
  }
  const asciiRoot=path.join(temp,'ordinary'),plain=await prepare(asciiRoot,'instance');
  const simple=await windowsJavaPaths(plain,asciiRoot);
  assert.equal(simple.cwd,plain.cwd);assert.equal(simple.args,plain.args);
  assert.match((await exec(java,simple.args,{cwd:simple.cwd})).stdout,/READY/);await simple.close();
  const chineseRoot=path.join(temp,'游戏'),chinese=await prepare(chineseRoot,'实例');
  const chineseWorks=await exec(java,chinese.args,{cwd:chinese.cwd}).then(()=>true,()=>false);
  const chineseView=await windowsJavaPaths(chinese,chineseRoot);
  if(chineseWorks){assert.equal(chineseView.cwd,chinese.cwd);assert.equal(chineseView.args,chinese.args);}
  try{assert.match((await exec(java,chineseView.args,{cwd:chineseView.cwd})).stdout,/READY/);}finally{await chineseView.close();}

  const root=path.join(temp,'游戏🪴'),command=await prepare(root,'实例🪐',path.join(temp,'单独的库🦊'));
  const raw=await exec(java,command.args,{cwd:command.cwd}).then(()=>true,()=>false);
  const [first,second]=await Promise.all([windowsJavaPaths(command,root),windowsJavaPaths(command,root)]);
  t.after(()=>Promise.all([first.close(),second.close()]));
  if(!raw){assert.notEqual(first.cwd,command.cwd);assert.notEqual(first.cwd,second.cwd);}
  await first.close();
  if(!raw)assert.equal(await fs.lstat(first.cwd).catch(()=>null),null);
  const game=spawn(java,['-Dhold=true',...second.args],{cwd:second.cwd,windowsHide:true});
  t.after(()=>game.kill());const exited=once(game,'close');
  const started=await Promise.race([once(game.stdout,'data').then(([bytes])=>String(bytes)),exited.then(()=> 'exited')]);
  assert.match(started,/READY/);
  assert.equal(await fs.readFile(path.join(command.cwd,'played.txt'),'utf8'),'verified');
  game.kill();await exited;
  if(!raw){
    // A transient obstruction must not cause recursive removal of unrelated files.
    const tempView=path.dirname(second.cwd),sentinel=path.join(tempView,'keep.txt');
    await fs.writeFile(sentinel,'preserve');
    await second.close();assert.equal(await fs.readFile(sentinel,'utf8'),'preserve');
    await fs.unlink(sentinel);
    // A new worker has no pending-cleanup state in memory.
    const restarted=await import('../core/java-windows-paths.mjs?restarted');
    await (await restarted.windowsJavaPaths(command,root)).close();
    assert.equal(await fs.lstat(tempView).catch(()=>null),null);
  }else await second.close();
  const controller=new AbortController();
  const preparing=windowsJavaPaths(command,root,{signal:controller.signal});controller.abort();
  await assert.rejects(preparing,{name:'AbortError'});
  assert.ok((await fs.stat(path.join(command.cwd,'实例🪐.jar'))).isFile());
});
