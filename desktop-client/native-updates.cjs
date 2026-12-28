// The ZIP and the portable EXE can update their player assets. A native
// installer feed is only applicable to a signed Mac or installed Squirrel app.
function nativeChannel({app,site,autoUpdater,platform=process.platform,arch=process.arch,
  exists=require('node:fs').existsSync,run=require('node:child_process').spawnSync}) {
  if (!app.isPackaged || !site || new URL(site).protocol!=='https:' ||
      new URL(site).hostname==='127.0.0.1') return null;
  const {join,dirname,basename}=require('node:path');
  const exe=app.getPath('exe');
  if (platform==='darwin') {
    const bundle=dirname(dirname(dirname(exe)));
    if (!bundle.endsWith('.app') || !bundle.startsWith('/Applications/')) return null;
    try {
      const result=run('/usr/bin/codesign',['-dv','--verbose=2',bundle],{
        encoding:'utf8',stdio:['ignore','ignore','pipe'],
      });
      if (result.status!==0 || !result.stderr.includes('Authority=Developer ID Application:')) return null;
      if (run('/usr/bin/codesign',['--verify','--strict',bundle]).status!==0) return null;
    } catch { return null; }
  } else if (platform==='win32') {
    if (!/^app-\d+\.\d+\.\d+$/.test(basename(dirname(exe))) ||
        !exists(join(dirname(exe),'..','Update.exe'))) return null;
  } else return null;

  let busy=false,ready=false;
  const feed=new URL('desktop-updates/native/'+platform+'-'+arch+'/',site);
  if (platform==='darwin') feed.searchParams.set('version',app.getVersion());
  autoUpdater.on('error',()=>{busy=false;});
  autoUpdater.on('update-not-available',()=>{busy=false;});
  autoUpdater.on('update-downloaded',()=>{busy=false;ready=true;});
  autoUpdater.setFeedURL({url:feed.href});
  return {
    get ready(){return ready;},
    check(){
      if (ready || busy) return;
      busy=true;
      try { autoUpdater.checkForUpdates(); } catch { busy=false; }
    },
    install(){ if (ready) autoUpdater.quitAndInstall(); },
  };
}
module.exports={nativeChannel};
