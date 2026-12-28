const { utilityProcess } = require('electron');
const { randomBytes } = require('node:crypto');
const { join } = require('node:path');

async function localHost(profile, ses, getOwner, disconnected, runtime) {
  const access = randomBytes(32).toString('hex');
  const child = utilityProcess.fork(join(__dirname,'local-host.mjs'),[join(profile,'local-player'),runtime],{
    serviceName:'同频本地播放服务',stdio:'ignore',
  });
  let ready = false;
  let stopping = false;
  let alive = true;
  const ended=new Promise(resolve=>{
    child.once('exit',()=>{
      alive=false;
      resolve();
      if (ready && !stopping) disconnected();
    });
  });
  const port=await new Promise((resolve,reject)=>{
    const failure=()=>reject(Error('无法启动本机播放器。'));
    const timer=setTimeout(()=>{child.kill();failure();},15000);
    child.once('exit',()=>{clearTimeout(timer);failure();});
    child.once('message',value=>{
      clearTimeout(timer);
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        child.kill();
        return failure();
      }
      resolve(value);
    });
    child.postMessage(access);
  });
  const site='http://127.0.0.1:'+port+'/';
  // Local port discovery alone never confers access. Restrict the capability
  // to this player, the exact origin and requests originating in this app.
  ses.webRequest.onBeforeSendHeaders((details,done)=>{
    const headers=details.requestHeaders;
    for (const key of Object.keys(headers)) if (key.toLowerCase()==='x-tp-local') delete headers[key];
    if (new URL(details.url).origin!==new URL(site).origin) return done({requestHeaders:headers});
    const owner=getOwner();
    if (!alive || stopping || !owner || owner.isDestroyed() || details.webContentsId!==owner.id) return done({cancel:true});
    headers['X-TP-Local']=access;
    done({requestHeaders:headers});
  });
  ready=true;
  return {
    site,
    async close(){
      if (!alive) return;
      stopping=true;
      child.postMessage('quit');
      const timer=setTimeout(()=>child.kill(),3000);
      await ended;
      clearTimeout(timer);
    },
  };
}
module.exports={localHost};
