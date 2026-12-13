import { useState, type FormEvent } from 'react';
import type { User } from '../api';

export interface TopBarProps {
  user: User;
  onSearch: (query: string) => void;
  onSettings: () => void;
  onLogout: () => void;
}

export function TopBar({ user, onSearch, onSettings, onLogout }: TopBarProps) {
  const [query, setQuery] = useState('');

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const value = query.trim();
    if (value !== '') onSearch(value);
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand-mark" aria-hidden="true">
          ♫
        </span>
        <div className="topbar-brand">
          <h1>Deemix</h1>
          <span className="muted">Deezer downloader</span>
        </div>
      </div>

      <form className="search-form topbar-search" role="search" onSubmit={submit}>
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="m16.5 16.5 4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <input
          className="search-input"
          type="search"
          value={query}
          placeholder="Search Deezer"
          aria-label="Search Deezer"
          onChange={(event) => setQuery(event.target.value)}
        />
      </form>

      <div className="topbar-right">
        <button className="icon-button" type="button" title="Settings" aria-label="Settings" onClick={onSettings}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path
              d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.36a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.64 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.64a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.36 9a1.7 1.7 0 0 0 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className="topbar-user">
          <span className="account-avatar">
            {user.picture ? <img src={user.picture} alt="" /> : user.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="topbar-user-name" title={user.name}>
            {user.name}
          </span>
        </div>
        <button className="button ghost small" type="button" onClick={onLogout}>
          Log out
        </button>
      </div>
    </header>
  );
}
