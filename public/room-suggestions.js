import { roomRequestIds } from './room-playback.js';

export class RoomSuggestions {
  constructor(load, onChange) {
    this.load = load;
    this.onChange = onChange;
    this.clear();
  }

  clear() {
    this.request?.abort();
    this.request = null;
    this.key = '';
    this.refreshAt = 0;
    this.result = null;
  }

  update(state, visible) {
    const ids = roomRequestIds(state).filter(id => id !== state.currentId);
    const eligible = state.playbackScope === 'room' && state.joinedRoom?.id && state.connected
      && !state.scopeChanging && !state.recoveringSync && ids.length <= 1;
    const key = eligible ? JSON.stringify([state.user?.username, state.joinedRoom.id, state.scopeVersion,
      state.currentId, ids, (state.recentPlayed || []).slice(0, 3).map(track => track.id)]) : '';
    if (key !== this.key) { this.clear(); this.key = key; }
    if (!this.load || !key || !visible || this.request || Date.now() < this.refreshAt) return;
    const controller = new AbortController();
    this.request = controller;
    this.load(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      this.result = result?.suggestionId && result.tracks?.length ? result : null;
      this.refreshAt = Date.now() + 5 * 60_000;
    }).catch(() => {
      if (controller.signal.aborted) return;
      this.result = null;
      this.refreshAt = Date.now() + 30_000;
    }).finally(() => {
      if (this.request !== controller) return;
      this.request = null;
      this.onChange();
    });
  }
}
