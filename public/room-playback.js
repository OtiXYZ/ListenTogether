const poolModes = new Map([
  ['random', ['随机播放', '从点歌池中随机抽一首，每首歌机会相同。播过自动移除。']],
  ['fair-random', ['公平随机', '先随机抽人，再随机抽歌。每人每轮一首，播过自动移除。']],
  ['weighted-random', ['加权随机', '按每人剩余歌数的平方根抽人，再随机抽歌。点得越多，机会越大。']],
  ['balanced-random', ['均衡随机', '每次等概率抽人，再随机抽歌。同一个人可以连续抽中。']],
]);
export const usesRoomPool = mode => poolModes.has(mode);
export const isRandomRoom = state => state?.playbackScope !== 'solo' && usesRoomPool(state?.roomPlayback?.mode);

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
    <label><input type="radio" name="roomPlaybackMode" value="sequential"${mode === 'sequential' ? ' checked' : ''}>
      <span><strong>按点歌顺序播放</strong><small>依次播放，播完的歌曲移出待播列表。</small></span></label>
    ${[...poolModes].map(([value, [label, description]]) => `<label><input type="radio" name="roomPlaybackMode" value="${value}"${mode === value ? ' checked' : ''}>
      <span><strong>${label}</strong><small>${description}</small></span></label>`).join('')}
    <p class="dialog-note">切换方式不打断当前歌曲，房间内所有人同步生效。</p>
  </fieldset>`;
}
