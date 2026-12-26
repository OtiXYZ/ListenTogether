import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { isRandomRoom, roomRequestIds } from './room-playback.js';
import { trackVipBadge } from './vip-badges.js';

const sessionDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const trackTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const recapOpener = '.ms-page [data-ms-action="room-recaps"]';

export class RoomRecapsPanel {
  constructor({ escape, closeIcon }) {
    this.escape = escape;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'music-library-dialog';
    this.dialog.setAttribute('aria-labelledby', 'room-recaps-title');
    this.dialog.innerHTML = `<header class="dialog-header"><h2 id="room-recaps-title">共听回顾</h2>
      <button type="button" class="icon-button" data-recap="close" aria-label="关闭">${closeIcon}</button></header>
      <div class="dialog-body">
        <p class="form-hint">按房间开播顺序记录。停止播放满 30 分钟后，再开播会另起一场。时间为北京时间。</p>
        <button type="button" class="button outline" data-recap="refresh" hidden>查看最新记录</button>
        <div data-recap-sessions></div><p class="form-hint" data-recap-status role="status" tabindex="-1"></p>
        <button type="button" class="button outline" data-recap="more" hidden>加载更早曲目</button>
      </div>`;
    this.sessions = this.dialog.querySelector('[data-recap-sessions]');
    this.status = this.dialog.querySelector('[data-recap-status]');
    this.closeButton = this.dialog.querySelector('[data-recap="close"]');
    this.more = this.dialog.querySelector('[data-recap="more"]');
    this.refresh = this.dialog.querySelector('[data-recap="refresh"]');
    this.dialog.addEventListener('click', event => this.click(event));
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      const restoreFocus = this.openedFromRecapButton && this.client?.getState().scopeVersion === this.scope;
      this.reset();
      const active = document.activeElement;
      if (restoreFocus && (active === document.body || this.dialog.contains(active))) {
        document.querySelector(recapOpener)?.focus({ preventScroll: true });
      }
    });
    document.body.append(this.dialog);
  }

  reset() {
    this.read?.abort();
    this.read = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.client = null;
    this.openedFromRecapButton = false;
    this.entries = new Map();
    this.before = null;
    this.retryOlder = null;
    this.pending = null;
    this.actionKey = null;
    this.sessions.replaceChildren();
    this.status.textContent = '';
    this.more.hidden = true;
    this.refresh.hidden = true;
  }

  open(client) {
    const state = client?.getState();
    if (this.dialog.open || !Number.isSafeInteger(state?.recapRevision)) return;
    this.reset();
    this.client = client;
    this.scope = state.scopeVersion;
    this.openedFromRecapButton = document.activeElement?.matches(recapOpener) === true;
    this.loadedRevision = state.recapRevision;
    openSlidingDialog(this.dialog, 'up');
    this.unsubscribe = client.subscribe(next => this.update(next));
    this.update(state);
    void this.load();
  }

  update(state) {
    if (state.scopeVersion !== this.scope || state.scopeChanging || !state.user || !Number.isSafeInteger(state.recapRevision)) {
      this.sessions.replaceChildren();
      this.read?.abort();
      if (this.dialog.open) this.dialog.close();
      return;
    }
    this.state = state;
    this.refresh.hidden = state.recapRevision <= this.loadedRevision;
    this.refresh.disabled = this.more.disabled = Boolean(this.read) || !state.connected;
    const random = isRandomRoom(state);
    const ids = roomRequestIds(state);
    const key = JSON.stringify([random, ids, state.currentId, state.connected, this.pending]);
    if (this.actionKey === key) return;
    this.actionKey = key;
    const queued = new Set(ids);
    if (!random) queued.add(state.currentId);
    const destination = random ? '点歌池' : '队列';
    for (const button of this.sessions.querySelectorAll('[data-recap-sequence]')) {
      const added = queued.has(button.dataset.track);
      button.disabled = added || !state.connected || this.pending !== null;
      button.textContent = added ? '已在播放列表' : `加入${destination}`;
    }
  }

  render() {
    this.actionKey = null;
    const groups = new Map();
    for (const entry of this.entries.values()) {
      if (!groups.has(entry.sessionId)) groups.set(entry.sessionId, []);
      groups.get(entry.sessionId).push(entry);
    }
    const wasOpen = new Map([...this.sessions.querySelectorAll('details')].map(section => [section.dataset.session, section.open]));
    const esc = this.escape;
    this.sessions.innerHTML = [...groups].map(([id, entries], index) => {
      const open = wasOpen.get(String(id)) ?? index === 0;
      return `<details class="music-library-manage" data-session="${id}" ${open ? 'open' : ''}>
        <summary>${sessionDate.format(entries[0].sessionStartedAt)} 开始</summary>
        <ol class="music-library-tracks">${entries.slice().reverse().map(({ ordinal, startedAt, sequence, track }) =>
          `<li value="${ordinal}"><div><strong class="track-vip-title"><bdi>${ordinal}. ${esc(track.title)}</bdi>${trackVipBadge(track)}</strong>
            <span>${esc(track.artist)} · ${trackTime.format(startedAt)} · ${track.requestedBy ? esc(track.requestedBy) + ' 点歌' : '点歌人未记录'}</span></div>
            <button type="button" class="button outline" data-recap-sequence="${sequence}" data-track="${esc(track.id)}"></button></li>`).join('')}</ol>
        </details>`;
    }).join('');
  }

  async load(older = false, trigger) {
    const client = this.client;
    if (!client || this.read) return;
    const request = this.read = new AbortController();
    const revision = this.state.recapRevision;
    this.status.textContent = '正在读取…';
    if (document.activeElement === trigger) this.status.focus({ preventScroll: true });
    this.update(this.state);
    let failed = false;
    let focusedSession;
    let focusedSequence;
    try {
      const page = await client.readRoomRecaps(older ? this.before : null, request.signal);
      if (request.signal.aborted) return;
      if (!older) { this.entries.clear(); this.loadedRevision = revision; }
      for (const entry of page.entries) this.entries.set(entry.sequence, entry);
      this.before = page.before;
      this.retryOlder = null;
      this.more.hidden = !page.before;
      this.more.textContent = '加载更早曲目';
      const active = document.activeElement;
      if (this.sessions.contains(active)) {
        focusedSession = active.closest('details')?.dataset.session;
        focusedSequence = active.dataset.recapSequence;
      }
      this.render();
      this.status.textContent = this.entries.size ? '' : '还没有场次记录。下一次在这个房间开播时，歌曲会出现在这里。';
    } catch (error) {
      if (request.signal.aborted) return;
      failed = true;
      this.status.textContent = error.message || '读取失败。';
      this.more.hidden = false;
      this.more.textContent = '重试读取';
      this.retryOlder = older;
    } finally {
      if (this.read === request) {
        this.read = null;
        if (client === this.client && this.dialog.open) {
          this.update(client.getState());
          if (this.dialog.open && focusedSession) {
            const section = this.sessions.querySelector(`[data-session="${CSS.escape(focusedSession)}"]`);
            const record = focusedSequence && section?.querySelector(`[data-recap-sequence="${CSS.escape(focusedSequence)}"]:enabled`);
            const destination = record || section?.querySelector('summary') || this.sessions.querySelector('summary') || this.closeButton;
            destination.focus({ preventScroll: true });
          } else if (this.dialog.open && trigger && document.activeElement === this.status) {
            const canUseMore = !this.more.hidden && !this.more.disabled && (failed || trigger === this.more);
            const destination = canUseMore ? this.more : this.sessions.querySelector('summary') || this.closeButton;
            destination.focus();
          }
        }
      }
    }
  }

  async click(event) {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.recap === 'close') { await dismissDialog(this.dialog); return; }
    if (button.dataset.recap === 'refresh') { await this.load(false, button); return; }
    if (button.dataset.recap === 'more') {
      await this.load(this.retryOlder ?? true, button);
      return;
    }
    const sequence = Number(button.dataset.recapSequence);
    const entry = this.entries.get(sequence);
    const client = this.client;
    if (!entry || !client || this.pending !== null) return;
    if (document.activeElement === button) button.closest('details')?.querySelector('summary')?.focus();
    this.pending = sequence;
    this.update(this.state);
    try {
      await client.enqueueRecapTrack(entry.track.id, sequence);
      if (this.client === client && this.dialog.open) this.status.textContent = `已点《${entry.track.title}》。`;
    } catch (error) {
      if (this.client === client && this.dialog.open) this.status.textContent = error.message;
    } finally {
      if (this.client === client && this.dialog.open) {
        this.pending = null;
        this.update(client.getState());
      }
    }
  }
}
