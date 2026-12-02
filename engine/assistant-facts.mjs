import {sanitizeReport} from '../server/shared/report-sanitize.mjs';

const guides = {
  memory: [
    '内存与 Java',
    '游戏与 Java 设置提供全局内存。实例配置可跟随全局、自动分配或单独设置。',
    '启动前检查显示匹配的 Java 和预计最大堆。32 位 Java 和物理内存都会限制可用堆。'
  ],
  mods: [
    '模组与实例',
    '游戏库中管理实例可查看模组。资源下载前应核对目标实例、Minecraft 版本、加载器和依赖。',
    '启动前检查读取已启用的模组和已知兼容规则。上游仓库及版本源码能帮助核对，确认修复需要对应的上游记录。'
  ],
  updates: [
    '整合包与启动器更新',
    '默认服务器实例的 HXZUP 在游戏启动前按实例配置检查整合包。启动器本身在设置的下载与更新中检查新版本。',
    '启动器更新使用签名清单、目标架构和文件摘要。官方扩展从设置安装，重启后生效。'
  ]
};

const kinds = {
  'missing-dependency':'缺少必需依赖', 'dependency-version':'依赖版本不符',
  incompatible:'明确声明不兼容', 'declared-conflict':'作者提示可能冲突', 'duplicate-mod':'模组 ID 重复'
};
const token = value => typeof value === 'string' && /^[A-Za-z0-9_+.$-]{1,120}$/.test(value) ? value : '';
export function questionText(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.length > 320) throw Error('请将问题控制在 320 字以内');
  return sanitizeReport(value, 320)
    .replace(/(?:https?:\/\/|[A-Za-z]:[\\/]|\\\\)\S+/gi,'[地址已隐藏]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,'[邮箱已隐藏]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,'[网络地址已隐藏]')
    .replace(/\b(?:sk-[\w-]{8,}|eyJ[\w-]+\.[\w.-]+)\b/g,'[凭据已隐藏]')
    .replace(/[\x00-\x1f\x7f]/g,' ').trim();
}
function riskFacts(risks) {
  const lines = [];
  for (const risk of (risks || []).slice(0, 12)) {
    const matched = (risk.matched || []).slice(0, 10).map(m=>{
      const versions=String(m.version||'').split(' / ').slice(0,12).map(token).filter(Boolean);
      return [token(m.id),versions.join(' / ')].filter(Boolean).join(' ');
    }).filter(Boolean);
    const problem = kinds[risk.kind] || (risk.id === 'xaero-screen-update' ? '地图更新提示与界面绘制冲突' : '实例兼容提醒');
    lines.push([problem, ...matched].join(' · '));
    if (risk.requirement && token(risk.dependencyId)) {
      const ranges=Array.isArray(risk.requirement)?risk.requirement:[risk.requirement];
      const declared=ranges.slice(0,12).filter(r=>typeof r==='string'&&/^[A-Za-z0-9.*+_()[\],<>=~^|! -]{1,120}$/.test(r));
      lines.push([problem+'涉及 '+risk.dependencyId,declared.length&&'声明范围 '+declared.join(' 或 ')].filter(Boolean).join(' · '));
    }
    for (const ref of (risk.evidence || []).slice(0,8)) {
      if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:commit|blob|tree)\/[0-9a-f]{40}(?:[\/#][\w./#-]*)?$/.test(ref.url))
        lines.push('版本源码 '+ref.url);
    }
  }
  return lines;
}

export function platformFacts(platform) {
  if (!platform) return [];
  // Version metadata sometimes falls back to the user's private instance name.
  const facts=[];
  if (/^(?:\d{1,2}\.\d{1,2}(?:\.\d{1,2})?(?:-(?:pre|rc)\d+)?|\d{2}w\d{2}[a-z])$/.test(platform.minecraft))
    facts.push('Minecraft '+platform.minecraft);
  if (['fabric','quilt','forge','neoforge'].includes(platform.loader)) {
    const version=/^\d[0-9a-zA-Z.+_-]{0,60}$/.test(platform.loaderVersion) ? platform.loaderVersion : '';
    facts.push(['加载器',platform.loader,version].filter(Boolean).join(' '));
  }
  return facts;
}

// Only render selected facts. Raw reports contain paths, arguments, account names and IPs.
export async function assistantFacts(input, {crash, instance, task}) {
  const facts = [];
  if (input.mode === 'guide') {
    if (!Object.hasOwn(guides,input.topic)) throw Error('请先选择资料主题');
    facts.push(...guides[input.topic]);
  } else if (input.mode === 'task') {
    const failure=await task?.();
    if(!failure?.failed || (input.taskId&&input.taskId!==failure.key))throw Error('这条失败任务已变化，请重新打开任务中心');
    facts.push('启动器任务失败');
    const phase=String(failure.phase||'');
    for(const stage of ['下载','安装','更新','启动','校验','导入','迁移','Java','验证'])if(phase.includes(stage))facts.push('任务环节 '+stage);
    const message=String(failure.failure||'').slice(0,2000);
    const category=[
      [/ENOENT|找不到文件|文件不存在/i,'找不到本地文件'],[/ENOSPC|空间不足/i,'磁盘空间不足'],
      [/EACCES|EPERM|拒绝访问/i,'本地文件无法访问'],[/校验|checksum|hash mismatch/i,'文件校验失败'],
      [/ETIMEDOUT|timed? ?out|超时/i,'请求超时'],[/ECONNRESET|connection reset/i,'连接被重置'],
      [/依赖|dependency/i,'依赖检查失败'],[/身份验证|登录过期|unauthorized/i,'身份验证失败']
    ];
    for(const [pattern,label] of category)if(pattern.test(message))facts.push(label);
  } else if (input.mode === 'instance') {
    if (typeof input.id !== 'string' || !input.id) throw Error('请选择要检查的实例');
    const check = await instance(input.id);
    facts.push('当前实例的启动前检查',...platformFacts(check.platform));
    for (const row of check.checks) {
      if (!['root','files','java','memory','mod-risk-scan'].includes(row.id)) continue;
      const details = row.id === 'memory' ? row.detail.match(/\d+ MB/)?.[0]
        : row.id === 'java' ? row.detail.match(/Java [\d._+-]+(?: · (?:x64|ia32|arm64|x86))?/i)?.[0] : '';
      facts.push([row.title, row.status, details].filter(Boolean).join(' · '));
    }
    facts.push(...riskFacts(check.risks));
  } else if (input.mode === 'crash') {
    const report = await crash();
    if (!report || (input.id && input.id !== report.id) || (input.created && input.created !== report.created))
      throw Error('该次崩溃报告已不可用，请重新打开最近的诊断');
    facts.push('本次游戏异常退出', '本地诊断分类 '+(token(report.issue?.code) || 'unknown'));
    if (Number.isInteger(report.code)) facts.push('退出码 '+report.code);
    const cause = String(report.summary || '').slice(0,16000);
    const classes = new Set(cause.match(/\b(?:[a-zA-Z_$][\w$]*\.)+[\w$]*(?:Exception|Error)\b/g));
    for (const name of [...classes].slice(0,12)) facts.push('异常类型 '+name);
    const screen = cause.match(/^\s*Screen name:\s*([\w.$]+)\s*$/m);
    if (screen) facts.push('出错界面 '+screen[1]);
    const glfw = cause.match(/\bGLFW (?:error )?(655\d\d)\b/i);
    if (glfw) facts.push('GLFW 错误 '+glfw[1]);
    for (const dep of (report.dependencies || []).slice(0,12)) {
      const owner=token(dep.modId), dependency=token(dep.dependencyId);
      if (!owner || !dependency) continue;
      const range=String(dep.requirement || '');
      const required=/^[0-9A-Za-z.*+_()[\],<>=~^| -]{1,100}$/.test(range) ? range : '';
      const installed=dep.installedVersion===null ? '未安装' : token(dep.installedVersion);
      facts.push([owner+(dep.relation==='supports'?' 声明兼容 ':' 依赖 ')+dependency,required && '要求 '+required,installed && '实际 '+installed].filter(Boolean).join(' · '));
    }
    for (const owner of (report.mixinOwners || []).slice(0,8).map(token).filter(Boolean))
      facts.push('声明对应 Mixin 的模组 '+owner);
    // An instance may already have been moved. Its current inventory is optional.
    if (report.id) {
      const current = await instance(report.id).catch(()=>null);
      const currentFacts = [...platformFacts(current?.platform),...riskFacts(current?.risks)];
      if (currentFacts.length) facts.push('当前实例复核（文件可能与崩溃当时不同）', ...currentFacts);
    }
  } else throw Error('未知的助手任务');
  const question = questionText(input.question);
  if (question) facts.push('玩家的问题',question);
  return [...new Set(facts)].join('\n');
}
