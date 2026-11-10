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
  const badges = Object.entries({ ...platformNames, bilibili: 'B 站' })
    .filter(([platform]) => member?.musicMembership?.[platform] === true)
    .map(([platform, name]) => platform === 'bilibili' ? vipBadge(platform, '大会员', 'B 站大会员') : vipBadge(platform, `${name} VIP`, `${name} VIP 会员`))
    .join('');
  return badges ? `<span class="member-vip-badges">${badges}</span>` : '';
}
