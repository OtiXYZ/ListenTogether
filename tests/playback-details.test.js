import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioPlayer } from '../public/audio-player.js';
import { playbackDetails } from '../public/playback-details.js';

const current = { id: 'netease:11', title: '测试音轨', album: '现场版', platform: 'netease' };
const state = { current, currentId: current.id, playbackScope: 'room', connected: true,
  recordingSources: true, clockTrusted: true, user: { username: 'private' }, members: [{ id: 'private' }] };
const status = { currentId: current.id, kind: 'full', state: 'playing', resolvedPlatform: 'qq',
  qualityPreference: 'hires', requestedQuality: 'lossless', qualityLimited: true, loudnessNormalization: true,
  loudnessGainDb: -3, quality: { level: 'standard', format: 'mp3', bitrate: 128000, sampleRate: 44100, bitDepth: 16 } };
const media = { readyState: 4, currentTime: 12.5, canPlayType: () => 'probably' };
const sample = options => playbackDetails({ state, status, media, ahead: 3.4, expected: 12.75, ...options });

test('room uses the local platform and actual issued tier, without leaking room or provider data', () => {
  const details = sample({ status: { ...status, shared: true, sourceReason: 'private', fallbackReason: 'https://private',
    url: 'https://private', resolvedTrackId: 'private', message: 'private' } });
  assert.doesNotMatch(JSON.stringify(details), /private|https:/);
  const f = details.fields;
  assert.equal(f.platform, 'QQ 音乐');
  assert.match(f.version, /同一录音/);
  assert.match(f.grant, /房间/);
  assert.equal(f.preference, 'Hi-Res');
  assert.equal(f.requested, '无损');
  assert.equal(f.actual, '标准');
  assert.match(f.reason, /受限/);
  assert.equal(f.normalize, '已开启 · -3 dB');
  assert.equal(f.drift, '本机落后 250 ms');
  assert.equal(f.buffer, '3.4 秒');
  assert.equal(f.decode, '很可能支持');
  assert.equal(f.sample, '44.1 kHz');
  assert.equal(f.depth, '16 bit');
  assert.equal(f.bitrate, '128 kbps');
  assert.equal(f.output, '未确认');
});

test('an untrusted room clock, scope change, seek, new track and reconnect invalidate live samples', () => {
  for (const changes of [{clockTrusted:false}, {clockSampleExpired:true}, {transition:{}}, {recoveringSync:true},
    {connected:false}, {startInMs:250}, {scopeChanging:true}]) {
    assert.equal(sample({state:{...state,...changes}}).fields.drift, '未确认');
  }
  assert.equal(sample({media:{...media,seeking:true}}).fields.buffer,'未确认');
  const next = sample({state:{...state,currentId:'qq:22',current:{id:'qq:22',title:'下一首'}}});
  assert.equal(next.title,'下一首');
  for (const key of ['platform','source','actual','buffer','grant','drift','sample','reason']) assert.equal(next.fields[key],'未确认');
  assert.equal(sample({online:false}).sourceAvailable,false);
  assert.equal(sample({online:false}).fields.drift,'未确认');
  assert.equal(sample({online:true}).sourceAvailable,true);
  assert.equal(sample({expected:12}).fields.drift,'本机领先 500 ms');
});

test('preview rejection never inherits guessed audio parameters', () => {
  const refused = sample({status:{...status,kind:'preview',state:'error',code:'FULL_AUDIO_REQUIRED'}});
  assert.match(refused.fields.grant,/试听/);
  assert.match(refused.fields.reason,/拒绝/);
  for (const key of ['actual','format','buffer','drift','sample','platform']) assert.equal(refused.fields[key],'未确认');
});

test('unexpected labels, format strings and missing Hi-Res parameters are not trusted', () => {
  const fields = sample({status:{...status, quality:{level:'hires',lossless:true,format:'https://private',label:'private'},
    fallbackReason:'private'},localVersion:{title:'https://private',album:'token=private'}}).fields;
  assert.equal(fields.actual,'无损');
  assert.equal(fields.format,'未确认');
  assert.doesNotMatch(JSON.stringify(fields),/private/);
  assert.match(sample({flacSupported:false}).fields.reason,/FLAC/);
  assert.match(sample({codecFallback:true}).fields.reason,/解码失败/);
  assert.match(sample({sourceRequest:'standard',status:{...status,weakNetwork:true}}).fields.reason,/弱网/);
});

test('solo player samples the active buffered range read-only and drops data on rejected preview', async t => {
  const audio = Object.assign(new EventTarget(), {
    readyState: 4, currentTime: 0, duration: 100, paused: true, volume: 1, muted: false,
    load() {}, pause() {}, removeAttribute() {}, canPlayType: () => 'probably',
    buffered: {length:2,start:i=>[0,33][i],end:i=>[14,66][i]},
  });
  const track = {id:'netease:1', platform:'netease', title:'本机音轨', duration:100};
  const solo = {currentId:track.id,current:track,queue:[],connected:true,playbackScope:'solo',volume:.5,playing:false};
  const client = {getState:()=>solo, subscribe:()=>()=>{}, getExpectedPosition:()=>10, setAudioPosition() {},
    resolveTrack:async()=>({kind:'full',url:'https://fixture.invalid/audio',quality:status.quality})};
  const player = new AudioPlayer(client,{audio,syncInterval:0,storage:null});
  t.after(()=>player.destroy());
  await new Promise(resolve=>setImmediate(resolve));
  audio.currentTime=10;
  assert.equal(player.getPlaybackDetails().fields.buffer,'4.0 秒');
  assert.equal(player.getPlaybackDetails().fields.drift,'独自听');
  assert.equal(audio.currentTime,10);
  client.resolveTrack=async()=>({kind:'preview',quality:status.quality});
  await player.reloadSource();
  const snapshot=player.getPlaybackDetails();
  assert.match(snapshot.fields.grant,/试听/);
  assert.equal(snapshot.fields.buffer,'未确认');
  assert.equal(snapshot.fields.actual,'未确认');
});

test('local versions and public grants use the actual recording without revealing the account or room', () => {
  const version = { title: '测试录音', album: '现场版', platform: 'qq', artist: 'private', id: 'private' };
  const snapshot = sample({ localVersion: version, publicQQ: true, sourceRequest: 'high',
    status: { ...status, requestedQuality: null, qualityLimited: false } });
  assert.match(snapshot.fields.version, /现场版/);
  assert.match(snapshot.fields.grant, /公开/);
  assert.match(snapshot.fields.reason, /同一录音/);
  assert.equal(snapshot.fields.requested, '高品质');
  assert.doesNotMatch(JSON.stringify(snapshot), /private/);
  assert.match(sample({ status: { ...status, source: 'catalog-media' } }).fields.grant, /授权/);
  assert.equal(sample({ state: { ...state, recordingSources: false, current: { ...current, platform: 'qq' } } }).sourceAvailable, false);
});

test('source recovery hides unconfirmed audio parameters', () => {
  const retry = sample({ status: { ...status, state: 'recovering-source' } });
  for (const key of ['actual', 'source', 'grant', 'drift', 'sample', 'buffer']) assert.equal(retry.fields[key], '未确认');
});
