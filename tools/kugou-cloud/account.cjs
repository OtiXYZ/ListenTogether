'use strict';

// Isolated, one-shot adapter. Never import the SDK server (it loads .env),
// accept a URL from the caller, or forward SDK errors, cookies or profiles.
const { randomBytes } = require('node:crypto');
const endpoints = new Map([
  ['/v2/qrcode', 'https://login-user.kugou.com'],
  ['/v2/get_userinfo_qrcode', 'https://login-user.kugou.com'],
  ['/v3/get_my_info', 'https://gateway.kugou.com'],
  ['/v1/get_union_vip', 'https://kugouvip.kugou.com'],
  ['/risk/v3/r_register_dev', 'https://userservice.kugou.com'],
]);

function loadSDK() {
  const axios = require('axios');
  Object.assign(axios.defaults, { timeout: 5000, maxRedirects: 0, maxContentLength: 1 << 20, proxy: false });
  // Reject unexpected targets even if a future SDK revision changes its URLs.
  axios.interceptors.request.use(options => {
    if (!endpoints.has(options.url) || endpoints.get(options.url) !== options.baseURL
      || options.proxy !== false || options.maxRedirects !== 0) throw new Error();
    return options;
  });
  axios.interceptors.response.use(response => {
    if (response.headers['ssa-code']) throw new Error('KUGOU_VERIFICATION_REQUIRED');
    return response;
  });
  const { createRequest, calculateMid } = require('kugoumusicapi/util');
  const call = method => params => method({ ...params, timestamp: Date.now() }, createRequest);
  return {
    mid: () => String(calculateMid(randomBytes(16).toString('hex'))),
    register: call(require('kugoumusicapi/module/register_dev')),
    key: call(require('kugoumusicapi/module/login_qr_key')),
    qr: call(require('kugoumusicapi/module/login_qr_create')),
    poll: call(require('kugoumusicapi/module/login_qr_check')),
    detail: call(require('kugoumusicapi/module/user_detail')),
    vip: call(require('kugoumusicapi/module/user_vip_detail')),
  };
}

const failure = code => Object.assign(new Error(), { code });
async function data(call, params, retryEmptyRegistration = false) {
  let result;
  try { result = await call(params); }
  catch (error) { result = error; }
  const body = result?.body;
  const codes = [body?.error_code, body?.errcode].filter(value => value !== undefined);
  if (codes.some(value => [20017, 20018, '20017', '20018'].includes(value))) throw failure('KUGOU_LOGIN_EXPIRED');
  if (body?.msg?.message === 'KUGOU_VERIFICATION_REQUIRED' || body?.ssaCode || result?.headers?.['ssa-code']
    || codes.some(value => [20028, 34139, '20028', '34139'].includes(value))) {
    throw failure('KUGOU_LOGIN_VERIFICATION_REQUIRED');
  }
  // Some successful registration responses carry an empty array. Retry once
  // with the same session, never on a challenge, transport error or denial.
  if (retryEmptyRegistration && result?.status === 200 && body?.status === 1
      && codes.every(code => code === 0 || code === '0') && Array.isArray(body.data) && !body.data.length) {
    return data(call, params);
  }
  if (result?.status !== 200 || !body?.data || typeof body.data !== 'object' || Array.isArray(body.data)
    || codes.some(value => value !== 0 && value !== '0')
    || (body.status !== undefined && ![1, '1'].includes(body.status))) throw failure('KUGOU_LOGIN_UNAVAILABLE');
  return body.data;
}

function identity(data) {
  return {
    nickname: [data.nickname, data.nick_name, data.nickName].find(value => typeof value === 'string' && value.length <= 256),
    avatar: [data.pic, data.avatar, data.user_pic, data.userpic].find(value => typeof value === 'string' && value.length <= 512),
  };
}

function membership(data) {
  // busi_vip is a separate product. Only use an explicit main-site status.
  const info = data.main_vip ?? data.vipinfo ?? data;
  if ([1, '1', true].includes(info.is_vip)) return true;
  if ([0, '0', false].includes(info.is_vip)) return false;
  if (info.is_vip === undefined && [0, '0'].includes(info.vip_type)) return false;
  if (info.is_vip === undefined && [1, 2, 3, 4, 5, 6, '1', '2', '3', '4', '5', '6'].includes(info.vip_type)) return true;
}

async function run({ action, cookie, key }, sdk = loadSDK()) {
  if (action === 'register') {
    // Only enroll this session's Node client. Never send user credentials,
    // hardware identifiers or the SDK's default phone model and telemetry.
    const { dfid } = await data(sdk.register, {
      cookie: { KUGOU_API_MID: cookie.KUGOU_API_MID, KUGOU_API_DEV: cookie.KUGOU_API_DEV },
      brand: 'Tongpin', device: 'Node.js', manufacturer: 'Tongpin', imei: 'unknown', uuid: 'unknown',
      availableRamSize: -1, availableRomSize: -1, availableSDSize: -1, batteryLevel: -1, batteryStatus: -1,
    }, true);
    return { dfid };
  }
  if (action === 'create') {
    const device = { KUGOU_API_MID: sdk.mid(), KUGOU_API_DEV: randomBytes(5).toString('hex').toUpperCase() };
    const first = await data(sdk.key, { cookie: { ...device } });
    const key = first.qrcode ?? first.key;
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.~-]{1,256}$/.test(key)) throw new Error();
    const qr = await data(sdk.qr, { cookie: { ...device }, key });
    if (qr.url !== 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=' + key) throw new Error();
    return { key, device };
  }
  if (action === 'poll') {
    const result = await data(sdk.poll, { cookie, key });
    if (![0, 1, 2, 4, '0', '1', '2', '4'].includes(result.status)) throw new Error();
    const status = Number(result.status);
    if (status !== 4) return { status };
    const { userid, token } = result;
    return { status, userid, token, ...identity(result) };
  }
  if (action !== 'profile') throw new Error();
  const [detail, vip] = await Promise.allSettled([data(sdk.detail, { cookie: { ...cookie } }), data(sdk.vip, { cookie: { ...cookie } })]);
  for (const result of [detail, vip]) {
    if (result.status === 'rejected' && result.reason?.code === 'KUGOU_LOGIN_EXPIRED') throw result.reason;
    const id = result.value?.userid ?? result.value?.user_id;
    if (id !== undefined && String(id) !== cookie.userid) throw failure('KUGOU_LOGIN_EXPIRED');
  }
  if (detail.status === 'rejected') throw detail.reason;
  return { ...identity(detail.value), member: vip.status === 'fulfilled' ? membership(vip.value) : undefined };
}

if (process.send && require.main === module) {
  process.once('message', async message => {
    try { process.send({ data: await run(message) }); }
    catch (error) {
      const code = error?.code === 'MODULE_NOT_FOUND' ? 'KUGOU_SDK_MISSING'
        : ['KUGOU_LOGIN_EXPIRED', 'KUGOU_LOGIN_VERIFICATION_REQUIRED'].includes(error?.code)
          ? error.code : 'KUGOU_LOGIN_UNAVAILABLE';
      process.send({ code });
    }
  });
}
module.exports = { run };
