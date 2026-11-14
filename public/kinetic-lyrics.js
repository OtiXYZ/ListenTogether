const layouts = [
  { name: 'wide',  focus: [0, 0, 0, -.6], arc: [-3, 3.5, .33, 2.8, -2], old: [-1, -15, -3.2, -4, 2], fresh: [2, 17, -2.6, 7, -2], sweep: [22, -5], before: .70, after: 1.08, flare: .16 },
  { name: 'steps', focus: [1.5, 2.1, -1.9, .7], arc: [6.4, -3.5, .12, -6, 1.9], old: [-14, -18, -3.4, -12, -3], fresh: [12, 16, -1.99, 17, 3.5], sweep: [30, -15], before: .59, after: .88, flare: .31 },
  { name: 'slash', focus: [0, -.7, -2.2, -.3], arc: [-7, 5.2, .15, 8.2, -3.1], old: [-17, -35, -3.25, -15, 6], fresh: [18, 23, -1.9, 21, -5.6], sweep: [-39, 17], before: .59, after: 1.04, flare: .48 },
  { name: 'up',    focus: [-1, -3.2, 1.4, -.4], arc: [1, -9.1, .06, 3, -1.8], old: [1, -40, -2.25, 2, -2], fresh: [-4, 32, -1.76, -6, 2], sweep: [4, -34], before: .74, after: 1.07, flare: .20 },
];
const animationSpeed = 1.3;
const driftAmplitude = 3.5;
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const lerp = (from, to, amount) => from + (to - from) * amount;
const smooth = value => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};
const ease = t => t ** 3 * (10 + t * (-15 + 6 * t));
const chineseWords = 'Segmenter' in Intl ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
const div = className => Object.assign(document.createElement('div'), { className });

function typography(text) {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  const length = [...text].length;
  const words = cjk && chineseWords
    ? [...chineseWords.segment(text)].filter(item => item.isWordLike).map(item => item.segment)
    : text.trim().split(/\s+/);
  const last = words.at(-1) || text;
  const emphasis = cjk && last.length === 1 && words.length >= 3 ? words.slice(-2).join('') : last;
  const split = text.lastIndexOf(emphasis);
  return {
    cjk, length, split: split > 0 && length > 4 ? split : text.length,
    echo: [...emphasis.replace(/[^\p{L}\p{N}]+$/u, '')].slice(0, cjk ? 4 : 12).join(''),
  };
}

function mountLayer(layout, inside) {
  const layer = div('lp-motion-shot');
  const camera = div('lp-motion-camera');
  const plane = div('lp-motion-plane');
  layer.dataset.layout = layout;
  plane.append(inside);
  camera.append(plane);
  layer.append(camera);
  return layer;
}

function makeShot(line, layout) {
  const type = typography(line.text);
  const face = div('lp-motion-face');
  const words = div('lp-motion-text');
  words.dataset.script = type.cjk ? 'cjk' : 'latin';
  words.dataset.length = type.length > (type.cjk ? 17 : 64) ? 'very-long'
    : type.length > (type.cjk ? 10 : 33) ? 'long' : 'short';
  if (type.split < line.text.length) {
    const pickup = document.createElement('span');
    pickup.textContent = line.text.slice(0, type.split);
    const emphasis = document.createElement('strong');
    emphasis.textContent = line.text.slice(type.split);
    words.append(pickup, emphasis);
  } else {
    words.textContent = line.text;
  }
  face.append(words);
  if (line.translation) {
    const translation = div('lp-motion-translation');
    translation.textContent = line.translation;
    face.append(translation);
  }

  const graphics = div('lp-motion-graphics');
  const echo = div('lp-motion-echo');
  echo.dataset.script = words.dataset.script;
  echo.textContent = type.echo;
  graphics.append(div('lp-motion-foil'), echo, div('lp-motion-band'),
    div('lp-motion-line'), div('lp-motion-stripes'), div('lp-motion-glint'));

  return {
    layout,
    art: mountLayer(layout.name, graphics),
    words: mountLayer(layout.name, face),
  };
}

function pose([x, y, z, yaw, roll], distance = 1) {
  return `translate3d(calc(var(--lp-motion-pan) * ${(x * distance).toFixed(3)}), ${(y * distance).toFixed(3)}%, calc(var(--lp-motion-depth) * ${(z * distance).toFixed(4)})) rotateY(${(yaw * distance).toFixed(3)}deg) rotateZ(${(roll * distance).toFixed(3)}deg)`;
}

function transitionAt(lines, time, index, duration) {
  for (const to of [index, index + 1]) {
    if (to < 1 || to >= lines.length) continue;
    const line = lines[to];
    const { layout } = line;
    const previousGap = line.time - lines[to - 1].time;
    if (previousGap <= 0) continue;
    const nextGap = (lines[to + 1]?.time ?? Math.max(duration, line.time + layout.after)) - line.time;
    const before = Math.min(layout.before / animationSpeed, previousGap * .40);
    const after = Math.min(layout.after / animationSpeed, nextGap * .53);
    const age = time - line.time;
    if (age < -before || age >= after) continue;
    const pre = clamp((age + before) / before);
    const post = clamp(age / after);
    const progress = (age + before) / (before + after);
    const bias = 1.22 * before / after;
    const travel = ease(progress / (progress + bias * (1 - progress)));
    const cross = smooth(age / (before * .92 + after * .52) + .64);
    return {
      to, pre, post, travel, cross,
      oldAlpha: (1 - .84 * cross) * (1 - smooth(post * 1.6)),
      light: Math.sin(pre * Math.PI) ** 2 * .095 + smooth(post * 6.25) * (1 - smooth((post - .16) / .57)),
    };
  }
  return null;
}

