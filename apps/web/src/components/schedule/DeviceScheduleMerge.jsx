import { useEffect, useRef, useState } from 'react';
import { PublicLink as Link } from '../PublicLink.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { useProfile } from '../../contexts/ProfileContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useDeviceBookmarks } from '../../hooks/useDeviceBookmarks.js';
import { readBookmarkImportVisibility, setSessionBookmarked } from '../../lib/bookmarksSource.js';
import { bookmarkRefusalSpanish } from '../../lib/bookmarkSpanish.js';
import { isUnconfirmedError, noConnection } from '../../lib/authedWrite.js';
import { getDeviceBookmarks } from '../../lib/deviceBookmarks.js';
import { removeDeviceBookmarks, setDeviceMergePending } from '../../lib/deviceBookmarkChanges.js';
import { quietActionClass } from '../controlClasses.js';

// Account changes or a remount may arrive while a request is in flight.
// Let that request settle before starting another import in this tab.
let importJob = Promise.resolve();
function enqueueImport(run) {
  const next = importJob.then(run);
  importJob = next.catch(() => {});
  return next;
}

export default function DeviceScheduleMerge() {
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const { attendeeAccess, profileConfirmed, status } = useProfile();
  const { features } = useEventConfig();
  const device = useDeviceBookmarks();
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState(null); // [English, Spanish]
  const [refresh, setRefresh] = useState(0);
  const keepForUid = useRef(null);
  const failedForUid = useRef(null);
  const uid = user?.uid;
  const eligible = Boolean(uid && attendeeAccess && profileConfirmed && status === 'ready'
    && features.schedule && features.sessionBookmarks && device.available && device.ids.length);

  useEffect(() => {
    if (!eligible) return undefined;
    let current = true;
    const ids = device.ids;
    setPlan(null);
    if (failedForUid.current !== uid) setError(null);

    async function run(visibility) {
      await enqueueImport(async () => {
        if (!current) return;
        setError(null);
        setDeviceMergePending(ids);
        const completed = [];
        let added = false;
        const uncovered = [];
        const cancelled = [];
        try {
          for (const sessionId of ids) {
            if (!current) break;
            if (!getDeviceBookmarks().ids.includes(sessionId)) continue;
            try {
              await setSessionBookmarked({ user, sessionId, bookmarked: true,
                expectedScheduleVisibility: visibility });
              completed.push(sessionId);
              added = true;
            } catch (err) {
              if (err.code === 'session-unavailable') completed.push(sessionId);
              // The ticket does not include this session: keep it here and
              // continue with the sessions the ticket does include.
              else if (err.code === 'ticket-resource') uncovered.push(sessionId);
              // A cancelled session takes no new save (#2274). It stays here, so
              // it can be added if the organizer brings the session back.
              else if (err.code === 'session-cancelled') cancelled.push(sessionId);
              else throw err;
            }
          }
          if ((uncovered.length || cancelled.length) && current) {
            failedForUid.current = uid;
            const why = [
              ...(uncovered.length ? [['Your ticket does not include some sessions saved in this browser.', 'Tu entrada no incluye algunas sesiones guardadas en este navegador.']] : []),
              ...(cancelled.length ? [['Some sessions saved in this browser are cancelled, so they were not added to your account.', 'Algunas sesiones guardadas en este navegador están canceladas, así que no se agregaron a tu cuenta.']] : []),
              ['They are still here.', 'Siguen aquí.'],
            ];
            setError([0, 1].map((each) => why.map((words) => words[each]).join(' ')));
          }
        } catch (err) {
          if (current) {
            failedForUid.current = uid;
            const offline = noConnection(err);
            // The signal can go after some of the sessions were added.
            setError(offline && added ? [
              'You have no connection. Some sessions are in your account. The others are still here. Try again when the signal is back.',
              'No tienes conexión. Algunas sesiones ya están en tu cuenta. Las demás siguen aquí. Inténtalo de nuevo cuando vuelva la señal.',
            ] : offline ?? [
              err.message || 'Your browser saves could not be added. They are still here. Try again.',
              isUnconfirmedError(err)
                ? 'El servidor no confirmó todas las sesiones. Es posible que alguna ya esté en tu cuenta. Tu programa muestra lo que está guardado.'
                : bookmarkRefusalSpanish(err) ?? 'No se pudieron agregar las sesiones guardadas en este navegador. Siguen aquí. Inténtalo de nuevo.',
            ]);
            if (err.status === 409) setRefresh((value) => value + 1);
          }
        } finally {
          setDeviceMergePending([]);
          // A failed or cancelled request retains its id. A successful
          // request can be removed even if the account changed meanwhile.
          if (completed.length) removeDeviceBookmarks(completed);
        }
      });
    }

    readBookmarkImportVisibility(uid).then((visibility) => {
      if (!current) return;
      setPlan({ uid, ids, visibility, run: () => run(visibility) });
      if (visibility === 'private' && keepForUid.current !== uid && failedForUid.current !== uid) {
        void run(visibility);
      }
    }).catch(() => {
      if (current) setError([
        'Your schedule visibility could not be checked. Your browser saves are still here. Check your connection and try again.',
        'No se pudo comprobar quién puede ver tu programa. Las sesiones guardadas en este navegador siguen aquí. Comprueba tu conexión e inténtalo de nuevo.',
      ]);
    });
    return () => { current = false; };
  }, [eligible, uid, user, device.ids, refresh]);

  if (!eligible) return null;
  const ready = plan?.uid === uid && plan.ids === device.ids;
  const saving = device.merging.length > 0;
  const count = device.ids.length;
  const sessions = `${count} ${count === 1 ? 'session' : 'sessions'}`;
  const one = count === 1;
  const sesiones = `${count} ${one ? 'sesión' : 'sesiones'}`;
  return (
    <section aria-label={text('Browser-saved sessions', 'Sesiones guardadas en el navegador')} className="mb-md border-b-hairline border-rule-hairline pb-md">
      <p className="text-body text-text-primary">
        {text(`${sessions} ${one ? 'is' : 'are'} saved in this browser.`, `Tienes ${sesiones} en este navegador.`)}
        {ready && plan.visibility === 'public' ? text(
          ` Adding ${sessions} to your account makes ${one ? 'it' : 'them'} visible to anyone with your schedule link.`,
          ` Si agregas ${sesiones} a tu cuenta, cualquier persona con el enlace de tu programa podrá ${one ? 'verla' : 'verlas'}.`,
        )
          : ready && plan.visibility === 'attendees_only' ? text(
            ` Adding ${sessions} to your account makes ${one ? 'it' : 'them'} visible to signed-in attendees with access.`,
            ` Si agregas ${sesiones} a tu cuenta, quienes asisten al evento y tienen acceso podrán ${one ? 'verla' : 'verlas'} después de iniciar sesión.`,
          )
            : ready ? text(' Your account schedule is private.', ' El programa de tu cuenta es privado.')
              : keepForUid.current === uid ? text(' They have not been added to your account.', one ? ' No se agregó a tu cuenta.' : ' No se agregaron a tu cuenta.')
                : text(' Checking your account schedule’s visibility…', ' Comprobando quién puede ver el programa de tu cuenta…')}
      </p>
      <Link to="/schedule/mine" className={`${quietActionClass} mt-xs`}>{text('Review browser saves', 'Revisar las sesiones de este navegador')}</Link>
      {ready ? (
        <div className="mt-xs flex flex-wrap gap-xs">
          <button type="button" className={quietActionClass} aria-disabled={saving || undefined}
            aria-busy={saving || undefined} onClick={() => { if (!saving) void plan.run(); }}>
            {saving ? text('Adding your browser saves…', 'Agregando las sesiones de este navegador…') : plan.visibility === 'private'
              ? text('Add to my account', 'Agregar a mi cuenta') : text('Add and share these sessions', 'Agregar y compartir estas sesiones')}
          </button>
          <button type="button" className={quietActionClass} aria-disabled={saving || undefined}
            onClick={() => {
              if (saving) return;
              keepForUid.current = uid;
              setPlan(null);
            }}>
            {text('Keep in this browser', 'Dejar en este navegador')}
          </button>
        </div>
      ) : keepForUid.current === uid ? (
        <button type="button" className={`${quietActionClass} mt-xs`} onClick={() => setRefresh((value) => value + 1)}>
          {text('Review adding to my account', 'Revisar si agregarlas a mi cuenta')}
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="mt-xs text-body text-danger">{text(...error)}</p>
      ) : null}
      {!ready && error ? (
        <button type="button" className={`${quietActionClass} mt-xs`} onClick={() => setRefresh((value) => value + 1)}>
          {text('Check schedule visibility again', 'Comprobar de nuevo quién puede ver el programa')}
        </button>
      ) : null}
    </section>
  );
}
