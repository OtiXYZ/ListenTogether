import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteAppIntent, inviteLink, inviteParameters, readRoomInvite } from '../public/room-invite.js';

const invite = { code: '同频#&+，约听', id: 'ad0c1111-2222-3333-4444-555555555555', name: '相约 & 晚风 + #1' };

test('a shared invitation survives root, subpath, fragment, query and Android handoff with one decoding pass', () => {
  for (const root of ['https://example.org/', 'https://example.org/music/']) {
    const link = new URL(inviteLink(root, invite));
    assert.equal(link.pathname, new URL('join.html', root).pathname);
    assert.equal(link.search, '');
    assert.deepEqual(readRoomInvite(link), invite);
    assert.deepEqual(readRoomInvite(new URL(root + 'join.html?' + inviteParameters(invite))), invite);
    assert.equal(new URL('music.html', link).pathname, new URL('music.html', root).pathname);
  }
  const android = inviteAppIntent(invite);
  assert.ok(android.endsWith('#Intent;scheme=tongpin;package=xyz.otisuki.tongpin;end'));
  assert.equal(new URL(android).searchParams.get('code'), invite.code);
  const literal = { ...invite, code: '%23literal%2B' };
  assert.equal(readRoomInvite(new URL(inviteLink('https://example.org/', literal))).code, literal.code);
});

test('open room links and Android intents carry a room ID without a code parameter', () => {
  const open = { ...invite, code: '' };
  const link = new URL(inviteLink('https://example.org/music/', open));
  assert.ok(link.hash.startsWith('#room=' + open.id));
  assert.equal(new URLSearchParams(link.hash.slice(1)).has('code'), false);
  assert.deepEqual(readRoomInvite(link), open);
  const android = new URL(inviteAppIntent(open));
  assert.equal(android.searchParams.has('code'), false);
  assert.deepEqual(readRoomInvite(android), open);
  assert.deepEqual(readRoomInvite(new URL('https://example.org/?room=' + open.id)), { ...open, name: '' });
});

test('invalid room IDs and explicitly empty or malformed codes cannot become open invitations', () => {
  const room = 'room=' + invite.id;
  for (const args of ['room=', 'room=other', room + '&' + room, room + '&code=', room + '&code=abc',
    room + '&code=valid&code=', room + '&name=a&name=b', 'room=&code=valid']) {
    assert.deepEqual(readRoomInvite(new URL('https://example.org/#' + args)), { invalid: true });
  }
});

test('the join page forwards open and protected invitations through the fragment and preserves errors', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const location = { replace(href) { this.destination = new URL(href); } };
  Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'location', original);
    else delete globalThis.location;
  });
  const base = 'https://example.org/music/';
  const open = { ...invite, code: '' };
  for (const [href, expected] of [
    [inviteLink(base, open), open],
    [base + 'join.html?' + inviteParameters(invite), invite],
    [base + 'join.html#room=' + invite.id + '&code=', { invalid: true }],
  ]) {
    location.href = href;
    await import(`../public/invite-entry.js?test=${encodeURIComponent(href)}`);
    assert.equal(location.destination.pathname, '/music/music.html');
    assert.equal(location.destination.search, '');
    assert.deepEqual(readRoomInvite(location.destination), expected);
  }
});

test('query-only, missing and malformed invitations remain distinct while fragment input takes precedence', () => {
  const base = 'https://example.org/music/music.html';
  assert.equal(readRoomInvite(new URL(base + '#lyrics')), null);
  for (const args of ['#code=', '?code=abc', '?code=with+space', '#code=hello&room=wrong', '#code=hello&code=other', '#code=ab%00cd']) {
    assert.deepEqual(readRoomInvite(new URL(base + args)), { invalid: true });
  }
  assert.equal(readRoomInvite(new URL(base + '?code=bad#' + inviteParameters(invite))).code, invite.code);
  const decomposed = 'Cafe\u0301';
  assert.equal(readRoomInvite(new URL(base + '#code=' + encodeURIComponent(decomposed))).code, 'Café');
  assert.deepEqual(readRoomInvite(new URL(base + '?code=abcd')), { code: 'abcd', id: '', name: '' });
});

test('production room invites use the music domain and preserve the invite fragment', () => {
  for (const base of ['https://otisuki.xyz/music/', 'https://music-direct.otisuki.xyz/music/', 'https://music.otisuki.xyz/']) {
    const url = new URL(inviteLink(base, invite));
    assert.equal(url.origin + url.pathname, 'https://music.otisuki.xyz/join.html');
    assert.deepEqual(readRoomInvite(url), invite);
  }
});