function place(shot, camera, plane, { alpha = 1, band = 1, light = 0, sweep = 0, lift = 0 } = {}) {
  for (const layer of [shot.art, shot.words]) {
    layer.style.setProperty('--camera', camera);
    layer.style.setProperty('--plane', plane);
  }
  const [x, y] = shot.layout.sweep;
  shot.art.style.setProperty('--visible-art', band.toFixed(4));
  shot.art.style.setProperty('--glint', light.toFixed(4));
  shot.art.style.setProperty('--glint-x', `${(x * sweep).toFixed(2)}cqw`);
  shot.art.style.setProperty('--glint-y', `${(y * sweep).toFixed(2)}cqh`);
  shot.art.style.setProperty('--echo-y', `${(-lift * 4).toFixed(3)}%`);
  shot.words.style.setProperty('--visible-words', alpha.toFixed(4));
  shot.words.style.setProperty('--lift', `${lift.toFixed(3)}%`);
}

/** Timed lyric cards share a camera pose, with all decoration behind the text. */
export class KineticLyrics {
  constructor(art, words) {
    if (!words) {
      const stage = art;
      art = stage.querySelector('.lp-motion-decor');
      words = stage.querySelector('.lp-motion-words');
    }
    this.art = art;
    this.words = words;
    this.shots = new Map();
    this.lines = [];
    this.visible = [];
  }

  setLines(lines, translations = []) {
    this.lines = lines.map((line, index) => ({
      ...line, translation: translations[index], layout: layouts[index % layouts.length],
    }));
    this.shots.clear();
    this.setVisible([]);
  }

  setVisible(indices) {
    if (this.visible.length === indices.length && this.visible.every((value, index) => value === indices[index])) return;
    const shots = indices.map(index => {
      if (!this.shots.has(index)) {
        const { layout } = this.lines[index];
        this.shots.set(index, makeShot(this.lines[index], layout));
      }
      return this.shots.get(index);
    });
    for (const cached of this.shots.keys()) {
      if (this.shots.size <= 8) break;
      if (!indices.includes(cached)) this.shots.delete(cached);
    }
    // Keep a node on screen when it changes role from incoming to current.
    for (const [container, key] of [[this.art, 'art'], [this.words, 'words']]) {
      const visible = shots.map(shot => shot[key]);
      for (const child of [...container.children]) {
        if (!visible.includes(child)) child.remove();
      }
      visible.forEach((node, index) => {
        if (container.children[index] !== node) container.insertBefore(node, container.children[index] ?? null);
      });
    }
    this.visible = indices;
  }

  render(time, index, duration, kick, still) {
    if (!this.lines.length) return;
    if (index < 0 && (still || this.lines[0].time - time >= .16)) {
      this.setVisible([]);
      return;
    }
    const motion = still ? null : transitionAt(this.lines, time, index, duration);
    const fromIndex = motion ? motion.to - 1 : Math.max(0, index);
    const toIndex = motion?.to ?? fromIndex;
    this.setVisible(motion ? [fromIndex, toIndex] : [toIndex]);
    const from = this.shots.get(fromIndex);
    const to = this.shots.get(toIndex);
    const fromTime = this.lines[fromIndex].time;
    const toTime = this.lines[toIndex].time;
    const travel = motion?.travel ?? 1;
    const turn = Math.sin(travel * Math.PI) ** 2;
    const fromAge = (time - fromTime) * animationSpeed;
    const toAge = (time - toTime) * animationSpeed;
    const drift = (frequency, phase = 0) => driftAmplitude * lerp(
      Math.sin(fromAge * frequency + phase), Math.sin(toAge * frequency + phase), travel);
    const swing = still ? 0 : drift(1.14);
    const { arc, focus, flare } = to.layout;
    const camera = still ? 'none' : pose([
      lerp(from.layout.focus[0], focus[0], travel) + arc[0] * turn + swing * .45,
      lerp(from.layout.focus[1], focus[1], travel) + arc[1] * turn + swing * 1.15,
      kick * .14 + arc[2] * turn,
      lerp(from.layout.focus[2], focus[2], travel) + arc[3] * turn,
      lerp(from.layout.focus[3], focus[3], travel) + arc[4] * turn,
    ]);
    const lift = still ? 0 : drift(1.7, .18) * .7 - kick * .86;
    const shimmer = still ? 0 : kick * .46;
    if (!motion) {
      const opacity = fromIndex > 0 || still ? 1 : smooth((time - toTime + .16) / .25);
      place(to, camera, 'none', { alpha: opacity, band: opacity, light: shimmer, lift });
      return;
    }
    const { cross, post, pre } = motion;
    place(from, camera, pose(to.layout.old, travel), {
      alpha: motion.oldAlpha, band: (1 - cross) * (1 - smooth(post)), light: (1 - cross) * shimmer, lift,
    });
    place(to, camera, pose(to.layout.fresh, 1 - travel), {
      alpha: cross, band: cross, light: (motion.light * flare + shimmer) * cross,
      sweep: post - (1 - pre) * .28, lift: lift + 2.4 * post * (1 - post) ** 2,
    });
  }
}
