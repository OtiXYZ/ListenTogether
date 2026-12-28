#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isBuiltin } from 'node:module';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { TONGPIN_VERSION } from '../public/mobile-shell.js';
import { createArchive } from './package-archive.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const options = {};
for (let index = 0; index < args.length; index++) {
  if (!['--out', '--name'].includes(args[index]) || !args[index + 1]) throw new Error('Usage: node scripts/package-selfhost.mjs [--out directory] [--name release-name]');
  options[args[index].slice(2)] = args[++index];
}
const output = resolve(options.out || join(root, 'output/selfhost'));
const name = options.name || `listentogether-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`;
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) || name === '.' || name === '..') throw new Error('Invalid release name');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw new Error('Node.js >=22.13.0 is required; use a supported LTS release.');
const inventory = [];
const sensitive = value => value.split('/').some(part => part.startsWith('.') || /^(?:node_modules|credentials?|secrets?|music-accounts)$/i.test(part))
  || /\.(?:env|sqlite(?:-wal|-shm)?|db|pem|key|enc|log|map)$/i.test(value);
const publicExtensions = new Set(['.html', '.js', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff', '.woff2', '.json', '.txt', '.wasm', '.apk']);
const publicArchives = new Set([
  'public/netease-browser-bridge.zip', 'public/listentogether-source.tar.gz',
  `public/app-downloads/Tongpin-${TONGPIN_VERSION}-Mac-arm64.dmg`,
  `public/app-downloads/Tongpin-${TONGPIN_VERSION}-Windows-x64.exe`,
]);
const webEntry = 'public/music.html';
const iosWebRelease = 'public/ios-web-release.json';
const stage = await mkdtemp(join(tmpdir(), 'listentogether-package-'));
const packageRoot = join(stage, name);

async function regularFile(path) {
  const absolute = resolve(root, path);
  if (!absolute.startsWith(`${root}${sep}`) || sensitive(path)) throw new Error(`Disallowed runtime path: ${path}`);
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(absolute) !== absolute) throw new Error(`Runtime files must be regular, without symlink components: ${path}`);
  return readFile(absolute);
}

async function add(path, generated) {
  const bytes = generated === undefined ? await regularFile(path) : Buffer.from(generated);
  const destination = join(packageRoot, path);
  await mkdir(dirname(destination), { recursive: true, mode: 0o755 });
  await writeFile(destination, bytes, { mode: 0o644, flag: 'wx' });
  inventory.push({ path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  return bytes.toString('utf8');
}

async function browserBundle() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['public/app.js'],
    outfile: 'app.js',
    bundle: true,
    splitting: false,
    write: false,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    legalComments: 'inline',
    metafile: true,
    logLevel: 'silent',
    banner: { js: '/* Bundled browser UI. QR renderer license: vendor/qrcode.LICENSE.txt. */' },
  });
  if (result.outputFiles.length !== 1) throw new Error('The browser UI must be a single self-contained ESM bundle');
  const outputs = Object.values(result.metafile.outputs);
  if (outputs.some(output => output.imports.length)) throw new Error('Browser bundle still has separate or external module dependencies');
  const bytes = Buffer.from(result.outputFiles[0].contents);
  if (!bytes.toString('utf8').includes('import.meta.url')) throw new Error('Browser bundle must preserve import.meta.url for its application mount path');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const filename = `app.${sha256.slice(0, 16)}.js`;
  await add(`public/${filename}`, bytes);
  return { entry: `public/${filename}`, filename, sha256 };
}

async function publicFiles(directory = 'public') {
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (sensitive(path)) continue;
    if (entry.isSymbolicLink()) throw new Error(`Refusing public symlink: ${path}`);
    if (path === webEntry) continue;
    if (entry.isDirectory()) await publicFiles(path);
    else if (entry.isFile() && (publicExtensions.has(extname(entry.name).toLowerCase()) || publicArchives.has(path))) await add(path);
    else throw new Error(`Review unsupported public asset before packaging: ${path}`);
  }
}

