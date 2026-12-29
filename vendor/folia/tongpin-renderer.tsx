import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useMotionValue } from 'framer-motion';
import { setGlobalVisualizerFrameRate } from '@/utils/frameRateLimiter';
import '@/i18n/config';
import VisualizerRenderer from '@/components/visualizer/VisualizerRenderer';
import type { VisualizerSharedProps } from '@/components/visualizer/definition';
import { mixColors } from '@/components/visualizer/colorMix';
import { LyricRenderQualityGlobalContext } from '@/components/visualizer/renderQuality/lyricRenderQualityPin';
import { FirstFrameContext } from '@/components/visualizer/styleTransition/firstFrame';
import { StyleFrameContext } from '@/components/visualizer/styleTransition/VisualizerStyleTransition';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { findLatestActiveLineIndex } from '@/utils/appPlaybackHelpers';
import { parseLyricsByFormat } from '@/utils/lyrics/parserCore';
import { BUILTIN_VISUALIZER_MODES } from '@/types/visualizerModes';
import { DEFAULT_LUMIERE_TUNING, DEFAULT_MONET_TUNING, DEFAULT_PENDOLO_TUNING, DEFAULT_TEMPERA_TUNING, type Line, type LyricRenderQuality, type Theme, type VisualizerMode, type Word } from '@/types';
import { DEFAULT_HANABI_TUNING } from '@/components/visualizer/hanabi/types';
import '@/index.css';
import './tongpin.css';

type InputLine = { time: number; text: string; translation?: string; words?: Word[] };
type Palette = Partial<Pick<Theme, 'backgroundColor' | 'primaryColor' | 'accentColor' | 'secondaryColor'>>;
type Track = { id: string; title?: string; artist?: string; album?: string; coverUrl?: string; duration?: number };
type CappellaOptions = Pick<VisualizerSharedProps, 'cappellaAvatars' | 'cappellaStickers'>;
type TrackMessage = CappellaOptions & {
  type: 'tongpin:folia-track';
  requestId?: number;
  mode: VisualizerMode;
  track: Track;
  lines: InputLine[];
  wordLyrics?: { format: 'yrc' | 'qrc'; text: string };
  colors?: Palette;
  layer?: 'background' | 'lyrics';
  showTranslation?: boolean;
  smoothPendolo?: boolean;
  avoidPendoloOverlap?: boolean;
  pendoloDensity?: number;
  wheelCenterY?: number;
};
type FrequencyBands = { bass?: number; lowMid?: number; mid?: number; vocal?: number; treble?: number; spectrum?: Uint8Array<ArrayBuffer> };
type ClockMessage = {
  type: 'tongpin:folia-clock';
  seconds: number;
  offsetMs?: number;
  playing: boolean;
  beat?: number;
  bands?: FrequencyBands;
  reducedMotion?: boolean;
  rate?: number;
  frameRate?: 60 | 'off';
  sampleHorizon?: number;
  trackId?: string;
  requestId?: number;
};
type ColorsMessage = { type: 'tongpin:folia-colors'; colors: Palette; trackId?: string; requestId?: number };
type LayoutMessage = { type: 'tongpin:folia-layout'; wheelCenterY: number; requestId: number };
type PendoloOptionsMessage = { type: 'tongpin:folia-pendolo-options'; pendoloDensity: number; smoothPendolo?: boolean; requestId: number };
type CappellaOptionsMessage = CappellaOptions & { type: 'tongpin:folia-cappella-options'; requestId: number };
type Clock = { seconds: number; offsetMs?: number; received: number; playing: boolean; rate: number; sampleHorizon: number };

