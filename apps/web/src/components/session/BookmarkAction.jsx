// Eligible readers save to their account; other readers save in this
// browser. SessionActions owns the feature flag. Storage refusal preserves
// the signed-out reader's sign-in path.
import { useCallback, useEffect, useState } from 'react';
import { sessionCancelled } from 'shared/sessionCancelled';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { PublicLink as Link } from '../PublicLink.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useRestoringSession } from '../AuthGate.jsx';
import { useProfile } from '../../contexts/ProfileContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { setSessionBookmarked } from '../../lib/bookmarksSource.js';
import { setDeviceBookmarked } from '../../lib/deviceBookmarkChanges.js';
import { useDeviceBookmarks } from '../../hooks/useDeviceBookmarks.js';
import { useSessionAccessRefusal } from '../../hooks/useSessionAccessRefusal.js';
import { ticketAccessState, ticketAccessText } from '../../lib/ticketAccess.js';
import { quietActionClass } from '../controlClasses.js';
import { rowActionClass } from './sessionActionClass.js';
import TicketAccessNote from './TicketAccessNote.jsx';
import ActionIcon, { iconActionClass } from './ActionIcon.jsx';
import { bookmarkRefusalSpanish } from '../../lib/bookmarkSpanish.js';
import { isUnconfirmedError, noConnection } from '../../lib/authedWrite.js';

/**
 * `iconOnly` draws the control as a bookmark icon (session-card schedule,
 * #2055): the same button, state and words, the words kept for assistive
 * technology and shown as the tooltip.
 *
 * `readOnly` states a save and takes no press: the list that this device keeps
 * of My schedule, while the account has not answered.
 *
 * `boxed` draws the control as a button, where it leads the session's page.
 *
 * @param {{ session: { id: string }, bookmarked?: boolean, iconOnly?: boolean, boxed?: boolean, readOnly?: boolean }} props
 */
