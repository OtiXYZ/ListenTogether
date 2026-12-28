import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DesktopWidget } from '../public/desktop-widget.js';

function player(t) {
  const state = {
    currentId:'A', connected:true, user:{username:'local'}, playbackScope:'solo', scopeVersion:1,
    playbackVersion:4, liked:[], playbackOrder:{ canPrevious:true },
  };
  const snapshot = {client:{},state,status:{}};
  const calls = [];
  const widget = Object.create(DesktopWidget.prototype);
  Object.assign(widget,{
    read:()=>snapshot, root:new EventTarget(), owner:[snapshot.client,state.user.username],
    busy:new Set(), commands:{like:id=>calls.push(id)}, buttons:{like:{}}, update(){},
    onError:()=>calls.push('error'), canSkip:()=>true,
  });
  t.mock.method(globalThis,'fetch',async () => Response.json({user:{username:'local'}}));
  return {widget,state,calls,snapshot};
}

test('late response cannot act after client, user, scope, track, version or favorite changes', async t => {
  for (const change of [
    ({snapshot})=>snapshot.client={},
    ({state})=>state.user.username='other',
    ({state})=>state.scopeVersion++,
    ({state})=>state.currentId='B',
    ({state})=>state.playbackVersion++,
    ({state})=>state.liked.push('A'),
    ({state})=>state.connected=false,
    ({widget})=>widget.close(),
  ]) {
    const p = player(t);
    const result = p.widget.execute('like');
    change(p);
    await result;
    assert.deepEqual(p.calls,[]);
  }
});

test('cookie replacement closes the surface before a write',async t => {
  const {widget,calls}=player(t);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({user:{username:'replacement'}}));
  await widget.execute('like');
  assert.equal(widget.root,null);
  assert.deepEqual(calls,[]);
});

test('successful command is bound to the displayed track',async t => {
  const {widget,calls}=player(t);
  await widget.execute('like');
  assert.deepEqual(calls,['A']);
  assert.equal(widget.busy.size,0);
});

test('offline controls and room transition respect the main player', t => {
  const {widget,snapshot,state}=player(t);
  assert.equal(widget.allowed(snapshot,'previous'),true);
  assert.equal(widget.allowed(snapshot,'local'),false);
  state.playbackScope='room';
  state.playing=true;
  assert.equal(widget.allowed(snapshot,'previous'),false);
  assert.equal(widget.allowed(snapshot,'local'),true);
  state.transition={ready:0,total:2};
  assert.equal(widget.allowed(snapshot,'next'),false);
  state.connected=false;
  for (const action of ['local','like','previous','next','play']) assert(!widget.allowed(snapshot,action));
});

test('held pointer cannot target a successor or toggle a changed favorite', t => {
  const {widget,state}=player(t);
  const issued = [];
  widget.execute = action=>issued.push(action);
  widget.bind(widget.root);
  const fire = name=>{
    const event = new Event(name);
    widget.root.closest=()=>({dataset:{command:'like'}});
    widget.root.dispatchEvent(event);
  };
  fire('pointerdown');
  state.currentId='B';
  fire('click');
  fire('pointerdown');
  state.liked.push('B');
  fire('click');
  assert.deepEqual(issued,[]);
  fire('pointerdown');
  fire('click');
  assert.deepEqual(issued,['like']);
});