const DEFAULT_SAMPLE_HORIZON = 0.25;
const MAX_SAMPLE_HORIZON = 1;
const MODES = new Set<string>(BUILTIN_VISUALIZER_MODES);
const PALETTE_KEYS = ['backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor'] as const;
const DEFAULT_THEME: Theme = {
  name: '同频',
  backgroundColor: '#202029',
  primaryColor: '#fff9ef',
  accentColor: '#f3c596',
  secondaryColor: '#a486a0',
  fontStyle: 'sans',
  animationIntensity: 'normal',
};
const BACKDROP = { mode: 'common', transparent: true } as const;
const MOBILE_QUALITY: LyricRenderQuality = { scale: 0.75, antialias: 'off' };
const EMPTY_SPECTRUM = new Uint8Array(0);
const FIRST_FRAME_TIMEOUT = 9000;
const touchScreen = matchMedia('(pointer: coarse)').matches;
const TUNINGS = { tempera: { ...DEFAULT_TEMPERA_TUNING, wholeLineLyrics: true } };
const LYRIC_TUNINGS = {
  tempera: { ...TUNINGS.tempera, showBlocks: false, showCornerMarks: false, textInversion: false, postProcessEnabled: false },
  hanabi: { ...DEFAULT_HANABI_TUNING, textOnly: true },
  lumiere: { ...DEFAULT_LUMIERE_TUNING, textOnly: true },
  monet: { ...DEFAULT_MONET_TUNING, fontScale: 1.4 },
  pendolo: { ...DEFAULT_PENDOLO_TUNING, showGearDecor: 'none' as const, showCenterGradient: false, showCoverOnWatchFace: false },
};

function bandValue(value: number | undefined) {
  return Number.isFinite(value) ? Math.min(255, Math.max(0, value!)) : 0;
}

function report(type: string, track?: TrackMessage) {
  window.parent.postMessage({ type, mode: track?.mode, trackId: track?.track.id, requestId: track?.requestId }, location.origin);
}

function themeFor(palette: Palette | undefined): Theme {
  const theme = { ...DEFAULT_THEME };
  for (const key of PALETTE_KEYS) {
    const value = palette?.[key];
    if (typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)) theme[key] = value;
  }
  return theme;
}

function asLrc(lines: InputLine[], key: 'text' | 'translation') {
  return lines.filter(line => Number.isFinite(line.time) && line.time >= 0 && typeof line[key] === 'string')
    .map(line => {
      const millis = Math.round(line.time * 1000);
      const minutes = String(Math.floor(millis / 60_000)).padStart(2, '0');
      const seconds = ((millis % 60_000) / 1000).toFixed(3).padStart(6, '0');
      return `[${minutes}:${seconds}]${line[key]!.replace(/[\r\n]+/g, ' ')}`;
    }).join('\n');
}

function parseLines(track: TrackMessage): Line[] {
  const translation = asLrc(track.lines, 'translation');
  const wordLyrics = track.wordLyrics;
  if (wordLyrics?.text && (wordLyrics.format === 'yrc' || wordLyrics.format === 'qrc')) {
    try {
      const parsed = parseLyricsByFormat(wordLyrics.format, wordLyrics.text, translation);
      if (parsed.lines.some(line => line.words.length > 0)) return parsed.lines;
    } catch {
      // Folia’s line parser is available when a native karaoke payload is malformed.
    }
  }
  const lines = parseLyricsByFormat('lrc', asLrc(track.lines, 'text'), translation).lines;
  const providedWords = new Map(track.lines.filter(line => line.words?.length).map(line => [line.time, line.words!]));
  return providedWords.size ? lines.map(line => ({ ...line, words: providedWords.get(line.startTime) ?? line.words })) : lines;
}

function findPendoloLineIndex(lines: Line[], seconds: number) {
  let hasNextLine = false;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (!line.fullText.trim()) continue;
    if (seconds >= line.startTime) {
      // Keep the line in focus between phrases. The sweep still uses the original word timings.
      return hasNextLine || seconds <= (line.renderHints?.renderEndTime ?? line.endTime) ? index : -1;
    }
    hasNextLine = true;
  }
  return -1;
}

