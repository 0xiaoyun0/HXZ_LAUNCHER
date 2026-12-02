import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';

const entryFiles={
  'vite':['bin/vite.js','dist/node/cli.js'],
  'typescript':['bin/tsc','lib/_tsc.js'],
  'three':['build/three.module.js','build/three.core.js'],
  '@types/three':['index.d.ts'],
  '@kitlangton/rolling-number':['dist/index.js','dist/styles.css']
};
const json=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const regular=async file=>{const s=await fs.stat(file);return s.isFile()&&s.size>0;};

async function ready(app,locked){
  const modules=path.join(app,'node_modules');
  try{
    const installed=(await json(path.join(modules,'.package-lock.json')))?.packages;
    if(!installed||typeof installed!=='object')return false;
    for(const [name,pkg] of Object.entries(locked)){
      if(!name)continue;
      const actual=installed[name];
      if(actual ? actual.version!==pkg.version||actual.integrity!==pkg.integrity : !pkg.optional&&!pkg.devOptional)return false;
    }
    if(Object.keys(installed).some(name=>!locked[name]))return false;
    const checks=await Promise.all(Object.entries(entryFiles).map(async([name,files])=>{
      const dir=path.join(modules,name);
      if((await json(path.join(dir,'package.json'))).version!==locked['node_modules/'+name]?.version)return false;
      return (await Promise.all(files.map(file=>regular(path.join(dir,file))))).every(Boolean);
    }));
    if(!checks.every(Boolean))return false;
    // The rolling-number entry imports its implementation from a hashed sibling.
    const dist=path.join(modules,'@kitlangton/rolling-number/dist');
    const source=await fs.readFile(path.join(dist,'index.js'),'utf8');
    const chunks=[...source.matchAll(/\bfrom\s*["']\.\/(chunk-[\w-]+\.js)["']/g)];
    return chunks.length>0&&(await Promise.all(chunks.map(([,name])=>regular(path.join(dist,name))))).every(Boolean);
  }catch(error){
    if(error instanceof SyntaxError||['ENOENT','ENOTDIR'].includes(error.code))return false;
    throw error;
  }
}

function install(app){
  const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['ci','--no-audit','--no-fund'],{
    cwd:app,shell:process.platform==='win32',stdio:'inherit',windowsHide:true
  });
  if(result.error)throw result.error;
  if(result.status!==0)throw Error('LINKING 依赖安装失败，请检查上方 npm 的错误后重试');
}

export async function ensureLinkingDependencies(app,restore=install){
  const cache=path.resolve(app,'../../.runtime');
  await fs.mkdir(cache,{recursive:true});
  // npm ci replaces the whole tree. An OS-backed write lock is released even if
  // a build is killed; Android and desktop must recheck after obtaining it.
  const lock=new DatabaseSync(path.join(cache,'linking-dependencies.sqlite'));
  try{
    for(;;){
      try{lock.exec('BEGIN IMMEDIATE');break;}
      catch(error){if(error.errcode!==5&&error.errcode!==6)throw error;await wait(200);}
    }
    const locked=(await json(path.join(app,'package-lock.json'))).packages;
    if(await ready(app,locked))return;
    await restore(app);
    if(!await ready(app,locked))throw Error('LINKING 依赖安装后仍缺少构建文件或与 package-lock.json 不符，请检查 npm 缓存及磁盘状态');
  }finally{lock.close();}
}
