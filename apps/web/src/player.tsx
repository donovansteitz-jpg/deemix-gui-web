import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { LibraryTrack } from './api';

export type RepeatMode = 'off' | 'all' | 'one';

/** A song the player can start. Deezer previews and saved files use the same shape. */
export interface PlayerTrack {
  id: string | number;
  title: string;
  artist: string;
  album: string;
  cover: string | null;
  duration: number;
  /** Audio URL. */
  src: string;
  source: 'preview' | 'library';
}

export function fromLibraryTrack(track: LibraryTrack): PlayerTrack {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    cover: track.cover,
    duration: track.duration,
    src: track.src,
    source: 'library',
  };
}

interface PlayerContextValue {
  queue: PlayerTrack[];
  current: PlayerTrack | null;
  index: number;
  playing: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  error: string | null;
  playQueue: (tracks: PlayerTrack[], startIndex: number) => void;
  addToQueue: (tracks: PlayerTrack[]) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  jumpTo: (index: number) => void;
  stop: () => void;
  setShuffle: (value: boolean) => void;
  cycleRepeat: () => void;
  getAnalyser: () => AnalyserNode | null;
}

interface PlayerTime {
  position: number;
  duration: number;
  seek: (seconds: number) => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);
const TimeContext = createContext<PlayerTime | null>(null);

export function usePlayer(): PlayerContextValue {
  const value = useContext(PlayerContext);
  if (!value) throw new Error('usePlayer must be used inside PlaybackProvider.');
  return value;
}

/** Time updates often. Keep them out of the main context so pages do not re-render. */
export function usePlayerTime(): PlayerTime {
  const value = useContext(TimeContext);
  if (!value) throw new Error('usePlayerTime must be used inside PlaybackProvider.');
  return value;
}

function otherIndex(length: number, avoid: number): number {
  if (length <= 1) return avoid;
  const pick = Math.floor(Math.random() * (length - 1));
  return pick >= avoid ? pick + 1 : pick;
}

/**
 * Owns the single audio element, the play queue and the analyser graph.
 * Because it lives above the pages, playback continues when the visualizer
 * closes or the user moves to another page.
 */
