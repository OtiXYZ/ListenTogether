import test from 'node:test';
import { canUseLocalMusic, localEntries, localPlaybackState } from '../public/local-music.js';
import assert from 'node:assert/strict';
import { readTags, decodeText, cleanText } from '../public/local-music-tags.js';
import { checkSize, maxBytes, fingerprint, localMetadata, readSource } from '../public/local-music-store.js';
import { importLocal, pickLocal, inputSources, dropSources } from '../public/local-music-import.js';

function word(n, little = false) {
  const bytes = Buffer.alloc(4);
  if (little) bytes.writeUInt32LE(n);
  else bytes.writeUInt32BE(n);
  return bytes;
}
const bytes = (...blocks) => Buffer.concat(blocks.map(item => typeof item === 'string' ? Buffer.from(item,'latin1') : item));
function field(key, value) {
  const payload = bytes('\x03', Buffer.from(value));
  return bytes(key, word(payload.length), '\0\0', payload);
}
function atom(key, ...parts) {
  const value = bytes(key, ...parts);
  return bytes(word(value.length + 4), value);
}

test('ID3v2 and v1, controls, UTF-16, oversized and truncated fields', async () => {
  const frames = bytes(field('TIT2','\u202e<img src=x>\0'),field('TPE1','测试员'),field('TALB','test'));
  const tags = await readTags(new Blob(['ID3\x03\0\0',word(frames.length),frames]));
  assert.deepEqual(tags, {title:'<img src=x>', artist:'测试员', album:'test'});
  assert.equal((await readTags(new Blob(['TAG','demo',new Uint8Array(121)]))).title,'demo');
  assert.equal(cleanText('Z'.repeat(2000)).length,160);
  assert.equal(decodeText(Uint8Array.of(255,254,65,0)), 'A');
  assert.deepEqual(await readTags(new Blob(['ID3\x03\0\0',word(99),'APIC',word(99999),'\0\0'])),{});
  assert.deepEqual(await readTags(new Blob(['fLaC\x86\0\0\x04',word(0)])),{});
});

test('FLAC, Ogg, WAV and MP4 common text metadata without audio decoders', async () => {
  const pair = Buffer.from('TITLE=本机测试');
  const comment = bytes(word(0,true),word(1,true),word(pair.length,true),pair);
  const fixtures = [
    bytes('fLaC',word(0x84000000+comment.length),comment),
    bytes('OggS','OpusTags',comment),
    bytes('RIFF',word(32,true),'WAVELIST',word(24,true),'INFOINAM',word(12,true),Buffer.from('本机测试')),
    bytes(atom('ftyp','M4A '), atom('ilst',atom('©nam',atom('data',word(1),word(0),Buffer.from('本机测试'))))),
  ];
  for (const fixture of fixtures) assert.equal((await readTags(new Blob([fixture]))).title,'本机测试');
});

test('size guard before reading, content duplicate and cancellation', async () => {
  for (const size of [0,maxBytes+1]) assert.throws(()=>checkSize({size}), /256/);
  const a = new File(['aa'],'sample.wav');
  const b = new File(['aa'],'different.wav');
  const c = new File(['bb'],'sample.wav');
  assert.equal(await fingerprint(a), await fingerprint(b));
  assert.notEqual(await fingerprint(a), await fingerprint(c));
  await assert.rejects(fingerprint(a,AbortSignal.abort()), {name:'AbortError'});
});

test('permission prompt only on explicit action, loss and missing source', async () => {
  let requests = 0;
  const handle = {queryPermission:async ()=>'prompt',requestPermission: async () => {requests++;return 'granted';}, getFile:async ()=>'ok'};
  await assert.rejects(readSource({handle}), /权限/);
  assert.equal(requests,0);
  assert.equal(await readSource({handle},true),'ok');
  assert.equal(requests,1);
  handle.getFile = async () => { throw new DOMException('private path','NotFoundError'); };
  await assert.rejects(readSource({handle},true), error => /移动/.test(error.message) && !error.message.includes('private'));
  assert.equal(await readSource({blob:42}),42);
});

test('private projection excludes payload, fingerprint, artwork and file reference', () => {
  const row = {id:'local:opaque',playlistIds:['device-only'],edits:{title:'private edit'},title:'fixture',digest:'x',handle:{name:'secret'},blob:'secret',cover:'secret',lyrics:'secret',path:'/secret'};
  const view = localMetadata(row);
  assert.equal(view.private,true);
  assert.equal(view.source,'local');
  assert.equal(view.id,row.id);
  assert.doesNotMatch(JSON.stringify(view),/secret|digest|blob|device-only|private edit|playlistIds/);
});

test('file drops snapshot the protected file list and keep sidecars in their own directories', async () => {
  const file = name => new File(['fixture'], name);
  const loose = [file('歌.wav'), file('歌.lrc')];
  const transfer = {files:loose, items:[]};
  const files = dropSources(transfer);
  loose.length = 0;
  assert.deepEqual(files.map(item => item.file.name), ['歌.wav','歌.lrc']);
  assert.equal(files[0].group, files[1].group);

  const entry = name => ({isFile:true, file:resolve=>resolve(file(name))});
  const folder = (...batches) => ({isDirectory:true, createReader:()=>({
    readEntries:resolve=>resolve(batches.shift() || []),
  })});
  const roots = [folder([entry('歌.wav')], [entry('歌.lrc')]), folder([entry('歌.wav')])];
  const items = roots.map(root => ({kind:'file', webkitGetAsEntry:()=>root}));
  const dropped = dropSources({items, files:[]});
  items.length = 0;
  const sources = await Array.fromAsync(dropped);
  assert.deepEqual(sources.map(item => item.file.name), ['歌.wav','歌.lrc','歌.wav']);
  assert.equal(sources[0].group, sources[1].group);
  assert.notEqual(sources[0].group, sources[2].group);
});

