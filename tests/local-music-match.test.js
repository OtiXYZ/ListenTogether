import assert from 'node:assert/strict';
import test from 'node:test';
import { completeLocalInfo, findLocalMatches, localMatches, localQuery, missingInfo } from '../public/local-music-match.js';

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
