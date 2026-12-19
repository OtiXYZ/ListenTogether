// An explicit skip at the end may work even if neither listener decoded
// the original song. Count only paired, advancing samples before that pause.
export function moving(a, b) {
  return a && b && a.track && a.track === b.track && a.version === b.version
    && !a.paused && !b.paused && a.ready >= 3 && b.ready >= 3 && !a.seeking && !b.seeking && b.p > a.p + .01;
}

export function pairedPlayback({ samples, events, cases }, lane) {
  const end = events.find(e => e.name === 'explicit-shared-pause')?.at;
  const pair = ['test', 'peer'].map(role => lane + ':' + role);
  const missing = pair.filter(key => !cases[key].media.some(e => e.kind === 'playing' && e.t < end));
  let paired = 0, last;
  for (const { rows } of samples) {
    const current = pair.map(key => rows.find(r => r.key === key));
    const [a, b] = current;
    if (a.t >= end || b.t >= end) break;
    if (last && a.track === b.track && a.version === b.version
      && moving(last[0], a) && moving(last[1], b)) paired++;
    last = current;
  }
  return { lane, missing, paired, valid: paired > 0 && !missing.length };
}
