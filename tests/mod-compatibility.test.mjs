import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buffer} from 'node:stream/consumers';
import yazl from 'yazl';
import {confirmModRisks,installedModRisks} from '../packages/engine/core/mod-risks.mjs';
import {matchesModVersion} from '../packages/engine/core/mod-compat-manifest.mjs';

const neo='META-INF/neoforge.mods.toml', fabric='fabric.mod.json';
async function jar(entries){
  const zip=new yazl.ZipFile(),done=buffer(zip.outputStream);
  for(const [name,body] of Object.entries(entries))zip.addBuffer(Buffer.from(body),name);
  zip.end();return done;
}
async function fixture(t,loader){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-dependencies-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const gameRoot=path.join(tmp,'game'),dir=path.join(gameRoot,'versions','qa'),data=path.join(tmp,'profile');
  const meta={id:'qa',patches:[{id:'game',version:'1.21.1'},{id:loader,version:loader==='fabric'?'0.16.3':'21.1.252'}]};
  async function write(name,body){const file=path.join(dir,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,body);}
  await write('qa.json',JSON.stringify(meta));
  return {write,remove:name=>fs.rm(path.join(dir,name)),scan:()=>installedModRisks({gameRoot},'qa',meta,{data})};
}
const neoMod=(id,version)=>`[[mods]]\nmodId='${id}'\nversion='${version}'\n`;
const neoDep=(owner,id,type,versionRange,side='BOTH')=>`[[dependencies.${owner}]]\nmodId='${id}'\ntype='${type}'\nside='${side}'\nversionRange='${versionRange}'\n`;
const fab=(id,version,extra={})=>JSON.stringify({schemaVersion:1,id,version,...extra});

test('NeoForge checks declared relationships against active identities and loader overrides',async t=>{
  const f=await fixture(t,'neoforge');
  const declared=neoMod('quest_book','1.0.0')+"description = '''\n[[mods]]\nmodId = \"not_a_mod\"\n'''\n"+
    neoDep('quest_book','quest_core','required','[2.0,3.0)')+
    neoDep('quest_book','bad_mix','incompatible','[1.0,2.0)')+
    neoDep('quest_book','server_only','required','*','SERVER')+neoDep('quest_book','optional','optional','*');
  await f.write('mods/renamed.jar',await jar({[neo]:declared}));
  await f.write('mods/disabled.jar.disabled',await jar({[neo]:neoMod('quest_core','2.1')}));
  let risks=await f.scan();
  assert.deepEqual(risks.map(r=>r.kind),['missing-dependency']);assert.match(risks[0].detail,/quest_core/);
  await f.write('mods/bad.jar',await jar({[neo]:neoMod('bad_mix','1.3')+neoMod('quest_core','1.6')}));
  risks=await f.scan();assert.deepEqual(risks.map(r=>r.kind).sort(),['dependency-version','incompatible']);
  await f.write('config/fml.toml','dependencyOverrides.quest_book=["-bad_mix"]\n');
  assert.deepEqual(await f.scan(),[]);
  await f.remove('config/fml.toml');
  await f.write('mods/second.jar',await jar({[neo]:neoMod('quest_core','2.4')}));
  risks=await f.scan();
  const duplicate=risks.find(r=>r.kind==='duplicate-mod');
  assert.deepEqual(duplicate.files,['mods/bad.jar','mods/second.jar']);assert.match(duplicate.matched[0].version,/1.6.*2.4/);
  assert.ok(!risks.some(r=>r.kind==='dependency-version'));
  await f.remove('mods/bad.jar');
  assert.deepEqual(await f.scan(),[]);
});