export default function BookmarkAction({ session, bookmarked = false, iconOnly = false, boxed = false, readOnly = false }) {
  const shape = iconOnly ? iconActionClass : boxed ? quietActionClass : rowActionClass;
  const { user } = useAuth();
  const { attendeeAccess, profileReady, profileFailed } = useProfile();
  const { text } = usePublicLanguage();
  const { showToast } = useToast();
  const device = useDeviceBookmarks();
  const deviceOnly = !user || !attendeeAccess;
  // A remembered session still restoring is a reader whose saves are in
  // their account: wait for it rather than offer the browser-only bookmark
  // (#957). A visitor with no remembered session keeps the browser form.
  const restoringSession = useRestoringSession();
  // After a failed account read the control saves in this browser, and the
  // reader can add those saves to the account later.
  const profileLoading = !readOnly && (restoringSession || Boolean(user && !profileReady && !profileFailed));
  const deviceSaved = device.ids.includes(session.id);
  const importing = device.merging.includes(session.id);
  const [pending, setPending] = useState(false);
  // Optimistic local override so a click feels instant; cleared on a
  // failed request (see onClick's catch) AND, below, once `bookmarked`
  // itself changes — the owning subscription's next snapshot confirming
  // OUR write, but just as importantly a DIFFERENT change arriving (a
  // toggle from another tab, an admin action, or the signed-in identity
  // switching). Without that second clear, `optimistic` would keep
  // masking `bookmarked` forever after a successful write: the next click
  // would compute `next = !isBookmarked` off the stale optimistic value
  // instead of the server's real state, sending the inverse of what the
  // user actually sees on screen.
  const [optimistic, setOptimistic] = useState(null);
  const [ticketState, setTicketDenial] = useSessionAccessRefusal(user, session.id, attendeeAccess);
  const isBookmarked = readOnly ? bookmarked : optimistic && optimistic.uid === user?.uid && optimistic.deviceSaved === deviceSaved
    ? optimistic.value : deviceOnly ? deviceSaved : bookmarked || deviceSaved;

  // Keyed on the session and the signed-in identity too: switching users
  // (or the card being reused for a different session without a fresh
  // mount) must not carry a stale optimistic value across the switch.
  useEffect(() => {
    setOptimistic(null);
  }, [bookmarked, session.id, user?.uid, attendeeAccess]);
  useEffect(() => {
    setOptimistic((previous) => previous && previous.deviceSaved !== deviceSaved ? null : previous);
  }, [deviceSaved]);

  // A cancelled session takes no new save (#2274); the server refuses one.
  // The control keeps its place, so a removal never moves the row.
  const closed = sessionCancelled(session) && !isBookmarked && !profileLoading;

  const onClick = useCallback(async () => {
    if (readOnly || pending || importing || profileLoading || closed) return;
    const next = !isBookmarked;
    if (deviceOnly) {
      if (!setDeviceBookmarked(session.id, next)) {
        showToast(text('This browser could not save the session. Check your browser storage settings.', 'Este navegador no pudo guardar la sesión. Revisa la configuración de almacenamiento del navegador.'), { tone: 'error' });
      }
      return;
    }
    setOptimistic({ value: next, deviceSaved: deviceSaved && next, uid: user.uid });
    setPending(true);
    // Removing a browser save also withdraws it from an import that has
    // not started. In-flight imports hold this control busy instead.
    if (deviceSaved && !next && !setDeviceBookmarked(session.id, false)) {
      setOptimistic(null);
      setPending(false);
      showToast(text('This browser could not remove the saved session. Check your browser storage settings and try again.', 'Este navegador no pudo quitar la sesión guardada. Revisa la configuración de almacenamiento del navegador y vuelve a intentarlo.'), { tone: 'error' });
      return;
    }
    try {
      await setSessionBookmarked({ user, sessionId: session.id, bookmarked: next });
      setTicketDenial(null);
    } catch (err) {
      // A removal with no answer may be stored (#1525); the account list
      // shows what is, so the browser copy is not put back.
      if (deviceSaved && !next && !isUnconfirmedError(err)) setDeviceBookmarked(session.id, true);
      setOptimistic(null);
      const ticket = ticketAccessState(err.code);
      if (ticket) setTicketDenial({ state: ticket, uid: user.uid, sessionId: session.id });
      else showToast(text(...(noConnection(err) ?? [
        err.message || 'The bookmark could not be saved. Try again.',
        isUnconfirmedError(err) ? 'El servidor no confirmó el cambio. Es posible que esté guardado. Tu programa muestra lo que está guardado.'
          : bookmarkRefusalSpanish(err) ?? (next ? 'No se pudo guardar la sesión. Vuelve a intentarlo.'
            : 'No se pudo quitar la sesión guardada. Vuelve a intentarlo.'),
      ])), { tone: 'error' });
    } finally {
      setPending(false);
    }
  }, [user, isBookmarked, session.id, showToast, pending, importing, profileLoading, deviceOnly, deviceSaved, setTicketDenial, text, closed, readOnly]);

  if (closed && !user && !device.available) return null;
  const signInLabel = text('Sign in to save sessions', 'Inicia sesión para guardar sesiones');
  if (!readOnly && !profileLoading && deviceOnly && !device.available && !user) {
    return (
      <Link to="/signin" className={shape} title={iconOnly ? signInLabel : undefined}>
        {iconOnly ? <><ActionIcon name="bookmark" /><span className="sr-only">{signInLabel}</span></> : signInLabel}
      </Link>
    );
  }

  if (!readOnly && !profileLoading && deviceOnly && !device.available) return null;

  // Keep focus while an account write or browser import is in flight.
  // The click guard prevents another request, and aria-busy states the wait.
  const label = profileLoading ? text('Checking your saved sessions…', 'Consultando tus sesiones guardadas…') : closed ? text('Saving is closed', 'Ya no se puede guardar') : isBookmarked ? text('Bookmarked', 'Guardada') : text('Bookmark', 'Guardar');
  const button = (
    <button
      type="button"
      className={shape}
      data-held-slot=""
      onClick={onClick}
      aria-disabled={readOnly || pending || importing || profileLoading || closed || undefined}
      aria-busy={pending || importing || profileLoading || undefined}
      aria-pressed={profileLoading || closed ? undefined : isBookmarked}
      title={iconOnly ? label : undefined}
    >
      {/* A text control has no padding for the busy figure, so while this
          control owns it, heldFigure.css draws the ampersand in this fixed
          1em slot, over the star or, while the profile loads, over a no-break
          space that gives the slot the line's height:
          the label and width stay the same (#618). The icon form holds the
          figure over the icon the same way. */}
      {iconOnly ? (
        <>
          <span aria-hidden="true" className="inline-grid place-items-center" data-held-glyph="">
            <ActionIcon name="bookmark" filled={!profileLoading && isBookmarked} />
          </span>
          <span className="sr-only">{label}</span>
        </>
      ) : (
        <>
          <span aria-hidden="true" className="inline-block w-[1em] text-center" data-held-glyph="">{profileLoading ? '\u00a0' : isBookmarked ? '★' : '☆'}</span>
          {/* The wait is wider than the answer and wrapped the row on a phone, so it is said and "Bookmark" shows.
              "Bookmarked" is wider; its width is held from the start, so the answer or a save never wraps the row (#2368). */}
          <span data-reserve={text('Bookmarked', 'Guardada')} className="bookmark-word">
            {profileLoading ? <><span aria-hidden="true">{text('Bookmark', 'Guardar')}</span><span className="sr-only">{label}</span></> : label}
          </span>
        </>
      )}
    </button>
  );
  return <TicketAccessNote text={ticketState ? ticketAccessText(ticketState, 'session', text) : null}>{button}</TicketAccessNote>;
}
