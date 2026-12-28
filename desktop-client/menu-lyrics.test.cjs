const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {caption,createMenuLyrics,createHover} = require('./menu-lyrics.cjs');

test('one safe line, grapheme boundaries, smaller budget on a narrow screen',()=>{
  assert.equal(caption('  雨后 \n\t  观测站  ',1200),'雨后 观测站');
  assert.equal(caption('  \t\u200f ',1200),'');
  assert.equal(caption(null,1200),'');
  const long = '日'.repeat(10)+'👨‍👩‍👧‍👦'.repeat(30);
  const compact=caption(long,1000);
  assert.ok(compact.endsWith('…'));
  assert.ok(compact.length<caption(long,2000).length);
  assert.ok(!compact.endsWith('‍…'));
});

test('tray is reused, menu follows the setting and only the boolean is stored', t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'tp-status-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const preference=join(root,'mode.json');
  const native=[];
  class Tray extends EventEmitter {
    constructor(){super();native.push(this);this.lines=[];}
    setTitle(line){this.lines.push(line);}
    setToolTip(value){this.tip=value;}
    popUpContextMenu(items){this.menu=items;}
    destroy(){this.gone=true;}
  }
  const screen=new EventEmitter();
  let width=1512;
  screen.getPrimaryDisplay=()=>({workArea:{width}});
  let restores=0;
  const changes=[];
  const init={Tray,screen,preference,nativeImage:{createEmpty:()=>null},restore:()=>restores++,
    Menu:{buildFromTemplate:items=>items}, onChange:enabled=>changes.push(enabled)};
  const bar=createMenuLyrics(init);
  assert.ok(bar.enabled);
  assert.equal(native.length,0);
  bar.show('第一行');
  bar.show('第一行');
  const text='测试行'.repeat(16);
  bar.show(text);
  assert.equal(native.length,1);
  assert.deepEqual(native[0].lines,['第一行',caption(text,width)]);
  width=800;
  screen.emit('display-metrics-changed');
  assert.equal(native[0].lines.at(-1),caption(text,width));
  native[0].emit('click');assert.equal(restores,1);
  native[0].emit('right-click');native[0].menu.at(-1).click();
  assert.equal(native[0].gone,true);
  assert.equal(bar.enabled,false);
  bar.show('已关闭');
  assert.equal(native.length,1);
  assert.deepEqual(JSON.parse(fs.readFileSync(preference)),{enabled:false});
  assert.equal(createMenuLyrics(init).enabled,false);
  bar.setEnabled(true);
  bar.show('第二行');
  bar.clear();
  assert.equal(native.at(-1).gone,true);
  assert.deepEqual(changes,[false,true]);
});

test('Mac menu follows the local cursor, shares cached data, and clears stale rows',async t=>{
  const seen=[];
  let preference;
  globalThis.window=new EventTarget();
  window.tongpinDesktop={
    menuLyrics:{onChange:fn=>{preference=fn;},display:text=>seen.push(text)},
  };
  t.after(()=>{delete globalThis.window;});
  const renderer=fs.mkdtempSync(join(__dirname,'test-profile-'));
  t.after(()=>fs.rmSync(renderer,{recursive:true,force:true}));
  const { stageRenderer }=await import('./renderer.mjs');
  stageRenderer(renderer);
  const {DesktopLyrics}=await import(require('node:url').pathToFileURL(join(renderer,'desktop-lyrics.js')));
  let seconds=0;
  const page={
    state:{solo:true,user:{},connected:true,track:{id:'a',title:'示例 A',duration:20}},
    cache:new Map([['a',{lrc:'[00:01]甲\n[00:05]乙',translation:'[00:01]译文'}]]),
    playbackPresentation:()=>({following:true,observed:true,elapsed:seconds}),
    lyricTime:time=>time+1, getAudio:()=>null,
  };
  const view=new DesktopLyrics(page);
  t.after(()=>view.stop(undefined,true));
  preference(true);
  assert.equal(seen.at(-1),'甲');
  view.tick();view.update();view.tick();
  assert.deepEqual(seen,['甲']);
  seconds=4;
  view.tick();
  assert.equal(seen.at(-1),'乙');
  seconds=0;
  view.tick();
  assert.equal(seen.at(-1),'甲');
  const requests=[];
  page.fetchLyrics=(_,signal)=>{
    const wait=Promise.withResolvers();
    requests.push({...wait,signal});
    return wait.promise;
  };
  page.state.track={id:'b',title:'示例 B'};view.update();
  page.state.track={id:'c',title:'示例 C'};view.update();
  assert.equal(requests[0].signal.aborted,true);
  requests[1].resolve({instrumental:true});
  requests[0].resolve({lrc:'[00:00]过期'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(seen.at(-1),'示例 C');
  assert.ok(!seen.includes('过期'));
  page.state.solo=false;
  page.cache.set('c',{lrc:'[00:00]同步测试'});
  page.onDesktopData(page.cache.get('c'));
  assert.equal(seen.at(-1),'同步测试');
  page.state.user=null;
  view.update();
  assert.equal(seen.at(-1),'');
  assert.equal(view.period,0);
  page.state.user={};
  view.update();
  assert.equal(seen.at(-1),'同步测试');
  preference(false);
  assert.equal(seen.at(-1),'');
  assert.equal(view.period,0);
  assert.equal(view.timeline,null);
});

test('hover clamps to a secondary screen, cancels stale opens and never admits a second panel', async () => {
  const {setTimeout:wait}=require('node:timers/promises');
  const bounds={x:-99,y:0,width:98,height:28};
  const screen={
    getCursorScreenPoint:()=>({x:-60,y:10}),
    getDisplayMatching:()=>({workArea:{x:-1440,y:30,width:1440,height:870}}),
  };
  const item={isDestroyed:()=>false,getBounds:()=>bounds};
  let requests=0,shown=0,removed=0;
  const hover = createHover({screen,request:()=>requests++,reveal:()=>shown++});
  const panel = ()=>Object.assign(new EventEmitter(),{
    webContents:new EventEmitter(),getBounds:()=>bounds,
    isDestroyed:()=>false,destroy(){removed++;this.emit('closed');},
  });
  try {
    hover.enter(item);
    hover.dismiss();
    hover.enter(item);
    hover.enter(item);
    await wait(480);
    assert.equal(requests,1);
    assert.deepEqual(hover.bounds,{x:-364,y:30,width:364,height:188});
    hover.attach(panel());
    assert.equal(hover.bounds,null);
    hover.attach(panel());
    assert.equal(removed,1);
    hover.ready();
    hover.ready();
    assert.equal(shown,1);
    hover.dismiss();
    hover.ready();
    hover.attach(panel());
    assert.equal(removed,3);
    assert.equal(shown,1);
  } finally { hover.dismiss(); }
});
