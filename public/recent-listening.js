import { libraryPlaylists } from './room-client.js';

// The same recording can be in several playlists. Only an explicit selection
// establishes its source, and only playback commits it to the home card.
export class RecentListening {
  constructor(state, storage) {
    this.username = state.user.username;
    this.key = 'tongpin-recent-playlist-v1:' + this.username;
    try {
      this.storage = storage ?? globalThis.localStorage;
      const saved = JSON.parse(this.storage?.getItem(this.key) || 'null');
      if (typeof saved?.playlistId === 'string' && typeof saved.trackId === 'string') {
        this.saved = saved;
        if (state.playbackScope === 'solo' && state.currentId === saved.trackId) {
          this.select(state, saved.playlistId);
        }
      }
    } catch { /* A private window can still remember this session. */ }
  }

  select(state, playlistId, pageId) {
    // A single selection leaves the rest of the playlist in the queue.
    if (!playlistId && !pageId) {
      this.source?.ids.delete(state.currentId);
      return;
    }
    // History, likes and catalog pages replace the queue but aren't playlists.
    const playlist = playlistId && libraryPlaylists(state).find(item => item.id === playlistId);
    this.source = null;
    if (!playlist) return;
    // After reload the queue may also contain separately requested songs.
    const queued = new Set([state.currentId, ...state.queue]);
    const ids = new Set(playlist.tracks.map(track => track.id).filter(id => queued.has(id)));
    this.source = { playlistId, ids };
  }

  observe(state, status) {
    const id = state.currentId;
    if (!id || state.playbackScope !== 'solo' || state.scopeChanging || !state.playing
        || status.state !== 'playing' || status.currentId !== id || state.user.username !== this.username) return;
    this.lastTrackId = id;
    if (!this.source?.ids.has(id)) return;
    const { playlistId } = this.source;
    if (this.saved?.playlistId === playlistId && this.saved.trackId === id) return;
    this.saved = { playlistId, trackId: id };
    try { this.storage?.setItem(this.key, JSON.stringify(this.saved)); }
    catch { /* Storage is optional. */ }
  }

  feature(state, getTrack) {
    if (state.user.username !== this.username) return null;
    const playlist = this.saved && libraryPlaylists(state).find(item => item.id === this.saved.playlistId);
    if (playlist?.tracks.length) {
      const track = playlist.tracks.find(item => item.id === this.saved.trackId);
      const first = playlist.tracks[0];
      return {
        playlistId: playlist.id, title: playlist.name, count: playlist.tracks.length,
        artwork: { id: first.id, cover: playlist.cover || first.cover },
        trackId: track?.id, trackTitle: track?.title,
      };
    }
    // A paused solo track can have progress before it enters completed history.
    const current = state.current && state.playbackScope === 'solo'
      && (state.currentId === this.lastTrackId || (!state.playing && state.elapsed > 0));
    const track = current ? state.current : state.history.length ? getTrack(state.history[0]) : null;
    return track ? {
      trackId: track.id, title: track.title, artist: track.artist,
      artwork: { id: track.id, cover: track.cover }, player: track.id === state.currentId,
    } : null;
  }
}
