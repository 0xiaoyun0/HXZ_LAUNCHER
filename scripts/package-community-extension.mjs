import fs from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import yazl from 'yazl';
import {filesUnder} from './archive.mjs';
import {RELEASE_ROOT} from '../packages/engine/core/update-sources.mjs';
import {publishedAssets} from './published-extension-assets.mjs';
import './ensure-linking.mjs';

// The published archives use 08:00 in their DOS headers and 00:00Z in their
// extended timestamps. yazl derives the DOS fields from the process time zone.
process.env.TZ='Asia/Shanghai';
const {version}=JSON.parse(await fs.readFile('package.json','utf8'));
const ui=path.resolve('apps/desktop/dist'),manifestPath=path.join(ui,'.vite/manifest.json');
const modules=JSON.parse(await fs.readFile(manifestPath,'utf8'));
const pin=await fs.readFile(new URL('./published-extensions/'+version+'.json', import.meta.url),'utf8')
  .then(JSON.parse).catch(error=>{if(error.code!=='ENOENT')throw error;});
const compat=publishedAssets(pin,new Set(Object.values(modules).flatMap(chunk=>[chunk.file,...chunk.css||[],...chunk.assets||[]])));
function closure(entry){
  const visited=new Set(),files=new Set();
  function visit(key){
    if(visited.has(key))return;visited.add(key);
    const chunk=modules[key];if(!chunk)throw Error('Missing build entry '+key);
    for(const file of [chunk.file,...chunk.css||[],...chunk.assets||[]])files.add(file);
    for(const other of [...chunk.imports||[],...chunk.dynamicImports||[]])visit(other);
  }
  visit(entry);return files;
}
const core=closure('index.html'),removeFromBase=new Set(),catalog={};
const out=path.resolve('release',version,'extensions');
await fs.mkdir(out,{recursive:true});
for(const [id,label,source] of [
  ['community','Community','src/launcher/Social.tsx'],['music','Music','src/launcher/music-extension.ts'],['arcade','Arcade','src/launcher/arcade-extension.ts']
]){
  const entry=modules[source];
  if(!entry||core.has(entry.file))throw Error(id+' 被基础界面直接依赖');
  const payload=new Map();
  for(const file of closure(source))if(!core.has(file)){payload.set(file,path.join(ui,file));removeFromBase.add(file);}
  if(id==='community')for(const file of await filesUnder('public/linking'))payload.set('linking/'+file.split(path.sep).join('/'),path.join('public/linking',file));
  if(id==='arcade')for(const file of await filesUnder('public/media/games')){
    const key='media/games/'+file.split(path.sep).join('/');
    payload.set(key,path.join(ui,key));removeFromBase.add(key);
  }
  const name='HXZ-'+label+'-Plugin-'+version+'.zip';
  const zip=new yazl.ZipFile(),temp=path.join(out,name+'.tmp'),written=pipeline(zip.outputStream,createWriteStream(temp));
  const files={};
  const entries=[...payload].map(([file,sourceFile])=>[compat.filename(file),sourceFile]);
  for(const [relative,sourceFile] of entries.sort(([a],[b])=>a<b?-1:a>b?1:0)){
    const data=compat.content(relative,await fs.readFile(sourceFile));
    files[relative]=createHash('sha256').update(data).digest('hex');
    zip.addBuffer(data,relative,{mtime:new Date('2000-01-01T00:00:00Z'),mode:0o100644});
  }
  zip.end();await written;
  const hash=createHash('sha256');for await(const bytes of createReadStream(temp))hash.update(bytes);
  const sha256=hash.digest('hex'),size=(await fs.stat(temp)).size;
  if(pin && (sha256!==pin.archives[id]?.sha256 || name!==pin.archives[id].name || size!==pin.archives[id].size)){
    await fs.rm(temp);
    throw Error(name+' 与已发布附件的 SHA-256 不一致。请检查插件和共享接口变更，或使用新版本发布。');
  }
  const definition={version,name,entry:compat.filename(entry.file),css:(entry.css||[]).map(compat.filename),size,sha256,url:RELEASE_ROOT+'/download/v'+version+'/'+name,files};
  await fs.rename(temp,path.join(out,name));
  catalog[id]=definition;
  console.log(id+' · '+name+' · '+definition.size+' 字节');
}
await fs.writeFile('.runtime/community-extension.json',JSON.stringify(catalog.community));
await fs.writeFile('.runtime/official-extensions.json',JSON.stringify(catalog));
for(const file of removeFromBase)await fs.unlink(path.join(ui,file));
await compat.forwardCore(ui,core);
await fs.unlink(manifestPath);
