import { sameRecording } from '../public/song-versions.js';
import { ProviderError, validateAudioUrl } from './music-providers.js';
import { createPublicCandidateCache } from './recommendations.js';

const platforms = ['netease', 'qq'];
const names = { netease: '网易云', qq: 'QQ 音乐' };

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
  const catalogs = { netease: createPublicCandidateCache(now), qq: createPublicCandidateCache(now) };

  return async (current, { preferred, signal, resolve }) => {
    if (preferred !== 'auto' && !platforms.includes(preferred)) {
      throw new ProviderError('INVALID_AUDIO_SOURCE', '请选择自动、网易云或 QQ 音乐。', 400);
    }
    // Leave time for the final account and room checks before the client timeout.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(8500)]);
    const preferredDeadline = preferred === 'auto' ? deadline : AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    const query = [...`${current.title} ${current.artist}`].slice(0, 80).join('');
    // Independent search deadlines keep a slow service from discarding the
    // other catalog's successful response.
    const rows = await Promise.all(platforms.map(platform => catalogs[platform](query, async searchSignal => {
      const result = await searchTracks(query, { platform, limit: 16, signal: searchSignal });
      return result.tracks.map(normalizeTrack).filter(track => track?.platform === platform);
    })));
    if (signal.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    const matches = rows.flat().filter(track => sameRecording(current, track));
    if (!matches.length) {
      throw new ProviderError('AUDIO_UNAVAILABLE', '暂未在网易云或 QQ 音乐找到同一录音，可登录 Apple Music 播放。');
    }

    const valid = grant => grant?.kind === 'full' && !grant.preview && (grant.expiresAt == null || grant.expiresAt > now());
    async function bestFor(platform) {
      const budget = platform === preferred ? preferredDeadline : deadline;
      const candidates = matches.filter(track => track.platform === platform)
        .sort((a, b) => Number(b.album === current.album) - Number(a.album === current.album)
          || Math.abs(a.duration - current.duration) - Math.abs(b.duration - current.duration));
      // A reissue may have different permissions. Bound work for popular songs
      // with many duplicate catalogue entries.
      const playable = [];
      for (const track of candidates.slice(0, 2)) {
        if (budget.aborted) break;
        try {
          const grant = await resolve(track, budget);
          if (!valid(grant)) continue;
          playable.push({
            kind: 'full', url: validateAudioUrl(grant.url, platform), expiresAt: grant.expiresAt,
            quality: grant.quality, requestedQuality: grant.requestedQuality,
            qualityLimited: grant.qualityLimited, fallbackReason: grant.fallbackReason,
            ...(Number.isFinite(grant.loudnessGainDb) ? { loudnessGainDb: grant.loudnessGainDb } : {}),
            resolvedPlatform: platform, resolvedTrackId: track.id,
          });
        } catch (error) {
          if (error?.code === 'RESOLVE_AUTH_CHANGED' || error?.name === 'MusicAccountError') throw error;
          // A missing grant or a failure on one service need not block another.
        }
      }
      return playable.filter(valid).sort(compareSources)[0];
    }

    let source;
    if (preferred === 'auto') {
      const results = await Promise.all(platforms.map(bestFor));
      source = results.filter(valid).sort(compareSources)[0];
    } else {
      source = await bestFor(preferred) || await bestFor(platforms.find(platform => platform !== preferred));
    }
    if (signal.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    if (!valid(source)) {
      if (deadline.aborted) throw new ProviderError('RESOLVER_TIMEOUT', '音乐平台响应超时，请稍后重试。', 504);
      throw new ProviderError('AUDIO_UNAVAILABLE', '当前账号未获得同一录音的完整音源，请检查 Apple Music、网易云或 QQ 音乐授权。');
    }
    const selected = names[source.resolvedPlatform];
    let sourceReason = `已按你的选择使用${selected}`;
    if (preferred === 'auto') sourceReason = `已自动选择${selected}的可用音源`;
    else if (source.resolvedPlatform !== preferred) sourceReason = `${names[preferred]}暂无可用的完整音源，已改用${selected}`;
    return { ...source, sourceReason };
  };
}
