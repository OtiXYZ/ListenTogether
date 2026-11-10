import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const execute = promisify(execFile);

test('documented self-host backup restores business files and excludes the diagnostics subtree', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-backup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'root');
  const archive = join(directory, 'backup.tar.gz');
  const recovered = join(directory, 'recovered');
  const business = new Map([
    ['var/lib/listentogether/music-accounts/accounts.enc', 'fixture encrypted authorization'],
    ['var/lib/listentogether/music-accounts/accounts.key', 'fixture paired account key'],
    ['etc/listentogether/listentogether.env', 'FIXTURE_SETTING=private-config\n'],
  ]);
  const diagnostics = new Map([
    ['var/lib/listentogether/diagnostics/playback-diagnostics-2026-11-10.jsonl', '{"receivedAt":1794268800000}\n'],
    ['var/lib/listentogether/diagnostics/playback-diagnostics-2026-11-10.jsonl.fixture.tmp', 'temporary diagnostic content'],
    ['var/lib/listentogether/diagnostics/nested/other.tmp', 'nested diagnostic content'],
  ]);
  for (const [path, contents] of [...business, ...diagnostics]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  const databasePath = 'var/lib/listentogether/tongpin.sqlite';
  let database = new DatabaseSync(join(root, databasePath));
  t.after(() => database?.close());
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE backup_fixture (value TEXT NOT NULL); INSERT INTO backup_fixture VALUES ('restored from WAL');");
  business.set(databasePath, await readFile(join(root, databasePath)));
  business.set(`${databasePath}-wal`, await readFile(join(root, `${databasePath}-wal`)));

  const document = await readFile(new URL('../docs/self-hosting.md', import.meta.url), 'utf8');
  const chapter = document.split('## 独立数据备份与升级')[1]?.split('\n## ')[0];
  assert.ok(chapter, 'the backup chapter must exist');
  const command = chapter.match(/^sudo tar .+$/m)?.[0];
  assert.ok(command, 'the backup chapter must contain its executable tar command');
  const tokens = command.match(/'[^']*'|"[^"]*"|[^\s'"]+(?:'[^']*'|"[^"]*")?/g)
    .map(token => token.replace(/'([^']*)'|"([^"]*)"/g, (_, single, double) => single ?? double));
  assert.deepEqual(tokens.slice(0, 2), ['sudo', 'tar']);
  const args = tokens.slice(2);
  const archiveOption = args.indexOf('-czf');
  const rootOption = args.indexOf('-C');
  assert.ok(archiveOption >= 0 && rootOption >= 0, 'the documented archive and root options must exist');
  assert.equal(args[rootOption + 1], '/');
  args[archiveOption + 1] = archive;
  args[rootOption + 1] = root;
  await execute('tar', args);
  database.close();
  database = null;

  const { stdout } = await execute('tar', ['-tzf', archive]);
  const members = stdout.trim().split('\n').map(name => name.replace(/^\.\//, ''));
  for (const path of business.keys()) assert.ok(members.includes(path), `${path} must be archived`);
  assert.equal(members.some(name => name === 'var/lib/listentogether/diagnostics'
    || name.startsWith('var/lib/listentogether/diagnostics/')), false);

  await mkdir(recovered);
  await execute('tar', ['-xzf', archive, '-C', recovered]);
  for (const [path, contents] of business) {
    assert.deepEqual(await readFile(join(recovered, path)), Buffer.isBuffer(contents) ? contents : Buffer.from(contents));
  }
  const restoredDatabase = new DatabaseSync(join(recovered, databasePath));
  try { assert.equal(restoredDatabase.prepare('SELECT value FROM backup_fixture').get().value, 'restored from WAL'); }
  finally { restoredDatabase.close(); }
  for (const path of diagnostics.keys()) await assert.rejects(readFile(join(recovered, path)), { code: 'ENOENT' });
});
