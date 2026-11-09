const access = { permissions: ['cookies'], origins: ['https://music.163.com/*'] };
const requestId = new URL(location.href).searchParams.get('requestId');
const status = document.querySelector('#status');
const confirm = document.querySelector('#confirm');
const cancel = document.querySelector('#cancel');
let ready = false;
let busy = false;

function showError(result) { status.textContent = result?.error?.message || '连接已失效，请回同频网页重新发起。'; }
function send(type, extra = {}) { return chrome.runtime.sendMessage({ type, requestId, ...extra }); }
async function cancelPending() { try { await send('TONGPIN_BRIDGE_CANCEL'); } catch {} }

if (!requestId || !/^[a-f0-9]{32}$/.test(requestId)) {
  status.textContent = '请从 https://otisuki.xyz/music/ 的音乐账号入口发起连接。';
} else {
  send('TONGPIN_BRIDGE_GET_REQUEST').then(result => {
    if (!result?.ok) { showError(result); return; }
    ready = true; confirm.disabled = false;
    status.textContent = `本次连接有效至 ${new Date(result.expiresAt).toLocaleTimeString()}。每次读取都需要你点确认。`;
  }).catch(() => showError());
}

confirm.addEventListener('click', () => {
  if (!ready || busy) return;
  busy = true; confirm.disabled = true;
  status.textContent = '请在浏览器权限提示中决定是否允许本次读取。';
  // Do not await before permissions.request: this call must retain the actual
  // button's user gesture. The worker also verifies the permission afterwards.
  const start = send('TONGPIN_BRIDGE_PERMISSION_START');
  let request;
  try { request = chrome.permissions.request(access); } catch { request = Promise.resolve(false); }
  void (async () => {
    try {
      const [ack, granted] = await Promise.all([start, request]);
      if (!ack?.ok) { await cancelPending(); showError(ack); return; }
      const result = await send('TONGPIN_BRIDGE_CONFIRM', { permissionGranted: granted === true });
      if (!result?.ok) showError(result);
      else status.textContent = '密文已交回同频网页，请在网页查看账号验证结果。';
    } catch { await cancelPending(); showError(); }
  })();
});

cancel.addEventListener('click', () => {
  confirm.disabled = true;
  if (requestId) void send('TONGPIN_BRIDGE_CANCEL').catch(() => {});
  window.close();
});
