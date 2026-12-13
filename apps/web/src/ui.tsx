import { useEffect, useState, type ReactNode } from 'react';
import { errorText } from './api';

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function formatLongDuration(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.round((total % 3600) / 60);
  if (hours === 0) return `${minutes} min`;
  return `${hours} h ${minutes} min`;
}

export function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace('.0', '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace('.0', '')}K`;
  return String(value);
}

export function Cover({
  src,
  alt,
  round = false,
  className = '',
}: {
  src: string | null;
  alt: string;
  round?: boolean;
  className?: string;
}) {
  return (
    <span className={`cover ${round ? 'cover-round' : ''} ${className}`.trim()}>
      {src ? <img src={src} alt={alt} loading="lazy" /> : <span className="cover-fallback">♪</span>}
    </span>
  );
}

export function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
      <path
        d="M12 3v11m0 0 4-4m-4 4-4-4M5 19h14"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Equalizer({ active }: { active: boolean }) {
  return (
    <svg
      className={`eq ${active ? '' : 'is-paused'}`}
      viewBox="0 0 16 14"
      width="15"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="eq-bar" x="1" y="0" width="2.6" height="14" rx="1.3" />
      <rect className="eq-bar" x="5.4" y="0" width="2.6" height="14" rx="1.3" />
      <rect className="eq-bar" x="9.8" y="0" width="2.6" height="14" rx="1.3" />
      <rect className="eq-bar" x="14.2" y="0" width="2.6" height="14" rx="1.3" />
    </svg>
  );
}

export function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false">
      <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />
    </svg>
  );
}

export function DownloadButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="button primary" type="button" onClick={onClick}>
      <DownloadIcon />
      <span>{label}</span>
    </button>
  );
}

export function Loader({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loader" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

export function useAsync<T>(loader: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> & {
  reload: () => void;
} {
  const [state, setState] = useState<AsyncState<T>>({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let active = true;
    setState((previous) => ({ data: previous.data, error: null, loading: true }));
    loader()
      .then((data) => {
        if (active) setState({ data, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (active) setState({ data: null, error: errorText(error), loading: false });
      });
    return () => {
      active = false;
    };
    // The dependency list is supplied by the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { ...state, reload: () => setNonce((value) => value + 1) };
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-state" role="alert">
      <p>{message}</p>
      {onRetry ? (
        <button className="button ghost small" type="button" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-state">{children}</div>;
}
