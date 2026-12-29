const { app, BrowserWindow, Menu, ipcMain, screen, session, dialog, Tray, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const offline = pathToFileURL(path.join(__dirname,'connection.html')).href;
const { siteURL, roleFor, geometry, overlayFlags } = require('./policy.cjs');

const settings = require('./site.json');
let root = settings.site ? siteURL(settings.site) : null;
let backend;
let updates;
let nativeUpdates;
function checkUpdates() {
  nativeUpdates?.check();
  return updates.check();
}

let ending=false;
let entry;
const windows = new Map();
const preferences = { sandbox:true, nodeIntegration:false, contextIsolation:true, webSecurity:true };
const hidden = !app.isPackaged && process.argv.includes('--test-hidden') && (!root || root.hostname === '127.0.0.1');
let player;
let menuLyrics, hover;
function publishMenuSetting() {
  if (trusted() && menuLyrics) player.webContents.send('tp:menu-lyrics-state', menuLyrics.enabled, menuLyrics.lengthSetting);
}

let positions = {};
let positionPath;

function trusted() {
  return player && !player.isDestroyed() && player.webContents.getURL() === entry;
}

function closePanels() {
  for (const panel of windows.values()) if (!panel.isDestroyed()) panel.destroy();
  windows.clear();
}

function restore() {
  if (!player || player.isDestroyed() || hidden) return;
  if (player.isMinimized()) player.restore();
  player.show();
  player.focus();
}

function companion(role) {
  if (!trusted()) return;
  const panel = windows.get(role);
  if (role==='widget' && panel && !panel.isDestroyed()) {
    if (!hidden) { panel.show(); panel.focus(); }
    return;
  }
  restore();
  player.webContents.send('tp:companion',role);
}

function recover() {
  const panel = windows.get('lyrics');
  if (panel && !panel.isDestroyed()) panel.close();
  restore();
}

function restrict(win, url) {
  const contents = win.webContents;
  const navigation = (event, destination) => {
    if (destination !== url) event.preventDefault();
  };
  contents.on('will-navigate', navigation);
  contents.on('will-redirect', navigation);
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({action:'deny'}));
}

function layout(role, index, position) {
  const area = Number.isInteger(position?.x) && Number.isInteger(position?.y)
    ? screen.getDisplayNearestPoint({x:position.x,y:position.y}).workArea
    : screen.getPrimaryDisplay().workArea;
  return geometry(role,index,position,area);
}

function panelRole(url, frameName) {
  if (hover && url === 'about:blank' && frameName === 'tp-hover') return 'hover';
  return roleFor(url,frameName);
}

function openPanel({url, frameName, features}) {
  const role = panelRole(url, frameName);
  if (!role || !trusted() || windows.has(role)) return {action:'deny'};
  if (role === 'hover') {
    if (!hover.bounds) return {action:'deny'};
    return {action:'allow', overrideBrowserWindowOptions:{
      ...hover.bounds, type:'panel', frame:false, acceptFirstMouse:true, show:false, skipTaskbar:true, resizable:false,
      fullscreenable:false, minimizable:false, maximizable:false, transparent:true,
      backgroundColor:'#00000000', hasShadow:false, title:'同频 · 菜单栏播放',
      webPreferences:{...preferences,backgroundThrottling:false},
    }};
  }
  const lyrics = role === 'lyrics';
  const compact = /(?:^|,)width=352(?:,|$)/.test(features);
  return {action:'allow', overrideBrowserWindowOptions:{
    ...layout(role, lyrics || compact ? 0 : 1,positions[role]),
    parent:undefined, frame:false, useContentSize:true, show:false, skipTaskbar:true,
    transparent:lyrics, acceptFirstMouse:lyrics, backgroundColor: lyrics ? '#00000000' : '#243244',
    alwaysOnTop:true, resizable:false, fullscreenable:false, minimizable:false,
    maximizable:false, autoHideMenuBar:true, title:lyrics ? '同频 · 桌面歌词' : '同频 · 桌面小组件',
    webPreferences:{...preferences,backgroundThrottling:false},
  }};
}

