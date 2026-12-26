// Recognize unsupported shares too, so the UI can keep private tracking
// parameters out of ordinary multi-platform keyword searches.
export function isAppleMusicLink(input) {
  return typeof input === 'string' && /^apple:|music\.apple\.com/i.test(input.replace(/[\s\\]/g, ''));
}

// The share's storefront is not the listener's storefront. Extract only the
// catalog ID. No part of the original URL is used as a fetch destination.
export function appleMusicLinkId(input) {
  if (typeof input !== 'string' || input.length > 1000 || /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f\\]/.test(input)) return '';
  const value = input.trim();
  const direct = /^apple:([1-9]\d{0,19})$/i.exec(value);
  if (direct) return direct[1];
  if (value.match(/https?:\/\//gi)?.length !== 1) return '';
  const match = /\bhttps:\/\/music\.apple\.com\/[^\s<>"，。！？）】》」』]+/i.exec(value);
  // A line break may precede a share, but must never truncate a song ID.
  if (!match || /^\s+[\d/?#&=]/.test(value.slice(match.index + match[0].length))) return '';
  if (/\/(?:\.|%2e){1,2}\//i.test(match[0])) return '';
  const url = new URL(match[0].replace(/[.,')\]]+$/, ''));
  const route = /^\/[a-z]{2}\/(song|album)\/(?:[^/]+\/)?([1-9]\d{0,19})\/?$/i.exec(url.pathname);
  if (!route) return '';
  const ids = url.searchParams.getAll('i');
  if (route[1].toLowerCase() === 'song') return ids.length === 0 ? route[2] : '';
  return ids.length === 1 && /^[1-9]\d{0,19}$/.test(ids[0]) ? ids[0] : '';
}
