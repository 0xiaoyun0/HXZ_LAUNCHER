import {useState} from 'react';

export type FileView={path:string;content:string};

export function AssistantFilePreview({files}:{files:(FileView|string)[]}){
  const [index,setIndex]=useState(0);
  const file=files[index];
  if(!files.length)return null;
  return <section className="assistant-flow" aria-label="文件预览"><h3>文件预览</h3>
    {files.every(f=>typeof f==='string')?<ul>{files.map(f=><li key={String(f)}><code>{String(f)}</code></li>)}</ul>:<div className="mod-work-actions">
      {files.map((f,i)=>{const path=typeof f==='string'?f:f.path;return <button type="button" key={path} className="small-action"
        aria-pressed={index===i} onClick={()=>setIndex(i)}>{path}</button>;})}</div>}
    {file&&typeof file!=='string'&&<pre className="assistant-document" tabIndex={0} aria-label={'文件内容 '+file.path}>{file.content}</pre>}
  </section>;
}
