// Opt-in acceptance with a previously launched, local NeoForge 1.21.1 client.
// Usage: node scripts/check-source-trial-game.mjs <game root> <installed instance id>
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {buildTrialBox} from './build-trial-box.mjs';
import {readVersion,allowed,maven} from '../packages/engine/core/minecraft.mjs';
import {inside} from '../packages/engine/core/io.mjs';
import {nativeArtifactAllowed} from '../packages/engine/core/platform.mjs';
import {argfile,trialJdk} from '../engine/repair-trial-inputs.mjs';
import {runIsolatedSourceTrial} from '../engine/assistant-repair-trial.mjs';
import {build} from 'esbuild';

const [gameRoot,id]=process.argv.slice(2);
if(!gameRoot||!id)throw new Error('需要指定 NeoForge 1.21.1 的游戏根目录和已安装实例 ID。');
const metadata=await readVersion(gameRoot,id),args=metadata.arguments?.game||[];
const neo=args[args.indexOf('--fml.neoForgeVersion')+1],form=args[args.indexOf('--fml.neoFormVersion')+1];
if(![neo,form].every(v=>typeof v==='string'&&/^[\w.+-]+$/.test(v)))throw Error('实例加载器不适用');
const root=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-game-trial-qa-')),jdk=await trialJdk();
try{
  const workerFolder=process.argv[4];
  const broker=workerFolder?undefined:await buildTrialBox(root);
  const lib=relative=>inside(gameRoot,'libraries/'+relative);
  const prefix='net/neoforged/neoforge/'+neo+'/neoforge-'+neo+'-';
  const libs=[lib(prefix+'client.jar'),lib(prefix+'universal.jar'),lib('net/minecraft/client/1.21.1-'+form+'/client-1.21.1-'+form+'-srg.jar'),
    ...metadata.libraries.filter(l=>allowed(l.rules,{},'x64')&&nativeArtifactAllowed(l,'x64')&&(!l.downloads||l.downloads.artifact))
      .map(l=>lib(l.downloads?.artifact?.path||maven(l.name)))];
  const source=`package town.fixture;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.TitleScreen;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.fml.common.*;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.neoforge.client.event.ClientTickEvent;
@Mod(value="hxz_qa_fixture",dist=Dist.CLIENT)
@EventBusSubscriber(modid="hxz_qa_fixture",value=Dist.CLIENT)
public class TitleFailure {
  @SubscribeEvent public static void tick(ClientTickEvent.Post e){
    Minecraft game=Minecraft.getInstance();
    if(game.screen instanceof TitleScreen && game.getOverlay()==null && !Boolean.getBoolean("hxz.qa.fixed"))
        throw new IllegalStateException("HXZ QA fault at title fixture");
  }
}`;
  const classes=path.join(root,'classes'),mods=path.join(root,'mods'),src=path.join(root,'TitleFailure.java');
  await Promise.all([fs.mkdir(classes),fs.mkdir(mods),fs.writeFile(src,source)]);
  const compile=path.join(root,'compiler.args');
  await fs.writeFile(compile,argfile(['-proc:none','-cp',libs.join(';'),'-d',classes,src]));
  // Only the hand-written QA fault is compiled here. Candidate compilation and
  // both game processes go through the same AppContainer used by the launcher.
  await promisify(execFile)(path.join(jdk,'bin','javac.exe'),['@'+compile],{windowsHide:true});
  const fixture=new yazl.ZipFile(),fixtureBytes=buffer(fixture.outputStream);
  fixture.addBuffer(await fs.readFile(path.join(classes,'town/fixture/TitleFailure.class')),'town/fixture/TitleFailure.class');
  fixture.addBuffer(Buffer.from('modLoader="javafml"\nloaderVersion="[4,5)"\nlicense="test"\n[[mods]]\nmodId="hxz_qa_fixture"\nversion="1"\n'),'META-INF/neoforge.mods.toml');
  fixture.end();await fs.writeFile(path.join(mods,'fixture.jar'),await fixtureBytes);
  const java='package town.hxz.repair.titlefix; import net.neoforged.fml.common.Mod; import net.neoforged.api.distmarker.Dist; @Mod(value="hxzfix_titlefix",dist=Dist.CLIENT) public class ClientRepair {public ClientRepair(){System.setProperty("hxz.qa.fixed","true");}}';
  const request={gameRoot,id,cwd:root,metadata,slug:'titlefix',title:'QA title fix',
    files:[{path:'town/hxz/repair/titlefix/ClientRepair.java',content:java}],
    crash:{summary:'java.lang.IllegalStateException: HXZ QA fault at title fixture',reports:[
      {path:'crash-fixture.txt',content:'java.lang.IllegalStateException: HXZ QA fault at title fixture\n\tat town.fixture.TitleFailure.tick(TitleFailure.java:1)'}]}};
  // Exercise the packaged node.exe and broker with the same CJS module lookup
  // and pipe-only stdio as the desktop worker, using a public, synthetic role.
  let result;
  if(workerFolder){
    const entry=path.join(root,'trial.cjs');
    const service=path.resolve('engine/assistant-repair-trial.mjs').replaceAll('\\','/');
    const source=`import {runSourceTrial} from ${JSON.stringify(service)};
      import {text} from 'node:stream/consumers';import {createHash} from 'node:crypto';
      (async()=>{const r=await runSourceTrial(JSON.parse(await text(process.stdin)));
      const {artifact,recheck,...report}=r;
      if(report.phase==='passed'){await recheck();if(createHash('sha256').update(artifact).digest('hex')!==r.digest)throw Error('交付摘要不匹配');}
      console.log(JSON.stringify(report));})().catch(e=>{console.error(e);process.exitCode=1;});`;
    await build({stdin:{contents:source,resolveDir:process.cwd()},outfile:entry,bundle:true,platform:'node',format:'cjs',define:{'import.meta.dirname':'__dirname'}});
    const resources=path.join(root,'resources','repair-trial');await fs.mkdir(resources,{recursive:true});
    await fs.copyFile(path.join(workerFolder,'resources','repair-trial','TrialBox.exe'),path.join(resources,'TrialBox.exe'));
    const child=spawn(path.resolve(workerFolder,'node.exe'),[entry],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    const end=once(child,'close');const stdout=buffer(child.stdout);child.stderr.pipe(process.stderr);child.stdin.end(JSON.stringify(request));
    assert.equal((await end)[0],0);result=JSON.parse((await stdout).toString('utf8'));
  }else result=await runIsolatedSourceTrial({...request,progress:s=>console.log(s.label,s.detail)},broker,process.env.HXZ3_TEST_ARTIFACTS?async(label,run)=>{
      const out=process.env.HXZ3_TEST_ARTIFACTS;
      await fs.mkdir(out,{recursive:true});
      await fs.writeFile(path.join(out,label==='原样复现'?'source-trial-baseline.log':'source-trial-candidate.log'),run.early+'\n…\n'+run.tail);
    }:undefined);
  const {artifact,recheck,...report}=result;
  if(process.env.HXZ3_TEST_ARTIFACTS){
    await fs.mkdir(process.env.HXZ3_TEST_ARTIFACTS,{recursive:true});
    await fs.writeFile(path.join(process.env.HXZ3_TEST_ARTIFACTS,'source-trial-game.json'),JSON.stringify(report,null,2));
  }
  console.log(JSON.stringify(report,null,2));
  assert.equal(report.phase,'passed');if(!workerFolder){assert.ok(Buffer.isBuffer(artifact));await recheck();}
}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