test('Fabric aliases, alternatives, built-ins, nested candidates and server-only jars do not create false warnings',async t=>{
  const f=await fixture(t,'fabric');
  const body=fab('ui_tools','2.0.0',{contact:{sources:'https://github.com/example/ui-tools'},
    depends:{widgets:['>=3 <4','^1.2.0'],minecraft:'1.21.1',fabricloader:'>=0.15',java:'>=17'},
    breaks:{legacy_screen:'*'},conflicts:{old_theme:'*'}});
  await f.write('mods/ui.jar',await jar({[fabric]:body}));
  await f.write('mods/server.jar',await jar({[fabric]:fab('legacy_screen','1.0',{environment:'server'})}));
  let risks=await f.scan();
  assert.deepEqual(risks.map(r=>r.kind),['missing-dependency']);
  assert.deepEqual([risks[0].dependencyId,risks[0].relation,risks[0].requirement],['widgets','required',['>=3 <4','^1.2.0']]);
  assert.ok(risks[0].evidence.some(e=>e.url==='https://github.com/example/ui-tools'));
  const child=await jar({[fabric]:fab('widget_server','1.2.5',{provides:['widgets']})});
  const optional=await jar({[fabric]:fab('legacy_screen','1.4')});
  const parent=await jar({[fabric]:fab('ui_bundle','1',{jars:[{file:'lib/ui.jar'},{file:'lib/optional.jar'}]}),'lib/ui.jar':child,'lib/optional.jar':optional});
  await f.write('mods/bundle.jar',parent);assert.deepEqual(await f.scan(),[]);
  await f.write('mods/other-bundle.jar',await jar({[fabric]:fab('other_bundle','1',{jars:[{file:'buried.jar'}]}),'buried.jar':child}));
  assert.deepEqual(await f.scan(),[]);
  await f.write('mods/active.jar',await jar({[fabric]:fab('legacy_screen','1.2')}));
  await f.write('mods/style.jar',await jar({[fabric]:fab('old_theme','1.0')}));
  risks=await f.scan();assert.deepEqual(risks.map(r=>r.kind).sort(),['declared-conflict','incompatible']);
  await f.write('config/fabric_loader_dependencies.json',JSON.stringify({version:1,overrides:{ui_tools:{'-breaks':{legacy_screen:'*'}}}}));
  assert.deepEqual(await f.scan(),[]);
});

test('NeoForge JarJar metadata must point to real mod identities, and an unreadable archive leaves the inventory uncertain',async t=>{
  const f=await fixture(t,'neoforge');
  await f.write('mods/ui.jar',await jar({[neo]:neoMod('ui_tools','1')+neoDep('ui_tools','lib_x','required','[1.0,)')}));
  const nested='META-INF/jarjar/renamed.jar',descriptor=JSON.stringify({jars:[{path:nested,identifier:{group:'g',artifact:'different_artifact_name'},version:{artifactVersion:'1.2'}}]});
  await f.write('mods/host.jar',await jar({[neo]:neoMod('bundle','1'),'META-INF/jarjar/metadata.json':descriptor,[nested]:await jar({[neo]:neoMod('lib_x','1.2')})}));
  assert.deepEqual(await f.scan(),[]);
  await f.write('mods/host.jar',await jar({[neo]:neoMod('bundle','1'),'META-INF/jarjar/metadata.json':descriptor,[nested]:await jar({[neo]:neoMod('different_id','1.2')})}));
  assert.deepEqual((await f.scan()).map(r=>r.kind),['missing-dependency']);
  await f.write('mods/corrupt.jar','truncated');
  assert.deepEqual(await f.scan(),[]);
});

test('version predicates are tri-state and avoid applying npm ranges as Maven rules',()=>{
  for(const [loader,version,range,expected] of [
    ['neoforge','1.5','(,1.0],[1.4,2.0)',true],['neoforge','2','[1.0,2)',false],['neoforge','1.0.0.0','[1]',true],
    ['neoforge','1.2-beta','[1,2)',null],['neoforge','1.0','1.4',null],
    ['fabric','1.2.3','1.2',false],['fabric','1.2.0','1.2',true],['fabric','1.2.6',['3.x','>=1.2 <2'],true],
    ['fabric','1.2.0',['1.x','unknown_range'],true],['fabric','4.0.0',['3.x','unknown_range'],null],
    ['fabric','23w31a','>=1.20',null],['fabric','0.2','^0.1',null]
  ])assert.equal(matchesModVersion(loader,version,range),expected,[loader,version,range].join(' '));
});

test('partial scans show new proven warnings and preserve earlier acknowledgements',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'hxz-mod-risk-ack-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  const asked=[],a={fingerprint:'first'},b={fingerprint:'second'};
  const ask=async risks=>{asked.push(risks.map(r=>r.fingerprint));return true;};
  const check=(risks,incomplete)=>confirmModRisks(data,'instance',risks,ask,{incomplete});
  await check([a],false);await check([],true);await check([b],true);await check([a,b],false);
  assert.deepEqual(asked,[['first'],['second']]);
  await check([],false);await check([a],false);assert.deepEqual(asked.at(-1),['first']);
});
