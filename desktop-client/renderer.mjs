// Keep the Electron bridge out of the browser and mobile builds. Apply its
// integration changes to a private copy of the same revision of the web UI.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { build } from 'esbuild';

const client = import.meta.dirname;
const root = join(client, '..');
const source = join(root, 'public');
const digest = data => createHash('sha256').update(data).digest('hex');

export function stageRenderer(directory) {
  const target = relative(root, directory);
  if (!target.startsWith('desktop-client' + sep)) throw Error('Expected a desktop staging directory');
  mkdirSync(directory, { recursive: true });
  for (const file of readdirSync(source)) {
    if (/\.(js|css|html)$/.test(file) || file === 'vendor') {
      cpSync(join(source, file), join(directory, file), { recursive: true });
    }
  }
  execFileSync('git', ['apply', '--no-index', '--directory=' + target.split(sep).join('/'),
    join(client, 'renderer.patch')], { cwd: root });
  cpSync(join(client, 'lyrics-overlay.js'), join(directory, 'lyrics-overlay.js'));
}

export async function bundleRenderer(directory) {
  stageRenderer(directory);
  const { outputFiles } = await build({
    entryPoints: [join(directory, 'app.js')], bundle: true, target: 'es2022',
    format: 'esm', minify: true, charset: 'utf8', write: false, legalComments: 'inline',
  });
  if (outputFiles.length !== 1) throw Error('Expected one desktop renderer');
  const data = outputFiles[0].contents;
  const entry = 'app.' + digest(data).slice(0, 16) + '.js';
  writeFileSync(join(directory, entry), data);
  const assets = [entry, 'resonance.css', 'update-report.css', 'lyrics-page.css', 'lyrics-page.js',
    'desktop-lyrics.js', 'desktop-widget.css', 'desktop-widget.js'];
  const revision = digest(assets.map(file => digest(readFileSync(join(directory, file)))).join('\n'));
  const page = join(directory, 'music.html');
  const html = readFileSync(page, 'utf8');
  if (!html.includes('./app.js') || !html.includes('</head>')) throw Error('Missing player entry');
  writeFileSync(page, html.replace('./app.js', './' + entry)
    .replace('</head>', '<meta name="tongpin-web-revision" content="' + revision + '">\n</head>'));
}
