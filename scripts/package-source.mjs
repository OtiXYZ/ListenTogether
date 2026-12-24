import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArchive } from './package-archive.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const rootPath = await realpath(root);
const output = join(root, 'public/listentogether-source.tar.gz');
const addedSources = [
  'LICENSE', 'public/AGPL-3.0.txt', 'public/folia-lyrics.js', 'public/open-source.html',
  'scripts/build-folia.mjs', 'scripts/package-archive.mjs', 'scripts/package-source.mjs',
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
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
});
const excluded = /(?:^|\/)(?:\.local|\.git|node_modules|__pycache__|credentials?|secrets?|music-accounts)(?:\/|$)|\.(?:pem|key|p12|pfx|jks|keystore|sqlite[\w-]*|db|log|apk|m4a|mp3|ogg|wav|flac|mp4|webm)(?:$|\/)/i;
const sensitiveContents = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{36,}|\bsk-[A-Za-z0-9_-]{30,}/;
const sourcePaths = [...new Set([...tracked, ...addedSources])].sort();
const archiveBase = 'listentogether-source';
const temp = await mkdtemp(join(tmpdir(), 'listentogether-source-'));

try {
  const included = [];
  for (const path of sourcePaths) {
    if (excluded.test(path) || /(^|\/)\.env(?:\.|$)/.test(path) || path.startsWith('public/folia/')
      || path === 'public/listentogether-source.tar.gz' || path.startsWith('.openai/')) continue;
    const input = resolve(root, path);
    const expected = join(rootPath, path);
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
