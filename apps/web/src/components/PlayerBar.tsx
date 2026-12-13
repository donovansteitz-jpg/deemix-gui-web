import { useEffect, useState } from 'react';
import { usePlayer, usePlayerTime } from '../player';
import { Cover, formatDuration } from '../ui';

function PreviousIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M18 6v12l-9-6 9-6ZM6 5v14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function NextIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M6 6v12l9-6-9-6ZM18 5v14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M8 5h3v14H8V5Zm5 0h3v14h-3V5Z" fill="currentColor" />
    </svg>
  );
}

function ShuffleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M16 4h4v4M20 4l-6 6M4 20l6-6M16 20h4v-4M20 20l-6-6M4 4l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RepeatIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M4 10V8a3 3 0 0 1 3-3h11M20 14v2a3 3 0 0 1-3 3H6M17 2l3 3-3 3M7 22l-3-3 3-3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function QueueIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M4 6h11M4 12h11M4 18h7M17 14v6l5-3-5-3Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function VisualizerIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M4 15v-4M9 18V8M14 16V7M19 14v-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
      <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export function PlayerBar({ onOpenVisualizer }: { onOpenVisualizer: () => void }) {
  const player = usePlayer();
  const { position, duration, seek } = usePlayerTime();
  const [queueOpen, setQueueOpen] = useState(false);

  useEffect(() => {
    if (!player.current) setQueueOpen(false);
  }, [player.current]);

  if (!player.current) return null;

  const { current, queue, index, playing, shuffle, repeat, error } = player;
  const max = duration > 0 ? duration : 30;
  const repeatTitle =
    repeat === 'off' ? 'Repeat off (R)' : repeat === 'one' ? 'Repeat one track (R)' : 'Repeat the queue (R)';

  return (
    <section className="player" aria-label="Player">
      {queueOpen ? (
        <ol className="player-queue" aria-label="Play queue">
          {queue.map((track, queueIndex) => (
            <li key={`${track.id}-${queueIndex}`}>
              <button
                className={`player-queue-row ${queueIndex === index ? 'is-current' : ''}`}
                type="button"
                onClick={() => player.jumpTo(queueIndex)}
                title={`Play ${track.title}`}
                aria-current={queueIndex === index ? 'true' : undefined}
              >
                <span className="player-queue-index">{queueIndex + 1}</span>
                <span className="player-queue-title">{track.title}</span>
                <span className="player-queue-artist">{track.artist}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}

      <div className="player-bar">
        <div className="player-track">
          <Cover src={current.cover} alt="" className="player-cover" />
          <div className="player-meta">
            <span className="player-title" title={current.title}>
              {current.title}
            </span>
            <span className="player-artist" title={current.artist}>
              {current.artist}
            </span>
            {error ? <span className="player-error">{error}</span> : null}
          </div>
        </div>

        <div className="player-center">
          <div className="player-controls">
            <button type="button" onClick={player.previous} aria-label="Previous track" title="Previous (P)">
              <PreviousIcon />
            </button>
            <button
              className="player-toggle"
              type="button"
              onClick={player.toggle}
              aria-label={playing ? 'Pause' : 'Play'}
              title={playing ? 'Pause (Space)' : 'Play (Space)'}
            >
              {playing ? <PauseIcon /> : <PlayIcon />}
            </button>
            <button type="button" onClick={player.next} aria-label="Next track" title="Next (N)">
              <NextIcon />
            </button>
          </div>
          <div className="player-seek">
            <span className="player-time">{formatDuration(position)}</span>
            <input
              className="player-range"
              type="range"
              min={0}
              max={max}
              step={0.1}
              value={Math.min(position, max)}
              aria-label="Seek"
              onChange={(event) => seek(Number(event.target.value))}
            />
            <span className="player-time">{formatDuration(duration)}</span>
          </div>
        </div>

        <div className="player-extra">
          <button
            className={`player-mode ${shuffle ? 'is-on' : ''}`}
            type="button"
            aria-pressed={shuffle}
            aria-label="Shuffle"
            title={shuffle ? 'Shuffle on (S)' : 'Shuffle off (S)'}
            onClick={() => player.setShuffle(!shuffle)}
          >
            <ShuffleIcon />
          </button>
          <button
            className={`player-mode ${repeat === 'off' ? '' : 'is-on'}`}
            type="button"
            aria-label={repeatTitle}
            title={repeatTitle}
            onClick={player.cycleRepeat}
          >
            <RepeatIcon />
            {repeat === 'one' ? <span className="player-badge">1</span> : null}
          </button>
          <button
            className="player-mode"
            type="button"
            aria-pressed={queueOpen}
            aria-label="Show the queue"
            title="Show the queue"
            onClick={() => setQueueOpen((value) => !value)}
          >
            <QueueIcon />
          </button>
          <button
            className="player-mode"
            type="button"
            aria-label="Open the visualizer"
            title="Visualizer (V)"
            onClick={onOpenVisualizer}
          >
            <VisualizerIcon />
          </button>
          <button className="player-mode" type="button" aria-label="Stop playback" title="Stop" onClick={player.stop}>
            <CloseIcon />
          </button>
        </div>
      </div>
    </section>
  );
}
