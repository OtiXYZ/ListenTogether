// Keep native compositor timing at display rate. For 60 fps hold samples of the
// same curve, so the duration and the positions of adjacent panels still match.
let rate = 'display';
const easingCache = new Map();

export function animationRate() {
  return rate;
}

export function motionEasing(duration, easing) {
  if (rate !== '60' || !duration) return easing;
  const samples = Math.max(1, Math.round(duration * 60 / 1000));
  if (!globalThis.CSS?.supports('animation-timing-function', 'linear(0, 1)')) return `steps(${samples}, end)`;
  const points = easing.match(/^cubic-bezier\((.*)\)$/)?.[1].split(',').map(Number);
  if (points?.length !== 4) return easing;
  const key = samples + ':' + easing;
  if (easingCache.has(key)) return easingCache.get(key);
  const [x1, y1, x2, y2] = points;
  const cubic = (t, a, b) => 3 * t * (1 - t) * ((1 - t) * a + t * b) + t ** 3;
  const stops = [];
  for (let i = 0; i < samples; i++) {
    // Invert x(t) to sample eased progress at evenly spaced times.
    let lo = 0, hi = 1;
    for (let j = 0; j < 16; j++) {
      const t = (lo + hi) / 2;
      if (cubic(t, x1, x2) < i / samples) lo = t;
      else hi = t;
    }
    const value = i === 0 ? 0 : cubic(lo, y1, y2).toFixed(6);
    stops.push(value + ' ' + (100 * i / samples).toFixed(5) + '% ' + (100 * (i + 1) / samples).toFixed(5) + '%');
  }
  const result = 'linear(' + stops.join(', ') + ', 1 100%)';
  easingCache.set(key, result);
  return result;
}

export function applyAnimationRate(value) {
  rate = value === '60' ? '60' : 'display';
  const root = document.documentElement;
  root.dataset.animationRate = rate;
  const curves = [
    ['--dialog-slide-easing', 320, 'cubic-bezier(.22,.72,.24,1)'],
    ['--player-enter-easing', 340, 'cubic-bezier(.22,.72,.24,1)'],
    ['--player-view-easing', 420, 'cubic-bezier(.25,.75,.24,1)'],
    ['--lyric-line-easing', 550, 'cubic-bezier(.25,.1,.25,1)'],
  ];
  for (const [property, duration, curve] of curves) {
    if (rate === '60') root.style.setProperty(property, motionEasing(duration, curve));
    else root.style.removeProperty(property);
  }
  return rate;
}

// Keep the remainder when the display frequency is not a multiple of 60.
export function nextMotionFrame(callback) {
  let previous;
  function tick(now) {
    if (rate === '60') {
      const interval = 1000 / 60;
      const elapsed = now - previous;
      if (elapsed < interval - .5) return requestAnimationFrame(tick);
      previous = Number.isFinite(elapsed) ? previous + Math.max(1, Math.floor((elapsed + .5) / interval)) * interval : now;
    } else previous = undefined;
    callback(now);
  }
  return () => requestAnimationFrame(tick);
}
