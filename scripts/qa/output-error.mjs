// Run in the fixture page, never the production bundle. Only the failure is
// synthetic. Pause real media and dispatch the observed renderer error. Leave
// requests, canplay, playing, the clock and decoded samples to the browser.
export function interruptOutput(kind = 'renderer') {
  const audio = document.querySelector('#client-audio');
  if (!audio || audio.paused || audio.ended || audio.seeking || audio.readyState < 3
    || audio.error || Object.hasOwn(audio, 'error')) throw new Error('Expected active media');
  const at = Date.now();
  const failure = { code: 3, message: kind === 'renderer'
    ? 'AUDIO_RENDERER_ERROR: audio render error'
    : 'PIPELINE_ERROR_DECODE: audio decode error' };
  const before = { at, position: audio.currentTime, ready: audio.readyState, hidden: document.hidden };
  audio.pause();
  Object.defineProperty(audio, 'error', { value: failure, configurable: true });
  try {
    audio.dispatchEvent(new Event('error'));
  } finally {
    delete audio.error;
  }
  return before;
}
