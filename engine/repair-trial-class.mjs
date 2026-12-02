// Read class annotations without loading either the class or an annotation processor.
// The JAR contains these reviewed class files plus launcher-authored metadata only.
export function clientEntrypoints(bytes,id,entry){
  let at=0;
  const u1=()=>bytes.readUInt8(at++),u2=()=>{const v=bytes.readUInt16BE(at);at+=2;return v;},u4=()=>{const v=bytes.readUInt32BE(at);at+=4;return v;};
  if(u4()!==0xcafebabe)throw Error('编译器返回了无效的类文件');
  u2();u2();const count=u2(),pool=[];
  for(let i=1;i<count;i++){
    const tag=u1();
    if(tag===1){const len=u2();pool[i]=bytes.toString('utf8',at,at+len);at+=len;}
    else if([3,4,9,10,11,12,17,18].includes(tag))at+=4;
    else if(tag===5||tag===6){at+=8;i++;}
    else if([7,8,16,19,20].includes(tag))at+=2;
    else if(tag===15)at+=3;
    else throw Error('不支持的 Java 类文件');
  }
  function annotation(){const type=pool[u2()],n=u2(),values=Object.create(null);for(let i=0;i<n;i++){const key=pool[u2()];values[key]=element();}return {type,values};}
  function element(){
    const tag=String.fromCharCode(u1());
    if(tag==='e')return {enum:pool[u2()],value:pool[u2()]};
    if(tag==='['){const n=u2();return Array.from({length:n},element);}
    if(tag==='@')return annotation();
    if('BCDFIJSZsc'.includes(tag))return pool[u2()];
    throw Error('无效 Java 注解');
  }
  const entries=[];
  function attributes(inspect){
    const count=u2();
    for(let i=0;i<count;i++){
      const name=pool[u2()],len=u4(),end=at+len;
      if(end>bytes.length)throw Error('类属性截断');
      if(inspect&&name==='RuntimeVisibleAnnotations'){
        const n=u2();for(let j=0;j<n;j++)entries.push(annotation());
        if(at!==end)throw Error('类注解长度无效');
      }
      at=end;
    }
  }
  at+=6;const ifaces=u2();at+=2*ifaces;
  for(let section=0;section<2;section++){const n=u2();for(let i=0;i<n;i++){at+=6;attributes(false);}}
  attributes(true);if(at!==bytes.length)throw Error('无效 Java 类文件长度');
  let primary=false;
  for(const {type,values} of entries){
    const mod=type==='Lnet/neoforged/fml/common/Mod;',subscriber=type==='Lnet/neoforged/fml/common/EventBusSubscriber;';
    if(!mod&&!subscriber)continue;
    const dist=mod?values.dist:values.value;
    if(!Array.isArray(dist)||dist.length!==1||dist[0]?.enum!=='Lnet/neoforged/api/distmarker/Dist;'||dist[0].value!=='CLIENT')
      throw Error('模组入口和自动事件订阅器必须显式限定 Dist.CLIENT');
    if((mod?values.value:values.modid)!==id)throw Error('客户端模组入口或订阅器的 modId 与方案不一致');
    if(mod){if(!entry)throw Error('客户端补丁只允许 ClientRepair 作为模组入口');primary=true;}
  }
  if(entry&&!primary)throw Error('ClientRepair 需要声明 @Mod(value="'+id+'", dist=Dist.CLIENT)');
}
