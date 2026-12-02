import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buffer} from 'node:stream/consumers';
import {createHash} from 'node:crypto';
import yazl from 'yazl';
import {installedModRisks,confirmModRisks} from '../packages/engine/core/mod-risks.mjs';
import {modRiskRules} from '../packages/engine/core/mod-risk-rules.mjs';
import {preflight} from '../engine/preflight.mjs';

const spec=modRiskRules[0], descriptor='META-INF/jarjar/metadata.json',toml='META-INF/neoforge.mods.toml';
const metadata={id:'pack',patches:[{id:'game',version:'1.21.1'},{id:'neoforge',version:'21.1.250'}]};
async function archive(entries,entryOptions){
  const zip=new yazl.ZipFile(),result=buffer(zip.outputStream);
  for(const [name,body] of Object.entries(entries))zip.addBuffer(Buffer.from(body),name,entryOptions);
  zip.end();return result;
}
const manifest=(id,version)=>`[[mods]]\nmodId = "${id}"\nversion = "${version}"\n`;
async function modJar(mod,declared='1.1.15',actual=declared,entryOptions){
  const nested='META-INF/jarjar/library-renamed.jar';
  const jars=[{identifier:{group:spec.library.group,artifact:spec.library.artifact},version:{artifactVersion:declared},path:nested}];
  return archive({[toml]:manifest(mod.id,mod.version),[descriptor]:JSON.stringify({jars}),[nested]:await archive({[toml]:manifest('xaerolib',actual)},entryOptions)},entryOptions);
}
async function fixture(t){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-mod-risk-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const data=path.join(tmp,'launcher'),root=path.join(tmp,'game'),dir=path.join(root,'versions','pack');
  async function write(name,body,base=dir){const file=path.join(base,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,body);}
  await write('pack.json',JSON.stringify(metadata));await write('pack.jar','client');
  const settings={gameRoot:root,instanceSettings:{pack:{}}};
  return {data,root,dir,write,settings,read:(m=metadata,rules=modRiskRules)=>installedModRisks(settings,'pack',m,{data,rules})};
}
test('a truncated JAR leaves a visible incomplete scan in preflight',async t=>{
  const {write,data,settings}=await fixture(t);
  await write('mods/incomplete.jar','PK');
  const snapshot={instances:[{id:'pack',installed:true}],settings,accounts:[]};
  const result=await preflight(snapshot,'pack',{data,tools:{readVersion:async()=>metadata,findJava:async()=>[],architecture:()=>'x64'}});
  assert.equal(result.checks.find(check=>check.id==='mod-risk-scan')?.status,'unknown');
  assert.deepEqual(result.risks,[]);
});
test('renamed active mods, actual embedded library and effective config govern the preflight and launch advisory',async t=>{
  const {write,read,dir,data,settings}=await fixture(t),[mini,world]=spec.mods;
  await write('mods/unrelated-name.jar',await modJar(mini));
  await write('mods/b.jar',await modJar(world));
  let [risk]=await read();
  assert.deepEqual(risk.matched.map(m=>m.id),['xaerominimap','xaeroworldmap','xaerolib']);
  assert.deepEqual(risk.configPaths,[mini.config,world.config]);
  assert.equal(risk.fix,null);
  const snap={instances:[{id:'pack',installed:true}],settings,accounts:[]};
  const {checks,risks}=await preflight(snap,'pack',{data,tools:{readVersion:async()=>metadata,findJava:async()=>[],architecture:()=>'x64'}});
  assert.deepEqual(risks[0],risk);
  assert.equal(checks.at(-1).status,'warning');
  let prompts=0;
  const accept=async()=>{prompts++;return true;};
  assert.equal(await confirmModRisks(data,dir,[risk],async()=>false),false);
  assert.equal(await confirmModRisks(data,dir,[risk],accept),true);
  assert.equal(await confirmModRisks(data,dir,[risk],accept),true);
  assert.equal(prompts,1);
  await write(mini.template,'update_notifications = false');
  assert.deepEqual((await read())[0].configPaths,[world.config]);
  await write(mini.config,'ignored_update = 1');
  assert.deepEqual((await read())[0].configPaths,[mini.config,world.config]);
  await write(mini.config,'update_notifications = false');
  await write(world.config,'update_notifications = false');
  assert.deepEqual(await read(),[]);
  assert.equal(await confirmModRisks(data,dir,[],accept),true);
  await write(world.config,'update_notifications = true');
  [risk]=await read();
  assert.deepEqual(risk.configPaths,[world.config]);
  await confirmModRisks(data,dir,[risk],accept);assert.equal(prompts,2);
  await write(world.config,'update_notifications = true\nupdate_notifications = false');
  assert.deepEqual(await read(),[]);
  await write(world.config,'update_notifications = maybe');assert.deepEqual(await read(),[]);
});

