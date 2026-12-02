import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {clientPatchJava,templateTag} from '../engine/client-patch-java.mjs';

// Only ABI declarations enter javac's scratch classpath. None of these classes
// ship in the generated mod. Runtime targets NeoForge's named Minecraft 1.21.1.
const signatures={
  'net.minecraft.client.Minecraft':'class Minecraft {}',
  'net.minecraft.client.gui.screens.Screen':'class Screen {}',
  'net.minecraft.client.gui.screens.TitleScreen':'class TitleScreen extends Screen {}',
  'net.neoforged.fml.ModList':'class ModList { public static ModList get(){return null;} public java.util.Optional<? extends ModContainer> getModContainerById(String id){return null;} }',
  'net.neoforged.fml.ModContainer':'class ModContainer { public net.neoforged.neoforgespi.language.IModInfo getModInfo(){return null;} }',
  'net.neoforged.neoforgespi.language.IModInfo':'interface IModInfo { org.apache.maven.artifact.versioning.ArtifactVersion getVersion(); }',
  'org.apache.maven.artifact.versioning.ArtifactVersion':'interface ArtifactVersion {}',
  'org.spongepowered.asm.mixin.Mixin':'@interface Mixin { Class<?>[] value(); boolean remap() default true; }',
  'org.spongepowered.asm.mixin.Shadow':'@interface Shadow {}',
  'org.spongepowered.asm.mixin.Unique':'@interface Unique {}',
  'org.spongepowered.asm.mixin.injection.At':'@interface At { String value(); }',
  'org.spongepowered.asm.mixin.injection.Inject':'@interface Inject { String[] method(); At[] at(); boolean cancellable(); int require(); }',
  'org.spongepowered.asm.mixin.injection.callback.CallbackInfo':'class CallbackInfo { public void cancel() {} }'
};
export async function compileClientPatch(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-patch-build-'));
  const files=[];
  async function source(name,content){
    const file=path.join(dir,...name.split('.'))+'.java';
    await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,content);files.push(file);
  }
  try{
    for(const [name,declaration] of Object.entries(signatures)){
      const pkg=name.slice(0,name.lastIndexOf('.'));
      const retention=name==='org.spongepowered.asm.mixin.Mixin'?'CLASS':'RUNTIME';
      const annotation=declaration.startsWith('@interface')?'@java.lang.annotation.Retention(java.lang.annotation.RetentionPolicy.'+retention+') ':'';
      await source(name,'package '+pkg+'; '+annotation+'public '+declaration);
    }
    const name='town.hxz.patch.p'+templateTag+'.SkipOptionalScreen';
    await source(name,clientPatchJava(templateTag));
    const javac=process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin',process.platform==='win32'?'javac.exe':'javac'):'javac';
    await promisify(execFile)(javac,['-proc:none','-g:none','--release','8','-encoding','UTF-8','-d',dir,...files],{windowsHide:true,timeout:60000});
    return (await fs.readFile(path.join(dir,...name.split('.'))+'.class')).toString('base64');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
