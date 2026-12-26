import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalogLibrary } from '../server/catalog-library.js';

const track = (platform, sourceId) => ({ platform, sourceId, id: `${platform}:${sourceId}` });
const kugou = track('kugou', '0123456789ABCDEF'.repeat(2));
const bodian = track('bodian', '12345678901234567890');
const filename = (song, ext) => `${song.platform}-${song.sourceId}.${ext}`;
const bytes = Buffer.from(Array.from({ length: 10 }, (_, i) => i));
const request = (range, method = 'GET', signal) => new Request('https://listen.test/api/catalog', {
  method, headers: range == null ? {} : { range }, signal,
});

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), 'tongpin-catalog-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, 'audio');
  await mkdir(root);
  return { temp, root, library: createCatalogLibrary(root) };
}

async function missing(library, song) {
  assert.equal(await library.has(song), false);
  const response = await library.stream(song, request());
  assert.equal(response.status, 404);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.doesNotMatch(JSON.stringify([...response.headers]), /tongpin-catalog/);
  assert.equal(response.body, null);
}

test('catalog files are opt-in and require a dedicated absolute directory', async t => {
  assert.equal(createCatalogLibrary(), null);
  assert.equal(createCatalogLibrary(''), null);
  for (const input of ['.', 'music', '/', '/tmp/../private/audio', '/audio\0', 123]) {
    assert.throws(() => createCatalogLibrary(input), TypeError);
  }
  const { root } = await fixture(t);
  await missing(createCatalogLibrary(join(root, 'missing')), kugou);
});

test('only exact canonical platform IDs can select files, never track-provided paths', async t => {
  const { library, root } = await fixture(t);
  await writeFile(join(root, filename(kugou, 'mp3')), bytes);
  await writeFile(join(root, filename(bodian, 'wav')), bytes);
  for (const invalid of [
    null, {}, { ...kugou, id: bodian.id }, { ...bodian, sourceId: 12345678901234567890 },
    { ...kugou, platform: 'qq' }, track('kugou', kugou.sourceId.toLowerCase()),
    track('kugou', kugou.sourceId.slice(1)), track('kugou', 'G'.repeat(32)),
    track('bodian', '0'), track('bodian', '01234'), track('bodian', bodian.sourceId + '1'),
    track('bodian', '../other'), track('bodian', '1\0.wav'), track('qq', '123'),
  ]) await missing(library, invalid);
  const enriched = { ...kugou, path: '/private', url: 'https://example.invalid', file: filename(bodian, 'wav') };
  assert.equal(await library.has(enriched), true);
  const response = await library.stream(enriched, request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(response.headers.get('content-length'), '10');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.equal(response.headers.get('content-range'), null);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
});

test('wrong spelling, empty files, subdirectories, symlinks and non-files cannot supply audio', async t => {
  const { temp, library, root } = await fixture(t);
  const outside = join(temp, filename(kugou, 'mp3'));
  await writeFile(outside, bytes);
  await symlink(outside, join(root, filename(kugou, 'mp3')));
  await mkdir(join(root, filename(kugou, 'wav')));
  await writeFile(join(root, filename(kugou, 'flac')), '');
  await writeFile(join(root, filename(kugou, 'M4A')), bytes);
  await writeFile(join(root, filename(kugou, 'ogg').toLowerCase()), bytes);
  await writeFile(join(root, filename(kugou, 'aac')), bytes);
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'nested', filename(kugou, 'mp3')), bytes);
  await missing(library, kugou);
  await writeFile(join(root, filename(bodian, 'ogg')), bytes);
  assert.equal(await library.has(bodian), true);
  const alias = join(temp, 'alias');
  await symlink(root, alias, 'dir');
  await missing(createCatalogLibrary(alias + '/'), bodian);
});

test('metadata and range responses preserve exact byte offsets and each supported MIME type', async t => {
  const { library, root } = await fixture(t);
  for (const [ext, mime] of Object.entries({ mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg' })) {
    const path = join(root, filename(bodian, ext));
    await writeFile(path, bytes);
    assert.equal(await library.has(bodian), true);
    const head = await library.stream(bodian, request(null, 'HEAD'));
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '10');
    assert.equal(head.headers.get('content-type'), mime);
    assert.equal(head.body, null);
    await rm(path);
    await missing(library, bodian);
  }
  await writeFile(join(root, filename(bodian, 'wav')), bytes);
  for (const [range, start, end] of [
    ['bytes=0-0', 0, 0], ['bytes=2-4', 2, 4], ['bytes=-2', 8, 9], ['bytes=4-', 4, 9],
    ['bytes=9-999', 9, 9], ['bytes=-33', 0, 9], ['BYTES=1-2', 1, 2],
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await library.stream(bodian, request(range, method));
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/10`);
      assert.equal(response.headers.get('content-length'), String(end - start + 1));
      if (method === 'HEAD') assert.equal(response.body, null);
      else assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1));
    }
  }
});

test('rejects malformed and unsatisfiable ranges and non-read methods', async t => {
  const { library, root } = await fixture(t);
  await writeFile(join(root, filename(bodian, 'wav')), bytes);
  for (const range of ['', 'bytes=10-', 'bytes=-0', 'bytes=6-4', 'bytes=-', 'bytes=1-2,4-5', 'bytes=1.5-3', 'items=0-1']) {
    const response = await library.stream(bodian, request(range));
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get('content-range'), 'bytes */10');
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(response.body, null);
  }
  const response = await library.stream(bodian, request(null, 'POST'));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, HEAD');
});

test('the media stream handles reader cancellation and request abort', async t => {
  const { library, root } = await fixture(t);
  await writeFile(join(root, filename(kugou, 'wav')), Buffer.alloc(512 * 1024, 42));
  const early = new AbortController();
  const pending = library.stream(kugou, request(null, 'GET', early.signal));
  early.abort();
  assert.equal((await pending).status, 499);
  const response = await library.stream(kugou, request());
  const reader = response.body.getReader();
  const chunk = await reader.read();
  assert.ok(chunk.value.byteLength > 0 && chunk.value.byteLength < 512 * 1024);
  await reader.cancel();
  const abort = new AbortController();
  const other = await library.stream(kugou, request(null, 'GET', abort.signal));
  abort.abort();
  await assert.rejects(other.arrayBuffer(), { name: 'AbortError' });
  assert.equal(await library.has(kugou), true);
});
