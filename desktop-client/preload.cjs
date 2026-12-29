const { contextBridge, ipcRenderer } = require('electron');

// Keep the recovery document separate from the player bridge.
if (process.isMainFrame && location.protocol === 'file:' && location.pathname.endsWith('/connection.html')) {
  window.addEventListener('DOMContentLoaded', () => {
    document.querySelector('button').addEventListener('click', () => ipcRenderer.send('tp:retry'), { once:true });
  }, { once:true });
}

// Only the player can manage its companion windows.
if (process.isMainFrame && location.pathname.endsWith('/music.html')) {
  if (process.platform === 'win32') {
    window.addEventListener('DOMContentLoaded', () => {
      const root = document.documentElement;
      root.setAttribute('data-tp-windows', '');
      const overlay = navigator.windowControlsOverlay;
      function measure() {
        const rect = overlay?.getTitlebarAreaRect();
        if (!rect?.width || !rect.height) return;
        root.style.setProperty('--tp-window-buttons', Math.ceil(innerWidth - rect.right) + 'px');
        root.style.setProperty('--tp-window-height', Math.ceil(rect.height) + 'px');
      }
      measure();
      // Electron can report overlay geometry before the new viewport width.
      window.addEventListener('resize', measure);
      overlay?.addEventListener('geometrychange', measure);

      let previous;
      function contrast() {
        const dark = root.dataset.theme === 'night' || !!document.querySelector('.lyrics-page[open]');
        if (previous === dark) return;
        previous = dark;
        ipcRenderer.send('tp:caption-dark', dark);
      }
      const colors = new MutationObserver(contrast);
      colors.observe(root, { attributes: true, attributeFilter: ['data-theme', 'open'], subtree: true });
      contrast();
    }, { once: true });
  }

  let receive;
  ipcRenderer.on('tp:companion', (_event, role) => {
    if (role === 'widget' || role === 'lyrics' || role === 'hover' || role === 'hover-closed') receive?.(role);
  });
  contextBridge.exposeInMainWorld('tongpinDesktop', {
    ...(process.platform === 'darwin' ? {
      menuLyrics: {
        ready: () => ipcRenderer.send('tp:hover-ready'),
        onChange: listener => {
          if (typeof listener !== 'function') return;
          ipcRenderer.on('tp:menu-lyrics-state', (_event, value, length) => listener(value === true, length));
          ipcRenderer.send('tp:menu-lyrics-setting');
        },
        enable: value => ipcRenderer.send('tp:menu-lyrics-setting', value === true),
        setLength: value => {
          if (Number.isInteger(value)) ipcRenderer.send('tp:menu-lyrics-setting', value);
        },
        display: (text, offset) => {
          if (typeof text === 'string') ipcRenderer.send('tp:menu-lyrics',text.slice(0,1024), Number.isInteger(offset) ? offset : 0);
        },
      },
    } : {}),
    onCompanion: callback => {
      if (typeof callback === 'function') receive = callback;
    },
    lyrics: ({ locked, pass, pinned }) => ipcRenderer.invoke('tp:lyrics', { locked, pass, pinned }),
    lyricsMenu: ({ locked, pass, pinned, bilingual, highlight }) =>
      ipcRenderer.invoke('tp:lyrics-menu', { locked, pass, pinned, bilingual, highlight }),
    widget: compact => ipcRenderer.send('tp:widget', compact === true),
    returnToPlayer: () => ipcRenderer.send('tp:focus'),
  });
}
