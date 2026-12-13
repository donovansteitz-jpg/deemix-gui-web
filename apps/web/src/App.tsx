import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  errorText,
  type AccessState,
  type LibraryTrack,
  type NewQueueItem,
  type OpenTarget,
  type QueueSnapshot,
  type Session,
  type Settings,
  type Track,
} from './api';
import { AlbumPage } from './components/AlbumPage';
import { ArtistPage } from './components/ArtistPage';
import { ChartsPage } from './components/ChartsPage';
import { LibraryPage } from './components/LibraryPage';
import { LockScreen } from './components/LockScreen';
import { LoginScreen } from './components/LoginScreen';
import { MilkdropBackground } from './components/MilkdropBackground';
import { PlayerBar } from './components/PlayerBar';
import { PlaylistPage } from './components/PlaylistPage';
import { PlaylistsPage } from './components/PlaylistsPage';
import { QueueDrawer } from './components/QueueDrawer';
import { SearchPage } from './components/SearchPage';
import { SettingsModal } from './components/SettingsModal';
import { SharePage } from './components/SharePage';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { Visualizer } from './components/Visualizer';
import { fromLibraryTrack, usePlayer, type PlayerTrack } from './player';
import { Loader } from './ui';

const POLL_INTERVAL_MS = 1500;
const MILKDROP_KEY = 'deemix-gui.milkdrop-background';

function readMilkdropBackground(): boolean {
  try {
    return window.localStorage.getItem(MILKDROP_KEY) === 'on';
  } catch {
    return false;
  }
}

type View =
  | { name: 'charts' }
  | { name: 'search'; query: string }
  | { name: 'album'; id: number }
  | { name: 'artist'; id: number }
  | { name: 'playlist'; id: number }
  | { name: 'playlists' }
  | { name: 'library' }
  | { name: 'share'; id: string };

/** Map a Deezer track to the player. Tracks without a preview cannot play. */
function previewTrack(track: Track): PlayerTrack | null {
  if (track.preview === null) return null;
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    cover: track.cover,
    duration: track.duration,
    src: track.preview,
    source: 'preview',
  };
}

function hashFor(view: View): string {
  switch (view.name) {
    case 'charts':
      return '#/charts';
    case 'playlists':
      return '#/playlists';
    case 'library':
      return '#/library';
    case 'share':
      return `#/share/${view.id}`;
    case 'album':
      return `#/album/${view.id}`;
    case 'artist':
      return `#/artist/${view.id}`;
    case 'playlist':
      return `#/playlist/${view.id}`;
    case 'search':
      return `#/search/${encodeURIComponent(view.query)}`;
  }
}

