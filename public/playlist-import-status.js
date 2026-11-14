import { latestPlaylistImportResult, playlistImportSummary } from './room-client.js';

const storageKey = 'tongpin-dismissed-playlist-imports-v1';
const panels = new WeakMap();

function readDismissedImports() {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey));
    return new Set(Array.isArray(ids) ? ids : []);
  } catch { return new Set(); }
}

const dismissedImports = readDismissedImports();

function updateVisibility(panel, status) {
  panel.hidden = status.progress.hidden && status.result.hidden;
}

function dismissResult(panel, status) {
  if (!status.resultId || status.animation) return;
  dismissedImports.add(status.resultId);
  try {
    const ids = new Set([...readDismissedImports(), ...dismissedImports]);
    localStorage.setItem(storageKey, JSON.stringify([...ids].slice(-100)));
  } catch { /* Dismissal still works for the current page. */ }

  const { result, close } = status;
  if (document.activeElement === close) {
    const next = panel.nextElementSibling?.querySelector('button, select, input')
      || panel.parentElement.querySelector('.library-dialog-actions button');
    next?.focus({ preventScroll: true });
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !result.animate) {
    result.hidden = true;
    updateVisibility(panel, status);
    return;
  }

  const height = result.getBoundingClientRect().height;
  result.inert = true;
  const animation = result.animate([
    { height: `${height}px`, opacity: 1 },
    { height: '0px', opacity: 0 },
  ], { duration: 280, easing: 'cubic-bezier(.22, .72, .24, 1)', fill: 'forwards' });
  status.animation = animation;
  const finish = () => {
    if (status.animation !== animation) return;
    status.animation = null;
    result.hidden = true;
    result.inert = false;
    animation.cancel();
    updateVisibility(panel, status);
  };
  void animation.finished.then(finish, finish);
}

function mountStatus(panel) {
  panel.innerHTML = `
    <div class="playlist-import-notice playlist-import-message" role="status" hidden></div>
    <div class="playlist-import-result" hidden>
      <div class="playlist-import-notice">
        <span class="playlist-import-message" role="status"></span>
        <button type="button" class="playlist-import-close" aria-label="关闭导入结果">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
    </div>`;
  const status = {
    progress: panel.firstElementChild,
    result: panel.lastElementChild,
    message: panel.querySelector('.playlist-import-result .playlist-import-message'),
    close: panel.querySelector('.playlist-import-close'),
    resultId: null,
    animation: null,
  };
  status.close.addEventListener('click', () => dismissResult(panel, status));
  panels.set(panel, status);
  return status;
}

export function renderPlaylistImportStatus(panel, jobs = []) {
  const status = panels.get(panel) || mountStatus(panel);
  const progress = playlistImportSummary(jobs, { includeResult: false });
  status.progress.hidden = !progress;
  if (status.progress.textContent !== progress) status.progress.textContent = progress;

  const latest = latestPlaylistImportResult(jobs);
  const resultId = latest?.id ?? null;
  if (status.resultId !== resultId) {
    status.resultId = resultId;
    // A new completion takes over an older result that is already closing.
    status.animation?.cancel();
    status.animation = null;
    status.result.inert = false;
  }
  if (status.animation) return;

  const message = resultId && !dismissedImports.has(resultId) ? playlistImportSummary([latest]) : '';
  status.result.hidden = !message;
  if (status.message.textContent !== message) status.message.textContent = message;
  updateVisibility(panel, status);
}
