import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetEaseLoginSdk, isDeviceToken, isCaptchaValidate } from '../public/netease-login-sdk.js';

const captchaId = '0123456789abcdef0123456789abcdef';
const host = { getBoundingClientRect: () => ({ width: 232 }) };

test('device SDK calls getToken freshly without manufacturing missing results', async () => {
  let calls = 0;
  let config;
  const sdk = createNetEaseLoginSdk({ globalObject: { createNEFingerprint: value => {
    config = value;
    return { getToken: async () => ({ token: `official-sdk-test-result-${++calls}` }) };
  } } });
  assert.equal(await sdk.getDeviceToken(), 'official-sdk-test-result-1');
  assert.equal(await sdk.getDeviceToken(), 'official-sdk-test-result-2');
  assert.deepEqual(config, { appId: '9d0ef7e0905d422cba1ecf7e73d77e67', timeout: 6000 });
  for (const token of ['', 'short', 'a'.repeat(8193), 'a'.repeat(16) + ' ', 'a'.repeat(16) + '\n']) assert.equal(isDeviceToken(token), false);
  const invalid = createNetEaseLoginSdk({ globalObject: { createNEFingerprint: () => ({ getToken: async () => ({}) }) } });
  await assert.rejects(invalid.getDeviceToken(), error => error.code === 'NETEASE_DEVICE_TOKEN_INVALID' && error.localSdkError);
});

test('SDK loading uses only its fixed official script and reports blocked/unsupported environments without fallback', async () => {
  const requested = [];
  const sdk = createNetEaseLoginSdk({ globalObject: {}, loadScript: async url => { requested.push(url); throw new Error('raw internal error must not escape'); } });
  await assert.rejects(sdk.getDeviceToken(), error => error.code === 'NETEASE_SDK_UNAVAILABLE' && !error.message.includes('raw internal'));
  assert.deepEqual(requested, ['https://st.music.163.com/device/signature/create/deviceid.js']);
});

test('only onVerify validate completes a user-opened official popup; width fits a 320px viewport', async () => {
  let config;
  let popped = 0;
  let destroyed = 0;
  const sdk = createNetEaseLoginSdk({ globalObject: { innerWidth: 320, initNECaptcha: (value, ready) => {
    config = value;
    ready({ popUp: () => ++popped, destroy: () => ++destroyed });
  } } });
  const pending = sdk.runChallenge({ captchaId, element: host });
  assert.equal(popped, 1);
  assert.equal(config.mode, 'popup');
  assert.equal(config.captchaId, captchaId);
  assert.equal(config.element, host);
  assert.ok(Number.parseInt(config.width, 10) <= 232);
  config.onVerify(null, { validate: 'human-callback-test-validate' });
  assert.equal(await pending, 'human-callback-test-validate');
  assert.equal(destroyed, 1);
  assert.equal(isCaptchaValidate('not allowed whitespace'), false);
  assert.equal(isCaptchaValidate('a'.repeat(2049)), false);
  await assert.rejects(sdk.runChallenge({ captchaId: 'not-a-platform-captcha-id', element: host }), error => error.code === 'NETEASE_CHALLENGE_UNAVAILABLE');
});

test('popup runtime errors and cancellation clean up and ignore late onVerify callbacks', async () => {
  for (const mode of ['error', 'abort']) {
    let config;
    let destroyed = 0;
    const controller = new AbortController();
    const sdk = createNetEaseLoginSdk({ globalObject: { initNECaptcha: (value, ready) => { config = value; ready({ popUp() {}, destroy: () => ++destroyed }); } } });
    const pending = sdk.runChallenge({ captchaId, element: host, signal: controller.signal });
    if (mode === 'error') config.onError({ secret: 'raw-private-vendor-error' }); else controller.abort();
    await assert.rejects(pending, error => mode === 'abort' ? error.name === 'AbortError' : error.code === 'NETEASE_CHALLENGE_UNAVAILABLE' && !error.message.includes('raw-private'));
    config.onVerify(null, { validate: 'late-callback-must-be-ignored' });
    assert.equal(destroyed, 1);
  }
});
