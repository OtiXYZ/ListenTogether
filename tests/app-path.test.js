import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createAppPaths, APP_BASE, appPath } from '../public/app-path.js';

test('module-owned base resolves local roots and the deployed music prefix without using the page pathname', () => {
  const root = createAppPaths('http://127.0.0.1:4180/app-path.js');
  const mounted = createAppPaths('https://otisuki.xyz/music/app-path.js?v=2');
  assert.equal(root.base, '/');
  assert.equal(root.appPath('/api/session'), '/api/session');
  assert.equal(mounted.base, '/music/');
  assert.equal(mounted.appPath('/api/session'), '/music/api/session');
  assert.equal(mounted.appURL('music.html'), 'https://otisuki.xyz/music/music.html');
  assert.equal(mounted.appPath(''), '/music/');
  assert.equal(mounted.appPath('assets/favicon.svg'), '/music/assets/favicon.svg');
  assert.equal(mounted.appPath('./vendor/qrcode.js'), '/music/vendor/qrcode.js');
  assert.equal(mounted.appPath('/music/api/session'), '/music/api/session', 'already-mounted paths are not prefixed twice');
});

test('API, artwork and event-stream destinations preserve query encoding inside their own namespace', () => {
  const mounted = createAppPaths('https://otisuki.xyz/music/app-path.js');
  for (const path of ['/api/room/events', '/api/music-accounts/qq/poll', '/api/artwork?trackId=qq%3A000v8ubl4VVuEb', '/api/lyrics?trackId=netease%3A22774556']) {
    assert.equal(mounted.appPath(path), `/music${path}`);
  }
  assert.equal(mounted.appPath('lyrics-preview.html?cover=blue-hour#preview'), '/music/lyrics-preview.html?cover=blue-hour#preview');
});

test('application paths cannot escape into other hosted apps or become external requests', () => {
  const mounted = createAppPaths('https://otisuki.xyz/music/app-path.js');
  for (const path of ['../api/session', '/%2e%2e/api/session', '//another.example/api', 'https://another.example/api', 'data:image/png;base64,abc', '..\\api']) {
    assert.throws(() => mounted.appPath(path), TypeError, path);
  }
  assert.equal(mounted.appURL('/api/session'), 'https://otisuki.xyz/music/api/session');
});

test('Node imports retain root request paths for local API protocol tests', () => {
  assert.equal(APP_BASE, '/');
  assert.equal(appPath('/api/bootstrap'), '/api/bootstrap');
  assert.equal(createAppPaths('file:///tmp/project/public/app-path.js').appPath('assets/favicon.svg'), '/assets/favicon.svg');
});

test('every static entry point resolves its assets below /music/ and remains valid at local root', async () => {
  for (const name of ['music.html', 'local.html', 'lyrics-preview.html']) {
    const html = await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]);
    assert.ok(refs.length > 0, name);
    for (const ref of refs) {
      if (/^(?:https?:|data:|#)/.test(ref)) continue;
      assert.ok(!ref.startsWith('/'), `${name}: ${ref} must not target the hosting site's root`);
      const deployed = new URL(ref, `https://otisuki.xyz/music/${name}`);
      assert.ok(deployed.pathname.startsWith('/music/'), `${name}: ${ref}`);
      assert.equal(new URL(ref, `http://127.0.0.1:4180/${name}`).pathname, deployed.pathname.slice('/music'.length));
    }
  }
});
