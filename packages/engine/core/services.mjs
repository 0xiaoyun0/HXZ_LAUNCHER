import {DEFAULT_DESKTOP_THEME,changeDesktopTheme,themeBook} from './desktop-themes.mjs';
import {WALLPAPER_DEFAULTS,wallpaperPatch,wallpaperPreferences} from './desktop-wallpaper.mjs';
import {workspaceLayout,workspacePatch} from './desktop-workspace.mjs';
import {managedUpdateConfig} from './managed-update.mjs';
import {installedModRisks,confirmModRisks} from './mod-risks.mjs';
import {installationRequest} from './install-request.mjs';
import {downloadNodeStatus,probeDownloadNodes,cancelNodeProbe} from './source-health.mjs';
import {createAssetExporter} from './asset-export.mjs';
import {parseInvitation} from './direct-wire.mjs';
import {describeRoomInstance,roomInstancePlan,compatibleRoomGame,loaderVersion} from './room-instance.mjs';
import {normalizeShortcuts,migrateShortcuts} from './shortcuts.mjs';
import {createMusicService} from './music.mjs';
import {createDirectLobby} from './direct-lobby.mjs';
import {createRelayClient} from './room-relay.mjs';
import {testP2P} from './room-p2p.mjs';
import {startFecEdge} from './fec-sidecar.mjs';
import {createServerConnection} from './server-connection.mjs';
import {gameSessions} from './game-sessions.mjs';
import {createErrorReporter} from './error-reporter.mjs';
import {prepareDirectHelper} from './direct-helper.mjs';
import {windowsJavaPaths} from './java-windows-paths.mjs';
import {normalizeCardPlacements,normalizeWidgets} from './card-extras.mjs';
import {normalizeCardLayouts,normalizeCardStyle} from './card-layout.mjs';
import {listBlueprintInstances,importBlueprint} from './blueprint-import.mjs';
import {requestedHeap} from './memory-policy.mjs';
import {diagnoseServer} from './server-diagnostics.mjs';
import {dependencyStore} from './dependency-store.mjs';
import {cacheSkin,cachedSkin,startOfflineSkin} from './offline-skin.mjs';
import {networkFailure} from './network-errors.mjs';
import {exportPack} from './export-pack.mjs';
import {inspectInstance,createSnapshot,restoreSnapshot,deleteSnapshot,cloneInstance,migrateGameRoot} from './instance-maintenance.mjs';
import {BUILTIN_PRESETS,configurationPreset,readPresets} from './instance-presets.mjs';
import {launchHistory} from './launch-history.mjs';
import {gamePlaytime} from './game-playtime.mjs';
import {inspectWorldArchive,extractWorldArchive,exportWorld,putWorldReceipt} from './worlds.mjs';
import {readLayoutPackage,exportLayoutPackage,applyLayoutPackage,LAYOUT_LIMIT} from './layout-package.mjs';
import {addonWorlds,addonSearch,addonInstall,modDetails,publicPost,addonReleases} from './addons.mjs';
import {createResourceInventory,localRelease,embeddedResource} from './resource-inventory.mjs';
import {INSTANCE_FILE_TYPES,instanceFilePaths,listInstanceFiles,toggleInstanceFile,importInstanceFiles,removeInstanceFile} from './instance-files.mjs';
import {importMedia,mediaReference,mediaPath} from './media.mjs';
import {crashReport,diagnosticText,redactDiagnostic} from "./diagnostics.mjs";
import {javaPathArgument, systemArchitecture} from "./platform.mjs";
import {createPresetCatalog} from "./server-presets.mjs";
import {normalizeUpdateUrl,readUpdateSource} from "./hxzup-sources.mjs";
import { instanceTarget, modPlan } from "./mod-plan.mjs";
import {
  normalizeDownloadConcurrency,
  validateDownloadConcurrency, normalizeDownloadSpeed, validateDownloadSpeed
} from "./download-settings.mjs";
import { chooseJava } from "./zulu-runtime.mjs";
import { defaultGameRoot, runtimeHome, instanceKey, removeInstanceFiles } from "./game-storage.mjs";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import {
  exists,
  json,
  writeJSON,
  endpoint,
  remoteJSON,
  download,
  inside,
  noLinks,
  hash
} from "./io.mjs";
import { configureDownloads } from './io.mjs';
import {
  findJava,
  inspectJava,
  scanInstances as scanOnDisk,
  prepareLaunch,
  readVersion
} from "./minecraft.mjs";

