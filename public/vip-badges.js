const platformNames = { qq: 'QQ', netease: '网易云' };

function vipBadge(platform, label, title) {
  return `<span class="vip-badge vip-badge-${platform}" title="${title}">${label}</span>`;
}

export function trackVipBadge(track) {
  if (track?.vip !== true || !Object.hasOwn(platformNames, track.platform)) return '';
  return vipBadge(track.platform, 'VIP', `${platformNames[track.platform]} VIP 歌曲`);
}

export function renderTrackVip(node, track) {
  const markup = trackVipBadge(track);
  if (node.innerHTML !== markup) node.innerHTML = markup;
  node.hidden = !markup;
}

export function memberVipBadges(member) {
  const badges = Object.entries({ ...platformNames, bilibili: 'B 站', kugou: '酷狗' })
    .filter(([platform]) => member?.musicMembership?.[platform] === true)
    .map(([platform, name]) => platform === 'bilibili' ? vipBadge(platform, '大会员', 'B 站大会员') : vipBadge(platform, `${name} VIP`, `${name} VIP 会员`))
    .join('');
  return badges ? `<span class="member-vip-badges">${badges}</span>` : '';
}

// Older saved QQ lists may have missing or stale flags. Recheck just the
// displayed rows and patch the labels without rebuilding a long playlist,
// moving focus, or interrupting a press on a song.
export class QQCollectionBadges {
  constructor(read) {
    this.read = read;
    this.cache = new Map();
    this.visible = new Set();
    this.controller = new AbortController();
  }

  observe(list) {
    this.observer?.disconnect();
    this.observer = null;
    this.visible.clear();
    if (!list || !this.read || this.controller.signal.aborted) return;
    const rows = list.querySelectorAll('[data-ms-track-id^="qq:"]');
    if (!rows.length) return;
    if (typeof IntersectionObserver !== 'function') {
      for (const row of Array.from(rows).slice(0, 50)) this.visible.add(row);
      this.schedule();
      return;
    }
    this.observer = new IntersectionObserver((entries, observer) => {
      if (observer !== this.observer) return;
      for (const entry of entries) {
        if (entry.isIntersecting) this.visible.add(entry.target);
        else this.visible.delete(entry.target);
      }
      this.schedule();
    }, { rootMargin: '240px 0px' });
    for (const row of rows) this.observer.observe(row);
  }

  schedule() {
    if (!this.busy && !this.timer && this.visible.size) this.timer = setTimeout(() => this.flush(), 80);
  }

  async flush() {
    this.timer = null;
    const ids = new Set();
    for (const row of this.visible) {
      const id = row.dataset.msTrackId;
      if (!row.isConnected || !/^qq:[a-zA-Z0-9]{10,24}$/.test(id) || row.querySelector('.vip-badge')) continue;
      const hit = this.cache.get(id);
      if (hit?.expires > Date.now()) {
        if (hit.vip) row.querySelector('.ms-track-copy strong')?.insertAdjacentHTML('beforeend', trackVipBadge({ platform: 'qq', vip: true }));
      } else if (ids.size < 50) ids.add(id);
    }
    if (!ids.size) return;
    this.busy = true;
    const signal = this.controller.signal;
    let tracks;
    try { tracks = await this.read([...ids], signal); }
    catch { /* Keep the saved labels when public metadata is unavailable. */ }
    if (signal.aborted) return;
    const flags = new Map((Array.isArray(tracks) ? tracks : []).map(row => [row?.id, row?.vip]));
    for (const id of ids) {
      const vip = flags.get(id);
      this.cache.delete(id);
      this.cache.set(id, { vip: vip === true, expires: Date.now() + (typeof vip === 'boolean' ? 1800000 : 30000) });
    }
    while (this.cache.size > 4096) this.cache.delete(this.cache.keys().next().value);
    this.busy = false;
    this.schedule();
  }

  destroy() {
    this.controller.abort();
    this.observer?.disconnect();
    this.observer = null;
    clearTimeout(this.timer);
    this.visible.clear();
    this.cache.clear();
  }
}
