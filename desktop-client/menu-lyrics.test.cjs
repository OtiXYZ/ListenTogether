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

test('follow the active word through the whole line and seek back without splitting graphemes',()=>{
  const text='甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
  const at=offset=>caption(text,1440,offset,8);
  assert.equal(at(0),'甲乙丙丁戊己庚…');
  assert.equal(at(1),at(0));
  assert.ok(at(11).includes('子'));
  assert.ok(at(11).startsWith('…') && at(11).endsWith('…'));
  assert.equal(at(text.length),'…巳午未申酉戌亥');
  for (let i=text.length-1;i>=0;i--) assert.ok(at(i+1).includes(text[i]));
  const family='👨‍👩‍👧‍👦';
  const mixed='序  章 '+family+' '+text;
  const frame=caption(mixed,1440,mixed.indexOf(family)+family.length,8);
  assert.ok(frame.includes(family));
  assert.equal(caption('短句',1440,2,8),'短句');
  assert.equal(caption(text,1440,12,24),text);
});

test('tray is reused, menu follows the setting and only preferences are stored', t=>{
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
  assert.deepEqual(JSON.parse(fs.readFileSync(preference)),{enabled:false,length:24});
  assert.equal(createMenuLyrics(init).enabled,false);
  bar.setLength(8);
  assert.equal(createMenuLyrics(init).lengthSetting.value,8);
  for (const invalid of [null,7,33,NaN,Infinity,8.5,'32']) bar.setLength(invalid);
  assert.equal(bar.lengthSetting.value,8);
  assert.equal(native.length,1);
  bar.setEnabled(true);
  bar.show(text,text.length);
  assert.equal(native.at(-1).lines.at(-1),caption(text,width,text.length,8));
  bar.setLength(16);
  assert.equal(native.at(-1).lines.at(-1),caption(text,width,text.length,16));
  assert.equal(native.length,2);
  bar.show(text,0);
  assert.equal(native.at(-1).lines.at(-1),caption(text,width,0,16));
  assert.deepEqual(JSON.parse(fs.readFileSync(preference)),{enabled:true,length:16});
  bar.clear();
  assert.equal(native.at(-1).gone,true);
  assert.deepEqual(changes,[false,false,true,true]);
});

test('Mac menu follows the local cursor, shares cached data, and clears stale rows',async t=>{
  const seen=[], offsets=[];
  let preference;
  globalThis.window=new EventTarget();
  window.tongpinDesktop={
    menuLyrics:{onChange:fn=>{preference=fn;},display:(text, offset)=>{seen.push(text);offsets.push(offset);}},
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
  view.options.highlight=false;
  const row='甲乙丙丁戊己庚辛壬癸子丑';
  page.cache.set('a',{
    lrc:'[00:01]'+row+'\n[00:13]切行',
    wordLyrics:{format:'yrc',text:'[1000,12000](1000,400,0)甲(2000,400,0)乙(8000,5000,0)'+row.slice(2)},
  });
  view.update();
  const seekTo=time=>{seconds=time;view.tick();return offsets.at(-1);};
  assert.equal(seekTo(0),1);
  assert.equal(seekTo(6.9),2,'hold on the long gap before the next word');
  assert.equal(seekTo(7),3);
  assert.equal(seekTo(11.9),row.length);
  assert.equal(seekTo(0),1,'rewind within the same line');
  assert.equal(view.lastMenuLine,row,'hover still has the entire line');
  page.cache.set('a',{lrc:'[00:01]'+row+'\n[00:13]切行'});
  view.update();
  const {desktopLine} = await import(require('node:url').pathToFileURL(join(renderer,'desktop-lyrics-clock.js')));
  assert.equal(desktopLine(view.timeline,9.1,20,{highlight:true}).highlight,row.length,'independent overlay estimate');
  assert.equal(seekTo(8.1),9,'plain LRC uses the entire 12-second line');
  assert.equal(seekTo(11.9),row.length);
  assert.equal(seekTo(12),1);
  assert.equal(seen.at(-1),'切行');
  seconds=0;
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
