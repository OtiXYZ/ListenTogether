import { appPath } from './app-path.js';
import { openSlidingDialog, dismissDialog } from './dialog-slide.js';

const endpoint = appPath('/api/song-recognition');
const rate = 16000;

export function waveClip(samples) {
  if (samples.length !== rate * 4 && samples.length !== rate * 8) throw new Error('Incomplete capture');
  const view = new DataView(new ArrayBuffer(44 + 2 * samples.length));
  function label(offset, text) {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  }
  label(0, 'RIFF');
  view.setUint32(4, view.byteLength - 8, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + 2 * i, Math.round(Math.min(1, Math.max(-1, samples[i])) * 32767), true);
  }
  return view.buffer;
}

export async function captureClip(signal, onStart, identify) {
  const context = new AudioContext({ sampleRate: rate });
  let input, recorder, stream, deadline;
  let disconnected = false;
  const stop = () => {
    clearTimeout(deadline);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    // Abort and finally both call stop. Only the late permission grant can add
    // a new stream after teardown; Web Audio resources are disconnected once.
    if (disconnected) return;
    disconnected = true;
    recorder?.port.close();
    recorder?.disconnect();
    input?.disconnect();
    if (context.state !== 'closed') void context.close().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    await Promise.all([context.resume(), context.audioWorklet.addModule(appPath('/song-recognition-worklet.js'))]);
    signal.throwIfAborted();
    if (context.sampleRate !== rate) throw new Error('Unsupported sample rate');
    recorder = new AudioWorkletNode(context, 'song-clip', { channelCount: 1, channelCountMode: 'explicit' });
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
    // Permission prompts cannot be aborted. A late grant must release its tracks too.
    signal.throwIfAborted();
    const track = stream.getAudioTracks()[0];
    if (track?.readyState !== 'live') throw new Error('No live input');
    input = context.createMediaStreamSource(stream);
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('Interrupted recording'));
      // Try the first four seconds while the worklet keeps listening.
      // At eight seconds release the device even if the first request is pending.
      let first;
      recorder.port.onmessage = ({ data }) => {
        if (signal.aborted || disconnected) return;
        if (data.length === rate * 4) {
          first = identify(data);
          first.then(match => { if (match) resolve(match); }, reject);
          return;
        }
        stop();
        resolve(first.then(match => match || identify(data)));
      };
      recorder.onprocessorerror = fail;
      track.onended = track.onmute = fail;
      signal.addEventListener('abort', fail, { once: true });
      deadline = setTimeout(fail, 8500);
      onStart();
      input.connect(recorder).connect(context.destination);
    });
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export function openRecognition(opener, onSearch, closeIcon) {
  const dialog = document.createElement('dialog');
  dialog.className = 'song-recognition';
  dialog.setAttribute('aria-labelledby', 'song-recognition-title');
  dialog.innerHTML = `<div class="dialog-header"><h2 id="song-recognition-title">听歌识曲</h2>
    <button class="icon-button" type="button" aria-label="关闭听歌识曲">${closeIcon}</button></div>
    <div class="dialog-body">
      <div class="song-recognition-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <strong role="status" aria-live="polite" tabindex="-1"></strong>
      <progress max="8" value="0" aria-label="录制进度" hidden></progress>
      <p></p>
      <div class="song-recognition-actions">
        <button type="button" class="button outline">取消</button>
        <button type="button" class="button primary" hidden></button>
      </div>
    </div>`;
  document.body.append(dialog);
  const [close, cancel, action] = dialog.querySelectorAll('button');
  const status = dialog.querySelector('[role=status]');
  const detail = dialog.querySelector('p');
  const progress = dialog.querySelector('progress');
  const lifetime = new AbortController();
  let operation, tick, consent, closing = false;

  function stop() {
    delete dialog.dataset.waitingForMic;
    operation?.abort();
    clearInterval(tick);
    action.onclick = null;
  }
  function finish(query) {
    if (closing) return;
    closing = true;
    stop();
    lifetime.abort();
    observer.disconnect();
    void dismissDialog(dialog).then(() => {
      dialog.remove();
      if (opener.isConnected) opener.focus({ preventScroll: true });
      if (query) onSearch(query);
    });
  }
  const exit = () => finish();
  const observer = new MutationObserver(() => {
    if (!dialog.open || dialog.classList.contains('dialog-slide-closing') || opener.closest('dialog')?.classList.contains('dialog-slide-closing') || !opener.closest('dialog[open]')) exit();
  });
  observer.observe(dialog, { attributes: true, attributeFilter: ['class', 'open'] });
  observer.observe(opener.closest('dialog'), { attributes: true, attributeFilter: ['class', 'open'] });
  window.addEventListener('freeze', exit, { signal: lifetime.signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) exit(); }, { signal: lifetime.signal });
  window.addEventListener('pagehide', exit, { signal: lifetime.signal });
  close.onclick = cancel.onclick = exit;
  dialog.addEventListener('cancel', event => { event.preventDefault(); exit(); });
  dialog.addEventListener('close', exit);
  openSlidingDialog(dialog, matchMedia('(max-width: 650px)').matches ? 'bottom' : 'up');

  function show(title, message, label, next) {
    if (closing) return;
    clearInterval(tick);
    progress.hidden = true;
    status.textContent = title;
    detail.textContent = message;
    if (!label && document.activeElement === action) cancel.focus();
    action.hidden = !label;
    action.textContent = label || '';
    action.onclick = next || null;
    cancel.textContent = '取消';
    if (label) status.focus({ preventScroll: true });
  }
  function retry(title, message) {
    stop();
    show(title, message, '重试', prepare);
  }

  async function prepare() {
    if (!window.AbortSignal?.any || !window.AbortSignal?.timeout) {
      show('浏览器版本过低', '更新浏览器或系统 WebView 后可以使用听歌识曲。');
      return;
    }
    show('正在检查识曲服务…', '');
    operation = new AbortController();
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store', signal: AbortSignal.any([operation.signal, AbortSignal.timeout(6000)]),
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (closing) return;
      if (!data.enabled || !data.consent) {
        show('本站尚未配置听歌识曲', '可以返回搜索，用歌名或歌手查找。');
        cancel.textContent = '返回搜索';
        return;
      }
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || !window.AudioContext) {
        show('当前环境无法录音', '请使用支持麦克风的浏览器，通过 HTTPS 打开同频。');
        return;
      }
      consent = data.consent;
      show('识别成功后自动停止', '开始后，麦克风会采集最多 8 秒环境声音，可能包含人声。同频会自动将前 4 秒发送给 AudD 识曲，未命中时再用完整 8 秒试一次。同频不保存录音。请避开私人对话。', '同意并开始识别', record);
    } catch {
      retry('无法检查识曲服务', '请检查登录状态和网络连接。');
    }
  }

  async function record() {
    dialog.dataset.waitingForMic = 'true';
    progress.value = 0;
    show('正在申请麦克风权限…', '请在设备上确认本次录音。');
    operation = new AbortController();
    const { signal } = operation;
    const timeout = setTimeout(() => retry('等待麦克风超时', '请检查设备权限后重试。'), 30000);
    signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
    try {
      const found = await captureClip(signal, () => {
        delete dialog.dataset.waitingForMic;
        clearTimeout(timeout);
        show('正在听…', '靠近音源，识别成功就会停下。');
        progress.hidden = false;
        const start = performance.now();
        tick = setInterval(() => { progress.value = (performance.now() - start) / 1000; }, 150);
      }, async samples => {
        signal.throwIfAborted();
        if (samples.length === rate * 4) {
          status.textContent = '正在识别…';
          detail.textContent = '正在听后续片段，匹配成功即停止。';
        } else {
          show('正在识别…', '麦克风已关闭，正在核对完整片段。');
        }
        try {
          const response = await fetch(endpoint, {
            method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-AudD-Consent': consent },
            body: waveClip(samples), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error?.message || '请稍后重试。');
          return data.match;
        } catch (error) {
          throw new Error('Recognition failed', { cause: error });
        }
      });
      if (closing || signal.aborted) return;
      if (!found) return retry('没有匹配到歌曲', '靠近音源，选择人声或伴奏清晰的片段再试。');
      const { title, artist } = found;
      const query = [title, artist].filter(Boolean).join(' ').slice(0, 80);
      show(title, [artist, '在同频曲库中选择可用版本。'].filter(Boolean).join('\n'), '搜索版本', () => finish(query));
    } catch (error) {
      if (signal.aborted) return;
      if (error.cause) retry('识别失败', error.cause.message || '网络超时，请稍后重试。');
      else if (error.name === 'NotAllowedError') retry('麦克风权限被拒绝', '请在浏览器或系统设置中允许本站使用麦克风。');
      else retry('录音失败', '请检查麦克风是否可用，或换用支持录音的浏览器。');
    } finally {
      clearTimeout(timeout);
    }
  }

  void prepare();
  return exit;
}
