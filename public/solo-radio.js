/** Prepares recommendations near the end of an empty solo queue. Only the
 * server's natural-finish snapshot authorizes the follow-up write. */
export class SoloRadio {
  constructor({ canContinue = () => true, onUnavailable = () => {} } = {}) {
    this.canContinue = canContinue;
    this.onUnavailable = onUnavailable;
    this.pending = null;
  }

  reset() {
    this.pending?.controller.abort();
    this.pending = null;
  }

  update(client, state) {
    if (!client || state?.playbackScope !== 'solo' || state.scopeChanging || state.soloNeedsTakeover
      || !state.playbackOrder?.autoContinue || state.playbackOrder.repeat !== 'off'
      || state.sleepAfterTrack || !state.currentId || state.queue.length || !this.canContinue()) {
      this.reset();
      return;
    }
    const key = `${state.scopeVersion}:${state.currentId}`;
    if (this.pending && (this.pending.client !== client || this.pending.key !== key)) this.reset();
    if (!state.connected) return;
    const finished = state.soloFinishedNaturally && !state.playing;
    const nearEnd = state.playing && state.current?.duration > 0
      && state.current.duration - (state.expectedPosition ?? state.elapsed) <= 18;
    if (!finished && !nearEnd) { this.reset(); return; }

    if (!this.pending) {
      const controller = new AbortController();
      const request = { key, client, controller, attempted: null, failed: false };
      request.page = client.musicPage({ view: 'radio', trackId: state.currentId }, { signal: controller.signal }).catch(() => {
        request.failed = true;
        return null;
      });
      this.pending = request;
    }
    const request = this.pending;
    if (!finished || request.attempted === state.playbackVersion) return;
    request.attempted = state.playbackVersion;
    void this.continue(client, state, request);
  }

  async continue(client, state, request) {
    let page = await request.page;
    const valid = () => this.pending === request && this.canContinue() && !request.controller.signal.aborted;
    if (!valid()) return;
    // A foreground catalog page can supersede prefetch. Try one fresh read
    // after the song ends, then leave the completed track in place on failure.
    if (request.failed) {
      page = await client.musicPage({ view: 'radio', trackId: state.currentId }, { signal: request.controller.signal }).catch(() => null);
    }
    if (!valid() || !client.getState().connected) return;
    if (!page?.tracks?.length) { this.onUnavailable(); return; }
    try { await client.continueRadio(page.pageId, { ...state, username: state.user.username }); }
    catch (error) {
      if (valid() && !['SESSION_CHANGED', 'stale-playback', 'radio-intent-changed', 'ROOM_OFFLINE'].includes(error.code)) this.onUnavailable();
    }
  }
}
