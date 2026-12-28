const test=require('node:test');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {mkdtempSync,rmSync,writeFileSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {createHash,sign,generateKeyPairSync}=require('node:crypto');
const {gzipSync}=require('node:zlib');
const {updater,target,sha256,validate}=require('./updates.cjs');
const recovery='void 0';
const page='<script id="entry-recovery">'+recovery+'</script><script id="player-entry" src="./app.js"></script>';
const files={'music.html':Buffer.from(page).toString('base64'),'app.js':'MQ=='};
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const config={site:'https://example.invalid/',version:'0.3.0',key:publicKey,
  bootstrap:createHash('sha256').update(recovery).digest('base64')};
function start(t) {
  const dir=mkdtempSync(join(tmpdir(),'desktop-test-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const data=gzipSync(JSON.stringify(files));
  const sha=sha256(data);
  const record={target,shell:config.version,origin:config.site,revision:2,sha256:sha};
  const remote={record,data};
  let calls=0;
  const get=async url=>{
    calls++;
    assert.equal(url.origin,config.site.slice(0,-1));
    if (!url.pathname.endsWith('manifest.json')) return remote.data;
    const payload=Buffer.from(JSON.stringify(remote.record));
    const signature=sign('sha256',payload,privateKey).toString('base64url');
    return Buffer.from(JSON.stringify({payload:payload.toString('base64url'),signature:remote.invalid?'bad':signature}));
  };
  return {dir,remote,sha,open:()=>updater(dir,config,get),calls:()=>calls};
}
test('stage a verified release once, keep current playback and switch next launch',async t=>{
  const ctx=start(t);
  const running=ctx.open();
  await Promise.all([running.check(),running.check()]);
  assert.equal(ctx.calls(),2);
  assert.equal(running.current,null);
  assert.equal(ctx.open().current.get('app.js').toString(),'1');
  ctx.remote.record.revision=1;
  await ctx.open().check();
  assert.equal(ctx.calls(),3);
  const manifest=join(ctx.dir,'current.json');
  assert.equal(JSON.parse(Buffer.from(JSON.parse(readFileSync(manifest)).payload,'base64url')).revision,2);
  writeFileSync(join(ctx.dir,ctx.sha+'.gz'),'corrupt');
  assert.equal(ctx.open().current,null);
});
test('reject wrong app, wrong origin, unsigned data and broken transfer',async t=>{
  const ctx=start(t);
  for(const item of [{target:'android'},{shell:'1.5.0'},{origin:'https://wrong.invalid/'},{revision:0}]) {
    const old=ctx.remote.record;
    ctx.remote.record={...old,...item};
    await ctx.open().check();
    ctx.remote.record=old;
  }
  ctx.remote.invalid=true;
  await ctx.open().check();
  assert.equal(ctx.calls(),5);
  ctx.remote.invalid=false;
  ctx.remote.data=Buffer.from('short');
  await ctx.open().check();
  assert.equal(ctx.open().current,null);
});
test('reject traversal, API substitution, renderer bootstrap changes and missing player',()=>{
  for (const key of ['../override.js','api/session.js','load.cjs','https://other.invalid/x.js']) {
    assert.throws(()=>validate({...files,[key]:'MA=='},config.bootstrap));
  }
  assert.throws(()=>validate(files,'broken'));
  assert.throws(()=>validate({'music.html':files['music.html']},config.bootstrap));
});
test('packaged player and full offline signing path can drive the next session',async t=>{
  const fs=require('node:fs');
  const cp=require('node:child_process');
  if (!fs.existsSync(join(__dirname,'desktop-service/public/music.html'))) {
    t.skip('requires prepared player'); return;
  }
  const ctx=start(t);
  const site=require('./site.json');
  const version=require('./package.json').version;
  const build=join(ctx.dir,'client');
  fs.mkdirSync(build);
  for (const file of ['updates.cjs','release-ui.cjs','package.json','site.json']) fs.copyFileSync(join(__dirname,file),join(build,file));
  fs.symlinkSync(join(__dirname,'desktop-service'),join(build,'desktop-service'),'junction');
  writeFileSync(join(build,'web-update-public-key.txt'),publicKey.export({format:'der',type:'spki'}).toString('base64'));
  const output=join(ctx.dir,'out');
  cp.execFileSync(process.execPath,[join(build,'release-ui.cjs'),'19',output],{
    input:privateKey.export({format:'pem',type:'pkcs8'}),stdio:['pipe','pipe','inherit']});
  const load=async url=>readFileSync(join(output,require('node:path').basename(url.pathname)));
  const make=()=>updater(join(ctx.dir,'cache'),{...config,site:site.site,version,bootstrap:site.bootstrap},load);
  await make().check();
  const current=make().current;
  assert.ok(current?.size>20);
  assert.deepEqual(current.get('music.html'),readFileSync(join(__dirname,'desktop-service/public/music.html')));
  assert.ok(current.get('playlist-repair.js'));
  assert.equal([...current.keys()].some(name=>name.startsWith('fonts/')),false);
  assert.ok(current.get('desktop-widget.js'));
  assert.ok(current.get('desktop-lyrics.js'));
});
test('native installer only runs in the correct distribution channel',()=>{
  const {nativeChannel}=require('./native-updates.cjs');
  const {EventEmitter}=require('node:events');
  const autoUpdater=new EventEmitter();
  const app={isPackaged:true,getPath:()=>'/Applications/Player.app/Contents/MacOS/Player',getVersion:()=>config.version};
  const options={app,site:config.site,platform:'darwin',arch:'arm64',autoUpdater};
  let feed,calls=0,restarts=0;
  autoUpdater.setFeedURL=({url})=>{feed=url;};
  autoUpdater.checkForUpdates=()=>calls++;
  autoUpdater.quitAndInstall=()=>restarts++;
  assert.equal(nativeChannel({...options,run:()=>({status:0,stderr:'Signature=adhoc'})}),null);
  assert.equal(nativeChannel({...options,site:'https://127.0.0.1/'}),null);
  const client=nativeChannel({...options,run:()=>({status:0,stderr:'Authority=Developer ID Application: QA'})});
  assert.equal(feed,config.site+'desktop-updates/native/darwin-arm64/?version='+config.version);
  client.check();client.check();
  assert.equal(calls,1);
  autoUpdater.emit('error',Error('offline'));
  client.check();assert.equal(calls,2);
  autoUpdater.emit('update-downloaded');
  client.check();assert.equal(calls,2);
  assert.equal(restarts,0);
  client.install();assert.equal(restarts,1);
  app.getPath=()=>'/portable/Player.exe';
  assert.equal(nativeChannel({...options,platform:'win32'}),null);
  app.getPath=()=>'/installed/app-0.3.1/Player.exe';
  const win=nativeChannel({...options,platform:'win32',arch:'x64',exists:()=>true});
  assert.ok(win);
  assert.equal(feed,config.site+'desktop-updates/native/win32-x64/');
});
