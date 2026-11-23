export const isRandomRoom = state => state?.playbackScope !== 'solo' && state?.roomPlayback?.mode === 'random';

// The shared queue is a prepared next draw; the pool contains unconsumed requests.
export const roomRequestIds = state => isRandomRoom(state)
  ? (state.roomPlayback.pool || []).map(track => track.id)
  : state?.queue || [];

export const roomTrackAdded = (state, id) => roomRequestIds(state).includes(id)
  || (!isRandomRoom(state) && state?.currentId === id);

export const roomCanAdvance = state => state?.roomPlayback?.canNext ?? Boolean(state?.queue?.length);

export function roomPlaybackSettings(mode = 'sequential') {
  return `<fieldset class="room-playback-setting">
    <legend class="form-label">播放方式</legend>
    <label><input type="radio" name="roomPlaybackMode" value="sequential"${mode === 'random' ? '' : ' checked'}>
      <span><strong>按点歌顺序播放</strong><small>依次播放，播完的歌曲移出待播列表。</small></span></label>
    <label><input type="radio" name="roomPlaybackMode" value="random"${mode === 'random' ? ' checked' : ''}>
      <span><strong>随机播放</strong><small>从点歌池中抽取下一首，播过自动移除，可随时增减。</small></span></label>
    <p class="dialog-note">切换方式不打断当前歌曲，房间内所有人同步生效。</p>
  </fieldset>`;
}
