// Queue checks deliberately have no dependency on AudioPlayer or the room transport.
export function audioCapabilities(media) {
  const codecs = {};
  for (const [format, type] of Object.entries({ mp3: 'audio/mpeg', flac: 'audio/flac',
    m4a: 'audio/mp4; codecs="mp4a.40.2"', aac: 'audio/mp4; codecs="mp4a.40.2"', wav: 'audio/wav' })) {
    const support = media?.canPlayType?.(type);
    if (support === 'probably' || support === '') codecs[format] = Boolean(support);
  }
  return codecs;
}

export function readinessFor(state, trackId) {
  if (!state?.connected || state.scopeChanging || state.recoveringSync || !state.joinedRoom?.id
    || state.playbackScope !== 'room' || !state.queue.slice(0, 2).includes(trackId) || state.currentId === trackId) return null;
  const data = state.readiness;
  if (!data || data.expiresAt != null && !(data.expiresAt > state.serverNow)) return null;
  return data.totals?.[trackId] ?? null;
}

export class RoomReadiness {
  constructor(check, repaint, media) {
    this.check = check;
    this.repaint = repaint;
    this.media = media;
    this.entries = new Map();
    this.enabled = false;
    this.next = 0;
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = null;
    this.pending?.abort();
    this.pending = null;
    this.checking = null;
    this.entries.clear();
    this.key = '';
  }

  toggle() {
    this.enabled = !this.enabled;
    this.clear();
    if (!this.enabled) {
      if (!this.unsupported) void this.check({ disabled: true }).catch(() => {});
      this.repaint();
    } else {
      this.unsupported = false;
      this.update(this.state, this.quality, this.defer);
      this.repaint();
    }
  }

