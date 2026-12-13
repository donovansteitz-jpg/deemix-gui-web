import type { ReactNode } from 'react';
import { Cover } from '../ui';

export interface DetailHeaderProps {
  image: string | null;
  title: string;
  eyebrow?: string;
  round?: boolean;
  subtitle?: ReactNode;
  meta?: string[];
  actions?: ReactNode;
}

export function DetailHeader({ image, title, eyebrow, round, subtitle, meta, actions }: DetailHeaderProps) {
  return (
    <header className="detail-hero">
      <Cover src={image} alt={title} round={round} className="hero-cover" />
      <div className="hero-body">
        {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
        <h1 className="hero-title">{title}</h1>
        {subtitle ? <p className="hero-sub">{subtitle}</p> : null}
        {meta && meta.length > 0 ? (
          <p className="hero-meta">
            {meta.map((entry, index) => (
              <span key={`${entry}-${index}`}>
                {index > 0 ? <span className="sep" aria-hidden="true"> · </span> : null}
                {entry}
              </span>
            ))}
          </p>
        ) : null}
        {actions ? <div className="hero-actions">{actions}</div> : null}
      </div>
    </header>
  );
}
