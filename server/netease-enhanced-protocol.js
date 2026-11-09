// Use the package's endpoint handlers with Tongpin's own per-session transport.
import neteaseCrypto from '@neteasecloudmusicapienhanced/api/util/crypto.js';

export { default as loginQrKey } from '@neteasecloudmusicapienhanced/api/module/login_qr_key.js';
export { default as loginQrCheck } from '@neteasecloudmusicapienhanced/api/module/login_qr_check.js';
export { default as userAccount } from '@neteasecloudmusicapienhanced/api/module/user_account.js';
export { default as songUrlV1 } from '@neteasecloudmusicapienhanced/api/module/song_url_v1.js';
export { default as vipInfo } from '@neteasecloudmusicapienhanced/api/module/vip_info.js';
export const neteaseWeapi = neteaseCrypto.weapi;
