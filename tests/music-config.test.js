import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localMusicEnvironment } from '../server/local-server.js';

test('private music configuration loads only allowed server keys with environment precedence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-auth-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, 'music.env');
  await writeFile(configPath, 'NETEASE_MUSIC_COOKIE="MUSIC_U=test-private"\nQQ_MUSIC_COOKIE="uin=123; qqmusic_key=test-private"\nUNRELATED_SECRET=ignored\n', { mode: 0o600 });
  assert.deepEqual(localMusicEnvironment({ configPath, environment: { QQ_MUSIC_COOKIE: 'uin=456' } }), {
    NETEASE_MUSIC_COOKIE: 'MUSIC_U=test-private', QQ_MUSIC_COOKIE: 'uin=456',
  });
  assert.deepEqual(localMusicEnvironment({ configPath: join(directory, 'missing'), environment: {} }), {});
  await writeFile(configPath, 'ROOM_ENTRY_CODE=\n', { mode: 0o600 });
  assert.deepEqual(localMusicEnvironment({ configPath, environment: {} }), { ROOM_ENTRY_CODE: '' });
  await writeFile(configPath, 'ROOM_ENTRY_CODE=fixture-room-code-0123456789\n', { mode: 0o600 });
  assert.deepEqual(localMusicEnvironment({ configPath, environment: { ROOM_ENTRY_CODE: '' } }), { ROOM_ENTRY_CODE: '' });
  if (process.platform !== 'win32') {
    await chmod(configPath, 0o644);
    assert.throws(() => localMusicEnvironment({ configPath, environment: {} }), error => error.code === 'PRIVATE_CONFIG_PERMISSIONS');
  }
});
