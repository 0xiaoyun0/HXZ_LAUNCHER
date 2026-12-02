import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {clientResourceEvidence} from '../engine/assistant-mod-resources.mjs';

async function fixture(t){
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-mod-evidence-')),mods=path.join(base,'mods');
  await fs.mkdir(mods);t.after(()=>fs.rm(base,{recursive:true,force:true}));
  const rows=[];
  async function add(name,ns,files){
    const zip=new yazl.ZipFile(),bytes=buffer(zip.outputStream);
    for(const [file,content] of Object.entries(files))zip.addBuffer(Buffer.from(typeof content==='string'?content:JSON.stringify(content)),file);
    zip.end();await fs.writeFile(path.join(mods,name+'.jar'),await bytes);
    rows.push({mods:[{id:ns}],file:'mods/'+name+'.jar'});
  }
  return {base,rows,add,read:question=>clientResourceEvidence({base,rows,question})};
}

test('reads exact English and Chinese keys, known item models and existing textures from declared namespaces',async t=>{
  const f=await fixture(t);
  await f.add('random-filename','town',{
    'assets/town/lang/en_us.json':{'item.town.wand':'Old Wand',unrelated:'Not part of this request'},
    'assets/town/lang/zh_cn.json':{'item.town.wand':'旧法杖'},
    'assets/town/models/item/wand.json':{textures:{layer0:'town:item/wood',particle:'town:item/absent'}},
    'assets/town/textures/item/wood.png':'only the presence of this sprite is relevant',
    'assets/other/lang/en_us.json':{'item.town.wand':'private from another namespace'},
    'data/town/lang/en_us.json':{'item.town.wand':'private server value'},
    'config/notes.json':'private', 'META-INF/source.java':'private'});
  const lines=await f.read('修复 town:wand 的模型与翻译'),text=lines.join('\n');
  assert.match(text,/item\.town\.wand.*Old Wand.*旧法杖/);assert.match(text,/物品模型 town:wand/);assert.match(text,/引用已存在纹理 town:item\/wood/);
  assert.doesNotMatch(text,/private|absent|Not part|presence of/);assert.ok(lines.length<=12);
  assert.deepEqual(await f.read('修复 town:absent'),[]);assert.deepEqual(await f.read('修复 missing:wand'),[]);
  assert.deepEqual(await f.read('移除无关模组'),[]);
  const key=await f.read('请翻译 item.town.wand');assert.match(key[0],/item\.town\.wand/);
  const phrase=await f.read('请修复 town 的“旧法杖”纹理');assert.match(phrase.join('\n'),/town:item\/wood/);
});

test('limits proof length and decoded tables, strips unsafe phrases and never opens an unlisted archive path',async t=>{
  const f=await fixture(t);
  const translations=Object.fromEntries(Array.from({length:70},(_,i)=>['town.key.'+i,'A description '+i+' of an item']));
  await f.add('oversize','town',{'assets/town/lang/en_us.json':'{"town.big":"'+ 'a'.repeat(400000)+'"}',
    'assets/town/lang/zh_cn.json':{...translations,'town.secret':'https://private.invalid/token',
      'town.path':'Loaded from /home/example/private','town.address':'Connected to 192.0.2.15',
      'town.credential':'Authorization: Bearer example-secret'}});
  assert.deepEqual(await f.read('翻译 town.big'),[]);assert.deepEqual(await f.read('翻译 town.secret'),[]);
  for(const key of ['town.path','town.address','town.credential'])assert.deepEqual(await f.read('翻译 '+key),[]);
  const sample=await f.read('帮我翻译 town');assert.equal(sample.length,12);assert.ok(sample.join('\n').length<=1800);
  f.rows[0].file='mods/../mods/oversize.jar';assert.deepEqual(await f.read('帮我翻译 town'),[]);
});

test('an exact unqualified key can match an installed namespace without including other archives or unrelated keys',async t=>{
  const f=await fixture(t);await f.add('one','town',{'assets/town/lang/en_us.json':{'screen.world.action':'Inspect',other:'Miscellaneous'}});
  assert.deepEqual(await f.read('翻译 screen.world.action'),['词条 town · screen.world.action · en_us "Inspect"']);
  assert.deepEqual(await f.read('翻译 screen.world.absent'),[]);
});
