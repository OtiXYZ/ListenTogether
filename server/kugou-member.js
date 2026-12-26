import { kugouStreamURL } from '../public/catalog-sources.js';
import { ProviderError } from './music-providers.js';
import { kugouCandidate } from './kugou.js';

const unavailable = () => new ProviderError('AUDIO_UNAVAILABLE', '当前酷狗账号未取得可播放的完整版本，可尝试其他音质或查找同版。', 422);
const partial = row => ['preview','trial','is_trial','free_part','is_free_part','is_preview','hash_offset','en_url','en_hash','en_ekey',
  'is_encrypted','fail_process'].some(key => row[key] && row[key] !== '0');

// Accept only an explicit full grant for this recording. No media download,
// decryption, privilege overrides or reuse of another listener's session.
function grant(response, track, requestedQuality, now) {
  const data = response?.data && !Array.isArray(response.data) ? response.data : response;
  if (!data || Number(response.status) !== 1 || Number(response.error_code ?? response.errcode ?? 0) !== 0
    || Number(data.errcode ?? data.error_code ?? 0) !== 0 || (data.status != null && Number(data.status) !== 1)
    || partial(response) || partial(data) || data.trans_param?.hash_offset) throw unavailable();
  const hash = String(data.hash || '').toUpperCase();
  const original = String(data.req_hash || data.request_hash || '').toUpperCase();
  const mix = String(data.album_audio_id ?? data.mixsongid ?? data.mixsong_id ?? '');
  const size = Number(data.fileSize ?? data.file_size ?? data.filesize);
  const length = Number(data.timeLength ?? data.time_length ?? data.timelength ?? data.duration);
  const duration = length > track.duration * 100 ? length / 1000 : length;
  if (!/^[0-9A-F]{32}$/.test(hash) || (original && original !== track.sourceId) || (mix && mix !== track.kugouMixId)
      || (hash !== track.sourceId && (original !== track.sourceId || mix !== track.kugouMixId))
      || !Number.isSafeInteger(size) || size <= 0 || size >= 2 ** 31 || (hash === track.sourceId && size !== track.kugouFileSize)
      || !(duration > 0) || Math.abs(duration - track.duration) > 3) throw unavailable();
  const format = String(data.extName || data.extname || data.ext_name || '').toLowerCase();
  const lossless = format === 'flac';
  const urls = Array.isArray(data.url) ? data.url : [data.url];
  const url = urls.find(value => kugouStreamURL(value, { lossless }) && value.endsWith('.' + format));
  if (!url || !['flac','mp3'].includes(format)) throw unavailable();
  const kbps = Number(data.bitRate ?? data.bitrate ?? data.bit_rate);
  const average = size * 8 / duration / 1000;
  const bitrate = kbps > 0 && Math.abs(kbps - average) < kbps * 0.2 ? Math.round(kbps * 1000) : undefined;
  const level = lossless ? 'lossless' : bitrate >= 256000 ? 'high' : 'standard';
  const qualityLimited = requestedQuality === 'hires' || (requestedQuality === 'lossless' && !lossless)
    || (requestedQuality === 'high' && level === 'standard');
  const quality = { level, format, lossless, label: lossless ? '酷狗无损' : level === 'high' ? '酷狗高品质' : '酷狗音乐', ...(bitrate && { bitrate }) };
  return { source: 'kugou', accountSource: true, kind: 'full', trackId: track.id, url, quality, expiresAt: now() + 60000,
    requestedQuality, qualityLimited, ...(qualityLimited && { fallbackReason: '本次酷狗授权未返回所选音质，已使用可用的完整版本。' }) };
}

export async function resolveKugouMember(track, { callKugou, account, quality, signal, now = Date.now }) {
  if (!account || !kugouCandidate(track, { account: true }) || !Number.isSafeInteger(Number(track.kugouMixId))
      || (track.albumId && !Number.isSafeInteger(Number(track.albumId)))) throw unavailable();
  const levels = quality === 'standard' ? ['128'] : quality === 'high' ? ['320','128'] : ['flac','320','128'];
  for (const level of levels) {
    try {
      const result = await callKugou('song_url', { hash: track.sourceId, album_audio_id: track.kugouMixId, album_id: track.albumId || 0,
        quality: level, free_part: false }, { signal, account });
      return grant(result, track, quality, now);
    } catch (error) {
      if (signal?.aborted || ![422,502].includes(error?.status)) throw error;
    }
  }
  throw unavailable();
}
