import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const adapter = join(root, 'vendor/folia');
const cache = join(root, 'output/folia-build');
const output = join(root, 'public/folia');
const upstreamArchive = join(cache, 'folia-upstream.tar.gz');
const manifest = join(cache, 'manifest.json');
const lock = join(cache, 'build.lock');
const adapterFiles = ['TONGPIN-UPSTREAM.json', 'index.html', 'tongpin-renderer.tsx', 'tongpin.vite.config.mjs', 'tongpin.css'];
const visualizerPatches = [
  {
    patch: 'tempera-background.patch',
    files: ['tempera/VisualizerTempera.tsx', 'tempera/createTemperaPixiRuntime.ts', 'tempera/temperaSceneBuilder.ts'],
  },
  {
    patch: 'sonnet-background.patch',
    files: ['sonnet/VisualizerSonnet.tsx', 'sonnet/createSonnetPixiRuntime.ts', 'sonnet/sonnetShotFrame.ts', 'sonnet/sonnetSceneBuilder.ts'],
  },
  {
    patch: 'lumiere-transparent-text.patch',
    files: ['lumiere/createLumierePixiRuntime.ts'],
  },
  {
    patch: 'pendolo-transitions.patch',
    files: ['definition.ts', 'pendolo/VisualizerPendolo.tsx', 'pendolo/PendoloRotatingLine.tsx',
      'pendolo/PendoloActiveLyricSweep.tsx', 'pendolo/pendoloGeometry.ts'],
  },
  {
    patch: 'cadenza-word-bounds.patch',
    files: ['cadenza/VisualizerCadenza.tsx'],
  },
  {
    patch: 'cappella-motion.patch',
    files: ['cappella/CappellaBubbleParts.tsx', 'cappella/CappellaMessageRow.tsx',
      'cappella/VisualizerCappella.tsx', 'cappella/cappellaIntensity.ts'],
  },
  {
    patch: 'cappella-presentation.patch',
    files: ['definition.ts', 'cappella/VisualizerCappella.tsx', 'cappella/CappellaMessageRow.tsx'],
  },
  {
    patch: 'monet-embedded-lyrics.patch',
    files: ['definition.ts', 'monet/VisualizerMonet.tsx', 'monet/MonetLyricsRail.tsx'],
  },
  {
    patch: 'hanabi-lyric-collage.patch',
    files: ['definition.ts', 'hanabi/VisualizerHanabi.tsx', 'hanabi/createHanabiPixiRuntime.ts',
      'hanabi/hanabiSceneEntry.ts', 'hanabi/scene.ts'],
  },
  {
    patch: 'partita-safe-edges.patch',
    files: ['partita/VisualizerPartita.tsx', 'partita/PartitaChunk.tsx', 'partita/partitaLayout.ts'],
  },
  {
    patch: 'tilt-word-bounds.patch',
    files: ['tilt/VisualizerTilt.tsx'],
  },
].map(({ patch, files }) => ({ files, path: join(adapter, patch) }));
const upstream = JSON.parse(await readFile(join(adapter, 'TONGPIN-UPSTREAM.json'), 'utf8'));
const upstreamUrl = `https://codeload.github.com/chthollyphile/folia-major/tar.gz/${upstream.commit}`;
const fonts = {
  'files/noto-serif-sc-chinese-simplified-400-normal.woff2': '7dd5aea2df4644e916c2eb558bc8ed6ad6d8925c2c8e251fe68f7206da211696',
  'files/noto-serif-sc-chinese-simplified-500-normal.woff2': '9d33cebe088055160f26452f32e80c7dfce67c160310fdbd8a1b16e547e0811e',
  LICENSE: '18aabf190848725e2576eefb5c29ba06aac1029d02132252a7f312eac2e50cf3',
};
const fontRelease = '@fontsource/noto-serif-sc@5.2.9';

