#!/usr/bin/env node
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.argv[2] || '');
if (!process.argv[2] || output === root || output === dirname(root)) throw new Error('Pass an iOS build output directory.');
const publicRoot = join(root, 'public');
const allowed = new Set(['music.html', 'lyrics-embed.html', 'open-source.html', 'AGPL-3.0.txt']);
const extensions = new Set(['.js', '.css']);
const nested = new Map([
  ['assets', new Set(['.svg', '.png'])],
  ['fonts', new Set(['.woff2', '.txt'])],
  ['playback-previews', new Set(['.webp'])],
  ['vendor', new Set(['.js', '.txt'])],
  ['folia', new Set(['.html', '.js', '.css', '.json', '.txt'])],
  ['folia/assets', new Set(['.js', '.css', '.json', '.txt', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.wasm'])],
]);

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const copy = async relative => {
  if (relative === 'local-app.js' || relative === 'local.css') return;
  const source = join(publicRoot, relative);
  const destination = join(output, relative);
  await mkdir(dirname(destination), { recursive: true });
  if (relative === 'music.html') {
    let html = await readFile(source, 'utf8');
    html = html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-tongpin-ios>');
    if (!html.includes('data-tongpin-ios')) throw new Error('Could not mark the bundled iOS document.');
    await writeFile(destination, html);
  } else {
    await copyFile(source, destination);
  }
};

for (const name of await readdir(publicRoot)) {
  const extension = extname(name);
  if (allowed.has(name) || extensions.has(extension)) await copy(name);
}
for (const [directory, accepted] of nested) {
  const absolute = join(publicRoot, directory);
  let entries;
  try { entries = await readdir(absolute, { withFileTypes: true }); } catch { continue; }
  for (const entry of entries) {
    if (entry.isFile() && accepted.has(extname(entry.name))) await copy(`${directory}/${entry.name}`);
  }
}