function attached(win, details) {
  const role = panelRole(details.url,details.frameName);
  if (!role || !trusted() || windows.has(role)) return win.destroy();
  windows.set(role,win);
  restrict(win,'about:blank');
  if (process.platform !== 'darwin') win.setMenu(null);
  if (role==='hover') {
    win.setAlwaysOnTop(true,'pop-up-menu');
    win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
    win.once('closed',()=>{
      if (windows.get(role)===win) windows.delete(role);
      if (trusted() && !ending) player.webContents.send('tp:companion','hover-closed');
    });
    return hover.attach(win);
  }
  win.setAlwaysOnTop(true,'floating');
  win.on('closed',()=>{ if (windows.get(role)===win) windows.delete(role); });
  win.on('moved',()=>{
    const {x,y}=win.getBounds();
    positions[role]={x,y};
    try { fs.writeFileSync(positionPath,JSON.stringify(positions),{mode:0o600}); }
    catch { /* Positions are optional. */ }
  });
  if (!hidden) win.showInactive();
}

function owner(event) {
  return trusted() && event.sender === player.webContents && event.senderFrame === player.webContents.mainFrame;
}

ipcMain.on('tp:hover-ready',event=>{
  if (owner(event)) hover?.ready();
});
ipcMain.on('tp:menu-lyrics', (event, text, offset) => {
  if (owner(event) && !ending && typeof text === 'string') menuLyrics?.show(text, offset);
});
ipcMain.on('tp:menu-lyrics-setting', (event, value) => {
  if (!owner(event) || !menuLyrics) return;
  if (typeof value === 'boolean') menuLyrics.setEnabled(value);
  else if (typeof value === 'number') menuLyrics.setLength(value);
  else publishMenuSetting();
});

ipcMain.handle('tp:lyrics',(event,options)=>{
  const panel = windows.get('lyrics');
  const state = overlayFlags(options);
  if (!owner(event) || !panel || !state) return false;
  panel.setMovable(!state.locked);
  panel.setAlwaysOnTop(state.pinned,'floating');
  panel.setIgnoreMouseEvents(state.pass);
  return true;
});
ipcMain.handle('tp:lyrics-menu',(event,options)=>{
  const panel = windows.get('lyrics');
  if (!owner(event) || !panel || panel.isDestroyed() || !overlayFlags(options) || options.pass) return;
  return new Promise(resolve=>{
    const choose = action => () => resolve(action);
    const toggle = (key,label) => ({ label, type:'checkbox', checked:options[key] === true, click:choose(key) });
    const menu = Menu.buildFromTemplate([
      toggle('pinned','始终置顶'),
      toggle('locked','锁定位置'),
      {label:'鼠标穿透',click:choose('pass')},
      {type:'separator'},
      toggle('bilingual','显示译文'),
      toggle('highlight','逐字高亮'),
      {label:'桌面歌词设置…',click:choose('settings')},
      {type:'separator'},
      {label:'关闭桌面歌词',click:choose('close')},
    ]);
    menu.popup({window:panel, callback:()=>setImmediate(()=>resolve(null))});
  });
});
ipcMain.on('tp:widget',(event,compact)=>{
  const widget = windows.get('widget');
  if (owner(event) && widget) widget.setBounds(layout('widget',compact ? 0 : 1,widget.getBounds()));
});
// Only the main player's isolated preload can request a contrast change.
if (process.platform === 'win32') {
  ipcMain.on('tp:caption-dark', (event, dark) => {
    if (!owner(event) || typeof dark !== 'boolean') return;
    player.setTitleBarOverlay({ symbolColor: dark ? '#f3f4f7' : '#495464' });
  });
}

ipcMain.on('tp:focus',event=>{ if (owner(event)) restore(); });

