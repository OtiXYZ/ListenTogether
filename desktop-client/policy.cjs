const dimensions = {
  widget: [[352, 156], [408, 232]],
  lyrics: [[760, 170]],
};

function siteURL(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    throw Error('同频服务需使用 HTTPS 或本机回环地址。');
  }
  if (url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/')) {
    throw Error('请指定同频服务根路径，末尾带斜线。');
  }
  return url;
}

function roleFor(url, frameName) {
  if (url !== 'about:blank') return null;
  if (frameName === 'tp-widget') return 'widget';
  if (frameName === 'tp-lyrics') return 'lyrics';
  return null;
}

function geometry(role, index, saved, area) {
  const [w,h] = dimensions[role][index];
  const width = Math.min(w,area.width);
  const height = Math.min(h,area.height);
  const x = Number.isInteger(saved?.x) ? saved.x :
    area.x + (role === 'widget' ? area.width - width - 24 : Math.floor((area.width-width)/2));
  const y = Number.isInteger(saved?.y) ? saved.y :
    area.y + (role === 'widget' ? 36 : area.height-height-60);
  return {
    width, height,
    x: Math.max(area.x,Math.min(area.x+area.width-width,x)),
    y: Math.max(area.y,Math.min(area.y+area.height-height,y)),
  };
}

function overlayFlags(options) {
  if (!options || ['locked','pass','pinned'].some(key => typeof options[key] !== 'boolean')) return null;
  return { locked: options.locked || options.pass, pass: options.pass, pinned: options.pinned };
}

module.exports = { siteURL, roleFor, geometry, overlayFlags };
