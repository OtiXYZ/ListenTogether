import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { commandPinyinPlugin } from './dev/pinyin/commandPinyinPlugin.mjs';
import { traditionalLocalePlugin } from './dev/i18n/traditionalLocalePlugin.mjs';
import { icuFoliaDataPlugin } from './dev/icuFolia/icuFoliaDataPlugin.mjs';
import { nebbiaStrokesPlugin } from './dev/nebbia/nebbiaStrokesPlugin.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const upstream = await readFile(path.join(root, 'TONGPIN-UPSTREAM.json'), 'utf8').then(JSON.parse);
const workerModules = new Set();

function rememberWorkerNotices() {
  return {
    name: 'tongpin-folia-worker-notices',
    generateBundle(_, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk') for (const id of file.moduleIds) workerModules.add(id);
      }
    },
  };
}

function packageDirectory(id) {
  if (id.startsWith('\0')) return null;
  const match = id.match(/^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/);
  return match?.[1] ?? null;
}

async function readDependencyNotice(directory) {
  const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  const names = (await readdir(directory)).filter(name => /^(?:licen[cs]e|notice|copying)(?:$|[-_.])/i.test(name)).sort();
  const parts = await Promise.all(names.map(async name => {
    const file = path.join(directory, name);
    return `${name}\n\n${await readFile(file, 'utf8')}`;
  }));
  const title = `${metadata.name} ${metadata.version}${typeof metadata.license === 'string' ? ` (${metadata.license})` : ''}`;
  return `${title}\n\n${parts.join('\n\n')}`;
}

// Include license and notice files for the npm packages represented in browser and worker chunks.
function notices() {
  return {
    name: 'tongpin-folia-notices',
    async generateBundle(_, bundle) {
      const modules = new Set(workerModules);
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk') for (const id of file.moduleIds) modules.add(id);
      }
      const dirs = [...new Set([...modules].map(packageDirectory).filter(Boolean))].sort();
      const originals = [
        'LICENSE',
        'src/components/visualizer/nebbia/nebbiaRaindrop.LICENSE.txt',
      ];
      const source = await Promise.all(originals.map(async file => `${file}\n\n${await readFile(path.join(root, file), 'utf8')}`));
      const installed = await Promise.all(dirs.map(readDependencyNotice));
      source.push('同频 modified the Pixi 8.21 renderer selection to reuse a compatible supplied WebGL2 context. See vendor/folia/tongpin.vite.config.mjs.');
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-LICENSES.txt', source: [...source, ...installed].join('\n\n-----\n\n') });
    },
  };
}

// Pixi 8.21 probes a separate stencil-capable WebGL1 canvas before using a supplied WebGL2 context.
// On some WebViews that probe fails and Pixi tries Canvas2D on the canvas already bound to WebGL2.
function pixiSuppliedWebGLContext() {
  return {
    name: 'tongpin-pixi-supplied-webgl-context',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/pixi.js/lib/rendering/renderers/autoDetectRenderer.mjs')) return;
      const condition = 'rendererType === "webgl" && isWebGLSupported(';
      const end = '      options.failIfMajorPerformanceCaveat ?? AbstractRenderer.defaultOptions.failIfMajorPerformanceCaveat\n    )) {';
      if (!code.includes(condition) || !code.includes(end)) throw new Error('Unexpected Pixi 8.21 renderer detector');
      return {
        code: code.replace(condition, 'rendererType === "webgl" && (canUseProvidedWebGL2(options) || isWebGLSupported(')
          .replace(end, end.replace(')) {', '))) {')) + `
function canUseProvidedWebGL2(options) {
  const gl = options.context;
  if (typeof WebGL2RenderingContext === "undefined" || !(gl instanceof WebGL2RenderingContext)
    || gl.canvas !== options.canvas || gl.isContextLost() || !gl.getContextAttributes()?.stencil) return false;
  const framebuffer = gl.createFramebuffer();
  const color = gl.createRenderbuffer();
  const stencil = gl.createRenderbuffer();
  if (!framebuffer || !color || !stencil) {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteRenderbuffer(color);
    gl.deleteRenderbuffer(stencil);
    return false;
  }
  const previousDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  const previousBuffer = gl.getParameter(gl.RENDERBUFFER_BINDING);
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 16, 16);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.bindRenderbuffer(gl.RENDERBUFFER, stencil);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, 16, 16);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, stencil);
    return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } finally {
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previousDraw);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
    gl.bindRenderbuffer(gl.RENDERBUFFER, previousBuffer);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteRenderbuffer(color);
    gl.deleteRenderbuffer(stencil);
  }
}
`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  root,
  base: './',
  publicDir: false,
  resolve: { alias: { '@': path.join(root, 'src') } },
  worker: { format: 'es', plugins: () => [rememberWorkerNotices()] },
  define: {
    __COMMIT_HASH__: JSON.stringify(upstream.commit.slice(0, 7)),
    __GIT_BRANCH__: JSON.stringify(upstream.version),
    __BUILD_REPO__: JSON.stringify('chthollyphile/folia-major'),
    __BUILD_COMMIT__: JSON.stringify(upstream.commit),
    __BUILD_KIND__: JSON.stringify('self-hosted'),
    __BUILD_HOST__: JSON.stringify(''),
    __APP_VERSION__: JSON.stringify(upstream.version.slice(1)),
    __APP_VERSION_LABEL__: JSON.stringify('Folia'),
    __APP_RELEASE_CHANNEL__: JSON.stringify('realeco'),
    __DOCKER_STACK_VERSION__: JSON.stringify(''),
  },
  plugins: [pixiSuppliedWebGLContext(), react(), commandPinyinPlugin(), traditionalLocalePlugin(), icuFoliaDataPlugin(), nebbiaStrokesPlugin(), notices()],
  build: {
    target: 'chrome120',
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'folia-icons', test: /[\\/]node_modules[\\/]lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/]/ },
            { name: 'folia-three', test: /[\\/]node_modules[\\/]three[\\/]/ },
            { name: 'folia-pixi', test: /[\\/]node_modules[\\/]pixi\.js[\\/]/ },
          ],
        },
      },
    },
  },
});