test('other loader builds, disabled jars, replaced or competing libraries never inherit the recorded incident',async t=>{
  const {write,read,dir,settings,root}=await fixture(t),[mini]=spec.mods;
  await write('mods/other.jar.disabled',await modJar(mini));
  await write('mods/map.jar',await modJar({...mini,version:'25.3.14'}));
  assert.deepEqual(await read(),[]);
  await write('mods/map.jar',await modJar(mini,'1.1.15','1.1.16'));assert.deepEqual(await read(),[]);
  await write('mods/map.jar',await modJar(mini));assert.equal((await read()).length,1);
  const wrong={...metadata,patches:[metadata.patches[0],{id:'neoforge',version:'21.1.251'}]};
  assert.deepEqual(await read(wrong),[]);
  await write('mods/another.jar',await modJar({id:'another',version:'1'},'1.1.16'));assert.deepEqual(await read(),[]);
  await fs.rm(path.join(dir,'mods','another.jar'));
  await write('mods/standalone.jar',await archive({[toml]:manifest('xaerolib','1.1.18')}));assert.deepEqual(await read(),[]);
  settings.instanceSettings.pack.isolated=false;
  await write('mods/shared.jar',await modJar(mini),root);assert.equal((await read()).length,1);
  await write(mini.config,'update_notifications = false',root);assert.deepEqual(await read(),[]);
});

test('a related commit appears only when the installed artifact hash and mod identity agree',async t=>{
  const {write,read}=await fixture(t),[mini]=spec.mods;
  await write('mods/map.jar',await modJar(mini));
  const related=await archive({[toml]:manifest('linked','1')});
  const source={label:'Exact related source',url:'https://github.com/example/sample/commit/'+'a'.repeat(40)};
  const rules=[{...spec,relatedSources:[{id:'linked',version:'1',sha256:createHash('sha256').update(related).digest('hex'),source}]}];
  const present=async()=>(await read(metadata,rules))[0].evidence.some(e=>e.url===source.url);
  assert.equal(await present(),false);
  await write('mods/custom.jar',related);assert.equal(await present(),true);
  const otherBytes=Buffer.from(related);otherBytes[10]^=1; // Local header timestamp only. Central directory and decoded manifests are identical.
  await write('mods/custom.jar',otherBytes);assert.equal(await present(),false);
  await write('mods/custom.jar',await archive({[toml]:manifest('linked','1'),'extra':'different bytes'}));assert.equal(await present(),false);
});

test('warm scans of unchanged large JARs reuse declarations and read only the ZIP index',async t=>{
  const {write,read,dir}=await fixture(t),file=path.join(dir,'mods','large.jar');
  const body=await archive({[toml]:manifest('sample','1'),'assets/sample/padding.bin':Buffer.alloc(2*1024*1024)}, {compress:false});
  await write('mods/large.jar',body);assert.deepEqual(await read(),[]);
  const open=fs.open.bind(fs);let totalRead=0;
  t.mock.method(fs,'open',async(name,...args)=>{
    const handle=await open(name,...args);
    if(name===file){
      const readBlock=handle.read.bind(handle);
      handle.read=async(...params)=>{const result=await readBlock(...params);totalRead+=result.bytesRead;return result;};
    }
    return handle;
  });
  assert.deepEqual(await read(),[]);
  assert.ok(totalRead>0&&totalRead<256*1024,'warm JAR reads: '+totalRead);
});

test('a same-name replacement with identical size and filesystem times invalidates cached embedded-library evidence in either direction',async t=>{
  const {write,read,dir}=await fixture(t),[mini]=spec.mods;
  const file=path.join(dir,'mods','map.jar'),entryOptions={compress:false,mtime:new Date('2024-01-01T00:00:00Z')};
  const affected=await modJar(mini,'1.1.15','1.1.15',entryOptions),different=await modJar(mini,'1.1.15','1.1.16',entryOptions);
  assert.equal(affected.length,different.length);
  const realLstat=fs.lstat.bind(fs);
  t.mock.method(fs,'lstat',async(name,...args)=>{
    const stat=await realLstat(name,...args);
    if(name===file)stat.mtimeMs=stat.ctimeMs=1704067200000;
    return stat;
  });
  await write('mods/map.jar',different);assert.deepEqual(await read(),[]);
  await write('mods/map.jar',affected);const [risk]=await read();assert.ok(risk);
  await write('mods/map.jar',different);assert.deepEqual(await read(),[]);
  await write('mods/map.jar',affected);assert.equal((await read())[0].fingerprint,risk.fingerprint);
});
