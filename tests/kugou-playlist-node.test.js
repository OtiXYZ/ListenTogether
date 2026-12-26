import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readKugouPlaylistPage } from '../server/kugou-playlist-node.js';

const id = 'collection_3_123_45_0';
const unavailable = { code: 'KUGOU_PLAYLIST_UNAVAILABLE', status: 502 };

// Exercise the real fork and IPC using isolated stubs. The child never loads a
// network transport or the installed SDK in these tests.
async function fixture(t, install = true) {
  const root = await mkdtemp(join(tmpdir(), 'tongpin-kugou-playlist-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tools = join(root, 'tools/kugou-cloud');
  const entry = join(root, 'server/kugou-playlist-node.mjs');
  await mkdir(join(root, 'server'));
  await mkdir(tools, { recursive: true });
  await copyFile(new URL('../server/kugou-playlist-node.js', import.meta.url), entry);
  await copyFile(new URL('../tools/kugou-cloud/playlist.cjs', import.meta.url), join(tools, 'playlist.cjs'));
  if (install) {
    const modules = join(tools, 'node_modules');
    const sdk = join(modules, 'kugoumusicapi');
    await mkdir(join(sdk, 'module'), { recursive: true });
    await mkdir(join(sdk, 'util'));
    await writeFile(join(modules, 'axios.js'), 'exports.defaults = {};');
    await writeFile(join(sdk, 'util/util.js'), 'exports.calculateMid = () => "anonymous";');
    await writeFile(join(sdk, 'util/request.js'), 'exports.createRequest = () => { throw Error("unexpected network"); };');
    await writeFile(join(sdk, 'module/playlist_track_all.js'), `
      let calls = 0;
      module.exports = async ({ id, page, pagesize, cookie }, send) => {
        const { defaults } = require('axios');
        if (++calls !== 1 || process.env.TONGPIN_TEST_MARKER || process.execArgv.length ||
            typeof send !== 'function' || JSON.stringify(cookie) !== '{"KUGOU_API_MID":"anonymous"}' ||
            defaults.maxRedirects !== 0 || defaults.maxContentLength !== 8 * 1024 * 1024 || defaults.proxy !== false) {
          throw Error('unexpected context');
        }
        if (page === 2) return { status: 200, body: { status: 0, data: { songs: [] } } };
        if (page === 3) throw Error('private failure');
        if (page === 4) return { status: 200, body: { status: 1, data: { songs: [{}], extra: 'x'.repeat(8 * 1024 * 1024) } } };
        if (page === 5) return { status: 200, body: { status: 1, data: { songs: Array(101).fill({}) } } };
        if (page === 6) return new Promise(() => setTimeout(() => process.exit(1), 30000));
        const data = { list_info: { global_collection_id: id }, count: 2000, begin_idx: (page - 1) * pagesize, songs: [{ title: '样例' }] };
        return { status: 200, body: { status: 1, error_code: 0, data }, cookie: ['private'] };
      };`);
  }
  return (await import(pathToFileURL(entry))).readKugouPlaylistPage;
}

test('Kugou playlist reader rejects invalid input and pre-cancelled reads before forking', async () => {
  for (const values of [{ id: '123' }, { id: [id] }, { id: id + '?x' }, { id: id + '\n' },
    { page: 0 }, { page: 21 }, { page: 2.5 }, { pagesize: 101 }, { pagesize: '100' }]) {
    await assert.rejects(readKugouPlaylistPage({ id, ...values }), { code: 'INVALID_KUGOU_PLAYLIST_PAGE' });
  }
  await assert.rejects(readKugouPlaylistPage({ id, signal: AbortSignal.abort() }), { code: 'REQUEST_ABORTED' });
});

test('Kugou playlist IPC returns one public page without inheriting server state', async t => {
  const read = await fixture(t);
  const previous = process.env.TONGPIN_TEST_MARKER;
  process.env.TONGPIN_TEST_MARKER = 'server-only';
  t.after(() => {
    if (previous === undefined) delete process.env.TONGPIN_TEST_MARKER;
    else process.env.TONGPIN_TEST_MARKER = previous;
  });
  for (const page of [1, 20]) {
    assert.deepEqual(await read({ id, page }), {
      list_info: { global_collection_id: id }, count: 2000, begin_idx: (page - 1) * 100, songs: [{ title: '样例' }],
    });
  }
});

test('Kugou playlist IPC distinguishes a missing optional SDK from refused or oversized responses', async t => {
  const missing = await fixture(t, false);
  await assert.rejects(missing({ id }), { code: 'KUGOU_SDK_MISSING' });
  const read = await fixture(t);
  for (const page of [2, 3, 4, 5]) await assert.rejects(read({ id, page }), unavailable);
});

test('Kugou playlist IPC cancels a stalled worker without waiting for its deadline', { timeout: 3000 }, async t => {
  const read = await fixture(t);
  const controller = new AbortController();
  const pending = read({ id, page: 6, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: 'REQUEST_ABORTED', status: 499 });
});
