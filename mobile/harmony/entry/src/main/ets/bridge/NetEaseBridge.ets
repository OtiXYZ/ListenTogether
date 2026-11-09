import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { KEY_ID, SERVER_PUBLIC_KEY_SPKI } from './ServerConfig';

export const SITE_ORIGIN: string = 'https://otisuki.xyz';
export const SITE_PATH: string = '/music/';
export const NETEASE_URL: string = 'https://music.163.com/';
const UUID: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COOKIE_VALUE: RegExp = /^[\x21-\x3A\x3C-\x7E]{1,4096}$/;
const encoder: util.TextEncoder = new util.TextEncoder();
const base64: util.Base64Helper = new util.Base64Helper();

export interface BridgeRequest {
  requestId: string;
  type: string;
  version: number;
  flowId: string;
  nonce: string;
  expiresAt: number;
  keyId: string;
}

export interface BridgeEnvelope {
  version: number;
  keyId: string;
  wrappedKey: string;
  iv: string;
  ciphertext: string;
}

interface PlainGrant {
  flowId: string;
  nonce: string;
  cookieValue: string;
}

interface GrantBinding {
  version: number;
  origin: string;
  path: string;
  platform: string;
  flowId: string;
}

export function parseRequest(message: string, now: number): BridgeRequest | null {
  if (message.length > 2048) {
    return null;
  }
  try {
    const request: BridgeRequest = JSON.parse(message) as BridgeRequest;
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
      Object.keys(request).sort().join(',') !== 'expiresAt,flowId,keyId,nonce,requestId,type,version') {
      return null;
    }
    if (request.type !== 'TONGPIN_NETEASE_CONNECT' || request.version !== 1 || request.keyId !== KEY_ID ||
      typeof request.requestId !== 'string' || !UUID.test(request.requestId) ||
      typeof request.flowId !== 'string' || !UUID.test(request.flowId) ||
      typeof request.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(request.nonce) ||
      !Number.isSafeInteger(request.expiresAt) || request.expiresAt <= now || request.expiresAt - now > 120000) {
      return null;
    }
    return request;
  } catch (_) {
    return null;
  }
}

// The provider WebView's private cookie jar returns a URL-scoped header.
// Extract one exact name and reject ambiguous or malformed values.
export function getMusicCookie(header: string): string {
  if (header.length > 65536) {
    return '';
  }
  let found: string = '';
  for (const field of header.split(';')) {
    const item: string = field.trim();
    if (!item.startsWith('MUSIC_U=')) {
      continue;
    }
    const value: string = item.slice('MUSIC_U='.length);
    if (found || !COOKIE_VALUE.test(value)) {
      return '';
    }
    found = value;
  }
  return found;
}

export async function sealGrant(request: BridgeRequest, cookie: string): Promise<BridgeEnvelope> {
  if (!COOKIE_VALUE.test(cookie)) {
    throw new Error('Invalid provider credential');
  }
  const grant: PlainGrant = { flowId: request.flowId, nonce: request.nonce, cookieValue: cookie };
  const binding: GrantBinding = {
    version: 1, origin: SITE_ORIGIN, path: SITE_PATH, platform: 'netease', flowId: request.flowId
  };
  const plain: Uint8Array = encoder.encodeInto(JSON.stringify(grant));
  let keyBytes: cryptoFramework.DataBlob | null = null;
  try {
    if (plain.length > 8192) {
      throw new Error('Provider credential too large');
    }
    const random = cryptoFramework.createRandom();
    keyBytes = await random.generateRandom(32);
    const iv: cryptoFramework.DataBlob = await random.generateRandom(12);
    const aesKey = await cryptoFramework.createSymKeyGenerator('AES256').convertKey(keyBytes);
    const gcm: cryptoFramework.GcmParamsSpec = {
      algName: 'GcmParamsSpec', iv: iv, aad: { data: encoder.encodeInto(JSON.stringify(binding)) },
      authTag: { data: new Uint8Array(16) }
    };
    const aes = cryptoFramework.createCipher('AES256|GCM');
    await aes.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, aesKey, gcm);
    const encrypted: cryptoFramework.DataBlob = await aes.doFinal({ data: plain });
    if (encrypted.data.length !== plain.length + 16) {
      throw new Error('Unexpected encrypted length');
    }
    const spki: cryptoFramework.DataBlob = { data: base64.decodeSync(SERVER_PUBLIC_KEY_SPKI) };
    const publicKey = (await cryptoFramework.createAsyKeyGenerator('RSA2048').convertKey(spki, null)).pubKey;
    const rsa = cryptoFramework.createCipher('RSA2048|PKCS1_OAEP|SHA256|MGF1_SHA256');
    await rsa.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, publicKey, null);
    const wrapped: cryptoFramework.DataBlob = await rsa.doFinal(keyBytes);
    return {
      version: 1, keyId: KEY_ID, wrappedKey: base64.encodeToStringSync(wrapped.data),
      iv: base64.encodeToStringSync(iv.data), ciphertext: base64.encodeToStringSync(encrypted.data)
    };
  } finally {
    plain.fill(0);
    keyBytes?.data.fill(0);
  }
}
