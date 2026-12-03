// The unpublished-changes count in the shell (issue #196): a small yellow
// mark with the number, at the head of the rail on a wide screen and in the
// phone's top bar beside Menu. It opens the Unpublished changes page.
//
// It reads the shell's server-maintained count (PendingChangesContext),
// never draft rows or publish runs. Its slot keeps its size at zero, so the
// mark appears without moving anything. The Unpublished changes page has
// no mark and no slot: that page counts the rows it shows, two figures side
// by side could disagree for a moment, and a mark that never appears there
// needs no space held.
//
// The number is spoken as a sentence ("3 unpublished changes"), shown in a
// tooltip on hover and focus, and a change of the count after it first
// arrives is announced once, politely. A count that cannot be read shows
// nothing: that failure is ours to fix, and PendingChangesContext reports it.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, matchPath, useLocation } from 'react-router';
import AdminIcon from './AdminIcon.jsx';
import { usePendingChanges } from '../PendingChangesContext.jsx';
import './pendingChangesCount.css';

export const UNPUBLISHED_PATH = '/admin/unpublished';

/** "1 unpublished change", "3 unpublished changes". */
export function pendingCountWords(total) {
  return `${total} unpublished ${total === 1 ? 'change' : 'changes'}`;
}

// matchPath does not decode percent-encoding. The router still renders the
// page for an encoded spelling, so decode each segment first. A decoded
// slash is put back as %2F: the router does not treat that as a separator,
// and /admin/unpublished%2F is the not-found screen, not this page. A bad
// escape stays unmatched rather than throwing.
function decodePathname(pathname) {
  try {
    return String(pathname ?? '')
      .split('/')
      .map((segment) => (segment === '' ? '' : decodeURIComponent(segment).replaceAll('/', '%2F')))
      .join('/');
  } catch {
    return pathname;
  }
}

/**
 * The mark without the shell's count: what the specimen draws.
 *
 * @param {{ total: number }} props
 */
export function PendingChangesCountView({ total }) {
  const linkRef = useRef(null);
  const tooltipRef = useRef(null);
  const tooltipId = useId();
  const [tip, setTip] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const shown = total > 0;
  const words = pendingCountWords(total);

  useLayoutEffect(() => {
    if (!tip || !linkRef.current || !tooltipRef.current) return undefined;
    const place = () => {
      const anchor = linkRef.current.getBoundingClientRect();
      const hint = tooltipRef.current.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      setPosition({
        left: Math.max(8, Math.min(anchor.left, width - hint.width - 8)),
        top: Math.min(anchor.bottom + 6, window.innerHeight - hint.height - 8),
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [tip, words]);

  useEffect(() => {
    if (!tip) return undefined;
    const dismiss = (event) => { if (event.key === 'Escape') setTip(false); };
    document.addEventListener('keydown', dismiss, true);
    return () => document.removeEventListener('keydown', dismiss, true);
  }, [tip]);

  return (
    <span className="admin-pending-count">
      {shown ? (
        <Link
          ref={linkRef}
          to={UNPUBLISHED_PATH}
          className="admin-pending-count__link"
          aria-label={words}
          data-pending-total={total}
          onClick={() => setTip(false)}
          onFocus={() => setTip(true)}
          onBlur={() => setTip(false)}
          onPointerEnter={() => setTip(true)}
          onPointerLeave={() => setTip(false)}
        >
          <span className="admin-pending-count__mark" aria-hidden="true">
            <AdminIcon name="edit" />
            <span className="admin-pending-count__number">{total > 99 ? '99+' : total}</span>
          </span>
        </Link>
      ) : null}
      {tip && shown ? createPortal(
        <span ref={tooltipRef} id={tooltipId} role="tooltip" aria-hidden="true" className="admin-control-tooltip" style={position}>
          {words}
        </span>,
        document.body,
      ) : null}
    </span>
  );
}

/**
 * The shell's mark, fed by the count document. A count that arrived stays
 * through a later failure while the read retries; one that never arrived
 * shows nothing. `hidden` takes the mark out of the bar (the phone's open
 * menu sheet) but keeps its announcements, so a change is still heard.
 *
 * @param {{ hidden?: boolean }} props
 */
export default function PendingChangesCount({ hidden = false }) {
  const { ready, total } = usePendingChanges();
  // The router's own matcher: any case, a trailing slash allowed.
  const onOwnPage = matchPath(UNPUBLISHED_PATH, decodePathname(useLocation().pathname));
  const count = ready ? total : 0;

  // Announce a change of the count once, never the first arrival.
  const [announcement, setAnnouncement] = useState('');
  const heard = useRef(null);
  useEffect(() => {
    if (!ready) return;
    if (heard.current !== null && heard.current !== total) {
      setAnnouncement(total === 0 ? 'No unpublished changes.' : `${pendingCountWords(total)}.`);
    }
    heard.current = total;
  }, [ready, total]);

  return (
    <>
      {onOwnPage || hidden ? null : <PendingChangesCountView total={count} />}
      <span className="sr-only" aria-live="polite">{announcement}</span>
    </>
  );
}
