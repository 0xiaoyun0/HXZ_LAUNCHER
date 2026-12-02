import fs from 'node:fs/promises';
import yauzl from 'yauzl';
import {inside,noLinks} from '../packages/engine/core/io.mjs';
import {MetadataReader} from '../packages/engine/core/mod-risks.mjs';
import {questionText} from './assistant-facts.mjs';

const modId=/^[a-z][a-z0-9_-]{1,63}$/;
const langKey=/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,119}$/;
const resourcePath=/^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)*$/;
const textureRef=/^([a-z][a-z0-9_-]{1,63}):([a-z0-9_][a-z0-9_.\/-]{0,100})$/;
const maxJar=256*1024**2;
function phrase(value){
  if(typeof value!=='string'||value.length>96||!/[\p{L}\p{N}]/u.test(value)||
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069<>@\\]|https?:|(?:token|secret|password)\s*[:=]|\bsk-[\w-]{8,}|[A-Za-z0-9+/_=-]{48,}/i.test(value))return '';
  const text=value.trim();
  return questionText(text)===text?text:'';
}
async function entryJSON(zip,entry,limit,budget){
  if(!entry||entry.uncompressedSize>limit||entry.compressedSize>limit||entry.uncompressedSize>budget.bytes||
    entry.uncompressedSize>Math.max(1024,entry.compressedSize*160)||entry.generalPurposeBitFlag&1)return {};
  budget.bytes-=entry.uncompressedSize;
  const stream=await zip.openReadStreamPromise(entry),chunks=[];let size=0;
  for await(const chunk of stream){size+=chunk.length;if(size>entry.uncompressedSize)throw Error('资源超出声明大小');chunks.push(chunk);}
  const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return value&&typeof value==='object'&&!Array.isArray(value)?value:{};
}
function modelScore(item,ns,input){
  const simple=item.split('/').at(-1);
  if(input.tokens.has(ns+':'+item)||input.tokens.has(ns+':item/'+item)||input.tokens.has('models/item/'+item+'.json')||
    input.tokens.has('textures/item/'+item+'.png'))return 12;
  return !input.specific&&simple.length>=3&&input.parts.has(simple)?7:0;
}
async function examine(zip,allowed,input,budget){
  const sections=new Map();
  for await(const entry of zip.eachEntry()){
    const match=/^assets\/([a-z][a-z0-9_-]{1,63})\/(lang\/(?:en_us|zh_cn)\.json|models\/item\/(.+)\.json|textures\/(.+)\.png)$/.exec(entry.fileName);
    if(!match||!allowed.includes(match[1])||entry.fileName.length>220)continue;
    const [,ns,file,model,texture]=match;
    if(!sections.has(ns))sections.set(ns,{langs:new Map(),models:new Map(),textures:new Set()});
    const section=sections.get(ns);
    if(model&&resourcePath.test(model))section.models.set(model,entry);
    else if(texture&&resourcePath.test(texture))section.textures.add(texture);
    else if(file.startsWith('lang/'))section.langs.set(file.slice(5,10),entry);
  }
  const out=[];
  for(const [ns,section] of sections){
    const named=input.parts.has(ns);
    const en=await entryJSON(zip,section.langs.get('en_us'),384*1024,budget).catch(()=>({}));
    const zh=await entryJSON(zip,section.langs.get('zh_cn'),384*1024,budget).catch(()=>({}));
    const modelMatches=new Map();
    for(const key of new Set([...Object.keys(en),...Object.keys(zh)])){
      if(!langKey.test(key))continue;
      const a=phrase(en[key]),b=phrase(zh[key]),lower=key.toLowerCase();
      const item=lower.startsWith('item.'+ns+'.')?lower.slice(ns.length+6):'';
      const direct=input.tokens.has(lower);
      const byValue=named&&!input.specific&&((a.length>=3&&a.toLowerCase()!==ns&&input.text.includes(a.toLowerCase()))||
        (b.length>=2&&b.toLowerCase()!==ns&&input.text.includes(b.toLowerCase())));
      const byItem=named&&item&&modelScore(item,ns,input);
      const tokens=lower.split(/[.:-]/).filter(s=>s!==ns&&s.length>=4);
      const relevant=named&&!input.specific&&tokens.some(w=>input.parts.has(w));
      const score=direct?16:byValue?13:byItem?10:relevant?6:named&&!input.specific&&input.lang?1:0;
      if(!score)continue;
      if(item&&(direct||byValue||byItem))modelMatches.set(item,10);
      if(a||b)out.push({score,line:'词条 '+ns+' · '+key+[a&&'en_us '+JSON.stringify(a),b&&'zh_cn '+JSON.stringify(b)].filter(Boolean).map(v=>' · '+v).join('')});
    }
    const candidates=[...section.models].map(([item,entry])=>({item,entry,score:(named&&modelScore(item,ns,input))||modelMatches.get(item)||
      (named&&!input.specific&&input.model?1:0)})).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,3);
    for(const {item,entry,score} of candidates){
      out.push({score:score+1,line:'物品模型 '+ns+':'+item+' · models/item/'+item+'.json'});
      const model=await entryJSON(zip,entry,32*1024,budget).catch(()=>({}));
      const textures=Object.values(model.textures&&typeof model.textures==='object'?model.textures:{});
      for(const ref of textures.slice(0,12)){
        const m=typeof ref==='string'&&textureRef.exec(ref);
        if(m&&resourcePath.test(m[2])&&sections.get(m[1])?.textures.has(m[2]))
          out.push({score,line:'模型 '+ns+':'+item+' 引用已存在纹理 '+ref});
      }
    }
    for(const name of section.textures){
      const score=input.tokens.has(ns+':'+name)?13:
        (name.startsWith('item/')&&(modelMatches.has(name.slice(5))||(named&&modelScore(name.slice(5),ns,input))))?8:0;
      if(score)out.push({score,line:'纹理 '+ns+':'+name+' · textures/'+name+'.png'});
    }
  }
  return out;
}

