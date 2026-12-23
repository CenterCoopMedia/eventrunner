import { useLayoutEffect, useRef } from 'react';
import { useAnnouncements } from '../hooks/useAnnouncements.js';
import { observeSize } from '../lib/observeSize.js';
import { quietActionClass } from './controlClasses.js';
import ExternalLink from './ExternalLink.jsx';
import NoticeBar from './NoticeBar.jsx';
import './windowNotices.css';

function dismissalId(announcement) {
  return JSON.stringify([
    announcement.id,
    announcement.message,
    announcement.level,
    announcement.startsAt,
    announcement.endsAt,
    announcement.link?.url ?? '',
    announcement.link?.label ?? '',
  ]);
}

export default function AnnouncementBanners() {
  const announcements = useAnnouncements();
  const ref = useRef(null);
  useLayoutEffect(() => {
    const notices = ref.current;
    if (!notices) return undefined;
    const root = document.documentElement.style;
    const keep = () => root.setProperty('--window-notices-height', `${notices.offsetHeight}px`);
    // At once as well, for a browser that cannot watch an element's size.
    keep();
    const size = observeSize(notices, keep);
    return () => {
      size.disconnect();
      root.removeProperty('--window-notices-height');
    };
  }, [announcements]);
  if (announcements.length === 0) return null;
  // Its place here, after the header, keeps the notice early for a keyboard
  // and a screen reader. It is drawn at the end of the window.
  const notices = announcements.map((announcement) => (
    <NoticeBar key={announcement.id} id={dismissalId(announcement)} level={announcement.level}>
      <span className="min-w-0 basis-full sm:me-sm">{announcement.message}</span>
      {announcement.link ? (
        <ExternalLink href={announcement.link.url} className={quietActionClass}>
          {announcement.link.label}
        </ExternalLink>
      ) : null}
    </NoticeBar>
  ));
  return <div ref={ref} className="window-notices no-print">{notices}</div>;
}
