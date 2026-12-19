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