async function addWebEntry(frontend) {
  const source = (await regularFile(webEntry)).toString('utf8');
  let replacements = 0;
  const html = source.replace(/(<script\b[^>]*\bsrc\s*=\s*)(["'])(?:\.\/|\/)?app\.js\2/g, (_, prefix, quote) => {
    ++replacements;
    return `${prefix}${quote}./${frontend.filename}${quote}`;
  });
  if (replacements !== 1) throw new Error('Expected exactly one app.js entry in public/music.html');
  if (!html.includes('</head>') || /\btongpin-web-revision\b/i.test(html)) {
    throw new Error('Expected a music page without generated web revision metadata');
  }

  // Standalone download archives can have different build timestamps for the same site.
  const assets = inventory.filter(({ path }) => path.startsWith('public/') && !publicArchives.has(path) && !path.endsWith('.apk'))
    .map(({ path, sha256 }) => `${path}\0${sha256}`).sort();
  const revision = createHash('sha256').update(JSON.stringify([html, assets])).digest('hex');
  const meta = `  <meta name="tongpin-web-revision" content="${revision}">\n`;
  await add(webEntry, html.replace('</head>', `${meta}</head>`));
  await add(iosWebRelease, `${JSON.stringify({ schemaVersion: 1, revision })}\n`);
}

const visited = new Set();
const enhancedEntry = 'server/netease-enhanced-protocol.js';
const enhancedPackage = 'node_modules/@neteasecloudmusicapienhanced/api';
const bodianEntry = 'server/bodian-node.js';
async function addKugouWorker(playlistEntry) {
  const tools = 'tools/kugou-cloud';
  const sdk = join(root, tools, 'node_modules/kugoumusicapi/package.json');
  const installed = await lstat(sdk).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!installed) {
    console.warn('未安装可选的酷狗组件。已保留独立入口，可在 tools/kugou-cloud 中执行 npm ci 启用。');
    return add(playlistEntry);
  }
  const result = await build({
    absWorkingDir: root, entryPoints: [playlistEntry], outfile: playlistEntry,
    platform: 'node', format: 'cjs', target: 'node22', bundle: true, write: false,
    legalComments: 'inline', metafile: true, preserveSymlinks: true,
    plugins: [{
      // debug's optional terminal color probe would resolve outside the
      // connector's lockfile. The reader has no stdout or stderr.
      name: 'kugou-headless',
      setup(plugin) {
        plugin.onResolve({ filter: /^supports-color$/ }, () => ({ path: 'supports-color', namespace: 'headless' }));
        plugin.onLoad({ filter: /.*/, namespace: 'headless' }, () => ({ contents: 'module.exports = false;' }));
      },
    }],
  });
  if (result.outputFiles.length !== 1 || Object.values(result.metafile.outputs).some(output =>
    output.imports.some(item => !isBuiltin(item.path)))) {
    throw new Error('The Kugou playlist reader must load without npm dependencies');
  }

  // Collect notices only for packages in the isolated reader's actual graph.
  // Other SDK modules, local configuration and node_modules stay out of the archive.
  const lock = JSON.parse(await regularFile(tools + '/package-lock.json'));
  const packages = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input === playlistEntry || input === 'headless:supports-color') continue;
    const directory = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
    if (!directory?.startsWith(tools + '/') || !Object.hasOwn(lock.packages, directory.slice(tools.length + 1))) {
      throw new Error('Unpinned dependency in Kugou playlist reader: ' + input);
    }
    packages.add(directory);
  }
  const notices = [];
  for (const directory of [...packages].sort()) {
    const dependency = directory.slice(tools.length + 1);
    const files = (await readdir(join(root, directory))).filter(name => /^(licen[cs]e|notice)(\.(txt|md))?$/i.test(name)).sort();
    const notice = async name => {
      const path = join(root, directory, name);
      if (await realpath(path) !== path || !(await lstat(path)).isFile()) throw new Error('Invalid SDK notice: ' + path);
      return readFile(path, 'utf8');
    };
    const texts = await Promise.all(files.map(notice));
    if (!texts.length) {
      // agent-base and https-proxy-agent ship MIT notices inside README.md.
      const text = (await notice('README.md')).match(/\(The MIT License\)[\s\S]+$/)?.[0];
      if (!text) throw new Error('Missing SDK license: ' + directory);
      texts.push(text);
    }
    notices.push(`${dependency.split('node_modules/').at(-1)}@${lock.packages[dependency].version}\n\n${texts.join('\n')}`);
  }
  await add(playlistEntry, result.outputFiles[0].contents);
  await add(playlistEntry.replace(/\.cjs$/, '.NOTICES.txt'), notices.join('\n\n'));
}

