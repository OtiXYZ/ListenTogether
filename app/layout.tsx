import type { ReactNode } from 'react';

export const metadata = {
  title: '同频 · 一起听',
  description: '把喜欢的歌，放给同频的人听。网易云与 QQ 音乐歌单，一起收藏、点歌和聆听。',
  icons: {
    icon: { url: '/assets/tongpin-mark.svg', type: 'image/svg+xml', sizes: 'any' },
    apple: '/assets/tongpin-touch.png',
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN"><head><meta name="theme-color" content="#07070A" />
  <link rel="stylesheet" href="/themes.css" />
  <link rel="stylesheet" href="/styles.css" />
  <link rel="stylesheet" href="/playlist-import-status.css" />
  <link rel="stylesheet" href="/desktop-shell.css" />
  <link rel="stylesheet" href="/mobile-shell.css" />
  <link rel="stylesheet" href="/listening-home.css" />
  <link rel="stylesheet" href="/listening-reports.css" />
  <link rel="stylesheet" href="/lyrics-page.css" />
  <link rel="stylesheet" href="/vip-badges.css" />
  <link rel="stylesheet" href="/shell-bridge.css" />
  <link rel="stylesheet" href="/platform-auth.css" />
  <link rel="stylesheet" href="/usage-consent.css" />
  <link rel="stylesheet" href="/bilibili-library.css" />
  <link rel="stylesheet" href="/resonance.css" />
  <link rel="stylesheet" href="/resonance-library.css" />
  <link rel="stylesheet" href="/resonance-player.css" />
  <link rel="stylesheet" href="/offline-library.css" /></head><body>{children}</body></html>;
}
