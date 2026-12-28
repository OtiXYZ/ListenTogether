const {createHash,createPublicKey,verify}=require('node:crypto');
const {readFileSync,statSync}=require('node:fs');
const {mkdir,writeFile,rename,unlink}=require('node:fs/promises');
const {join}=require('node:path');
const {gunzipSync}=require('node:zlib');
const types={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',
  svg:'image/svg+xml',png:'image/png',jpg:'image/jpeg',webp:'image/webp',
  wasm:'application/wasm',woff2:'font/woff2',ttf:'font/ttf'};
const limit=32*1024*1024;
const target='desktop-ui-v1';
const sha256=data=>createHash('sha256').update(data).digest('hex');

function validate(files,bootstrap) {
  const result=new Map();
  for (const [name,string] of Object.entries(files)) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.startsWith('api/') ||
        name.split('/').some(segment=>segment.startsWith('.')) ||
        !Object.hasOwn(types,name.split('.').pop())) throw Error('Unexpected asset');
    result.set(name,Buffer.from(string,'base64'));
  }
  const page=result.get('music.html')?.toString();
  const recovery=page?.match(/<script id="entry-recovery">([\s\S]*?)<\/script>/)?.[1];
  const script=page?.match(/<script id="player-entry"[^>]*src="\.\/([\w.-]+\.js)"/)?.[1];
  if (!recovery || createHash('sha256').update(recovery).digest('base64')!==bootstrap ||
      !result.get(script)?.length) throw Error('Incompatible desktop entry');
  return result;
}
function inspect(envelope,config) {
  const {payload,signature}=envelope;
  const bytes=Buffer.from(payload,'base64url');
  if (!verify('sha256',bytes,config.key,Buffer.from(signature,'base64url'))) throw Error('Invalid signature');
  const info=JSON.parse(bytes);
  if (info.target!==target || info.shell!==config.version || info.origin!==config.site ||
      !Number.isSafeInteger(info.revision) || info.revision<1 || !/^[a-f0-9]{64}$/.test(info.sha256))
    throw Error('Wrong channel');
  return info;
}
function unpack(bytes,info,config) {
  if (bytes.length>limit || sha256(bytes)!==info.sha256) throw Error('Bad download');
  return validate(JSON.parse(gunzipSync(bytes,{maxOutputLength:64*1024*1024})),config.bootstrap);
}
async function download(url,max) {
  const response=await fetch(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(25000)});
  if (!response.ok || !response.body || Number(response.headers.get('content-length'))>max) throw Error('Unavailable');
  const chunks=[];
  let total=0;
  for await (const part of response.body) {
    total+=part.length;
    if (total>max) throw Error('Too large');
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

function updater(directory,config,get=download) {
  const pointer=join(directory,'current.json');
  let revision=0, current=null, pending, staged=false;
  let activeName,stagedName;

  try {
    if (statSync(pointer).size>16384) throw Error('Oversized manifest');
    const info=inspect(JSON.parse(readFileSync(pointer)),config);
    const cached=join(directory,info.sha256+'.gz');
    if (statSync(cached).size>limit) throw Error('Oversized bundle');
    current=unpack(readFileSync(cached),info,config);
    revision=info.revision;
    activeName=info.sha256+'.gz';
  } catch { /* Missing or damaged cache: use the bundled player. */ }
  async function refresh() {
    const source=new URL('desktop-updates/'+config.version+'/',config.site);
    const envelope=JSON.parse(await get(new URL('manifest.json',source),16384));
    const info=inspect(envelope,config);
    if (info.revision<=revision) return staged?'新版已准备好，下次启动时生效。':'已是最新版本。';
    const name=info.sha256+'.gz';
    const body=await get(new URL(name,source),limit);
    unpack(body,info,config);
    await mkdir(directory,{recursive:true,mode:0o700});
    const file=join(directory,name);
    const previous=staged && stagedName;
    await writeFile(file+'.tmp',body,{mode:0o600});
    await rename(file+'.tmp',file);
    await writeFile(pointer+'.tmp',JSON.stringify(envelope),{mode:0o600});
    await rename(pointer+'.tmp',pointer);
    revision=info.revision;
    staged=true;
    stagedName=name;
    if (previous && previous!==name && previous!==activeName) await unlink(join(directory,previous)).catch(()=>{});
    return '新版已准备好，下次启动时生效。';
  }
  return {current,check(){
    if (!pending) pending=refresh().catch(()=>'暂时无法验证更新，继续使用当前版本。')
      .finally(()=>{pending=null;});
    return pending;
  }};
}
function openUpdates(app,root) {
  const key=createPublicKey({key:Buffer.from(readFileSync(join(__dirname,'web-update-public-key.txt'),'utf8').trim(),'base64'),format:'der',type:'spki'});
  const version=require('./package.json').version;
  return updater(join(app.getPath('userData'),'desktop-updates',version),{
    key,version,site:root.href,bootstrap:require('./site.json').bootstrap,
  });
}
module.exports={openUpdates,updater,types,validate,target,sha256};
