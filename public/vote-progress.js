import { roomCanAdvance } from './room-playback.js';
const fillEasing = 'cubic-bezier(.22, .75, .25, 1)';
const bubbles = [
  { size: 5, top: 29 },
  { size: 3, top: 73 },
  { size: 4, top: 45 },
  { size: 3, top: 24 },
  { size: 4, top: 65 },
];

export function voteProgressMarkup() {
  const bubbleMarkup = bubbles.map(({ size, top }, index) =>
    `<i class="vote-progress-bubble" style="--vote-bubble-size:${size}px;top:${top}%;--vote-bubble-phase:${-index / bubbles.length}"></i>`).join('');
  return `<span class="vote-progress-fill" aria-hidden="true">${bubbleMarkup}</span>
    <span class="vote-progress-icon" aria-hidden="true"></span>
    <span class="vote-progress-label"></span><small class="vote-progress-count"></small>`;
}

export class VoteProgress {
  constructor(icon) {
    this.icon = icon;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  }

  destroy() {
    this.animation?.cancel();
    this.animation = null;
    this.completing = false;
    this.button = null;
    this.state = null;
    this.fill = this.glyph = this.label = this.count = null;
  }

  update(button, state) {
    if (!button) {
      if (this.button) this.destroy();
      return;
    }
    if (this.button !== button) {
      this.destroy();
      this.button = button;
      this.fill = button.querySelector('.vote-progress-fill');
      this.glyph = button.querySelector('.vote-progress-icon');
      this.count = button.querySelector('.vote-progress-count');
      this.label = button.querySelector('.vote-progress-label');
    }

    const threshold = state.threshold || 1;
    const votes = Math.min(threshold, state.votes.length);
    const available = state.connected !== false && roomCanAdvance(state);
    const voted = state.votes.includes(state.user.username);
    const lastSkip = state.lastVoteSkip;
    const previous = this.state;
    if (previous && previous.trackId === state.currentId && previous.votes === votes && previous.threshold === threshold
        && previous.available === available && previous.voted === voted && previous.skipRevision === lastSkip?.revision) return;

    const completed = previous?.trackId && lastSkip && lastSkip.revision > (previous.skipRevision ?? -1)
      && lastSkip.fromTrackId === previous.trackId && lastSkip.toTrackId === state.currentId;
    const from = this.animation && this.button.getClientRects().length
      ? this.fill.getBoundingClientRect().width / this.button.getBoundingClientRect().width
      : previous?.progress || 0;
    const next = { trackId: state.currentId, votes, threshold, available, voted, progress: votes / threshold, skipRevision: lastSkip?.revision };
    this.state = next;

    // Membership changes and votes for the next track can arrive while the full bar is still visible.
    if (this.completing && !completed && previous.trackId === next.trackId) return;
    this.animation?.cancel();
    this.animation = null;
    const visible = button.getClientRects().length > 0;
    this.completing = Boolean(completed && visible);
    if (this.completing) {
      this.paint({ ...next, votes: lastSkip.threshold, threshold: lastSkip.threshold, progress: 1 }, true);
      const full = { width: '100%' };
      const reduced = this.reducedMotion.matches;
      const frames = reduced ? [full, full] : [
        { width: `${from * 100}%`, easing: fillEasing },
        { ...full, offset: .6 },
        full,
      ];
      this.animate(frames, { duration: reduced ? 180 : 460 }, () => {
        this.completing = false;
        this.paint(this.state);
      });
      return;
    }

    this.paint(next);
    if (visible && !this.reducedMotion.matches && previous?.trackId === next.trackId && from !== next.progress) {
      this.animate([{ width: `${from * 100}%` }, { width: `${next.progress * 100}%` }], { duration: 280, easing: fillEasing });
    }
  }

  paint({ votes, threshold, available, voted, progress }, complete = false) {
    const button = this.button;
    this.fill.style.width = `${progress * 100}%`;
    button.classList.toggle('vote-progress-bubbling', available && progress > 0 && progress < 1);
    button.classList.toggle('vote-progress-complete', complete);
    button.classList.toggle('vote-progress-voted', available && voted && !complete);
    button.disabled = !available || voted || complete;
    const label = complete ? '投票通过' : voted ? '已投票' : '投票切歌';
    const glyph = complete || voted ? 'check' : 'next';
    if (this.glyph.dataset.icon !== glyph) {
      this.glyph.innerHTML = this.icon(glyph);
      this.glyph.dataset.icon = glyph;
    }
    this.label.textContent = label;
    this.count.textContent = `${votes}/${threshold}`;
    button.setAttribute('aria-label', `${label}，${votes}票，共需${threshold}票`);
  }

  animate(frames, timing, onFinish) {
    const animation = this.fill.animate(frames, timing);
    this.animation = animation;
    animation.onfinish = () => {
      if (this.animation !== animation) return;
      this.animation = null;
      onFinish?.();
    };
  }
}
