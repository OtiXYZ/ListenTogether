import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArchive } from './package-archive.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const rootPath = await realpath(root);
const output = join(root, 'public/listentogether-source.tar.gz');
// Only ship the connector's source and its pinned install inputs. A local
// installation may also hold private session data and an entire node_modules.
const cloudTools = ['package.json', 'package-lock.json', 'connect.mjs', 'files.mjs', 'reader.mjs', 'playlist.cjs', 'account.cjs', 'sdk.cjs']
  .map(name => `tools/kugou-cloud/${name}`);
export const catalogSupportFiles = [
  ...cloudTools, 'server/vendor/kugou-search.LICENSE.txt', 'server/vendor/kugou-search.NOTICE.txt',
];
// The self-host SDK bundle includes these four npm packages. Keep the original
// notices in both archives, outside node_modules and outside public assets.
export const bodianNotices = new Map([
  ['server/vendor/bodian-music-api.LICENSE.txt', 'bodian-music-api/LICENSE'],
  ['server/vendor/bodian-music-api.NOTICE.txt', 'bodian-music-api/NOTICE'],
  ['server/vendor/qrcode.LICENSE.txt', 'qrcode/license'],
  ['server/vendor/dijkstrajs.LICENSE.txt', 'dijkstrajs/LICENSE.md'],
  ['server/vendor/pngjs.LICENSE.txt', 'pngjs/LICENSE'],
]);
const modulesPath = await realpath(join(root, 'node_modules'));
const addedSources = [
  'public/assets/qq-group.png',
  'public/assets/tongpin-icon.png', 'public/assets/tongpin-touch.png', 'public/assets/tongpin-mark.svg',
  'mobile/android/app/src/main/res/drawable-xxxhdpi/ic_tongpin_art.png',
  'mobile/harmony/entry/src/main/resources/base/media/tongpin_mark.svg',
  'mobile/ios/Tongpin/Assets.xcassets/AppIcon.appiconset/AppIcon-Tinted.png',
  'mobile/ios/Tongpin/Assets.xcassets/TongpinBrand.imageset/Contents.json',
  'mobile/ios/Tongpin/Assets.xcassets/TongpinBrand.imageset/TongpinBrand.png',
  'mobile/ios/Tongpin/Assets.xcassets/TongpinBrand.imageset/TongpinBrand@2x.png',
  'mobile/ios/Tongpin/Assets.xcassets/TongpinBrand.imageset/TongpinBrand@3x.png',
  ...catalogSupportFiles, ...bodianNotices.keys(),
  'tests/kugou-account-api.test.js', 'tests/kugou-cloud.test.js',
  'tests/kugou-connect.test.js', 'tests/kugou-discovery.test.js',
  'tests/kugou-library-client.test.js', 'tests/kugou-login.test.js',
  'tests/kugou-lyrics.test.js', 'tests/kugou-native-api.test.js',
  'tests/kugou-player.test.js', 'tests/kugou-playback-device.test.js', 'tests/kugou-playlist-api.test.js',
  'tests/kugou-playlist-client.test.js', 'tests/kugou-playlist-node.test.js',
  'tests/kugou-playlist.test.js', 'tests/kugou-room-sharing.test.js', 'tests/kugou.test.js',
  'public/catalog-sources.js', 'server/bodian-node.js', 'server/bodian.js', 'server/kugou-cloud.js',
  'server/kugou-library.js', 'server/kugou-member.js', 'server/kugou-sdk-node.js', 'server/kugou-login.js',
  'server/kugou-discovery.js', 'server/kugou-lyrics.js', 'public/kugou-library.js', 'public/kugou-library.css', 'public/kugou-lrc.js',
  'server/kugou-playlist.js', 'server/kugou-playlist-node.js',
  'server/kugou.js', 'server/vendor/kugou-search.js', 'server/catalog-library.js', 'server/search-helpers.js',
  'LICENSE', 'public/AGPL-3.0.txt', 'public/folia-lyrics.js', 'public/open-source.html',
  'scripts/build-folia.mjs', 'scripts/package-archive.mjs', 'scripts/package-source.mjs', 'scripts/preview.mjs', 'scripts/live-preview.mjs',
  'vendor/folia/TONGPIN-UPSTREAM.json', 'vendor/folia/index.html', 'vendor/folia/cadenza-word-bounds.patch',
  'vendor/folia/cappella-motion.patch', 'vendor/folia/cappella-presentation.patch',
  'vendor/folia/hanabi-lyric-collage.patch',
  'vendor/folia/lumiere-transparent-text.patch', 'vendor/folia/monet-embedded-lyrics.patch',
  'vendor/folia/partita-safe-edges.patch',
  'vendor/folia/pendolo-transitions.patch',
  'vendor/folia/sonnet-background.patch', 'vendor/folia/tempera-background.patch',
  'vendor/folia/tilt-word-bounds.patch',
  'vendor/folia/tongpin-renderer.tsx',
  'vendor/folia/tongpin.vite.config.mjs', 'vendor/folia/tongpin.css',
];
const manifestName = 'SOURCE-FILES.json';
const tracked = await readFile(join(root, manifestName), 'utf8').then(JSON.parse, error => {
  if (error.code !== 'ENOENT') throw error;
  // During resource replacements, the index can still list removed Android drawables.
  const listed = (...args) => execFileSync('git', ['ls-files', '-z', ...args], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  const removedDrawables = new Set(listed('--deleted', '--', 'mobile/android/app/src/main/res/drawable*/ic_tongpin*.xml'));
  return listed().filter(file => !removedDrawables.has(file));
});
const excluded = /(?:^|\/)(?:\.local|\.git|node_modules|__pycache__|credentials?|secrets?|music-accounts)(?:\/|$)|\.(?:pem|key|p8|p12|pfx|jks|keystore|sqlite[\w-]*|db|log|apk|m4a|mp3|ogg|wav|flac|mp4|webm)(?:$|\/)/i;
const sensitiveContents = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{36,}|\bsk-[A-Za-z0-9_-]{30,}/;
const sourcePaths = [...new Set([...tracked, ...addedSources])].sort();
const archiveBase = 'listentogether-source';
const temp = await mkdtemp(join(tmpdir(), 'listentogether-source-'));

try {
  const included = [];
  for (const path of sourcePaths) {
    if (excluded.test(path) || /(^|\/)\.env(?:\.|$)/.test(path) || path.startsWith('public/folia/')
      || path === 'public/listentogether-source.tar.gz' || path.startsWith('.openai/')) continue;
    if (path.startsWith('tools/kugou-cloud/') && !cloudTools.includes(path)) continue;
    const notice = bodianNotices.get(path);
    const input = notice ? join(root, 'node_modules', notice) : resolve(root, path);
    const expected = notice ? join(modulesPath, notice) : join(rootPath, path);
    if (!input.startsWith(`${resolve(root)}${sep}`) || path.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error(`Refusing invalid source path: ${path}`);
    }
    const info = await lstat(input);
    if (!info.isFile() || await realpath(input) !== expected) throw new Error(`Refusing non-regular source path: ${path}`);
    const bytes = await readFile(input);
    // Permit text fixtures with deliberately invalid key-shaped values, while keeping real key files out.
    if (!path.startsWith('tests/') && sensitiveContents.test(bytes.toString('utf8'))) {
      throw new Error(`Review potential secret in source path: ${path}`);
    }
    const destination = join(temp, archiveBase, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes, { mode: info.mode & 0o111 ? 0o755 : 0o644, flag: 'wx' });
    included.push(path);
  }
  await writeFile(join(temp, archiveBase, manifestName), `${JSON.stringify(included, null, 2)}\n`);
  const archive = join(temp, `${archiveBase}.tar.gz`);
  createArchive(archive, temp, archiveBase);
  const stagedOutput = `${output}.${process.pid}.next`;
  try {
    await writeFile(stagedOutput, await readFile(archive), { flag: 'wx', mode: 0o644 });
    await rename(stagedOutput, output);
  } finally {
    await rm(stagedOutput, { force: true });
  }
} finally {
  await rm(temp, { force: true, recursive: true });
}
