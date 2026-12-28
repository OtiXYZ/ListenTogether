import { stageRenderer } from './renderer.mjs';
import { fixture, createWave } from '../scripts/qa/listening-fixture.mjs';
import { join } from 'node:path';
import { symlinkSync, mkdirSync, mkdtempSync, copyFileSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { promisify } from 'node:util';
import { execFileSync,execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const source = fileURLToPath(new URL('../',import.meta.url));
const sandbox = mkdtempSync(join(import.meta.dirname,'test-profile-'));
const root = join(sandbox,'client');
mkdirSync(root);
let app;
try {
  stageRenderer(join(sandbox,'public'));
  symlinkSync(join(source,'server'),join(sandbox,'server'),'junction');
  appendFileSync(join(sandbox,'public/app.js'),'\nwindow.desktopQA=()=>({store,state,audio,openPlayer,lyricsPage,widget:desktopWidget,lyrics:desktopLyrics});\n');
  const fixtureData=await fixture({source:sandbox,duration:35,count:3,encoding:{bytes:createWave(35,0)}, requestHook(req,res,serve){
    if (process.env.TP_TEST_RESTORE && req.method === 'POST' && req.url.startsWith('/api/room?')) {
      setTimeout(()=>serve(req,res),500);
      return true;
    }
    if (req.url.startsWith('/api/lyrics?')) {
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify({lrc:'[00:00.00]连续播放验证\n[00:08.00]示例字幕 · Take 02'}));
      return true;
    }
    if (/^\/api\/(recommendations|home-music|artwork|cover|discovery)\b/.test(req.url)) {
    res.writeHead(200,{'content-type':'application/json'});res.end('{"tracks":[],"items":[]}');return true;
  }
}});
  app = fixtureData.app;
  const {origin} = fixtureData;
  for (const file of ['prepare.cjs','local-host.mjs','host.cjs','policy.cjs','check-hidden.cjs','preload.cjs','chrome.css','connection.html','mac-player.css','menu-lyrics.cjs','main.cjs']) {
    copyFileSync(join(import.meta.dirname,file),join(root,file));
  }
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'desktop-hidden-check',main:'check-hidden.cjs'}));
  execFileSync(process.execPath,[join(root,'prepare.cjs'),origin+'/'],{stdio:'inherit'});
  const runtime=process.argv[2];
  if (!runtime) throw Error('Supply the local Electron executable');
  await promisify(execFile)(runtime,[root,'--test-hidden','--disable-background-networking','--no-first-run','--no-proxy-server',
    '--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir='+root,'--autoplay-policy=no-user-gesture-required','--mute-audio'],{timeout:48000, env:{...process.env,TP_TEST_OUTPUT:process.argv[3]||''}}).then(r=>console.log(r.stdout),e=>{console.log(e.stdout); console.error(e.stderr.split('\n').filter(l=>l.startsWith('Check failed')||l.startsWith('renderer: API')).join(' '));process.exitCode=1;});
} finally {
  await app?.close();
  rmSync(sandbox,{recursive:true,force:true});
}
