// Run via test-host.mjs only in its disposable development client.
const { app, BrowserWindow, session }=require('electron');
const assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');
if (app.isPackaged || !process.argv.includes('--test-hidden') || require('./site.json').site) process.exit(1);
app.setPath('userData',__dirname);
app.dock?.hide();
app.whenReady().then(()=>{
  session.defaultSession.webRequest.onBeforeRequest((details,done)=>{
    const url=new URL(details.url);
    done({cancel:url.hostname!=='127.0.0.1' && !['data:','about:','file:','blob:'].includes(url.protocol)});
  });
});
require('./main.cjs');
const until=async fn=>{
  for (let i=0;i<200;i++){
    if (await fn()) return;
    await wait(65);
  }
  throw Error('Timeout');
};
async function smoke(){
  await app.whenReady();
  await until(()=>BrowserWindow.getAllWindows().some(win=>win.webContents.getURL().endsWith('/music.html')));
  const player=BrowserWindow.getAllWindows()[0];
  assert.equal(player.isVisible(),false);
  const contents=player.webContents;
  const origin=new URL(contents.getURL()).origin;
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  await until(()=>contents.executeJavaScript('!!document.querySelector("[data-usage=accept]")'));
  const privateAPI=await fetch(origin+'/api/session');
  assert.equal(privateAPI.status,403);
  const result=await contents.executeJavaScript(`fetch('/api/session?space=solo').then(async r=>{
    const data=await r.json();
    return [r.status,typeof window.tongpinDesktop,Boolean(data.privateCloud),Boolean(data.passwordAuth)];
  })`);
  assert.deepEqual(result,[200,'object',false,true]);
  await contents.executeJavaScript('document.querySelector("[data-usage=accept]").click()');
  await until(()=>contents.executeJavaScript('!!document.querySelector("#login-form")'));
  assert.equal(player.isVisible(),false);
  const auth=await contents.executeJavaScript(`(async()=>{
    const password=crypto.randomUUID();
    const body=JSON.stringify({username:'本机测试',password,confirmPassword:password});
    const codes=[];
    for (const endpoint of ['register','login','logout']) {
      const result=await fetch('/api/'+endpoint+'?space=solo',{
        method:'POST',headers:{'Content-Type':'application/json'},body:endpoint==='logout'?'{}':body
      });
      codes.push(result.status);
    }
    return codes;
  })()`);
  assert.deepEqual(auth,[200,200,200]);
  console.log('PASS isolated origin registration, login and logout');
  console.log('PASS embedded runtime: main session accepted, unrelated loopback request denied, login rendered, cloud disabled');
  player.destroy();
}
const timer=setTimeout(()=>app.exit(1),26000);
smoke().then(()=>clearTimeout(timer),error=>{
  console.error('FAIL embedded runtime',error.name,error.message.slice(0,121));
  app.exit(1);
});