import {
  serverAddress,
  modDirectory,
  listMods,
  modFile
} from "./instances.mjs";
import { beginInstall, listInstalls, discardInstall } from "./install-jobs.mjs";
import { inspectPack, extractPack } from "./packs.mjs";
import * as catalog from "./catalog.mjs";
import { setDownloadMode } from "./sources.mjs";
const SKIN = "https://skin.hxzmc.top/api/yggdrasil";
const APPEARANCE_VERSION = 2;
// Presentation and voice settings do not change files owned by the active task.
const LIVE_SETTINGS = new Set([
  'themeChange','desktopBackdrop','wallpaperMode','wallpaperImageSource','workspaceLayout','liteStartup','workspaceModules','workspaceShelf','libraryView',
  'keepLauncherAvailable','autoReportErrors','autoCheckUpdates','instancesCollapsed','theme','fontSize','accentColor',
  'backgroundColor','backgroundImage','backgroundOpacity','backgroundPositionX',
  'backgroundPositionY','backgroundFit','backgroundVideo','backgroundMusic',
  'defaultCover','musicVolume','musicPlayMode','videoQuality','linkingDiscovered','showLinking',
  'cardPlacements','widgets','layout','cardLayouts','cardStyle','columns','hiddenLinks','pinnedLinks','animationSpeed',
  'shortcuts','shortcutEnabled','voiceOverlay','gameWindowAction','onboardingDone','gameSleep','memoryOptimization','showCover','voiceMode','voiceKey','voiceSounds','chatHistoryDays','downloadSpeedMBps','fecEnabled','communityRelayEnabled'
]);
export async function createServices({
  data,
  defaultAutoCheckUpdates=false,
  dependencyRoot=data,
  resources,
  safeStorage,
  nativeImage,
  dialog,
  shell,
  window,
  emit,
  openSkin,
  skinPanel,
  netease,
  p2pRuntime
, version, scanInstances=scanOnDisk, spawnGame=spawn, initialRoot=defaultGameRoot, initialLibrary, initialServerCache
}) {
  await fs.mkdir(data, { recursive: true });
  const dependencies=await dependencyStore(dependencyRoot,data);
  const performanceHistory=launchHistory(data);
  const personalPlaytime=gamePlaytime(data,{onError:error=>log('游玩日历未保存：'+error.message)});
  let blueprintDownload=null;
  const configFile = path.join(data, "settings.json"),
    accountFile = path.join(data, "accounts.bin");
  let settings = {
    appearanceVersion: APPEARANCE_VERSION,
    gameRoot: "",
    javaPath: "",
    promptJavaDownload: true,
    selectedInstance: "",
    selectedAccount: "",
    theme: "light",
    fontSize: 16,
    accentColor: DEFAULT_DESKTOP_THEME.accent,
    desktopThemes: {active:DEFAULT_DESKTOP_THEME.id,entries:[]},desktopBackdrop:"plain",
    ...WALLPAPER_DEFAULTS,workspaceLayout:'classic',liteStartup:false,workspaceModules:{},workspaceShelf:null,libraryView:'auto',
    cardLayouts: {},cardPlacements:{},widgets:[],shortcuts:{},shortcutEnabled:true,voiceOverlay:false,gameWindowAction:'minimize',gameSleep:true,memoryOptimization:true,onboardingDone:false,onboardingVersion:0,
    cardStyle: {color:'',opacity:DEFAULT_DESKTOP_THEME.opacity,gap:20,radius:DEFAULT_DESKTOP_THEME.radius},
    blueprintInstance:"",showCover:true,defaultCover:"",backgroundMusic:"",musicVolume:0.3,musicPlayMode:"list",videoQuality:"balanced",animationSpeed:1,
    layout: "standard",
    downloadMode: "official",
    fecEnabled: true,
    keepLauncherAvailable: true,
    autoReportErrors: false,
    communityRelayEnabled: true,
    downloadConcurrency: 32,
    downloadSpeedMBps: 0,
    updateFeed: "",
    autoCheckUpdates: defaultAutoCheckUpdates,
    memoryMode: "auto",
    defaultMemoryMB: 4096,
    voiceMode: "open",
    voiceKey: "KeyT",
    voiceSounds: true,
    hxzupPopup: true,
    simpleHome: false,
    chinesePaths: true,
    confirmUnsaved: true,
    chatHistoryDays: 0,
    instancesCollapsed: false,
    hiddenInstances: [],
    communityUrl: "https://qqbot.hxzmc.top",
    hiddenLinks: [],
    pinnedLinks: [],
    columns: {
      sidebar: { visible: true, color: "", opacity: 1, label: "游戏与社区" },
      workspace: { visible: true, color: "", opacity: 1, label: "主工作区" },
      dock: { visible: true, color: "", opacity: 1, label: "任务详情" }
    },
    instanceSettings: {}
  };
  const preferenceKeys = new Set(Object.keys(settings));
  const hadPreferences=await exists(configFile);
  if (hadPreferences){
    const prior=await json(configFile);
    settings={...settings,...prior,...wallpaperPreferences({desktopBackdrop:prior.desktopThemes?'scene':'plain',...prior}),
      workspaceLayout:workspaceLayout(prior.workspaceLayout).id};
  }
  settings.shortcuts=migrateShortcuts(settings.shortcuts);
  if (!settings.gameRoot) {
    const installed=await initialLibrary?.();
    settings.gameRoot=installed?.root||await initialRoot();
    if(installed){
      if(!hadPreferences&&installed.preferences)Object.assign(settings,installed.preferences);
      if(!settings.selectedInstance)settings.selectedInstance=installed.selected;
      if(!settings.lastPlayed&&installed.lastPlayed)settings.lastPlayed=installed.lastPlayed;
      if(installed.playtime){
        try{await personalPlaytime.importHistory(installed.playtime);}
        catch{/* Keep the game library available; the migration page allows an explicit retry. */}
      }
    }
    if(settings.gameRoot)await writeJSON(configFile,settings);
  }
  if (!Array.isArray(settings.hiddenInstances)) settings.hiddenInstances = [];
  const presetCatalog = await createPresetCatalog(data,()=>settings.communityUrl,initialServerCache);
  const serverConnection=createServerConnection({presets:()=>presetCatalog.list(),remote:route=>remoteJSON(endpoint(settings.communityUrl)+route,{signal:AbortSignal.timeout(2500)})});
  // Refresh server presets on demand. Opening the local library only reads disk.
  // Extend old settings without resetting the player's appearance.
  settings.appearanceVersion = APPEARANCE_VERSION;
  settings.cardLayouts = normalizeCardLayouts(settings.cardLayouts);
  settings.cardPlacements=normalizeCardPlacements(settings.cardPlacements);settings.widgets=normalizeWidgets(settings.widgets);
  settings.cardStyle = {...settings.cardStyle,...normalizeCardStyle(settings.cardStyle)};
  const book=themeBook(settings);
  settings.desktopThemes={...book,entries:Array.isArray(settings.desktopThemes?.entries)?settings.desktopThemes.entries:[]};
  settings.hiddenLinks = Array.isArray(settings.hiddenLinks)
    ? settings.hiddenLinks.filter(
        value =>
          value !== "/" && value !== "/settings" && value !== "/appearance"
      )
    : [];
  const pinnable = ['/guild','/library','/arcade','/arcade/shop','/music','/account','/linking'];
  settings.pinnedLinks = [...new Set((Array.isArray(settings.pinnedLinks)?settings.pinnedLinks:[]).filter(value=>pinnable.includes(value)))];
  settings.columns = {
    sidebar: {
      visible: true,
      color: "",
      opacity: 1,
      label: "游戏与社区",
      ...settings.columns?.sidebar
    },
    workspace: {
      visible: true,
      color: "",
      opacity: 1,
      label: "主工作区",
      ...settings.columns?.workspace
    },
    dock: {
      visible: true,
      color: "",
      opacity: 1,
      label: "任务详情",
      ...settings.columns?.dock
    }
  };
  settings.showCover=settings.showCover!==false;
  settings.backgroundOpacity=Math.max(0.2,Math.min(1,Number(settings.backgroundOpacity) || 0.2));
  for(const column of Object.values(settings.columns))column.opacity=Math.max(0.2,Math.min(1,Number(column.opacity) || 0.2));
  if (settings.surfaceVersion !== 1) {
    settings.cardStyle.opacity = Math.max(0.2, settings.cardStyle.opacity * settings.columns.workspace.opacity);
    settings.surfaceVersion = 1;
  }
  settings.columns.workspace.opacity = settings.cardStyle.opacity;
  settings.columns.workspace.visible = true;
  settings.downloadConcurrency = normalizeDownloadConcurrency(
    settings.downloadConcurrency
  );
  settings.downloadSpeedMBps=normalizeDownloadSpeed(settings.downloadSpeedMBps);
  const downloadLimitFile=path.join(data,"download-limit.json");
  await writeJSON(downloadLimitFile,{bytesPerSecond:Math.round(settings.downloadSpeedMBps*1048576)});
  setDownloadMode(settings.downloadMode);
  configureDownloads({concurrency:settings.downloadConcurrency,speedLimitMBps:settings.downloadSpeedMBps,onStatus:value=>{log('[下载节点] '+value.message);emit({type:'task',detail:value.message});}});
  const persistent =
    safeStorage.isEncryptionAvailable() &&
    !(
      process.platform === "linux" &&
      safeStorage.getSelectedStorageBackend() === "basic_text"
    );
  let accounts = [];
  if (persistent && (await exists(accountFile)))
    try {
      accounts = JSON.parse(
        await safeStorage.decryptString(await fs.readFile(accountFile))
      );
    } catch { throw Error("本机账号记录无法解密，请备份账号文件后重新登录"); }
  const sessions=gameSessions(emit);
  let task = null,
    logs = [],
    community = null;
  let lastCrash=null;
  let logNumber=0, logUpdated=0, logGeneration=randomUUID(), taskInstance='', phaseBusy=false, firstTaskLine=0, failedTask=null, currentFailed=false;
  function resetTaskLogs(id=''){
    logs=[];logGeneration=randomUUID();taskInstance=id;phaseBusy=false;firstTaskLine=logNumber;currentFailed=false;
    emit({type:'logs-reset'});
  }
  const errorReporter=await createErrorReporter({data,version,enabled:()=>settings.autoReportErrors!==false,send:async event=>{let identity;try{if(settings.selectedAccount)identity=await actions['community.connect']({});}catch{}return remoteJSON(endpoint(settings.communityUrl)+'/api/error-reports',{method:'POST',headers:{'Content-Type':'application/json',...(identity?.token?{Authorization:'Bearer '+identity.token}:{})},body:JSON.stringify(event),signal:AbortSignal.timeout(8000)});}});
  // Profile writes share a queue so layout snapshots cannot replace a newer
  // favorite, account selection or installed-instance configuration.
  let settingsQueue = Promise.resolve();
  function withSettings(operation) {
    const result = settingsQueue.then(operation);
    settingsQueue = result.catch(() => {});
    return result;
  }
  const secrets = new Set(
    accounts.flatMap(a => [a.accessToken, a.clientToken]).filter(Boolean)
  );
  let pendingLogs = [],
    logTimer;
  function rememberSecrets() {
    for (const a of accounts)
      for (const value of [a.accessToken, a.clientToken])
        if (value) secrets.add(value);
  }
  function flushLogs() {
    clearTimeout(logTimer);
    logTimer = null;
    if (pendingLogs.length) {
      emit({ type: "logs", lines: pendingLogs });
      pendingLogs = [];
    }
  }
  function log(line) {
    rememberSecrets();
    line=redactDiagnostic(String(line),[...secrets]);
    for (const value of secrets) line = line.replaceAll(value, "[凭据已隐藏]");
    line = line.replace(/(--accessToken\s+)[^\s]+/g, "$1[已隐藏]");
    for (const part of line.split(/\r?\n/)) {
      if (!part) continue;
      const value = part.slice(0, 12000);
      logs.push(value);
      logNumber++;
      logUpdated=Date.now();
      pendingLogs.push(value);
    }
    if (logs.length > 5000) logs.splice(0, logs.length - 5000);
    if (pendingLogs.length > 500)
      pendingLogs.splice(0, pendingLogs.length - 500);
    if (!logTimer) logTimer = setTimeout(flushLogs, 100);
  }
  function attachLog(output, consume = () => false) {
    const decoder = new TextDecoder();
    let buffer = "",
      dropping = false;
    output.on("data", chunk => {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!dropping && !consume(line)) log(line);
        dropping = false;
      }
      if (buffer.length > 16384) {
        if (!dropping) log("[日志行过长，已省略]");
        buffer = "";
        dropping = true;
      }
    });
    output.on("end", () => {
      buffer += decoder.decode();
      if (buffer && !dropping && !consume(buffer)) log(buffer);
      flushLogs();
    });
  }
  const accountView = a => ({
    id: a.id,
    username: a.username,
    name: a.name,
    uuid: a.uuid,
    profiles: a.profiles || [],
    persistent,
    authenticated: !!a.accessToken,
    avatar: a.avatars?.[a.uuid]
  });
  let accountWrites=Promise.resolve();
  const credentialTasks=new Map(), sessionRequests=new Map();
  function withCredentials(a,run){
    const next=(credentialTasks.get(a.id)||Promise.resolve()).catch(()=>{}).then(run);
    credentialTasks.set(a.id,next);
    const release=()=>{if(credentialTasks.get(a.id)===next)credentialTasks.delete(a.id);};
    next.then(release,release);return next;
  }
  function saveAccounts(){
    const job=accountWrites.catch(()=>{}).then(writeAccounts);
    accountWrites=job;return job;
  }
  async function writeAccounts() {
    rememberSecrets();
    if (persistent) {
      const buffer = await safeStorage.encryptString(JSON.stringify(accounts));
      const tmp = accountFile + ".tmp";
      await fs.writeFile(tmp, buffer, { mode: 0o600 });
      await fs.rename(tmp, accountFile);
    }
  }
  async function syncAvatar(a) {
    const avatar = a.avatars?.[a.uuid];
    if (!community || community.user.uid !== a.uuid || avatar === undefined)
      return false;
    try {
      await remoteJSON(community.base + "/api/profile/avatar", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + community.token,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ avatar })
      });
      return true;
    } catch {
      return false;
    }
  }
  async function readSkinEndpoint(url,options={}){
    const request=()=>remoteJSON(url,{...options,timeoutMs:5000});
    try{return await request();}
    catch(error){if(!networkFailure(error)||error.status===429)throw error;}
    await new Promise(resolve=>setTimeout(resolve,300));
    return request();
  }
  async function authCall(method, body) {
    const url=SKIN+"/authserver/"+method;
    const options={method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)};
    if(method==='validate')return readSkinEndpoint(url,options);
    const response=await remoteJSON(url,{...options,timeoutMs:8000});
    if((method==='authenticate'||method==='refresh')&&
       (typeof response?.accessToken!=='string'||!response.accessToken.trim())){
      throw Error('皮肤站暂时无法提供完整的登录信息，请稍后重新检测');
    }
    return response;
  }
  function selected() {
    const a = accounts.find(a => a.id === settings.selectedAccount);
    if (!a || !a.uuid) throw Error("请先登录皮肤站并选择游戏角色");
    return a;
  }
  async function refresh(a) {
    const next = await authCall("refresh", {
      accessToken: a.accessToken,
      clientToken: a.clientToken,
      requestUser: true
    });
    Object.assign(a, {
      accessToken: next.accessToken,
      clientToken: next.clientToken || a.clientToken,
      name: next.selectedProfile?.name || a.name,
      uuid: next.selectedProfile?.id || a.uuid
    });
    await saveAccounts();
    return a;
  }
  const skinHeads = new Map();
  async function roleSkinHead({id,uuid}) {
    const role = accounts.find(a => a.id === id && a.uuid === uuid);
    if (!role || !/^[a-f0-9]{32}$/i.test(uuid) || !nativeImage) return null;
    let profile = await cachedSkin(data,role).catch(() => null);
    if (!profile) { await rememberSkin(role); profile = await cachedSkin(data,role).catch(() => null); }
    else if (Date.now()-profile.verifiedAt > 3600000) void rememberSkin(role);
    const name = profile?.textures?.SKIN?.file;
    if (!/^[a-f0-9]{64}\.png$/.test(name || '')) return null;
    const key = uuid+'/'+name;
    if (!skinHeads.has(key)) {
      if (skinHeads.size >= 64) skinHeads.delete(skinHeads.keys().next().value);
      const texture = path.join(data,'skin-cache',uuid,name);
      await noLinks(texture);
      const png = await nativeImage.thumbnail(texture,{skinHead:true});
      skinHeads.set(key,'data:image/png;base64,'+png.toString('base64'));
    }
    return skinHeads.get(key);
  }
  const inventory=createResourceInventory(data,publicPost);
  const skinTasks=new Map();
  async function rememberSkin(a){if(skinTasks.has(a.uuid))return skinTasks.get(a.uuid);const task=cacheSkin(data,a).catch(e=>log('[皮肤缓存] '+e.message)).finally(()=>skinTasks.delete(a.uuid));skinTasks.set(a.uuid,task);return task;}
  async function ensureAccount() {
    const a = selected();
    return withCredentials(a,async()=>{try {
      await authCall("validate", {
        accessToken: a.accessToken,
        clientToken: a.clientToken
      });
      return a;
    } catch(error) {
      if(![401,403].includes(error.status))throw error;return refresh(a);
    }});
  }
  function busy() {
    if (task || (sessions.size&&settings.keepLauncherAvailable===false)) throw Error("请等待当前任务完成，或在设置中开启游戏运行时继续操作");
  }
  let previousPhase = "", lastDetailLog=0;
  function phase(value) {
    if(value.busy&&!phaseBusy){firstTaskLine=logNumber;phaseBusy=true;currentFailed=false;}
    if(value.busy && value.total && Date.now()-lastDetailLog>2000){lastDetailLog=Date.now();log(`[进度] ${value.phase||previousPhase} · ${value.completed||0}/${value.total} · 已接收 ${value.received||0} bytes`);for(const file of (value.activeFiles||[]).slice(0,4))log("[正在处理] "+file);}
    if (value.phase && value.phase !== previousPhase) {
      previousPhase = value.phase;
      log("[" + new Date().toLocaleTimeString() + "] " + value.phase);
    }
    if(value.busy===false){
      currentFailed=!!(!value.cancelled&&(value.failed||value.failure||value.error));
      if(currentFailed){
        const count=Math.min(logs.length,logNumber-firstTaskLine);
        failedTask={key:randomUUID(),modified:Date.now(),phase:value.phase||previousPhase,failed:true,
          failure:String(value.failure||value.error||''),id:taskInstance,root:settings.gameRoot,
          lines:[...(count?logs.slice(-count):[]),String(value.failure||value.error||value.phase||'')]};
      }
      phaseBusy=false;taskInstance='';
    }
    flushLogs();
    emit({ type: "task", ...value });
  }
  async function downloadMeasured(name,url,file,options) {
    let received=0,last=0;
    phase({phase:name,busy:true,completed:0,total:options.size||0,unit:'bytes',received:0,activeFiles:[path.basename(file)]});
    return download(url,file,{...options,onProgress:n=>{received+=n;},onTransfer:transfer=>{
      if(Date.now()-last<200&&!transfer.verified)return;
      last=Date.now();
      phase({phase:name,busy:true,completed:transfer.bytes,total:transfer.total,unit:'bytes',received,activeFiles:transfer.verified?[]:[path.basename(file)],detail:transfer.verified?'校验通过':transfer.source});
    }});
  }
  async function credentialsAgent(signal) {
    const dir = path.join(dependencies, "runtime"),
      file = path.join(dir, "authlib-injector.jar"),
      record = path.join(dir, "authlib-injector.json");
    await fs.mkdir(dir, { recursive: true });
    try {
      const metadata = await remoteJSON(
        "https://authlib-injector.yushi.moe/artifact/latest.json",
        { signal }
      );
      if (!/^[a-f0-9]{64}$/i.test(metadata.checksums?.sha256 || ""))
        throw Error("外置登录组件缺少校验信息");
      await download(metadata.download_url, file, {
        sha256: metadata.checksums.sha256,
        signal
      });
      await writeJSON(record, { sha256: metadata.checksums.sha256 });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!(await exists(file)) || !(await exists(record))) throw error;
      await noLinks(file);
      const saved = await json(record);
      if ((await hash(file, "sha256")) !== saved.sha256) throw error;
      log("登录组件更新服务暂不可达，使用已校验的本地组件");
    }
    return file;
  }
  async function runProcess(
    command,
    args,
    cwd,
    signal,
    installerProgress = false
  ) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd,
        windowsHide: true,
        shell: false
      });
      log("[进程] "+path.basename(command)+" · 工作目录: "+cwd);
      let finished = false, failureEvidence = "", failureRoot = "", updaterOffline=false;
      const started = Date.now();
      const abort = () => {
        if (process.platform === "win32" && child.pid) {
          const killer = spawn(
            "taskkill",
            ["/PID", String(child.pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore", shell: false }
          );
          killer.on("error", () => child.kill());
        } else child.kill();
      };
      signal?.addEventListener("abort", abort, { once: true });
      attachLog(child.stdout, line => {
        if (!installerProgress || !line.startsWith("HXZ_PROGRESS\t"))
          return false;
        try {
          const p = JSON.parse(line.slice(13));
          if (typeof p.phase !== "string") return false;
          phase({
            phase: p.phase.slice(0, 300),
            busy: true,
            completed: Math.max(0, Number(p.completed) || 0),
            total: Math.max(0, Number(p.total) || 0),
            unit: String(p.unit || "项"),
            received: Math.max(0, Number(p.received) || 0),
            activeFiles: Array.isArray(p.activeFiles)
              ? p.activeFiles.slice(0, 8).map(f => String(f).slice(0, 2048))
              : []
          });
          return true;
        } catch {
          return false;
        }
      });
      attachLog(child.stderr, line => {
        if(line.startsWith("[下载节点]"))emit({type:"task",detail:line.replace("[下载节点] ","")});
        if(line.startsWith('HXZUP_OFFLINE:'))updaterOffline=true;
        if (/^(?:Caused by:|Exception in thread|Error:)|InvalidPathException|UnsupportedClassVersionError/.test(line)) {
          const evidence=redactDiagnostic(line, [...secrets]).slice(0,800);
          if(!failureRoot)failureRoot=evidence;
          failureEvidence=evidence;
        }
        return false;
      });
      child.on("error", error => {
        finished = true;
        signal?.removeEventListener("abort", abort);
        reject(error);
      });
      child.on("close", code => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) reject(Error("任务已取消"));
        else if (code !== 0) {
          log(`[进程结束] 退出码 ${code} · 耗时 ${Math.round((Date.now()-started)/1000)} 秒`);
          const error=Error(`任务进程退出（${code}）${failureRoot ? "：" + failureRoot+(failureEvidence!==failureRoot?'\n'+failureEvidence:'') : "，请查看任务详情"}`);
          if(updaterOffline)error.code='HXZUP_OFFLINE';
          reject(error);
        }
        else resolve();
      });
    });
  }
  async function updateInstance(id,cfg,signal){
    if(settings.hxzupPopup!==false)emit({type:'hxzup-window',open:true,id});
    try{return await executeInstanceUpdate(id,cfg,signal);}finally{emit({type:'hxzup-window',open:false,id});}
  }
  async function executeInstanceUpdate(id, cfg, signal) {
    const instance = inside(settings.gameRoot, `versions/${id}`),
      updater = path.join(instance, "updater");
    await noLinks(updater);
    await fs.mkdir(updater, { recursive: true });
    let existingConfig = {};
    if (await exists(path.join(updater, "config.json")))
      existingConfig = await json(path.join(updater, "config.json"));
    const urls = (cfg.updateUrls || []).length
      ? cfg.updateUrls
      : existingConfig.servers;
    if (!urls?.length) {
      throw Error("请为此实例填写 HXZ UP 客户端地址");
    }
    phase({phase:'正在检查 HXZ UP 版本信息',busy:true});
    const {status,base:availableSource}=await readUpdateSource(urls,{signal,log});
    if(status.maintenance){await assertUpdateComplete(instance);log('[HXZ UP] 整合包正在维护，保留已安装版本并跳过本次更新');return;}
    for (const name of ["updater-1.0.3.jar", "launcher-agent.jar"]) {
      const target = path.join(updater, name);
      if (!(await exists(target)))
        await fs.copyFile(path.join(resources, "hxzup", name), target);
    }
    const value = {
      ...managedUpdateConfig(existingConfig,settings.gameRoot,id,cfg),
      servers: [availableSource,...urls.map(normalizeUpdateUrl).filter(url=>url!==availableSource)],
      parallelDownloads: settings.downloadConcurrency,
      showChangelog: false,
      theme: settings.theme
    };
    if (
      !(await exists(path.join(updater, "config.json"))) ||
      JSON.stringify(value.servers) !==
        JSON.stringify(existingConfig.servers) ||
      value.gameDir !== existingConfig.gameDir || value.gameRunDir !== existingConfig.gameRunDir ||
      value.showChangelog !== existingConfig.showChangelog ||
      value.theme !== existingConfig.theme ||
      value.parallelDownloads !== existingConfig.parallelDownloads
    )
      await writeJSON(path.join(updater, "config.json"), value);
    const embeddedSource=path.join(resources,'hxzup/updater-launcher.jar'),embeddedTarget=path.join(updater,'updater-launcher.jar');
    if(!(await exists(embeddedTarget))||await hash(embeddedSource,'sha256')!==await hash(embeddedTarget,'sha256'))await fs.copyFile(embeddedSource,embeddedTarget);
    const java = await selectJava({ javaVersion: {majorVersion:8} }, signal, {}, true);
    if (!java) throw Error("请安装或选择 Java");
    phase({
      phase:
        settings.hxzupPopup !== false
          ? "正在更新整合包"
          : "正在执行 HXZ UP 更新",
      busy: true
    });
    // Update before assembling JVM arguments, so a replaced instance JSON is used immediately.
    await runProcess(
      java,
      [
        "-Xmx256m",
        "-Dfile.encoding=UTF-8",
        "-Dstdout.encoding=UTF-8",
        "-Dstderr.encoding=UTF-8",
        "-Dsun.stdout.encoding=UTF-8",
        "-Dsun.stderr.encoding=UTF-8",
        "-Djava.awt.headless=true",
        "-Dhxz.launcher.managed=true",
        "-Dhxz.launcher.official=" + (settings.downloadMode === "official"),
        "-Dhxz.download.limitBytes=" + Math.round(settings.downloadSpeedMBps*1048576),
        "-Dhxz.download.limitFile64=" + Buffer.from(downloadLimitFile,"utf8").toString("base64"),
        "-jar",
        path.join("updater", "updater-launcher.jar")
      ],
      instance,
      signal,
      true
    );
    await assertUpdateComplete(instance);
  }
  async function assertUpdateComplete(instance){
    const updater=path.join(instance,'updater');
    if(await exists(path.join(updater,'.updater/transaction.json')))
      throw Error('上次更新替换尚未完成，请继续更新以恢复文件，不能直接启动');
    if (await exists(path.join(updater, ".updater/local-version.json"))) {
      const version = await json(
        path.join(updater, ".updater/local-version.json")
      );
      if (version.pendingVersion)
        throw Error("部分文件未更新完成，请解除占用后重试；详情见日志");
    }
  }
  const decisions=new Map();
  function askDecision(title,message,accept,signal,details){
    signal?.throwIfAborted();const id=randomUUID();
    return new Promise(resolve=>{
      const finish=value=>{decisions.delete(id);signal?.removeEventListener('abort',abort);emit({type:'decision-close',id});resolve(value);};
      const abort=()=>finish(false);decisions.set(id,finish);signal?.addEventListener('abort',abort,{once:true});
      emit({type:'decision',id,title,message,accept,...details});
    });
  }
  async function selectJava(metadata, signal, cfg = {}, tool = false) {
    const preferred=cfg.javaMode==='auto'?'':cfg.javaMode==='custom'?cfg.javaPath:settings.javaPath;
    return chooseJava({gameRoot:settings.gameRoot, preferred, metadata, signal, tool,
      roots:[path.join(data,'runtimes'),path.join(resources,'runtime')],
      confirmDownload:({major,architecture})=>settings.promptJavaDownload!==false&&askDecision('需要 Java '+major,
        `未发现适用的 Java ${major}（${architecture}）。是否下载经过校验的 Zulu Java？也可取消后在设置或实例配置里指定已有 Java。`, '下载 Java',signal),
      onProgress:p=>phase({...p,busy:true}), log, chinesePaths:settings.chinesePaths !== false});
  }
  async function launch(id, updateOnly = false, joinServer = false, direct = null) {
    const preparationStarted=Date.now();
    busy();
    if(sessions.hasInstance(id,settings.gameRoot))throw Error('此实例正在运行。请在实例维护中创建副本后多开，避免游戏文件和存档相互覆盖。');
    resetTaskLogs(id);
    const preset = (await presetCatalog.refresh()).find(p => p.id === id);
    if (preset && !preset.enabled) throw Error("管理员暂时关闭了此服务器入口");
    if (preset) {
      if (!settings.gameRoot) {
        await withSettings(async () => {
          if (settings.gameRoot) return;
          settings.gameRoot = await initialRoot();
          if (!settings.gameRoot) throw Error("未找到空间充足的非 C 盘，请在设置中选择游戏目录");
          await writeJSON(configFile, settings);
        });
      }
      const metadata = inside(settings.gameRoot, `versions/${id}/${id}.json`);
      let local = null;
      if (await exists(metadata)) {
        try { local = instanceTarget(await readVersion(settings.gameRoot,id)); }
        catch (error) { log('[安装恢复] 实例信息损坏，将保留原文件并重新准备：' + error.message); }
      }
      const presetSignature=JSON.stringify([preset.profileSource,preset.version,preset.loader,preset.loaderVersion,preset.fabricAPI,preset.packageSha256,preset.fec]);
      const installedRecord=path.join(path.dirname(metadata),'.hxzl/server-preset.json');
      const previous=await exists(installedRecord)?await json(installedRecord):{};
      const needsInstall = !local || (preset.profileSource==='manual' && (local.minecraft!==preset.version || local.loader!==preset.loader || previous.signature!==presetSignature)) || (preset.profileSource==='package'&&previous.signature!==presetSignature);
      if (needsInstall) {
        const setup = new AbortController();task=setup;
        phase({phase:'读取 '+preset.name+' 安装配置',busy:true});
        let input={name:id,minecraft:preset.version,loader:preset.loader,loaderVersion:preset.loaderVersion,fabricAPI:preset.fabricAPI,upgrade:await exists(path.dirname(metadata)),presetSignature},pack=null;
        try {
          if(preset.profileSource==='hxzup') {
            const {status,profile}=await readUpdateSource(preset.updateUrls,{signal:setup.signal,profile:true,log});
            if(status.maintenance)throw Error(preset.name+' 正在维护，发布后即可安装');
            input={...input,minecraft:profile.gameVersion,loader:profile.loader?.type||'',loaderVersion:profile.loader?.version||''};
          } else if(preset.profileSource==='package') {
            const file=path.join(dependencies,'downloads',preset.packageSha256+'.zip');
            await downloadMeasured('下载 '+preset.name+' 整合包',preset.packageUrl,file,{sha256:preset.packageSha256,signal:setup.signal});
            pack=await inspectPack(file);
          }
          if(input.loader&&!input.loaderVersion&&!pack){
            const releases=await catalog.loaders(input.minecraft,input.loader);
            input.loaderVersion=(releases.find(v=>v.stable)||releases[0])?.version||'';
            if(!input.loaderVersion)throw Error('没有适用的 '+input.loader+' 加载器版本');
          }
        } catch(error){phase({phase:'服务器安装未开始',busy:false,failed:true,failure:error.message});throw error;}
        finally {task=null;}
        await installGame(input,pack,true);
      }
    }
    if (
      !settings.gameRoot ||
      typeof id !== "string" ||
      /[\\/:]/.test(id) ||
      [".", ".."].includes(id)
    )
      throw Error("请先选择游戏目录和实例");
    if (
      await exists(
        inside(settings.gameRoot, `versions/${id}/.hxzl/install-request.json`)
      )
    )
      throw Error("此实例尚未安装完成，请在下载页面使用同一名称重试");
    const controller = new AbortController();
    task = controller;
    let fecEdge=null,offlineSession=null,unclaimedPaths=null;
    try {
      const cfg = {
        memoryMB: settings.defaultMemoryMB,
        width: 1280,
        height: 720,
        isolated: true,
        autoUpdate: preset?.autoUpdate || false,
        autoJoin: !!preset?.address && preset.autoJoin,
        serverAddress: preset?.address || "",
        ...settings.instanceSettings[id],
        ...(preset ? {updateUrls:preset.updateUrls,serverAddress:preset.address} : {})
      };
      if(preset?.updateRequired)cfg.autoUpdate=true;
      if(direct){cfg.autoJoin=direct.mode==='guest';cfg.serverAddress=direct.address||'';if(direct.mode==='guest')cfg.autoUpdate=false;}
      cfg.memoryMB = requestedHeap(settings,settings.instanceSettings[id],os.totalmem()/1048576,os.freemem()/1048576);
      if (joinServer) {
        if (!cfg.serverAddress) throw Error("请先在实例配置中填写服务器地址");
        cfg.autoJoin = true;
      }
      if (updateOnly || cfg.autoUpdate) {
        try {await updateInstance(id, cfg, controller.signal);}
        catch(error){
          if(updateOnly||error.code!=='HXZUP_OFFLINE'||controller.signal.aborted)throw error;
          await assertUpdateComplete(inside(settings.gameRoot,`versions/${id}`));
          if(!await askDecision('更新服务暂不可用','当前未连接到 HXZUP 服务。是否使用已安装的游戏继续？当前版本可能无法进入新版服务器。','启动已有版本',controller.signal))throw error;
          log('[HXZ UP] 用户选择启动已有版本：'+error.message);
        }
      }
      if (updateOnly) {
        phase({ phase: "更新检查完成", busy: false });
        return { ok: true };
      }
      const metadata = await readVersion(settings.gameRoot,id);
      let scanIncomplete=false;
      const risks = await installedModRisks(settings,id,metadata,{data,onError:error=>{
        scanIncomplete=true;
        log('[模组兼容检查] '+error.message);
      }});
      const proceed = await confirmModRisks(data,inside(settings.gameRoot,'versions/'+id),risks,items=>
        askDecision('已安装模组的兼容提醒','继续后，相同实例与配置将记住本次选择。','继续启动',controller.signal,{risks:items,instance:id}),{incomplete:scanIncomplete});
      if(!proceed){controller.abort();throw Error('用户取消启动');}
      if(direct?.mode==='host')lobby.setGame(await describeRoomInstance(settings.gameRoot,id,settings.instanceSettings,presetCatalog.list()));
      phase({ phase: "正在验证皮肤站账号", busy: true });
      let account;let authServer=SKIN,authMetadata;
      try{account=await ensureAccount();void rememberSkin(account);}catch(error){
        const cached=selected();if(!networkFailure(error)||!await cachedSkin(data,cached)||controller.signal.aborted)throw error;
        if(!await askDecision('皮肤站暂时无法连接','是否使用已验证的缓存角色与皮肤离线启动？离线模式不能通过在线服务器的账号验证。','离线启动',controller.signal))throw error;
        if(direct)throw Error('联机需要可验证的皮肤站角色，请恢复账号服务后重试');
        offlineSession?.close();offlineSession=await startOfflineSkin(data,cached);authServer=offlineSession.base;authMetadata=offlineSession.metadata;account={...cached,accessToken:randomUUID()};cfg.autoJoin=false;
        log('[账号] 用户确认使用已验证角色的离线缓存；自动进服已关闭');
      }
      phase({ phase: "准备外置登录组件", busy: true });
      const authAgent = await credentialsAgent(controller.signal);
      phase({ phase: "读取实例与选择 Java", busy: true });
      const java = await selectJava(metadata, controller.signal, cfg);
      if (!java) throw Error("没有找到 Java，请在设置中选择");
      const hxzreRequested=!direct&&settings.fecEnabled!==false&&preset?.fec?.enabled&&cfg.autoJoin;
      if(hxzreRequested){
        phase({phase:'正在检查 HXZRE 前向纠错',busy:true,detail:'正在确认服务器补偿节点和本机运行时',hxzre:{state:'checking',enabled:true}});
        try{
          fecEdge=await startFecEdge({resources,preset,signal:controller.signal,log});
          if(fecEdge){
            cfg.serverAddress=fecEdge.address;
            phase({phase:'HXZRE 已启用 · 正在准备游戏',busy:true,detail:'上传前向纠错补偿已接管服务器连接',hxzre:{state:'enabled',enabled:true,server:preset.id}});
          }else phase({phase:'HXZRE 未启用 · 使用原始连接',busy:true,detail:'服务器未提供可用补偿节点',hxzre:{state:'fallback',enabled:false,reason:'server-unconfigured'}});
        }catch(error){
          log('[FEC] edge 未启用，回退原始服务器地址：'+error.message);
          phase({phase:'HXZRE 未启用 · 已回退原始连接',busy:true,detail:'补偿节点不可用，游戏仍会继续启动',hxzre:{state:'fallback',enabled:false,reason:error.message}});
        }
      }else{
        const reason=settings.fecEnabled===false?'user-disabled':direct?'direct-session':'server-disabled';
        phase({phase:reason==='user-disabled'?'HXZRE 已关闭 · 使用原始连接':'使用原始连接 · HXZRE 未接管',busy:true,detail:reason==='user-disabled'?'你已关闭前向纠错补偿':'当前连接不需要 HXZRE',hxzre:{state:'disabled',enabled:false,reason}});
      }
      const command = await prepareLaunch({
        root: settings.gameRoot,
        id,
        java,
        settings: cfg,
        downloadConcurrency: settings.downloadConcurrency,
        account: { ...account },
        authAgent,authServer,authMetadata,
        signal: controller.signal,
        onProgress: value => phase({ ...value, busy: true })
      });
      if (controller.signal.aborted) throw Error("任务已取消");
      if(direct?.mode==='host'){
        const host=lobby.hostConfig();if(!host||host.instance!==id)throw Error('房间已关闭，请重新创建');
        stopDirectHelper=await prepareDirectHelper({resources,dependencies,metadata,command,config:host,signal:controller.signal,log});
      }
      phase({ phase: "正在启动游戏", busy: true });
      const paths=await windowsJavaPaths(command,settings.gameRoot,{signal:controller.signal,onLog:log});
      unclaimedPaths=paths;
      controller.signal.throwIfAborted();
      const gameStarted=Date.now(),gameLogs=[],startedRoot=settings.gameRoot;lastCrash=null;
      log('[内存] 当前 Java 最大堆 '+command.heapMB+' MB · '+command.architecture);
      const performanceEntry=performanceHistory.start({instance:id,root:startedRoot,preparationMs:gameStarted-preparationStarted,memoryMB:command.heapMB,javaVersion:command.javaVersion,architecture:command.architecture}).catch(error=>{log('启动统计未保存：'+error.message);return null;});let spawnFailed=false;
      const capture=line=>{if(direct?.mode==='host'){const ready=line.match(/\[HXZ-DIRECT\] READY (\d+)/);if(ready)lobby.markReady(ready[1]);if(line.includes('[HXZ-DIRECT] WAITING'))lobby.markWaiting();const helperError=line.match(/\[HXZ-DIRECT\] ERROR (.+)/);if(helperError)lobby.markError(helperError[1].split(']]>')[0].replace(/<\/?log4j:[^>]*>/g,'').trim());}gameLogs.push(redactDiagnostic(line,[...secrets]));if(gameLogs.length>5000)gameLogs.splice(0,gameLogs.length-5000);return false;};
      log("[启动] 实例: "+id+" · 目录: "+command.cwd+" · Java: "+command.command+" · 内存: "+cfg.memoryMB+" MB");
      const child = spawnGame(command.command, paths.args, {
        cwd: paths.cwd,
        windowsHide: true,
        shell: false
      });
      const session=sessions.add(child,{instance:id,root:startedRoot,cleanup:async()=>{try{offlineSession?.close();await fecEdge?.stop();}finally{await paths.close();}}});
      unclaimedPaths=null;
      child.once('spawn',()=>{
        emit({type:'game-window',action:settings.gameWindowAction});
        void withSettings(async()=>{
          const next={...settings,lastPlayed:{id,root:startedRoot,startedAt:gameStarted}};
          await writeJSON(configFile,next);settings=next;emit({type:'last-played',value:next.lastPlayed});
        }).catch(error=>log('最近游玩记录未保存：'+error.message));
        void personalPlaytime.start(child).catch(error=>log('游玩日历未保存：'+error.message));});
      child.once('exit',()=>{void personalPlaytime.stop(child).catch(error=>log('游玩日历未保存：'+error.message));});
      attachLog(child.stdout,capture);
      attachLog(child.stderr,capture);
      child.on("error", error => {
        spawnFailed=true;void errorReporter.capture({category:'game-launch',message:error.message,context:{instance:id}}).catch(()=>{});
        if(direct)void lobby.close('游戏启动失败，联机已关闭');
        offlineSession?.close();offlineSession=null;
        log("游戏启动失败: " + error.message);
        session.finish();
        void fecEdge?.stop();
        if(!task)phase({
          phase: "启动失败",
          busy: false,
          running: sessions.size>0,
          error: error.message
        });
      });
      child.on("close", (code, exitSignal) => {
        if(sessions.size<=1)emit({type:"game-window",action:"restore"});
        const stopped=session.stopped;void performanceEntry.then(key=>key&&performanceHistory.finish(key,{code,signal:exitSignal,stopped,failedToStart:spawnFailed})).catch(error=>log('启动统计未保存：'+error.message));
        if(direct)void lobby.close('游戏已退出，联机已关闭');
        offlineSession?.close();offlineSession=null;
        session.finish();
        void fecEdge?.stop();
        const crashed=!spawnFailed&&!stopped&&(code!==0||!!exitSignal);
        if(!task&&!spawnFailed)phase({
          phase: stopped ? "游戏已停止" : code === 0 ? "游戏已结束" : "游戏进程已退出",
          busy: false,
          running: sessions.size>0,
          failed: crashed,
          failure: crashed ? "游戏进程异常退出（" + (code==null?"信号 "+exitSignal:"退出码 "+code) + "）" : "",
          exitSession: crashed ? session.key : null,
          exitCode: code
        });
        log("游戏退出代码: " + code + " · 信号: " + (exitSignal||"无"));
        if(crashed) void crashReport({cwd:command.cwd,id,started:gameStarted,sessionKey:session.key,code,signal:exitSignal,logs:gameLogs,secrets:[...secrets],java:command.command,version}).then(report=>{
          lastCrash=report;
          emit({type:"game-crash",report});
          void errorReporter.capture({category:"game-crash",message:report.issue.title,detail:diagnosticText(report),context:{instance:id,java:command.command}}).catch(()=>{});
        }).catch(error=>log("诊断报告读取失败: "+error.message));
      });
      phase({ phase: "游戏运行中", busy: false, running: true });
      return { ok: true };
    } catch (error) {
      log(error.stack || error.message);
      phase({
        phase: controller.signal.aborted ? "任务已取消" : "启动未完成",
        busy: false,
        failed: !controller.signal.aborted,
        cancelled: controller.signal.aborted,
        failure: error.message
      });
      await unclaimedPaths?.close();
      if(direct){await stopDirectHelper?.();stopDirectHelper=null;await lobby.close('游戏启动未完成，联机已关闭');}
      // The edge is intentionally best-effort. It is stopped when launch
      // preparation fails before a child process exists.
      if(typeof fecEdge?.stop==='function')await fecEdge.stop();
      offlineSession?.close();offlineSession=null;throw error;
    } finally {
      controller.abort();
      task = null;
    }
  }
  async function installGame(input, pack = null, continuation = false) {
    busy();
    if (!settings.gameRoot) throw Error("先选择游戏目录");
    const id = String(input.name || "").trim();
    if (
      !/^[\p{L}\p{N}_ .-]{1,80}$/u.test(id) ||
      /[. ]$/.test(id) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id)
    )
      throw Error("实例名称无效");
    const request = installationRequest(input, pack);
    const controller = new AbortController();
    task = controller;
    if(!continuation)resetTaskLogs(id);
    phase({ phase: "准备安装 " + id, busy: true });
    let job;
    try {
      job = await beginInstall(settings.gameRoot, id, request, pack, input);
      const instance = job.stage;
      const marker = path.join(instance, ".hxzl/install-request.json");
      await writeJSON(marker, { request, pack: pack?.file || "" });
      const metadata = await catalog.gameMetadata(request.gameVersion,{signal:controller.signal,retryBudgetMs:120000});
      const java = await selectJava(metadata, controller.signal, settings.instanceSettings[id]||{});
      const configFile = path.join(instance, ".hxzl/installer-settings.json"),
        requestFile = path.join(instance, ".hxzl/game-profile.json");
      await writeJSON(requestFile, request);
      await writeJSON(configFile, {
        gameDir: settings.gameRoot,
        parallelDownloads: settings.downloadConcurrency
      });
      await fs.mkdir(path.join(instance, "updater"), { recursive: true });
      // Keep JVM bootstrap paths ASCII too; application paths travel as UTF-8 payloads.
      for(const [source,name] of [['installer/game-installer.jar','game-installer.jar'],['hxzup/updater-1.0.3.jar','updater.jar']])
        await fs.copyFile(path.join(resources,source),path.join(instance,'.hxzl',name));
      const javaInfo=await inspectJava(java);
      log(`[安装环境] 启动器 ${process.arch} · 系统 ${systemArchitecture()} · Java ${javaInfo.version} ${javaInfo.arch} · MC ${request.gameVersion} · ${request.loader.type||'原版'} ${request.loader.version}`);
      await runProcess(
        java,
        [
          "-Xmx768m",
          "-Djava.awt.headless=true",
          "-Dfile.encoding=UTF-8",
          "-Dstdout.encoding=UTF-8",
          "-Dstderr.encoding=UTF-8",
          "-Dsun.stdout.encoding=UTF-8",
          "-Dsun.stderr.encoding=UTF-8",
          "-Dhxz.launcher.official=" + (settings.downloadMode === "official"),
        "-Dhxz.download.limitBytes=" + Math.round(settings.downloadSpeedMBps*1048576),
        "-Dhxz.download.limitFile64=" + Buffer.from(downloadLimitFile,"utf8").toString("base64"),
          "-cp",
          [
            ".hxzl/game-installer.jar",
            ".hxzl/updater.jar"
          ].join(path.delimiter),
          "up.hxz.LauncherInstall",
          ...[path.join(instance, "updater"), requestFile, configFile].map(javaPathArgument)
        ],
        instance,
        controller.signal,
        true
      );
      let update = { hxzup: false, updateUrls: [] };
      if (pack) {
        phase({ phase: "写入整合包文件", busy: true });
        update = await extractPack(pack, instance, {
          signal: controller.signal,
          onProgress: p => phase({ ...p, busy: true }),
          includeOptional: input.includeOptional !== false,
          downloadConcurrency: settings.downloadConcurrency
        });
      }
      if(input.fabricAPI) {
        phase({phase:'准备 Fabric API',busy:true});
        const files=await modPlan({minecraft:request.gameVersion,loader:request.loader.type},'P7dR8mSH',null,{versions:catalog.modVersions,version:catalog.modVersion});
        for(const f of files)await downloadMeasured('下载 Fabric API · '+f.filename,f.url,path.join(instance,'mods',f.filename),{sha512:f.hashes.sha512,size:f.size,signal:controller.signal});
        const keep=new Set(files.map(f=>f.filename));
        for(const name of await fs.readdir(path.join(instance,'mods')))if(/^fabric-api-[\w.+-]+\.jar$/.test(name)&&!keep.has(name))await fs.rm(path.join(instance,'mods',name));
      }
      if(input.presetSignature)await writeJSON(path.join(instance,'.hxzl/server-preset.json'),{signature:input.presetSignature});
      if(input.world){
        phase({phase:'导入社区世界',busy:true});
        if(!pack)await extractWorldArchive(input.world.archive,path.join(instance,'saves/社区世界'),{signal:controller.signal,expectedHash:input.world.sha256,progress:value=>phase({...value,phase:'导入社区世界',busy:true})});
        else {let found=false;for(const entry of await fs.readdir(path.join(instance,'saves'),{withFileTypes:true}).catch(()=>[]))if(entry.isDirectory()&&!entry.isSymbolicLink()&&await exists(inside(instance,'saves/'+entry.name+'/level.dat')))found=true;if(!found)throw Error('整合包内没有世界存档，请联系作者补充');}
        await putWorldReceipt(instance,input.world);
      }
      if (update.hxzup)
        for (const name of ["updater-1.0.3.jar", "launcher-agent.jar"]) {
          const target = path.join(instance, "updater", name);
          if (!(await exists(target)))
            await fs.copyFile(path.join(resources, "hxzup", name), target);
        }
      await withSettings(async () => {
      settings.instanceSettings[id] = {
        memoryMB: settings.defaultMemoryMB,
        favorite: false,
        width: 1280,
        height: 720,
        isolated: true,
        fullscreen: false,
        jvmArgs: [],
        coverPositionX: 50,
        coverPositionY: 50,
        coverZoom: 1,
        ...(!presetCatalog.list().some(p=>p.id===id) ? {autoUpdate:update.hxzup,updateUrls:update.updateUrls} : {}),
        ...settings.instanceSettings[id],
        ...(input.world?{isolated:true,autoUpdate:false,autoJoin:false}: {})
      };
      settings.selectedInstance = id;
      await writeJSON(
        configFile.replace("installer-settings.json", "installed.json"),
        { request, pack: pack?.name || "", hxzup: update.hxzup }
      );
      await fs.rm(marker, { force: true });
      controller.signal.throwIfAborted();
      await writeJSON(path.join(data, "settings.json"), settings);
      });
      // Seed HXZUP's verified game receipt using final paths, so the first
      // server update does not reinstall the very same loader a second time.
      const finalInstance=inside(settings.gameRoot,'versions/'+id);
      await writeJSON(path.join(instance,'updater/.updater/local-game-profile.json'),{
        ...request,installedVersion:id,gameDirectory:path.resolve(settings.gameRoot),
        gameRunDirectory:finalInstance,instanceDirectory:finalInstance,
        installedMetadataHash:await hash(path.join(instance,id+'.json')),
        installedJarHash:await hash(path.join(instance,id+'.jar'))
      });
      await job.commit();
      phase({
        phase: "安装完成" + (update.hxzup ? " · 已启用 HXZ UP 自动更新" : ""),
        busy: continuation
      });
      return { id, ...update };
    } catch (error) {
      await job?.save(
        controller.signal.aborted ? "paused" : "failed",
        error.message
      );
      log(error.stack || error.message);
      phase({
        phase: controller.signal.aborted
          ? "任务已取消"
          : "安装已暂停，可在任务详情继续或清理",
        busy: false,
        failed: !controller.signal.aborted,
        cancelled: controller.signal.aborted,
        failure: error.message
      });
      throw error;
    } finally {
      controller.abort();
      task = null;
    }
  }
  async function packView(file) {
    const pack = await inspectPack(file);
    return {
      ...pack,
      files: undefined,
      fileCount: pack.files.length + (pack.overrideCount || 0)
    };
  }
  let stopDirectHelper=null;
  async function worldRecord(id){
    if(!/^[\w-]{1,100}$/.test(id||''))throw Error('世界编号无效');
    const session=await actions['community.connect']({}),record=await remoteJSON(session.base+'/api/hub/records/'+id,{headers:{Authorization:'Bearer '+session.token},signal:AbortSignal.timeout(12000)});
    if(record.kind!=='world'||record.status!=='published'||!/^https?:\/\//.test(record.data?.source)||!/^[a-f0-9]{64}$/i.test(record.data.sha256))throw Error('世界尚未发布或缺少可校验的下载地址');
    return record;
  }
  let lobby;
  const relayClient=createRelayClient({session:()=>actions['community.connect']({}),emit:patch=>{if(lobby)emit({type:'lobby',value:{...lobby.status(),...patch}});}});
  lobby=createDirectLobby({relayClient,p2pRuntime,p2pSession:()=>actions['community.connect']({}),emit:event=>{if(event.value.mode==='idle'){void stopDirectHelper?.();stopDirectHelper=null;}emit(event);},request:async(route,options={})=>{
    const session=await actions['community.connect']({});
    try{return await remoteJSON(session.base+route,{method:options.method||'GET',headers:{Authorization:'Bearer '+session.token,'Content-Type':'application/json'},...(options.body?{body:JSON.stringify(options.body)}:{}),signal:AbortSignal.timeout(12000)});}
    catch(error){if(error.status===404)throw Error('社区服务端尚未安装联机权限扩展，请联系管理员；加入已有房间不受影响');throw error;}
  }});
  const assetExporter=createAssetExporter({choose:async(name,ext)=>{const value=await dialog.showSaveDialog(window(),{defaultPath:name,filters:[{name:'创作素材',extensions:[ext]}]});return value.canceled?null:value.filePath;}});
  const actions = {
    'errors.report':input=>errorReporter.capture(input),
    'errors.status':()=>errorReporter.status(),
    'errors.flush':()=>errorReporter.flush(),
    'errors.clear':()=>errorReporter.clear(),
    'game.sessions':()=>sessions.list(),
    'servers.status':input=>serverConnection.status(input),
    async 'hxzre.test'(){const presets=await presetCatalog.refresh();return {items:await Promise.all(presets.map(async preset=>{let edge;try{edge=await startFecEdge({resources,preset,probeTimeout:3500});return {id:preset.id,name:preset.name,ok:!!edge,detail:edge?'MC 双向传输已验证':'服务器未配置 HXZRE',latency:edge?.status?.latency};}catch(error){return {id:preset.id,name:preset.name,ok:false,detail:error.message};}finally{await edge?.stop();}}))};},
    async 'hxzre.status'(){
      const manifestFile=path.join(resources,'hxzre','module.json');
      const binaryFile=path.join(resources,'hxzre','bin','mc-tcp-fec.exe');
      try{
        const manifest=JSON.parse(await fs.readFile(manifestFile,'utf8'));
        const bytes=await fs.readFile(binaryFile);
        const digest=createHash('sha256').update(bytes).digest('hex');
        const platform=process.platform+'-'+process.arch;
        return {embedded:true,id:manifest.id,version:manifest.version,platform,entrypoint:manifest.entrypoints?.['windows-x64']||'',verified:digest===String(manifest.sha256||'').toLowerCase(),available:platform==='win32-x64'&&digest===String(manifest.sha256||'').toLowerCase(),sha256:digest};
      }catch(error){return {embedded:false,available:false,verified:false,error:error?.message||'HXZRE 模块不可用'};}
    },
    'asset.export':input=>assetExporter.invoke(input),
    ...createMusicService({data,dialog,window,netease,identity:async()=>{
      const s=await actions['community.connect']({});
      const permission=await remoteJSON(s.base+'/api/music/access',{headers:{Authorization:'Bearer '+s.token},signal:AbortSignal.timeout(12000)});
      return {base:s.base,uid:s.user.uid,allowed:permission.allowed};
    }}),
    'lobby.status':()=>lobby.status(),
    'lobby.p2pTest':()=>testP2P({session:()=>actions['community.connect']({}),runtime:p2pRuntime}),
    'lobby.adapters':()=>lobby.adapters(),
    'lobby.access':()=>lobby.access(),
    'lobby.rooms':()=>lobby.rooms(),
    'lobby.grants':()=>lobby.grants(),
    'lobby.grant':input=>lobby.grant(input),
    'lobby.inspect':input=>lobby.inspect(input.invite,input.method,input.allowRelay!==false&&settings.communityRelayEnabled!==false),
    'lobby.plan':async input=>roomInstancePlan(settings.gameRoot,parseInvitation(input.invite),settings.instanceSettings,await presetCatalog.refresh(),input.instance),
    async 'lobby.host'(input){busy();const game=instanceTarget(await readVersion(settings.gameRoot,input.instance));if(!/^(?:1\.(?:2\d|[3-9]\d)|(?:2[6-9]|[3-9]\d)\.)/.test(game.minecraft))throw Error('自动开放世界目前支持 Java 版 1.20 及以后版本');if(!await exists(path.join(resources,'direct-lobby/direct-lobby.jar')))throw Error('联机助手未完整安装，请重新解压启动器');return lobby.host({...input,allowRelay:input.allowRelay!==false&&settings.communityRelayEnabled!==false,game:await describeRoomInstance(settings.gameRoot,input.instance,settings.instanceSettings,presetCatalog.list()),version:game.minecraft,loader:game.loader});},
    async 'lobby.join'(input){busy();const target=parseInvitation(input.invite),plan=await roomInstancePlan(settings.gameRoot,target,settings.instanceSettings,await presetCatalog.refresh(),input.instance);
      if(plan.download){if(!input.install)throw Error('需要先确认安装房间所需的游戏');if(plan.preset)await launch(plan.instance,true);else await installGame({name:plan.instance,minecraft:plan.game.minecraft,loader:plan.game.loader,loaderVersion:plan.game.loaderVersion});}
      await readVersion(settings.gameRoot,plan.instance);
      if(target.game&&!compatibleRoomGame(await describeRoomInstance(settings.gameRoot,plan.instance,settings.instanceSettings,presetCatalog.list()),target.game))throw Error('下载的整合包与房主清单仍不一致，请让房主与伙伴更新到同一版本；已下载文件会保留。');
      return lobby.join({...input,allowRelay:input.allowRelay!==false&&settings.communityRelayEnabled!==false,instance:plan.instance,game:target.game});},
    'lobby.close':()=>lobby.close(),
    async 'lobby.launch'(input){const host=lobby.hostConfig(),guest=lobby.guestConfig();const direct=host&&input.instance===host.instance?{mode:'host'}:guest&&input.instance===guest.instance?{mode:'guest',address:guest.address}:null;if(!direct)throw Error('请先创建房间或检测邀请并加入');try{return await launch(input.instance,false,false,direct);}catch(error){await lobby.close('游戏启动未完成，联机已关闭');throw error;}},
    async "decision.reply"({id,accepted}){const reply=decisions.get(id);if(reply)reply(accepted===true);return {ok:true};},
    async "catalog.versions"() {
      return catalog.versions();
    },
    async 'download.sources'(){return downloadNodeStatus();},
    async 'download.probe'(input){return probeDownloadNodes(Array.isArray(input.ids)?input.ids:undefined);},
    async 'download.probe.cancel'(){cancelNodeProbe();return downloadNodeStatus();},
    async "catalog.loaders"(input) {
      return catalog.loaders(input.minecraft, input.loader);
    },
    async "catalog.packs"(input) {
      return catalog.searchPacks(input.query, input.offset);
    },
    async "catalog.packVersions"(input) {
      return catalog.packVersions(input.id);
    },
    async "install.list"() {
      return listInstalls(settings.gameRoot);
    },
    async "install.discard"(input) {
      busy();
      await discardInstall(settings.gameRoot, input.id);
      return { ok: true };
    },
    async "install.resume"(input) {
      busy();
      const job = (await listInstalls(settings.gameRoot)).find(
        j => j.id === input.id
      );
      if (!job) throw Error("未找到安装任务");
      const i = job.identity;
      const pack = i.pack ? await inspectPack(i.pack) : null;
      return installGame(
        {
          name: job.id,
          minecraft: i.request.gameVersion,
          loader: i.request.loader.type,
          loaderVersion: i.request.loader.version,
          includeOptional: i.includeOptional
          ,fabricAPI:i.fabricAPI,upgrade:i.upgrade,presetSignature:i.presetSignature,world:i.world
        },
        pack
      );
    },
    async "game.install"(input) {
      return installGame(input);
    },
    async 'world.plan'(input){
      const record=await worldRecord(input.record),templates=[];
      if(record.data.loader&&(record.data.packageType||'world')==='world'&&settings.gameRoot)for(const item of await scanInstances(settings.gameRoot)){
        if(item.error||settings.instanceSettings[item.id]?.isolated===false)continue;
        try{const meta=await readVersion(settings.gameRoot,item.id),target=instanceTarget(meta);if(target.minecraft===record.data.version&&target.loader===record.data.loader&&loaderVersion(meta,target.loader)===record.data.loaderVersion)templates.push({id:item.id,name:item.name||item.id});}catch{}
      }
      return {record,templates};
    },
    async 'world.import'(input){
      busy();if(input.confirmed!==true)throw Error('请先确认创建隔离实例');if(!settings.gameRoot)throw Error('请先选择游戏目录');
      const root=settings.gameRoot,record=await worldRecord(input.record),info=record.data,id=String(input.name||'').trim();
      if(record.revision!==input.revision)throw Error('地图版本已变化，请重新查看后导入');
      if(!/^[\p{L}\p{N}_ .-]{1,80}$/u.test(id)||/[. ]$/.test(id)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id))throw Error('实例名称无效');
      if(['__proto__','prototype','constructor'].includes(id)||presetCatalog.list().some(v=>v.id===id))throw Error('请使用新的世界实例名称，不可占用默认服务器名称');
      if(await exists(inside(root,'versions/'+id)))throw Error('同名实例已存在，请换一个名称');
      if(record.lease&&record.lease.uid!==((await actions['community.connect']({})).user.uid))throw Error('另一位玩家正在接力，请等待交接完成');
      let template='';if(info.loader&&(info.packageType||'world')==='world'){
        template=String(input.template||'');if(!template||settings.instanceSettings[template]?.isolated===false)throw Error('请选择一个已安装并开启隔离的整合包作为模板');
        const meta=await readVersion(root,template),target=instanceTarget(meta);if(target.minecraft!==info.version||target.loader!==info.loader||loaderVersion(meta,target.loader)!==info.loaderVersion)throw Error('所选模板与世界要求的游戏/加载器版本不一致');
        if((await listInstalls(root)).some(job=>job.id===template))throw Error('所选模板还有未完成安装');
      }
      const file=path.join(dependencies,'downloads',info.sha256+(info.packageType==='modpack'?'.mrpack':'.zip')),controller=new AbortController(),world={archive:file,record:record.id,revision:record.revision,title:record.title,sha256:info.sha256};let pack=null;task=controller;
      try{
        resetTaskLogs(id);phase({phase:'下载社区世界',busy:true});
        await downloadMeasured('下载社区世界',info.source,file,{sha256:info.sha256,maxSize:2*1024**3,signal:controller.signal});
        if(info.packageType==='modpack'){
          pack=await inspectPack(file);if(pack.minecraft!==info.version||pack.loader!==(info.loader||'')||info.loader&&pack.loaderVersion!==info.loaderVersion)throw Error('整合包清单与作者声明的版本不一致，请联系作者修正');
        }else await inspectWorldArchive(file,{signal:controller.signal});
        if(template){
          const value=await cloneInstance(root,template,id,{template:true,signal:controller.signal,progress:v=>phase({...v,phase:'复制世界运行环境',busy:true}),prepare:async stage=>{await extractWorldArchive(file,path.join(stage,'saves/社区世界'),{signal:controller.signal,expectedHash:info.sha256,progress:v=>phase({...v,phase:'导入社区世界',busy:true})});await putWorldReceipt(stage,world);}});
          await withSettings(async()=>{settings.instanceSettings[id]={...settings.instanceSettings[template],isolated:true,autoUpdate:false,autoJoin:false,favorite:false};settings.selectedInstance=id;await writeJSON(configFile,settings);});phase({phase:'世界已导入独立实例',busy:false});return value;
        }
      }catch(error){phase({phase:'世界导入未完成',busy:false,failed:!controller.signal.aborted,failure:error.message});throw error;}
      finally{controller.abort();task=null;}
      return installGame({name:id,minecraft:info.version,loader:info.loader||'',loaderVersion:info.loaderVersion||'',world},pack,true);
    },
    async 'world.export'(input){
      busy();if(settings.instanceSettings[input.id]?.isolated===false)throw Error('请先开启实例隔离');
      await readVersion(settings.gameRoot,input.id);
      const root=inside(settings.gameRoot,'versions/'+input.id),world=String(input.world||'');if(!world||/[\\/:]/.test(world)||world==='.'||world==='..')throw Error('请选择世界存档');
      const picked=await dialog.showSaveDialog(window(),{defaultPath:world+'.zip',filters:[{name:'世界存档',extensions:['zip']}]});if(picked.canceled||!picked.filePath)return null;
      const controller=new AbortController();task=controller;
      try{phase({phase:'导出世界快照',busy:true});const value=await exportWorld(inside(root,'saves/'+world),picked.filePath,{signal:controller.signal,progress:v=>phase({...v,phase:'导出世界快照',busy:true})});phase({phase:'世界快照已导出',busy:false});shell.showItemInFolder(value.file);return value;}
      catch(error){phase({phase:'世界快照未导出',busy:false,failed:!controller.signal.aborted,failure:error.message});throw error;}finally{controller.abort();task=null;}
    },
    async "pack.choose"() {
      const r = await dialog.showOpenDialog(window(), {
        properties: ["openFile"],
        filters: [
          {
            name: "Minecraft 整合包",
            extensions: ["mrpack", "zip", "modpack", "pack", "instance"]
          },
          { name: "所有文件", extensions: ["*"] }
        ]
      });
      return r.canceled ? null : packView(r.filePaths[0]);
    },
    async "pack.inspect"(input) {
      return packView(input.file);
    },
    async "pack.install"(input) {
      const pack = await inspectPack(input.file);
      return installGame(input, pack);
    },
    async "pack.download"(input) {
      busy();
      const controller = new AbortController();
      task = controller;
      resetTaskLogs();
      phase({ phase: "正在获取整合包", busy: true });
      try {
        const releases = await catalog.packVersions(input.project);
        const release = releases.find(v => v.id === input.version);
        const f =
          release?.files.find(
            f => f.primary && f.filename.endsWith(".mrpack")
          ) || release?.files.find(f => f.filename.endsWith(".mrpack"));
        if (!f || !/^[a-f0-9]{40}$/i.test(f.hashes?.sha1 || ""))
          throw Error("未找到可校验的整合包文件");
        const file = path.join(dependencies, "downloads", f.hashes.sha1 + ".mrpack");
        let received = 0,
          last = 0;
        await download(f.url, file, {
          sha1: f.hashes.sha1,
          sha512: f.hashes.sha512,
          size: f.size,
          signal: controller.signal,
          onProgress: n => {
            received += n;
          },
          onTransfer: transfer => {
            if (Date.now() - last > 200 || transfer.verified) {
              last = Date.now();
              phase({
                phase: "下载整合包",
                busy: true,
                completed: transfer.bytes,
                total: transfer.total,
                unit: "bytes",
                received,
                activeFiles: [f.filename],
                detail: transfer.verified ? "校验通过" : transfer.source
              });
            }
          }
        });
        phase({ phase: "读取整合包配置", busy: true });
        const view = await packView(file);
        phase({ phase: "整合包下载完成", busy: false });
        return view;
      } catch (error) {
        log(error.stack || error.message);
        phase({
          phase: controller.signal.aborted ? "任务已取消" : "整合包下载失败",
          busy: false,
          failed: !controller.signal.aborted,
          cancelled: controller.signal.aborted,
          failure: error.message
        });
        throw error;
      } finally {
        controller.abort();
        task = null;
      }
    },
    async "community.status"(input = {}) {
      try {
        const value = await remoteJSON(
          endpoint(input.url || settings.communityUrl) + "/health"
        );
        if (!value.ok) throw Error("地址不是社区服务");
        return { ok: true, version: value.version };
      } catch (error) {
        return {
          ok: false,
          error:
            "无法连接社区服务。请运行独立服务端，并确认地址和端口。" +
            error.message
        };
      }
    },
    async "media.choose"(input={}){
      const kind=input.kind==='music'?'music':'visual';
      const r=await dialog.showOpenDialog(window(),{properties:['openFile'],filters:[{name:kind==='music'?'背景音乐':'图片或视频',extensions:kind==='music'?['mp3','ogg','wav','m4a']:['png','jpg','jpeg','webp','mp4','webm']}]});
      if(r.canceled)return null;return importMedia(data,r.filePaths[0],kind);
    },
    async "background.choose"(input={}) {
      if(['wallpaper','image','video'].includes(input.kind)){
        const extensions=input.kind==='image'?['png','jpg','jpeg','webp']:input.kind==='video'?['mp4','webm']:['png','jpg','jpeg','webp','mp4','webm'];
        const result=await dialog.showOpenDialog(window(),{properties:['openFile'],filters:[{name:input.kind==='video'?'动态壁纸':'桌面壁纸',extensions}]});
        return result.canceled?null:importMedia(data,result.filePaths[0],input.kind);
      }
      const r = await dialog.showOpenDialog(window(), {
        properties: ["openFile"],
        filters: [
          { name: "背景图片", extensions: ["png", "jpg", "jpeg", "webp"] }
        ]
      });
      if (r.canceled) return null;
      const file = r.filePaths[0],
        stat = await fs.stat(file);
      if (stat.size > 8 * 1024 * 1024) throw Error("背景图片不能超过 8 MB");
      const ext = path.extname(file).slice(1).toLowerCase();
      return (
        "data:image/" +
        (ext === "jpg" ? "jpeg" : ext) +
        ";base64," +
        (await fs.readFile(file)).toString("base64")
      );
    },
    async 'server.refresh'(){await presetCatalog.refresh({force:true,strict:true});return true;},
    async 'monitor.targets'() {
      // Read the catalog without rescanning the player's instances or disk.
      await presetCatalog.refresh();
      return presetCatalog.list().map(({id,name,address})=>({id,name,address}));
    },
    async state(input = {}) {
      if (!input.localOnly) await presetCatalog.refresh();
      const presets=presetCatalog.list();
      const local = await scanInstances(settings.gameRoot);
      const instances = [
        ...presets.map(p => ({
          ...p,
          ...local.find(i => i.id === p.id),
          installed: local.some(i => i.id === p.id && !i.error),
          name: p.name
        })),
        ...local.filter(i => !presets.some(p => p.id === i.id))
      ];
      return {
        settings,
        accounts: accounts.map(accountView),
        instances: instances.filter(i => i.builtin || !settings.hiddenInstances.includes(instanceKey(settings.gameRoot, i.id))),
        persistentCredentials: persistent,
        system: {
          memoryMB: Math.floor(os.totalmem() / 1048576),
          freeMemoryMB: Math.floor(os.freemem() / 1048576),
          platform: process.platform
        },
        running: sessions.size>0,sessions:sessions.list()
      };
    },
    async "settings.save"(input, imported, previousGame) {
      if (Object.keys(input).some(k => !LIVE_SETTINGS.has(k))) busy();
      const nextSettings={...settings,columns:Object.fromEntries(Object.entries(settings.columns).map(([key,value])=>[key,{...value}])),instanceSettings:{...settings.instanceSettings}};
      Object.assign(nextSettings,workspacePatch(settings,input),wallpaperPatch(settings,input));
      if(input.themeChange){
        const look=changeDesktopTheme(settings,input.themeChange);
        nextSettings.desktopThemes=look.desktopThemes;input={...input,...look};
      }
      if(input.desktopBackdrop!=null){
        if(!['scene','plain'].includes(input.desktopBackdrop))throw Error('背景类型无效');
        nextSettings.desktopBackdrop=input.desktopBackdrop;
      }
      if(input.cardPlacements!=null)nextSettings.cardPlacements=normalizeCardPlacements(input.cardPlacements);
      if(input.widgets!=null)nextSettings.widgets=normalizeWidgets(input.widgets);
      if(input.cardLayouts!=null)nextSettings.cardLayouts=normalizeCardLayouts(input.cardLayouts);
      if(input.cardStyle!=null){
        const style={...settings.cardStyle,...input.cardStyle};
        nextSettings.cardStyle={...settings.cardStyle,...normalizeCardStyle(style)};
        nextSettings.columns.workspace.opacity=nextSettings.cardStyle.opacity;
      }
      if (input.fontSize != null) {
        if (
          !Number.isInteger(input.fontSize) ||
          input.fontSize < 13 ||
          input.fontSize > 22
        )
          throw Error("字号范围 13–22");
        nextSettings.fontSize = input.fontSize;
      }
      for (const key of ["accentColor", "backgroundColor"])
        if (input[key] != null) {
          if (input[key] && !/^#[a-f0-9]{6}$/i.test(input[key]))
            throw Error("颜色格式无效");
          nextSettings[key] = input[key];
        }
      for(const key of ['backgroundVideo','defaultCover','backgroundMusic']){
        const value=input[key];if(value==null)continue;
        if(value&&(!mediaReference(value)||(key==='backgroundVideo'&&!/\.(mp4|webm)$/i.test(value))||!await exists(mediaPath(data,value))))throw Error('媒体文件无效或已删除');
        nextSettings[key]=value;
      }
      if(['original','balanced','efficient'].includes(input.videoQuality))nextSettings.videoQuality=input.videoQuality;
      if(input.musicPlayMode!=null){if(!['list','single','shuffle'].includes(input.musicPlayMode))throw Error('播放模式无效');nextSettings.musicPlayMode=input.musicPlayMode;}
      if(input.musicVolume!=null)nextSettings.musicVolume=Math.max(0,Math.min(1,Number(input.musicVolume)||0));
      if(input.animationSpeed!=null){if(![0,.5,1,1.5,2].includes(input.animationSpeed))throw Error('动画速度无效');nextSettings.animationSpeed=input.animationSpeed;}
      if (input.backgroundImage != null) {
        if (input.backgroundImage.length > 12 * 1024 * 1024)
          throw Error("背景图片过大");
        if (
          input.backgroundImage && !(mediaReference(input.backgroundImage)&&/\.(png|jpe?g|webp)$/i.test(input.backgroundImage))&&
          !/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(
            input.backgroundImage
          )
        )
          throw Error("背景图片无效");
        nextSettings.backgroundImage = input.backgroundImage;
      }
      if (input.backgroundOpacity != null)
        nextSettings.backgroundOpacity = Math.max(
          0.2,
          Math.min(1, Number(input.backgroundOpacity) || 0)
        );
      for (const key of ["backgroundPositionX", "backgroundPositionY"])
        if (input[key] != null)
          nextSettings[key] = Math.max(0, Math.min(100, Number(input[key]) || 0));
      if (["cover", "contain", "100% 100%"].includes(input.backgroundFit))
        nextSettings.backgroundFit = input.backgroundFit;
      if (["standard", "compact", "wide"].includes(input.layout))
        nextSettings.layout = input.layout;
      if (input.downloadConcurrency != null)
        nextSettings.downloadConcurrency = validateDownloadConcurrency(
          input.downloadConcurrency
        );
      if(input.downloadSpeedMBps!=null)nextSettings.downloadSpeedMBps=validateDownloadSpeed(input.downloadSpeedMBps);
      if (input.downloadMode) {
        nextSettings.downloadMode =
          input.downloadMode === "official" ? "official" : "domestic";

      }
      if (input.hxzupPopup != null) {
        if (typeof input.hxzupPopup !== "boolean")
          throw Error("更新弹窗设置无效");
        nextSettings.hxzupPopup = input.hxzupPopup;
      }
      for(const key of ['fecEnabled','communityRelayEnabled']){
        if(!Object.hasOwn(input,key))continue;
        if(typeof input[key]!=='boolean')throw Error('连接开关需要布尔值');
        nextSettings[key]=input[key];
      }
      if(input.shortcuts!=null)nextSettings.shortcuts=normalizeShortcuts(input.shortcuts);
      if(input.gameWindowAction!=null){if(!['keep','minimize','hide'].includes(input.gameWindowAction))throw Error('游戏窗口操作无效');nextSettings.gameWindowAction=input.gameWindowAction;}
      for (const key of ['keepLauncherAvailable','autoReportErrors','shortcutEnabled','voiceOverlay','gameSleep','memoryOptimization','onboardingDone','chinesePaths','confirmUnsaved','instancesCollapsed','promptJavaDownload','showCover'])
        if (typeof input[key] === 'boolean') nextSettings[key] = input[key];
      if (input.chatHistoryDays != null) {
        if (![0,1,3,5,7,30].includes(input.chatHistoryDays)) throw Error('聊天记录范围无效');
        nextSettings.chatHistoryDays = input.chatHistoryDays;
      }
      if (input.simpleHome != null) nextSettings.simpleHome = !!input.simpleHome;
      if (input.autoCheckUpdates != null)
        nextSettings.autoCheckUpdates = !!input.autoCheckUpdates;
      if (input.memoryMode != null) {
        if (!["auto", "manual"].includes(input.memoryMode))
          throw Error("内存分配方式无效");
        nextSettings.memoryMode = input.memoryMode;
      }
      if (input.defaultMemoryMB != null) {
        if (
          !Number.isInteger(input.defaultMemoryMB) ||
          input.defaultMemoryMB < 512 ||
          input.defaultMemoryMB > 131072
        )
          throw Error("默认内存范围为 512–131072 MB");
        nextSettings.defaultMemoryMB = input.defaultMemoryMB;
      }
      if (input.voiceMode != null) {
        if (!["open", "push-to-talk"].includes(input.voiceMode))
          throw Error("语音麦克风模式无效");
        nextSettings.voiceMode = input.voiceMode;
      }
      if (input.voiceKey != null) {
        if (
          typeof input.voiceKey !== "string" ||
          !/^[A-Za-z][A-Za-z0-9+_:-]{0,63}$/.test(input.voiceKey)
        )
          throw Error("语音按键无效");
        nextSettings.voiceKey = input.voiceKey;
      }
      if (input.voiceSounds != null) nextSettings.voiceSounds = !!input.voiceSounds;
      if(input.blueprintInstance!=null){if(typeof input.blueprintInstance!=="string"||input.blueprintInstance.length>250)throw Error("默认蓝图实例无效");nextSettings.blueprintInstance=input.blueprintInstance;}
      if (input.hiddenLinks != null) {
        if (
          !Array.isArray(input.hiddenLinks) ||
          input.hiddenLinks.length > 20 ||
          input.hiddenLinks.some(
            value => typeof value !== "string" || value.length > 80
          )
        )
          throw Error("隐藏栏目设置无效");
        nextSettings.hiddenLinks = [...new Set(input.hiddenLinks)].filter(
          value =>
            value !== "/" && value !== "/settings" && value !== "/appearance"
        );
      }
      if (input.pinnedLinks != null) {
        if (!Array.isArray(input.pinnedLinks)) throw Error('导航设置无效');
        nextSettings.pinnedLinks = [...new Set(input.pinnedLinks.filter(value=>pinnable.includes(value)))];
      }
      if (input.columns != null) {
        if (typeof input.columns !== "object" || Array.isArray(input.columns))
          throw Error("栏目设置无效");
        for (const name of ["sidebar", "workspace", "dock"]) {
          const value = input.columns[name];
          if (value == null) continue;
          if (
            typeof value.visible !== "boolean" ||
            typeof value.label !== "string" ||
            value.label.length > 80 ||
            (value.color && !/^#[a-f0-9]{6}$/i.test(value.color))
          )
            throw Error("栏目设置无效");
          nextSettings.columns[name] = {
            visible: value.visible,
            color: value.color || "",
            opacity: Math.max(0.2, Math.min(1, Number(value.opacity) || 0)),
            label: value.label
          };
          if (name === 'workspace') nextSettings.cardStyle = {...nextSettings.cardStyle, opacity:nextSettings.columns[name].opacity};
        }
        nextSettings.columns.workspace.visible = true;
      }
      if (input.updateFeed != null)
        nextSettings.updateFeed = input.updateFeed
          ? endpoint(input.updateFeed)
          : "";
      if (input.gameRoot != null) {
        if (
          typeof input.gameRoot !== "string" ||
          !path.isAbsolute(input.gameRoot)
        )
          throw Error("请通过文件夹选择器设置游戏目录");
        await noLinks(input.gameRoot);
        nextSettings.gameRoot = path.resolve(input.gameRoot);
        if (nextSettings.gameRoot !== settings.gameRoot) {
          const local = await scanInstances(nextSettings.gameRoot);
          if (!local.some(i => i.id === nextSettings.selectedInstance) && !presetCatalog.list().some(i => i.id === nextSettings.selectedInstance)) {
            nextSettings.selectedInstance = local.find(i => !i.error)?.id || presetCatalog.list()[0]?.id || '';
          }
        }
      }
      if (input.communityUrl != null) {
        nextSettings.communityUrl = endpoint(input.communityUrl);

      }
      if (input.javaPath != null) {
        if (input.javaPath) await inspectJava(input.javaPath);
        nextSettings.javaPath = input.javaPath;
      }
      for (const name of ["selectedInstance", "selectedAccount", "theme"])
        if (typeof input[name] === "string" && input[name].length < 300)
          nextSettings[name] = input[name];
      for (const key of ["linkingDiscovered", "showLinking"]) if (typeof input[key] === "boolean") nextSettings[key] = input[key];
      if (input.instance) {
        const { id, ...v } = input.instance;
        if (typeof id !== "string" || !id || /[\\/:]/.test(id))
          throw Error("无效实例");
        if (
          !Number.isInteger(v.memoryMB) ||
          v.memoryMB < 512 ||
          v.memoryMB > 131072 ||
          !Number.isInteger(v.width) ||
          v.width < 640 ||
          v.width > 7680 ||
          !Number.isInteger(v.height) ||
          v.height < 360 ||
          v.height > 4320
        )
          throw Error("内存或分辨率超出范围");
        if (!Array.isArray(v.updateUrls) || v.updateUrls.length > 16)
          throw Error("更新地址最多 16 个");
        v.updateUrls = v.updateUrls.map(normalizeUpdateUrl);
        if(v.javaMode==='custom'){
          if(typeof v.javaPath!=='string'||!v.javaPath)throw Error('请选择实例使用的 Java');
          await inspectJava(v.javaPath);
        }
        nextSettings.instanceSettings[id] = {
          ...nextSettings.instanceSettings[id],
          autoJoin: !!v.autoJoin,
          javaMode: ['auto','custom'].includes(v.javaMode)?v.javaMode:'inherit',
          javaPath: v.javaMode==='custom'?v.javaPath:'',
          serverAddress: serverAddress(v.serverAddress || ""),
          memoryMode: ["auto", "manual"].includes(v.memoryMode)
            ? v.memoryMode
            : "inherit",
          memoryMB: v.memoryMB,
          favorite: !!v.favorite,
          width: v.width,
          height: v.height,
          isolated: !!v.isolated,
          autoUpdate: !!v.autoUpdate,
          fullscreen: !!v.fullscreen,
          updateUrls: v.updateUrls,
          jvmArgs: v.jvmArgs || [],
          coverPositionX: Math.max(
            0,
            Math.min(
              100,
              Number.isFinite(v.coverPositionX) ? v.coverPositionX : 50
            )
          ),
          coverPositionY: Math.max(
            0,
            Math.min(
              100,
              Number.isFinite(v.coverPositionY) ? v.coverPositionY : 50
            )
          ),
          coverZoom: Math.max(
            1,
            Math.min(2, Number.isFinite(v.coverZoom) ? v.coverZoom : 1)
          )
        };
      }
      if (imported) {
        if(previousGame)nextSettings.lastPlayed=previousGame;
        for(const [id,old] of Object.entries(imported.instanceSettings||{})){
          if(!id||id.length>255||/[\\\\/:]/.test(id)||['..','.','__proto__','constructor','prototype'].includes(id)||!old||typeof old!=='object'||Array.isArray(old))continue;
          const copy={...old};
          if(copy.memoryMode&&!['inherit','auto','manual'].includes(copy.memoryMode))throw Error('实例内存模式无效：'+id);
          if(copy.memoryMB!=null&&(!Number.isInteger(copy.memoryMB)||copy.memoryMB<512||copy.memoryMB>131072))throw Error('实例内存范围为 512–131072 MB：'+id);
          nextSettings.instanceSettings[id]={...nextSettings.instanceSettings[id],...copy};
        }
        for (const [key,value] of Object.entries(imported)) {
          if (!preferenceKeys.has(key) && !Object.hasOwn(nextSettings,key) && !["__proto__","prototype","constructor"].includes(key)) {
            Object.defineProperty(nextSettings,key,{value,enumerable:true,writable:true,configurable:true});
          }
        }
      }
      await writeJSON(configFile, nextSettings);
      settings=nextSettings;
      setDownloadMode(settings.downloadMode);
      configureDownloads({concurrency:settings.downloadConcurrency,speedLimitMBps:settings.downloadSpeedMBps});
      await writeJSON(downloadLimitFile,{bytesPerSecond:Math.round(settings.downloadSpeedMBps*1048576)});
      if(input.communityUrl!=null)community=null;
      return settings;
    },
    async "instance.deleted"() {
      const prefix = instanceKey(settings.gameRoot, '');
      const hidden=new Set(settings.hiddenInstances.filter(k=>k.startsWith(prefix)));
      if(!hidden.size)return [];
      const local=await scanInstances(settings.gameRoot);
      return local.filter(i=>hidden.has(instanceKey(settings.gameRoot,i.id))&&!presetCatalog.list().some(p=>p.id===i.id)).map(({id})=>({id}));
    },
    async 'cards.export'(input){
      const value=exportLayoutPackage(settings,input),picked=await dialog.showSaveDialog(window(),{defaultPath:'幻想镇卡片布局.json',filters:[{name:'卡片布局',extensions:['json']}]});
      if(picked.canceled||!picked.filePath)return null;
      await noLinks(picked.filePath);await writeJSON(picked.filePath,value);return {file:picked.filePath};
    },
    async 'cards.import'(){
      const picked=await dialog.showOpenDialog(window(),{properties:['openFile'],filters:[{name:'卡片布局',extensions:['json']}]});
      if(picked.canceled||!picked.filePaths?.[0])return null;
      const file=picked.filePaths[0];if((await fs.stat(file)).size>LAYOUT_LIMIT)throw Error('布局文件超过 1 MB');
      return readLayoutPackage(await fs.readFile(file,'utf8'));
    },
    async 'cards.apply'(input){
      if(input.confirmed!==true)throw Error('请先预览并确认卡片布局');
      const patch=applyLayoutPackage(settings,input.package,input.mode),next={...settings,...patch};
      if(patch.cardStyle){next.cardStyle={...settings.cardStyle,...patch.cardStyle};next.columns={...next.columns,workspace:{...next.columns.workspace,opacity:patch.cardStyle.opacity}};}
      await writeJSON(configFile,next);settings=next;return settings;
    },
    async "instance.restore"({id}) {
      busy();
      if(!(await scanInstances(settings.gameRoot)).some(i=>i.id===id))throw Error('这个实例的文件已移走，请重新选择游戏目录');
      const next={...settings,hiddenInstances:settings.hiddenInstances.filter(k=>k!==instanceKey(settings.gameRoot,id))};
      await writeJSON(configFile,next);settings=next;
      return {ok:true};
    },
    async "instance.delete"({id, mode, confirmed}) {
      busy();
      if(presetCatalog.list().some(p=>p.id===id))throw Error('默认服务器是固定实例，不能删除或隐藏');
      if (confirmed !== true || !['logical','physical'].includes(mode) || typeof id !== 'string' || !id || /[\\/:]/.test(id) || ['.','..'].includes(id)) throw Error('请确认删除方式与实例');
      if (mode === 'physical') {
        // Restore an interrupted backup before removing only the chosen instance.
        if ((await listInstalls(settings.gameRoot)).some(j=>j.id===id)) await discardInstall(settings.gameRoot,id);
        await removeInstanceFiles(settings.gameRoot,id);
        delete settings.instanceSettings[id];
      }
      settings.hiddenInstances = [...new Set([...settings.hiddenInstances,instanceKey(settings.gameRoot,id)])];
      if (settings.selectedInstance===id) settings.selectedInstance='';
      await writeJSON(configFile,settings);
      return {ok:true};
    },
    async "instance.favorite"(input) {
      const { id, favorite } = input;
      if (typeof id !== "string" || !id || /[\\/:]/.test(id) || typeof favorite !== "boolean")
        throw Error("无效的实例收藏设置");
      settings.instanceSettings[id] = { ...settings.instanceSettings[id], favorite };
      await writeJSON(configFile, settings);
      return { favorite };
    },
    async "instance.cover-placement"(input) {
      if(typeof input.id!=="string"||!input.id||/[\\/:]/.test(input.id))throw Error("无效实例");
      if(![input.x,input.y,input.zoom].every(Number.isFinite))throw Error("头图位置无效");
      settings.instanceSettings[input.id]={...settings.instanceSettings[input.id],coverPositionX:Math.max(0,Math.min(100,input.x)),coverPositionY:Math.max(0,Math.min(100,input.y)),coverZoom:Math.max(1,Math.min(2,input.zoom))};
      await writeJSON(configFile,settings);return {ok:true};
    },
    async "directory.choose"() {
      const r = await dialog.showOpenDialog(window(), {
        properties: ["openDirectory", "createDirectory"],
        title: "选择 .minecraft 游戏目录"
      });
      return r.canceled ? null : r.filePaths[0];
    },
    async "java.choose"() {
      const r = await dialog.showOpenDialog(window(), {
        properties: ["openFile"],
        title: "选择 Java 可执行文件"
      });
      return r.canceled ? null : (await inspectJava(r.filePaths[0])).path;
    },
    async "java.scan"() {
      return findJava({refresh:true,roots:settings.gameRoot?[runtimeHome(settings.gameRoot),settings.gameRoot]:[],chinesePaths:settings.chinesePaths !== false});
    },
    async "instance.create"(input) {
      busy();
      if (!settings.gameRoot) throw Error("请先选择游戏目录");
      if (
        !/^[\p{L}\p{N}_ -]{1,60}$/u.test(input.name) ||
        input.name.endsWith(" ")
      )
        throw Error("实例名称只能包含文字、数字、空格和短横线");
      const dir = inside(settings.gameRoot, "versions/" + input.name);
      await noLinks(dir);
      if (await exists(dir)) throw Error("此实例已存在");
      if (!input.updateUrl)
        throw Error("新建实例需要一个已配置游戏版本的 HXZ UP 地址");
      await fs.mkdir(path.join(dir, "updater"), { recursive: true });
      await withSettings(async () => {
      settings.instanceSettings[input.name] = {
        memoryMB: settings.defaultMemoryMB,
        favorite: false,
        width: 1280,
        height: 720,
        isolated: true,
        autoUpdate: true,
        updateUrls: [normalizeUpdateUrl(input.updateUrl)],
        coverPositionX: 50,
        coverPositionY: 50,
        coverZoom: 1
      };
      settings.selectedInstance = input.name;
      await writeJSON(configFile, settings);
      });
      await launch(input.name, true);
      return { ok: true };
    },
    async "mods.search"(input) {
      const target = instanceTarget(
        await readVersion(settings.gameRoot, input.instance)
      );
      if (!target.loader)
        throw Error("原版实例不能直接加载 MOD，请先安装加载器");
      return catalog.searchMods(
        input.query,
        input.offset,
        target.minecraft,
        target.loader
      );
    },
    async "mods.download"(input) {
      busy();
      if (
        typeof input.project !== "string" ||
        !/^[\w-]{1,100}$/.test(input.project)
      )
        throw Error("无效模组项目");
      const controller = new AbortController();
      task = controller;
      const installed = [],staging = path.join(dependencies, "mod-downloads", randomUUID());
      try {
        const target = instanceTarget(await readVersion(settings.gameRoot, input.instance));
        const releases = await modPlan(target, input.project, input.version, {
          versions: catalog.modVersions,
          version: catalog.modVersion
        });
        const dir = await modDirectory(settings, input.instance);
        const {items}=await inventory.scan(settings,input.instance,'mod');
        const plan=[];
        for(const file of releases){
          const local=localRelease(items,file.projectId,file.hashes.sha512);
          if(local?.state==='installed')continue;
          if(local?.state==='disabled')throw Error('相同模组已经下载并停用，请在本地列表启用：'+local.item.name);
          if(local?.state==='other'&&local.item.enabled)throw Error('当前实例已启用同一模组的其他版本，请先停用：'+local.item.name);
          plan.push(file);
        }
        await noLinks(dir);
        await fs.mkdir(dir, { recursive: true });
        await fs.mkdir(staging, { recursive: true });
        for (let i = 0; i < plan.length; i++) {
          const f = plan[i];
          phase({
            phase: "下载 MOD · " + f.filename,
            busy: true,
            completed: i,
            total: plan.length
          });
          await download(f.url, path.join(staging, f.filename), {
            sha512: f.hashes.sha512,
            size: f.size,
            maxSize: 256 * 1024 * 1024,
            signal: controller.signal
          });
        }
        for (const f of plan) {
          controller.signal.throwIfAborted();
          const embedded=await embeddedResource(path.join(staging,f.filename),'mod');
          const active=embedded.slug&&items.find(item=>item.enabled&&item.slug===embedded.slug);
          if(active)throw Error('当前实例正在加载同一模组，请先停用旧版本：'+active.name);
          const dest = modFile(dir, f.filename);
          await noLinks(dest);
          if (await exists(dest)) {
            if ((await hash(dest, "sha512")) === f.hashes.sha512) continue;
            throw Error("同名 MOD 已存在，请先在管理页移除：" + f.filename);
          }
          await fs.copyFile(
            path.join(staging, f.filename),
            dest,
            fs.constants.COPYFILE_EXCL
          );
          installed.push(dest);
        }
        for (const f of releases) await inventory.record(f.hashes.sha512,{project_id:f.projectId,id:f.versionId,version_number:f.versionNumber});
        phase({
          phase: "MOD 安装完成",
          busy: false,
          completed: plan.length,
          total: plan.length
        });
        return { ok: true, files: plan.map(f => f.filename) };
      } catch (error) {
        for (const file of installed) await fs.rm(file, { force: true });
        phase({
          phase: "MOD 安装未完成",
          busy: false,
          failure: error.message,
          failed: true
        });
        throw error;
      } finally {
        task = null;
        await fs.rm(staging, { recursive: true, force: true });
      }
    },
    "account.skinHead": roleSkinHead,
    "addons.local": ({instance,kind})=>inventory.scan(settings,instance,kind),
    "addons.identify": ({instance,kind})=>inventory.identify(settings,instance,kind),
    "addons.releases": input=>addonReleases(settings,input),
    async "addons.worlds"(input){return addonWorlds(settings,input.instance);},
    async "addons.search"(input){return addonSearch(settings,input);},
    async "addons.install"(input){busy();const controller=new AbortController();task=controller;try{phase({phase:'下载游戏资源包',busy:true});const result=await addonInstall(settings,input,{inventory,signal:controller.signal,onTransfer:p=>phase({phase:'下载游戏资源包',busy:true,completed:p.bytes,total:p.total,unit:'bytes',detail:p.source})});phase({phase:'资源安装完成',busy:false});return result;}catch(e){phase({phase:'资源下载未完成',busy:false,failed:!controller.signal.aborted,failure:e.message});throw e;}finally{controller.abort();task=null;}},
    async "mods.details"(input){return modDetails(settings,input.id,data);},
    async "instance.files.list"(input){return listInstanceFiles(settings,input.id,input.kind);},
    async "instance.files.open"(input){const {active}=await instanceFilePaths(settings,input.id,input.kind);await fs.mkdir(active,{recursive:true});const error=await shell.openPath(active);if(error)throw Error(error);return{ok:true};},
    async "instance.files.toggle"(input){
      busy();
      if(input.kind==='mods'&&!String(input.key).startsWith('active/')){
        const {items}=await inventory.scan(settings,input.id,'mod'),item=items.find(row=>row.key===input.key);
        const active=item&&items.find(row=>row.enabled&&((item.digest&&item.digest===row.digest)||(item.project&&item.project===row.project)||(item.slug&&item.slug===row.slug)));
        if(active)throw Error('相同模组已经启用，请先停用：'+active.name);
      }
      return toggleInstanceFile(settings,input.id,input.kind,input.key);
    },
    async "instance.files.remove"(input){busy();return removeInstanceFile(settings,input.id,input.kind,input.key,file=>shell.trashItem(file));},
    async "instance.files.import"(input){
      busy();await instanceFilePaths(settings,input.id,input.kind);let files=input.files;
      if(files===undefined){const type=INSTANCE_FILE_TYPES[input.kind];const picked=await dialog.showOpenDialog(window(),{properties:['openFile','multiSelections'],filters:[{name:type.title,extensions:type.extensions}]});if(picked.canceled)return{count:0};files=picked.filePaths;}
      busy();return importInstanceFiles(settings,input.id,input.kind,files);
    },
    async "mods.list"(input) {
      return listMods(await modDirectory(settings, input.id));
    },
    async "mods.open"(input) {
      const dir = await modDirectory(settings, input.id);
      await fs.mkdir(dir, { recursive: true });
      return shell.openPath(dir);
    },
    async "mods.toggle"(input) {
      busy();
      const dir = await modDirectory(settings, input.id),
        file = modFile(dir, input.file),
        target = file.endsWith(".disabled")
          ? file.slice(0, -9)
          : file + ".disabled";
      await noLinks(file);
      await noLinks(target);
      if (await exists(target)) throw Error("目标模组已存在");
      await fs.rename(file, target);
      return { ok: true };
    },
    async "mods.remove"(input) {
      busy();
      const dir = await modDirectory(settings, input.id),
        file = modFile(dir, input.file);
      await noLinks(file);
      await shell.trashItem(file);
      return { ok: true };
    },
    async "mods.add"(input) {
      busy();
      const dir = await modDirectory(settings, input.id);
      const r = await dialog.showOpenDialog(window(), {
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "Minecraft MOD", extensions: ["jar"] }]
      });
      if (r.canceled) return;
      await fs.mkdir(dir, { recursive: true });
      for (const source of r.filePaths) {
        await noLinks(source);
        const target = modFile(dir, path.basename(source));
        await noLinks(target);
        await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
      }
      return { ok: true };
    },
    async "instance.cover"(input) {
      const key=input.id;if(typeof key!=="string"||!key||key.length>100||/[\\/:]/.test(key)||[".","..","__proto__","constructor","prototype"].includes(key))throw Error("无效实例");
      if(input.media){const value=await actions['media.choose']({});if(value){settings.instanceSettings[key]={...settings.instanceSettings[key],coverMedia:value};await writeJSON(configFile,settings);}return value;}
      if(input.reset){settings.instanceSettings[key]={...settings.instanceSettings[key],coverPositionX:50,coverPositionY:50,coverZoom:1};delete settings.instanceSettings[key].coverMedia;await writeJSON(configFile,settings);}
      if(!input.choose&&!input.reset&&settings.instanceSettings[key]?.coverMedia)return settings.instanceSettings[key].coverMedia;
      if (typeof input.id !== "string" || !input.id || input.id.length > 100)
        throw Error("无效实例");
      const file = path.join(
        data,
        "covers",
        createHash("sha256").update(input.id).digest("hex") + ".jpg"
      );
      if (input.choose) {
        if (!nativeImage) throw Error("图片处理不可用");
        const r = await dialog.showOpenDialog(window(), {
          properties: ["openFile"],
          filters: [
            { name: "头图", extensions: ["png", "jpg", "jpeg", "webp"] }
          ]
        });
        if (r.canceled) return null;
        const source = r.filePaths[0];
        await noLinks(source);
        if ((await fs.stat(source)).size > 16 * 1024 * 1024)
          throw Error("头图原图不能超过16MB");
        const buffer = await nativeImage.thumbnail(source);
        if (buffer.length > 1024 * 1024) throw Error("头图过大，请换一张图片");
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, buffer);
      }
      if (input.reset) await fs.rm(file, { force: true });
      return (await exists(file))
        ? "data:image/jpeg;base64," +
            (await fs.readFile(file)).toString("base64")
        : "";
    },
    async "instance.diagnose"(input){const preset=presetCatalog.list().find(p=>p.id===input.id);return diagnoseServer(preset?.address||settings.instanceSettings[input.id]?.serverAddress||'');},
    async 'game.playtime'(){return personalPlaytime.snapshot();},
    async 'instance.performance'(input){return performanceHistory.list(settings.gameRoot,input.id);},
    async 'storage.destination'(){const value=await dialog.showOpenDialog(window(),{title:'选择迁移目标 · 空目录',properties:['openDirectory','createDirectory']});return value.canceled?null:value.filePaths[0];},
    async 'storage.migrate'(input){
      busy();if(input.confirmed!==true)throw Error('请先确认迁移游戏目录');if((await listInstalls(settings.gameRoot)).length)throw Error('请先继续或清理未完成的安装，再迁移目录');
      const controller=new AbortController(),previous=settings.gameRoot;task=controller;
      try{phase({phase:'迁移游戏目录',busy:true});const value=await migrateGameRoot(previous,input.destination,{signal:controller.signal,progress:v=>phase({...v,phase:'迁移游戏目录',busy:true})});await withSettings(async()=>{const prefix=path.resolve(previous).toLowerCase()+'|',next={...settings,gameRoot:value.root,hiddenInstances:settings.hiddenInstances.map(v=>v.startsWith(prefix)?instanceKey(value.root,v.slice(prefix.length)):v)};await writeJSON(configFile,next);settings=next;});await performanceHistory.migrate(previous,value.root).catch(error=>log('历史目录记录未更新：'+error.message));phase({phase:'目录迁移完成，原目录已保留',busy:false});return value;}
      catch(error){phase({phase:'目录迁移未完成',busy:false,failed:!controller.signal.aborted,failure:error.message});throw error;}finally{controller.abort();task=null;}
    },
    async 'instance.presets'(input){
      const file=path.join(data,'instance-presets.json');await noLinks(file);let custom=readPresets(await json(file).catch(error=>{if(error.code==='ENOENT')return [];throw error;}));
      const all=[...BUILTIN_PRESETS.map(v=>({...v,builtin:true})),...custom];if(!input.op||input.op==='list')return all;
      if(input.op==='save'){if(custom.length>=20)throw Error('最多保存 20 个自定义预设');const name=String(input.name||'').trim();if(!name||name.length>60)throw Error('请填写 60 字以内的预设名称');custom.push({id:randomUUID(),name,config:configurationPreset(settings.instanceSettings[input.id])});await writeJSON(file,custom);return {ok:true};}
      if(input.op==='delete'){if(!custom.some(v=>v.id===input.preset))throw Error('只能删除自定义预设');custom=custom.filter(v=>v.id!==input.preset);await writeJSON(file,custom);return {ok:true};}
      if(input.op==='apply'){busy();if(input.confirmed!==true)throw Error('请先确认应用配置预设');const preset=all.find(v=>v.id===input.preset);if(!preset)throw Error('预设不存在');const current={memoryMB:4096,width:1280,height:720,isolated:true,updateUrls:[],...settings.instanceSettings[input.id]};return actions['settings.save']({instance:{id:input.id,...current,...configurationPreset(preset.config),javaPath:''}});}
      throw Error('预设操作无效');
    },
    async "instance.maintenance"(input){
      busy();const names={inspect:'统计实例空间',snapshot:'创建实例恢复点',restore:'还原实例恢复点',delete:'删除恢复点',clone:'创建实验副本'};
      if(!Object.hasOwn(names,input.op))throw Error('请选择维护操作');
      const root=settings.gameRoot,id=input.id;
      if(!root)throw Error('请先选择游戏目录');
      if(['restore','delete'].includes(input.op)&&input.confirmed!==true)throw Error('请先确认这次操作');
      if(['snapshot','restore','clone'].includes(input.op)&&settings.instanceSettings[id]?.isolated===false)throw Error('此实例正在使用共享存档目录，请先在实例配置中启用隔离，再使用恢复点或实验副本');
      if(input.op!=='inspect'&&(await listInstalls(root)).some(job=>job.id===id))throw Error('此实例有尚未完成的安装，请先在任务详情中继续或清理');
      const controller=new AbortController();task=controller;
      const progress=value=>phase({phase:names[input.op],busy:true,...value}),options={signal:controller.signal,progress};
      try{
        phase({phase:names[input.op],busy:true,completed:0,total:0,unit:'bytes',activeFiles:[]});
        let value;
        if(input.op==='inspect')value=await inspectInstance(root,id,options);
        if(input.op==='snapshot')value=await createSnapshot(root,id,{...options,label:input.label});
        if(input.op==='restore')value=await restoreSnapshot(root,id,input.key,options);
        if(input.op==='delete')value=await deleteSnapshot(root,id,input.key);
        if(input.op==='clone'){
          value=await cloneInstance(root,id,input.name,options);
          await withSettings(async()=>{
            settings.instanceSettings[value.id]={...settings.instanceSettings[id],isolated:true,autoUpdate:false,autoJoin:false,favorite:false};
            settings.hiddenInstances=settings.hiddenInstances.filter(k=>k!==instanceKey(root,value.id));
            settings.selectedInstance=value.id;await writeJSON(configFile,settings);
          });
        }
        phase({phase:names[input.op]+'完成',busy:false,activeFiles:[]});return value;
      }catch(error){phase({phase:names[input.op]+'未完成',busy:false,failed:!controller.signal.aborted,failure:error.message,activeFiles:[]});throw error;}
      finally{controller.abort();task=null;}
    },
    async "instance.export"(input){
      busy();const preset=(await presetCatalog.refresh()).find(p=>p.id===input.id);if(!preset)throw Error('目前支持导出三个默认服务器实例');
      const picked=await dialog.showSaveDialog(window(),{defaultPath:input.id+'.mrpack',filters:[{name:'Modrinth 整合包',extensions:['mrpack']}]});if(picked.canceled||!picked.filePath)return;
      const controller=new AbortController();task=controller;try{phase({phase:'导出整合包',busy:true});const file=await exportPack({settings,id:input.id,destination:picked.filePath,resources,urls:preset.updateUrls,signal:controller.signal,progress:p=>phase({...p,phase:'导出整合包',busy:true})});phase({phase:'整合包已导出',busy:false});shell.showItemInFolder(file);return {file};}catch(e){phase({phase:'导出未完成',busy:false,failed:!controller.signal.aborted,failure:e.message});throw e;}finally{controller.abort();task=null;}
    },
    async "instance.open"(input) {
      const dir = inside(settings.gameRoot, "versions/" + input.id);
      await noLinks(dir);
      return shell.openPath(dir);
    },
    async "instance.folder"(input) {
      if (
        typeof input.id !== "string" ||
        !input.id ||
        /[\\/:]/.test(input.id) ||
        !["screenshots", "versions", "saves", "config"].includes(input.kind)
      )
        throw Error("实例文件夹无效");
      if (!settings.gameRoot) throw Error("请先选择游戏目录");
      const versionDir = inside(settings.gameRoot, "versions/" + input.id),
        cfg = settings.instanceSettings[input.id] || {},
        dir =
          input.kind === "versions"
            ? versionDir
            : path.join(
                cfg.isolated === false ? settings.gameRoot : versionDir,
                input.kind
              );
      await noLinks(dir);
      await fs.mkdir(dir, { recursive: true });
      return shell.openPath(dir);
    },
    async "account.login"(input) {
      busy();
      if (
        typeof input.username !== "string" ||
        typeof input.password !== "string" ||
        input.password.length > 1024
      )
        throw Error("请输入皮肤站账号和密码");
      const clientToken = randomUUID();
      const response = await authCall("authenticate", {
        agent: { name: "Minecraft", version: 1 },
        username: input.username,
        password: input.password,
        clientToken,
        requestUser: true
      });
      const existing=accounts.find(v=>v.username?.toLowerCase()===input.username.trim().toLowerCase()&&v.uuid===(response.selectedProfile?.id||''));
      const a = Object.assign(existing||{},{
        id: existing?.id||randomUUID(),
        username: input.username.trim(),
        accessToken: response.accessToken,
        clientToken: response.clientToken || clientToken,
        profiles: response.availableProfiles || [],
        name: response.selectedProfile?.name || "",
        uuid: response.selectedProfile?.id || ""
      });
      if(skinPanel)try{await skinPanel.login(a.id,input.username,input.password);}catch{log("[皮肤站] 内嵌会话需要在账号管理中完成网站验证");}
      if(!existing)accounts.push(a);
      if(a.uuid)void rememberSkin(a);
      settings.selectedAccount = a.id;
      community = null;
      await saveAccounts();
      await writeJSON(configFile, settings);
      return accountView(a);
    },
    async "account.profile"(input) {
      busy();
      const a = accounts.find(a => a.id === input.id),
        profile = a?.profiles.find(p => p.id === input.uuid);
      if (!profile) throw Error("角色不存在");
      return withCredentials(a,async()=>{
      const response = await authCall("refresh", {
        accessToken: a.accessToken,
        clientToken: a.clientToken,
        selectedProfile: profile,
        requestUser: true
      });
      if(response.selectedProfile?.id!==profile.id||!response.selectedProfile?.name)
        throw Error('皮肤站暂时无法提供所选角色的确认信息，请重新检测');
      Object.assign(a, {
        accessToken: response.accessToken,
        clientToken: response.clientToken || a.clientToken,
        name: response.selectedProfile.name,
        uuid: response.selectedProfile.id
      });
      community = null;
      void rememberSkin(a);
      await saveAccounts();
      return accountView(a);});
    },
    async "account.remove"(input) {
      busy();
      const a = accounts.find(a => a.id === input.id);
      if (a)
        try {
          await authCall("invalidate", {
            accessToken: a.accessToken,
            clientToken: a.clientToken
          });
        } catch {}
      await skinPanel?.remove(input.id);
      accounts = accounts.filter(a => a.id !== input.id);
      if (settings.selectedAccount === input.id)
        settings.selectedAccount = accounts[0]?.id || "";
      community = null;
      await saveAccounts();
      await writeJSON(configFile, settings);
      return { ok: true };
    },
    async "skin.bounds"(input){skinPanel?.bounds(settings.selectedAccount||"default",input);return {ok:true};},
    async "skin.hide"(){skinPanel?.hide();return {ok:true};},
    async "skin.open"() {
      return openSkin(settings.selectedAccount || "default");
    },
    async "skin.status"() {
      const start=Date.now();
      const active=accounts.find(a=>a.id===settings.selectedAccount&&a.uuid&&a.accessToken);
      if(active){await ensureAccount();}
      else await readSkinEndpoint(SKIN);
      return {authenticated:!!active,latency:Date.now()-start};
    },
    async "arcade.score"({route,method,body}){
      const allowed=method==='GET'?/^\/api\/arcade\/[a-z][a-z0-9-]{0,31}\?period=(week|all)$/:method==='POST'?/^\/api\/arcade\/[a-z][a-z0-9-]{0,31}\/(start|checkpoint|finish)$/:null;
      if(typeof route!=='string'||!allowed?.test(route))throw Error('小游戏成绩请求无效');
      const session=await actions['community.connect']({});
      return remoteJSON(session.base+route,{method,headers:{Authorization:'Bearer '+session.token,...(method==='POST'?{'Content-Type':'application/json'}:{})},...(method==='POST'?{body:JSON.stringify(body)}:{}),timeoutMs:12000});
    },
    async "points.overview"() {
      const session=await actions['community.connect']({});
      const read=route=>remoteJSON(session.base+route,{headers:{Authorization:'Bearer '+session.token},timeoutMs:12000});
      const [wallet,board]=await Promise.all([read('/api/points'),read('/api/points/leaderboard')]);
      if(settings.selectedAccount!==session.accountId||selected()?.uuid!==session.user.uid||endpoint(settings.communityUrl)!==session.base)throw Error('当前账号或社区地址已切换，请重新读取积分');
      return {name:session.user.name,balance:wallet.balance,ledger:wallet.ledger,rank:board.self?.rank??null,weekly:board.self?.points??'0',leaders:board.items||[]};
    },
    async "community.connect"(input) {
      const a=selected(),uuid=a.uuid,base=endpoint(settings.communityUrl),key=JSON.stringify([a.id,uuid,base]);
      if(sessionRequests.has(key))return sessionRequests.get(key);
      if(!input.refresh && community?.accountId===a.id && community.base===base && community.user.uid===uuid && community.expiresAt>Date.now()+60000) return community;
      const exchange=withCredentials(a,async()=>{
        if(settings.selectedAccount!==a.id||a.uuid!==uuid)throw Error('当前角色已切换');
        // The community validates the skin token. A second client-side validation doubles the network dependency.
        const result=await remoteJSON(base+'/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accessToken:a.accessToken,clientToken:a.clientToken}),timeoutMs:15000});
        if(!result.token||result.user?.uid!==uuid||!result.credentials?.accessToken)throw Error('社区返回的身份与当前角色不匹配，请重新连接');
        if(!accounts.includes(a))throw Error('该账号已退出');
        a.accessToken=result.credentials.accessToken;a.clientToken=result.credentials.clientToken||a.clientToken;
        await saveAccounts();
        if(settings.selectedAccount!==a.id||a.uuid!==uuid||endpoint(settings.communityUrl)!==base)throw Error('账号或社区地址已更改，请重新连接');
        community={token:result.token,user:result.user,accountId:a.id,base,expiresAt:Date.now()+11*3600000};
        void syncAvatar(a);return community;
      });
      sessionRequests.set(key,exchange);
      try{return await exchange;}finally{if(sessionRequests.get(key)===exchange)sessionRequests.delete(key);}
    },
    async "update-logs.list"() {
      return remoteJSON(endpoint(settings.communityUrl) + "/api/update-logs", {
        signal: AbortSignal.timeout(28000)
      });
    },
    async "avatar.choose"() {
      if (!nativeImage) throw Error("头像处理组件不可用");
      const r = await dialog.showOpenDialog(window(), {
        properties: ["openFile"],
        title: "选择头像",
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg"] }]
      });
      if (r.canceled) return null;
      const file = r.filePaths[0];
      await noLinks(file);
      if ((await fs.stat(file)).size > 8 * 1024 * 1024)
        throw Error("头像原图请小于 8 MB");
      let png = await nativeImage.thumbnail(file, {avatar:true});
      if (png.length > 17000) png = await nativeImage.thumbnail(file, {avatar:true,small:true});
      if (png.length > 18000) throw Error("头像处理失败，请换一张图片");
      return "data:image/png;base64," + png.toString("base64");
    },
    async "avatar.save"(input) {
      const a = selected();
      if (input.id !== a.id) throw Error("当前角色已切换，请重新选择头像");
      if (
        typeof input.avatar !== "string" ||
        input.avatar.length > 24576 ||
        (input.avatar &&
          !/^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(input.avatar))
      )
        throw Error("头像格式无效");
      a.avatars ||= {};
      a.avatars[a.uuid] = input.avatar;
      await saveAccounts();
      return { synced: await syncAvatar(a) };
    },
    async "blueprints.instances"(){return listBlueprintInstances(settings);},
    async "blueprints.cancel"(){blueprintDownload?.abort(Error('蓝图下载已取消'));return {ok:true};},
    async "blueprints.download"(input) {
      if (typeof input.id !== "string" || !/^[\w-]{1,64}$/.test(input.id))
        throw Error("蓝图标识无效");
      if(blueprintDownload)throw Error('已有蓝图正在下载');
      const controller=new AbortController();blueprintDownload=controller;
      try {
      const base = endpoint(settings.communityUrl),
        headers =
          community?.base === base
            ? { Authorization: "Bearer " + community.token }
            : {};
      const item = await remoteJSON(base + "/api/blueprints/" + input.id, {
        headers,signal:controller.signal
      });
      if (
        !Number.isInteger(item.size) ||
        item.size <= 0 ||
        item.size > 8 * 1024 * 1024 ||
        !/^[a-f0-9]{64}$/.test(item.sha256)
      )
        throw Error("蓝图文件信息无效");
      const staged=path.join(dependencies,'blueprints',randomUUID()+'.nbt');
      await noLinks(staged);await fs.mkdir(path.dirname(staged),{recursive:true});
      try{
        await download(base+'/api/blueprints/'+input.id+'/file',staged,{headers,size:item.size,sha256:item.sha256,maxSize:8*1024*1024,signal:controller.signal});
        if(input.instance){const file=await importBlueprint(settings,input.instance,staged,item.filename);return {ok:true,file,instance:input.instance};}
        const result=await dialog.showSaveDialog(window(),{defaultPath:String(item.filename||'blueprint.nbt').replace(/[\\/:*?"<>|]/g,'_'),filters:[{name:'机械动力蓝图',extensions:['nbt']}]});
        if(result.canceled||!result.filePath)return {canceled:true};await noLinks(result.filePath);await fs.copyFile(staged,result.filePath);return {ok:true,file:result.filePath};
      }finally{await fs.rm(staged,{force:true}).catch(()=>{});}
      } catch(e) {if(controller.signal.aborted)throw controller.signal.reason;throw e;}
      finally {if(blueprintDownload===controller)blueprintDownload=null;}
    },
    async "notices.list"() {
      return remoteJSON(endpoint(settings.communityUrl) + "/api/notices");
    },
    async "notices.publish"(input) {
      if (!community) throw Error("请先连接社区");
      return remoteJSON(community.base + "/api/notices", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + community.token,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(input)
      });
    },
    async "notices.delete"(input) {
      if (!community) throw Error("请先连接社区");
      return remoteJSON(
        community.base + "/api/notices/" + encodeURIComponent(input.id),
        {
          method: "DELETE",
          headers: { Authorization: "Bearer " + community.token }
        }
      );
    },
    async "game.launch"(input) {
      return launch(input.id, false, !!input.joinServer);
    },
    async "game.update"(input) {
      return launch(input.id, true);
    },
    async "task.cancel"() {
      task?.abort();
      return { ok: true };
    },
    async "game.stop"(input) {
      return {ok:true,stopped:sessions.stop(input.key)};
    },
    async "diagnostics.current"(){return lastCrash;},
    async "diagnostics.folder"(){if(!lastCrash)throw Error("暂无异常报告");return shell.openPath(lastCrash.cwd);},
    async "diagnostics.text"(){if(!lastCrash)throw Error("暂无异常报告");return diagnosticText(lastCrash).slice(0,64000);},
    async "diagnostics.export"(){if(!lastCrash)throw Error("暂无异常报告");const r=await dialog.showSaveDialog(window(),{defaultPath:"幻想镇-游戏诊断.txt"});if(!r.canceled)await fs.writeFile(r.filePath,diagnosticText(lastCrash),"utf8");return {ok:true};},
    async "logs.export"() {
      const r = await dialog.showSaveDialog(window(), {
        defaultPath: "幻想镇启动日志.txt"
      });
      if (!r.canceled) await fs.writeFile(r.filePath, logs.join("\n"), "utf8");
      return { ok: true };
    },
    async "window.control"(input) {
      const w = window();
      if (input.action === "close") w.close();
      else if (input.action === "minimize") w.minimize();
      else if (input.action === "maximize") {
        if (w.isMaximized()) w.unmaximize();
        else w.maximize();
      }
      return { ok: true };
    }
  };
  let exclusive = false;
  return {
    async assistantLogContext(requested,mode){
      const recent=mode==='task'?failedTask:null;
      const root=settings.gameRoot;
      const id=requested||(recent?(recent.root===root?recent.id:''):settings.selectedInstance);
      let instance=null;
      if(root&&typeof id==='string'&&id&&id.length<=255&&!/[\\/:\x00-\x1f]|[. ]$/.test(id)&&id!=='.'&&id!=='..'){
        const marker=path.join(root,'versions',id,id+'.json');
        try{await noLinks(marker);if((await fs.lstat(marker)).isFile())instance={id,isolated:settings.instanceSettings[id]?.isolated!==false};}catch{}
      }
      return {gameRoot:root,instance,task:{key:logGeneration,modified:logUpdated,revision:logNumber,failed:currentFailed,lines:logs},
        failed:failedTask,crash:lastCrash,privateValues:[...secrets,id,settings.gameRoot,...accounts.flatMap(a=>[a.name,a.username,a.uuid,...(a.profiles||[]).map(p=>p.name)])].filter(Boolean)};
    },
    async withModRepair(id,operation){
      if(exclusive||task)throw Error('请等待正在进行的实例操作完成');
      exclusive=true;
      try{
        await settingsQueue.catch(()=>{});
        if(!settings.gameRoot||settings.instanceSettings[id]?.isolated===false)throw Error('请在实例管理中处理共享模组目录');
        if(sessions.hasInstance(id,settings.gameRoot))throw Error('请先关闭这个实例的游戏');
        return await operation();
      }finally{exclusive=false;}
    },
    importPreferences(patch,original,previousGame=null,playtime=null) {
      if(exclusive||task||sessions.size)throw Error("请先结束正在运行的游戏或任务");
      return withSettings(async()=>{const result=await actions["settings.save"](patch,original,previousGame);if(playtime&&Object.keys(playtime.days).length)await personalPlaytime.importHistory(playtime);return result;});
    },
    hasAuthenticatedAccount() { return accounts.some(a => a.id === settings.selectedAccount && !!a.accessToken); },
    async invoke(action, input = {}) {
      if (!Object.hasOwn(actions, action)) throw Error("不支持的操作");
      if (input == null || typeof input !== "object" || Array.isArray(input))
        throw Error("请求格式错误");
      const owns = [
        "instance.files.import",
        "instance.files.toggle",
        "instance.files.remove",
        "mods.add",
        "mods.toggle",
        "mods.remove",
        "instance.export",
        "instance.maintenance",
        "world.import",
        "world.export",
        "storage.migrate",
        "mods.download",
        "addons.install",
        "install.resume",
        "install.discard",
        "game.install",
        "pack.install",
        "pack.download",
        "game.launch",
        "lobby.launch",
        "lobby.host",
        "lobby.join",
        "game.update",
        "instance.create",
        "instance.delete",
        "instance.restore"
      ].includes(action)||(action==='instance.presets'&&input.op==='apply');
      if (
        exclusive &&
        (owns ||
          (action === "settings.save" &&
            Object.keys(input).some(k => !LIVE_SETTINGS.has(k))))
      )
        throw Error("请等待当前游戏任务完成");
      if(sessions.size&&((action==='instance.delete'&&sessions.hasInstance(input.id,settings.gameRoot))||action==='storage.migrate'||(action==='instance.maintenance'&&['restore','delete'].includes(input.op)&&sessions.hasInstance(input.id,settings.gameRoot))))throw Error('此操作会替换或移除正在使用的游戏文件，请先关闭对应实例');
      if (owns) exclusive = true;
      try {
        // Finish already queued preference writes before capturing paths for a task.
        if(owns){
          await settingsQueue.catch(()=>{});
          taskInstance=typeof input.instance==='string'?input.instance:typeof input.id==='string'?input.id:'';
        }
        const mutatesProfile = ["settings.save", "cards.apply", "instance.presets", "instance.favorite", "instance.cover-placement",
          "instance.cover", "instance.restore", "instance.delete", "account.login", "account.profile", "account.remove"].includes(action);
        return await (mutatesProfile
          ? withSettings(() => actions[action](input))
          : actions[action](input));
      } catch(error) {
        if(!action.startsWith('errors.')&&!/取消|请先登录|请等待/.test(error.message))await errorReporter.capture({message:error.message,detail:redactDiagnostic(error.stack||error.message,[...secrets]),context:{action,instance:input.id||''}}).catch(()=>{});
        throw error;
      } finally {
        if (owns){exclusive=false;taskInstance='';}
      }
    },
    dispose() {
      const closed=Promise.all([errorReporter.close().catch(()=>{}),personalPlaytime.dispose(),accountWrites,settingsQueue]);
      void assetExporter.close();
      lobby.dispose();void stopDirectHelper?.();
      blueprintDownload?.abort();
      presetCatalog.dispose();
      task?.abort();
      clearTimeout(logTimer);
      pendingLogs = [];
      return closed;
    },
    isBusy() {
      return exclusive || !!task || sessions.size>0;
    }
  };
}
