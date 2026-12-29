import { groupSongVersions } from '../public/song-versions.js';
import { MAX_MUSIC_PAGE_TRACKS } from './music-providers.js';

const key = name => String(name || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
export const validCatalogId = (platform, id) => typeof id === 'string' &&
  (platform === 'qq' ? /^[A-Za-z0-9]{10,24}$/ : /^[1-9]\d{0,23}$/).test(id);

// This step runs before merging so that each track retains its own platform's
// identifiers, VIP information and listener-specific restrictions.
export function prepareArtist(data, platform, normalize) {
  const tracks = new Map();
  for (const row of data.tracks || []) {
    const track = normalize(row);
    if (track?.platform === platform && !tracks.has(track.id)) tracks.set(track.id, track);
  }
  const albums = (data.albums || []).filter(item => validCatalogId(platform, item?.id) && item.title)
    .slice(0, 16).map(item => ({ ...item, platform }));
  return { ...data, platform, albums, tracks: [...tracks.values()] };
}

// Keep distinct identities from the same provider separate. Filtering by a
// provider still exposes its original results.
export function groupArtistHits(items) {
  const rows = [];
  for (const item of items) {
    const match = rows.find(row => key(row.title) === key(item.title) && !row.platforms.includes(item.platform));
    if (match) {
      match.platforms.push(item.platform);
      match.cover ||= item.cover;
    } else rows.push({ ...item, platforms: [item.platform] });
  }
  return rows;
}

function interleave(pages, property) {
  const rows = [];
  for (let i = 0; pages.some(page => page[property]?.length > i); i++) {
    for (const page of pages) {
      const row = page[property]?.[i];
      if (row) rows.push(row);
    }
  }
  return rows;
}

// Photo and name matches alone cannot disambiguate artists with the same name.
function hasSharedWorks(primary, secondary) {
  const works = page => page.tracks.map(row => key(row.title)).filter(title => title && title !== '未命名歌曲');
  const titles = new Set(works(primary));
  const albums = new Set((primary.albums || []).map(row => key(row.title)).filter(Boolean));
  return works(secondary).some(title => titles.has(title))
    || secondary.albums.some(row => albums.has(key(row.title)));
}

function mergePages(primary, extras, platforms) {
  // The same artist should have the same ranking regardless of the source
  // of the current track, the album credit or the tapped search result.
  const pages = [primary, ...extras].sort((a, b) => platforms.indexOf(a.platform) - platforms.indexOf(b.platform));
  const albums = new Map();
  for (const album of interleave(pages, 'albums')) {
    const title = key(album.title);
    const previous = albums.get(title);
    if (title && (!previous || (!previous.cover && album.cover))) albums.set(title, album);
  }
  // Rank within each service matters. Pick one queueable copy of a recording,
  // retaining live editions, covers and remixes as distinct entries.
  const versions = groupSongVersions(interleave(pages, 'tracks'));
  const tracks = versions.map(group => group.find(row => !row.catalogOnly && !row.vip)
    || group.find(row => !row.catalogOnly) || group[0]);
  return {
    ...primary, title: pages[0].title, platforms: pages.map(page => page.platform),
    cover: pages.find(page => page.cover)?.cover || '',
    albums: [...albums.values()], tracks: tracks.slice(0, MAX_MUSIC_PAGE_TRACKS),
    truncated: tracks.length > MAX_MUSIC_PAGE_TRACKS || pages.every(page => page.truncated),
  };
}

// Resolve a source-specific ID on each platform, even when the entry point
// was the player or an album credit rather than an aggregate search.
export async function artistCatalog(primary, { platforms, signal, search, read }) {
  const name = key(primary.title);
  if (signal.aborted || !name || name === '未知艺术家' || [...name].length > 80) return primary;
  const others = platforms.filter(platform => platform !== primary.platform);
  if (!others.length) return primary;
  const settled = await Promise.allSettled(others.map(async platform => {
    const { items = [] } = await search(primary.title, platform, signal);
    if (signal.aborted) return;
    const matches = items.filter(row => row.platform === platform && validCatalogId(platform, row.id) && key(row.title) === name);
    if (matches.length !== 1) return;
    const page = await read(platform, matches[0].id, signal);
    return key(page.title) === name && hasSharedWorks(primary, page) ? page : null;
  }));
  const extras = settled.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  return extras.length ? mergePages(primary, extras, platforms) : primary;
}
