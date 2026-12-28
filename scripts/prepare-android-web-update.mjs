#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const hosts = ['otisuki.xyz', 'music-direct.otisuki.xyz'];
const maxArchive = 16 * 1024 * 1024;
const maxFiles = 256;
const maxFile = 8 * 1024 * 1024;
const maxTotal = 32 * 1024 * 1024;
const filename = '[A-Za-z0-9][A-Za-z0-9_-]*(?:\\.[A-Za-z0-9_-]+)*';
const foliaRootAsset = `folia/${filename}\\.(?:js|css|json|txt)`;
const foliaChunk = `folia/assets/${filename}\\.(?:js|css|json|txt|svg|png|jpe?g|webp|woff2?|wasm)`;
const playbackPreview = `playback-previews/${filename}\\.webp`;
const permitted = new RegExp(`^(?:music\\.html|open-source\\.html|AGPL-3\\.0\\.txt|${filename}\\.(?:js|css)|assets/${filename}\\.svg|vendor/qrcode\\.(?:js|LICENSE\\.txt)|folia/index\\.html|${foliaRootAsset}|${foliaChunk}|${playbackPreview})$`);
const directories = new Set(['assets', 'vendor', 'folia', 'folia/assets', 'playback-previews']);
const required = ['music.html', 'app.js', 'styles.css', 'android-safe-area.css', 'vendor/qrcode.js'];
const requiredFolia = ['folia/index.html', 'folia/THIRD-PARTY-LICENSES.txt', 'open-source.html', 'AGPL-3.0.txt'];
// Published APKs through code 48 reject Folia's renderer paths during archive verification.
const lastLegacyApkCode = 48;
// APKs through 60 require these bundled filenames in every OTA archive.
// The retired player has no page or behavior, including in the compatibility files.
const retiredLocalPlayerAssets = new Map([
  ['offline-entry.js', 'export {};\n'],
  ['offline-library.js', 'export {};\n'],
  ['offline-library.css', '/* Retired local music stylesheet. */\n'],
]);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const [sourceArg, outputArg, revisionArg, versionName, minArg, maxArg, notes = ''] = process.argv.slice(2);
const positiveCode = value => /^[1-9]\d{0,9}$/.test(value ?? '') && Number(value) <= 2_147_483_647;
if (!sourceArg || !outputArg || ![revisionArg, minArg, maxArg].every(positiveCode) || Number(minArg) > Number(maxArg)
    || !/^[0-9]{1,5}(?:\.[0-9]{1,5}){2,3}$/.test(versionName ?? '') || notes.length > 600 || process.argv.length > 9) {
  throw new Error('Usage: node scripts/prepare-android-web-update.mjs <tongpin-web assets dir> <output dir> <web revision> <version name> <min APK code> <max APK code> [notes]');
}
const source = resolve(sourceArg);
const output = resolve(outputArg);
const keyPath = resolve(process.env.TONGPIN_WEB_UPDATE_SIGNING_KEY || join(root, '.local/android-web-update-signing.pem'));
const keyInfo = await lstat(keyPath);
if (!keyInfo.isFile() || (keyInfo.mode & 0o077) !== 0) throw new Error('Signing key must be a private regular file');
const key = createPrivateKey(await readFile(keyPath));
const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
const pinned = (await readFile(join(root, 'mobile/android/web-update-public-key.txt'), 'utf8')).trim();
if (key.asymmetricKeyType !== 'rsa' || publicKey !== pinned) throw new Error('Signing key differs from the Android pin');