function parseHash(hash: string): View {
  const parts = hash.replace(/^#\/?/, '').split('/').filter((part) => part !== '');
  const [kind, value] = parts;

  if (kind === 'album' && value && /^\d+$/.test(value)) return { name: 'album', id: Number(value) };
  if (kind === 'artist' && value && /^\d+$/.test(value)) return { name: 'artist', id: Number(value) };
  if (kind === 'playlist' && value && /^\d+$/.test(value)) return { name: 'playlist', id: Number(value) };
  if (kind === 'playlists') return { name: 'playlists' };
  if (kind === 'library') return { name: 'library' };
  if (kind === 'share' && value) {
    try {
      return { name: 'share', id: decodeURIComponent(value) };
    } catch {
      return { name: 'charts' };
    }
  }
  if (kind === 'search' && value) {
    try {
      return { name: 'search', query: decodeURIComponent(value) };
    } catch {
      return { name: 'charts' };
    }
  }
  return { name: 'charts' };
}

/** A share link without a session: the visitor can read the list and copy links. */
function PublicSharePage({ id }: { id: string }) {
  return (
    <div className="public-share">
      <header className="public-share-bar">
        <span className="brand-mark" aria-hidden="true">
          ♫
        </span>
        <h1>Deemix</h1>
      </header>
      <main className="public-share-main">
        <SharePage id={id} onDownload={() => undefined} canDownload={false} />
      </main>
    </div>
  );
}

export function App() {
  const [access, setAccess] = useState<AccessState | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<View>(() => parseHash(window.location.hash));
  const [settings, setSettings] = useState<Settings | null>(null);
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [visualizerOpen, setVisualizerOpen] = useState(false);
  const [milkdropBackground, setMilkdropBackground] = useState<boolean>(readMilkdropBackground);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const doneCountRef = useRef(0);

  const {
    current,
    playing,
    playQueue,
    toggle: togglePlayback,
    next: nextTrack,
    previous: previousTrack,
    stop: stopPlayback,
    getAnalyser,
  } = usePlayer();

  useEffect(() => {
    let active = true;
    api
      .access()
      .then((next) => {
        if (active) setAccess(next);
      })
      .catch(() => {
        // An old server has no access route. The app still works on this machine.
        if (active) setAccess({ passwordRequired: false, unlocked: true });
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (access === null || !access.unlocked) return;
    let active = true;
    api
      .session()
      .then((next) => {
        if (active) setSession(next);
      })
      .catch(() => {
        if (active) {
          setSession({ loggedIn: false, user: null, reason: 'Cannot reach the server. Check that it is running.' });
        }
      });
    return () => {
      active = false;
    };
  }, [access]);

  useEffect(() => {
    const onHashChange = (): void => setView(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // The password changed elsewhere: drop back to the lock screen instead of failing every call.
  useEffect(() => {
    const onLocked = (): void => {
      setAccess((current) => (current === null ? current : { ...current, unlocked: false }));
    };
    window.addEventListener('deemix-gui:locked', onLocked);
    return () => window.removeEventListener('deemix-gui:locked', onLocked);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loggedIn = session?.loggedIn === true;

  const refreshQueue = useCallback(async () => {
    try {
      const next = await api.getQueue();
      setQueue(next);
      // A new finished download means new files to show in the library.
      if (next.counts.done > doneCountRef.current) setLibraryVersion((value) => value + 1);
      doneCountRef.current = next.counts.done;
    } catch {
      // Keep the last snapshot when the poll fails.
    }
  }, []);

  // Settings may be opened long after the first answer, so ask again when it opens.
  useEffect(() => {
    if (!settingsOpen || access === null || !access.unlocked) return;
    let active = true;
    void api
      .access()
      .then((next) => {
        if (active) setAccess(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [settingsOpen, access === null]);

  useEffect(() => {
    if (!loggedIn) return;
    void refreshQueue();
    void api
      .getSettings()
      .then(setSettings)
      .catch(() => undefined);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshQueue();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [loggedIn, refreshQueue]);

  const navigate = useCallback((next: View) => {
    const nextHash = hashFor(next);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    } else {
      setView(next);
    }
  }, []);

  const open = useCallback(
    (target: OpenTarget) => navigate({ name: target.kind, id: target.id }),
    [navigate],
  );

  const play = useCallback(
    (tracks: Track[], index: number) => {
      const playable: PlayerTrack[] = [];
      let start = 0;
      tracks.forEach((track, position) => {
        const mapped = previewTrack(track);
        if (mapped === null) return;
        if (position === index) start = playable.length;
        playable.push(mapped);
      });
      if (playable.length === 0) return;
      playQueue(playable, start);
      setVisualizerOpen(true);
    },
    [playQueue],
  );

  const playLibrary = useCallback(
    (tracks: LibraryTrack[], index: number) => {
      if (tracks.length === 0) return;
      playQueue(tracks.map(fromLibraryTrack), index);
      setVisualizerOpen(true);
    },
    [playQueue],
  );

  const toggleMilkdropBackground = useCallback(() => {
    setMilkdropBackground((value) => {
      const next = !value;
      try {
        window.localStorage.setItem(MILKDROP_KEY, next ? 'on' : 'off');
      } catch {
        // The choice still holds for this visit.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!current) setVisualizerOpen(false);
  }, [current]);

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
      if ((event.key === 'v' || event.key === 'V') && current) {
        setVisualizerOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current]);

  const download = useCallback(
    async (items: NewQueueItem[]) => {
      if (!loggedIn) return;
      try {
        await api.enqueue(items);
        setDrawerOpen(true);
        setToast(items.length === 1 ? 'Added to the download queue.' : `Added ${items.length} items to the queue.`);
        await refreshQueue();
      } catch (error) {
        setToast(errorText(error));
      }
    },
    [loggedIn, refreshQueue],
  );

  const runQueueAction = async (key: string, action: () => Promise<unknown>): Promise<void> => {
    setPending(key);
    try {
      await action();
      await refreshQueue();
    } catch (error) {
      setToast(errorText(error));
    } finally {
      setPending(null);
    }
  };

  const handleLoggedIn = (next: Session): void => {
    setSession(next);
    // Keep a shared playlist link after the login screen.
    if (window.location.hash.startsWith('#/share/')) {
      setView(parseHash(window.location.hash));
    } else {
      navigate({ name: 'charts' });
    }
  };

  const handleLogout = async (): Promise<void> => {
    try {
      await api.logout();
    } catch {
      // The local session is cleared either way.
    }
    setSession({ loggedIn: false, user: null });
    setQueue(null);
    setDrawerOpen(false);
    stopPlayback();
    setVisualizerOpen(false);
  };

  const changeAccessPassword = async (password: string): Promise<void> => {
    const next = await api.setAccessPassword(password);
    setSettings((current) =>
      current === null ? current : { ...current, accessPasswordSet: next.passwordRequired },
    );
    // The warning must follow the new state at once, not after a reload.
    const fresh = await api.access().catch(() => null);
    setAccess((current) =>
      fresh ??
      (current === null
        ? current
        : { ...current, passwordRequired: next.passwordRequired, openToNetwork: false }),
    );
  };

  const saveSettings = async (patch: Partial<Settings>): Promise<void> => {
    setSavingSettings(true);
    try {
      setSettings(await api.saveSettings(patch));
      setSettingsOpen(false);
      setToast('Settings saved.');
    } finally {
      setSavingSettings(false);
    }
  };

  if (access === null) {
    return (
      <div className="boot">
        <Loader label="Starting Deemix GUI…" />
      </div>
    );
  }

  if (!access.unlocked) {
    // A share link is readable even when the server is locked for other devices.
    if (view.name === 'share') return <PublicSharePage id={view.id} />;
    return (
      <LockScreen
        passwordRequired={access.passwordRequired}
        onUnlocked={() => setAccess({ passwordRequired: true, unlocked: true })}
      />
    );
  }

  if (session === null) {
    return (
      <div className="boot">
        <Loader label="Starting Deemix GUI…" />
      </div>
    );
  }

  if (!session.loggedIn || !session.user) {
    // A share link is readable without a session; only copying is offered.
    if (view.name === 'share') return <PublicSharePage id={view.id} />;
    return <LoginScreen reason={session.reason} onLoggedIn={handleLoggedIn} />;
  }

  const activeNav =
    view.name === 'charts'
      ? 'charts'
      : view.name === 'playlists'
        ? 'playlists'
        : view.name === 'library'
          ? 'library'
          : 'search';

  return (
    <div className={`shell ${milkdropBackground ? 'has-milkdrop' : ''}`}>
      {milkdropBackground ? (
        <MilkdropBackground getAnalyser={getAnalyser} paused={visualizerOpen} />
      ) : null}

      <TopBar
        user={session.user}
        onSearch={(query) => navigate({ name: 'search', query })}
        onSettings={() => setSettingsOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <Sidebar
        active={activeNav}
        onNavigate={(key) =>
          navigate(
            key === 'charts'
              ? { name: 'charts' }
              : key === 'playlists'
                ? { name: 'playlists' }
                : { name: 'library' },
          )
        }
        queueCount={queue ? queue.counts.queued + queue.counts.running : 0}
        onToggleQueue={() => setDrawerOpen((value) => !value)}
      />

      <main className="main">
        {view.name === 'charts' ? (
          <ChartsPage open={open} onDownload={(items) => void download(items)} onPlay={play} />
        ) : null}
        {view.name === 'search' ? (
          <SearchPage
            key={view.query}
            query={view.query}
            open={open}
            onDownload={(items) => void download(items)}
            onPlay={play}
          />
        ) : null}
        {view.name === 'album' ? (
          <AlbumPage
            key={view.id}
            id={view.id}
            open={open}
            onDownload={(items) => void download(items)}
            onPlay={play}
          />
        ) : null}
        {view.name === 'artist' ? (
          <ArtistPage
            key={view.id}
            id={view.id}
            open={open}
            onDownload={(items) => void download(items)}
            onPlay={play}
          />
        ) : null}
        {view.name === 'playlist' ? (
          <PlaylistPage
            key={view.id}
            id={view.id}
            open={open}
            onDownload={(items) => void download(items)}
            onPlay={play}
          />
        ) : null}
        {view.name === 'playlists' ? (
          <PlaylistsPage open={open} onDownload={(items) => void download(items)} />
        ) : null}
        {view.name === 'library' ? (
          <LibraryPage refreshKey={libraryVersion} onPlay={playLibrary} />
        ) : null}
        {view.name === 'share' ? (
          <SharePage
            key={view.id}
            id={view.id}
            onDownload={(items) => void download(items)}
            canDownload
          />
        ) : null}
      </main>

      <PlayerBar onOpenVisualizer={() => setVisualizerOpen(true)} />

      <QueueDrawer
        snapshot={queue}
        open={drawerOpen}
        pending={pending}
        onToggle={() => setDrawerOpen((value) => !value)}
        onPause={() => void runQueueAction('pause', api.pause)}
        onResume={() => void runQueueAction('resume', api.resume)}
        onClearFinished={() => void runQueueAction('clear', api.clearFinished)}
        onRetry={(id) => void runQueueAction(id, () => api.retry(id))}
        onCancel={(id) => void runQueueAction(id, () => api.cancel(id))}
        onRemove={(id) => void runQueueAction(id, () => api.removeItem(id))}
        onAddLinks={(items) => void download(items)}
      />

      {visualizerOpen && current ? (
        <Visualizer
          key={current.id}
          track={current}
          playing={playing}
          getAnalyser={getAnalyser}
          onToggle={togglePlayback}
          onNext={nextTrack}
          onPrevious={previousTrack}
          onClose={() => setVisualizerOpen(false)}
          background={milkdropBackground}
          onToggleBackground={toggleMilkdropBackground}
        />
      ) : null}

      {toast ? (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button className="button ghost small" type="button" onClick={() => setToast(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {settings ? (
        <SettingsModal
          open={settingsOpen}
          settings={settings}
          saving={savingSettings}
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
          accessPasswordSet={settings.accessPasswordSet}
          accessOpenWarning={access.openToNetwork === true}
          onChangeAccessPassword={changeAccessPassword}
          milkdropBackground={milkdropBackground}
          onToggleMilkdrop={toggleMilkdropBackground}
        />
      ) : null}
    </div>
  );
}