function coverUrl(track: Track | undefined) {
  if (!track?.coverUrl) return undefined;
  try {
    const url = new URL(track.coverUrl, document.referrer || location.href);
    if (url.protocol === 'https:' || url.protocol === 'http:' || (url.protocol === 'blob:' && url.origin === location.origin)) {
      return url.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function ReadyFrame({ children, drawn, timedOut }: React.PropsWithChildren<{ drawn: () => void; timedOut: () => void }>) {
  const upstream = useContext(FirstFrameContext);
  const claimed = useRef(false);
  const painted = useRef(false);
  const frame = useRef(0);
  const afterDraw = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => { painted.current = true; drawn(); });
    });
  }, [drawn]);
  const reporter = useMemo(() => ({
    claim() { claimed.current = true; upstream?.claim(); },
    drawn() { upstream?.drawn(); afterDraw(); },
  }), [upstream, afterDraw]);
  useLayoutEffect(() => {
    if (painted.current || !claimed.current) afterDraw();
    const timeout = window.setTimeout(() => { if (!frame.current) timedOut(); }, FIRST_FRAME_TIMEOUT);
    return () => {
      window.clearTimeout(timeout);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [afterDraw, timedOut]);
  return <FirstFrameContext.Provider value={reporter}>{children}</FirstFrameContext.Provider>;
}

class RenderFailure extends React.Component<React.PropsWithChildren<{ track: TrackMessage }>, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch() { report('tongpin:folia-error', this.props.track); }

  render() { return this.state.failed ? null : this.props.children; }
}