async function inventory() {
  const entries = [];
  async function walk(directory = '') {
    for (const item of await readdir(join(source, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${item.name}` : item.name;
      // Large offline fonts and their notices belong to the APK, outside the web archive.
      if (path === 'fonts' && item.isDirectory()) continue;
      // Older APKs fetch this image from the web origin and reject PNGs in assets/.
      if (path === 'assets/qq-group.png' && item.isFile()) {
        if (Number(minArg) > 66) entries.push(path);
      } else if (item.isDirectory() && directories.has(path)) await walk(path);
      else if (item.isFile() && path.length <= 128 && permitted.test(path)) entries.push(path);
      else throw new Error(`Unexpected web asset ${path}`);
    }
  }
  await walk();
  const hasFolia = entries.some(path => path.startsWith('folia/'));
  if (hasFolia && Number(minArg) <= lastLegacyApkCode) {
    throw new Error('A web bundle containing Folia requires an APK with support for Folia assets');
  }
  if (entries.length > maxFiles || required.some(path => !entries.includes(path))
      || (hasFolia && requiredFolia.some(path => !entries.includes(path)))) {
    throw new Error('Unexpected or missing Android web assets');
  }
  return entries.sort();
}

const stage = await mkdtemp(join(tmpdir(), 'tongpin-web-update-'));
let createdOutput = false;
try {
  const entries = await inventory();
  const compatibilityFiles = new Map(
    Number(minArg) <= 60 ? [...retiredLocalPlayerAssets].filter(([path]) => !entries.includes(path)) : [],
  );
  entries.push(...compatibilityFiles.keys());
  entries.sort();
  if (entries.length > maxFiles) throw new Error('Unexpected number of Android web assets');
  const stagedAssets = join(stage, 'web');
  let total = 0;
  for (const path of entries) {
    let bytes;
    if (compatibilityFiles.has(path)) {
      bytes = Buffer.from(compatibilityFiles.get(path));
    } else {
      const input = join(source, path);
      const stat = await lstat(input);
      if (!stat.isFile() || stat.size < 1 || stat.size > maxFile || total + stat.size > maxTotal) throw new Error(`Invalid web asset size ${path}`);
      bytes = await readFile(input);
      if (bytes.length !== stat.size) throw new Error(`Web asset changed while packaging ${path}`);
    }
    if (total + bytes.length > maxTotal) throw new Error(`Android web archive exceeds the expanded size limit at ${path}`);
    if (path === 'music.html' && (!bytes.includes('data-tongpin-android') || !bytes.includes('src="./app.js"'))) {
      throw new Error('Build the Android web assets with Gradle before packaging');
    }
    total += bytes.length;
    const staged = join(stagedAssets, path);
    await mkdir(dirname(staged), { recursive: true });
    await writeFile(staged, bytes, { mode: 0o644 });
    await utimes(staged, 946684800, 946684800);
  }
  const zip = join(stage, 'web.zip');
  execFileSync('zip', ['-q', '-X', '-9', zip, ...entries], { cwd: stagedAssets, env: { ...process.env, TZ: 'UTC' } });
  const archiveBytes = await readFile(zip);
  if (!archiveBytes.length || archiveBytes.length > maxArchive) throw new Error('Android web bundle exceeds the download size limit');
  const digest = sha256(archiveBytes);
  const archive = `Tongpin-Web-${revisionArg}-${digest.slice(0, 16)}.zip`;
  const manifests = Object.fromEntries(hosts.map(siteHost => {
    const payload = Buffer.from(JSON.stringify({
      schema: 1, webRevision: Number(revisionArg), versionName, minAppVersionCode: Number(minArg), maxAppVersionCode: Number(maxArg),
      siteHost, archive, size: archiveBytes.length, sha256: digest, notes,
    }));
    const signature = sign('sha256', payload, key).toString('base64url');
    return [siteHost, `${JSON.stringify({ payload: payload.toString('base64url'), signature })}\n`];
  }));
  await mkdir(output, { mode: 0o700 });
  createdOutput = true;
  await writeFile(join(output, archive), archiveBytes, { mode: 0o644, flag: 'wx' });
  await writeFile(join(output, 'public-key.txt'), `${publicKey}\n`, { mode: 0o644, flag: 'wx' });
  for (const [host, manifest] of Object.entries(manifests)) {
    await mkdir(join(output, host));
    await writeFile(join(output, host, 'manifest.json'), manifest, { mode: 0o644, flag: 'wx' });
  }
  console.log(JSON.stringify({ directory: output, webRevision: Number(revisionArg), versionName, archive, size: archiveBytes.length, sha256: digest, files: entries.length }));
} catch (error) {
  if (createdOutput) await rm(output, { recursive: true, force: true });
  throw error;
} finally {
  await rm(stage, { recursive: true, force: true });
}
