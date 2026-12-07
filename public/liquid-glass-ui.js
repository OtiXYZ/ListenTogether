// All bundled web entry points load this locally. iOS keeps its existing web appearance.
if (!document.documentElement.hasAttribute('data-tongpin-ios')) {
  const loadStyle = name => new Promise((resolve, reject) => {
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = new URL(name, import.meta.url).href;
    sheet.onload = resolve;
    sheet.onerror = reject;
    document.head.append(sheet);
  });
  Promise.all([
    loadStyle('./liquid-glass.utilities.css'),
    loadStyle('./liquid-glass-ui.css'),
    import(new URL('./liquid-glass.bundle.js', import.meta.url).href),
  ]).then(([, , glass]) => glass.mountTongpinGlass()).catch(error => {
    console.warn('同频液态玻璃资源加载失败', error);
  });
}
