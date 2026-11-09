import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';

await mkdir(new URL('../public/vendor/', import.meta.url), { recursive: true });
await build({
  stdin: {
    contents: "import QRCode from 'qrcode/lib/browser.js'; export const toDataURL = (text, options) => QRCode.toDataURL(text, options); export default { toDataURL };",
    resolveDir: new URL('..', import.meta.url).pathname,
    sourcefile: 'local-qrcode-entry.js',
  },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2020', minify: true,
  outfile: new URL('../public/vendor/qrcode.js', import.meta.url).pathname,
  banner: { js: '/* Local QR renderer. qrcode 1.5.4 (MIT). Rebuild: node scripts/build-qrcode.mjs */' },
});
await copyFile(new URL('../node_modules/qrcode/license', import.meta.url), new URL('../public/vendor/qrcode.LICENSE.txt', import.meta.url));
