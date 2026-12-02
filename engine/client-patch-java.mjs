// The build compiles this fixed client-side Mixin. A content tag of equal length
// gives each installed patch its own package without requiring a JDK on the player's PC.
export const templateTag='d41d8cd98f00b204';
export const optionalScreen='xaero.lib.client.gui.GuiUpdateAll';
export function clientPatchJava(tag){
  return `package town.hxz.patch.p${tag};

import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.neoforged.fml.ModContainer;
import net.neoforged.fml.ModList;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(value = Minecraft.class, remap = false)
public abstract class SkipOptionalScreen {
    @Shadow public Screen screen;

    @Unique
    private static boolean hxzPatchVersion(String id, String expected) {
        ModContainer mod = ModList.get().getModContainerById(id).orElse(null);
        return mod != null && expected.equals(mod.getModInfo().getVersion().toString());
    }

    @Inject(method = "setScreen(Lnet/minecraft/client/gui/screens/Screen;)V", at = @At("HEAD"), cancellable = true, require = 0)
    private void hxzKeepTitleScreen(Screen next, CallbackInfo callback) {
        if (screen instanceof TitleScreen && next != null
                && "${optionalScreen}".equals(next.getClass().getName())
                && hxzPatchVersion("neoforge", "21.1.250")
                && hxzPatchVersion("xaerolib", "1.1.15")
                && (hxzPatchVersion("xaerominimap", "25.3.13") || hxzPatchVersion("xaeroworldmap", "1.40.16"))) {
            callback.cancel();
        }
    }
}
`;
}
