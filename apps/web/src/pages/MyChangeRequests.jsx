// The reader's own change requests (issue #330), at /profile/change-requests.
//
// The list comes from listMyChangeRequests, which answers only the signed-in
// account's requests and only requester-safe fields: the words and page they
// sent, the status, the history of statuses with their times, and, once the
// request is done or declined, the reply and the result link the event team
// wrote for them. The page never reads change_requests itself; the rules
// keep that document to admins.
//
// The request text, the page and the reply are the requester's or the
// team's own words: each renders as text, never as markup or a link. The
// result link is a link only when it is on this site's own origin, checked
// again here after the server checked it.
//
// Every outcome email links here, so the page works while the flag is off:
// a reader can still see what they sent.
import { useCallback, useEffect, useRef, useState } from 'react';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { secondaryActionClass } from '../components/controlClasses.js';
import { requestRefusalWords } from '../lib/requestSpanish.js';
import { listMyChangeRequests } from '../lib/changeRequestApi.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { useRouteSignIn } from '../lib/routeResult.js';
import { eventAppPath } from '../lib/eventPath.js';
import BusyLabel from '../components/BusyLabel.jsx';

// [English, Spanish].
const STATUS_WORDS = Object.freeze({
  new: ['Received', 'Recibida'],
  in_progress: ['In progress', 'En curso'],
  done: ['Done', 'Hecha'],
  declined: ['Not planned', 'No prevista'],
});

/** The word a requester reads for a status, as [English, Spanish]. Anything unknown reads as Received. */
export function statusWord(status) {
  return STATUS_WORDS[status] ?? STATUS_WORDS.new;
}

/** Only stored results within this event can become a link. */
function eventResultHref(value) {
  if (typeof value !== 'string' || typeof window === 'undefined') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password || url.origin !== window.location.origin || eventAppPath(url.pathname) === null) return null;
    return url.href;
  } catch {
    return null;
  }
}

function formatted(iso, language) {
  const date = iso ? new Date(iso) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString(language === 'es' ? 'es-US' : undefined) : null;
}

function Time({ iso }) {
  const { language } = usePublicLanguage();
  const words = formatted(iso, language);
  return words ? <time dateTime={iso}>{words}</time> : null;
}

