import assert from 'node:assert/strict';
import test from 'node:test';
import { OfflineMusicStore } from '../public/offline-library.js';

test('offline storage plays both existing Blob values and byte records', async () => {
  const blob = new Blob(['test audio'], { type: 'audio/wav' });
  const records = new Map([
    ['old', blob],
    ['new', { bytes: await blob.arrayBuffer(), type: blob.type }],
  ]);
  const store = new OfflineMusicStore();
  store.database = Promise.resolve({
    transaction: () => ({
      objectStore: () => ({
        get(id) {
          const request = { result: records.get(id) };
          queueMicrotask(() => request.onsuccess());
          return request;
        },
      }),
    }),
  });

  assert.equal(await store.file('old'), blob);
  const restored = await store.file('new');
  assert.equal(restored.type, 'audio/wav');
  assert.equal(await restored.text(), 'test audio');
  assert.equal(await store.file('missing'), undefined);
});

test('a failed audio write rejects and aborts the transaction containing its metadata', { timeout: 1000 }, async () => {
  const failure = new DOMException('Storage full', 'QuotaExceededError');
  const song = { id: 'track', title: 'Title' };
  const blob = new Blob(['test audio'], { type: 'audio/wav' });
  const writes = new Map();
  let aborted = false;
  const transaction = {
    objectStore(name) {
      return {
        put(value) {
          writes.set(name, value);
          if (name === 'files') queueMicrotask(() => transaction.onerror({ target: { error: failure } }));
        },
      };
    },
    abort() { aborted = true; },
  };
  const store = new OfflineMusicStore();
  store.database = Promise.resolve({
    transaction(names, mode) {
      assert.deepEqual(names, ['songs', 'files']);
      assert.equal(mode, 'readwrite');
      return transaction;
    },
  });

  await assert.rejects(store.write(song.id, song, blob), failure);
  assert.ok(aborted);
  assert.equal(writes.get('songs'), song);
  assert.deepEqual(writes.get('files'), { bytes: await blob.arrayBuffer(), type: blob.type });
});
