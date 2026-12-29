// The whole transparent window is a target. Electron's app-region: drag would
// swallow hover and right clicks, so capture only a primary-button drag.
export function mountLyricsOverlay(panel, { close, menu }) {
  const doc = panel.document;
  const style = doc.createElement('style');
  style.textContent = `
    body {
      background:transparent; text-shadow:0 2px 5px #000,0 0 3px #000;
      user-select:none; overflow:hidden; touch-action:none; cursor:grab;
    }
    main {
      box-sizing:border-box; width:100vw; max-height:100vh; overflow:auto;
      padding:10px 44px; scrollbar-width:none;
    }
    body::before {
      content:""; position:fixed; inset:0; pointer-events:none;
      border-radius:18px; background:rgb(18 22 32 / 38%);
      box-shadow:inset 0 0 0 1px rgb(255 255 255 / 32%);
      z-index:-1;
    }
    button {
      position:fixed; right:6px; top:6px; width:32px; height:32px;
      display:grid; place-items:center; padding:0; border:0; border-radius:50%;
      color:white; background:rgb(10 12 20 / 40%); cursor:pointer;
    }
    button:hover, button:focus-visible { background:rgb(255 255 255 / 22%) }
    body::before, button { opacity:0; transition:opacity 140ms ease-out }
    button { pointer-events:none }
    body:not([data-pass]):is(:hover, :has(:focus-visible), [data-dragging])::before { opacity:1 }
    body:not([data-pass]):is(:hover, :has(:focus-visible)) button { opacity:1; pointer-events:auto }
    body[data-locked] { cursor:default }
    body[data-dragging] { cursor:grabbing }
    @media (prefers-reduced-motion: reduce) { body::before, button { transition:none } }
  `;
  doc.head.append(style);
  const button = doc.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', '关闭桌面歌词');
  button.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/></svg>';
  button.onclick = close;
  const body = doc.body;
  body.append(button);
  body.oncontextmenu = event => {
    event.preventDefault();
    if (!body.hasAttribute('data-pass')) void menu();
  };
  let drag;
  body.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || body.hasAttribute('data-locked') || button.contains(event.target)) return;
    body.setPointerCapture(event.pointerId);
    drag = { id:event.pointerId, x:event.screenX - panel.screenX, y:event.screenY - panel.screenY };
    body.toggleAttribute('data-dragging', true);
  };
  body.onpointermove = event => {
    if (drag?.id === event.pointerId) panel.moveTo(event.screenX - drag.x, event.screenY - drag.y);
  };
  body.onlostpointercapture = () => {
    drag = null;
    body.removeAttribute('data-dragging');
  };
  return ({ locked, pass }) => {
    if (locked && drag) body.releasePointerCapture(drag.id);
    body.toggleAttribute('data-locked', locked);
    body.toggleAttribute('data-pass', pass);
    button.disabled = pass;
  };
}
