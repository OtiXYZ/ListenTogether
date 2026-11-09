import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Persistent local encryption key; public-key export is handled separately. */
export function loadBrowserBridgeKey(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let missing = false;
  try { lstatSync(path); } catch (error) { if (error.code === 'ENOENT') missing = true; else throw error; }
  if (missing) {
    try {
      writeFileSync(path, generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 })
        .privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 8192 || (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw Object.assign(new Error('Browser bridge encryption key is unavailable'), { code: 'BROWSER_BRIDGE_KEY_UNSAFE' });
  }
  const key = createPrivateKey(readFileSync(path));
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) {
    throw Object.assign(new Error('Browser bridge encryption key is unavailable'), { code: 'BROWSER_BRIDGE_KEY_INVALID' });
  }
  return key;
}
