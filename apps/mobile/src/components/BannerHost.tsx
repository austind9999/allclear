import { useEffect, useState } from 'react';
import { APP_NAME } from '@/config';
import { severityVar } from '@/model/severity';
import { useStore } from '@/store';
import type { Banner } from '@/store/types';
import { Dot } from './primitives';

/** iOS-style notification banner sliding in from the top while the app is open. */
export default function BannerHost() {
  const banner = useStore((s) => s.ui.banner);
  const openFromBanner = useStore((s) => s.openFromBanner);
  const [rendered, setRendered] = useState<Banner | null>(banner);

  useEffect(() => {
    if (banner) {
      setRendered(banner);
      return;
    }
    const t = setTimeout(() => setRendered(null), 450);
    return () => clearTimeout(t);
  }, [banner]);

  if (!rendered) return null;
  return (
    <div className="banner-root" data-open={banner !== null} role="status" aria-live="assertive">
      <button type="button" className="banner" onClick={openFromBanner}>
        <span className="banner__icon">
          <Dot color="var(--color-accent)" glow size={10} />
        </span>
        <span className="stack-2 grow">
          <span className="row-between micro">
            <span style={{ letterSpacing: '0.06em', textTransform: 'uppercase' }}>
              {APP_NAME} ·{' '}
              {rendered.resolved ? 'Resolved' : rendered.severity >= 4 ? 'Critical' : 'Alert'}
            </span>
            <span>now</span>
          </span>
          <span
            className="banner__title"
            style={{ color: rendered.resolved ? 'var(--ok)' : severityVar(rendered.severity) }}
          >
            {rendered.title}
          </span>
          <span className="banner__body">{rendered.body}</span>
        </span>
      </button>
    </div>
  );
}
