const musicRoot = 'https://music.otisuki.xyz/';
const oldWebOrigins = new Set(['https://otisuki.xyz', 'https://music-direct.otisuki.xyz']);

const roomIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const codePattern = /^[^\p{C}\p{Z}]{4,64}$/u;

export function readRoomInvite(url) {
  const fragment = new URLSearchParams(url.hash.slice(1));
  const params = fragment.has('code') || fragment.has('room') ? fragment : url.searchParams;
  if (!params.has('code') && !params.has('room')) return null;
  const code = params.get('code')?.normalize('NFC') ?? '';
  const id = params.get('room') || '';
  if ((params.has('code') && !codePattern.test(code)) || (params.has('room') && !roomIdPattern.test(id))
    || ['code', 'room', 'name'].some(key => params.getAll(key).length > 1)) return { invalid: true };
  if (params.has('schedule')) return { invalid: true };
  const name = (params.get('name') || '').trim();
  return { code, id, name: [...name].length <= 24 && !/[\p{C}]/u.test(name) ? name : '' };
}

export function inviteParameters({ code, id, name }) {
  const params = new URLSearchParams();
  if (code) params.set('code', code);
  if (id) params.set('room', id);
  if (name) params.set('name', name);
  return params.toString();
}

export function inviteLink(appBase, invite) {
  const base = new URL(appBase);
  const url = new URL('join.html', oldWebOrigins.has(base.origin) && base.pathname === '/music/' ? musicRoot : base);
  url.hash = inviteParameters(invite);
  return url.href;
}

export function inviteAppIntent(invite) {
  return 'intent://room?' + inviteParameters(invite) + '#Intent;scheme=tongpin;package=xyz.otisuki.tongpin;end';
}