/** One request, as its requester reads it. */
function RequestItem({ request }) {
  const { language, text } = usePublicLanguage();
  const outcome = request.outcome;
  const resultHref = eventResultHref(outcome?.resultUrl);
  // A "new" after the first entry is the request opened again.
  const history = (request.history || []).map((entry, index) => ({
    ...entry,
    word: entry.status === 'new' && index > 0 ? text('Reopened', 'Reabierta') : text(...statusWord(entry.status)),
  }));
  return (
    <li className="space-y-sm border-t-hairline border-t-rule-hairline pt-md first:border-t-0 first:pt-0">
      <h2 className="font-heading text-h3 font-semibold">
        {text('Request sent', 'Solicitud enviada')} {formatted(request.createdAt, language) ?? ''}
      </h2>
      <p>
        <span className="font-semibold">{text('Status:', 'Estado:')} </span>
        {text(...statusWord(request.status))}
      </p>
      {request.page ? (
        <p className="text-text-secondary">
          <span className="font-semibold">{text('Page:', 'Página:')} </span>
          {request.page}
        </p>
      ) : null}
      <div>
        <p className="font-semibold">{text('Your request', 'Tu solicitud')}</p>
        <p className="whitespace-pre-wrap break-words">{request.message}</p>
      </div>
      {outcome?.reply ? (
        <div>
          <p className="font-semibold">{text('Reply from the event team', 'Respuesta del equipo del evento')}</p>
          <p className="whitespace-pre-wrap break-words">{outcome.reply}</p>
        </div>
      ) : null}
      {resultHref ? (
        <p>
          <a href={resultHref} className="underline">{text('See the result', 'Ver el resultado')}</a>
        </p>
      ) : null}
      {history.length > 0 ? (
        <div>
          <p id={`history-${request.id}`} className="font-semibold">{text('History', 'Historial')}</p>
          <ol aria-labelledby={`history-${request.id}`} className="space-y-3xs text-text-secondary">
            {history.map((entry, index) => (
              <li key={`${index}-${entry.status}-${entry.at}`}>
                <span>{entry.word}</span>
                {' · '}
                <Time iso={entry.at} />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </li>
  );
}

export default function MyChangeRequests() {
  const { text } = usePublicLanguage();
  useDocumentTitle(text('Your change requests', 'Tus solicitudes de cambio'));
  const { user } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const demo = isReadOnlyDemo(eventConfig);
  // Answers are kept with the uid they belong to, so a sign-out or a switch
  // of account never shows the last reader's requests.
  const [loaded, setLoaded] = useState(null);
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    if (!user?.emailVerified) return;
    const ticket = requestRef.current + 1;
    requestRef.current = ticket;
    setBusy(true);
    const result = await listMyChangeRequests({ user });
    if (requestRef.current !== ticket) return;
    setLoaded({ uid: user.uid, ...result });
    setBusy(false);
  }, [user]);

  useEffect(() => {
    if (demo || !user?.emailVerified) return undefined;
    load();
    return () => {
      // A late answer for an earlier reader is dropped.
      requestRef.current += 1;
    };
  }, [demo, user, load]);

  // An unverified account ends on a link to sign-in (SignInPanel says so for a signed-out reader).
  useRouteSignIn(!demo && Boolean(user) && !user.emailVerified, text('Sign in with an emailed code to see your change requests.', 'Inicia sesión con un código por correo para ver tus solicitudes de cambio.'));
  const heading = <h1 className="font-heading text-h1 font-semibold">{text('Your change requests', 'Tus solicitudes de cambio')}</h1>;
  if (demo) return <article className="space-y-md">{heading}<p>{text('Change requests are off in this read-only demo.', 'Las solicitudes de cambio están desactivadas en esta demostración.')}</p></article>;
  if (!user) {
    return <article className="space-y-md">{heading}<p>{text('Sign in to see the change requests you sent.', 'Inicia sesión para ver las solicitudes de cambio que enviaste.')}</p><SignInPanel /></article>;
  }
  if (!user.emailVerified) {
    return (
      <article className="space-y-md">
        {heading}
        <p>{text('Sign in with an emailed code to see your change requests.', 'Inicia sesión con un código por correo para ver tus solicitudes de cambio.')}</p>
        <Link to="/signin" className={secondaryActionClass}>{text('Open sign-in', 'Ir a iniciar sesión')}</Link>
      </article>
    );
  }

  const mine = loaded && loaded.uid === user.uid ? loaded : null;
  return (
    <article className="min-w-0 space-y-lg text-body text-text-primary">
      {heading}
      <div className="space-y-sm">
        <p>{text('Only you and the event team can see these requests.', 'Solo tú y el equipo del evento pueden ver estas solicitudes.')}</p>
        <button
          type="button"
          className={secondaryActionClass}
          aria-busy={busy || undefined}
          onClick={() => { if (!busy) load(); }}
        >
          <BusyLabel busy={busy} pending={text('Refreshing your requests…', 'Actualizando tus solicitudes…')}>{text('Refresh', 'Actualizar')}</BusyLabel>
        </button>
      </div>
      {mine && !mine.ok ? <p role="alert" className="text-danger">{text(...requestRefusalWords(mine.error))}</p> : null}
      <LoadingState
        pageLoad
        active={!mine}
        label={text('Loading your change requests…', 'Cargando tus solicitudes de cambio…')}
        completion={mine?.ok ? text('Your change requests are ready.', 'Tus solicitudes de cambio están listas.') : ''}
        rows={0}
      />
      <section aria-label={text('Change requests', 'Solicitudes de cambio')} aria-busy={busy || !mine} className="space-y-md">
      {mine?.ok && mine.requests.length === 0 ? (
        <section className="space-y-sm">
          <p>{text('You have not sent a change request.', 'No enviaste ninguna solicitud de cambio.')}</p>
          {features?.changeRequests === true ? <p>{text('To send one, choose Request a change at the foot of any page.', 'Para enviar una, elige Pedir un cambio al pie de cualquier página.')}</p> : null}
        </section>
      ) : null}
      {mine?.ok && mine.requests.length > 0 ? (
        <ol className="space-y-md">
          {mine.requests.map((request) => <RequestItem key={request.id} request={request} />)}
        </ol>
      ) : null}
      </section>
    </article>
  );
}