function run(file, args, cwd) {
  const result = spawnSync(file, args, { cwd, stdio: 'inherit', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} exited with status ${result.status}`);
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function filesUnder(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const path = join(directory, entry.name);
    const relative = `${prefix}${entry.name}`;
    return entry.isDirectory() ? filesUnder(path, `${relative}/`) : { name: relative, path };
  }));
  return files.flat().sort((left, right) => left.name.localeCompare(right.name, 'en'));
}

const input = createHash('sha256');
for (const file of [fileURLToPath(import.meta.url), ...visualizerPatches.map(patch => patch.path), ...adapterFiles.map(name => join(adapter, name))]) {
  input.update(await readFile(file));
}
const buildKey = input.digest('hex');

async function outputManifest(directory) {
  const files = await filesUnder(directory);
  const hashes = await Promise.all(files.map(async file => [file.name, await hashFile(file.path)]));
  return JSON.stringify({ buildKey, files: Object.fromEntries(hashes) });
}

async function cached() {
  try {
    return await readFile(manifest, 'utf8') === await outputManifest(output)
      && await hashFile(upstreamArchive) === upstream.archiveSha256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function acquireLock() {
  for (let i = 0; i < 300; i++) {
    try {
      await mkdir(lock);
      await writeFile(join(lock, 'owner'), String(process.pid));
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const owner = Number(await readFile(join(lock, 'owner'), 'utf8').catch(() => ''));
    if (owner > 0) {
      try { process.kill(owner, 0); }
      catch (error) {
        if (error.code === 'ESRCH') await rm(lock, { force: true, recursive: true });
      }
    }
    await setTimeout(1000);
  }
  throw new Error(`Timed out waiting for ${lock}`);
}

async function getPinnedFile(url, digest, destination, workspace) {
  const existing = await hashFile(destination).catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (existing === digest) return;
  const download = join(workspace, 'download');
  run('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '180', '--output', download, url], root);
  const downloadedSha = await hashFile(download);
  if (downloadedSha !== digest) throw new Error(`Asset digest mismatch for ${url}: ${downloadedSha}`);
  await rename(download, destination);
}

async function flattenStrokeNotices(build) {
  const source = join(build, 'licenses/nebbia-strokes');
  const translateNotice = text => text
    .replaceAll('licenses/nebbia-strokes/ARPHICPL.TXT', 'nebbia-ARPHICPL.txt')
    .replaceAll('and COPYING.txt', 'and nebbia-COPYING.txt');
  for (const name of ['NOTICE.txt', 'COPYING.txt', 'ARPHICPL.TXT']) {
    const target = join(build, `nebbia-${name.replace(/\.txt$/i, '.txt')}`);
    if (name === 'NOTICE.txt') {
      await writeFile(target, translateNotice(await readFile(join(source, name), 'utf8')));
    } else {
      await cp(join(source, name), target);
    }
  }
  const strokes = join(build, 'nebbia-strokes.json');
  await writeFile(strokes, translateNotice(await readFile(strokes, 'utf8')));
  await rm(source, { recursive: true });
  await rm(join(build, 'licenses'), { recursive: true });
}

function patchVisualizers(source) {
  // Refresh these files so a cached source tree can use a newer patch.
  const prefix = `folia-major-${upstream.commit}/src/components/visualizer`;
  const files = [...new Set(visualizerPatches.flatMap(patch => patch.files))];
  run('tar', ['-xzf', upstreamArchive, '--strip-components=1', ...files.map(file => `${prefix}/${file}`)], source);
  for (const { path } of visualizerPatches) {
    run('patch', ['-f', '-F', '0', '-p1', '-i', path], source);
  }
}

async function buildRenderer(workspace) {
  await getPinnedFile(upstreamUrl, upstream.archiveSha256, upstreamArchive, workspace);
  const source = join(cache, `source-${upstream.commit}`);
  const sourceTemp = join(workspace, 'source');
  const installed = join(source, 'node_modules/.tongpin-ready');
  const dependencyKey = JSON.stringify({ node: process.versions.node, platform: process.platform, arch: process.arch });
  if (await readFile(installed, 'utf8').catch(() => '') !== dependencyKey) {
    await mkdir(sourceTemp);
    run('tar', ['-xzf', upstreamArchive, '--strip-components=1', '-C', sourceTemp], root);
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], sourceTemp);
    await writeFile(join(sourceTemp, 'node_modules/.tongpin-ready'), dependencyKey);
    await rm(source, { force: true, recursive: true });
    await rename(sourceTemp, source);
  }
  patchVisualizers(source);
  await Promise.all(adapterFiles.map(file => cp(join(adapter, file), join(source, file))));
  const stylesheet = join(source, 'src/index.css');
  // Preserve Folia's bundled font and typography while serving every renderer asset from 同频.
  const originalCss = await readFile(stylesheet, 'utf8');
  const localCss = originalCss.replaceAll(`https://cdn.jsdmirror.cn/npm/${fontRelease}/files/`, './tongpin-fonts/');
  if (localCss !== originalCss) await writeFile(stylesheet, localCss);
  const localFonts = join(source, 'src/tongpin-fonts');
  await mkdir(localFonts, { recursive: true });
  for (const [file, digest] of Object.entries(fonts)) {
    const filename = file.split('/').at(-1);
    await getPinnedFile(`https://cdn.jsdelivr.net/npm/${fontRelease}/${file}`, digest, join(localFonts, filename), workspace);
  }
  const dist = join(workspace, 'dist');
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'tongpin.vite.config.mjs', '--outDir', dist, '--emptyOutDir'], source);
  await flattenStrokeNotices(dist);
  await cp(join(localFonts, 'LICENSE'), join(dist, 'NOTO-SERIF-SC-LICENSE.txt'));
  const index = await readFile(join(dist, 'index.html'), 'utf8');
  if (!index.includes('./assets/')) throw new Error('Folia build did not produce the relative renderer entry');
  const result = await outputManifest(dist);
  const previous = join(workspace, 'previous');
  const movedPrevious = await rename(output, previous).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  try {
    await rename(dist, output);
  } catch (error) {
    if (movedPrevious) await rename(previous, output);
    throw error;
  }
  await writeFile(manifest, result);
  console.log(`Built Folia ${upstream.version} in public/folia`);
}

await mkdir(cache, { recursive: true });
if (!(await cached())) {
  await acquireLock();
  let workspace;
  try {
    if (!(await cached())) {
      workspace = await mkdtemp(join(cache, 'work-'));
      await buildRenderer(workspace);
    }
  } finally {
    if (workspace) await rm(workspace, { force: true, recursive: true });
    await rm(lock, { force: true, recursive: true });
  }
}