export function PlaybackProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const failuresRef = useRef(0);
  const failureSrcRef = useRef('');

  const [queue, setQueue] = useState<PlayerTrack[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [shuffle, setShuffleState] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const current = queue[index] ?? null;
  const snapshotRef = useRef({ queue, index, playing, shuffle, repeat });
  snapshotRef.current = { queue, index, playing, shuffle, repeat };

  const getAnalyser = useCallback((): AnalyserNode | null => {
    const audio = audioRef.current;
    if (!audio) return null;
    if (analyserRef.current) return analyserRef.current;
    try {
      const context = new AudioContext();
      const source = context.createMediaElementSource(audio);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      analyser.connect(context.destination);
      contextRef.current = context;
      analyserRef.current = analyser;
      return analyser;
    } catch {
      // Playback still works; the visualizer falls back to a synthetic pulse.
      return null;
    }
  }, []);

  // Create the audio graph early so the visualizer can show presets before
  // the first track starts.
  useEffect(() => {
    getAnalyser();
  }, [getAnalyser]);

  // Load a new source when the current track changes.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!current?.src) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      return;
    }
    audio.src = current.src;
    audio.load();
    setPosition(0);
    setDuration(0);
  }, [current?.id, current?.src]);

  // Follow the requested play state and keep the analyser graph alive.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !current?.src) return;
    if (!playing) {
      audio.pause();
      return;
    }
    getAnalyser();
    const context = contextRef.current;
    if (context?.state === 'suspended') void context.resume();
    const source = current.src;
    void audio.play().catch((reason: unknown) => {
      // The media element already reported this failure and the queue moved on.
      if (failureSrcRef.current === source) return;
      // Ignore a late failure from a track that already changed.
      if (audio.getAttribute('src') !== source) return;
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      setPlaying(false);
      setError('This track cannot play. Check that the file is still in the download folder.');
    });
  }, [current?.id, current?.src, playing, getAnalyser]);

  const playQueue = useCallback((tracks: PlayerTrack[], startIndex: number) => {
    const playable = tracks.filter((track) => track.src !== '');
    if (playable.length === 0) return;
    const wanted = tracks[startIndex];
    const found = wanted ? playable.findIndex((track) => track.id === wanted.id) : 0;
    failuresRef.current = 0;
    failureSrcRef.current = '';
    setQueue(playable);
    setIndex(found >= 0 ? found : 0);
    setPlaying(true);
    setError(null);
  }, []);

  /** Add songs after the current queue. Starts playback when nothing plays. */
  const addToQueue = useCallback((tracks: PlayerTrack[]) => {
    const playable = tracks.filter((track) => track.src !== '');
    if (playable.length === 0) return;
    const snapshot = snapshotRef.current;
    if (snapshot.queue.length === 0) {
      setQueue(playable);
      setIndex(0);
      setPlaying(true);
      setError(null);
      return;
    }
    setQueue([...snapshot.queue, ...playable]);
  }, []);

  const advance = useCallback((manual: boolean) => {
    const snapshot = snapshotRef.current;
    const length = snapshot.queue.length;
    if (length === 0) return;
    const audio = audioRef.current;

    if (!manual && length === 1) {
      if (snapshot.repeat === 'all' && audio) {
        audio.currentTime = 0;
        void audio.play();
        return;
      }
      setPlaying(false);
      setPosition(0);
      return;
    }

    let nextIndex: number;
    if (snapshot.shuffle) {
      nextIndex = otherIndex(length, snapshot.index);
    } else if (snapshot.index + 1 < length) {
      nextIndex = snapshot.index + 1;
    } else if (manual || snapshot.repeat === 'all') {
      nextIndex = 0;
    } else {
      if (audio) audio.currentTime = 0;
      setPlaying(false);
      setPosition(0);
      return;
    }

    setIndex(nextIndex);
    setPlaying(true);
    setError(null);
  }, []);

  const next = useCallback(() => advance(true), [advance]);

  const previous = useCallback(() => {
    const snapshot = snapshotRef.current;
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setPosition(0);
      return;
    }
    const length = snapshot.queue.length;
    if (length === 0) return;
    const previousIndex = snapshot.shuffle
      ? otherIndex(length, snapshot.index)
      : (snapshot.index - 1 + length) % length;
    setIndex(previousIndex);
    setPlaying(true);
    setError(null);
  }, []);

  const toggle = useCallback(() => {
    if (!current) return;
    setPlaying((value) => !value);
  }, [current]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const max = Number.isFinite(audio.duration) ? audio.duration : 30;
    audio.currentTime = Math.min(Math.max(seconds, 0), max);
    setPosition(audio.currentTime);
  }, []);

  const jumpTo = useCallback((nextIndex: number) => {
    const snapshot = snapshotRef.current;
    if (nextIndex < 0 || nextIndex >= snapshot.queue.length) return;
    setIndex(nextIndex);
    setPlaying(true);
    setError(null);
  }, []);

  const stop = useCallback(() => {
    const audio = audioRef.current;
    if (audio) audio.pause();
    setQueue([]);
    setIndex(0);
    setPlaying(false);
    setPosition(0);
    setDuration(0);
    setError(null);
  }, []);

  const setShuffle = useCallback((value: boolean) => setShuffleState(value), []);

  const cycleRepeat = useCallback(() => {
    setRepeat((mode) => (mode === 'off' ? 'all' : mode === 'all' ? 'one' : 'off'));
  }, []);

  const handleEnded = useCallback(() => {
    const snapshot = snapshotRef.current;
    const audio = audioRef.current;
    if (snapshot.repeat === 'one' && audio) {
      audio.currentTime = 0;
      void audio.play();
      return;
    }
    advance(false);
  }, [advance]);

  // A broken preview must not stop the queue. Try the other tracks, then stop.
  const handleFailure = useCallback(() => {
    const audio = audioRef.current;
    const source = audio?.currentSrc || audio?.getAttribute('src') || '';
    // Some browsers fire more than one error for the same source.
    if (source !== '' && failureSrcRef.current === source) return;
    failureSrcRef.current = source;
    const snapshot = snapshotRef.current;
    setPlaying(false);
    setError('This track is not available.');
    if (snapshot.queue.length > 1 && failuresRef.current < snapshot.queue.length) {
      failuresRef.current += 1;
      advance(false);
    }
  }, [advance]);

  // Kodi-style keyboard shortcuts.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      switch (event.key) {
        case ' ':
          event.preventDefault();
          toggle();
          break;
        case 'ArrowRight':
          event.preventDefault();
          seek((audioRef.current?.currentTime ?? 0) + 10);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          seek((audioRef.current?.currentTime ?? 0) - 10);
          break;
        case 'n':
        case 'N':
          next();
          break;
        case 'p':
        case 'P':
          previous();
          break;
        case 's':
        case 'S':
          setShuffleState((value) => !value);
          break;
        case 'r':
        case 'R':
          cycleRepeat();
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cycleRepeat, next, previous, seek, toggle]);

  const value = useMemo<PlayerContextValue>(
    () => ({
      queue,
      current,
      index,
      playing,
      shuffle,
      repeat,
      error,
      playQueue,
      addToQueue,
      toggle,
      next,
      previous,
      jumpTo,
      stop,
      setShuffle,
      cycleRepeat,
      getAnalyser,
    }),
    [
      queue,
      current,
      index,
      playing,
      shuffle,
      repeat,
      error,
      playQueue,
      addToQueue,
      toggle,
      next,
      previous,
      jumpTo,
      stop,
      setShuffle,
      cycleRepeat,
      getAnalyser,
    ],
  );

  const time = useMemo<PlayerTime>(() => ({ position, duration, seek }), [position, duration, seek]);

  return (
    <PlayerContext.Provider value={value}>
      <TimeContext.Provider value={time}>
        <audio
          ref={audioRef}
          crossOrigin="anonymous"
          preload="auto"
          onPlay={() => {
            failuresRef.current = 0;
            failureSrcRef.current = '';
            setPlaying(true);
          }}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) =>
            setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)
          }
          onEnded={handleEnded}
          onError={handleFailure}
        />
        {children}
      </TimeContext.Provider>
    </PlayerContext.Provider>
  );
}
