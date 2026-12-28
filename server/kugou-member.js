import { kugouStreamURL } from '../public/catalog-sources.js';
import { ProviderError } from './music-providers.js';
import { kugouCandidate, kugouPartial, matchesKugouMix } from './kugou.js';

const unavailable = () => new ProviderError('AUDIO_UNAVAILABLE', '当前酷狗账号未取得可播放的完整版本，可尝试其他音质或查找同版。', 422);
export function kugouProviderError(code) {
  switch (code) {
    case 'KUGOU_VERIFICATION_REQUIRED': return new ProviderError(code, '请在酷狗音乐 App 完成安全验证，稍后再试。', 409);
    case 'KUGOU_PLAY_LIMIT_REACHED': return new ProviderError(code, '酷狗播放次数已达上限，请稍后再试。', 409);
    case 'KUGOU_LOGIN_EXPIRED': return new ProviderError(code, '酷狗登录已失效，请重新扫码。', 410);
    case 'AUDIO_UNAVAILABLE': return unavailable();
    default: return new ProviderError('KUGOU_UNAVAILABLE', '酷狗暂时没有返回有效数据，请稍后重试。', 502);
  }
}

// A custom provider can return the raw envelope instead of the Node worker's
// typed errors. A verification challenge or account limit covers all tiers.
function checkGrantStatus(response, data) {
  const codes = [response?.errcode, response?.error_code, data?.errcode, data?.error_code];
  if (response?.ssaCode || data?.ssaCode || codes.some(code => [20028, 34139, '20028', '34139'].includes(code))) {
    throw kugouProviderError('KUGOU_VERIFICATION_REQUIRED');
  }
  if (codes.some(code => [20017, 20018, '20017', '20018'].includes(code))) throw kugouProviderError('KUGOU_LOGIN_EXPIRED');
  if (codes.some(code => code === 20030 || code === '20030')) throw kugouProviderError('KUGOU_PLAY_LIMIT_REACHED');
  if ([response?.status, data?.status].some(value => [2, 3, '2', '3'].includes(value))) throw unavailable();
  if (![1, '1'].includes(response?.status) || (data?.status != null && ![1, '1'].includes(data.status))
      || codes.some(code => code != null && ![0, '0'].includes(code))) throw kugouProviderError();
}

// Accept only an explicit full grant for this recording. No media download,
// decryption, privilege overrides or reuse of another listener's session.
function grant(response, track, requestedQuality, now) {
  const data = response?.data && !Array.isArray(response.data) ? response.data : response;
  checkGrantStatus(response, data);
  if (kugouPartial(response) || kugouPartial(data)) throw unavailable();
  const hash = typeof data.hash === 'string' ? data.hash.toUpperCase() : '';
  const originals = [data.req_hash, data.request_hash, data.std_hash].filter(value => value != null && value !== '');
  const size = Number(data.fileSize ?? data.file_size ?? data.filesize);
  const length = Number(data.timeLength ?? data.time_length ?? data.timelength ?? data.duration);
  const duration = length > track.duration * 100 ? length / 1000 : length;
  if (!/^[0-9A-F]{32}$/.test(hash) || originals.some(value => typeof value !== 'string' || value.toUpperCase() !== track.sourceId)
      || !matchesKugouMix(data, track.kugouMixId, hash !== track.sourceId) || (hash !== track.sourceId && !originals.length)
      || !Number.isSafeInteger(size) || size <= 0 || size >= 2 ** 31 || (hash === track.sourceId && size !== track.kugouFileSize)
      || !(duration > 0) || Math.abs(duration - track.duration) > 3) throw unavailable();
  const format = String(data.extName || data.extname || data.ext_name || '').toLowerCase();
  const lossless = format === 'flac';
  // The mobile SDK sometimes advertises HTTP on these TLS-enabled hosts.
  // Upgrade the scheme before validation. Never request or forward plaintext.
  const urls = [data.url, data.backupUrl].flat().filter(value => typeof value === 'string');
  const url = urls.map(value => value.replace(/^http:(?=\/\/(?:fsandroid|fsmobile\.tx)\.kugou\.com\/)/, 'https:'))
    .find(value => kugouStreamURL(value, { lossless, account: true }) && value.endsWith('.' + format));
  if (!url || !['flac','mp3'].includes(format)) throw unavailable();
  const rate = Number(data.bitRate ?? data.bitrate ?? data.bit_rate);
  const kbps = rate > 10000 ? rate / 1000 : rate;
  const average = size * 8 / duration / 1000;
  const bitrate = kbps > 0 && Math.abs(kbps - average) < kbps * 0.2 ? Math.round(kbps * 1000) : undefined;
  const level = lossless ? 'lossless' : bitrate >= 256000 ? 'high' : 'standard';
  const qualityLimited = requestedQuality === 'hires' || (['auto', 'lossless'].includes(requestedQuality) && !lossless)
    || (requestedQuality === 'high' && level === 'standard');
  const quality = { level, format, lossless, label: lossless ? '酷狗无损' : level === 'high' ? '酷狗高品质' : '酷狗音乐', ...(bitrate && { bitrate }) };
  return { source: 'kugou', accountSource: true, kind: 'full', trackId: track.id, url, quality, expiresAt: now() + 60000,
    requestedQuality, qualityLimited, ...(qualityLimited && { fallbackReason: '本次酷狗授权未返回所选音质，已使用可用的完整版本。' }) };
}

export async function resolveKugouMember(track, { callKugou, account, quality, signal, now = Date.now }) {
  if (!account || !kugouCandidate(track, { account: true }) || !Number.isSafeInteger(Number(track.kugouMixId))
      || (track.albumId && !Number.isSafeInteger(Number(track.albumId)))) throw unavailable();
  const levels = quality === 'standard' ? ['128'] : quality === 'high' ? ['320','128'] : ['flac','320','128'];
  let fallback;
  for (const level of levels) {
    if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    try {
      const result = await callKugou('song_url', { hash: track.sourceId, album_audio_id: track.kugouMixId, album_id: track.albumId || 0,
        quality: level, free_part: false }, { signal, account });
      if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
      const source = grant(result, track, quality, now);
      // A FLAC request can silently return the standard file. Keep that grant
      // while checking the remaining higher MP3 tier, never request 128 twice.
      if (source.quality.lossless || source.quality.level === 'high') return source;
      if (!fallback || (source.quality.bitrate || 0) > (fallback.quality.bitrate || 0)) fallback = source;
      if (level !== 'flac') break;
    } catch (error) {
      if (fallback && !signal?.aborted && error?.code === 'AUDIO_UNAVAILABLE' && error.status === 422) break;
      if (signal?.aborted || error?.code !== 'AUDIO_UNAVAILABLE' || error.status !== 422) throw error;
    }
  }
  if (fallback && fallback.expiresAt > now()) return fallback;
  throw unavailable();
}
