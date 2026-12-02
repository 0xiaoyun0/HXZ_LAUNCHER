import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {crashReport} from '../packages/engine/core/diagnostics.mjs';

async function diagnose(t, report, logs=[]) {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-cause-'));
  t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:4}));
  if(report)await fs.writeFile(path.join(cwd,'crash-test.txt'),'---- Minecraft Crash Report ----\n'+report);
  return crashReport({cwd,id:'local',started:Date.now(),code:1,logs,secrets:[]});
}

test('Forge and NeoForge preserve individual loader failures and current dependency versions',async t=>{
  for(const heading of ['-- Mod loading issue for: sodium_extra --','-- MOD sodium_extra --']){
    const report=await diagnose(t,[
      'Description: Mod loading failures have occurred; consult the issue messages for more details',
      'net.neoforged.neoforge.logging.CrashReportExtender$ModLoadingCrashException: failure',
      'A detailed walkthrough of the error, its code path and all known details is as follows:',
      heading,'Details:','\tFailure message: Mod sodium_extra requires sodium 0.6.0 or above',
      '\t\tCurrently, sodium is not installed','\tException message: <No associated exception found>',
      '-- Mod loading issue for: flerovium --','\tFailure message: Mod flerovium requires sodium 0.6.9 or above',
      '\t\tCurrently, sodium is 0.6.0','-- MOD unrelated --',
      'Failure message: Mod spoofed requires sodium 9 or above',
      'Failure message: Mod unrelated requires sodium 1.0 at https://example.invalid/private',
      'Currently, sodium is 9.0','-- System Details --','GLFW error 65542: unrelated inventory note'
    ].join('\n'));
    assert.equal(report.issue.code,'mod');
    assert.match(report.summary,/sodium_extra requires sodium 0\.6\.0/);
    assert.match(report.summary,/flerovium requires sodium 0\.6\.9/);
    assert.match(report.summary,/Currently, sodium is not installed/);
    assert.match(report.summary,/Currently, sodium is 0\.6\.0/);
    assert.doesNotMatch(report.summary,/No associated exception|GLFW/);
    assert.deepEqual(report.dependencies,[
      {modId:'sodium_extra',dependencyId:'sodium',relation:'requires',requirement:'0.6.0 or above',installedVersion:null},
      {modId:'flerovium',dependencyId:'sodium',relation:'requires',requirement:'0.6.9 or above',installedVersion:'0.6.0'}
    ]);
  }
});

test('specific failure evidence outranks the loading or rendering wrapper',async t=>{
  const base='Description: Rendering Block Entity\nnet.minecraft.ReportedException: Rendering Block Entity\n';
  const linkage=await diagnose(t,base+'Caused by: java.lang.ClassNotFoundException: net.createmod.catnip.platform.NeoForgeCatnipServices\n-- Block Entity Details --\n\tName: create:item_drain // com.simibubi.create.Sample\n\tBlock location: private coordinates');
  assert.equal(linkage.issue.code,'classLinkage');
  assert.match(linkage.summary,/create:item_drain/);
  assert.doesNotMatch(linkage.summary,/coordinates/);
  const entity=await diagnose(t,'Description: Rendering entity in world\njava.lang.IllegalStateException: missing model\n-- Entity being rendered --\n\tEntity Type: example:fox (example.LocalEntity)\n\tEntity Name: private player marker');
  assert.equal(entity.issue.code,'renderEntity');
  assert.match(entity.summary,/example:fox/);
  assert.doesNotMatch(entity.summary,/private player/);
  const mixin=await diagnose(t,'Description: Initializing game\njava.lang.RuntimeException: transformation failed\nCaused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [veil.neoforge.mixins.json:client.RenderSectionManagerMixin from mod veil] FAILED during APPLY\nCaused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor');
  assert.equal(mixin.issue.code,'mixin');
  assert.match(mixin.summary,/from mod veil/);
  assert.deepEqual(mixin.mixinOwners,['veil']);
  const gpu=await diagnose(t,'Description: Initializing game\nnet.neoforged.fml.ModLoadingException: initialization failed\nCaused by: net.minecraft.client.util.Window$WindowInitFailed: GLFW error 65542: WGL: The driver does not appear to support OpenGL.');
  assert.equal(gpu.issue.code,'graphics');
  const fatal=await diagnose(t,null,['GLFW error 65542: WGL: The driver does not appear to support OpenGL.']);
  assert.equal(fatal.issue.code,'graphics');
  const unrelated=await diagnose(t,'Description: Unexpected error\njava.lang.IllegalStateException: at tick\n-- System Details --\nOpenGL renderer: vendor\nGLFW version: installed',['[Render thread/WARN] GLFW error 65542: test adapter']);
  assert.equal(unrelated.issue.code,'crash');
});

test('the innermost cause survives a Java stack longer than 160 frames',async t=>{
  const frames=Array.from({length:210},(_,i)=>'\tat example.Registry.step(Registry.java:'+i+')').join('\n');
  const report=await diagnose(t,'Description: Initializing game\njava.lang.RuntimeException: failed to initialize\n'+frames+'\nCaused by: java.lang.NoSuchMethodError: example.api.Registry.lookup');
  assert.equal(report.issue.code,'classLinkage');
  assert.match(report.summary,/NoSuchMethodError: example\.api\.Registry\.lookup/);
  assert.doesNotMatch(report.summary,/Registry\.java:209/);
});