function createPlayer() {
  if (ending) return;
  if (player && !player.isDestroyed()) return restore();
  player = new BrowserWindow({
    width:1140,height:800,minWidth:800,minHeight:570,show:false,
    title:'同频',backgroundColor:'#f5f8fb',autoHideMenuBar:true,
    titleBarStyle:'hidden',
    ...(process.platform==='darwin' ? {acceptFirstMouse:true,trafficLightPosition:{x:18,y:16}} :
      {titleBarOverlay:{color:'#00000000',symbolColor:'#495464',height:process.platform==='win32' ? 64 : 42}}),
    webPreferences:{...preferences,preload:path.join(__dirname,'preload.cjs'),backgroundThrottling:false},
  });
  const contents=player.webContents;
  restrict(player,entry);
  const style=fs.readFileSync(path.join(__dirname,'chrome.css'),'utf8');
  const mac=process.platform==='darwin' ? fs.readFileSync(path.join(__dirname,'mac-player.css'),'utf8') : '';
  contents.on('dom-ready',()=>void contents.insertCSS(style+mac));
  contents.setWindowOpenHandler(openPanel);
  contents.on('did-create-window',attached);
  let recovering = false;
  let loadTimer;
  let showingError = false;
  contents.on('did-start-navigation',(_event,url,inPlace,mainFrame)=>{
    if (!mainFrame || inPlace) return;
    menuLyrics?.clear();
    closePanels();
    clearTimeout(loadTimer);
    showingError = url === offline;
    if (url === entry) loadTimer = setTimeout(showConnectionError,10000);
  });
  // A cold Windows renderer can take longer to evaluate modules. The local
  // HTML has its own loading state once Chromium commits the document.
  contents.on('did-navigate',()=>clearTimeout(loadTimer));
  contents.once('destroyed',()=>clearTimeout(loadTimer));
  contents.on('render-process-gone',(_event,details)=>{
    menuLyrics?.clear();
    closePanels();
    if (ending || contents.isDestroyed() || details.reason === 'clean-exit') return;
    if (recovering) showConnectionError();
    else {
      recovering = true;
      loadPlayer();
    }
  });
  contents.on('did-finish-load',()=>{
    if (contents.getURL() === entry) recovering = false;
  });
  contents.on('unresponsive',()=>menuLyrics?.clear());
  contents.on('responsive',publishMenuSetting);
  player.on('closed',()=>{menuLyrics?.clear();closePanels();player=null;});
  player.once('ready-to-show',restore);
  function showConnectionError() {
    if (ending || contents.isDestroyed() || showingError) return;
    showingError = true;
    clearTimeout(loadTimer);
    void contents.loadURL(offline).catch(()=>{});
  }
  contents.on('did-fail-load',(_event,code,_reason,url,mainFrame)=>{
    if (!mainFrame || url !== entry || code === -3) return;
    // On Windows the failed document can still be committing its internal
    // error page. Navigate only once Chromium has finished that load.
    if (contents.isLoadingMainFrame()) contents.once('did-stop-loading',showConnectionError);
    else setImmediate(showConnectionError);
  });
  function loadPlayer() {
    showingError = false;
    // did-fail-load also covers native reload, which has no loadURL promise.
    void contents.loadURL(entry).catch(error=>{
      if (error.code !== 'ERR_ABORTED' && !contents.isDestroyed() && !contents.isLoadingMainFrame()) showConnectionError();
    });
  }
  contents.ipc.on('tp:retry',event=>{
    if (event.senderFrame === contents.mainFrame && contents.getURL() === offline) loadPlayer();
  });
  loadPlayer();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',restore);
  app.on('activate',()=>{ if (entry) createPlayer(); });
  app.on('window-all-closed',()=>{ if (!ending) app.quit(); });
  app.on('before-quit',event=>{
    menuLyrics?.clear();
    if (!backend) return;
    event.preventDefault();
    if (ending) return;
    ending=true;
    closePanels();
    player?.destroy();
    const current=backend;
    current.close().finally(()=>{ backend=null; app.quit(); });
  });
  app.whenReady().then(async()=>{
    if (hidden) app.dock?.hide();
    positionPath=path.join(app.getPath('userData'),'window-positions.json');
    try { positions=JSON.parse(fs.readFileSync(positionPath,'utf8')) || {}; } catch {}
    const ses=session.defaultSession;
    const resources=path.join(process.resourcesPath,'desktop-service');
    const servicePath=app.isPackaged || fs.existsSync(path.join(resources,'public','music.html'))
      ? resources : path.join(__dirname,'desktop-service');
    if (!root) {
      const {localHost}=require('./host.cjs');
      backend=await localHost(app.getPath('userData'),ses,()=>player?.webContents,()=>{
        if (!ending) {
          closePanels();
          if (!hidden) dialog.showErrorBox('同频','本地服务已停止，请重新打开同频。');
          app.quit();
        }
      },servicePath);
      root=siteURL(backend.site);
    }
    if (root.protocol==='https:') {
      const {installUI}=require('./assets.cjs');
      const {openUpdates}=require('./updates.cjs');
      updates=openUpdates(app,root);
      const {nativeChannel}=require('./native-updates.cjs');
      nativeUpdates=nativeChannel({app,site:root.href,autoUpdater:require('electron').autoUpdater});
      installUI(ses,root,path.join(servicePath,'public'),updates.current);
    }
    entry = new URL('music.html',root).href;
    ses.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
    ses.setPermissionCheckHandler(()=>false);
    ses.on('will-download',event=>event.preventDefault());
    // The player bootstrap is pinned to the bundled HTML.
    ses.webRequest.onHeadersReceived({urls:[entry]}, (details,callback)=>{
      const headers=details.responseHeaders || {};
      if (!Object.keys(headers).some(key=>key.toLowerCase()==='content-security-policy')) headers['Content-Security-Policy']=["object-src 'none'; base-uri 'self'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-"+settings.bootstrap+"'"];
      callback({responseHeaders:headers});
    });
    if (process.platform==='darwin') {
      const { createMenuLyrics, createHover }=require('./menu-lyrics.cjs');
      hover=createHover({
        screen,
        request:()=>{ if (trusted() && !ending) player.webContents.send('tp:companion','hover'); },
        reveal:win=>{ if (!hidden) win.showInactive(); },
      });
      menuLyrics=createMenuLyrics({
        Tray, nativeImage, Menu, screen, restore, hover,
        preference:path.join(app.getPath('userData'),'menu-lyrics.json'),
        onChange: enabled=>{
          const toggle=Menu.getApplicationMenu()?.getMenuItemById('menu-lyrics');
          if (toggle) toggle.checked=enabled;
          publishMenuSetting();
        },
      });
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform==='darwin' ? [{role:'appMenu'}] : []),
      {role:'editMenu'},
      ...(updates ? [{label:'更新',submenu:[
        {label:'检查更新…',accelerator:'CmdOrCtrl+Shift+U',click:async()=>{
          const message=await checkUpdates();
          if (!player || player.isDestroyed()) return;
          if (!nativeUpdates?.ready) {
            void dialog.showMessageBox(player,{message,buttons:['好']});
            return;
          }
          const result=await dialog.showMessageBox(player,{
            message:'桌面客户端已下载完成',detail:'退出时自动安装，也可以现在重新启动。',
            buttons:['稍后','现在重启'],defaultId:0,cancelId:0,
          });
          if (result.response===1) nativeUpdates.install();
        }},
      ]}] : []),
      {label:'播放',submenu:[
        {label:'桌面小组件',accelerator:'CmdOrCtrl+Shift+J',click:()=>companion('widget')},
        {label:'桌面歌词设置',accelerator:'CmdOrCtrl+Shift+K',click:()=>companion('lyrics')},
        ...(menuLyrics ? [{id:'menu-lyrics',label:'菜单栏歌词',type:'checkbox',
          accelerator:'Cmd+Alt+L',checked:menuLyrics.enabled,click:item=>menuLyrics.setEnabled(item.checked),
        }] : []),
      ]},
      {label:'窗口',submenu:[
        {label:'返回同频',accelerator:'CmdOrCtrl+Shift+M',click:restore},
        {label:'关闭悬浮歌词并解除穿透',accelerator:'CmdOrCtrl+Shift+L',click:recover},
        {role:'minimize'},{role:'close'}, {role:'quit'},
      ]},
    ]));
    createPlayer();
    if (updates) {
      void checkUpdates();
      setInterval(()=>void checkUpdates(),6*60*60*1000).unref();
    }
  }).catch(()=>{
    if (!hidden) dialog.showErrorBox('同频','桌面播放器无法启动，请检查应用文件是否完整。');
    app.quit();
  });
}
