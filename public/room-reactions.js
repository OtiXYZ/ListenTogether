import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

const pulses = ['喜欢', '好听', '太燃', '感动', '鼓掌'];
export const roomReactionEntry = '<button type="button" class="rr-entry" aria-haspopup="dialog" aria-label="听歌互动"><span class="rr-live" role="status"></span><strong>互动</strong></button>';
const preferenceKey = 'room-reactions.display.v1';

export function activeReactions(events, now) {
  return events.filter(event => event.expires > now && pulses.includes(event.label));
}

function panel(icon) {
  const dialog = document.createElement('dialog');
  dialog.className = 'room-reactions';
  dialog.setAttribute('aria-labelledby', 'rr-title');
  dialog.innerHTML = `
    <header class="dialog-header"><h2 id="rr-title">听歌互动</h2><button class="icon-button" type="button" data-close aria-label="关闭听歌互动">${icon('close')}</button></header>
    <div class="dialog-body rr-body">
      <div class="rr-feed" role="status" aria-atomic="true"></div>
      <div class="rr-pulses" role="group" aria-label="轻反应">
        ${pulses.map(label => `<button class="button outline" type="button" data-pulse="${label}">${label}</button>`).join('')}
      </div>
      <div class="rr-replay"><div><strong>重播这首歌</strong><span></span></div><button class="button primary" type="button" data-replay>再来一次</button></div>
      <p class="rr-status" role="status"></p>
      <footer>
        <label class="ms-settings-switch"><span>显示房间互动</span><input type="checkbox" role="switch" data-show><span class="ms-switch-track" aria-hidden="true"></span></label>
        <label class="ms-settings-switch"><span>轻反应动画</span><input type="checkbox" role="switch" data-animate><span class="ms-switch-track" aria-hidden="true"></span></label>
      </footer>
    </div>`;
  document.body.append(dialog);
  return dialog;
}

