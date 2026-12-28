import test from 'node:test';
import assert from 'node:assert/strict';
import { MobileShell } from '../public/mobile-shell.js';

test('favorites and history render without a playlist selected', () => {
  const shell = Object.assign(Object.create(MobileShell.prototype), {
    state: { playlists: [], liked: ['liked'], history: ['recent'], playbackScope: 'solo' },
    callbacks: {},
    locals: () => null,
    catalogById: () => new Map(),
    trackRow: id => id,
  });
  for (const [mode, id] of [['favorites', 'liked'], ['history', 'recent']]) {
    shell.libraryMode = mode;
    const { frame, rows } = shell.renderLibrary();
    assert.match(frame, /ms-collection-page/);
    assert.deepEqual(rows, [id]);
  }
});
