import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readlink, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const publisher = fileURLToPath(new URL('../deploy/publish-android-web-update.py', import.meta.url));
const hosts = ['otisuki.xyz', 'music-direct.otisuki.xyz'];
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publishScript = `
import importlib.util, json, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("publisher", sys.argv[1])
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)
args = [Path(sys.argv[2]), Path(sys.argv[3])]
if len(sys.argv) > 4:
    args.append(sys.argv[4])
print(json.dumps(publisher.publish(*args)))
`;

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-web-publish-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'published');
  async function stage(revision, min, max, versionName = '1.2.4', extraFiles = []) {
    const path = join(directory, `stage-${revision}-${min}-${max}-${versionName}`);
    await mkdir(path);
    const archivePath = join(path, 'bundle.zip');
    await execute('python3', ['-c', `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    for name in ["music.html", "app.js", "styles.css", "android-safe-area.css", "vendor/qrcode.js"] + json.loads(sys.argv[2]):
        archive.writestr(name, "fixture web resource")
`, archivePath, JSON.stringify(extraFiles)]);
    const archive = await readFile(archivePath);
    const sha256 = createHash('sha256').update(archive).digest('hex');
    const release = {
      schema: 1, webRevision: revision, versionName,
      minAppVersionCode: min, maxAppVersionCode: max,
      size: archive.length, sha256, archive: `Tongpin-Web-${revision}-${sha256.slice(0, 16)}.zip`, notes: 'fixture',
    };
    await writeFile(join(path, release.archive), archive);
    await writeFile(join(path, 'public-key.txt'), publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
    for (const host of hosts) {
      await mkdir(join(path, host));
      const payload = Buffer.from(JSON.stringify({ ...release, siteHost: host }));
      await writeFile(join(path, host, 'manifest.json'), JSON.stringify({
        payload: payload.toString('base64url'), signature: sign('sha256', payload, privateKey).toString('base64url'),
      }));
    }
    return path;
  }
  function publish(path, reason) {
    return execute('python3', ['-c', publishScript, publisher, path, root, ...(reason === undefined ? [] : [reason])]);
  }
  async function current() {
    return {
      link: await readlink(join(root, 'current')),
      manifests: await Promise.all(hosts.map(host => readFile(join(root, 'current', host, 'manifest.json'), 'utf8'))),
      releases: await readdir(join(root, 'releases')),
    };
  }
  return { stage, publish, current };
}

test('Android web publish rejects either APK compatibility boundary narrowing without changing current', async t => {
  const release = await fixture(t);
  await release.publish(await release.stage(1, 41, 44));
  const before = await release.current();
  for (const [min, max] of [[42, 44], [41, 43], [40, 43], [42, 45]]) {
    await assert.rejects(release.publish(await release.stage(2, min, max)), /narrows APK compatibility/);
    assert.deepEqual(await release.current(), before);
  }
});

test('Android web publish permits unchanged and expanded compatibility and remains retryable', async t => {
  const release = await fixture(t);
  await release.publish(await release.stage(1, 41, 44));
  await release.publish(await release.stage(2, 41, 44));
  const expanded = await release.stage(3, 40, 45);
  const { stdout, stderr } = await release.publish(expanded);
  assert.equal(stderr, '');
  assert.equal(JSON.parse(stdout).webRevision, 3);
  const current = await release.current();
  assert.match(current.link, /^releases\/3-/);
  await release.publish(expanded);
  assert.deepEqual(await release.current(), current);
});

test('Android web publish requires a meaningful override reason and reports accepted narrowing', async t => {
  const release = await fixture(t);
  await release.publish(await release.stage(1, 41, 44));
  const narrowed = await release.stage(2, 44, 44);
  const before = await release.current();
  await assert.rejects(release.publish(narrowed, ' \n '), /requires a non-empty reason/);
  assert.deepEqual(await release.current(), before);
  const reason = 'Native bridge changed; APK 44 verified';
  const { stdout, stderr } = await release.publish(narrowed, reason);
  assert.equal(JSON.parse(stdout).webRevision, 2);
  const warning = JSON.parse(stderr);
  assert.equal(warning.reason, reason);
  assert.deepEqual(warning.previousRanges, Object.fromEntries(hosts.map(host => [host, [41, 44]])));
  assert.deepEqual(warning.newRange, [44, 44]);
  assert.match((await release.current()).link, /^releases\/2-/);
});

test('Android web publish accepts four-component release names', async t => {
  const release = await fixture(t);
  await release.publish(await release.stage(11, 41, 47));
  await release.publish(await release.stage(12, 41, 48, '1.2.5.1'));
  const current = await release.current();
  for (const envelope of current.manifests) {
    const { payload } = JSON.parse(envelope);
    assert.equal(JSON.parse(Buffer.from(payload, 'base64url')).versionName, '1.2.5.1');
  }
  await assert.rejects(release.publish(await release.stage(13, 41, 48, '1.2.5.1.0')), /Invalid signed Android web update manifest/);
  assert.deepEqual(await release.current(), current);
});

test('the contact image is accepted only by compatible Android web bundles', async t => {
  const release = await fixture(t);
  const image = ['assets/qq-group.png'];
  await assert.rejects(release.publish(await release.stage(1, 66, 67, '2.1.3', image)), /contact QR image/);
  await assert.rejects(release.publish(await release.stage(2, 67, 67, '2.1.3', ['assets/other.png'])), /Invalid Android web archive contents/);
  await release.publish(await release.stage(3, 67, 67, '2.1.3', image));
  assert.match((await release.current()).link, /^releases\/3-/);
});

test('Android web publish accepts Folia assets and requires their source notice', async t => {
  const release = await fixture(t);
  const files = ['folia/index.html', 'folia/assets/style-ABC_123.js', 'folia/THIRD-PARTY-LICENSES.txt'];
  const withoutNotice = await release.stage(13, 49, 49, '1.2.5.2', files);
  await assert.rejects(release.publish(withoutNotice), /Invalid Android web archive contents/);
  const withNotice = [...files, 'open-source.html', 'AGPL-3.0.txt'];
  const withLegacyShell = await release.stage(14, 48, 49, '1.2.5.2', withNotice);
  await assert.rejects(release.publish(withLegacyShell), /requires an APK with support for Folia assets/);
  const withUnexpectedAsset = await release.stage(14, 49, 49, '1.2.5.2', [...withNotice, 'folia/assets/unexpected/page.html']);
  await assert.rejects(release.publish(withUnexpectedAsset), /Invalid Android web archive contents/);
  await release.publish(await release.stage(15, 49, 49, '1.2.5.2', withNotice));
  assert.match((await release.current()).link, /^releases\/15-/);
});