export function createRoomReactions(lyrics, send, icon) {
  const dialog = panel(icon);
  const get = selector => dialog.querySelector(selector);
  const status = get('.rr-status');
  const show = get('[data-show]');
  const animate = get('[data-animate]');
  const replay = get('[data-replay]');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let state, key, pending, pulseUntil = 0;
  // The stream and the command response can carry the same event. Keep
  // animation receipts across transient disconnects and shell remounts.
  const animated = new Set();
  let preferences = {};
  try { preferences = JSON.parse(localStorage.getItem(preferenceKey)) || {}; } catch { /* session only */ }
  show.checked = preferences.show !== false;
  animate.checked = preferences.animate !== false;
  const header = lyrics.$('.lp-header');
  header.insertAdjacentHTML('beforeend', roomReactionEntry);
  function open() {
    if (!key || dialog.open || !state.connected) return;
    status.textContent = '';
    openSlidingDialog(dialog, 'up');
    render();
  }
  document.addEventListener('click', event => {
    if (event.target.closest('.rr-entry')) open();
  });
  get('[data-close]').onclick = () => dismissDialog(dialog);
  for (const choice of [show, animate]) choice.onchange = () => {
    try { localStorage.setItem(preferenceKey, JSON.stringify({ show: show.checked, animate: animate.checked })); }
    catch { /* The current tab can still opt out. */ }
    render();
  };
  function render() {
    const entries = document.querySelectorAll('.rr-entry');
    header.querySelector('.lp-context').hidden = Boolean(key);
    for (const button of entries) {
      button.hidden = !key;
      button.disabled = !state?.connected;
    }
    if (!key) {
      for (const button of entries) {
        button.querySelector('.rr-live').textContent = '';
        button.removeAttribute('title');
      }
      get('.rr-feed').textContent = '';
      delete get('.rr-feed').dataset.view;
      return;
    }
    const now = state.serverNow;
    const events = show.checked && state.connected ? activeReactions(state.reactions.events, now) : [];
    const poll = state.reactions.replay;
    const proposal = state.connected && poll && poll.expires > now ? poll : null;
    const count = proposal ? proposal.yes.length + '/' + state.threshold : '';
    const latest = events.at(-1);
    const message = latest ? latest.name + ' · ' + latest.label : '';
    const motion = animate.checked && !reduced.matches && latest && !document.hidden;
    const arriving = motion && !animated.has(latest.id);
    if (latest) animated.add(latest.id);
    for (const id of animated) {
      if (!state.reactions.events.some(event => event.id === id)) animated.delete(id);
    }
    for (const button of entries) {
      const live = button.querySelector('.rr-live');
      if (live.textContent !== message) live.textContent = message;
      button.title = message || '听歌互动';
      button.querySelector('strong').textContent = proposal ? '重播 ' + count : '互动';
      if (arriving) {
        live.getAnimations?.().forEach(animation => animation.cancel());
        live.animate?.([{ opacity: 0.4, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], 240);
      } else if (!motion) live.getAnimations?.().forEach(animation => animation.cancel());
    }
    if (!dialog.open) return;
    const feed = get('.rr-feed');
    const recent = events.slice(-3);
    const view = recent.map(event => event.id).join(',') || String(show.checked);
    if (feed.dataset.view !== view) {
      feed.dataset.view = view;
      feed.replaceChildren();
      if (!recent.length) feed.textContent = show.checked ? '还没有人发送轻反应' : '已隐藏本机互动';
      for (const event of recent) {
        const line = document.createElement('div');
        const sender = document.createElement('bdi');
        sender.textContent = event.name;
        line.append(sender, event.label);
        feed.append(line);
      }
    }
    animate.disabled = !show.checked || reduced.matches;
    animate.previousElementSibling.textContent = reduced.matches ? '系统已减少动态效果' : '轻反应动画';
    const busy = !state.connected || Boolean(pending);
    if (!state.connected) status.textContent = '连接已中断，正在等待房间同步。';
    for (const button of dialog.querySelectorAll('[data-pulse]')) button.disabled = busy || now < pulseUntil;
    get('.rr-replay').classList.toggle('rr-proposed', Boolean(proposal));
    const voted = proposal?.yes.includes(state.user.username);
    replay.textContent = proposal ? voted ? '已同意' : '同意重播' : '再来一次';
    replay.disabled = busy || voted || state.members.length < 2;
    get('.rr-replay strong').textContent = proposal ? proposal.host + ' 提议重播' : '重播这首歌';
    get('.rr-replay span').textContent = proposal
      ? `${count} 票 · ${Math.ceil((proposal.expires - now) / 1000)} 秒`
      : state.members.length < 2 ? '等另一位听众加入' : `重播本曲需 ${state.threshold} 票 · 30 秒内有效`;
  }
  async function submit(action, payload) {
    if (!key || pending || !state.connected) return;
    const job = pending = {};
    status.textContent = '正在发送…';
    render();
    try {
      const reply = await send(action, payload);
      if (pending !== job) return;
      if (action === 'room-reaction') {
        pulseUntil = reply.serverTime + 2000;
        status.textContent = '已发送 · 2 秒后可再发';
      } else status.textContent = reply.replayed ? '已通过，正在重播' : '已同意重播';
    } catch (error) {
      if (pending === job) status.textContent = error.message || '发送失败，请重试。';
    } finally {
      if (pending === job) { pending = null; render(); }
    }
  }
  get('.rr-pulses').onclick = event => {
    if (event.target.dataset.pulse) void submit('room-reaction', { label: event.target.dataset.pulse });
  };
  replay.onclick = () => {
    const proposal = state.reactions.replay;
    const active = proposal && proposal.expires > state.serverNow;
    void submit('room-replay', { proposalId: active ? proposal.id : null });
  };

  return next => {
    state = next;
    const nextKey = next?.joinedRoom && next.currentId && next.reactions && !next.scopeChanging
      ? JSON.stringify([next.scopeVersion, next.joinedRoom.id, next.currentId, next.reactions.run]) : null;
    if (key !== nextKey) {
      key = nextKey;
      pending = null;
      animated.clear();
      pulseUntil = 0;
      status.textContent = '';
      if (dialog.open) void dismissDialog(dialog);
    }
    render();
  };
}
