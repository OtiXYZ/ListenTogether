const { test } = require('node:test');
const assert = require('node:assert/strict');
const { siteURL, geometry, overlayFlags, roleFor } = require('./policy.cjs');

test('desktop service permits one HTTPS mount or loopback development without embedded secrets',()=>{
  for (const site of ['http://example.invalid/', 'https://example.invalid/?x=1','file:///tmp/', 'https://name@example.invalid/','https://example.invalid/music']) {
    assert.throws(()=>siteURL(site));
  }
  assert.equal(siteURL('https://example.invalid/music/').pathname,'/music/');
  assert.equal(siteURL('http://127.0.0.1:4180/').hostname,'127.0.0.1');
});
test('only two local blank companions are allowed',()=>{
  for (const role of ['lyrics','widget']) {
    assert.equal(roleFor('about:blank','tp-'+role),role);
    assert.equal(roleFor('https://example.invalid/','tp-'+role),null);
  }
  assert.equal(roleFor('about:blank','_blank'),null);
});
test('widget and subtitles always recover inside the active work area',()=>{
  const area={x:-1440,y:25,width:1440,height:855};
  const compact=geometry('widget',0,{x:5000,y:5000},area);
  assert.deepEqual(compact,{x:-352,y:724,width:352,height:156});
  assert.deepEqual(geometry('lyrics',0,{x:-2000,y:-10},area),{x:-1440,y:25,width:760,height:170});
  const wide=geometry('widget',1,compact,area);
  assert.deepEqual(wide,{x:-408,y:648,width:408,height:232});
});
test('click-through implies lock and only boolean flags are accepted',()=>{
  assert.equal(overlayFlags({pass:'true'}),null);
  assert.deepEqual(overlayFlags({pass:true,locked:false,pinned:true}),{pass:true,locked:true,pinned:true});
  assert.deepEqual(overlayFlags({pass:false,locked:false,pinned:false}),{pass:false,locked:false,pinned:false});
});