  update(state, quality = 'auto', defer = '') {
    this.defer = defer;
    this.state = state;
    this.received = Date.now();
    this.quality = quality;
    const scope = state.playbackScope === 'room' && state.user && state.joinedRoom?.id
      ? JSON.stringify([state.user.username, state.joinedRoom.id, state.scopeVersion]) : '';
    if (scope !== this.scope) {
      this.scope = scope;
      this.unsupported = false;
      this.enabled = false;
      this.clear();
    }
    const ids = state.queue.slice(0, 2).filter(id => id !== state.currentId);
    const live = state.connected && !state.scopeChanging && !state.recoveringSync;
    const key = live && scope && this.enabled && ids.length ? JSON.stringify([scope, state.revision, ids, quality]) : '';
    if (key !== this.key) { this.clear(); this.key = key; }
    if (this.unsupported) return;
    if (key && !this.timer) this.schedule();
    if (!key || this.defer || document.hidden || navigator.onLine === false || this.pending || Date.now() < this.next) return;
    const trackId = ids.find(id => !(this.entries.get(id)?.refresh > Date.now()));
    if (!trackId) return;
    const controller = new AbortController();
    this.pending = controller;
    this.checking = trackId;
    const started = Date.now();
    this.next = started + 4000;
    this.codecs ??= audioCapabilities(this.media());
    void this.check({ trackId, revision: state.revision, quality, codecs: this.codecs }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        const valid = Math.min(60_000, Number(result.validMs) || 0);
        if (result.retry) {
          this.entries.set(trackId, { message: '检测繁忙，稍后重试', refresh: started + 15_000 });
          return;
        }
        if (!(valid > 0)) throw new Error('Missing readiness result');
        this.entries.set(trackId, { alternative: result.alternative === true, until: started + valid,
          inconclusive: result.inconclusive === true, refresh: started + Math.max(20_000, valid - 8000) });
      }).catch(error => {
        if (controller.signal.aborted) return;
        if ((error?.status === 404 && error.code === 'not-found') || error?.status === 405) {
          this.unsupported = true;
          clearTimeout(this.timer);
          this.timer = null;
          return;
        }
        this.entries.set(trackId, { message: '检测失败，稍后重试', refresh: started + 30_000 });
      }).finally(() => {
        if (this.pending !== controller) return;
        this.pending = null;
        this.checking = null;
        this.repaint();
      });
  }

  schedule() {
    this.timer = setTimeout(() => {
      const snapshot = this.state;
      const received = this.received;
      this.timer = null;
      // The server clock in getState is sampled, so age it even during a paused SSE stream.
      this.update({ ...snapshot, serverNow: snapshot.serverNow + Date.now() - received }, this.quality, this.defer);
      this.repaint();
    }, 4000);
  }

  summary(id) {
    if (!this.enabled || !this.state.queue.slice(0, 2).includes(id) || this.state.currentId === id) return '';
    const state = this.state;
    if (this.unsupported) return { message: '当前服务器未开放可播检测' };
    if (!state.connected || state.recoveringSync || state.scopeChanging || navigator.onLine === false) {
      return { message: '等待重新连接' };
    }
    const counts = readinessFor(state, id);
    const entry = this.entries.get(id);
    const valid = entry?.until > Date.now();
    const alternative = valid && entry.alternative;
    const hint = alternative ? '本机有可用同版' : '';
    const current = counts?.total === state.members.length && counts.total > 0;
    if (current && !counts.unknown) return { ...counts, hint };
    // Only show counts from a valid room snapshot, never guessed from the member list.
    let message;
    if (this.checking === id) message = '正在检测';
    else if (entry?.message) message = entry.message;
    else if (!valid) message = this.defer || '排队检测中';
    else if (entry.inconclusive) message = '本机无法预判，播放时再试';
    else if (!current) message = '等待房间同步';
    else message = counts.total === 1 ? '本机暂时无法预判' : '部分成员尚无结果';
    if (!current || (!counts.confirmed && !counts.unavailable)) return { message, hint };
    return { ...counts, hint: hint || message };
  }

  label(id, result = this.summary(id)) {
    if (!result) return '';
    const { confirmed, unknown, unavailable, hint, message } = result;
    const text = message || `可播 ${confirmed} · 未判定 ${unknown} · 不可播 ${unavailable}`;
    return hint ? text + ' · ' + hint : text;
  }

  paint(root) {
    for (const button of root.querySelectorAll('[data-ms-action="room-readiness"]')) {
      if (button.getAttribute('aria-checked') === String(this.enabled)) continue;
      button.setAttribute('aria-checked', String(this.enabled));
      button.querySelector('small').textContent = this.enabled ? '每人需自行开启，检测待播前两首' : '按本机权限检测，仅显示人数';
    }
    for (const node of root.querySelectorAll('[data-room-readiness]')) {
      const result = this.summary(node.dataset.roomReadiness);
      const key = this.label(node.dataset.roomReadiness, result);
      if (node.dataset.label === key) continue;
      node.dataset.label = key;
      node.hidden = !result;
      node.replaceChildren();
      node.setAttribute('aria-label', key);
      if (!result) continue;
      if (result.message) {
        node.textContent = key;
        continue;
      }
      for (const [field, title] of [['confirmed', '可播'], ['unknown', '未判定'], ['unavailable', '不可播']]) {
        const item = document.createElement('span');
        item.className = 'room-readiness-count';
        if (result[field]) item.dataset.outcome = field;
        const count = document.createElement('b');
        count.textContent = result[field];
        item.append(title + ' ', count);
        node.append(item);
      }
      if (result.hint) {
        const hint = document.createElement('span');
        hint.className = 'room-readiness-hint';
        hint.textContent = result.hint;
        node.append(hint);
      }
    }
  }
}

export const readinessControl = glyph => `<button type="button" class="ms-settings-switch room-readiness" data-ms-action="room-readiness"
  role="switch" aria-label="全员可播检测" aria-checked="false" title="检测本机完整播放权限与格式，起播时复验">
  <span class="room-readiness-symbol" aria-hidden="true">${glyph}</span>
  <span>全员可播检测<small>按本机权限检测，仅显示人数</small></span>
  <span class="ms-switch-track" aria-hidden="true"></span>
</button>`;
