import Script from 'next/script';

export default function HomePage() {
  return <>
    <div id="app"><div className="boot-screen">同频 · 正在连接房间…</div></div>
    <div id="toast" role="status" aria-live="polite" />
    <dialog id="search-dialog" aria-labelledby="search-title" />
    <dialog id="versions-dialog" aria-labelledby="versions-title" />
    <dialog id="settings-dialog" aria-labelledby="settings-title" />
    <dialog id="import-dialog" aria-labelledby="import-title" />
    <dialog id="info-dialog" aria-labelledby="info-title" />
    <dialog id="playback-settings-screen" className="playback-settings-screen" aria-labelledby="playback-settings-screen-title" />
    <Script src="/liquid-glass-ui.js" type="module" strategy="afterInteractive" />
    <Script src="/app.js" type="module" strategy="afterInteractive" />
  </>;
}
