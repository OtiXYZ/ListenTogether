import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const endpoint = '/api/duo-space?zone=' + encodeURIComponent(zone);
const dateTime = value => new Date(value).toLocaleString('zh-CN', {
  timeZone: zone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const duration = ms => ms < 60000 ? Math.floor(ms / 1000) + ' 秒'
  : (ms >= 3600000 ? Math.floor(ms / 3600000) + ' 小时 ' : '') + Math.floor(ms / 60000 % 60) + ' 分';
const title = track => [track.title, track.artist].filter(Boolean).join(' · ');
const disclosure = '同意后，双方在同一个一起听房间播放时，会记录共同听到的歌曲、日期和时长。只有你们能看到，任何一方都能暂停记录、清空共听或解除关系。';
const pages = { overview: '共听', list: '歌单', notes: '留歌', privacy: '隐私' };
const confirmations = {
  unlink: '解除后将永久删除双方的共听记录、歌单、喜欢和留歌。再次建立需要重新邀请。',
  clear: '将永久清空双方的共听记录。已加入歌单、喜欢或留歌的歌曲会保留。',
  accept: disclosure + '每人只能加入一个空间，其他邀请将失效。',
};

export class DuoSpace {
  constructor({ escape, closeIcon, apiRequest, trackById, playback, play }) {
    this.esc = escape;
    this.api = data => apiRequest(endpoint, data && { method: 'POST', body: data });
    this.lookup = trackById;
    this.playback = playback;
    this.play = play;
    const dialog = this.dialog = document.createElement('dialog');
    dialog.className = 'music-library-dialog duo-space';
    dialog.setAttribute('aria-labelledby', 'duo-title');
    dialog.innerHTML = `<header class="dialog-header"><h2 id="duo-title">双人专属空间</h2>
      <button type="button" class="icon-button" data-duo="close" aria-label="关闭">${closeIcon}</button></header>
      <div class="dialog-body"><div class="duo-actions">
        <span role="status" tabindex="-1"></span><button data-duo="refresh">刷新</button>
      </div><div class="duo-content"></div></div>`;
    this.content = dialog.querySelector('.duo-content');
    this.status = dialog.querySelector('[role=status]');
    dialog.addEventListener('close', () => {
      if (!dialog.open) this.clear();
    });
    dialog.addEventListener('click', event => {
      const button = event.target.closest('[data-duo]');
      if (!button) return;
      if (button.dataset.duo === 'close') return void dismissDialog(dialog);
      if (!this.busy) this.click(button);
    });
    dialog.addEventListener('submit', event => {
      event.preventDefault();
      if (this.busy) return;
      const form = event.target;
      const fields = Object.fromEntries(new FormData(form));
      const action = event.submitter?.dataset.send || form.dataset.form;
      if (action === 'add') delete fields.note;
      void this.load({ action, ...fields });
    });
    document.addEventListener('visibilitychange', () => {
      if (!dialog.open || !this.data?.pair) return;
      // Revalidate before displaying either person's content again after
      // background suspension, including a partner's unlink in another tab.
      this.content.hidden = document.hidden;
      if (!document.hidden) void this.load(null, true);
    });
    document.body.append(dialog);
  }

  clear() {
    this.token = null;
    this.busy = false;
    this.data = null;
    this.confirm = null;
    this.content.hidden = false;
    this.content.replaceChildren();
    this.status.textContent = '';
    this.dialog.scrollTop = 0;
    clearInterval(this.refresh);
  }

  reset() {
    this.clear();
    this.dialog.close();
    clearInterval(this.ticker);
    this.ticker = null;
    this.wasPlaying = false;
    this.user = null;
    this.pairId = null;
    this.room = null;
  }

  observe(state) {
    if (this.user !== state.user.username) {
      this.reset();
      this.user = state.user.username;
    }
    const room = state.joinedRoom?.id;
    if (room === this.room) return;
    this.room = room;
    clearInterval(this.ticker);
    if (room) {
      this.checkAt = 0;
      void this.sample();
      this.ticker = setInterval(() => void this.sample(), 5000);
    }
  }

  async sample() {
    if (this.sampling) return;
    const { client, audio } = this.playback();
    const state = client?.getPlaybackState();
    if (!state?.joinedRoomId || state.scopeChanging || !state.connected) return;
    this.sampling = true;
    try {
      if (!this.pairId && Date.now() >= this.checkAt) {
        this.checkAt = Date.now() + 60000;
        const status = await this.api({ action: 'status', owner: this.user });
        if (client !== this.playback().client || !status.active) return;
        this.pairId = status.id;
      }
      if (!this.pairId) return;
      const source = audio?.getStatus();
      const playing = source?.state === 'playing' && source.currentId === state.currentId
        && state.playing && !state.muted && state.volume > 0 && !state.localRoomPaused && !state.transition
        && audio.audio.readyState >= 3 && !audio.audio.seeking && !audio.audio.paused && !audio.audio.muted;
      if (!playing && !this.wasPlaying) return;
      this.wasPlaying = playing;
      const id = this.pairId;
      const result = await this.api({ action: 'pulse', owner: this.user, id, roomId: state.joinedRoomId,
        ...(playing && { trackId: state.currentId, playbackVersion: state.playbackVersion, position: audio.currentTime }) });
      if (client === this.playback().client && this.pairId === id && !result.active) {
        this.pairId = null;
        if (this.dialog.open && !this.busy) void this.load();
      }
    } catch { /* Missed confirmations expire on the server. */ }
    finally { this.sampling = false; }
  }

  open() {
    if (this.dialog.open) return;
    this.clear();
    this.page = 'overview';
    this.limit = 10;
    openSlidingDialog(this.dialog, 'up');
    void this.load();
    this.refresh = setInterval(() => {
      if (!this.busy && !document.hidden) void this.load(null, true);
    }, 12000);
  }

  async load(change, passive = false) {
    const token = this.token = {};
    this.busy = true;
    if (!passive) this.status.textContent = change ? '正在保存…' : '正在刷新…';
    const pair = this.data?.pair;
    try {
      const data = await this.api(change ? { id: pair?.id, version: pair?.version, owner: this.user, ...change } : undefined);
      if (this.token !== token) return;
      if (data.owner !== this.user) {
        this.reset();
        return;
      }
      this.pairId = data.pair?.together ? data.pair.id : null;
      const same = pair && pair.id === data.pair?.id;
      if (!same) this.page = 'overview';
      if (passive && same && pair.version === data.pair.version && this.data.blocked === data.blocked) {
        const advanced = data.pair.duration !== pair.duration;
        this.data = data;
        if (advanced && this.page === 'overview' && !this.confirm) this.render();
        return;
      }
      if (passive && same && this.page === 'notes' && this.content.querySelector('textarea')?.value) {
        this.status.textContent = '对方更新了空间，请刷新后再留言。';
        return;
      }
      if (passive && !pair && !data.pair && JSON.stringify(data.invites) === JSON.stringify(this.data?.invites)
          && data.blocked === this.data?.blocked) return;
      this.confirm = null;
      this.data = data;
      this.render();
      this.status.textContent = change ? '已更新' : passive ? '空间已更新' : '';
    } catch (error) {
      if (this.token !== token) return;
      this.status.textContent = error.message;
      if (error.status === 401 || error.status === 403 || error.status === 409 || passive) {
        this.content.replaceChildren();
        this.data = null;
        if (error.status === 409 && change) void this.load();
      }
    } finally {
      if (this.token === token) {
        this.busy = false;
        this.content.hidden = document.hidden;
      }
    }
  }

  async click(button) {
    const { duo: action, id, track } = button.dataset;
    const pair = this.data?.pair;
    if (action === 'refresh') return this.load();
    if (action === 'page' || action === 'more' || action === 'back') {
      if (action === 'page') {
        this.page = id;
        this.dialog.scrollTop = 0;
      }
      if (action === 'more') this.limit += 20;
      this.confirm = null;
      this.render();
      return;
    }
    if (action === 'play') {
      this.busy = true;
      const token = this.token;
      try {
        const room = this.playback().client.getPlaybackState().joinedRoomId;
        const ok = await this.play(track, pair.id);
        if (token === this.token) this.status.textContent = ok === false ? '请先连接播放器。' : room ? '已点到当前房间' : '已选择播放';
      } catch (error) {
        if (token === this.token) this.status.textContent = error.message;
      } finally { if (token === this.token) this.busy = false; }
      return;
    }
    if (Object.hasOwn(confirmations, action)) {
      this.confirm = { action, id: id || pair.id };
      this.render();
      return;
    }
    if (action === 'confirm') return this.load(this.confirm);
    await this.load({ action, id: id || pair?.id, trackId: track,
      ...(action === 'privacy' && { blocked: !this.data.blocked }),
      ...(action === 'record' && { enabled: !pair.recording }) });
  }

  button(action, label, id = '', track = '', primary = false) {
    return `<button data-duo="${action}" data-id="${this.esc(id)}" data-track="${this.esc(track)}"
      class="${primary ? 'duo-main' : ''}">${this.esc(label)}</button>`;
  }

  render() {
    const focused = document.activeElement;
    const b = this.button.bind(this);
    const { pair, blocked, invites } = this.data;
    const e = this.esc;
    const privacy = b('privacy', blocked ? '允许收到邀请' : '关闭邀请并清空待处理邀请');
    if (this.confirm) {
      const { action, id } = this.confirm;
      const partner = pair?.partner ?? invites.find(item => item.id === id)?.partner;
      this.content.innerHTML = `<section><h3>${action === 'accept' ? '与 ' + e(partner) + ' 建立空间？' : action === 'clear' ? '清空共听记录？' : '解除双人关系？'}</h3>
        <p>${confirmations[action]}</p><div class="duo-actions">${b('back','返回')}${b('confirm', '确认' + ({accept:'接受',clear:'清空',unlink:'解除'})[action],'','',true)}</div></section>`;
      this.content.querySelector('button').focus();
      return;
    }
    if (!pair) {
      const outgoing = invites.some(item => !item.incoming);
      this.content.innerHTML = `<section class="duo-hero"><h3>邀请一位听友</h3>
        <p>${disclosure}</p><p>喜欢只取空间内的标记。独听记录、个人歌单和会员授权仅自己可用。</p></section>
        ${invites.map(item => `<section><h3>${e(item.partner)} ${item.incoming ? '邀请你' : '· 等待回应'}</h3>
          <p>${e(dateTime(item.expires))} 前有效</p><div class="duo-actions">
          ${item.incoming ? b('reject','拒绝',item.id) + b('accept','接受邀请',item.id,'',true) : b('cancel','撤销邀请',item.id)}</div></section>`).join('')}
        ${blocked ? '<p>已关闭邀请。重新开启后可发送和接收邀请。</p>' : outgoing ? '' : `<form data-form="invite">
          <label>对方的账号名<input class="text-input" name="target" required maxlength="16" autocomplete="off" placeholder="输入完整名字"></label>
          <p>邀请 24 小时有效。双方同意后开始记录，每人可加入一个空间。</p>
          <button class="duo-main" type="submit">发送邀请</button></form>`}
        <div>${privacy}</div>`;
    } else {
      const content = { overview: () => this.overview(pair), list: () => this.playlist(pair),
        notes: () => this.notes(pair), privacy: () => `<section><h3>共听记录</h3>
        <p>${disclosure}</p><p>暂停后保留已有记录。任何一方都可以清空。空间里的喜欢、歌单和留言由你主动分享。</p>
        <div class="duo-actions">${b('record',pair.recording ? '暂停记录' : '允许记录')}${b('clear','清空共听记录')}</div></section>
        <section><h3>关系管理</h3><div class="duo-actions">${privacy}${b('unlink','解除关系')}</div></section>` };
      this.content.innerHTML = `<div class="duo-heading"><strong>我和 ${e(pair.partner)}</strong><small>${pair.together ? '已允许记录' : '共听记录已暂停'}</small></div>
        <nav aria-label="空间页面">${Object.entries(pages).map(([key,label]) =>
          `<button data-duo="page" data-id="${key}" aria-pressed="${key === this.page}">${label}</button>`).join('')}</nav>
        ${content[this.page]()}`;
    }
    if (focused?.dataset.duo && !focused.isConnected) {
      const replacement = [...this.content.querySelectorAll('button')].find(item => item.dataset.duo === focused.dataset.duo
        && item.dataset.id === focused.dataset.id && item.dataset.track === focused.dataset.track);
      (replacement || this.status).focus({ preventScroll: true });
    }
  }

  song(pair, track, detail = '') {
    if (!track) return '';
    const e = this.esc;
    const b = (action,label) => this.button(action,label,'',track.id);
    const liked = pair.mine.includes(track.id);
    return `<div class="duo-song"><div><strong>${e(track.title)}</strong><small>${e(track.artist)}${detail ? ' · ' + e(detail) : ''}</small></div>
      <div class="duo-actions">${b('play', this.playback().client.getPlaybackState().joinedRoomId ? '点到房间' : '播放')}
      ${b(liked ? 'unlike' : 'like', liked ? '取消喜欢' : '喜欢')}
      ${pair.playlist.includes(track.id) ? b('remove','移出歌单') : b('add','加入歌单')}</div></div>`;
  }

  overview(pair) {
    const e = this.esc;
    const all = new Map([...pair.songs, ...pair.tracks].map(t => [t.id, t]));
    return `<section class="duo-hero"><small>从 ${e(dateTime(pair.joined))} 开始</small>
      <div class="duo-metrics"><div><strong>${duration(pair.duration)}</strong>累计共听</div>
      <div><strong>${pair.songs.length} 首</strong>一起听过</div>
      <div><strong>${pair.score == null ? '样本不足' : pair.score + '%'}</strong>音乐合拍度</div></div>
      <p>${pair.first ? '首次共听 · ' + e(dateTime(pair.first.at)) + ' · ' + e(title(pair.first.track)) : '还没有首次共听。双方允许记录后，加入同一个一起听房间并持续播放。'}</p></section>
      <section><h3>共同喜欢 · ${pair.common.length}</h3>
      <p>合拍度 = 两人都喜欢的歌曲数 ÷ 至少一人喜欢的歌曲数。仅使用空间内标记的喜欢，双方各标记过且合计至少 3 首不同的歌后计算。当前样本 ${pair.sample} 首。</p>
      ${pair.common.map(id => this.song(pair,all.get(id))).join('')}</section>
      <section><h3>共听日历</h3><p>${e(pair.zone)} · 只统计双方播放进度重叠的时间，弱网可能少计。</p>
      <div class="duo-calendar">${pair.days.map(day => `<div><small>${e(day.date)}</small>${duration(day.ms)}</div>`).join('') || '还没有共听日。'}</div></section>
      <section><h3>最常一起听</h3>${pair.songs.length ? this.song(pair,pair.songs[0],pair.songs[0].count + ' 次') : '<p>有了共听记录后，这里会显示最常听的歌。</p>'}</section>
      <section><h3>一起听过的歌</h3>${pair.songs.slice(0,this.limit).map(song => this.song(pair,song,song.count + ' 次 · ' + duration(song.duration))).join('') || '<p>还没有一起听过的歌。</p>'}
        ${pair.songs.length > this.limit ? this.button('more','显示更多') : ''}</section>`;
  }

  picker(pair, gift) {
    const favorites = this.playback().client.getState().liked.map(id => this.lookup(id)).filter(Boolean);
    const choices = new Map([...pair.songs, ...pair.tracks, ...favorites].filter(t => gift || !pair.playlist.includes(t.id)).map(t => [t.id,t]));
    return `<form data-form="${gift ? 'gift' : 'add'}">
      <label>从共听或我的收藏中选一首<select class="text-input" required name="trackId"><option value="">请选择歌曲</option>
      ${[...choices.values()].map(t => `<option value="${this.esc(t.id)}">${this.esc(title(t))}</option>`).join('')}</select></label>
      ${gift ? '<label>想说的话<textarea class="text-input" name="note" maxlength="120" rows="2" placeholder="写下听到这首歌时想到的事"></textarea></label>' : ''}
      <p>仅分享选中的歌曲信息。播放使用收听者自己的音源权限。</p>
      <button type="submit" class="duo-main">${gift ? pair.sent ? '替换我的留歌' : '留给对方' : '加入共编歌单'}</button></form>`;
  }

  playlist(pair) {
    return `${this.picker(pair,false)}<section><h3>共编歌单 · ${pair.playlist.length}</h3>
      ${pair.playlist.map(id => this.song(pair,pair.tracks.find(t => t.id === id))).join('') || '<p>你们都可以加歌或移除歌曲。先收藏一首歌，再来这里选择。</p>'}</section>
      <section><h3>我在空间里喜欢的歌</h3>${pair.mine.map(id => this.song(pair,pair.tracks.find(t => t.id === id))).join('') || '<p>点歌曲旁的「喜欢」来参与合拍度计算。</p>'}</section>`;
  }

  notes(pair) {
    const card = (gift, label) => `<section><h3>${label}</h3>${gift ? `<p>${this.esc(gift.note)}</p><small>${this.esc(dateTime(gift.at))}</small>${this.song(pair,pair.tracks.find(t => t.id === gift.id))}` : '<p>还没有留歌。</p>'}</section>`;
    return card(pair.received, '对方留给我的歌') + this.picker(pair,true) + card(pair.sent, '我留给对方的歌')
      + (pair.sent ? this.button('withdraw','撤回留歌') : '');
  }
}
