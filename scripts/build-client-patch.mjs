import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {clientPatchJava,templateTag} from '../engine/client-patch-java.mjs';
import {clientTooltipJava,clientTooltipPackage} from '../engine/client-tooltip-java.mjs';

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
  'org.spongepowered.asm.mixin.injection.callback.CallbackInfo':'class CallbackInfo { public void cancel() {} }',
  'net.neoforged.api.distmarker.Dist':'enum Dist { CLIENT, DEDICATED_SERVER }',
  'net.neoforged.fml.common.Mod':'@interface Mod { String value(); net.neoforged.api.distmarker.Dist[] dist(); }',
  'net.neoforged.fml.common.EventBusSubscriber':'@interface EventBusSubscriber { String modid(); net.neoforged.api.distmarker.Dist[] value(); }',
  'net.neoforged.bus.api.EventPriority':'enum EventPriority { LOWEST }',
  'net.neoforged.bus.api.SubscribeEvent':'@interface SubscribeEvent { EventPriority priority(); }',
  'net.neoforged.neoforge.event.entity.player.ItemTooltipEvent':'class ItemTooltipEvent { public net.minecraft.world.item.ItemStack getItemStack(){return null;} public java.util.List<net.minecraft.network.chat.Component> getToolTip(){return null;} public net.minecraft.world.item.TooltipFlag getFlags(){return null;} }',
  'net.minecraft.world.item.ItemStack':'class ItemStack { public net.minecraft.core.Holder<?> getItemHolder(){return null;} }',
  'net.minecraft.core.Holder':'interface Holder<T> { String getRegisteredName(); }',
  'net.minecraft.world.item.TooltipFlag':'interface TooltipFlag { boolean isAdvanced(); }',
  'net.minecraft.network.chat.Component':'interface Component { String getString(); Style getStyle(); ComponentContents getContents(); java.util.List<Component> getSiblings(); static MutableComponent literal(String s){return null;} }',
  'net.minecraft.network.chat.ComponentContents':'interface ComponentContents {}',
  'net.minecraft.network.chat.contents.PlainTextContents':'interface PlainTextContents extends net.minecraft.network.chat.ComponentContents {}',
  'net.minecraft.network.chat.contents.TranslatableContents':'class TranslatableContents implements net.minecraft.network.chat.ComponentContents { public Object[] getArgs(){return null;} }',
  'net.minecraft.network.chat.MutableComponent':'abstract class MutableComponent implements Component { public MutableComponent withStyle(Style style){return null;} }',
  'net.minecraft.network.chat.Style':'class Style { public ClickEvent getClickEvent(){return null;} public HoverEvent getHoverEvent(){return null;} public String getInsertion(){return null;} }',
  'net.minecraft.network.chat.ClickEvent':'class ClickEvent {}',
  'net.minecraft.network.chat.HoverEvent':'class HoverEvent {}',
  'com.google.gson.Gson':'class Gson { public <T> T fromJson(java.io.Reader reader, Class<T> type){return null;} }',
  'com.google.gson.JsonElement':'class JsonElement { public String getAsString(){return null;} public boolean getAsBoolean(){return false;} }',
  'com.google.gson.JsonObject':'class JsonObject extends JsonElement { public boolean has(String k){return false;} public JsonElement get(String k){return null;} }'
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
    const templates=[
      {pkg:'town.hxz.patch.p'+templateTag,name:'SkipOptionalScreen',java:clientPatchJava(templateTag)},
      {pkg:clientTooltipPackage(templateTag),name:'TooltipRules',java:clientTooltipJava(templateTag)}
    ];
    for(const {pkg,name,java} of templates)await source(pkg+'.'+name,java);
    const javac=process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin',process.platform==='win32'?'javac.exe':'javac'):'javac';
    await promisify(execFile)(javac,['-proc:none','-g:none','--release','8','-encoding','UTF-8','-d',dir,...files],{windowsHide:true,timeout:60000});
    const result={};
    for(const {pkg,name} of templates)result[name]=(await fs.readFile(path.join(dir,...pkg.split('.'),name+'.class'))).toString('base64');
    return result;
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
