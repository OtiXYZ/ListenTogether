#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [candidatePath, previousPath, outputPath, notes = '', ...extra] = process.argv.slice(2);
if (!candidatePath || !previousPath || !outputPath || extra.length || notes.length > 600) {
  throw new Error('Usage: node scripts/prepare-android-update.mjs CANDIDATE.apk PUBLISHED.apk OUTPUT_DIRECTORY [NOTES]');
}

const packageName = 'xyz.otisuki.tongpin';
const siteHost = 'music-direct.otisuki.xyz';
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk');
const buildTools = join(sdk, 'build-tools/36.0.0');
const tool = (name, ...args) => execFileSync(join(buildTools, name), args, {
  encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function inspect(apk, destination) {
  const info = await lstat(apk);
  if (!info.isFile() || info.size < 1 || info.size > 64 * 1024 * 1024) throw new Error('Expected a regular APK no larger than 64 MiB');
  const bytes = await readFile(apk);
  if (bytes.length !== info.size) throw new Error('APK changed during preparation');
  await writeFile(destination, bytes, { mode: 0o600, flag: 'wx' });
  const badging = tool('aapt', 'dump', 'badging', destination);
  const match = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'([^\r\n]*)/m.exec(badging);
  const minSdk = Number(/^sdkVersion:'(\d+)'/m.exec(badging)?.[1]);
  if (!match || match[1] !== packageName || /\bsplit=/.test(match[4]) || !Number.isInteger(minSdk) || minSdk < 28 || minSdk > 1_000) {
    throw new Error('APK package, split, or minimum Android version is incompatible');
  }
  const versionCode = Number(match[2]);
  const versionName = match[3];
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_147_483_647
      || !/^[0-9]{1,5}(?:\.[0-9]{1,5}){2,3}$/.test(versionName)) throw new Error('Invalid APK version');
  const verified = tool('apksigner', 'verify', '--verbose', '--print-certs', destination);
  const signer = /^Signer #1 certificate SHA-256 digest: ([a-f0-9]{64})\r?$/m.exec(verified)?.[1];
  if (!signer || !/^Number of signers: 1\r?$/m.test(verified)) throw new Error('Expected one verified APK signer');
  return { bytes, versionCode, versionName, minSdk, signer };
}

const temporary = await mkdtemp(join(tmpdir(), 'tongpin-apk-prepare-'));
try {
  const candidateFile = join(temporary, 'candidate.apk');
  const candidate = await inspect(candidatePath, candidateFile);
  const previous = await inspect(previousPath, join(temporary, 'previous.apk'));
  if (candidate.signer !== previous.signer) throw new Error('Signing certificate differs from the published APK');
  if (candidate.versionCode <= previous.versionCode) throw new Error('The update must increase versionCode');
  const xml = tool('aapt', 'dump', 'xmltree', candidateFile, 'AndroidManifest.xml');
  if (!/android:name\([^)]*\)="xyz\.otisuki\.tongpin\.SITE_HOST"[^\n]*\n\s*A: android:value\([^)]*\)="music-direct\.otisuki\.xyz"/.test(xml)) {
    throw new Error('Build the published Android channel with -PtongpinDirect=true');
  }
  const digest = sha256(candidate.bytes);
  const apk = `Tongpin-Android-${candidate.versionCode}-${digest.slice(0, 16)}.apk`;
  const manifest = {
    schema: 1, packageName, siteHost,
    versionCode: candidate.versionCode, versionName: candidate.versionName, minSdk: candidate.minSdk,
    apk, size: candidate.bytes.length, sha256: digest, notes,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const directory = resolve(outputPath);
  await mkdir(directory, { mode: 0o755 });
  await writeFile(join(directory, apk), candidate.bytes, { flag: 'wx', mode: 0o644 });
  await writeFile(join(directory, 'android-update.json'), manifestBytes, { flag: 'wx', mode: 0o644 });
  console.log(JSON.stringify({
    directory, ...manifest, manifestSha256: sha256(manifestBytes), previousSha256: sha256(previous.bytes),
    previousVersionCode: previous.versionCode, signerSha256: candidate.signer,
  }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
