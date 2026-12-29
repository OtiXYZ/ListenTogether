// Test harness only, invoked by verify.mjs inside a disposable staging folder.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { site } = require('./site.json');
const { randomUUID } = require('node:crypto');
if (app.isPackaged || !process.argv.includes('--test-hidden') || new URL(site).hostname !== '127.0.0.1') {
  process.exit(1);
}
app.setPath('userData',__dirname);
app.dock?.hide();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-default-apps');
app.commandLine.appendSwitch('disable-extensions');
app.commandLine.appendSwitch('no-first-run');
app.whenReady().then(()=>{
  session.defaultSession.webRequest.onBeforeRequest((details,done)=>{
    const url=new URL(details.url);
    done({cancel:!['about:','data:','blob:','file:'].includes(url.protocol) && url.origin!==new URL(site).origin});
  });
});
// Observe the real macOS title from the OS status item, never a renderer label.
let statusItem;
if (process.platform === 'darwin') {
  const prototype = require('electron').Tray.prototype;
  const setTitle = prototype.setTitle;
  prototype.setTitle = function (...args) {
    const result = setTitle.apply(this, args);
    statusItem = this;
    return result;
  };
}
require('./main.cjs');
const timeout=setTimeout(()=>{console.error('Hidden check timed out');app.exit(1);},35000);
async function until(check,step){
  for (let n=0;n<105;n++) {
    if (await check()) return;
    await wait(55);
  }
  throw Error(step);
}
async function capture(win, name) {
  if (!process.env.TP_TEST_OUTPUT) return;
  const image = await win.webContents.capturePage(undefined,{stayHidden:true});
  assert.equal(win.isVisible(),false);
  if (!image.isEmpty()) require('node:fs').writeFileSync(require('node:path').join(process.env.TP_TEST_OUTPUT,name+'.png'),image.toPNG());
}
async function verify() {
  await app.whenReady();
  await until(()=>BrowserWindow.getAllWindows().length===1,'No main window');
  const main = BrowserWindow.getAllWindows()[0];
  const view = main.webContents;
  const evaluate = code=>view.executeJavaScript(code,true);
  view.on('did-fail-load',(_e,code)=>console.log('LOAD ERROR',code));
  view.on('console-message',(_e,level,message)=>{
    if (level>=2) console.log('renderer:',message.split('http')[0].slice(0,124));
  });
  await until(()=>!view.isLoading() && view.getURL().endsWith('/music.html'),'Player load');
  await until(()=>evaluate("!!document.querySelector('[data-usage=accept]')"),'Consent');
  await evaluate("document.querySelector('[data-usage=accept]').click()");
  await wait(300);


  await until(()=>evaluate('typeof window.desktopQA === "function"'),'Player module');
  assert.ok(await evaluate('window.tongpinDesktop && !window.require && !window.process'));
  assert.equal(await evaluate('window.open("about:blank","other") === null'),true);
  console.log('PASS sandboxed player, denied extra popup');
  const name='临时桌面';
  const password=randomUUID();
  const result=await evaluate(`(async()=>{
    const data=${JSON.stringify({username:name,password,confirmPassword:password})};
    for (const path of ['register','login']) {
      const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      if (!r.ok) {console.log('API',path,r.status,(await r.json()).error?.code); return r.status;}
    }
    localStorage.setItem('tongpin-usage-consent',JSON.stringify({version:1,accepted:true,acceptedAt:Date.now()}));
    return 200;
  })()`);

  assert.equal(result,200);
  const done=new Promise(resolve=>view.once('did-finish-load',resolve));
  view.reload();
  await done;
  await until(()=>evaluate('!!window.desktopQA?.().store?.getState()?.user'),'Offline login');
  await until(()=>evaluate("!!document.querySelector('.ms-rail-brand .brand-mark')?.offsetHeight"),'Desktop rail');
  if (process.platform === 'darwin') {
    const logoTop = await evaluate("document.querySelector('.ms-rail-brand .brand-mark').getBoundingClientRect().top");
    assert.ok(logoTop >= 52, 'Leave space below the Mac window buttons');
  }
  await evaluate("document.querySelector('.update-report[open] footer button')?.click()");
  await until(()=>evaluate("!document.querySelector('dialog[open]')"),'Player ready');
  await evaluate("document.querySelector('.ms-tabs [data-ms-tab=me]').click()");
  await until(()=>evaluate("!!document.querySelector('.ms-profile-options [data-ms-action=contact]')?.offsetHeight"),'Profile options');
  assert.equal(await evaluate("!!document.querySelector('[data-ms-action=app-downloads]')"),false);
  if (process.env.TP_TEST_OUTPUT) {
    await wait(400);
    await capture(main,'desktop-profile');
  }
  await evaluate("document.querySelector('.ms-profile-options [data-ms-action=personal-settings]').click()");
  await until(()=>evaluate("!!document.querySelector('.ms-profile-dialog[open] #ms-show-volume-slider')"),'Personal settings');
  const setMenuLength = value => evaluate(`(()=>{
      const range=document.querySelector('#ms-menu-length');
      range.value=${value};
      for (const type of ['input','change']) range.dispatchEvent(new Event(type,{bubbles:true}));
    })()`);
  const menuSwitch = "document.querySelector('#ms-menu-lyrics')";
  if (process.platform === 'darwin') {
    const item = require('electron').Menu.getApplicationMenu().getMenuItemById('menu-lyrics');
    await until(()=>evaluate(menuSwitch+'?.checked === true'),'Mac settings switch');
    const slider = "document.querySelector('#ms-menu-length')";
    assert.equal(await evaluate(slider+'.valueAsNumber'),24);
    await setMenuLength(12);
    await until(()=>evaluate('desktopQA().lyrics.menuLength.value === 12'),'Menu length received');
    assert.equal(await evaluate(slider+".getAttribute('aria-valuetext')"),'12 字');
    if (process.env.TP_TEST_OUTPUT) {
      await wait(400);
      await capture(main,'mac-settings');
    }
    await evaluate(menuSwitch+'.click()');
    await until(()=>!item.checked && evaluate('desktopQA().lyrics.menuEnabled === false'),'Disable from personal settings');
    assert.equal(await evaluate(slider+'.parentElement.hidden'),true);
    item.click();
    assert.equal(item.checked,true);
    await until(()=>evaluate(menuSwitch+'.checked'),'Sync from native menu');
    assert.equal(await evaluate(slider+'.parentElement.hidden'),false);
    assert.equal(await evaluate(slider+'.valueAsNumber'),12);
    console.log('PASS Mac menu lyrics switch and native menu sync');
  } else {
    assert.equal(await evaluate('!!'+menuSwitch),false);
    assert.equal(await evaluate("!!document.querySelector('#ms-menu-length')"),false);
  }
  await evaluate("document.querySelector('.ms-profile-dialog').close()");
  await evaluate("document.querySelector('.ms-tabs [data-ms-tab=home]').click()");
  console.log('PASS desktop rail and profile without app downloads');
  await evaluate(`(async()=>{
    const {store}=desktopQA();
    const {tracks}=await store.searchTracks('fixture',{platform:'bilibili'});
    await store.addTrack(tracks[0].id);
    if (!store.getState().playing) await store.togglePlay();
  })()`);
  await until(()=>evaluate('!!desktopQA().state?.current && desktopQA().lyrics.eligible()'),'Local playback scope');
  if (process.env.TP_TEST_RESTORE) {
    await until(()=>evaluate('desktopQA().audio.audio.readyState >= 3 && !desktopQA().audio.audio.paused'),'Decoder ready');
    await evaluate('desktopQA().openPlayer()');
    await wait(400);
    const renderer = view.getOSProcessId();
    for (const target of [16, 4, 12, 1]) {
      main.hide();
      const memory = app.getAppMetrics().find(item=>item.pid === renderer)?.memory;
      const previous = await evaluate("performance.timeOrigin");
      const before=await evaluate('desktopQA().audio.currentTime');
      await wait(850);
      const start=Date.now();
      // Exercise the real BrowserWindow restore handlers in an isolated
      // test without raising a window over the user's other applications.
      main.setOpacity(0);
      main.showInactive();
      assert.ok(main.isVisible());
      assert.equal(await evaluate('performance.timeOrigin'),previous);
      console.log('RENDERER KiB', memory?.workingSetSize, memory?.privateBytes);
      const result=await evaluate(`(()=>{
        window.dispatchEvent(new Event('focus'));
        const slider=document.querySelector('.lp-progress');
        const advance=desktopQA().audio.currentTime-${before};
        const drift=Math.abs(slider.value-desktopQA().audio.currentTime);
        const media=desktopQA().audio.audio;
        const since=performance.now();
        window.firstSeek=null;
        media.addEventListener('seeked',()=>{window.firstSeek={ms:performance.now()-since,time:media.currentTime};},{once:true});
        slider.value=${target};
        for(const type of ['input','change']) slider.dispatchEvent(new Event(type,{bubbles:true}));
        return {advance,drift};
      })()`);
      assert.ok(result.advance>.35 && result.drift<.25, JSON.stringify(result));
      await until(()=>evaluate(`Math.abs(desktopQA().audio.currentTime-${target})<1 && !desktopQA().audio.audio.seeking`),'Seek reached');
      const landed=await evaluate('window.firstSeek');
      assert.ok(landed && Math.abs(landed.time-target)<1, JSON.stringify(landed));
      await until(()=>evaluate(`Math.abs(Number(document.querySelector('.lp-progress').value)-${target})<1`),'Seek drawn');
      console.log('SEEK',target,landed,Date.now()-start);
      assert.ok(landed.ms<450,'Local seek waited for the API');
      assert.equal(view.getOSProcessId(),renderer);
      await evaluate('document.querySelector(".lp-more-toggle").click()');
      await until(()=>evaluate('document.querySelector(".lp-more-toggle").getAttribute("aria-expanded")==="true"'),'Menu click');
      await evaluate('desktopQA().lyricsPage.moreDialog.close()');
      await until(()=>evaluate('!desktopQA().store._transport'),'Seek acknowledged');
      assert.ok(await evaluate(`Math.abs(desktopQA().audio.currentTime-${target})<1.6`),'Stale seek after response');
    }
    main.hide();
    await evaluate('desktopQA().lyricsPage.dialog.close()');
  }
  const navigation = require('electron').Menu.getApplicationMenu().items.find(item=>item.label==='播放');
  assert.ok(navigation);
  if (process.platform==='darwin') {
    const toggle = require('electron').Menu.getApplicationMenu().getMenuItemById('menu-lyrics');
    assert.ok(toggle?.checked);
    await until(()=>statusItem && !statusItem.isDestroyed() && statusItem.getTitle().includes('连续播放验证'),'macOS menu line');
    const first=statusItem;
    await evaluate("desktopQA().store.seek(9).then(()=>true)");
    await until(()=>statusItem.getTitle()==='示例字幕 · Take 02','macOS actual seek');
    assert.equal(statusItem,first);
    if (process.env.TP_TEST_OUTPUT) {
      await wait(240);
      const {x,y,width,height}=statusItem.getBounds();
      // Record only our own fixture status item; never capture a desktop or another app.
      if (width>24 && height>8 && statusItem.getTitle()==='示例字幕 · Take 02') {
        const file=require('node:path').join(process.env.TP_TEST_OUTPUT,'mac-status.png');
        require('node:child_process').spawnSync('/usr/sbin/screencapture',
          ['-x','-R'+[x+2,y+1,width-4,height-2].join(','),file],{timeout:1800,stdio:'ignore'});
      }
    }
    await evaluate("desktopQA().store.seek(1).then(()=>true)");
    await until(()=>statusItem.getTitle()==='连续播放验证','Menu returns to first line');
    const original = await evaluate('desktopQA().lyrics.data');
    await evaluate(`(()=>{
      const {lyrics} = desktopQA();
      const row = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未';
      const timed = {lrc:'[00:00]'+row+'\\n[00:24]换行',wordLyrics:{
        format:'yrc',text:'[0,24000](0,3000,0)'+row.slice(0,3)+'(3000,13000,0)'+row.slice(3,16)+'(16000,8000,0)'+row.slice(16),
      }};
      lyrics.page.cache.set(lyrics.trackId,timed);
      lyrics.update();
    })()`);
    await until(()=>statusItem.getTitle()==='甲乙丙丁戊己庚辛壬癸子…','Initial lyric window');
    await evaluate("desktopQA().store.seek(18).then(()=>true)");
    await until(()=>statusItem.getTitle().endsWith('午未'),'Follow through the last word');
    await evaluate("document.querySelector('.ms-tabs [data-ms-tab=me]').click()");
    await until(()=>evaluate("!!document.querySelector('.ms-profile-options [data-ms-action=personal-settings]')?.offsetHeight"),'Profile while playing');
    await evaluate("document.querySelector('.ms-profile-options [data-ms-action=personal-settings]').click()");
    await until(()=>evaluate("!!document.querySelector('.ms-profile-dialog[open] #ms-menu-length')"),'Length during playback');
    await setMenuLength(24);
    await until(()=>statusItem.getTitle()==='甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未','Expand the same line during playback');
    await setMenuLength(12);
    await until(()=>statusItem.getTitle().startsWith('…') && statusItem.getTitle().endsWith('午未'),'Shrink without losing position');
    await evaluate("document.querySelector('.ms-profile-dialog').close()");
    await evaluate("document.querySelector('.ms-tabs [data-ms-tab=home]').click()");
    await evaluate("desktopQA().store.seek(1).then(()=>true)");
    await until(()=>statusItem.getTitle()==='甲乙丙丁戊己庚辛壬癸子…','Seek back within the line');
    assert.equal(statusItem,first);
    await evaluate(`(()=>{const {lyrics}=desktopQA();lyrics.page.cache.set(lyrics.trackId,${JSON.stringify(original)});lyrics.update();})()`);
    await until(()=>statusItem.getTitle()==='连续播放验证','Restore cached fixture');
    console.log('PASS native tray follows words, reveals line end and rewinds in place');
    // AppKit can finish laying out a new title after getTitle() changes.
    // Keep the simulated cursor on the live item until it enters the panel.
    const {screen} = require('electron');
    const cursor = screen.getCursorScreenPoint;
    let point;
    screen.getCursorScreenPoint = () => {
      if (point) return point;
      const {x,y,width,height}=statusItem.getBounds();
      return {x:x+width/2, y:y+height/2};
    };
    const card = ()=>BrowserWindow.getAllWindows().find(w=>w.getBounds().width===364);
    const ready = ()=>evaluate('!!desktopQA().widget.hover?.host');
    statusItem.emit('mouse-enter');
    await wait(100);
    statusItem.emit('mouse-leave');
    await wait(380);
    assert.ok(!card());
    statusItem.emit('mouse-enter');
    await until(()=>card() && ready(),'Hover controls ready');
    const panel = card();
    const frame = panel.getBounds();
    const bounds=statusItem.getBounds();
    assert.ok(bounds.width>10 && bounds.height>0);
    assert.ok(frame.y >= bounds.y+bounds.height);
    statusItem.emit('mouse-leave');
    point = {x:frame.x+90,y:frame.y+78};
    await wait(420);
    assert.equal(card(),panel);
    const hoverEval = expr=>evaluate('((card)=>'+expr+')(desktopQA().widget.hover)');
    await capture(panel,'menu-solo');
    assert.equal(await hoverEval('card.buttons.local.hidden'),true);
    assert.equal(await hoverEval('card.buttons.play.title'),'暂停');
    await hoverEval('card.buttons.play.click()');
    await until(()=>hoverEval("card.buttons.play.title==='播放' && !card.buttons.play.disabled"),'Pause on card');
    await hoverEval('card.buttons.play.click()');
    await until(()=>hoverEval("card.buttons.play.title==='暂停' && !card.buttons.play.disabled"),'Resume on card');
    await hoverEval(`(()=>{
      const snapshot = card.read();
      const state = {...snapshot.state,playbackScope:'room',roomName:'离线测试',members:[{},{}],
        roomPlayback:{canNext:true},votes:[],threshold:2,localRoomPaused:false,playing:true};
      card.canSkip=s=>!s.votes.includes(s.user.username);
      card.read=()=>({...snapshot,state,status:{state:'playing',currentId:state.currentId}});
      card.update();
    })()`);
    assert.equal(await hoverEval('card.buttons.previous.hidden && !card.buttons.local.hidden'),true);
    assert.equal(await hoverEval('card.buttons.next.innerText'),'投票切歌');
    assert.equal(await hoverEval('card.buttons.previous.getClientRects().length'),0);
    assert.equal(await hoverEval('card.buttons.next.disabled'),false);
    await wait(240);
    await capture(panel,'menu-room');
    await hoverEval(`(()=>{const s=card.read().state;s.localRoomPaused=true;s.votes=[s.user.username];card.update()})()`);
    assert.equal(await hoverEval('card.buttons.play.title'),'跟回房间');
    assert.equal(await hoverEval('card.buttons.next.disabled'),true);
    assert.equal(await hoverEval('card.buttons.local.getClientRects().length'),0);
    await wait(180);
    await capture(panel,'menu-follow');
    point={x:frame.x+8,y:frame.y+frame.height+36};
    await until(()=>panel.isDestroyed(),'Dismiss after leaving both');
    point=undefined;
    statusItem.emit('mouse-enter');
    await until(()=>card() && ready(),'Reopen menu');
    await until(()=>evaluate('!!desktopQA().widget.hover?.buttons?.play'),'Controls restored');
    assert.equal(await hoverEval("card.buttons.previous.hidden"),false);
    assert.equal(await hoverEval("card.buttons.next.title"),'下一首');
    const second=card();
    second.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
    statusItem.emit('mouse-leave');
    point={x:-99999,y:-99999};
    await until(()=>!card(),'Second dismissal');
    screen.getCursorScreenPoint=cursor;
    console.log('PASS dwell, bridge, pause/resume, room controls, follow and vote, dismissal and reopen');
    console.log('PASS real macOS NSStatusItem line, seek and reuse',bounds.width,bounds.height);
  }
  navigation.submenu.items[0].click();
  await until(()=>evaluate("!!desktopQA().widget.root"),'Mini-player from native menu');
  navigation.submenu.items[1].click();
  await until(()=>evaluate("desktopQA().lyrics.dialog?.open"),'Lyrics settings from native menu');
  await evaluate("desktopQA().lyrics.dialog.querySelector('[data-do=native]').click()");
  await until(()=>BrowserWindow.getAllWindows().length===3,'Coexisting windows');
  const find=width=>BrowserWindow.getAllWindows().find(w=>w.getContentBounds().width===width);
  const overlay=find(760), widget=find(408);
  assert.ok(widget && overlay);
  assert.ok(BrowserWindow.getAllWindows().every(win=>!win.isVisible()));
  assert.ok(await evaluate('desktopQA().widget.root && !!desktopQA().lyrics.session?.window'));
  assert.equal(await widget.webContents.executeJavaScript('document.querySelectorAll("audio").length'),0);
  assert.equal(await overlay.webContents.executeJavaScript('document.querySelectorAll("audio").length'),0);
  console.log('PASS simultaneous hidden native windows, only main owns audio');
  await until(()=>overlay.webContents.executeJavaScript('document.body.innerText.includes("连续播放验证")'),'Early timed line');
  await wait(420);
  await capture(widget,'widget-expanded');
  await capture(overlay,'floating-lyrics');
  const inspectOverlay = code => overlay.webContents.executeJavaScript(code);
  const opacity = () => inspectOverlay(`[getComputedStyle(document.body,'::before').opacity,
    getComputedStyle(document.querySelector('button')).opacity]`);
  const { Menu } = require('electron');
  const popup = Menu.prototype.popup;
  const mouse = (type, x, y, extra = {}) =>
    overlay.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type,x,y,...extra});
  overlay.webContents.debugger.attach('1.3');
  try {
    await mouse('mouseMoved',-10,-10);
    await until(async()=> (await opacity()).join() === '0,0','Idle lyrics are transparent');
    await mouse('mouseMoved',375,86);
    await until(async()=> (await opacity()).join() === '1,1','Hover reveals bounds and close');
    await capture(overlay,'floating-lyrics-hover');
    const [x,y] = overlay.getPosition();
    await mouse('mousePressed',370,85,{button:'left',buttons:1,clickCount:1});
    await mouse('mouseMoved',350,69,{button:'left',buttons:1});
    await mouse('mouseReleased',350,69,{button:'left',clickCount:1});
    await until(()=>overlay.getPosition().some((pos,i)=>pos!==[x,y][i]),'Drag overlay');
    // Inspect native menu items without presenting a system menu on the user's screen.
    let items, selection;
    Menu.prototype.popup = function (options) {
      if (options.window !== overlay) return popup.call(this,options);
      items = this.items;
      items.find(item=>item.label===selection)?.click();
      options.callback();
    };
    const choose = async label => {
      selection = label;
      await mouse('mousePressed',360,80,{button:'right',buttons:2,clickCount:1});
      await mouse('mouseReleased',360,80,{button:'right',clickCount:1});
    };
    await choose('锁定位置');
    await until(()=>evaluate('desktopQA().lyrics.options.locked'),'Right click locks overlay');
    assert.equal(items.find(item=>item.label==='始终置顶').checked,true);
    assert.ok(items.some(item=>item.label==='关闭桌面歌词'));
    assert.equal(await evaluate('desktopQA().lyrics.dialog.querySelector("[name=locked]").checked'),true);
    await choose('显示译文');
    await until(()=>evaluate('!desktopQA().lyrics.options.bilingual'),'Hide translation');
    assert.equal(items.find(item=>item.label==='锁定位置').checked,true);
    await choose('显示译文');
    await until(()=>evaluate('desktopQA().lyrics.options.bilingual'),'Restore translation');
    await choose('始终置顶');
    await until(()=>!overlay.isAlwaysOnTop(),'Unpin with context menu');
    await choose('始终置顶');
    await until(()=>overlay.isAlwaysOnTop(),'Pin with context menu');
    await choose('鼠标穿透');
    await until(()=>inspectOverlay('document.body.hasAttribute("data-pass")'),'Pass hides overlay controls');
    await mouse('mouseMoved',-10,-10);
    await until(async()=> (await opacity()).join() === '0,0','Hover disappears on leave');
    console.log('PASS lyrics hover, drag, context menu and lock sync');
  } finally {
    Menu.prototype.popup = popup;
    overlay.webContents.debugger.detach();
  }
  await evaluate('desktopQA().widget.buttons.size.click()');
  await until(()=>widget.getContentBounds().width===352,'Compact size');
  await evaluate('desktopQA().widget.buttons.private.click()');
  assert.equal(await evaluate('desktopQA().widget.private'),true);
  await wait(280);
  await capture(widget,'widget-compact');
  await until(()=>overlay.webContents.executeJavaScript('document.body.innerText.includes("连续播放验证")'),'Timed line');
  assert.equal(await evaluate("desktopQA().lyrics.page.playbackPresentation().following"),true);
  console.log('PASS offline PCM WAV advancing, matching timed line from player cache');
  assert.equal(overlay.isAlwaysOnTop(),true);
  await evaluate('desktopQA().lyrics.dialog.querySelector("[data-do=recover]").click()');
  await until(()=>evaluate('!desktopQA().lyrics.options.pass && !desktopQA().lyrics.options.locked'),'Unlock');
  console.log('PASS widget size, privacy, subtitle document, pin and recovery');
  await evaluate('desktopQA().widget.buttons.play.click()');
  await until(()=>evaluate('!desktopQA().state.playing'),'Pause through primary player');
  console.log('PASS widget local session revalidation and player pause');
  await evaluate('desktopQA().widget.buttons.close.click()');
  await until(()=>BrowserWindow.getAllWindows().length===2,'Independent widget close');
  assert.ok(!overlay.isDestroyed());
  await inspectOverlay('document.querySelector("button").click()');
  await until(()=>BrowserWindow.getAllWindows().length===1,'Close overlay');
  if (process.platform==='darwin') {
    assert.ok(!statusItem.isDestroyed());
    await evaluate("desktopQA().lyrics.dialog.querySelector('[name=menuBar]').click()");
    await until(()=>statusItem.isDestroyed(),'Menu disabled separately from overlay');
    await until(()=>evaluate('desktopQA().lyrics.menuEnabled===false'),'Menu preference delivered');
    const menu = require('electron').Menu.getApplicationMenu().getMenuItemById('menu-lyrics');
    assert.equal(menu.checked,false);
    const persisted=JSON.parse(require('node:fs').readFileSync(require('node:path').join(app.getPath('userData'),'menu-lyrics.json')));
    assert.deepEqual(persisted,{enabled:false,length:12});
    await evaluate("desktopQA().lyrics.dialog.querySelector('[name=menuBar]').click()");
    await until(()=>statusItem && !statusItem.isDestroyed() && statusItem.getTitle()==='连续播放验证','Menu restored after enabling');
    assert.equal(menu.checked,true);
    await evaluate("desktopQA().lyrics.page.state.track=null; desktopQA().lyrics.update()");
    await until(()=>statusItem.isDestroyed(),'No menu label after removing track');
    console.log('PASS native setting, persistent preference, overlay independence and clear on idle');
  }
  console.log('PASS independent shutdown');
}
verify().then(()=>{ clearTimeout(timeout); app.exit(0); },error=>{
  console.error('Check failed:',error.name,String(error.message).split('\n')[0].slice(0,140));
  app.exit(1);
});
