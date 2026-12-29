import assert from 'node:assert/strict';
import test from 'node:test';
import { completeLocalInfo, findLocalLrc, matchPlayingLrc, findLocalMatches, localMatches, localQuery, missingInfo } from '../public/local-music-match.js';

const row = { id:'local:private', title:'测试样本', artist:'未知歌手', duration:180, digest:'private', cover:new Blob() };
const song = { id:'netease:101', platform:'netease', title:'测试样本', artist:'测试歌手', album:'专辑甲', duration:181,
  releaseYear:2025, trackNumber:4 };
const signal = new AbortController().signal;

test('search sends title and optional artist only, with scalar length and placeholder guards', async () => {
  assert.equal(localQuery(row),row.title);
  assert.equal(localQuery({...row, artist:song.artist}),row.title + ' ' + song.artist);
  assert.equal(localQuery({title:'未命名音频'}),'');
  assert.equal([...localQuery({title:'🌊'.repeat(100)})].length,80);
  const client = { searchTracks:async (query,options) => {
    assert.equal(query,row.title);
    assert.deepEqual(options,{signal});
    return {tracks:[song],platforms:[]};
  } };
  assert.equal((await findLocalMatches(client, row, signal)).automatic, song);
});

test('match only one plausible version, even when multiple providers list it', () => {
  const other = {...song,id:'qq:2',artist:'同名歌手'};
  const duplicate = {...song,id:'qq:3',platform:'qq'};
  assert.equal(localMatches(row,[song,duplicate]).automatic,song);
  assert.equal(localMatches(row,[song,other]).automatic,null);
  assert.equal(localMatches({...row,artist:song.artist},[song,other]).automatic,song);
  for (const change of [{album:'巡演现场'}, {duration:205}, {title:'测试样本 (Demo)'}, {duration:0}]) {
    const version = {...song,...change};
    assert.deepEqual(localMatches(row,[version]),{automatic:null,choices:[version]});
  }
  assert.equal(localMatches(row,[song,{...song,album:'专辑乙'}]).automatic,null);
  assert.equal(localMatches(row,[{...song,platform:'bilibili'}]).choices.length,0);
});

test('filling gaps keeps local edits and skips album-specific fields for other editions', async () => {
  assert.deepEqual(await missingInfo({},row,song,signal),
    {artist:song.artist, album:song.album, year:'2025', number:'4'});
  const manual = {...row,album:'自选专辑',artist:'本机歌手',genre:'测试',year:'2024',lyrics:'本机文本'};
  assert.deepEqual(await missingInfo({},manual,song,signal),{});
  assert.deepEqual(await missingInfo({}, {...row,album:song.album,year:'2023'}, song,signal),
    {artist:song.artist,number:'4'});
});

test('artwork failure keeps text, cancellation discards incomplete results', async t => {
  const client = { playbackPath:path => path + '&space=solo' };
  t.mock.method(globalThis,'fetch',async (path,{signal}) => {
    assert.equal(path,'/api/artwork?trackId=netease%3A101&space=solo');
    assert.ok(signal instanceof AbortSignal);
    return new Response('unavailable',{status:404});
  });
  assert.equal((await missingInfo(client,{...row,cover:null},song,signal)).artist,song.artist);
  await assert.rejects(missingInfo(client,row,song,AbortSignal.abort()),{name:'AbortError'});
});

test('batch matching respects opt-in ids, manual edits made during lookup and device-only links', async () => {
  const rows = [row, {...row,id:'other'}, {...row,id:'manual'}, {...row,id:'excluded'}];
  let searches = 0;
  const client = { searchTracks:async () => {
    searches++;
    if (searches === 2) throw new Error('unavailable');
    return {tracks:[song],platforms:[]};
  } };
  const store = {
    list:async () => rows,
    update:async (id,change) => {
      const index = rows.findIndex(row => row.id === id);
      const saved = {...rows[index], playlistIds:['library'], edits:{genre:'手填'}};
      if (id === 'manual') saved.artist = '已改歌手';
      rows[index] = change(saved);
    },
  };
  const summary = await completeLocalInfo(client,store,new Set([row.id,'other','manual']),signal,()=>{});
  assert.deepEqual(summary,{filled:1,failed:1,pending:1});
  assert.equal(searches,3);
  assert.deepEqual(rows[0].playlistIds,['library']);
  assert.equal(rows[0].edits.genre,'手填');
  assert.equal(rows[0].edits.album,song.album);
  assert.equal(rows[2].artist,'已改歌手');
  assert.equal(rows[3].album,undefined);
});

test('playing and batch LRC lookups use only the scoped catalog ID, skip existing lyrics and preserve edits', async t => {
  let saved = {...row, title:'测试歌手 - 测试样本', edits:{genre:'测试'}, playlistIds:['mine']};
  const client = {
    searchTracks:async query => {
      assert.equal(query,'测试样本 测试歌手');
      return { tracks:[song] };
    },
    playbackPath:path=>path+'&space=solo',
  };
  const store = {list:async()=>[saved],update:async (id,change)=>{ assert.equal(id,row.id); saved = change(saved); }};
  let requests = 0;
  const text = '[00:01.20]测试一\n[00:03.50]测试二';
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'/api/lyrics?trackId=netease%3A101&space=solo');
    assert.equal(options.cache,'no-store');
    requests++;
    return Response.json({lrc:text});
  });
  assert.equal(await matchPlayingLrc(client,store,saved,signal),text);
  assert.equal(saved.lyrics,text);
  assert.deepEqual(saved.edits,{genre:'测试'});
  assert.deepEqual(saved.playlistIds,['mine']);
  assert.equal(await matchPlayingLrc(client,store,saved,signal),'');
  const batch = () => completeLocalInfo(client,store,new Set([row.id]),signal,()=>{},{info:false,lyrics:true});
  assert.equal((await batch()).lrcCount,0);
  assert.equal(requests,1);
  saved = {...saved,lyrics:''};
  assert.equal((await batch()).lrcCount,1);
  assert.equal(saved.artist,'未知歌手');
  assert.equal(saved.lyrics,text);
  assert.equal(requests,2);
});

test('LRC lookup rejects ambiguous versions, invalid timelines and stale results', async t => {
  let response, requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;return Response.json(response);});
  const client = {playbackPath:path=>path,searchTracks:async()=>({tracks:[song]})};
  assert.equal(await findLocalLrc(client,row,signal),'');
  assert.equal(await matchPlayingLrc({...client,searchTracks:async()=>({tracks:[song,{...song,id:'qq:2',artist:'其他歌手'}]})},{},row,signal),'');
  assert.equal(requests,0);
  for (response of [{lrc:'[00:00]标记',instrumental:true},{lrc:'无时间轴'},{lrc:'[09:00]超长'}, {lrc:'[00:01]'+ 'a'.repeat(64000)}]) {
    assert.equal(await findLocalLrc(client,song,signal),'');
  }
  response = {lrc:'[00:01]模拟结果'};
  for (const change of [{lyrics:'手填'}, {title:'已改名'}, {duration:20}]) {
    const current = {...row,...change};
    const store = { update: async (_,apply) => assert.equal(apply(current),current) };
    assert.equal(await matchPlayingLrc(client,store,row,signal),'');
  }
  const controller = new AbortController();
  const store = {update:async (_,apply)=>{ controller.abort(); assert.equal(apply(row),row); }};
  assert.equal(await matchPlayingLrc(client,store,row,controller.signal),'');
  await assert.rejects(findLocalLrc(client,song,controller.signal),{name:'AbortError'});
});
