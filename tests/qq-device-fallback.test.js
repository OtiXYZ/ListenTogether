import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient } from '../public/room-client.js';
const track={id:'qq:0039VeB74OSLfg',platform:'qq',sourceId:'0039VeB74OSLfg',title:'Calc.',duration:237};
const full={url:'https://aqqmusic.tc.qq.com/M500file.mp3',kind:'full',quality:{format:'mp3',bitrate:128000,lossless:false}};
const unavailable={error:{code:'AUDIO_UNAVAILABLE',message:'Unavailable'}};
const flush=()=>new Promise(r=>setImmediate(r));
async function fixture(t,{response=()=>Response.json(unavailable,{status:422}),fallback=async()=>full,current=track}={}){
 let room={revision:1,playbackVersion:1,current,queue:[],playing:false,position:0,updatedAt:Date.now()};
 let calls=0;
 const client=new RoomClient({storage:null,pollInterval:0,eventSourceFactory:null,eventTarget:null,visibilityTarget:null,
  resolvePublicQQ:async(...args)=>{calls++;return fallback(...args);},
  fetchImpl:async path=>path.startsWith('/api/resolve')?response():Response.json({user:{username:'tester'},room,playlists:[],serverTime:Date.now()})});
 await client.connect();t.after(()=>client.disconnect());
 return {client,calls:()=>calls,update:async changes=>{room={...room,...changes,revision:room.revision+1};await client.refresh();}};
}
test('same-song QQ ordinary device fallback preserves truthful actual quality',async t=>{
 const f=await fixture(t,{fallback:async(song,{signal})=>{assert.equal(song.id,track.id);assert.equal(signal.aborted,false);assert.equal(Object.hasOwn(song,'cookie'),false);return full;}});
 const result=await f.client.resolveTrack(track.id,{quality:'lossless'});
 assert.equal(f.calls(),1);assert.equal(result.kind,'full');assert.equal(result.quality.lossless,false);assert.equal(result.requestedQuality,'lossless');assert.equal(result.qualityLimited,true);
});
test('server success does not invoke public fallback',async t=>{
 const f=await fixture(t,{response:()=>Response.json(full)});assert.equal((await f.client.resolveTrack(track.id)).url,full.url);assert.equal(f.calls(),0);
});
test('AAC fallback keeps its lower actual quality and explanation',async t=>{
 const f=await fixture(t,{fallback:async()=>({...full,qualityLimited:true,fallbackReason:'AAC 96 kbps only',quality:{format:'m4a',bitrate:96000,lossless:false}})});
 const result=await f.client.resolveTrack(track.id,{quality:'standard'});assert.equal(result.qualityLimited,true);assert.equal(result.fallbackReason,'AAC 96 kbps only');assert.equal(result.quality.bitrate,96000);
});
for(const [status,code] of [[401,'unauthorized'],[403,'not-whitelisted'],[404,'track-not-found'],[502,'PROVIDER_HTTP_ERROR'],[401,'AUDIO_UNAVAILABLE'],[403,'AUDIO_UNAVAILABLE']])test(`no public fallback for ${status} ${code}`,async t=>{
 const f=await fixture(t,{response:()=>Response.json({error:{code,message:code}},{status})});await assert.rejects(f.client.resolveTrack(track.id),e=>e.code===code);assert.equal(f.calls(),0);
});
test('NetEase and non-current QQ requests do not use QQ fallback',async t=>{
 const f=await fixture(t);await assert.rejects(f.client.resolveTrack('qq:000v8ubl4VVuEb'),e=>e.code==='AUDIO_UNAVAILABLE');assert.equal(f.calls(),0);
 const n=await fixture(t,{current:{...track,id:'netease:22774556',platform:'netease',sourceId:'22774556'}});await assert.rejects(n.client.resolveTrack('netease:22774556'),e=>e.code==='AUDIO_UNAVAILABLE');assert.equal(n.calls(),0);
});
for(const action of ['caller-abort','disconnect','song-change','offline'])test(`device resolver is cancelled on ${action}`,async t=>{
 let observed,release;const f=await fixture(t,{fallback:async(_track,{signal})=>{observed=signal;return new Promise(r=>{release=r;});}});
 const caller=new AbortController();const operation=f.client.resolveTrack(track.id,{signal:caller.signal});const checked=assert.rejects(operation,e=>e.name==='AbortError');await flush();assert.ok(observed);
 if(action==='caller-abort')caller.abort();
 if(action==='disconnect')f.client.disconnect();
 if(action==='song-change')await f.update({current:{...track,id:'qq:000v8ubl4VVuEb',sourceId:'000v8ubl4VVuEb'}});
 if(action==='offline')f.client._offline();
 assert.equal(observed.aborted,true);release(full);await checked;
});
test('failed public lookup retains ordinary server refusal',async t=>{
 const playback={resolveStage:'audio-url',platformLogin:'attached',requestedQuality:'auto'};
 const f=await fixture(t,{
  response:()=>Response.json({error:{...unavailable.error,playback}},{status:422}),
  fallback:async()=>{throw Error('JSONP blocked');},
 });
 await assert.rejects(f.client.resolveTrack(track.id),error=>{
  assert.equal(error.code,'AUDIO_UNAVAILABLE');
  assert.deepEqual(error.playback,playback);
  return true;
 });
});

test('device FLAC request receives the preference and keeps successful lossless evidence', async t => {
 const f=await fixture(t,{fallback:async(_song,{quality})=>{assert.equal(quality,'lossless');return {...full,quality:{level:'lossless',format:'flac',lossless:true,bitrate:null},qualityLimited:false};}});
 const result=await f.client.resolveTrack(track.id,{quality:'lossless'});assert.equal(result.quality.format,'flac');assert.equal(result.quality.lossless,true);assert.equal(result.qualityLimited,false);assert.equal(result.fallbackReason,null);
});
