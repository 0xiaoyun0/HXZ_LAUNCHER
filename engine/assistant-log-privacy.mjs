// Process complete lines in file order. Continuations of a sensitive record must
// stay private even when the reader is returning an older page of the same file.
const recordStart=/^\s*(?:\[(?:\d[^\]\r\n]{0,20}\s+)?\d{1,2}:\d{2}:\d{2}|\[\d{4}-\d\d-\d\d|\d{4}-\d\d-\d\d[T ]\d\d:|<log4j:Event\b|-- [^-\r\n]{1,75} --\s*$|Caused by:\s+\w+\.\w+|at\s+[\w.$/]+\([^)]*\)\s*$)/;
const credentials=/(?:\bauthorization\b|\bproxy-authorization\b|\b(?:set-)?cookie\b|\bbearer\s+|(?:access|refresh|client|session|auth|id)[_. -]?token|api[_. -]?key|private[_. -]?key|client[_. -]?secret|password|passphrase|(?:^|[\s"'&?])(?:token|secret|key|pwd|ticket|credential|signature)["'\s:=]+|--(?:username|uuid|userProperties|gameDir|assetsDir)\b|(?:java_command|jvm_args|VM Arguments|Command Line|Environment Variables|Launch arguments|启动参数)\s*[:=]|(?:set|env)\s+[A-Z_]+[=:]|^(?:\s*#\s*)?[A-Z][A-Z0-9_]{2,}=\S)/i;
const chat=/(?:\[(?:system\s*)?chat\]|\b(?:chat(?:message|component|listener|event)?|whisper(?:s|ed)?|private message)\b|<(?!log4j:)[\w.-]{1,32}>\s+\S|(?:聊天|私聊|悄悄话|私信|玩家说)|\b(?:joined|left) the game\b|logged in with entity id|Setting user:|UUID of player|(?:Player Name|Player Count|Server brand|All players|Level name|World name|Server name|Session ID)\s*:)/i;
const pathLike=/(?:[a-z]:[\\/]|\\\\[^\\\s]+[\\/]|(?:^|[\s"'=(])\/(?:home|users|mnt|media|data|tmp|private|var|opt|storage|run|usr)\/)/i;
function escape(value){return value.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');}
export function logSanitizer(privateValues=[]){
  // Short character / instance names must not remove letters inside Java class names.
  const words=[...new Set(privateValues.filter(v=>typeof v==='string'&&v.length&&v.length<4096))]
    .sort((a,b)=>b.length-a.length);
  const privatePattern=words.length?new RegExp(words.map(v=>v.length<4?'(?<![\\p{L}\\p{N}_])'+escape(v)+'(?![\\p{L}\\p{N}_])':escape(v)).join('|'),'giu'):null;
  let continuation=false,pem=false;
  return input=>{
    if(input===null){continuation=true;return '[超长日志行已省略]';}
    let line=input.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trimEnd();
    if(/-----BEGIN [A-Z0-9 ]{2,90}-----/.test(line)){pem=!/-----END /.test(line);return '[密钥材料已隐藏]';}
    if(pem){if(/-----END [A-Z0-9 ]{2,90}-----/.test(line))pem=false;return '';}
    if(continuation&&!recordStart.test(line))return '';
    continuation=false;
    if(chat.test(line)){continuation=true;return '[玩家交流或身份信息已隐藏]';}
    if(credentials.test(line)){continuation=true;return '[凭据或启动参数已隐藏]';}
    // An OS path can contain spaces and arbitrary directory names. Keep the
    // diagnostic prefix, omit everything from the start of a private path.
    const pathStart=line.search(pathLike);
    if(pathStart!==-1)line=line.slice(0,pathStart)+' [本地路径已隐藏]';
    if(privatePattern)line=line.replace(privatePattern,'[本机信息已隐藏]');
    line=line.replace(/(?:[a-z][a-z\d+.-]{1,20}:\/\/|www\.)[^\s<>"']+/gi,'[地址已隐藏]')
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[邮箱已隐藏]')
      .replace(/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?![\w.])/g,'[网络地址已隐藏]')
      .replace(/(?<![\da-f:])(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4}(?:%\w+)?(?![\da-f:])/gi,(ip)=>ip.includes('::')||ip.split(':').length>3?'[网络地址已隐藏]':ip)
      .replace(/\b(?:[\w-]+\.)+(?:com|net|org|top|cn|io|dev|local|lan|xyz|me|gg|app|cloud|site|online)\b(?::\d+)?/gi,'[网络地址已隐藏]')
      .replace(/\b(?:host(?:name)?|server(?: address)?|connecting to|服务器地址|目标地址)\s*[:=]\s*[^\s,]+/gi,'[网络地址已隐藏]')
      .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi,'[标识已隐藏]')
      .replace(/(?:sk[-_][\w-]{8,}|(?:gh[pousr]_|github_pat_)[\w-]{8,}|eyJ[\w-]+\.[\w.-]+|[A-Za-z0-9+/_=-]{40,})/g,'[凭据或摘要已隐藏]');
    return line.length>2400?line.slice(0,2350)+' …[超长日志行后段已省略]':line;
  };
}
