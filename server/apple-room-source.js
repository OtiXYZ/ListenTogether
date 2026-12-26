import { sameRecording } from '../public/song-versions.js';
import { kugouStreamURL } from '../public/catalog-sources.js';
import { kugouCandidate } from './kugou.js';
import { ProviderError, validateAudioUrl } from './music-providers.js';
import { createPublicCandidateCache } from './recommendations.js';

const names = { netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗音乐' };

function compareSources(a, b) {
  const first = a.quality || {};
  const second = b.quality || {};
  if (Boolean(first.lossless) !== Boolean(second.lossless)) return first.lossless ? -1 : 1;
  if (first.lossless) {
    const tiers = { jymaster: 3, hires: 2, lossless: 1 };
    return (tiers[second.level] || 1) - (tiers[first.level] || 1)
      || (second.bitDepth || 0) - (first.bitDepth || 0)
      || (second.sampleRate || 0) - (first.sampleRate || 0);
  }
  return (second.bitrate || 0) - (first.bitrate || 0);
}

export function createAppleRoomResolver({ searchTracks, normalizeTrack, now }) {
  // Only the public search rows can be reused across listeners. Every playback
  // grant below is checked separately using the requesting listener's session.
  const catalogs = Object.fromEntries(Object.keys(names).map(key => [key, createPublicCandidateCache(now)]));

  return async (current, { preferred, signal, resolve, allowKugou = false, exclude = [] }) => {
    const supported = allowKugou ? Object.keys(names) : ['netease', 'qq'];
    const platforms = supported.filter(key => !exclude.includes(key));
    if (!platforms.length || exclude.length !== supported.length - platforms.length
        || (preferred !== 'auto' && !platforms.includes(preferred))) {
      throw new ProviderError('INVALID_AUDIO_SOURCE', '请选择有效的本机音源。', 400);
    }
    // Leave time for the final account and room checks before the client timeout.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8500)]);
    const preferredDeadline = preferred === 'auto' ? deadline : AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    const query = [...`${current.title} ${current.artist}`].slice(0, 80).join('');
    // Start independent public lookups. A manual choice can start playing
    // without waiting for a slow unrelated catalog or probing its grants.
    const rows = new Map(platforms.map(platform => [platform, catalogs[platform](query, async searchSignal => {
      const result = await searchTracks(query, { platform, limit: 16, signal: searchSignal });
      return result.tracks.map(normalizeTrack).filter(track => track?.platform === platform);
    })]));

    const valid = grant => grant?.kind === 'full' && !grant.preview && (grant.expiresAt == null || grant.expiresAt > now());
    let kugouError;
    async function bestFor(platform) {
      const budget = platform === preferred ? preferredDeadline : deadline;
      const candidates = (await rows.get(platform)).filter(track => sameRecording(current, track)
          && Math.abs(track.duration - current.duration) <= 3
          && (platform !== 'kugou' || kugouCandidate(track, { account: true })))
        .sort((a, b) => Number(b.album === current.album) - Number(a.album === current.album)
          || Math.abs(a.duration - current.duration) - Math.abs(b.duration - current.duration));
      // A reissue may have different permissions. Bound work for popular songs
      // with many duplicate catalogue entries.
      const playable = [];
      for (const track of candidates.slice(0, 2)) {
        if (budget.aborted) break;
        try {
          const grant = await resolve(track, budget);
          if (budget.aborted || !valid(grant)) continue;
          const kugou = platform === 'kugou';
          if (kugou && (grant.source !== 'kugou' || grant.trackId !== track.id || Object.hasOwn(grant, 'mediaPath'))) continue;
          const url = kugou ? kugouStreamURL(grant.url, { account: grant.accountSource === true, lossless: grant.accountSource === true
            && grant.quality?.format === 'flac' && grant.quality.lossless === true }) : validateAudioUrl(grant.url, platform);
          if (!url) continue;
          playable.push({
            kind: 'full', url, expiresAt: grant.expiresAt,
            ...(kugou && { source: 'kugou', trackId: current.id, accountSource: grant.accountSource === true }),
            quality: grant.quality, requestedQuality: grant.requestedQuality,
            qualityLimited: grant.qualityLimited, fallbackReason: grant.fallbackReason,
            ...(Number.isFinite(grant.loudnessGainDb) ? { loudnessGainDb: grant.loudnessGainDb } : {}),
            resolvedPlatform: platform, resolvedTrackId: track.id,
          });
        } catch (error) {
          if (platform === 'kugou' && error?.code?.startsWith('KUGOU_')) {
            kugouError = error;
            if (error.code === 'KUGOU_LOGIN_EXPIRED') return;
            break;
          }
          if (error?.code === 'RESOLVE_AUTH_CHANGED' || error?.name === 'MusicAccountError') throw error;
          // A missing grant or a failure on one service need not block another.
        }
      }
      return playable.filter(valid).sort(compareSources)[0];
    }

    let source = preferred === 'auto' ? null : await bestFor(preferred);
    if (!source) {
      const results = await Promise.all(platforms.filter(key => key !== preferred).map(bestFor));
      source = results.filter(valid).sort(compareSources)[0];
    }
    if (signal.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    if (!valid(source)) {
      if (deadline.aborted) throw new ProviderError('RESOLVER_TIMEOUT', '音乐平台响应超时，请稍后重试。', 504);
      if (kugouError) throw kugouError;
      throw new ProviderError('AUDIO_UNAVAILABLE', '暂未找到可完整播放的同一录音，请检查音乐账号授权或更换版本。');
    }
    const selected = names[source.resolvedPlatform];
    let sourceReason = `已按你的选择使用${selected}`;
    if (preferred === 'auto') sourceReason = `已自动选择${selected}的可用音源`;
    else if (source.resolvedPlatform !== preferred) sourceReason = `${names[preferred]}暂无可用的完整音源，已改用${selected}`;
    return { ...source, sourceReason };
  };
}