async function bodianBundle() {
  // Leave local modules in the normal dependency walk. In particular, the
  // bundled adapter must use the same ProviderError class as the rest of the API.
  const external = ['./search-helpers.js', './bodian.js'];
  const result = await build({
    absWorkingDir: root, entryPoints: [bodianEntry], outfile: bodianEntry,
    bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22',
    metafile: true, preserveSymlinks: true, external,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  if (result.outputFiles.length !== 1 || Object.values(result.metafile.outputs).some(output =>
    output.imports.some(item => !isBuiltin(item.path) && !external.includes(item.path)))) {
    throw new Error('The Bodian search adapter must load without npm dependencies');
  }
  return result.outputFiles[0].contents;
}

async function enhancedBundle() {
  const result = await build({
    absWorkingDir: root, entryPoints: [enhancedEntry], bundle: true, write: false,
    platform: 'node', format: 'esm', target: 'node22', metafile: true,
    // Keep esbuild's module labels relative when a worktree links node_modules elsewhere.
    preserveSymlinks: true,
    banner: { js: "import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url'; import { dirname } from 'node:path'; const require = createRequire(import.meta.url); const __dirname = dirname(fileURLToPath(import.meta.url));" },
    plugins: [{
      name: 'netease-enhanced-supported-endpoints',
      setup(plugin) {
        // The URL handler loads these even for ordinary playback. Settings and
        // account credentials come exclusively from Tongpin's own transport.
        plugin.onResolve({ filter: /^(dotenv|@neteasecloudmusicapienhanced\/unblockmusic-utils)$/ }, args => ({ path: args.path, namespace: 'disabled' }));
        plugin.onLoad({ filter: /.*/, namespace: 'disabled' }, args => ({
          contents: args.path === 'dotenv' ? 'exports.config = () => ({})' : 'exports.matchID = () => { throw new Error("Alternate music sources are disabled") }',
        }));
      },
    }],
  });
  if (result.outputFiles.length !== 1 || Object.values(result.metafile.outputs).some(output => output.imports.some(item => !isBuiltin(item.path)))) {
    throw new Error('The NetEase protocol bundle must load without npm dependencies');
  }
  await add(enhancedEntry, result.outputFiles[0].contents);
  await add('server/netease-enhanced.LICENSE.txt', await readFile(join(root, enhancedPackage, 'LICENSE')));
  await add('data/china_ip_ranges.txt', await readFile(join(root, enhancedPackage, 'data/china_ip_ranges.txt')));
}

async function serverModule(path) {
  if (visited.has(path)) return;
  const shared = path.startsWith('public/') && inventory.some(file => file.path === path);
  if ((!path.startsWith('server/') && !shared) || extname(path) !== '.js') throw new Error(`Unexpected server dependency: ${path}`);
  visited.add(path);
  if (path === enhancedEntry) return enhancedBundle();
  const bundle = path === bodianEntry ? await bodianBundle() : undefined;
  const source = shared ? (await regularFile(path)).toString('utf8') : await add(path, bundle);
  const imports = [
    ...[...source.matchAll(/^\s*(?:import|export)\s+(?:[^'";\n]*(?:\n[^'";]*)?\s+from\s*)?['"]([^'"]+)['"]/gm)].map(match => match[1]),
    ...[...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(match => match[1]),
  ];
  for (const dependency of imports) {
    if (dependency.startsWith('node:')) continue;
    if (!dependency.startsWith('.')) throw new Error(`Self-host runtime unexpectedly needs an npm dependency: ${dependency}`);
    const dependencyPath = relative(root, resolve(root, dirname(path), dependency)).split(sep).join('/');
    await serverModule(dependencyPath);
  }
}

try {
  await mkdir(packageRoot, { mode: 0o755 });
  await import('./build-folia.mjs');
  const { catalogSupportFiles, bodianNotices } = await import('./package-source.mjs');
  const frontend = await browserBundle();
  await publicFiles();
  await addWebEntry(frontend);
  await add('LICENSE');
  await serverModule('server/local-server.js');
  for (const path of catalogSupportFiles) {
    if (path.endsWith('.cjs') && path.startsWith('tools/kugou-cloud/')) await addKugouWorker(path);
    else await add(path);
  }
  for (const [path, notice] of bodianNotices) await add(path, await readFile(join(root, 'node_modules', notice)));
  for (const entry of await readdir(join(root, 'drizzle'), { withFileTypes: true })) {
    if (entry.name.endsWith('.sql')) await add(`drizzle/${entry.name}`);
  }
  if (!inventory.some(file => /^drizzle\/[^/]+\.sql$/.test(file.path))) throw new Error('No SQL migrations found');
  await add('package.json', `${JSON.stringify({ name: 'listentogether-selfhost', private: true, type: 'module', engines: { node: '>=22.13.0' }, scripts: { start: 'node server/local-server.js' } }, null, 2)}\n`);
  await mkdir(output, { recursive: true, mode: 0o700 });
  const archive = join(output, `${name}.tar.gz`);
  for (const path of [archive, `${archive}.sha256`, join(output, `${name}.manifest.json`)]) {
    try { await lstat(path); throw new Error(`Refusing to overwrite ${path}`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const temporaryArchive = join(stage, 'release.tar.gz');
  createArchive(temporaryArchive, stage, name);
  const members = execFileSync('tar', ['-tzf', temporaryArchive], { encoding: 'utf8' }).trim().split('\n');
  if (members.some(path => path.split('/').some(part => part.startsWith('._')))) throw new Error('Archive contains unexpected macOS metadata');
  const archiveBytes = await readFile(temporaryArchive);
  const sha256 = createHash('sha256').update(archiveBytes).digest('hex');
  await writeFile(archive, archiveBytes, { flag: 'wx', mode: 0o644 });
  await writeFile(`${archive}.sha256`, `${sha256}  ${basename(archive)}\n`, { flag: 'wx', mode: 0o644 });
  inventory.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  await writeFile(join(output, `${name}.manifest.json`), `${JSON.stringify({ name, node: '>=22.13.0', frontend: { entry: frontend.entry, sha256: frontend.sha256 }, files: inventory }, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  console.log(JSON.stringify({ archive, sha256, frontend: { entry: frontend.entry, sha256: frontend.sha256 }, files: inventory.length, bytes: archiveBytes.length }));
} finally {
  await rm(stage, { recursive: true, force: true });
}
