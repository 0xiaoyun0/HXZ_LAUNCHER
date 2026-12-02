// Each published rule pins observed versions. A source reference is not evidence of a fix.
export const modRiskRules = [{
  id: 'xaero-screen-update',
  revision: 1,
  platform: {minecraft:'1.21.1',loader:'neoforge',loaderVersion:'21.1.250'},
  mods: [
    {id:'xaerominimap',version:'25.3.13',config:'config/xaero/minimap/client.cfg',template:'defaultconfigs/xaero/minimap/client.cfg',key:'update_notifications',defaultValue:true,
      release:{label:'Xaero 小地图 25.3.13 作者发布页',url:'https://modrinth.com/mod/xaeros-minimap/version/CklXEjmp'}},
    {id:'xaeroworldmap',version:'1.40.16',config:'config/xaero/world-map/client.cfg',template:'defaultconfigs/xaero/world-map/client.cfg',key:'update_notifications',defaultValue:true,
      release:{label:'Xaero 世界地图 1.40.16 作者发布页',url:'https://modrinth.com/mod/xaeros-world-map/version/XwL25au3'}}
  ],
  library: {id:'xaerolib',version:'1.1.15',group:'xaero.lib',artifact:'xaerolib-neoforge-1.21.1'},
  title:'Xaero 地图更新提示可能导致界面崩溃',
  detail:'在这组版本中观察到绘制地图更新提示时发生 ConcurrentModificationException。当前实例启用了地图更新提示。',
  action:'可以继续启动。如遇到同一崩溃，在对应地图的配置文件中将 update_notifications = false，再重新进入游戏。',
  evidence:[{label:'NeoForge 21.1.250 对应的界面绘制源码',url:'https://github.com/neoforged/NeoForge/blob/327897179428559b4dd7fd29ef3f9f83aa40452f/src/main/java/net/neoforged/neoforge/client/ClientHooks.java#L418'}],
  relatedSources:[{id:'konkrete',version:'1.9.9',sha256:'791c5538751dd3015ef3a2ce92d98719e1a28a48ebbd817b78506771256654cd',
    source:{label:'Konkrete 1.9.9 渲染调用 · b0c1115',url:'https://github.com/Keksuccino/Konkrete/blob/b0c111520fba9a5b52adec7b854430af328c107d/neoforge/src/main/java/de/keksuccino/konkrete/mixin/mixins/neoforge/client/MixinGameRenderer.java#L16-L19'}}],
  fix:null
}];
