import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const input = join(root, 'components/tongpin-glass/utilities.css');
const license = await readFile(join(root, 'public/liquid-glass.LICENSE.txt'), 'utf8');
const outputs = await Promise.all([
  build({
    absWorkingDir: root,
    entryPoints: ['components/tongpin-glass/index.tsx'],
    bundle: true,
    write: false,
    format: 'esm',
    target: ['es2022', 'safari17', 'chrome110'],
    jsx: 'automatic',
    minify: true,
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: `/*!\n${license.replaceAll('*/', '* /')}*/` },
  }).then(result => ['liquid-glass.bundle.js', result.outputFiles[0].contents]),
  postcss([tailwind({ base: root, optimize: true })])
    .process(await readFile(input, 'utf8'), { from: input, to: join(root, 'public/liquid-glass.utilities.css') })
    .then(result => ['liquid-glass.utilities.css', result.css]),
]);

for (const [name, bytes] of outputs) {
  const path = join(root, 'public', name);
  const temporary = join(root, 'public', `.${name}.${process.pid}.next`);
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}
