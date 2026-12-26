/** Resolve application-owned paths relative to this module, never the host site's root. */
export function createAppPaths(moduleURL) {
  const module = new URL(moduleURL);
  // Public modules are HTTP(S) in browsers. File imports are used by the Node test suite.
  const browserModule = module.protocol === 'https:' || module.protocol === 'http:';
  const origin = browserModule ? module.origin : 'http://localhost';
  const base = browserModule ? new URL('.', module).pathname : '/';

  const appPath = (path = '') => {
    const value = String(path);
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value) || value.includes('\\')) throw new TypeError('An application-relative path is required.');
    const rooted = value.startsWith(base) && base !== '/' ? value : `${base}${value.replace(/^\/+/, '').replace(/^\.\//, '')}`;
    const resolved = new URL(rooted, `${origin}/`);
    if (resolved.origin !== origin || !resolved.pathname.startsWith(base)) throw new TypeError('The path must stay inside this application.');
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  };
  return { base, appPath, appURL: path => new URL(appPath(path), `${origin}/`).href };
}

const paths = createAppPaths(import.meta.url);
export const APP_BASE = paths.base;
export const appPath = paths.appPath;
export const appURL = paths.appURL;

export const isBilibiliMediaURL = url => isScopedMediaURL(url, '/api/bilibili/media/');
export const isCatalogMediaURL = url => isScopedMediaURL(url, '/api/catalog/media/');

function isScopedMediaURL(url, path) {
  return url.origin === new URL(appURL()).origin && !url.search && !url.hash
    && url.pathname.startsWith(appPath(path))
    && /^[a-f0-9]{32}$/.test(url.pathname.slice(appPath(path).length));
}
