export const probePath='town/hxz/trialprobe/TitleProbe';
export function titleProbe(nonce){
  return `package town.hxz.trialprobe;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.TitleScreen;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.Mod;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.neoforge.client.event.ClientTickEvent;
@Mod(value="hxz_trial_probe", dist=Dist.CLIENT)
@EventBusSubscriber(modid="hxz_trial_probe", value=Dist.CLIENT)
public class TitleProbe {
  private static int ticks;
  @SubscribeEvent public static void tick(ClientTickEvent.Post event){
    Minecraft game=Minecraft.getInstance();
    if(!(game.screen instanceof TitleScreen) || game.getOverlay()!=null){ticks=0;return;}
    if(++ticks==80){System.out.println("HXZ_TITLE_STABLE_${nonce}");game.stop();}
  }
}`;
}
export function crashFingerprint(report){
  const summary=String(report?.summary||'').slice(0,18000);
  const raw=[...(report?.reports||[])].filter(r=>/crash-[^/\\]*\.txt$/i.test(r.path||'')).map(r=>String(r.content||'').slice(0,32000)).join('\n')||String(report?.log||'').slice(-32000);
  const text=summary+'\n'+raw;
  // Keep the most specific reported cause, plus a class/method or exact diagnostic.
  const cause=[...summary.matchAll(/(?:^|\n)\s*(?:Caused by:\s*)?((?:[\w$]+\.)+[\w$]*(?:Exception|Error))\b(?::\s*([^\r\n]+))?/g)].at(-1);
  if(!cause)return null;
  const after=text.lastIndexOf(cause[1]);
  const frame=[...text.slice(after,after+8000).matchAll(/^\s*at\s+(?:(?:[\w@.$+-]+\/)+)?((?:[\w$]+\.)+[\w$]+)\(/gm)].map(m=>m[1]).find(f=>!/^(?:java|jdk|sun|cpw\.mods|net\.neoforged\.fml)\./.test(f));
  const rawDetail=(cause[2]||'').trim().slice(0,180);
  const detail=rawDetail.length>=8&&!/[\\/]|(?:Bearer |token=)|@[0-9a-f]{5,}/i.test(rawDetail)?rawDetail:'';
  if(!frame&&!detail)return null;
  return {exception:cause[1],frame:frame||'',detail};
}
export function sameCrash(fingerprint,reportText){
  if(!fingerprint)return false;
  const lines=reportText.split(/\r?\n/);
  for(let i=0;i<lines.length;i++){
    const line=lines[i].trim().replace(/^Caused by:\s*/,'');
    if(line!==fingerprint.exception&&!line.startsWith(fingerprint.exception+':'))continue;
    if(fingerprint.detail&&!line.includes(fingerprint.detail))continue;
    if(!fingerprint.frame)return true;
    for(let j=i+1;j<Math.min(i+80,lines.length);j++){
      if(/^\s*(?:Caused by:|Suppressed:|-- |$)/.test(lines[j]))break;
      if(/^\s*at\s/.test(lines[j])&&lines[j].includes(fingerprint.frame+'('))return true;
    }
  }
  return false;
}
export function compareTrials(fingerprint,baseline,candidate){
  if(!fingerprint)return {phase:'inconclusive',message:'日志没有足够具体的异常类型与调用位置，无法确认复现了同一个问题。'};
  if(baseline.code===0||!sameCrash(fingerprint,baseline.crashText))
    return {phase:'inconclusive',message:'原样副本未复现相同的启动崩溃。进服、读档及手动操作触发的问题需要单独复现。'};
  if(!candidate)return {phase:'failed',message:'补丁试启动未完成。'};
  if(sameCrash(fingerprint,candidate.crashText))return {phase:'failed',message:'安装候选补丁后仍然出现相同异常。'};
  if(candidate.code!==0||!candidate.title||!candidate.window||candidate.crashText)
    return {phase:'inconclusive',message:'候选实例未同时通过实际渲染窗口、标题画面稳定运行、无崩溃报告和正常退出检查。'};
  return {phase:'passed',message:'原样副本复现了本次异常。带补丁的副本创建了游戏窗口，在标题画面连续运行 80 个游戏刻后正常退出。'};
}
