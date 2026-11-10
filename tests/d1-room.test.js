import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { createHandler } from '../server/api.js';
import { MemoryPresence } from '../server/memory-presence.js';

test('real local D1 serves a room with 106 registered names and one online member', { timeout: 30_000 }, async t => {
  const runtime = new Miniflare({ modules: true, cf: false, d1Databases: ['DB'], compatibilityDate: '2026-05-15',
    script: 'export default { fetch() { return new Response("ok"); } }',
  });
  t.after(() => runtime.dispose());
  const DB = await runtime.getD1Database('DB');
  const directory = new URL('../drizzle/', import.meta.url);
  for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint').map(value => value.trim()).filter(Boolean)) {
      await DB.prepare(statement).run();
    }
  }
  const now = 1_800_000_000_000;
  const names = Array.from({ length: 106 }, (_, index) => `注册用户${index}`);
  for (let offset = 0; offset < names.length; offset += 40) {
    await DB.batch(names.slice(offset, offset + 40).map(name => DB.prepare(
      'INSERT INTO user_accounts(username, created_at, last_renamed_at) VALUES (?, ?, 0)',
    ).bind(name, now)));
  }
  for (const mode of ['database', 'memory', 'adapter']) {
    const presence = mode === 'database' ? null : new MemoryPresence();
    if (mode === 'adapter') presence.activeSessionIds = undefined;
    const env = { DB, PRESENCE: presence };
    const handler = createHandler({ now: () => now });
    const login = await handler(new Request('http://d1.test/api/login', { method: 'POST',
      headers: { Origin: 'http://d1.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: names[0] }),
    }), env);
    assert.equal(login.status, 200, `${mode} login`);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const response = await handler(new Request('http://d1.test/api/room', { headers: { cookie } }), env);
    const data = await response.json();
    assert.equal(response.status, 200, `${mode}: ${JSON.stringify(data)}`);
    assert.deepEqual(data.room.members.map(member => member.id), [names[0]]);
  }
});