// Only declared namespaces in actual active JARs are eligible. Reading indexes
// lists filenames; only two language tables and a few referenced item models can be opened.
export async function clientResourceEvidence({base,rows,question}){
  if(typeof question!=='string'||!question.trim()||!Array.isArray(rows))return [];
  const text=question.slice(0,500).toLowerCase(),tokens=new Set((text.match(/[a-z0-9_][a-z0-9_./:-]*/g)||[]).map(s=>s.replace(/[.:/-]+$/,'')));
  const parts=new Set(text.match(/[a-z0-9_-]+/g)||[]);
  const specific=[...tokens].some(s=>s.includes('.')||s.includes(':'));
  const input={text,tokens,parts,specific,lang:/翻译|译名|中文|语言|文本|translation|lang\b/i.test(text),
    model:/物品|模型|纹理|贴图|材质|item|model|texture/i.test(text)};
  const candidates=[];
  for(const row of rows){
    if(typeof row?.file!=='string'||!/^mods\/[^\\/:\x00-\x1f]{1,240}\.jar$/i.test(row.file)||row.unreadable)continue;
    const names=[...new Set((row.mods||[]).map(m=>m.id).filter(s=>typeof s==='string'&&modId.test(s)))],named=names.filter(s=>parts.has(s));
    if(named.length)candidates.push({file:row.file,names:named,priority:1});
    else if(specific&&names.length)candidates.push({file:row.file,names:names.slice(0,4),priority:0});
  }
  // A direct namespace narrows the entire scan, including fallback entries.
  const named=candidates.some(c=>c.priority),sources=candidates.filter(c=>!named||c.priority)
    .sort((a,b)=>a.file.localeCompare(b.file)).slice(0,4);
  const budget={bytes:1024*1024,entries:32000},hits=[];
  for(const source of sources){
    let handle,zip;
    try{
      const file=inside(base,source.file);
      await noLinks(file);handle=await fs.open(file,'r');const stat=await handle.stat(),ref=await fs.lstat(file);await noLinks(file);
      if(!stat.isFile()||!ref.isFile()||stat.dev!==ref.dev||stat.ino!==ref.ino||stat.size>maxJar)continue;
      zip=await yauzl.fromRandomAccessReaderPromise(new MetadataReader(handle,stat.size),stat.size,{autoClose:false});
      if(zip.entryCount>20000||zip.entryCount>budget.entries)continue;
      budget.entries-=zip.entryCount;
      hits.push(...await examine(zip,source.names,input,budget));
    }catch{/* Resource evidence is optional if the player has moved or replaced a JAR. */}
    finally{zip?.close();await handle?.close().catch(()=>{});}
  }
  const lines=[],seen=new Set();let chars=0;
  for(const hit of hits.sort((a,b)=>b.score-a.score)){
    const size=hit.line.length+(lines.length?1:0);
    if(seen.has(hit.line)||chars+size>1800)continue;
    seen.add(hit.line);lines.push(hit.line);chars+=size;
    if(lines.length===12)break;
  }
  return lines;
}
