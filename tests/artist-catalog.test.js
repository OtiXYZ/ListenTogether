import test from 'node:test';
import assert from 'node:assert/strict';
import { artistCatalog, groupArtistHits, prepareArtist } from '../server/artist-catalog.js';

const title = '歌手甲';
const song = (platform, id, name, options={}) => ({
  id: platform + ':' + id, platform, sourceId: id,
  title: name, artist: title, duration: 240, ...options,
});
const net = {
  platform: 'netease', title, cover: '', tracks: [
    song('netease','42','晴天', { vip: true }), song('netease','43','独有的歌'),
  ], albums: [{ id:'89', platform:'netease', title:'第一张' }],
};
const qq = {
  platform: 'qq', title, cover:'qq-cover', tracks: [
    song('qq','00abcde1234567','晴天'), song('qq','00abcde1234568','晴天 (Live)'),
  ], albums: [{ id:'00abcde1234569', platform:'qq', title:'第一张' },
    { id:'00abcde1234570', platform:'qq', title:'第三张' }],
};
const kg = {
  platform: 'kugou', title, tracks: [
    song('kugou','1','晴天',{ catalogOnly:true }), song('kugou','2','只供查看',{ catalogOnly:true }),
  ], albums: [{ id:'22', platform:'kugou', title:'第二张' }],
};
const options = {
  platforms: ['netease','qq','kugou'], signal: new AbortController().signal,
  search: async (name, platform) => ({ items:[{ platform, title:name, id:platform === 'qq' ? 'Abcd1234567890' : '123' }] }),
  read: async platform => ({ netease:net, qq, kugou:kg })[platform],
};

test('artist hits collapse across catalogs without overwriting duplicate names within one catalog', () => {
  const rows = groupArtistHits([
    { title:' A B ',id:'1',platform:'netease' }, { title:'Ａ B',id:'0aBY123456',platform:'qq' },
    { title:'a b',id:'33',platform:'kugou' }, { title:'A B',id:'2',platform:'netease' },
    { title:'A B 乐队',id:'5',platform:'netease' },
  ]);
  assert.deepEqual(rows.map(item=>item.id),['1','2','5']);
  assert.deepEqual(rows[0].platforms,['netease','qq','kugou']);
});

test('one artist combines albums, deduplicates recordings, preserves editions and restrictions', async () => {
  const page = await artistCatalog(net, options);
  assert.deepEqual(page.platforms,['netease','qq','kugou']);
  assert.equal(page.cover,'qq-cover');
  assert.deepEqual(page.tracks.map(track=>track.title),['晴天','独有的歌','晴天 (Live)','只供查看']);
  assert.equal(page.tracks[0].platform,'qq');
  assert.equal(page.tracks.at(-1).catalogOnly,true);
  assert.deepEqual(page.albums.map(album=>album.platform),['netease','kugou','qq']);
  assert.equal(page.albums.at(-1).id,'00abcde1234570');
});

test('one platform timing out does not hide the working sources', async () => {
  const page = await artistCatalog(net, { ...options, read: async source => {
    if (source === 'kugou') throw Error('timeout');
    return qq;
  } });
  assert.deepEqual(page.platforms,['netease','qq']);
  assert.equal(page.tracks[0].id,qq.tracks[0].id);
});

test('a name match with no shared work, multiple candidates or a mismatched profile cannot merge', async () => {
  const unrelated = { ...qq, tracks:[song('qq','00abcde1234568','另一首歌')], albums:[] };
  for (const alternative of [unrelated,{...qq,title:'另一位歌手'}]) {
    const result = await artistCatalog(net, { ...options, platforms:['qq'], read:async()=>alternative });
    assert.equal(result,net);
  }
  let reads = 0;
  const twins = await artistCatalog(net, { ...options, platforms:['qq'],
    search:async()=>({items:['00abcde1234568','00abcde1234569'].map(id=>({ platform:'qq',title,id }))}),
    read:async()=>{ reads++;return qq; },
  });
  assert.equal(twins,net);
  assert.equal(reads,0);
});

test('only the artist’s own source can contribute track and album identifiers', () => {
  const page = prepareArtist({ tracks:[...net.tracks, ...net.tracks, ...qq.tracks],
    albums:[{ id:'bad',title:'unexpected' },...net.albums] }, 'netease', row=>row);
  assert.deepEqual(page.tracks,net.tracks);
  assert.deepEqual(page.albums,net.albums);
});


test('an artist credit from another platform yields the same rankings and the same album destinations', async () => {
  const fromNet = await artistCatalog(net, options);
  const fromQQ = await artistCatalog(qq, options);
  assert.deepEqual(fromNet.tracks, fromQQ.tracks);
  assert.deepEqual(fromNet.albums, fromQQ.albums);
  assert.deepEqual(fromNet.platforms, fromQQ.platforms);
});
