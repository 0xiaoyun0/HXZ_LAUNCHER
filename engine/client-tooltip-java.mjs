// Generated classes read only their own JAR's immutable rules. Resource names
// and text stay in JSON so model input never enters Java source or bytecode.
export const clientTooltipPackage=tag=>'town.hxz.tooltip.p'+tag;
export function clientTooltipJava(tag){
  return `package ${clientTooltipPackage(tag)};

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.ComponentContents;
import net.minecraft.network.chat.Style;
import net.minecraft.network.chat.contents.PlainTextContents;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.EventPriority;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.event.entity.player.ItemTooltipEvent;

@Mod(value = "zzhxzfix_${tag}", dist = Dist.CLIENT)
@EventBusSubscriber(modid = "zzhxzfix_${tag}", value = Dist.CLIENT)
public final class TooltipRules {
    private static final Map<String, List<JsonObject>> rules = loadRules();

    private static Map<String, List<JsonObject>> loadRules() {
        Map<String, List<JsonObject>> items = new HashMap<>();
        try (InputStream stream = TooltipRules.class.getResourceAsStream("tooltip-rules.json");
             InputStreamReader reader = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
            for (JsonObject rule : new Gson().fromJson(reader, JsonObject[].class)) {
                items.computeIfAbsent(rule.get("item").getAsString(), key -> new ArrayList<>()).add(rule);
            }
        } catch (java.io.IOException e) {
            throw new IllegalStateException("Cannot read tooltip rules", e);
        }
        return items;
    }

    private static boolean editable(Component line) {
        Style style = line.getStyle();
        if (!line.getSiblings().isEmpty() || style.getClickEvent() != null ||
                style.getHoverEvent() != null || style.getInsertion() != null) return false;
        ComponentContents text = line.getContents();
        return text instanceof PlainTextContents ||
                (text instanceof TranslatableContents && ((TranslatableContents) text).getArgs().length == 0);
    }

    @SubscribeEvent(priority = EventPriority.LOWEST)
    public static void onTooltip(ItemTooltipEvent event) {
        List<JsonObject> itemRules = rules.get(event.getItemStack().getItemHolder().getRegisteredName());
        if (itemRules == null) return;
        List<Component> lines = event.getToolTip();
        if (lines.isEmpty()) return;
        for (JsonObject rule : itemRules) {
            if (rule.has("advanced") && rule.get("advanced").getAsBoolean() != event.getFlags().isAdvanced()) continue;
            String operation = rule.get("operation").getAsString();
            if ("append".equals(operation)) {
                String value = rule.get("value").getAsString();
                if (lines.stream().noneMatch(line -> value.equals(line.getString()))) lines.add(Component.literal(value));
                continue;
            }
            String match = rule.get("match").getAsString();
            boolean seen = match.equals(lines.get(0).getString());
            for (int i = 1; i < lines.size(); i++) {
                Component line = lines.get(i);
                if (!match.equals(line.getString())) continue;
                if (editable(line)) {
                    if ("replace".equals(operation)) {
                        lines.set(i, Component.literal(rule.get("value").getAsString()).withStyle(line.getStyle()));
                    } else if (seen) {
                        lines.remove(i--);
                    }
                }
                seen = true;
            }
        }
    }
}
`;
}