test('folder iterator stays inside explicit selection, pairs groups, ignores unsupported extensions', async () => {
  const handle = name => ({kind:'file',name});
  const directory = entries => ({kind:'directory',async *values(){yield* entries;}});
  const fixture = directory([handle('a.wav'),handle('a.lrc'),directory([handle('a.wav')])]);
  const previous = globalThis.window;
  globalThis.window = {showDirectoryPicker: async () => fixture};
  try {
    const picked = await Array.fromAsync(await pickLocal(true,{}));
    assert.equal(picked[0].group,picked[1].group);
    assert.notEqual(picked[0].group,picked[2].group);
    const options = {store:{list:async()=>[]},signal:new AbortController().signal,progress(){}};
    const result = await importLocal({...options,items:inputSources([new File(['text'],'no.html'),new File(['x'],'broken.mp3')])});
    assert.equal(result.skipped,1);
    assert.equal(result.errors.length,1);
    assert.doesNotMatch(result.errors[0], /broken/);
    await assert.rejects(importLocal({...options,items:picked,signal:AbortSignal.abort()}),{name:'AbortError'});
  } finally {
    if (previous) globalThis.window = previous;
    else delete globalThis.window;
  }
});

test('embedded cover allows bounded raster data and ignores implausible dimensions and remote pointers', async () => {
  async function picture(payload) {
    const value = bytes('\0image/png\0\x03\0', payload);
    const frame = bytes('APIC', word(value.length), '\0\0', value);
    return (await readTags(new Blob(['ID3\x03\0\0',word(frame.length),frame]))).cover;
  }
  const header = bytes(word(0x89504e47),word(0x0d0a1a0a),word(13),'IHDR');
  const valid = await picture(bytes(header,word(12),word(20)));
  assert.equal(valid.type,'image/png');
  assert.equal(await picture(bytes(header,word(100000),word(100000))),undefined);
  assert.equal(await picture('https://unused.invalid/fixture.png'),undefined);
});

test('local songs are solo-only, including during playback scope changes', () => {
  const solo = { playbackScope:'solo', joinedRoom:null, scopeChanging:false };
  assert.equal(canUseLocalMusic(solo), true);
  assert.equal(canUseLocalMusic({ ...solo, scopeChanging:true }), false);
  assert.equal(canUseLocalMusic({ ...solo, joinedRoom:{ id:'together' } }), false);
  assert.equal(canUseLocalMusic({ ...solo, playbackScope:'room' }), false);
});

test('device links select local rows for one custom playlist without modifying the original tracks', () => {
  const original = Object.freeze({id:'local:old'});
  const shared = Object.freeze({id:'local:one', playlistIds:['a','b']});
  const first = Object.freeze({id:'local:two', playlistIds:['a']});
  const rows = Object.freeze([original, shared, first]);
  assert.deepEqual(localEntries(rows,'a'), [shared,first]);
  assert.deepEqual(localEntries(rows,'b'), [shared]);
  assert.deepEqual(localEntries(rows,'c'), []);
});

test('refresh reads the stored file but writes only tags and keeps concurrent playlist changes', async t => {
  t.mock.method(URL, 'createObjectURL', () => 'blob:metadata-only');
  const previous = globalThis.Audio;
  globalThis.Audio = class {
    duration = 2;
    set src(value) { queueMicrotask(() => this.onloadedmetadata()); }
    removeAttribute() {}
    load() {}
  };
  t.after(() => {
    if (previous) globalThis.Audio = previous;
    else delete globalThis.Audio;
  });
  const file = new File(['RIFF0000WAVE',new Uint8Array(128)], 'fixture.wav');
  const track = { id:'local:one', digest:await fingerprint(file), format:'WAV',
    title:'Original', playlistIds:['a'], edits:{ title:'My title' } };
  let updated;
  const store = {
    list: async () => [track],
    source: async () => ({blob:file}),
    update: async (id, change) => {
      assert.equal(id,track.id);
      updated = change({ ...track, playlistIds:['a','b'] });
    },
  };
  const result = await importLocal({ items:[track], store, refresh:true, progress:()=>{}, signal:new AbortController().signal });
  assert.deepEqual(result.errors,[]);
  assert.equal(result.updated,1);
  assert.equal(updated.title,'My title');
  assert.deepEqual(updated.playlistIds,['a','b']);
});

test('shared player follows the local decoder without exposing the library row or the server queue', () => {
  const row = {id:'local:test',title:'测试',artist:'测试歌手',duration:42,lyrics:'private',cover:'private',digest:'private'};
  const audio = {paused:false,currentTime:6.25,readyState:4};
  const playing = localPlaybackState(row,audio,'blob:cover',[row.id,'local:second'],false);
  assert.equal(playing.track.platform,'local');
  assert.equal(playing.currentId,playing.localAudio.trackId);
  assert.equal(playing.localAudio.currentTime,6.25);
  assert.equal(playing.status.state,'playing');
  assert.equal(playing.track.cover,'blob:cover');
  assert.equal(playing.canPrevious,false);
  assert.equal(playing.canSkip,true);
  assert.doesNotMatch(JSON.stringify(playing),/private|local:second/);
  const paused = localPlaybackState(row,{...audio,paused:true},'',[row.id],true);
  assert.equal(paused.status.state,'paused');
  assert.equal(paused.canPrevious,true);
  assert.equal(paused.canSkip,true);
});
