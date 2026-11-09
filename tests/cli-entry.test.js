import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

test('the real CLI starts through a current-release symlink and serves a persistent runtime', { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-cli-entry-'));
  const current = join(directory, 'current');
  await symlink(fileURLToPath(new URL('..', import.meta.url)), current, 'dir');
  const child = spawn(process.execPath, [join(current, 'server/local-server.js'), '--host', '127.0.0.1', '--port', '0', '--db', join(directory, 'room.sqlite')], {
    cwd: directory, env: { ...process.env, PUBLIC_ORIGIN: '', HOMEPAGE: 'music.html' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  let output = '';
  const origin = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`CLI exited before listening: ${code}`)));
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      const matched = output.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (matched) resolve(matched[0]);
    });
  });
  const session = await fetch(new URL('api/session', origin));
  assert.equal(session.status, 200);
  assert.equal((await session.json()).user, null);
  assert.match(await (await fetch(origin)).text(), /同频/);
  assert.equal(child.exitCode, null, 'the CLI remains available after the first request');
});