function TongpinRenderer() {
  const [track, setTrack] = useState<TrackMessage>();
  const [palette, setPalette] = useState<Palette>();
  const [lineIndex, setLineIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [wheelCenterY, setWheelCenterY] = useState<number>();
  const [pendoloDensity, setPendoloDensity] = useState<number>();
  const [pendoloSmooth, setPendoloSmooth] = useState<boolean>();
  const [cappellaOptions, setCappellaOptions] = useState<CappellaOptions>();
  const narrowLyricsViewport = useMediaQuery('(max-width: 420px)');
  const compactLyricsViewport = useMediaQuery('(max-width: 360px)');
  const currentTime = useMotionValue(0);
  const audioPower = useMotionValue(0);
  const bass = useMotionValue(0);
  const lowMid = useMotionValue(0);
  const mid = useMotionValue(0);
  const vocal = useMotionValue(0);
  const treble = useMotionValue(0);
  const spectrum = useMotionValue(EMPTY_SPECTRUM);
  const audioBands = useMemo(() => ({ bass, lowMid, mid, vocal, treble, spectrum }), [bass, lowMid, mid, vocal, treble, spectrum]);
  const activeTrack = useRef<TrackMessage | undefined>(undefined);
  const clock = useRef<Clock>({ seconds: 0, received: 0, playing: false, rate: 1, sampleHorizon: DEFAULT_SAMPLE_HORIZON });
  const drawn = useRef<TrackMessage | undefined>(undefined);
  const lines = useMemo(() => track ? parseLines(track) : [], [track]);
  const isPendoloLyrics = track?.mode === 'pendolo' && track.layer !== 'background';
  const smoothPendolo = isPendoloLyrics && pendoloSmooth === true;
  const holdPendoloLine = isPendoloLyrics && pendoloSmooth !== undefined;
  const theme = useMemo(() => themeFor(palette), [palette]);
  const pendoloLyricsTheme = useMemo(() => ({
    ...theme,
    fontWeight: 600,
    secondaryColor: mixColors(theme.secondaryColor, theme.primaryColor, 0.55),
  }), [theme]);
  const backgroundTunings = useMemo(() => wheelCenterY === undefined ? TUNINGS : {
    ...TUNINGS, pendolo: { ...DEFAULT_PENDOLO_TUNING, wheelCenterY },
  }, [wheelCenterY]);

  const markDrawn = useCallback(() => {
    if (track && activeTrack.current === track && drawn.current !== track) {
      drawn.current = track;
      report('tongpin:folia-rendered', track);
    }
  }, [track]);
  const markFailed = useCallback(() => {
    if (track && activeTrack.current === track && drawn.current !== track) report('tongpin:folia-error', track);
  }, [track]);
  const frameStyle = useCallback((mode: VisualizerMode, child: React.ReactNode) => (
    mode === track?.mode ? <ReadyFrame drawn={markDrawn} timedOut={markFailed}>{child}</ReadyFrame> : child
  ), [track?.mode, markDrawn, markFailed]);

  useEffect(() => {
    let frameRate: ClockMessage['frameRate'];
    function receive(event: MessageEvent<TrackMessage | ClockMessage | ColorsMessage | LayoutMessage | PendoloOptionsMessage | CappellaOptionsMessage>) {
      if (event.source !== window.parent || event.origin !== location.origin || !event.data) return;
      const data = event.data;
      if (data.type === 'tongpin:folia-track') {
        if (!MODES.has(data.mode) || typeof data.track?.id !== 'string' || !Array.isArray(data.lines)) return;
        if (activeTrack.current?.track.id !== data.track.id) {
          clock.current = { seconds: 0, received: performance.now(), playing: false, rate: 1, sampleHorizon: DEFAULT_SAMPLE_HORIZON };
          currentTime.set(0);
          setPlaying(false);
        }
        activeTrack.current = data;
        setTrack(data);
        setWheelCenterY(Number.isFinite(data.wheelCenterY) ? data.wheelCenterY : undefined);
        setPendoloDensity(typeof data.pendoloDensity === 'number' && Number.isFinite(data.pendoloDensity)
          ? Math.min(1, Math.max(0, data.pendoloDensity)) : undefined);
        setPendoloSmooth(typeof data.smoothPendolo === 'boolean' ? data.smoothPendolo : undefined);
        setCappellaOptions(data.mode === 'cappella' ? {
          cappellaAvatars: data.cappellaAvatars, cappellaStickers: data.cappellaStickers === true,
        } : undefined);
        if (data.colors) setPalette(data.colors);
      } else if (data.requestId !== undefined && activeTrack.current?.requestId !== data.requestId) {
        return;
      } else if (data.type === 'tongpin:folia-colors') {
        if (data.trackId && activeTrack.current?.track.id !== data.trackId) return;
        setPalette(data.colors);
      } else if (data.type === 'tongpin:folia-layout' && Number.isFinite(data.wheelCenterY)) {
        setWheelCenterY(data.wheelCenterY);
      } else if (data.type === 'tongpin:folia-pendolo-options') {
        if (activeTrack.current?.mode !== 'pendolo' || activeTrack.current.layer === 'background') return;
        if (Number.isFinite(data.pendoloDensity)) setPendoloDensity(Math.min(1, Math.max(0, data.pendoloDensity)));
        if (typeof data.smoothPendolo === 'boolean') setPendoloSmooth(data.smoothPendolo);
      } else if (data.type === 'tongpin:folia-cappella-options' && activeTrack.current?.mode === 'cappella') {
        setCappellaOptions({ cappellaAvatars: data.cappellaAvatars, cappellaStickers: data.cappellaStickers === true });
      } else if (data.type === 'tongpin:folia-clock' && Number.isFinite(data.seconds)) {
        if (!activeTrack.current || (data.trackId && activeTrack.current.track.id !== data.trackId)) return;
        const nextRate = data.frameRate === 60 ? 60 : 'off';
        if (frameRate !== nextRate) {
          frameRate = nextRate;
          setGlobalVisualizerFrameRate(nextRate);
        }
        const play = data.playing === true;
        // The host already shifted the lyric cursor. Only shift the bounds here.
        const offsetMs = Number.isFinite(data.offsetMs) ? data.offsetMs! : 0;
        const seconds = Math.max(0 - offsetMs / 1000, data.seconds);
        const rate = typeof data.rate === 'number' && Number.isFinite(data.rate) ? Math.max(0.5, Math.min(2, data.rate)) : 1;
        const sampleHorizon = typeof data.sampleHorizon === 'number' && Number.isFinite(data.sampleHorizon)
          ? Math.max(DEFAULT_SAMPLE_HORIZON, Math.min(MAX_SAMPLE_HORIZON, data.sampleHorizon))
          : DEFAULT_SAMPLE_HORIZON;
        clock.current = { seconds, offsetMs, received: performance.now(), playing: play, rate, sampleHorizon };
        setPlaying(play);
        setReducedMotion(data.reducedMotion === true);
        const beat = play && !data.reducedMotion && Number.isFinite(data.beat) ? Math.max(0, Math.min(1, data.beat!)) : 0;
        const bands = play && !data.reducedMotion ? data.bands : undefined;
        const bassValue = Math.max(bandValue(bands?.bass), Math.round(beat * 255));
        const lowMidValue = bandValue(bands?.lowMid);
        audioPower.set(Math.max(Math.round(beat * 255), (bassValue + lowMidValue) / 2));
        bass.set(bassValue);
        lowMid.set(lowMidValue);
        mid.set(bandValue(bands?.mid));
        vocal.set(bandValue(bands?.vocal));
        treble.set(bandValue(bands?.treble));
        spectrum.set(bands?.spectrum instanceof Uint8Array ? bands.spectrum : EMPTY_SPECTRUM);
        if (!play) currentTime.set(seconds);
      }
    }
    window.addEventListener('message', receive);
    report('tongpin:folia-ready');
    return () => window.removeEventListener('message', receive);
  }, [currentTime, audioPower, bass, lowMid, mid, vocal, treble, spectrum]);

  useLayoutEffect(() => {
    let frame = 0;
    let previousIndex = -2;
    const findLineIndex = holdPendoloLine ? findPendoloLineIndex : findLatestActiveLineIndex;
    function tick(now: number) {
      const sample = clock.current;
      // Stop extrapolation when the host stops sending updates, such as during a background tab suspend.
      const elapsed = sample.playing ? Math.max(0, Math.min(sample.sampleHorizon, (now - sample.received) / 1000)) * sample.rate : 0;
      const seconds = Math.min((track?.track.duration || Number.POSITIVE_INFINITY) - (sample.offsetMs ?? 0) / 1000, sample.seconds + elapsed);
      currentTime.set(seconds);
      const index = findLineIndex(lines, seconds);
      if (previousIndex !== index) {
        previousIndex = index;
        setLineIndex(index);
      }
      if (sample.playing) frame = requestAnimationFrame(tick);
    }
    tick(performance.now());
    const unsubscribe = currentTime.on('change', time => {
      if (!clock.current.playing) setLineIndex(findLineIndex(lines, time));
    });
    return () => { cancelAnimationFrame(frame); unsubscribe(); };
  }, [currentTime, holdPendoloLine, lines, playing, track?.track.duration]);

  useEffect(() => {
    // Newly mounted words subscribe after a paused seek. Publish the held time once to those subscribers.
    if (!playing) currentTime.dirty();
  }, [currentTime, lineIndex, playing, track]);

  if (!track) return null;
  const isScene = track.mode === 'machi' || track.mode === 'nebbia';
  const showTranslation = track.showTranslation !== false;
  const pendoloFontScale = compactLyricsViewport ? 0.65 : narrowLyricsViewport ? 0.8 : 1.05;
  return (
    <RenderFailure key={`${track.track.id}:${track.mode}`} track={track}>
      <LyricRenderQualityGlobalContext.Provider value={touchScreen ? MOBILE_QUALITY : null}>
        <StyleFrameContext.Provider value={frameStyle}>
          <VisualizerRenderer
            mode={track.mode}
            {...cappellaOptions}
            visualizerTunings={track.layer === 'lyrics' ? LYRIC_TUNINGS : backgroundTunings}
            currentTime={currentTime}
            currentLineIndex={lineIndex}
            duration={track.track.duration}
            lines={lines}
            theme={isPendoloLyrics ? pendoloLyricsTheme : theme}
            subtitleTheme={isPendoloLyrics ? theme : undefined}
            smoothPendolo={smoothPendolo}
            avoidPendoloOverlap={isPendoloLyrics && !smoothPendolo && track.avoidPendoloOverlap === true}
            pendoloDensity={isPendoloLyrics ? pendoloDensity : undefined}
            lyricsFontScale={isPendoloLyrics ? pendoloFontScale : undefined}
            audioPower={audioPower}
            audioBands={audioBands}
            seed={track.track.id}
            songTitle={track.track.title}
            songArtist={track.track.artist}
            songAlbum={track.track.album}
            coverUrl={coverUrl(track.track)}
            showText={track.layer !== 'background'}
            splitHanabiCollage={track.mode === 'hanabi' && track.layer !== undefined}
            embeddedLyrics={track.mode === 'monet' && track.layer === 'lyrics'}
            paused={!playing}
            staticMode={reducedMotion}
            background={isScene ? { ...BACKDROP, transparent: false } : BACKDROP}
            isPlayerChromeHidden={true}
            showSubtitleTranslation={showTranslation}
            subtitleOverlayBackground={false}
            hideTranslationSubtitle={!showTranslation}
            subtitleContentMode="translation"
          />
        </StyleFrameContext.Provider>
      </LyricRenderQualityGlobalContext.Provider>
    </RenderFailure>
  );
}

createRoot(document.getElementById('root')!).render(<TongpinRenderer />);
